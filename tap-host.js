/*!
 * tap-host.js · TapTap Play（play.taptap.com 开放作品）宿主桥
 * ---------------------------------------------------------------------------
 * 游戏跑在宿主的安全 iframe 里：没有网络、没有 cookie / localStorage、碰不到 parent DOM，
 * 一切与宿主的交互都走 postMessage。本文件把这一层封装成两件事：
 *   1) 实现宿主协议：收 init / run / mode / safe / mute / unlock / restart；
 *      发 ready（首帧画完之后）/ state（≤1s 一次心跳）/ store（存档整包上报）。
 *   2) 自动演示（demo）与玩家接手（takeover）：机器人用游戏给的提示走棋 + 白色触点提示，
 *      玩家一点就立刻切人工，从头开一局。
 *
 * 游戏只需要挂一个 window.TapGame 对象（字段见下），其余由本文件驱动：
 *
 *   window.TapGame = {
 *     ready()         -> bool          现在能否落地/响应输入（无动画、无弹窗）
 *     over()          -> bool          本局是否已结束
 *     state()         -> object        心跳载荷：建议 { score, best, round, over, label, audio }
 *     botPick()       -> number|null   演示机器人下一步要操作的目标编号；null 表示暂无
 *     botPoint(i)     -> {x, y}        目标编号在视口里的中心坐标（给白色触点定位）
 *     botAct(i)       -> void          执行这次演示操作
 *     demoReset()     -> void          重新开始一局演示
 *     humanStart()    -> void          玩家接手：开一局全新的（不继承演示进度）
 *     kick()          -> void          （可选）暂停恢复时同帧制造一点可见变化，避免首帧空屏
 *     relayout()      -> void          （可选）安全区/视口变化后重排
 *     resumeAudio()   -> void          （可选）宿主 unlock / 玩家手势后恢复音频
 *   };
 *
 * 独立打开（不在 iframe 内）时：不发送任何 postMessage、不启动机器人，
 * 存档退回 localStorage。`TapHost.storage` 是统一的存取接口：
 *   TapHost.storage.get(key) / set(key, value) / remove(key) / all()
 *
 * 协议细节与踩坑清单见 docs/PROTOCOL.md、docs/CHECKLIST.md。
 */
