/* Demo 的中英词表：key 是页面上的中文原文，值是对应英文。
 * 真实项目里通常放到 locales/zh-CN.json、locales/en.json，再按语言取。 */
window.DEMO_LOCALES = {
  'zh-CN': {},
  'en': {
    '点亮格子': 'Spot Tap',
    '点亮亮起的格子 · 点错三次结束': 'Tap the lit tile · 3 misses ends the round',
    '再来一局': 'Play again',
    '本局结束': 'Round over',
    '通关成功': 'Cleared!'
  }
};

window.DEMO_RULES = [
  [/^得分 (\d+)$/, function (m) { return 'Score ' + m[1]; }]
];
