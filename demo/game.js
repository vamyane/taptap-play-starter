/* 点亮格子 · 演示游戏（配合 ../tap-host.js 与 ../dom-i18n.js）
 * 玩法极简（点亮的 3×3 格子里，点亮着的那一格得分，点错 3 次或点满 12 次结束），
 * 重点是把 host 协议要的东西演示全：ready / state 心跳 / demo 机器人 / takeover / 安全区 / 存档 / 中英切换。 */
(function () {
  'use strict';

  var GOAL = 12, MAX_MISSES = 3;
  var canvas = document.getElementById('board');
  var ctx = canvas.getContext('2d');
  var scoreText = document.getElementById('scoreText');
  var overEl = document.getElementById('over');
  var overTitle = document.getElementById('overTitle');
  var overScore = document.getElementById('overScore');
  var againBtn = document.getElementById('again');

  var W = 0, H = 0, dpr = 1;
  var cells = [];
  var G = { started: false, over: false, won: false, lit: -1, hits: 0, misses: 0, score: 0, best: 0, round: 1, flashUntil: 0 };

  function readBest() {
    try { G.best = Number(window.TapHost && TapHost.storage.get('best')) || 0; } catch (e) { G.best = 0; }
  }

  /* ---------- 布局 ---------- */
  function layout() {
    var rect = canvas.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var gap = Math.max(8, Math.round(Math.min(W, H) * 0.035));
    var side = Math.min(W, H) - gap * 2;
    var size = Math.floor((side - gap * 2) / 3);
    var ox = Math.round((W - (size * 3 + gap * 2)) / 2);
    var oy = Math.round((H - (size * 3 + gap * 2)) / 2);
    cells = [];
    for (var i = 0; i < 9; i++) {
      var row = Math.floor(i / 3), col = i % 3;
      cells.push({ x: ox + col * (size + gap), y: oy + row * (size + gap), w: size, h: size });
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------- 绘制 ---------- */
  function draw() {
    ctx.clearRect(0, 0, W, H);
    var t = Date.now();
    var flash = t < G.flashUntil;
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var r = Math.min(20, Math.round(c.w * 0.16));
      roundRect(c.x, c.y, c.w, c.h, r);
      var lit = i === G.lit && G.started && !G.over;
      if (lit) {
        var pulse = 0.5 + 0.5 * Math.sin(t / 140);
        ctx.fillStyle = flash ? '#ffffff' : 'rgb(255,' + Math.round(196 + pulse * 24) + ',51)';
        ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#ffe9a8'; ctx.stroke();
      } else {
        ctx.fillStyle = '#1b2940';
        ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#2c4160'; ctx.stroke();
      }
    }
    window.requestAnimationFrame(draw);
  }

  /* ---------- 玩法 ---------- */
  function pickLit(exclude) {
    var i = Math.floor(Math.random() * 9);
    if (i === exclude) i = (i + 1 + Math.floor(Math.random() * 8)) % 9;
    return i;
  }

  function isHumanTurn() {
    return !(window.TapHost && TapHost.inFeed) || (window.TAP && window.TAP.mode === 'human');
  }

  function updateScore() {
    scoreText.textContent = '得分 ' + G.score;   // 英文界面由 DomI18n 的规则 /^得分 (\d+)$/ 转成 "Score N"
  }

  function resetRound() {
    G.started = true;
    G.over = false;
    G.won = false;
    G.hits = 0;
    G.misses = 0;
    G.score = 0;
    G.lit = pickLit(-1);
    overEl.hidden = true;
    updateScore();
  }

  function finish(won) {
    G.over = true;
    G.won = won;
    overTitle.textContent = won ? '通关成功' : '本局结束';
    overScore.textContent = '得分 ' + G.score;
    if (isHumanTurn()) overEl.hidden = false;
  }

  function act(i) {
    if (!G.started || G.over) return;
    if (i === G.lit) {
      G.hits++;
      G.score++;
      G.flashUntil = Date.now() + 180;
      if (G.score > G.best) {
        G.best = G.score;
        try { TapHost.storage.set('best', String(G.best)); } catch (e) {}
      }
      if (G.hits >= GOAL) { updateScore(); finish(true); return; }
      G.lit = pickLit(G.lit);
    } else {
      G.misses++;
      if (G.misses >= MAX_MISSES) { updateScore(); finish(false); return; }
    }
    updateScore();
  }

  /* ---------- 输入（只有玩家回合才响应） ---------- */
  canvas.addEventListener('pointerdown', function (e) {
    if (!isHumanTurn()) return;
    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) { act(i); break; }
    }
  });

  againBtn.addEventListener('click', function () {
    G.round += 1;
    resetRound();
  });

  /* ---------- 游戏契约（给 tap-host.js 调用） ---------- */
  window.TapGame = {
    ready: function () { return G.started && !G.over; },
    over: function () { return G.over; },
    state: function () {
      return { score: G.score, best: G.best, round: G.round, over: G.over, label: 'Score ' + G.score, audio: 'none' };
    },
    botPick: function () { return (G.started && !G.over) ? G.lit : null; },
    botPoint: function (i) {
      var c = cells[i];
      if (!c) return null;
      var rect = canvas.getBoundingClientRect();
      return { x: rect.left + c.x + c.w / 2, y: rect.top + c.y + c.h / 2 };
    },
    botAct: function (i) { if (i === G.lit) act(i); },
    demoReset: function () { resetRound(); },
    humanStart: function () { G.round += 1; resetRound(); },
    kick: function () { G.flashUntil = Date.now() + 260; },   // 暂停恢复时同帧给一点看得见的变化
    relayout: function () { layout(); },
    resumeAudio: function () {}
  };

  /* ---------- 启动 ---------- */
  function detectLang() {
    var q = /[?&]lang=([^&#]+)/.exec(window.location.search);
    if (q) return decodeURIComponent(q[1]);
    return /^zh/i.test(navigator.language || '') ? 'zh-CN' : 'en';
  }

  layout();
  readBest();
  // 中英切换：源语言中文，目标英文。切到 zh-CN 时 DomI18n 会把翻过的还原回中文。
  DomI18n.install({
    lang: detectLang(),
    dict: window.DEMO_LOCALES['en'],
    rules: window.DEMO_RULES
  });
  window.addEventListener('resize', layout);

  if (!window.TapHost.inFeed) resetRound();   // 独立打开：直接开玩（不启动机器人）
  window.requestAnimationFrame(draw);
  // 首帧画完再告诉宿主 ready（把字体/布局开销留在 ready 之前）
  window.requestAnimationFrame(function () { window.requestAnimationFrame(function () { window.TapHost.booted(); }); });
})();
