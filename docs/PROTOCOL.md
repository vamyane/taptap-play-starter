# 宿主协议（TapTap Play · 开放作品）

> 依据 2026-12 在 play.taptap.com 的两款上线作品实测整理；平台仍在快速迭代，**以官方文档 https://play.taptap.com/create/ 为准**。

## 运行环境

游戏跑在宿主的一个**沙箱 iframe** 里：

- 自身源、独立文档；**没有网络请求能力、没有 cookie、没有真实 localStorage**，也碰不到 `parent.document`；
- 与宿主之间只有 `postMessage`；
- 独立打开（非 iframe）时，游戏应该完全按普通 H5 跑（本仓库的桥就是这样降级的）。

消息用两个标记区分方向，且都要校验来源：

| 方向 | 标记 | 校验 |
|---|---|---|
| 宿主 → 游戏 | `msg.__h === 1` | `event.source === window.parent` |
| 游戏 → 宿主 | `msg.__g === 1` | 宿主侧校验 |

## 宿主 → 游戏

| `type` | 载荷 | 含义 / 游戏该做什么 |
|---|---|---|
| `init` | `{safe:{top,bottom,right}, mode:'ai'\|'human', muted:bool, aiSkill?:number}` | 初始化：应用安全区、静音状态、当前模式 |
| `run` | `{on:bool, visit?:string}` | `false` 暂停（停心跳、停演示、停止一切动作）；`true` 恢复——**同一帧要有可见变化** |
| `mode` | `{mode:'ai'\|'human'}` | `human` = 玩家接手（takeover）：立刻切人工、开一局新的；`ai` = 回到演示 |
| `safe` | `{top,bottom,right}` | 安全区变化（宿主顶栏 / 底栏 / 右侧点赞栏遮挡的像素）；值没变不要重排 |
| `mute` | `{muted:bool}` | 静音开关（演示默认静音；玩家手势后 `unlock`） |
| `unlock` | `{}` | 音频已解锁，可恢复播放 |
| `restart` | `{}` | 演示模式重开一局（只在 `mode === 'ai'` 有意义） |
| `input` | — | 仅 `takeover: "continue"` 时出现；`"fresh"` 不会收到（收到也不该当成操作） |

## 游戏 → 宿主

| `type` | 载荷 | 时机 |
|---|---|---|
| `ready` | 同 `state` 字段 | **首帧画完之后**发一次。太早发 → 首秒帧间隔把解码/排版算进去，被 quality 判超时 |
| `state` | `{score, best, round, over, label, audio}`（可带额外字段） | `ready` 之后 **≤ 1 秒一次心跳**（本仓库 750ms），不论是否变化；`running === false` 或页面隐藏时停发 |
| `store` | `{data: {…}}` | 存档变更时整包上报（宿主保存，上限 1 MB/玩家；每次写的是整包，只存必要数据） |

`state.audio` 建议 `'running' | 'suspended' | 'none'`，让宿主知道当前能否出声。

## 生命周期（本仓库 `tap-host.js` 的实现顺序）

```
宿主 init ──► (游戏加载) ──► 首帧绘制 ──► TapHost.booted()
                                        │
                              2×rAF 后：mode=ai → demoReset()；mode=human → humanStart()
                                        │
                                   30ms 后：send('ready', state)
                                        ├─ 60ms 后补一条 state
                                        ├─ 每 750ms 一次 state 心跳
                                        └─ 演示机器人开始：botPick → botPoint → 白点按下 → botAct
```

- 演示（`mode === 'ai'`）期间：**不写玩家存档、不弹结算/弹窗**；机器人用游戏给的提示走棋，白点触点先落到目标再按下；
- 单局自然结束（`over() === true`）→ 1.2s 后 `demoReset()` 重开；
- 玩家一点 → 宿主发 `mode:human` → 停机器人、`humanStart()` 开新局（`takeover: "fresh"` 不需要二次确认）。

## 存档

- feed 内：宿主把上次存档放进 `window.name` 的 JSON（`{ feedStore: { … } }`），游戏读取后把自己的存档写回 `window.name` 并通过 `store` 消息整包上报；
- 独立打开：退回 `localStorage`（建议加前缀，避免与同域其他页冲突）；
- 本仓库统一封装为 `TapHost.storage.get / set / remove / all`。

## 安全区

宿主把遮挡尺寸（`--safe-t / --safe-b / --safe-r`，像素）通过 `init` / `safe` 发下来，本仓库写到 `document.documentElement.style` 的 CSS 变量上，页面直接用：

```css
#app { padding: calc(12px + var(--safe-t)) calc(12px + var(--safe-r)) calc(12px + var(--safe-b)) 12px; }
```

`applySafe()` 只在数值变化时才触发 `relayout()` / `resize` 事件。
