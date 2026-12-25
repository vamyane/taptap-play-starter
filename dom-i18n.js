/*!
 * dom-i18n.js · 不改原游戏代码的 DOM 层界面翻译（如 中 → 英）
 * ---------------------------------------------------------------------------
 * 很多小游戏是中文写死、直接写 textContent / title / aria-label 的。要在出海版里做英文界面，
 * 与其满游戏找字符串，不如在 DOM 层拦一道：
 *   - 文本节点、title / aria-label / placeholder / alt 写英文；
 *   - WeakMap 记住原始中文，切回 zh-CN 时原样恢复；
 *   - MutationObserver 同步游戏动态写入的文字（关卡名、弹窗、按钮…）；
 *   - 动态拼接的文案用 rules（正则 → 函数）匹配，例如 /^得分 (\d+)$/ → 'Score $1'。
 *
 * 用法（游戏 body 末尾）：
 *   DomI18n.install({
 *     lang: 'en',                       // 'zh-CN' = 不翻译（并恢复原文）
 *     dict: { '开始游戏': 'Play', ... }, // 整句精确匹配
 *     rules: [[/^得分 (\d+)$/, function (m) { return 'Score ' + m[1]; }]]
 *   });
 *   之后可随时 DomI18n.setLang('zh-CN' | 'en')。
 *
 * 纯逻辑部分（configure / translate）不依赖 DOM，可以在 Node 里单测。
 */
