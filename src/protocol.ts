// Panel <-> worker contract for the live Pixel Office board.
// Both sides read these types; the HTML panel talks to the worker through the declared names below.

export type BotWorkStatus = 'working' | 'needs_you' | 'waiting' | 'idle'

/** UI languages the panel and worker render copy in. */
export type UiLanguage = 'zh-CN' | 'en'

/** Plugin setting values: explicit language, or `auto` (panel/worker environment locale). */
export type LanguageSetting = 'auto' | 'zh-CN' | 'en'

export interface OfficeWorktree {
  name: string
  repo: string
  branch: string
  status: string
  updatedAt: number | null
}

export interface OfficeBotGroupChat {
  title: string
  chatId: string
}

export interface OfficeBot {
  id: string
  name: string
  agent: string
  specialty: string
  paused: boolean
  status: BotWorkStatus
  bubble: string
  lastActivityAt: number | null
  lastAsked: string
  lastSaid: string
  lastChatTitle: string
  activeItemNumbers: number[]
  groupTitles: string[]
  /** Active-group chats of this bot: group title -> the bot's open `bot-group-member-*` session id. */
  groupChats: OfficeBotGroupChat[]
  /** The bot's home chat id (`home === true`, not closed); '' when absent. */
  homeChatId: string
  /** Chat id backing lastChatTitle / lastAsked / lastSaid; '' when absent. */
  lastChatId: string
  /** One-line latest action label for working bots ('' otherwise, <= 60 chars). */
  activitySummary: string
  worktree: OfficeWorktree | null
  hasLocalAvatar: boolean
}

export interface OfficeItem {
  uid: string
  number: number
  title: string
  doneMeans: string
  status: string
  statusLabel: string
  wait: string
  question: string
  chatTitle: string
  /** Chat id the item belongs to ('' when unknown); powers one-click chat jumps. */
  chatId: string
  ownerName: string
  assigneeName: string
  updatedAt: number | null
}

export interface OfficeBlackboard {
  mission: string
  progress: string
  wait: string
  tone: 'needs_you' | 'waiting' | 'working' | 'idle'
}

export interface OfficeRoom {
  key: string
  title: string
  kind: 'group' | 'solo'
  memberIds: string[]
  itemNumbers: number[]
  blackboard: OfficeBlackboard
  lastActivityAt: number | null
  workingCount: number
  idleCount: number
  needsYouCount: number
  waitingCount: number
}

export interface OfficeTotals {
  rooms: number
  bots: number
  working: number
  idle: number
  needsYou: number
  waiting: number
  inProgress: number
  planned: number
  warnings: number
}

export interface OfficeSnapshot {
  version: 1
  generatedAt: number
  refreshIntervalSec: number
  hideInactiveGroupsDays: number
  /** Language the worker rendered display copy in; older snapshots omit it (panel falls back). */
  language?: UiLanguage
  rooms: OfficeRoom[]
  bots: OfficeBot[]
  items: OfficeItem[]
  warnings: string[]
  totals: OfficeTotals
}

export interface AvatarResponse {
  found: boolean
  botId: string
  mimeType?: 'image/png'
  bytes?: number
  dataUrl?: string
  reason?: 'not_found' | 'too_large' | 'error'
}

export interface OpenChatResponse {
  ok: boolean
  message?: string
  error?: string
}

export interface ActivitySession {
  sessionId: string
  title: string
  state: string
  updatedAt: number | null
}

/** Worker -> panel activity stream. `steps` is in chronological order (oldest first);
 *  the panel renders it reversed so the newest action stays on top. */
export type ActivityStep =
  | { kind: 'message'; label: string }
  | {
      kind: 'tool'
      toolName: string
      toolState: string
      /** Pre-translated labels (present when the panel asked with an explicit `language`). */
      toolLabel?: string
      toolStateLabel?: string
    }

export interface ActivityResponse {
  ok: boolean
  sessions: ActivitySession[]
  sessionId: string
  state: string
  steps: ActivityStep[]
  /** Language the worker rendered display copy in; older responses omit it. */
  language?: UiLanguage
  error?: string
}

export function emptySnapshot(
  now: number,
  refreshIntervalSec: number,
  hideInactiveGroupsDays: number,
  warnings: string[] = [],
  language: UiLanguage = 'zh-CN'
): OfficeSnapshot {
  return {
    version: 1,
    generatedAt: now,
    refreshIntervalSec,
    hideInactiveGroupsDays,
    language,
    rooms: [],
    bots: [],
    items: [],
    warnings: warnings.slice(0, 12),
    totals: {
      rooms: 0,
      bots: 0,
      working: 0,
      idle: 0,
      needsYou: 0,
      waiting: 0,
      inProgress: 0,
      planned: 0,
      warnings: Math.min(warnings.length, 12)
    }
  }
}

declare module 'orca' {
  interface PluginRequests {
    /** Latest snapshot; pass `{ refresh: true }` to force a collection first. */
    'office.snapshot': { input: { refresh?: boolean } | undefined; output: OfficeSnapshot }
    /** Trigger an immediate collection and answer with the fresh snapshot. */
    'office.refresh': { output: OfficeSnapshot }
    /** Fetch one local avatar for a bot that has no packed thumbnail (bounded to <= 512 KB). */
    'office.avatar': { input: { botId: string }; output: AvatarResponse }
    /** Jump the Orca main window to a bot chat: `orca bot chats open <chatId> --bot <botName> --focus`. */
    'office.openChat': {
      input: { botName: string; chatId: string; botId?: string; language?: UiLanguage }
      output: OpenChatResponse
    }
    /** Read the live execution stream of a bot session (agent list + agent read, newest-first at the panel). */
    'office.activity': {
      input: { botName: string; sessionId?: string; language?: UiLanguage }
      output: ActivityResponse
    }
  }
  interface PluginPanelEvents {
    /** Pushed to every open panel after each collection, and stored as `lastSnapshot`. */
    'office.snapshot': OfficeSnapshot
  }
}
