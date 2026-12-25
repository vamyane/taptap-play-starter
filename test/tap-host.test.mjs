// tap-host.js 协议测试：Node 内置 test runner + vm，零依赖。
// 用假 DOM / 假时钟模拟「宿主 iframe 里」与「独立打开」两种环境。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, '..', 'tap-host.js'), 'utf8');

function makeEnv({ inFeed = true, prefix = '', name = '' } = {}) {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map();
  const intervals = new Map();
  const listeners = {};
  const log = { sent: [], rafs: [] };
  const storage = new Map();

  function makeClassList(el) {
    const set = () => new Set(String(el.className).split(/\s+/).filter(Boolean));
    return {
      add(c) { const s = set(); s.add(c); el.className = [...s].join(' '); },
      remove(c) { const s = set(); s.delete(c); el.className = [...s].join(' '); },
      contains(c) { return set().has(c); },
    };
  }
  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(), id: '', className: '', style: {}, textContent: '', children: [], attributes: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      addEventListener() {},
    };
    el.classList = makeClassList(el);
    return el;
  }

  const cssVars = {};
  const doc = {
    hidden: false,
    documentElement: { style: { setProperty(k, v) { cssVars[k] = v; } } },
    head: makeEl('head'),
    body: makeEl('body'),
    getElementById(id) {
      for (const parent of [doc.head, doc.body]) for (const c of parent.children) if (c.id === id) return c;
      return null;
    },
    createElement: makeEl,
    createEvent() { return { initEvent() {} }; },
  };

  const ctx = {
    document: doc, console, Math, JSON, Date,
    performance: { now: () => now },
    navigator: { language: 'en' },
    Event: class { constructor(type) { this.type = type; } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent(ev) { (listeners[ev.type] || []).forEach((fn) => fn(ev)); },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, at: now + (ms || 0) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) { const id = nextTimer++; intervals.set(id, { fn, every: Math.max(1, ms || 1), at: now + Math.max(1, ms || 1) }); return id; },
    clearInterval(id) { intervals.delete(id); },
    requestAnimationFrame(fn) { log.rafs.push(fn); return log.rafs.length; },
    localStorage: {
      get length() { return storage.size; },
      key(i) { return [...storage.keys()][i] ?? null; },
      getItem(k) { return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem(k) { storage.delete(k); },
    },
    name,
  };
  if (prefix) ctx.TAP_STORAGE_PREFIX = prefix;
  ctx.window = ctx; ctx.self = ctx;
  if (inFeed) ctx.parent = { postMessage(msg) { log.sent.push(msg); } };
  else ctx.parent = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);

  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.at)) next = { kind: 't', id, at: t.at, fn: t.fn };
      for (const [id, it] of intervals) if (it.at <= target && (!next || it.at < next.at)) next = { kind: 'i', id, at: it.at, fn: it.fn, every: it.every };
      if (!next) break;
      now = next.at;
      if (next.kind === 't') { timers.delete(next.id); next.fn(); }
      else { next.at += next.every; intervals.set(next.id, next); next.fn(); }
    }
    now = target;
  }
  function flushRaf() { log.rafs.splice(0).forEach((fn) => fn(now)); }
  function postFromHost(msg) { (listeners.message || []).forEach((fn) => fn({ data: msg, source: ctx.parent })); }
  function rawMessage(data, source) { (listeners.message || []).forEach((fn) => fn({ data, source })); }
  return { ctx, doc, log, cssVars, storage, listeners, advance, flushRaf, postFromHost, rawMessage };
}

function makeGame() {
  const calls = [];
  return {
    calls,
    ready: () => true,
    over: () => false,
    state: () => ({ score: 1, best: 1, round: 1, over: false, label: 'Score 1', audio: 'none' }),
    botPick() { calls.push('pick'); return 2; },
    botPoint(i) { calls.push('point:' + i); return { x: 100, y: 50 }; },
    botAct(i) { calls.push('act:' + i); },
    demoReset() { calls.push('demoReset'); },
    humanStart() { calls.push('humanStart'); },
    kick() { calls.push('kick'); },
    relayout() { calls.push('relayout'); },
    resumeAudio() { calls.push('resumeAudio'); },
  };
}