(function (root) {
  'use strict';

  var CJK = /[\u4e00-\u9fff]/;
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
  var DEFAULT_ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  var DomI18n = {
    lang: '',
    dict: {},
    rules: [],
    attrs: DEFAULT_ATTRS.slice(),
    _doc: null,
    _observer: null,
    _textMap: typeof WeakMap !== 'undefined' ? new WeakMap() : null,   // textNode -> {orig, out}
    _attrMap: typeof WeakMap !== 'undefined' ? new WeakMap() : null    // element -> {attr: {orig, out}}
  };

  /* ---------- 纯逻辑 ---------- */

  DomI18n.configure = function (opts) {
    opts = opts || {};
    this.dict = opts.dict || {};
    this.rules = opts.rules || [];
    this.attrs = opts.attrs || DEFAULT_ATTRS.slice();
    return this;
  };

  /** 把一段中文原文翻成目标语言；没有命中则原样返回。保留首尾空白。 */
  DomI18n.translate = function (raw) {
    if (typeof raw !== 'string' || !raw) return raw;
    // 目标语言是中文（原文语言）时不做任何翻译
    if (this.lang && /^zh/i.test(this.lang)) return raw;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
    var lead = m[1], core = m[2], tail = m[3];
    if (!core || !CJK.test(core)) return raw;
    var out = null;
    if (Object.prototype.hasOwnProperty.call(this.dict, core)) out = this.dict[core];
    if (out == null) {
      for (var i = 0; i < this.rules.length; i++) {
        var hit = this.rules[i][0].exec(core);
        if (hit) { out = this.rules[i][1](hit); break; }
      }
    }
    if (out == null) return raw;
    return lead + out + tail;
  };

  /* ---------- DOM 翻译 ---------- */

  function parentSkipped(node) {
    var el = node.parentNode;
    return !!(el && el.nodeType === 1 && SKIP_TAGS[el.tagName]);
  }

  DomI18n._translateTextNode = function (node) {
    if (!this._textMap) return;
    var cur = node.nodeValue;
    if (cur == null) return;
    var entry = this._textMap.get(node);
    if (entry && cur === entry.out) return;              // 是我们自己写进去的，别循环
    if (!CJK.test(cur)) {                                // 数字/符号/已英文：不是待译原文
      return;
    }
    var orig = cur;
    var out = this.translate(orig);
    this._textMap.set(node, { orig: orig, out: out });
    if (out !== cur) node.nodeValue = out;
  };

  DomI18n._translateAttr = function (el, name) {
    if (!this._attrMap) return;
    var cur = el.getAttribute(name);
    if (cur == null) return;
    var rec = this._attrMap.get(el);
    if (rec && rec[name] && cur === rec[name].out) return;
    if (!CJK.test(cur)) return;
    var out = this.translate(cur);
    if (!rec) { rec = {}; this._attrMap.set(el, rec); }
    rec[name] = { orig: cur, out: out };
    if (out !== cur) el.setAttribute(name, out);
  };

  DomI18n._walk = function (node) {
    if (!node) return;
    if (node.nodeType === 3) {                       // 文本节点
      if (!parentSkipped(node)) this._translateTextNode(node);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    var doc = this._doc || (node.ownerDocument || root.document);
    if (!doc) return;
    if (node.nodeType === 1) {
      if (SKIP_TAGS[node.tagName]) return;
      for (var a = 0; a < this.attrs.length; a++) this._translateAttr(node, this.attrs[a]);
    }
    // 元素 / 文档 / 片段：遍历子孙文本节点与元素属性
    var kids = node.childNodes;
    if (!kids) return;
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child.nodeType === 3) { if (!SKIP_TAGS[child.parentNode && child.parentNode.tagName]) this._translateTextNode(child); }
      else if (child.nodeType === 1) this._walk(child);
    }
  };

  DomI18n._restoreAll = function () {
    var doc = this._doc || root.document;
    if (!doc) return;
    // 文本节点：WeakMap 无法遍历，所以按节点树回访
    var self = this;
    function restoreNode(node) {
      if (node.nodeType === 3) {
        var e = self._textMap && self._textMap.get(node);
        if (e && node.nodeValue === e.out && e.out !== e.orig) node.nodeValue = e.orig;
        if (e) e.out = e.orig;
        return;
      }
      if (node.nodeType === 1 && node.tagName && SKIP_TAGS[node.tagName]) return;
      if (node.nodeType === 1 && self._attrMap) {
        var rec = self._attrMap.get(node);
        if (rec) for (var k in rec) {
          if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
          if (node.getAttribute(k) === rec[k].out && rec[k].out !== rec[k].orig) node.setAttribute(k, rec[k].orig);
          rec[k].out = rec[k].orig;
        }
      }
      if (!node.childNodes) return;
      for (var i = 0; i < node.childNodes.length; i++) restoreNode(node.childNodes[i]);
    }
    restoreNode(doc.body || doc.documentElement);
  };

  DomI18n._observe = function (doc) {
    if (this._observer || typeof root.MutationObserver !== 'function') return;
    var self = this;
    this._observer = new root.MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'characterData') {
          self._translateTextNode(m.target);
        } else if (m.type === 'attributes') {
          self._translateAttr(m.target, m.attributeName);
        } else if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) self._walk(m.addedNodes[j]);
        }
      }
    });
    this._observer.observe(doc.body || doc.documentElement, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: this.attrs
    });
  };

  DomI18n._disconnect = function () {
    if (this._observer) { try { this._observer.disconnect(); } catch (e) {} this._observer = null; }
  };

  /* ---------- 对外入口 ---------- */

  /**
   * install({ lang, dict, rules, attrs }) —— 配置并立即翻译当前页面，开始监听动态文本。
   * lang 为 zh* 时只做恢复（把之前翻过的还原回中文）并停止监听。
   */
  DomI18n.install = function (opts) {
    opts = opts || {};
    this.configure(opts);
    this.lang = opts.lang || 'en';
    var doc = opts.document || root.document;
    this._doc = doc;
    if (!doc) return this;
    try { doc.documentElement.lang = this.lang; } catch (e) {}
    var self = this;
    if (/^zh/i.test(this.lang)) {
      this._disconnect();
      this._restoreAll();
      return this;
    }
    var boot = function () {
      self._walk(doc.body || doc.documentElement);
      self._observe(doc);
    };
    // 页面还没解析完时等 DOMContentLoaded
    if (doc.body) boot();
    else doc.addEventListener('DOMContentLoaded', boot);
    return this;
  };

  /** 运行时切换语言：'en' 开始/继续翻译，'zh-CN' 恢复原文。 */
  DomI18n.setLang = function (lang) {
    var opts = { lang: lang, dict: this.dict, rules: this.rules, attrs: this.attrs, document: this._doc };
    return this.install(opts);
  };

  root.DomI18n = DomI18n;
})(typeof window !== 'undefined' ? window : this);
