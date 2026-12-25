# TapTap Play 出海适配起步模板（taptap-play-starter）

[TapTap Play](https://play.taptap.com/create/)（海外版开放作品，H5 跑在沙箱 iframe 里）的最小可跑模板 + 一套实战协议桥 + 上架检查清单。

> 平台 2026-12 才上线，公开资料少。这里的协议与坑点来自**两款通过 `check` 与完整 `quality` 并已上线的作品**，整理成可直接套用的通用层。

`零依赖` · `原生 JS` · `Node ≥ 18`（仅测试） · `MIT`

## 这个仓库解决什么

把中文 H5 游戏搬进 TapTap Play 的 feed，要过四道关。每道都有人踩过：

| 关卡 | 本仓库的答案 |
|---|---|
| **沙箱 iframe 协议**：`init / run / mode / safe / mute / unlock / restart` 收消息，`ready / state / store` 发消息，演示机器人带白色触点、玩家一点就接管 | [`tap-host.js`](tap-host.js) —— 挂一个 `window.TapGame` 就全帮你驱动（见下） |
| **英文界面**：原游戏满屏写死的中文，不想重写代码 | [`dom-i18n.js`](dom-i18n.js) —— DOM 层中→英映射：WeakMap 记原文可切回，MutationObserver 同步动态文字，正则规则处理「得分 12」这类拼接句 |
| **平台验收标准**：`reviewWouldSendBack == 0`、首帧 `gapMs < 250ms`、心跳 ≤ 1s、安全区、禁广告…… | [`docs/CHECKLIST.md`](docs/CHECKLIST.md) —— 18 条按「会被拒 → 会被判红 → 体验规范」排序的避坑清单 |
| **协议细节**：消息字段、时序、`__g`/`__h`/来源校验 | [`docs/PROTOCOL.md`](docs/PROTOCOL.md) |

## 30 秒跑起来

```bash
node serve.js 8080
# 打开 http://127.0.0.1:8080/demo/          （中文）
# 打开 http://127.0.0.1:8080/demo/?lang=en  （英文界面：标题、副标题、得分、结算全走 dom-i18n）
```

`demo/` 是一个完整小游戏「点亮格子」：3×3 格子里点亮着的那一格得分，点错 3 次结束，点满 12 次通关。

```bash
npm test
# 24 项，零依赖：tap-host 18 项（假 DOM + 假时钟）+ dom-i18n 6 项
```

## 接入到你的游戏

只需三步：引两个文件、实现 `TapGame`、调 `TapHost.booted()`。

```html
<script src="dom-i18n.js"></script>
<script src="tap-host.js"></script>
<script>
  window.TapGame = {
    ready() { return true; },                 // 现在能否操作（无动画、无弹窗）
    over() { return false; },                 // 本局是否结束
    state() { return { score: 0, best: 0, round: 1, over: false, label: '', audio: 'none' }; },
    botPick() { return 3; },                  // 演示机器人下一步操作的目标编号（来自你的提示/搜索）
    botPoint(i) { return { x: 120, y: 240 }; },   // 目标在视口里的坐标（白点落这里）
    botAct(i) { /* 执行这次演示操作 */ },
    demoReset() { /* 重开一局演示 */ },
    humanStart() { /* 玩家接手：开一局全新的 */ },
    kick() {},                                 // 暂停恢复时同帧给一点可见变化（可选）
    relayout() {},                             // 安全区变了，重排（可选）
    resumeAudio() {}                           // 宿主 unlock 后恢复音频（可选）
  };

  DomI18n.install({ lang: 'en', dict: { '开始游戏': 'Play' }, rules: [[/^得分 (\d+)$/, m => 'Score ' + m[1]]] });
  TapHost.booted();                            // 首帧画完后调用：桥会发 ready、心跳、启动演示
</script>
```

- 存档统一走 `TapHost.storage.get/set/remove`（feed 内自动走 `store` 消息 + `window.name.feedStore`；独立打开自动退回带前缀的 `localStorage`）。
- 独立打开（非 iframe）时：桥不发任何消息、不启动机器人。
- 完整字段与消息表：[`docs/PROTOCOL.md`](docs/PROTOCOL.md)。

## 仓库结构

```
taptap-play-starter/
├── tap-host.js          # 宿主桥：协议 + 演示机器人（白点）+ 安全区 + 存档 + 心跳
├── dom-i18n.js          # DOM 层中→英翻译（WeakMap 记原文 + MutationObserver + 规则）
├── demo/                # 可直接玩的小游戏示例（同时演示 host 协议与中英切换）
│   ├── index.html / game.js / demo.css / locales.js / game.json
│   └── ?lang=en 走英文界面
├── docs/
│   ├── PROTOCOL.md      # 消息表、生命周期、安全区、存档
│   └── CHECKLIST.md     # 上架避坑清单（含实测踩过的 8 个坑）
├── test/                # 24 项测试（node:test，零依赖）
├── serve.js             # 20 行静态服务器（node serve.js 8080）
└── package.json
```

## 几个最关键的事实（先看这几条省几小时）

1. **首帧画完再 `ready`**（本仓库自动 2×rAF 后才发），否则首秒帧间隔会把解码/排版算进去，判超时。
2. **`running` 初始就是 `true`**（默认正在演示），只有收到 `run{on:false}` 才暂停；恢复时要**同帧有可见变化**。
3. **演示期间不写玩家存档、不弹结算**；单局结束 1.2s 后自动重开；玩家一点就切人工开新局。
4. **重置与进行中的异步动画要做代次/取消令牌**，否则切模式偶发空指针。
5. **TapTap Play 开放作品禁止一切广告/变现**（和国内 TapTap 小游戏相反），带「看视频」文案会被直接驳回。
6. 英文撇号用 ASCII `'`；favicon 用 `<link rel="icon" href="data:,">` 避免 404 进 console。

## 许可

[MIT](LICENSE)。
