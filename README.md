# 像素办公室 / Pixel Office

![Pixel Office cover](docs/cover.png)

An open-source Orca plugin that turns your multi-agent workspace into a living pixel-art office. Groups become rooms, bots become pixel workers at their desks, tasks and status cards become the green blackboard, and the status bar keeps you one click away from the live board.

一个实时自动刷新的 Orca 像素办公室看板插件：自动发现群组、Bot、任务与工作区，用暖色像素办公室呈现每个 Bot 的工作状态，并在左下角状态栏常驻入口。所有数据动态采集，不硬编码任何 Bot、群组或任务。

## Screenshots / 截图

| Light (Chinese) | Dark (Chinese) |
| --- | --- |
| ![Pixel Office panel in Chinese, light theme](docs/screenshots/office-zh-light.png) | ![Pixel Office panel in Chinese, dark theme](docs/screenshots/office-zh-dark.png) |

| Pixel office (English) | Compact list (English) |
| --- | --- |
| ![Pixel Office panel in English, light theme](docs/screenshots/office-en-light.png) | ![Compact list view in English](docs/screenshots/office-en-compact.png) |

| Bot profile card and live activity | Blackboard task board |
| --- | --- |
| ![Bot profile card with live activity stream in Chinese](docs/screenshots/office-zh-profile.png) | ![Blackboard task board and roster in Chinese](docs/screenshots/office-zh-board.png) |

## Features / 功能亮点

- **Live, flicker-free refresh (实时无闪烁刷新)** — a single-flight collector updates the board on a configurable interval and reacts to Orca workspace / agent events through a short debounce, so the panel updates in place without flashing or losing scroll position.
- **One-click jump to chat (一键跳转会话)** — click a bot in the office to open its profile card, then jump straight to its chat. The plugin activates the target bot workspace with Orca's deep link, verifies the active workspace, and opens the exact session or group room.
- **Live activity feed (实时执行流)** — the profile card and activity view show recent agent messages and tool calls with localized tool labels, working sessions first.
- **Automatic Chinese / English (中英自动匹配)** — the UI follows Orca's locale (`zh*` → 简体中文, everything else → English). No manual language toggle, no language setting; worker and panel use the same rule. Orca's own chrome labels (panel tab, commands, status bar, settings) stay concise English while the panel and worker copy follow the locale.
- **Pixel panorama and compact list (像素全景 / 紧凑列表)** — switch between the full pixel office and a compact list. Narrow panels auto-select the compact layout until you choose a view manually, and your choice is remembered.
- **Dynamic discovery (动态发现)** — groups are discovered from shared bot titles, ungrouped bots land in a solo studio, inactive groups are hidden after a configurable number of days, and the blackboard summarizes total tasks, progress and waiting / current status.
- **Details that stay useful (细节交互)** — click a bot for a retro CRT profile card, click the green blackboard for the full task board and roster, click the owner door for everything waiting on you. The panel follows Orca's light / dark theme through `--orca-*` variables.
- **Self-contained and private (自包含、无外网)** — the panel is a single self-contained HTML/CSS/JS page with no external requests and no `innerHTML`; all user-derived text is rendered with `textContent`.

## Install / 安装

### From the Orca plugin directory (推荐)

Open **Settings → Plugins**, search for **Pixel Office**, and install it. You can also use the directory page:

