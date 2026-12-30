# 像素办公室（pixel-bot-office）

实时自动刷新的 Orca L1 本地插件：左下角状态栏胶囊 + 右侧像素办公室 HTML 面板。
所有群组、Bot、任务单与工作区均为动态发现，不硬编码任何 Bot 名、群名或任务文案。

## 目录结构

- `orca-plugin.json`：`manifestVersion: 2`、`execution: "trusted-worker"`、最小权限
  `workspace:read` / `agent:read` / `settings:own` / `storage:own`。
- `src/protocol.ts`：面板 ↔ Worker 协议（`office.snapshot`、`office.refresh`、`office.avatar`）。
- `src/worker/`：
  - `index.ts`：默认导出 `activate(orca)` 与命名导出 `deactivate()`。
  - `core.ts`：单飞采集、定时刷新（`refreshIntervalSec`）、事件 0.4s 防抖、设置变更重排、状态栏更新、`lastSnapshot` 持久化、命令 `pixel-bot-office.open` / `pixel-bot-office.refresh`，以及 `office.openChat`（一键跳转会话：先用 `orca://bot/<botId>` 深链激活目标 Bot 的 folder 工作区并用 `window list` 确认 `activeWorkspace` 已切换，再执行 `bot chats open <chatId> --bot <Bot> --focus` 精确切会话/群房间；全程 argv 无 shell 拼接 + 参数校验，未切成功返回 `ok:false`）与 `office.activity`（实时执行流：`agent list` 筛会话 + `agent read` 拉最近工具/发言）两个 panel 请求 handler。
  - `cli.ts`：仅用 `node:child_process.execFile` + argv 数组调用 Orca CLI（无 shell 拼接），单命令 8s 超时，路径优先级 `ORCA_CLI` → `orca` → 打包回退路径。
  - `collector.ts`：并发度 ≤4 动态采集 `bot list`、逐 Bot `chats` / `item list`、`worktree ps --since 24h`；单个子命令失败降级写入 `snapshot.warnings`；动态发现 `bot-group-member-*` 且 ≥2 Bot 共享同一 `title` 的群组，按 `hideInactiveGroupsDays` 过滤长期不活跃群组，未归组 Bot 进入「单兵工作室」；自动合成 3 行绿黑板（总任务 / 进展 / 等待或当前状态）。
  - `avatar.ts`：只读扫描 `%USERPROFILE%\.orca\bots\*\bot.json` 与 `avatar.png`（忽略 `.enc` 等所有其他文件）；单张头像请求限制原始文件与输出 JSON 均 ≤ 512 KB。
  - `status.ts`：状态栏文案 ≤64 字符、tooltip ≤256 字符及 tone 分级（`needs_you`→`warning`、`working`→`accent`、全清→`success`、局部报错→`neutral` 并标注异常）。
  - `i18n.ts`：Worker 侧中英字典与自动语言解析（读取 `Intl.DateTimeFormat().resolvedOptions().locale`，zh*→`zh-CN`、其余→`en`，取不到时回退 `zh-CN`；一次 worker 加载内固定，不做运行中切换）。快照气泡、绿黑板、状态标签、warnings、状态栏、命令结果、activity 工具标签/状态与 CLI/参数错误文案都经由该字典生成。
- `src/panel/index.html`：自包含 HTML/CSS/JS 像素办公室面板（无外网请求、无 `100vh`、所有动态文本走 `textContent` 防 XSS）；内置 `I18N` 轻量字典（`zh-CN` / `en`）与 `t(key, vars)`，所有静态/动态文案均走 key。
- `src/panel/assets/avatars/<botId>.png`：打包的 128×128 本地头像缩略图（无 IPC 开销）。

## 像素办公室面板

