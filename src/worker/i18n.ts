// Worker-side i18n: language setting resolution plus every display string the worker renders
// into snapshots, status bar items, activity steps and command results.
import type { LanguageSetting, UiLanguage } from '../protocol'

export type { LanguageSetting, UiLanguage }

export const DEFAULT_LANGUAGE_SETTING: LanguageSetting = 'auto'

export function normalizeLanguageSetting(value: unknown): LanguageSetting {
  return value === 'zh-CN' || value === 'en' || value === 'auto' ? value : DEFAULT_LANGUAGE_SETTING
}

/** zh* (zh, zh-CN, zh-TW, zh_Hans, ...) -> zh-CN, every other non-empty locale -> en. */
export function mapLocaleToLanguage(locale: unknown, fallback: UiLanguage = 'zh-CN'): UiLanguage {
  const text = String(locale ?? '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
  if (!text) return fallback
  return text === 'zh' || text.startsWith('zh-') ? 'zh-CN' : 'en'
}

export function resolveLanguage(
  setting: unknown,
  locale: unknown,
  fallback: UiLanguage = 'zh-CN'
): UiLanguage {
  const normalized = normalizeLanguageSetting(setting)
  if (normalized === 'zh-CN' || normalized === 'en') return normalized
  return mapLocaleToLanguage(locale, fallback)
}

/** Locale of the worker process environment; empty when Intl is unavailable. */
export function detectWorkerLocale(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    return typeof locale === 'string' ? locale : ''
  } catch {
    return ''
  }
}