(function (root) {
  'use strict';

  var IN_FEED = !!(root.parent && root.parent !== root);
  var HEARTBEAT_MS = 750;          // 必须 ≤ 1000ms
  var RESTART_DELAY_MS = 1200;     // 演示自然结束后多久重开
  var BOT_GAP_MS = 700;            // 演示两次操作之间的基础间隔
  var BOT_PRESS_MS = 120;          // 触点按下到抬起
  var BOT_SETTLE_MS = 110;         // 抬起后到触发操作
  var STORAGE_PREFIX = root.TAP_STORAGE_PREFIX || '';   // 独立打开时的 localStorage 前缀；要在加载本脚本前设 window.TAP_STORAGE_PREFIX = 'yourgame.'

  var G = function () { return root.TapGame || null; };
  var nowMs = function () { return (root.performance && root.performance.now) ? root.performance.now() : Date.now(); };
  var raf = root.requestAnimationFrame
    ? function (f) { return root.requestAnimationFrame(f); }
    : function (f) { return root.setTimeout(f, 16); };
  function later(fn, ms) { return root.setTimeout(fn, ms); }
  function cancel(id) { root.clearTimeout(id); }
  function every(fn, ms) { return root.setInterval(fn, ms); }
  function cancelEvery(id) { root.clearInterval(id); }

  /* ---------- 0. 基础状态 ---------- */
  var TAP = root.TAP = {
    inFeed: IN_FEED,
    mode: IN_FEED ? 'ai' : 'human',   // demo 期间 'ai'，玩家接手后 'human'
    running: true,                    // 默认就在演示：宿主发 run{on:false} 才暂停
    muted: false,
    skill: 0.8,
    visit: null,
    safe: { top: 0, bottom: 0, right: 0 },
    booted: false
  };

  var lastState = '';
  var heartbeatTimer = 0;
  var restartTimer = 0;

  function snapshot() {
    var g = G();
    if (!g || typeof g.state !== 'function') return { score: 0, best: 0, round: 1, label: '', audio: 'none' };
    try { return g.state() || {}; } catch (e) { return {}; }
  }

  function send(type, payload) {
    if (!IN_FEED) return;
    try {
      var msg = { __g: 1, type: type };
      if (payload) for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      root.parent.postMessage(msg, '*');
    } catch (e) { /* 宿主已卸载 */ }
  }

  function pushState(force) {
    if (!IN_FEED || !TAP.booted) return;
    var s = snapshot();
    var k = JSON.stringify(s);
    if (force || k !== lastState) {
      lastState = k;
      send('state', s);
    }
  }

  /* ---------- 1. 存档：feed 内走 window.name.feedStore + store 消息；独立打开走 localStorage ---------- */
  var store = {};
  if (IN_FEED) {
    try { store = (JSON.parse(root.name || '{}').feedStore) || {}; } catch (e) { store = {}; }
  } else {
    try {
      for (var i = 0; i < root.localStorage.length; i++) {
        var lk = root.localStorage.key(i);
        if (lk && lk.indexOf(STORAGE_PREFIX) === 0) store[lk.slice(STORAGE_PREFIX.length)] = root.localStorage.getItem(lk);
      }
    } catch (e) { store = {}; }
  }

  function persistStore() {
    if (IN_FEED) { send('store', { data: store }); return; }
    try {
      var keys = Object.keys(store);
      for (var i = 0; i < keys.length; i++) root.localStorage.setItem(STORAGE_PREFIX + keys[i], String(store[keys[i]]));
    } catch (e) { /* 隐私模式等：仅保留内存态 */ }
  }

  var storage = {
    get: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    set: function (k, v) { store[k] = String(v); persistStore(); },
    remove: function (k) {
      if (!Object.prototype.hasOwnProperty.call(store, k)) return;
      delete store[k];
      if (IN_FEED) { send('store', { data: store }); return; }
      try { root.localStorage.removeItem(STORAGE_PREFIX + k); } catch (e) {}
    },
    all: function () {
      var out = {};
      for (var k in store) if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = store[k];
      return out;
    }
  };
  // 兼容常见写法：window.TapStore = { get, set }
  root.TapStore = { get: storage.get, set: storage.set, remove: storage.remove };

  /* ---------- 2. 安全区：宿主盖在画面上的顶栏 / 底栏 / 右侧点赞栏 ---------- */
  function dispatchResize() {
    try { root.dispatchEvent(new root.Event('resize')); } catch (e) {
      try { var ev = root.document.createEvent('Event'); ev.initEvent('resize', true, true); root.dispatchEvent(ev); } catch (e2) {}
    }
  }

  function applySafe(s) {
    s = s || {};
    var nt = Math.max(0, Number(s.top) || 0), nb = Math.max(0, Number(s.bottom) || 0), nr = Math.max(0, Number(s.right) || 0);
    if (TAP._safeSet && nt === TAP.safe.top && nb === TAP.safe.bottom && nr === TAP.safe.right) return; // 值没变不重排
    TAP._safeSet = true;
    TAP.safe = { top: nt, bottom: nb, right: nr };
    try {
      var st = root.document.documentElement.style;
      st.setProperty('--safe-t', nt + 'px');
      st.setProperty('--safe-b', nb + 'px');
      st.setProperty('--safe-r', nr + 'px');
    } catch (e) {}
    var g = G();
    if (g && typeof g.relayout === 'function') { try { g.relayout(); } catch (e) {} }
    dispatchResize();
  }

  /* ---------- 3. 演示机器人：白点先落下 → 按压缩放 → 抬起触发 → 等一会再来 ---------- */
  var ghost = null, botTimer = 0, botNext = 0, botFast = false;

  function injectStyleOnce() {
    try {
      if (root.document.getElementById('tap-host-style')) return;
      var css = ':root{--safe-t:0px;--safe-b:0px;--safe-r:0px}' +
        '.tt-ghost{position:fixed;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;' +
        'border:3px solid rgba(255,255,255,.96);background:rgba(255,255,255,.4);' +
        'box-shadow:0 0 0 7px rgba(255,255,255,.22),0 4px 14px rgba(0,0,0,.28);' +
        'pointer-events:none;opacity:0;transform:scale(.72);transition:opacity .12s,transform .12s;z-index:2147483000}' +
        '.tt-ghost.on{opacity:1}.tt-ghost.press{transform:scale(.55);background:rgba(255,255,255,.75)}';
      var el = root.document.createElement('style');
      el.id = 'tap-host-style';
      el.textContent = css;
      (root.document.head || root.document.documentElement).appendChild(el);
    } catch (e) {}
  }

  function ensureGhost() {
    if (ghost) return ghost;
    injectStyleOnce();
    ghost = root.document.createElement('div');
    ghost.className = 'tt-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    root.document.body.appendChild(ghost);
    return ghost;
  }

  function ghostAt(x, y, press) {
    var el = ensureGhost();
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    addClass(el, 'on');
    if (press) addClass(el, 'press'); else removeClass(el, 'press');
  }

  function ghostOff() {
    if (!ghost) return;
    removeClass(ghost, 'on');
    removeClass(ghost, 'press');
  }

  function addClass(el, c) {
    if (el.classList) { el.classList.add(c); return; }
    if ((' ' + el.className + ' ').indexOf(' ' + c + ' ') < 0) el.className += ' ' + c;
  }
  function removeClass(el, c) {
    if (el.classList) { el.classList.remove(c); return; }
    el.className = (' ' + el.className + ' ').replace(' ' + c + ' ', ' ').trim();
  }

  function botCanAct() {
    var g = G();
    if (!g) return false;
    return (typeof g.ready !== 'function' || g.ready()) && (typeof g.over !== 'function' || !g.over());
  }

  function botSchedule(ms) {
    cancel(botTimer);
    botTimer = later(function () { try { botTick(); } catch (e) { botSchedule(400); } }, ms);
  }

  function botStop() {
    cancel(botTimer); botTimer = 0; ghostOff();
  }

  function scheduleDemoRestart() {
    cancel(restartTimer);
    restartTimer = later(function () {
      restartTimer = 0;
      var g = G();
      if (TAP.mode === 'ai' && g && typeof g.demoReset === 'function') { try { g.demoReset(); } catch (e) {} }
    }, RESTART_DELAY_MS);
  }

  function botTick() {
    botTimer = 0;
    var g = G();
    if (!IN_FEED || TAP.mode !== 'ai') { ghostOff(); return; }
    if (!TAP.running || root.document.hidden || !TAP.booted || !g) { botSchedule(220); return; }
    if (typeof g.botPick !== 'function' || typeof g.botPoint !== 'function' || typeof g.botAct !== 'function') { ghostOff(); return; }
    if (!botCanAct()) {
      ghostOff();
      if (typeof g.over === 'function' && g.over() && (typeof g.ready !== 'function' || g.ready())) scheduleDemoRestart(); // 演示自然结束 → 过一会重开
      botSchedule(240);
      return;
    }
    if (botFast) {
      // 暂停后恢复（run on:true）：同一帧就落一步，让画面在 100ms 内动起来
      botFast = false;
      var fi = g.botPick();
      if (fi != null && fi >= 0) {
        var fc = g.botPoint(fi);
        if (fc) ghostAt(fc.x, fc.y, true);
        if (botCanAct()) { try { g.botAct(fi); } catch (e) {} }
        botNext = nowMs() + BOT_GAP_MS;
        cancel(botTimer);
        botTimer = later(function () { ghostOff(); botSchedule(140); }, 340);
        return;
      }
      botNext = 0;
    }
    var now = nowMs();
    if (now < botNext) { botSchedule(Math.min(150, Math.max(30, botNext - now))); return; }
    var idx = g.botPick();
    if (idx == null || idx < 0) { botSchedule(250); return; }
    var c = g.botPoint(idx);
    if (!c) { botSchedule(250); return; }
    ghostAt(c.x, c.y, false);                         // 白点先落在目标上
    botNext = nowMs() + BOT_GAP_MS + Math.random() * 150;
    cancel(botTimer);
    botTimer = later(function () {                    // 按下
      var el = ensureGhost();
      addClass(el, 'press');
      botTimer = later(function () {                  // 抬起 → 触发操作
        removeClass(el, 'press');
        if (TAP.mode === 'ai' && TAP.running && !root.document.hidden && botCanAct()) {
          try { g.botAct(idx); } catch (e) {}
        }
        botTimer = later(function () { ghostOff(); botSchedule(110); }, 150);
      }, BOT_SETTLE_MS);
    }, BOT_PRESS_MS);
  }

  function botStart() {
    if (!IN_FEED) return;
    botNext = 0;
    botSchedule(30);
  }

  function botKick() {
    var g = G();
    if (!g) return;
    if (typeof g.kick === 'function') { try { g.kick(); } catch (e) {} }
    if (typeof g.botPick === 'function' && typeof g.botPoint === 'function' && (typeof g.ready !== 'function' || g.ready()) && !(typeof g.over === 'function' && g.over())) {
      var i = g.botPick();
      if (i != null && i >= 0) { var c = g.botPoint(i); if (c) ghostAt(c.x, c.y, true); }
    }
  }

  /* ---------- 4. 状态切换 ---------- */
  function setMode(m) {
    var next = m === 'human' ? 'human' : 'ai';
    if (next === TAP.mode) return;
    TAP.mode = next;
    var g = G();
    if (next === 'human') {
      botStop();
      cancel(restartTimer); restartTimer = 0;
      if (g && typeof g.humanStart === 'function') { try { g.humanStart(); } catch (e) {} }
    } else {
      if (g && typeof g.demoReset === 'function') { try { g.demoReset(); } catch (e) {} }
      botNext = nowMs() + 300;
      botSchedule(260);
    }
    pushState(true);
  }

  function setRun(on) {
    TAP.running = !!on;
    var g = G();
    if (TAP.running) {
      if (TAP.mode === 'ai') {
        botKick();
        botFast = true; botNext = 0;
        cancel(botTimer);
        botTimer = later(function () { try { botTick(); } catch (e) { botSchedule(400); } }, 0);
      }
    } else {
      botStop();
    }
    if (g) { /* 游戏如需暂停自身动画可监听 TAP.running */ }
  }

  function setMuted(m) {
    TAP.muted = !!m;
    var g = G();
    if (g && typeof g.setMuted === 'function') { try { g.setMuted(TAP.muted); } catch (e) {} }
  }

  /* ---------- 5. 对外钩子 ---------- */
  function markBooted() {
    if (TAP.booted) return;
    if (!IN_FEED) { TAP.booted = true; return; }
    var g = G();
    var go = function () {
      if (TAP.mode === 'human' && g && typeof g.humanStart === 'function') { try { g.humanStart(); } catch (e) {} }
      send('ready', snapshot());
      TAP.booted = true;
      later(function () { pushState(true); }, 60);
      botStart();
      startHeartbeat();
    };
    // 把首帧的解码/排版留在 ready 之前：先把画面画出来，再报 ready，再开始演示
    raf(function () {
      if (TAP.mode !== 'human' && g && typeof g.demoReset === 'function') { try { g.demoReset(); } catch (e) {} }
      raf(function () { later(go, 30); });
    });
  }

  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = every(function () {
      if (!TAP.booted || !TAP.running) return;
      lastState = JSON.stringify(snapshot());
      send('state', snapshot());     // 宿主约定 ready 之后 ≤1s 一次，不论是否变化
    }, HEARTBEAT_MS);
  }

  /* ---------- 6. 宿主消息 ---------- */
  function onMessage(e) {
    if (!IN_FEED || e.source !== root.parent) return;   // 只认宿主
    var m = e.data;
    if (!m || !m.__h) return;                          // 宿主 → 游戏的消息带 __h
    var g = G();
    switch (m.type) {
      case 'init':
        if (m.safe) applySafe(m.safe);
        if (typeof m.aiSkill === 'number') TAP.skill = m.aiSkill;
        setMuted(m.muted);
        if (m.mode === 'human' || m.mode === 'ai') { TAP.mode = m.mode; }
        break;
      case 'run':
        if (typeof m.on === 'boolean') setRun(m.on);
        if (m.visit) TAP.visit = m.visit;
        break;
      case 'mode':
        setMode(m.mode);
        break;
      case 'safe':
        applySafe(m.safe || {});
        break;
      case 'mute':
        setMuted(m.muted);
        break;
      case 'unlock':
        if (g && typeof g.resumeAudio === 'function') { try { g.resumeAudio(); } catch (e) {} }
        break;
      case 'restart':
        if (TAP.mode === 'ai' && g && typeof g.demoReset === 'function') { try { g.demoReset(); } catch (e) {} }
        break;
      case 'input':
        // takeover: "fresh" 时宿主不会发 input；收到也不当作操作
        break;
      default:
        break;
    }
  }

  if (IN_FEED) {
    root.addEventListener('message', onMessage);
    root.addEventListener('resize', function () {
      var g = G();
      if (!TAP.booted && g && typeof g.relayout === 'function') { try { g.relayout(); } catch (e) {} }
    });
  }

  /* ---------- 7. 导出 ---------- */
  root.TapHost = {
    inFeed: IN_FEED,
    config: { heartbeatMs: HEARTBEAT_MS, restartDelayMs: RESTART_DELAY_MS, storagePrefix: STORAGE_PREFIX },
    storage: storage,
    booted: markBooted,        // 首帧画完后由游戏调用
    send: send,
    state: snapshot,
    _applySafe: applySafe,     // 导出仅供测试/调试
    _setMode: setMode,
    _setRun: setRun
  };
})(typeof window !== 'undefined' ? window : this);
