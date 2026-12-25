# 出海适配 · 避坑清单（TapTap Play）

按「照着做就不会被退回 / 不会被 quality 判红」排序。前 8 条是实测撞过的坑。

## 一、会被平台直接拒绝的

| # | 规则 | 说明 |
|---|---|---|
| 1 | **开放作品禁止任何广告 / 变现** | 激励视频代码、`看视频 · 复活`、广告位配置、内购全部删掉；`check` 会以 `behavior.monetization` 驳回。TapTap Play 不是国内 TapTap 小游戏，两者规则相反 |
| 2 | **沙箱内不能联网** | 没有 `fetch` 外链、没有统计 SDK、没有远程图片/字体；资源全部本地 |
| 3 | **沙箱内没有 localStorage / cookie** | 存档走 `store` 消息（≤ 1 MB/玩家，整包上报），不要把大数组塞进去 |
| 4 | **不能碰 parent** | 只能 `postMessage`；别写 `parent.document`、别假设同源 |

## 二、会被 quality / 审核判红的时序问题

| # | 现象 | 根因 | 做法 |
|---|---|---|---|
| 5 | `review.startup.gapMs` 超标（首秒最长帧间隔 ≥ 250ms） | 在 `ready` 之前做重活；或 `init` 里同步烘焙几十个精灵 | **先画首帧、再 `ready`**（`2×rAF → ready`）；精灵/静态层缓存 key 只按语言、不带画布宽度，`init` 拿到安全区后不重烘，靠预烘队列分帧完成 |
| 6 | `warmMs` 超 100ms（暂停恢复后首帧空） | `run{on:true}` 之后只改了状态，没同帧画东西 | `run:true` 的同帧必须制造可见变化（高亮提示、白点出现、立刻落一步），本仓库是 `TapGame.kick()` + 机器人立即行动 |
| 7 | 演示启动被推迟 2~3 秒 | 把 `running` 初始值当成 `false` | `TAP.running` **初始就是 `true`**（默认正在演示）；只有 `run{on:false}` 才暂停 |
| 8 | 切模式/重开时偶发 `Cannot read properties of null` | 重置（`demoReset`/`humanStart`）与进行中的异步动画（`await` 序列）竞态 | **代次令牌**：每次重置 `__gen++`，进行中的流程每个 `await` 后检查 `if (gen !== __gen) return`；或取消令牌 |
| 9 | 首秒偶发抖动 | 首次 `init` 要等 iframe 全部资源 `load`，弱网约 1.3s，落在测量窗口中间 | 资源要小（首屏 < 3 MB，越小越好）；`ready` 之后再开始任何预热/预加载 |

## 三、体验与规范

| # | 项 | 要点 |
|---|---|---|
| 10 | 接手（takeover） | `game.json` 的 `takeover: "fresh"`：玩家一点就直接开新局，**无菜单、无二次点击**；`continue`：接着演示这一局玩 |
| 11 | 演示 | 演示要自己会结束并重开（1.2s）；演示期间不写玩家存档、不弹结算、不弹窗；静音也能看懂 |
| 12 | 安全区 | `safe {top,bottom,right}` → CSS 变量；右侧是点赞/更多栏，横向布局要一起让开；值不变不要重排（不丢棋盘状态） |
| 13 | 关键 id 与锚点 | 主容器加 `data-feed-anchor`（宿主定位用） |
| 14 | 英文层 | 保留中文代码不动，用 `dom-i18n.js` 在 DOM 层做中→英映射；**英文撇号用 ASCII `'`**（弯引号在部分游戏字体里显示成宽空隙）；`?lang=en` 下全流程 0 处中文残留（含 `title` / `aria-label` / `placeholder`） |
| 15 | 语言包 | `locales/` 至少 `zh-CN`、`en` 完整；其余 12 种（zh-TW/ja/ko/es/fr/de/pt-BR/ru/id/th/vi/ar）至少给 `_meta` + `ui`，补齐 14 种 |
| 16 | favicon | 无头环境请求 `favicon.ico` 会 404 进 console → `<link rel="icon" href="data:,">` |
| 17 | 元数据 | `game.json`：`title / desc / category / tags / howto / hint / inputs / platforms / orientation / poster / mark / ai`，封面 `cover.webp` 600×800、≤ 300KB |
| 18 | 包体 | 首屏目标 < 3 MB；单文件 HTML 或 `index.html + js/` 均可 |

## 四、自检流程

```bash
# 1) 结构 / 体积 / 规则静态检查
taptap-play check --json
# 2) 完整质量自检（5 种尺寸：320×568 / 390×844 / 626×890 / 890×626 / 1280×800 + 推荐审核排练）
taptap-play quality --json        # 看 reviewWouldSendBack 必须为 0；--quick 只看启动/首次接手，波动大，只作参考
# 3) 发布（仅在你确认后）
taptap-play publish
# 4) 申请首页推荐
taptap-play recommend apply --snapshot <id>     # 需在产物目录（含 .taptap-play.json）里执行
```

自检要看的几项：`reviewWouldSendBack == 0`；无 console / page 错误；20s 内心跳次数正常、最大间隔 ≤ 1s；各尺寸 `inside: true`（安全区）；英文全流程无中文残留；`?lang=zh-CN` 回归正常。

## 五、本地调试（无需上传）

- 直接 `node serve.js 8080` 打开 `/demo/`：独立模式，玩完整玩法；
- 想看「宿主模式」：把本仓库放进任何 iframe 页面，由外层 `iframe.contentWindow.postMessage({__h:1,type:'init',...}, '*')` 发宿主消息即可（协议见 [`PROTOCOL.md`](PROTOCOL.md)）。
