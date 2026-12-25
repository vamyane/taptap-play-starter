// dom-i18n.js 纯翻译逻辑测试（不依赖 DOM）：词表精确匹配、规则匹配、空白保留、切回中文不翻译。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, '..', 'dom-i18n.js'), 'utf8');

function load(lang = 'en') {
  const ctx = { console };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const D = ctx.DomI18n;
  D.configure({
    lang,
    dict: { '开始游戏': 'Play', '得分': 'Score', '本局结束': 'Round over' },
    rules: [
      [/^得分 (\d+)$/, (m) => 'Score ' + m[1]],
      [/^第 (\d+) 关$/, (m) => 'Level ' + m[1]],
    ],
  });
  D.lang = lang;
  return D;
}

test('dictionary exact match, whitespace preserved', () => {
  const D = load();
  assert.equal(D.translate('开始游戏'), 'Play');
  assert.equal(D.translate('  开始游戏\n'), '  Play\n');
});

test('rules translate dynamic strings', () => {
  const D = load();
  assert.equal(D.translate('得分 12'), 'Score 12');
  assert.equal(D.translate('第 7 关'), 'Level 7');
  assert.equal(D.translate(' 得分 0 '), ' Score 0 ');
});

test('dictionary wins over rules, first matching rule wins', () => {
  const D = load();
  assert.equal(D.translate('得分'), 'Score');        // 词表命中（规则 /^得分 (\d+)$/ 不会匹配到它）
  D.configure({
    dict: {},
    rules: [
      [/^(\d+) 项$/, (m) => m[1] + ' items'],
      [/^(\d+) 项$/, () => 'should not reach'],
    ],
  });
  assert.equal(D.translate('3 项'), '3 items');
});

test('untranslated / non-CJK / non-string inputs are returned as-is', () => {
  const D = load();
  assert.equal(D.translate('没有收录的句子'), '没有收录的句子');
  assert.equal(D.translate('Score 12'), 'Score 12');
  assert.equal(D.translate(''), '');
  assert.equal(D.translate(null), null);
  assert.equal(D.translate(undefined), undefined);
});

test('zh target restores source (no translation)', () => {
  const D = load('zh-CN');
  assert.equal(D.translate('开始游戏'), '开始游戏');
  assert.equal(D.translate('得分 12'), '得分 12');
  D.lang = 'zh-TW';                                  // 只要目标是中文都不翻译
  assert.equal(D.translate('开始游戏'), '开始游戏');
});

test('configure resets dictionary and rules', () => {
  const D = load();
  assert.equal(D.translate('开始游戏'), 'Play');
  D.configure({ dict: { '开始游戏': 'Start' }, rules: [] });
  assert.equal(D.translate('开始游戏'), 'Start');
  assert.equal(D.translate('得分 12'), '得分 12');   // 旧规则已被清掉
});
