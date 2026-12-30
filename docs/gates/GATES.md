# 门禁实跑记录（pixel-bot-office）

所有命令均在 `G:\OrcaPlugins\pixel-bot-office` 执行；最终记录见同目录 `exit-codes.json`、`*.json`、`*.log`。

| 门禁 | 命令 | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| TypeScript | `tsc --noEmit -p .` | 0 | 无类型错误（`tsc.log`） |
| Manifest 校验 | `orca plugin validate G:\OrcaPlugins\pixel-bot-office --json` | 0 | `valid: true`，无错误（`validate.json`） |
| 单测 | `orca plugin test G:\OrcaPlugins\pixel-bot-office --json` | 0 | 4 个测试文件、35 例全通过，0 失败（`test.json`、`test-tap.log`） |
| 插件检查 | `orca plugin check G:\OrcaPlugins\pixel-bot-office --json` | 未重跑 | 本轮按约束不运行会打开/占用 Orca 窗口的 `check`；沿用上次通过结果（`check.json`），面板沙箱静态检查见 `src/panel-static.test.ts` |
| 权限清单 | `orca plugin inspect G:\OrcaPlugins\pixel-bot-office --json` | 0 | 完整输出已保存于 `inspect.json` |

## 测试覆盖摘要

- `src/collector.test.ts`（7 例）：动态群组发现（`bot-group-member-*` 且 ≥2 Bot 共享 title）、单兵工作室归类、状态聚合、`needs_you`/`waiting`/`working` 优先级与 3 行黑板摘要、长期不活跃群组过滤、局部子命令失败降级与 warnings、XSS 敏感字符原样透传、零硬编码、CLI argv 无 shell、并发 ≤4、快照 ≤30KB 目标且 <256KiB。
- `src/worker.test.ts`（9 例）：`mountWorker` 下 `office.snapshot` / `office.refresh` / `office.avatar`（未找到、原始/输出超限、异常）、事件 1.5s 防抖、并发单飞与挂起补跑一次、状态栏文案 ≤64 与 tone 分级、`office.snapshot` <256KiB 且无头像 base64、`pixel-bot-office.open` 插件 key 发现与回退、`pixel-bot-office.refresh` 统计文案、`deactivate()` 清理定时器与订阅、CLI 路径优先级与 8s 超时。
- `src/panel-static.test.ts`（2 例）：HTML 面板无外链/无 `100vh`/无 `innerHTML`/无 `console`、内联脚本可解析、关键视觉与交互选择器存在、打包头像均为 128×128 PNG。
- `src/i18n.test.ts`（6 例）：面板/worker 字典 key 全覆盖且非空、英文无 CJK、无中英 slash 混排、底栏精简与门牌提示首次显示/持久化隐藏、viewMode 持久化（仅未选择时走 auto）、无手动语言切换/语言设置/运行中重判、manifest 静态 chrome 纯英文且无混排、权限不变；worker 环境 locale 自动映射、英文快照/activity 标签与错误文案本地化。

## `inspect` 权限清单（完整 `inspect.json` 见同目录）

- Plugin key：`local.pixel-bot-office`
- Execution：`trusted-worker`
- Capabilities（仅 4 项最小权限）：
  - `workspace:read`
  - `agent:read`
  - `settings:own`
  - `storage:own`
- Contributions：面板 `Pixel Office`（`office`，HTML，`whenHidden: keep`）；命令 `Open Pixel Office` / `Refresh Pixel Office`；快捷键 `Mod+Shift+O`；事件 `agent.status.changed` / `workspace.changed` / `workspace.created` / `workspace.removed`；左侧状态栏项 `office-status`（初始 `Syncing office...`，运行中 worker 按 locale 更新）。

未执行任何 `--approve` / `install` / `enable` 命令，未 `git push`。