/** 让宿主场景完成 boot：rAF ×2 → go（ready + 心跳 + bot 启动） */
function boot(env) {
  env.ctx.TapHost.booted();
  env.flushRaf();
  env.flushRaf();
  env.advance(31);
}

test('standalone: no postMessage, no bot, storage falls back to prefixed localStorage', () => {
  const env = makeEnv({ inFeed: false, prefix: 'demo.' });
  assert.equal(env.ctx.TAP.inFeed, false);
  assert.equal(env.ctx.TAP.mode, 'human');
  env.ctx.TapHost.storage.set('best', '3');
  assert.equal(env.ctx.TapHost.storage.get('best'), '3');
  assert.equal(env.storage.get('demo.best'), '3');
  assert.equal(env.ctx.TapHost.storage.all().best, '3');
  env.ctx.TapHost.booted();
  assert.equal(env.ctx.TAP.booted, true);
  env.advance(3000);
  assert.equal(env.log.sent.length, 0);
  assert.equal(env.log.rafs.length, 0);
  env.ctx.TapHost.storage.remove('best');
  assert.equal(env.storage.has('demo.best'), false);
});

test('feed boot: demoReset before ready, ready carries state, booted after first paint', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  env.ctx.TapHost.booted();
  env.flushRaf();                                  // 第 1 帧：先让游戏把首屏画出来
  assert.ok(game.calls.includes('demoReset'));     // 演示先重置到第 1 局
  assert.equal(env.log.sent.length, 0);            // 画完之前不能发 ready
  assert.equal(env.ctx.TAP.booted, false);
  env.flushRaf();                                  // 第 2 帧后 30ms 发 ready
  assert.equal(env.log.sent.length, 0);
  env.advance(31);
  assert.equal(env.ctx.TAP.booted, true);
  const ready = env.log.sent.find((m) => m.type === 'ready');
  assert.ok(ready, 'ready message should be sent');
  assert.equal(ready.__g, 1);
  assert.equal(ready.score, 1);
  assert.equal(env.log.sent[0].type, 'ready');      // ready 必须是第一条
});

test('heartbeat: state every 750ms after ready, unchanged or not', () => {
  const env = makeEnv();
  env.ctx.TapGame = makeGame();
  boot(env);
  const states = () => env.log.sent.filter((m) => m.type === 'state').length;
  const before = states();
  env.advance(3000);
  const added = states() - before;
  assert.ok(added >= 4 && added <= 5, 'expected 4~5 heartbeats in 3s, got ' + added);
});

test('bot: picks, points ghost, presses and acts in demo mode', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  env.advance(400);
  assert.ok(game.calls.includes('pick'));
  assert.ok(game.calls.includes('point:2'));
  assert.ok(game.calls.includes('act:2'));
  const ghost = env.doc.body.children.find((c) => c.className.includes('tt-ghost'));
  assert.ok(ghost, 'ghost dot should be created');
  assert.ok(env.doc.getElementById('tap-host-style'), 'ghost style should be injected once');
});

test('mode:human stops bot and starts a fresh player round', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  env.advance(100);
  env.postFromHost({ __h: 1, type: 'mode', mode: 'human' });
  assert.equal(env.ctx.TAP.mode, 'human');
  assert.ok(game.calls.includes('humanStart'));
  const acts = game.calls.filter((c) => c.startsWith('act:')).length;
  env.advance(3000);
  assert.equal(game.calls.filter((c) => c.startsWith('act:')).length, acts, 'bot must stay silent after takeover');
  // state pushed immediately on mode change
  assert.ok(env.log.sent.some((m) => m.type === 'state'));
});