const MESSAGES: Record<UiLanguage, Record<string, string>> = {
  'zh-CN': {
    'status.in_progress': '进行中',
    'status.waiting': '等待中',
    'status.needs_you': '待拍板',
    'status.planned': '计划中',
    'status.done': '已完成',
    'status.canceled': '已取消',
    'status.cancelled': '已取消',

    'bubble.needs_you': '📋 等老板拍板',
    'bubble.working': '⚡ 正在干活',
    'bubble.waiting': '⏳ 等待推进',
    'bubble.paused': '⏸ 已暂停',
    'bubble.idle': '☕ 空闲待命',

    'room.solo': '单兵工作室',

    'board.missionItem': '📌 总任务：#{number} {title}',
    'board.missionSolo': '📌 定位：单兵工作室 · {members} 人待命',
    'board.missionEmpty': '📌 总任务：{title} 暂无活跃任务',
    'board.progressWorking': '⚡ 进展：{working} 人干活中 · {idle} 人待命 · 活跃任务 {items} 项',
    'board.progressIdle': '✅ 进展：全员 {members} 人待命 · 活跃任务 {items} 项',
    'board.waitNeedsYou': '⏳ 大家在等：#{number} {detail}（待老板拍板）',
    'board.waitWaiting': '⏳ 大家在等：#{number} {detail}',
    'board.waitWorking': '⚡ 当前状态：{working} 人正在推进，暂无卡点',
    'board.waitIdle': '☕ 当前状态：全员空闲，待新任务',

    'warn.botList': 'bot list 失败：{error}',
    'warn.chats': 'chats({bot}) 失败：{error}',
    'warn.items': 'items({bot}) 失败：{error}',
    'warn.worktrees': 'worktree ps 失败：{error}',
    'warn.avatarScan': '扫描本地头像失败：{error}',
    'warn.collectFailed': '采集失败：{error}',

    'summary.toolPrefix': '🔧 {label}',

    'tool.execute': '执行命令',
    'tool.shell': '执行终端命令',
    'tool.bash': '执行命令',
    'tool.read': '读文件',
    'tool.write': '写文件',
    'tool.edit': '改文件',
    'tool.websearch': '网页搜索',
    'tool.subagent': '派生子代理',
    'tool.exitPlanMode': '提交方案拍板',
    'tool.find': '查找文件',
    'tool.search': '搜索内容',
    'tool.fallback': '调用工具',

    'toolState.completed': '✓ 已完成',
    'toolState.running': '⏳ 执行中',

    'error.mustBeString': '{field} 必须是字符串',
    'error.required': '{field} 不能为空',
    'error.tooLong': '{field} 过长（>{max}）',
    'error.noLeadingDash': '{field} 不允许以 - 开头',
    'error.invalidBotId': 'botId 格式不合法',
    'error.invalidSessionId': 'sessionId 格式不合法',
    'error.workspaceNotSwitched': 'Orca 主窗口未切到目标 Bot 工作区，请确认主窗口未最小化后重试',
    'error.agentList': 'agent list 失败：{error}',
    'error.agentRead': 'agent read 失败：{error}',

    'statusBar.focus': '{title}:{working}干活 {waiting}等',
    'statusBar.focusNeedsYou': ' · 待拍板{count}',
    'statusBar.focusWaiting': ' · 等待{count}',
    'statusBar.focusAllIdle': ' · 全员待命',
    'statusBar.officeBots': '像素办公室 · {bots} 位 Bot',
    'statusBar.officeEmpty': '像素办公室 · 暂无数据',
    'statusBar.warnCount': ' · ⚠{count}',
    'statusBar.tooltip': '像素办公室 · {rooms} 房间 / {bots} Bot · {working} 干活 · 待拍板 {needsYou} · 等待 {waiting}',
    'statusBar.issues': ' · ⚠ 异常({count})：{details}',
    'statusBar.issueJoin': '；',

    'command.opened': '已打开像素办公室（{pluginKey}）',
    'command.openFailed': '打开像素办公室失败：{error}',
    'command.refreshed': '像素办公室已刷新：{rooms} 房间 · {bots} Bot · {working} 干活 · 待拍板 {needsYou}',

    'cli.timeout': '{command} 超时（>{ms}ms）',
    'cli.failed': '{command} 失败: {detail}',
    'cli.argsMustBeStrings': 'orca CLI 参数必须是字符串数组',
    'cli.notFound': '找不到可用的 orca CLI：{detail}',
    'cli.launchFailed': 'orca CLI 启动失败: {detail}',
    'cli.nonJson': 'orca {command} 返回了非 JSON 输出',
    'cli.commandFailed': 'orca {command} 失败: {message}',
    'cli.commandReturnedFailure': '命令返回失败',

    'log.readSettings': 'pixel-bot-office: 读取设置失败 {error}',
    'log.collect': 'pixel-bot-office: 采集失败({reason}) {error}',
    'log.snapshotTooLarge': 'pixel-bot-office: snapshot 超过 256 KiB，跳过持久化缓存',
    'log.persistFailed': 'pixel-bot-office: 写入 lastSnapshot 失败 {error}',
    'log.statusFailed': 'pixel-bot-office: 更新状态栏失败 {error}',
    'log.postFailed': 'pixel-bot-office: 推送 snapshot 失败 {error}',
    'log.pluginListFailed': 'pixel-bot-office: plugin list 失败，使用回退 key {error}'
  },
  en: {
    'status.in_progress': 'In progress',
    'status.waiting': 'Waiting',
    'status.needs_you': 'Needs decision',
    'status.planned': 'Planned',
    'status.done': 'Done',
    'status.canceled': 'Canceled',
    'status.cancelled': 'Canceled',

    'bubble.needs_you': '📋 Needs your call',
    'bubble.working': '⚡ Working',
    'bubble.waiting': '⏳ Waiting',
    'bubble.paused': '⏸ Paused',
    'bubble.idle': '☕ Idle',

    'room.solo': 'Solo Studio',

    'board.missionItem': '📌 Mission: #{number} {title}',
    'board.missionSolo': '📌 Focus: Solo Studio · {members} on standby',
    'board.missionEmpty': '📌 Mission: {title} — no active tasks',
    'board.progressWorking': '⚡ Progress: {working} working · {idle} on standby · {items} active tasks',
    'board.progressIdle': '✅ Progress: all {members} on standby · {items} active tasks',
    'board.waitNeedsYou': '⏳ Waiting on you: #{number} {detail} (needs your decision)',
    'board.waitWaiting': '⏳ Waiting: #{number} {detail}',
    'board.waitWorking': '⚡ Status: {working} pushing ahead, no blockers',
    'board.waitIdle': '☕ Status: all idle, awaiting new tasks',

    'warn.botList': 'bot list failed: {error}',
    'warn.chats': 'chats({bot}) failed: {error}',
    'warn.items': 'items({bot}) failed: {error}',
    'warn.worktrees': 'worktree ps failed: {error}',
    'warn.avatarScan': 'Local avatar scan failed: {error}',
    'warn.collectFailed': 'Collection failed: {error}',

    'summary.toolPrefix': '🔧 {label}',

    'tool.execute': 'Run command',
    'tool.shell': 'Run shell command',
    'tool.bash': 'Run command',
    'tool.read': 'Read file',
    'tool.write': 'Write file',
    'tool.edit': 'Edit file',
    'tool.websearch': 'Web search',
    'tool.subagent': 'Spawn subagent',
    'tool.exitPlanMode': 'Submit plan for approval',
    'tool.find': 'Find files',
    'tool.search': 'Search content',
    'tool.fallback': 'Call tool',

    'toolState.completed': '✓ Completed',
    'toolState.running': '⏳ Running',

    'error.mustBeString': '{field} must be a string',
    'error.required': '{field} must not be empty',
    'error.tooLong': '{field} too long (>{max})',
    'error.noLeadingDash': '{field} must not start with -',
    'error.invalidBotId': 'botId has an invalid format',
    'error.invalidSessionId': 'sessionId has an invalid format',
    'error.workspaceNotSwitched': 'Orca main window did not switch to the target bot workspace; make sure the main window is not minimized and try again',
    'error.agentList': 'agent list failed: {error}',
    'error.agentRead': 'agent read failed: {error}',

    'statusBar.focus': '{title}: {working} working {waiting} wait',
    'statusBar.focusNeedsYou': ' · Needs you {count}',
    'statusBar.focusWaiting': ' · Waiting {count}',
    'statusBar.focusAllIdle': ' · All standby',
    'statusBar.officeBots': 'Pixel Office · {bots} bots',
    'statusBar.officeEmpty': 'Pixel Office · No data',
    'statusBar.warnCount': ' · ⚠{count}',
    'statusBar.tooltip': 'Pixel Office · {rooms} rooms / {bots} bots · {working} working · Needs you {needsYou} · Waiting {waiting}',
    'statusBar.issues': ' · ⚠ Issues({count}): {details}',
    'statusBar.issueJoin': '; ',

    'command.opened': 'Opened Pixel Office ({pluginKey})',
    'command.openFailed': 'Failed to open Pixel Office: {error}',
    'command.refreshed': 'Pixel Office refreshed: {rooms} rooms · {bots} bots · {working} working · needs you {needsYou}',

    'cli.timeout': '{command} timed out (>{ms}ms)',
    'cli.failed': '{command} failed: {detail}',
    'cli.argsMustBeStrings': 'orca CLI arguments must be a string array',
    'cli.notFound': 'No usable orca CLI found: {detail}',
    'cli.launchFailed': 'orca CLI failed to start: {detail}',
    'cli.nonJson': 'orca {command} returned non-JSON output',
    'cli.commandFailed': 'orca {command} failed: {message}',
    'cli.commandReturnedFailure': 'Command returned a failure',

    'log.readSettings': 'pixel-bot-office: failed to read settings {error}',
    'log.collect': 'pixel-bot-office: collection failed ({reason}) {error}',
    'log.snapshotTooLarge': 'pixel-bot-office: snapshot exceeds 256 KiB; skipping persisted cache',
    'log.persistFailed': 'pixel-bot-office: failed to write lastSnapshot {error}',
    'log.statusFailed': 'pixel-bot-office: failed to update status bar {error}',
    'log.postFailed': 'pixel-bot-office: failed to post snapshot {error}',
    'log.pluginListFailed': 'pixel-bot-office: plugin list failed; using fallback key {error}'
  }
}