- 动态一室一房：每个群组一个房间门标签页，另有「单兵工作室」；1–6+ 人自动换排，场景随行数纵向扩展不裁切。
- 视觉：暖色木地板、日光窗与飘云、挂钟、书架、加宽 3 行绿黑板、VIP「👑 老板门」（有待拍板时显示数量角标）、纯头像（无肩膀块）+ 每桌居中像素电脑 + 三段零重叠工位（气泡/头像/桌牌）、`working` 轻跳动效。
- 交互：点人物弹复古 CRT 小电视（职责/状态/关联任务/最近工作区与分支/最近对话摘要）；点绿黑板弹大黑板（总任务与卡点横幅 + 活跃任务列表 + 全员花名册）；点老板门弹全部 `needs_you` 待拍板汇总；Esc 或遮罩关闭。
- 控制条：自动刷新脉冲指示灯（更新时间/距今秒数/异常提示）、立即刷新、暂停/继续、像素全景 / 紧凑列表切换（无手动语言切换按钮）。
- 底栏：精简为 `实时同步 · 更新于 HH:MM`（英文 `Live · Updated HH:MM`）；采集间隔与隐藏不活跃群组天数留在插件设置说明中。
- 门牌栏提示：`点人弹小电视 📺 · 点绿黑板看规划 📋` 仅首次访问显示，打开任意弹窗或点 × 关闭后通过 `localStorage`（`pixel-bot-office.doorHintSeen`）永久隐藏；`localStorage` 不可用时优雅降级为继续显示。
- 多语言（zh-CN / en，纯自动匹配）：面板启动时一次性解析界面语言，优先 `orca.locale`，取不到用 `navigator.language`（再回退 `document.documentElement.lang`），zh*→`zh-CN`、其余→`en`、空值回退 `zh-CN`；一次加载内语言固定，不存在手动切换、设置项或运行中重判。Worker 用同一规则读取自身 `Intl` locale（空值回退 `zh-CN`）。快照带 `language` 字段，`office.activity` 在面板传 `language` 时返回预翻译 `toolLabel`/`toolStateLabel`，旧快照/旧响应缺字段时面板按自身字典回退；相对时间（`5 秒前` / `5s ago`）由本地时钟与字典渲染。面板/Worker 字典内不再保留 `中文 / English` 式双语混排（如 `私聊 / Home` 已拆成各语言独立文案，状态栏 tooltip 列表分隔符统一用 `·`）。
- Manifest 本地化边界与方案：Orca manifest schema 的 `name` / `description` / `panels[].title` / `commands[].title` / `statusBarItems[].text|tooltip` / `settings[].title|description` 都是单一字符串，没有 locale/i18n 字段；`contributes.languagePacks` 只翻译 Orca 自身界面 key，不覆盖插件贡献标题；运行时 API 也无更新面板 tab/命令/设置标题的方法（仅状态栏可用 `statusBar.update` 动态更新）。owner 已拍板方案 A（英文单语外层）：`orca-plugin.json` 所有原生 chrome 文案统一为纯英文，`description` 说明面板 UI 自动跟随 English / Chinese；面板内部仍按环境自动显示中文「像素办公室」或英文「Pixel Office」。
- 主题与自适应：使用 `--orca-*` 主题变量并监听 `orca.on('theme', ...)`；从未手动选过视图时根容器窄于 520px 自动切到紧凑列表，手动切换「像素全景 / 紧凑列表」后写入 `localStorage`（`pixel-bot-office.viewMode`），重载/重开/resize 均保留用户选择（存储不可用时优雅降级）；无横向溢出。
- 实屏截图样例（`docs/screenshots/`）：`office-zh-light.png`、`office-en-light.png`、`office-en-compact.png`（英文紧凑列表，长文案截断/换行正常）。
- 头像加载顺序：`assets/avatars/<botId>.png` → `office.avatar` 单张请求（内存缓存）→ 内置像素机器人 SVG 降级。

## 头像资源来源与重建

`scripts/build-avatars.ps1` 只读扫描 `%USERPROFILE%\.orca\bots\*\bot.json`（仅取 `id`）与 `avatar.png`，将头像居中裁剪并缩放为 128×128 PNG 写入 `src/panel/assets/avatars/<botId>.png`。不读取 `.enc`、Cookie、Token 或任何凭据文件。新增 Bot 可重新运行脚本刷新打包缩略图；未打包的新 Bot 由 `office.avatar` 按需懒加载。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-avatars.ps1
```

## 权限说明

- `workspace:read`：订阅 `workspace.changed` / `workspace.created` / `workspace.removed` 并读取工作区活动（`worktree ps` 为 CLI 只读输出）。
- `agent:read`：订阅 `agent.status.changed` 以 0.4s 防抖触发刷新；`office.activity` / `office.openChat` 经 CLI 只读/打开 Bot 会话。
- `settings:own`：读取 `refreshIntervalSec`（默认 10，5–120）与 `hideInactiveGroupsDays`（默认 7，1–90）。
- `storage:own`：保存 `lastSnapshot` 供面板秒开首屏。

不申请任何写权限、终端权限、自动化权限或密钥权限；严禁由插件自行执行 `--approve` 装入/启用。

## 开发、测试与门禁

```powershell
tsc --noEmit -p .
orca plugin validate .
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

`orca plugin test` 覆盖：

- `src/collector.test.ts`：动态群组发现（≥2 Bot 共享 title）、单兵归类、状态聚合、`needs_you`/`waiting`/`working` 优先级与 3 行黑板、长期不活跃群组过滤、局部子命令失败降级、XSS 文本原样透传、无硬编码、并发 ≤4、CLI argv 安全与快照体积（< 30KB 目标且 < 256KiB 红线）。
- `src/worker.test.ts`：`mountWorker` 下 `office.snapshot` / `office.refresh` / `office.avatar`（未找到与超限）、`office.openChat`（argv 断言、非法参数拒调 CLI、错误可读返回）、`office.activity`（会话筛选与 working 优先、tool/message 映射、指定 sessionId、空列表不读、读失败降级）、事件 0.4s 防抖、单飞防重入、状态栏 ≤64 字符与 tone 分级、`office.snapshot` 序列化 < 256KiB 且无头像 base64、命令 `open` 插件 key 发现与回退、`deactivate()` 清理定时器与订阅、CLI 路径优先级与 8s 超时。
- `src/panel-static.test.ts`：HTML 面板沙箱红线（无外链 / 无 `100vh` / 无 `innerHTML` / 无 `console`）、脚本可解析、打包头像均为 128×128 PNG。
- `src/i18n.test.ts`：面板 `data-i18n`/`t()` 引用 key 在 `zh-CN` 与 `en` 字典中全覆盖且非空、英文文案无 CJK、面板/worker 无 `中文 / English` slash 混排、全量 key 集合一致、底栏精简与门牌提示/viewMode 持久化逻辑、无手动切换按钮/语言设置/运行中重判、manifest 静态 chrome 纯英文且设置与权限清单符合预期；worker 语言 locale 映射、英文快照/activity 输出无残留中文。

## 装入与验收（需老板确认权限后执行）

本仓库仅本地提交，未执行任何 `--approve` 命令。老板查看 `orca plugin inspect` 权限清单并同意后，再由 Loong/老板执行装入；装入后可用
`orca plugin open local.pixel-bot-office --panel office` 打开右侧面板，并用
`orca plugin shot <plugin-key> --panel office --width <px> --theme light|dark` 与
`orca plugin shot <plugin-key> --status-bar` 实屏截图验收。
