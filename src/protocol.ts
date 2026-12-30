// Panel <-> worker contract for the live Pixel Office board.
// Both sides read these types; the HTML panel talks to the worker through the declared names below.

export type BotWorkStatus = 'working' | 'needs_you' | 'waiting' | 'idle'

export interface OfficeWorktree {
  name: string
  repo: string
  branch: string
  status: string
  updatedAt: number | null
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

export function emptySnapshot(
  now: number,
  refreshIntervalSec: number,
  hideInactiveGroupsDays: number,
  warnings: string[] = []
): OfficeSnapshot {
  return {
    version: 1,
    generatedAt: now,
    refreshIntervalSec,
    hideInactiveGroupsDays,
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
  }
  interface PluginPanelEvents {
    /** Pushed to every open panel after each collection, and stored as `lastSnapshot`. */
    'office.snapshot': OfficeSnapshot
  }
}
