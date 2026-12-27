# dsh-diary — 上下文日记

在上下文用到 **33% / 67%** 时，让模型自己写一条「工作日记」，落到本地 Markdown，
并维护一个可检索的索引。目标是：压缩上下文之后，还能知道「我做过什么、踩过什么坑、
当时怎么想的」。

## 安装

### DSH 0.4.0-rc.1

主分支源码版本为 `0.2.0-rc.4`。下载 [main 分支源码](https://github.com/youdu041010/dsh-diary/archive/refs/heads/main.zip) 并解压，在 DSH「插件 → 添加插件 → 本地目录」选择包含 `package.json` 的目录。升级前请备份日记目录和设置。已有安装请沿用原来的保存目录。

`/diary-compact` 会等待本轮写入和 Agent 空闲，再把原始 Agent 与取消信号交给压缩服务。等待空闲超时会跳过压缩（`compactIdleWaitMs` 默认 15000 毫秒）。若设置允许写入失败后继续压缩，结果会明确标出写入失败。

### 早期 DSH 安装包

**预发布版 [v0.2.0-rc.3](https://github.com/youdu041010/dsh-diary/releases/tag/v0.2.0-rc.3)** 适用于 DSH `0.2.2-rc.5` 或 `0.3.0-rc.4`。如需稳定版，请使用 [v0.1.0](https://github.com/youdu041010/dsh-diary/releases/tag/v0.1.0)。

在 DSH 桌面端安装预发布版，运行以下命令。

```sh
dsh plugin --profile desktop add https://github.com/youdu041010/dsh-diary/releases/download/v0.2.0-rc.3/dsh-diary-0.2.0-rc.3.tgz
```

也可下载 [ZIP 安装包](https://github.com/youdu041010/dsh-diary/releases/download/v0.2.0-rc.3/dsh-diary-0.2.0-rc.3.zip)，解压后在 DSH 的「插件 → 添加插件 → 本地目录」选择含 `package.json` 的 `dsh-diary` 文件夹。两种方式任选一种。升级前建议备份现有日记目录和设置。

安装后在会话中输入 `/diary`，再从侧栏「日记」查看记录。日记面板、插件详情和设置页可查看或复制当前保存目录。

## 为什么这样触发（缓存安全）

提醒以 `user/message` 的形式**追加到会话尾部**，`source.kind = 'dsh-diary'`、
`form = 'notice'`。宿主据此把它渲染成一行可折叠的「上下文注入」，而不是用户发言。

关键点：**追加发生在尾部，已发送请求的前缀完全不变**，所以 prompt 缓存照常命中。
系统提示只用 `systemPrompt.section()` 写一次常量文本，会话内不再变化。
本插件从不在运行中改写系统提示，也不注册 `ctx.compaction`（那是单实现服务，
抢它就会和内置 `compaction-basic` / `billion-context` 冲突）。

## 触发几何（超长会话友好，不限次数）

| 规则 | 行为 |
|---|---|
| 边沿触发 | 只有「从下往上跨过阈值」才触发；停在 70% 不动不会反复触发 |
| 回滞重臂 | 跌回 `阈值 − hysteresisPct`（默认 6 个百分点）才重新武装该档 |
| 冷却 | 默认至少间隔 10 分钟（`cooldownMs`），且上下文占用率从本轮低点至少增长 8 个百分点（`minPctGain`） |
| 跳档合并 | 一次从 20% 到 70%，只写 67% 那一条，不会连写两条 |
| 首次采样 | 只建立基线，不会因为恢复一个已有会话而立刻弹日记（除非已经 ≥ 67%） |
| 压缩后 | 监听 `compaction/summary` / `compaction/prune`，自动重新武装并记一次 missed |

33% 档写简短（四段各 1–2 条）；67% 档写完整（各 2–4 条，带文件路径）。

## 四个入口

| 位置 | 说明 |
|---|---|
| 左侧栏「日记」 | 全局面板：统计、搜索、工作区/触发档筛选、**自适应卡片网格**（一行放多张，跟 dsh-context 的会话卡片同样密度） |
| 右侧栏 tab | 本会话上下文进度条（带 33/67/80 刻度）+ 本会话日记 |
| 会话视图「日记」 | 与 Chat / Trajectory / Context 并排，全宽版 |
| 设置页 | 保存目录、阈值、回滞、冷却、子代理、召回、索引重建 |

**卡片只显示摘要。** 点卡片 = 跳到产生这条日记的会话；点「展开」才就地看全文，
再点「收起」（或详情面板右上角「收起」）回到只有列表的布局。

## 数据落盘

```
%USERPROFILE%\.dsh\dsh-diary\settings.json   设置（固定位置，改目录不丢设置）
<root>\                                    日记目录，默认同上是 .dsh\dsh-diary（设置里可改）
  2026-11-08/113910-foo.md                  正文：YAML front-matter + 四段 Markdown
  _trash/2026-11-08/...                     软删除（10 秒内可撤销，30 天后自动清理）
  index.jsonl                               追加写的一行一条元数据（检索只读这里）
  INDEX.md                                  人读总索引
```

**设置文件放在固定位置**（`~/.dsh/dsh-diary/settings.json`），不是放在日记目录里：
早期版本把 `settings.json` 跟着日记目录走，改完目录下次就读不到设置，又退回默认值。
改目录时 `config.js` 会把旧目录里的日记与索引一并搬过去（只补缺，不覆盖），
插件启动时还会把散落在默认目录里的日记补进当前 root。

单篇结构：

```markdown
---
id: "20261108-113910-demo"
date: "2026-11-08"
time: "11:39"
title: "示例项目进度"
session: "session-…"
workspace: "/projects/example"
agent: "main"           # main | subagent
parentSession: ""
trigger: "high"         # low | high | manual | compaction
contextPct: 67.4
contextTokens: 137000
contextWindow: 200000
tags: ["dsh", "plugin"]
---
# 示例项目进度

## 今天做了什么
…
## 经验
…
## 踩的坑
…
## 建议与想法
…
## 相关文件
- plugins/dsh-diary/client.js:640
```

## 模型工具

| 工具 | 作用 |
|---|---|
| `diary_write` | 写一条：`title` / `did` / `learned` / `pitfalls` / `advice` + `tags` / `files` |
| `diary_search` | 跨工作区关键词检索（CJK 二元组），返回 id / 路径 / 摘要 |
| `diary_read` | 按 id 或相对路径读全文 |
| `diary_failure_search` | 按症状查找当前工作区的日记，或用核对码复查来源 |

### 按症状查找历史记录

在目标工作区的会话中提问，例如「请用 `diary_failure_search` 查找之前出现连接超时的记录，列出相关章节」。也可在日记面板编辑并复制示例，再到会话中自行发送。复制操作不会触发检索。

- 输入 `query` 时只写简短症状，可选 `tool` 和 `limit`。默认最多返回 3 条，可设为 1 到 5 条。避免粘贴密钥和日志，输入可能进入会话记录或由模型提供方处理。
- `references` 列出可见日记的 ID、章节、标题行号和核对码。工具不会返回原始标题、正文或命令。仅命中标题时会注明这一点。公开包未附带绑定特定工作区的核验卡，`verified` 为空。请结合原文判断历史做法是否适用。
- 再次调用时只传 `{"reference":"上次返回的完整核对码"}`。工具会重新核对工作区、保存目录、可见性、章节位置和内容版本。记录被隐藏、删除或改写后，原核对码会失效。普通的 `diary_search` 和 `diary_read` 仍可跨工作区使用。
- `ok` 且结果为空表示没有匹配记录。`invalid` 表示参数无效或查询疑似包含凭据。`unavailable` 表示无法可靠访问或核对来源，也可能是索引或检索范围超过限制。
- 仅支持本地目录，路径中有目录联接或符号链接时可能无法检索。单篇超过 256 KiB 会被跳过。索引或合格正文合计超过 8 MiB、合格条目超过 1500 篇或候选片段超过 30000 个时，检索会停止。
- 如需单独停用此工具，在宿主环境中设置 `DSH_DIARY_FAILURE_SEARCH=0`，再重新加载插件。

### `/` 菜单

`/` 之后输入 `d` 就能看到「日记」分组，三行都带日记本图标、中文标题与中文说明：

| 命令 | 说明 |
|---|---|
| `diary` | 立刻让模型写一条工作日记 |
| `diary-list` | 列出最近的日记条目与文件路径 |
| `diary-compact` | **先让模型写日记，等这一轮结束，再调 `ctx.compaction.compactNow()` 压缩** |

实现要点（照 dsh-context 的 `/上下文` 做法）：

- **不用 `ctx.commandUi`**，而是直接 `inputTriggers.registerSource({trigger:'/', ...})`，
  自己提供 `candidates` / `onPick` / `matchEnter` —— 图标与本地化标题完全由本插件给出。
  宿主命令描述符没有 `icon` 字段，走命令目录就永远只能显示纯文本。
- 注入形态必须与 dsh-context 完全同构：在 `apply` 里 `ctx.inject(['inputTriggers'], scope => ...)`，
  `registerSource` 的 disposer 由 **注入进来的那个 ctx** 的 `effect` 管。
  **外面不要再包一层 `ctx.effect`** —— 那会让 source 进不了会话 roster，菜单里整组消失。
- `order` 决定分组次序：命令目录 0 → 本插件 1 → 技能 2。
  写大了会排到「技能」之后，被菜单 400px 的滚动区挡住，看起来像没生效。
- 选中后不回宿主命令表，而是 `POST /command`：一个操作、两类调用方，
  与面板上的按钮共用同一份 Host 实现。宿主侧的 `/diary*` 三条命令已退役，
  否则客户端 source 与宿主命令同名会让 `ui-commands` 抛冲突、整个 `/` 菜单炸掉。

## HTTP 路由

桌面版挂在 `/api/dsh-diary/*`，源码模式兜底 `/dsh-diary/api/*`：

`GET /health` · `GET /list` · `GET /entry` · `GET /session` · `GET|POST /settings` ·
`POST /reindex` · `POST /delete`（`hard:false` 软删到 `_trash/`）· `POST /undo` ·
`POST /hide` · `POST /write-now` · `POST /_simulate`（仅用于验证触发几何）

## 检索能力（可行性说明）

v1 是纯关键词：ASCII 小写词 + CJK 二元组，字段加权（title 3 / tags 2.5 / files 2 /
summary 1 / workspace 1），同工作区 +0.8，近期 +0.3。一万条索引在内存扫一遍是毫秒级。
**没有做向量/语义检索**：那需要 embedding 服务与增量索引，对「关键词式回忆」
收益有限。需要时再加 `index.jsonl` 之外的向量列即可，正文格式不用动。

## 与压缩的关系

- 不抢 `ctx.compaction`：只观察压缩事件，因此能和内置 `compaction-basic`、
  `billion-context-dsh` 等任何后端共存。
- 内置 `/compact` 不能被覆盖（同一作用域重名注册会抛错），所以撤销「先写日记再压缩」
  放在本插件自己的 `/diary-compact` 里。
- 67% 这一档本身就是「压缩前存档」：只要阈值触发正常工作，手点压缩时日记通常已经在了。

## 备份与迁移

整个 `<root>` 目录拷走即可，`index.jsonl` 可以从磁盘重建（面板上的「重建索引」）。

## 已知限制

- 环境变量 / 子代理：默认不记录子代理会话，可在设置里打开（路径与主 agent 一致，
  front-matter 会标 `agent: subagent` 与 `parentSession`）。
- 新会话历史召回默认关闭（`recallOnSessionStart`）：打开会额外注入一段上下文。
- 面板里的「选择目录」优先用宿主的 `uiWorkspace.pickDirectory()`，
  拿不到时退化为手动输入路径。