- <https://onorca.dev/plugins/13046434521/pixel-bot-office>
- [Open in Orca](https://orca.dev/plugins/13046434521.pixel-bot-office?catalog=community)

### From the command line

```sh
# Install the latest tagged release straight from GitHub
orca plugin install 13046434521/pixel-bot-office

# Or install from the community catalog once listed
orca plugin install 13046434521.pixel-bot-office --catalog community
```

This plugin runs a trusted worker, so Orca asks you to review and approve its permissions before enabling it. After approval, open the panel with the status bar item, the command palette (**Open Pixel Office**), or `Mod+Shift+O`:

```sh
orca plugin open 13046434521.pixel-bot-office --panel office
```

For local development, load a checkout as a development plugin:

```sh
orca plugin dev load .
```

## Permissions / 权限说明

The plugin requests only four capabilities:

| Capability | Why it is needed |
| --- | --- |
| `workspace:read` | Subscribe to `workspace.changed` / `workspace.created` / `workspace.removed` and read workspace activity through the local Orca CLI. |
| `agent:read` | Subscribe to `agent.status.changed` to refresh the office, and read bot / session activity for the profile card and activity feed. |
| `settings:own` | Read the plugin's own two settings (`refreshIntervalSec`, `hideInactiveGroupsDays`). |
| `storage:own` | Store the last snapshot in the plugin's own storage folder so the panel can render immediately on open. |

What it does **not** request or do:

- No `workspace:write`, `terminal:send`, `terminal:read`, `agent:launch`, `secrets:own`, `notifications:show`, automation or history capabilities.
- No network access, no telemetry or analytics, and no external requests from the panel.
- No writes outside the plugin's own storage and settings; CLI calls are made with `execFile` and argument arrays, never a shell string.
- The panel can only navigate to a bot chat when you explicitly click to open it.

## Settings / 设置项

Configure these under **Settings → Plugins → Pixel Office**:

| Key | Type | Default | Range | Description |
| --- | --- | --- | --- | --- |
| `refreshIntervalSec` | integer | `10` | `5`–`120` | Seconds between automatic office collections and pushes. / 自动采集并推送状态的间隔秒数。 |
| `hideInactiveGroupsDays` | integer | `7` | `1`–`90` | Groups with no activity for more than this many days are hidden from office rooms. / 超过 N 天无活动的群组自动从办公室房间隐藏。 |

## How it works / 工作原理

- `orca-plugin.json` — manifest format 2, `execution: "trusted-worker"`, minimum Orca `>=1.4.300`, four minimal capabilities.
- `src/worker/` — Node worker: `core.ts` handles single-flight collection, interval refresh, event debounce, status bar updates, snapshot persistence, commands and panel request handlers (`office.snapshot`, `office.refresh`, `office.avatar`, `office.openChat`, `office.activity`); `collector.ts` discovers bots, chats, tasks, groups and worktrees concurrently (max 4) and degrades gracefully with `warnings`; `cli.ts` calls the local Orca CLI with `execFile` and an 8-second timeout; `i18n.ts` provides worker-side Chinese / English copy.
- `src/panel/index.html` — self-contained HTML/CSS/JS panel with the pixel office scene, CRT profile card, blackboard, owner door, compact list, theme variables and locale dictionary.
- `src/protocol.ts` — typed panel ↔ worker message protocol.
- `src/panel/assets/avatars/` — optional bundled 128×128 bot avatars; newer bots are loaded lazily from the local bot profile, falling back to a built-in pixel robot SVG.

No bot names, group names or task text are hardcoded.

## Development & testing / 开发与测试

Requires Orca `>=1.4.300` and Node.js 20.6+ for running the tooling:

```sh
# Generate Orca plugin TypeScript typings into .orca/types (gitignored)
orca plugin types .

# Type-check
tsc --noEmit -p .

# Validate manifest, files and images
orca plugin validate .

# Show contributions, permissions and content hash
orca plugin inspect . --json

# Run the plugin's own test suite (collector, worker, panel static checks, i18n)
orca plugin test . --json

# Validate and render/check panels
orca plugin check . --json

# Print the catalog release entry for the committed HEAD
orca plugin release-entry . --json
```

Take a fresh panel screenshot for the listing at 1280×932 (or wider):

```sh
orca plugin shot <plugin-key> --panel office --theme light --width 1280 \
  --out docs/screenshots/office-zh-light.png
```

The test suite covers dynamic group discovery, status aggregation, inactive-group filtering, CLI argument safety, snapshot size limits, worker request handlers (`office.snapshot`, `office.refresh`, `office.avatar`, `office.openChat`, `office.activity`), event debounce and single-flight behavior, status bar text limits, panel sandbox rules (no external links, no `100vh`, no `innerHTML`, no `console`), avatar sizes, i18n key coverage and locale resolution.

## License

[MIT](LICENSE) © 2026 jiatianlong