export type MessageKey = keyof (typeof MESSAGES)['zh-CN']

export function formatMessage(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
  )
}

export function msg(
  language: UiLanguage,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const table = MESSAGES[language] ?? MESSAGES['zh-CN']
  const template = table[key] ?? MESSAGES['zh-CN'][key] ?? key
  return formatMessage(template, vars)
}

const TOOL_LABEL_KEYS: Record<string, MessageKey> = {
  execute: 'tool.execute',
  shell: 'tool.shell',
  bash: 'tool.bash',
  read_file: 'tool.read',
  read: 'tool.read',
  write_file: 'tool.write',
  write: 'tool.write',
  edit: 'tool.edit',
  edit_file: 'tool.edit',
  websearch: 'tool.websearch',
  web_search: 'tool.websearch',
  invoke_subagent: 'tool.subagent',
  task: 'tool.subagent',
  agent: 'tool.subagent',
  exit_plan_mode: 'tool.exitPlanMode',
  glob: 'tool.find',
  find: 'tool.find',
  grep: 'tool.search',
  search: 'tool.search'
}

export function toolLabel(name: unknown, language: UiLanguage = 'zh-CN'): string {
  const key = String(name ?? '').trim()
  if (!key) return msg(language, 'tool.fallback')
  const labelKey = TOOL_LABEL_KEYS[key] ?? TOOL_LABEL_KEYS[key.toLowerCase()]
  return labelKey ? msg(language, labelKey) : key
}

export function toolStateLabel(state: unknown, language: UiLanguage = 'zh-CN'): string {
  const value = String(state ?? '')
  if (value === 'completed') return msg(language, 'toolState.completed')
  if (value === 'running' || value === 'in_progress' || value === 'pending' || value === 'executing') {
    return msg(language, 'toolState.running')
  }
  return value
}

export function toolLabelsFor(language: UiLanguage): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const name of Object.keys(TOOL_LABEL_KEYS)) labels[name] = toolLabel(name, language)
  return labels
}