test('safe area: CSS variables applied, unchanged values do not relayout', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  env.postFromHost({ __h: 1, type: 'init', mode: 'ai', safe: { top: 44, bottom: 20, right: 60 } });
  assert.equal(env.cssVars['--safe-t'], '44px');
  assert.equal(env.cssVars['--safe-b'], '20px');
  assert.equal(env.cssVars['--safe-r'], '60px');
  assert.equal(env.ctx.TAP.safe.top, 44);
  const n = game.calls.filter((c) => c === 'relayout').length;
  assert.equal(n, 1);
  env.postFromHost({ __h: 1, type: 'safe', safe: { top: 44, bottom: 20, right: 60 } });
  assert.equal(game.calls.filter((c) => c === 'relayout').length, n, 'same safe values must not relayout');
  env.postFromHost({ __h: 1, type: 'safe', safe: { top: 10, bottom: 0, right: 0 } });
  assert.equal(env.cssVars['--safe-t'], '10px');
  assert.equal(game.calls.filter((c) => c === 'relayout').length, n + 1);
});

test('run:false pauses heartbeat; run:true kicks visible change and resumes', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  env.advance(100);
  env.postFromHost({ __h: 1, type: 'run', on: false });
  assert.equal(env.ctx.TAP.running, false);
  const n1 = env.log.sent.filter((m) => m.type === 'state').length;
  env.advance(2500);
  assert.equal(env.log.sent.filter((m) => m.type === 'state').length, n1, 'paused → no heartbeat');
  env.postFromHost({ __h: 1, type: 'run', on: true });
  assert.equal(env.ctx.TAP.running, true);
  assert.ok(game.calls.includes('kick'), 'resume must call kick() for instant visible change');
});

test('mute & unlock forward to the game', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  env.postFromHost({ __h: 1, type: 'mute', muted: true });
  assert.equal(env.ctx.TAP.muted, true);
  env.postFromHost({ __h: 1, type: 'init', muted: false });
  assert.equal(env.ctx.TAP.muted, false);
  env.postFromHost({ __h: 1, type: 'unlock' });
  assert.ok(game.calls.includes('resumeAudio'));
});

test('restart resets a demo round in ai mode', () => {
  const env = makeEnv();
  const game = makeGame();
  env.ctx.TapGame = game;
  boot(env);
  const n = game.calls.filter((c) => c === 'demoReset').length;
  env.postFromHost({ __h: 1, type: 'restart' });
  assert.equal(game.calls.filter((c) => c === 'demoReset').length, n + 1);
});

test('messages without __h or from a foreign source are ignored', () => {
  const env = makeEnv();
  env.ctx.TapGame = makeGame();
  boot(env);
  env.rawMessage({ __h: 1, type: 'mute', muted: true }, { evil: true });
  assert.equal(env.ctx.TAP.muted, false);
  env.postFromHost({ type: 'mute', muted: true });   // 没有 __h
  assert.equal(env.ctx.TAP.muted, false);
});

test('storage in feed: reports through store message, and seed comes from window.name.feedStore', () => {
  const env = makeEnv({ name: JSON.stringify({ feedStore: { level: '4' }, other: 'x' }) });
  env.ctx.TapGame = makeGame();
  assert.equal(env.ctx.TapHost.storage.get('level'), '4');
  boot(env);
  env.ctx.TapHost.storage.set('level', '5');
  const store = env.log.sent.filter((m) => m.type === 'store').pop();
  assert.ok(store);
  assert.equal(store.data.level, '5');
});

test('demo end: reboots itself after the restart delay', () => {
  const env = makeEnv();
  let over = false;
  const calls = [];
  env.ctx.TapGame = {
    ...makeGame(),
    over: () => over,
    ready: () => true,
    demoReset() { calls.push('demoReset'); over = false; },
  };
  boot(env);
  over = true;                       // 演示自然结束
  env.advance(3000);
  assert.ok(calls.length >= 1, 'should schedule demoReset after over()');
});
