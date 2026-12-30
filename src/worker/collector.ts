// Pure-ish collector: discovers groups, bots and items dynamically from the Orca CLI output.
// No bot name, group name or task text is hardcoded; all CLI work is bounded (timeout + concurrency 4)
// and any single failure degrades into `snapshot.warnings`.
import type {
  BotWorkStatus,
  OfficeBlackboard,
  OfficeBot,
  OfficeItem,
  OfficeRoom,
  OfficeSnapshot,
  OfficeWorktree,
  UiLanguage
} from '../protocol'
import { emptySnapshot } from '../protocol'
import { MAX_SUMMARY_LEN, SUMMARY_READ_LIMIT, parseActivityEntries } from './activity'
import type { BotHome } from './avatar'
import { msg, toolLabel } from './i18n'

export const CLI_CONCURRENCY = 4
export const MAX_WARNINGS = 12
export const DAY_MS = 24 * 60 * 60 * 1000
const GROUP_CHAT_PREFIX = 'bot-group-member-'

export interface CollectDeps {
  /** Runs an Orca CLI command as argv and resolves its parsed JSON envelope/result. */
  runOrca: (args: string[]) => Promise<unknown>
  /** Optional read-only bot-home scan for avatar availability mapping. */
  scanBotHomes?: () => BotHome[] | Promise<BotHome[]>
}

export interface CollectOptions {
  refreshIntervalSec: number
  hideInactiveGroupsDays: number
  now?: number
  /** Display language for worker-rendered copy; defaults to zh-CN for old callers. */
  language?: UiLanguage
}

interface RawBot {
  id: string
  name: string
  agent: string
  specialty: string
  paused: boolean
}

interface RawChat {
  id: string
  title: string
  lastActivityAt: number | null
  lastTurnState: string
  lastTurnAt: number | null
  lastAsked: string
  lastSaid: string
  closed: boolean
  home: boolean
}

interface RawItem extends OfficeItem {
  uid: string
}

interface RawWorktree {
  displayName: string
  repo: string
  branch: string
  status: string
  lastActivityAt: number | null
  bot: string
  agents: string[]
}

const STATUS_LABEL_KEYS: Record<string, string> = {
  in_progress: 'status.in_progress',
  waiting: 'status.waiting',
  needs_you: 'status.needs_you',
  planned: 'status.planned',
  done: 'status.done',
  canceled: 'status.canceled',
  cancelled: 'status.cancelled'
}

function itemStatusLabel(status: string, language: UiLanguage): string {
  const key = STATUS_LABEL_KEYS[status]
  return key ? msg(language, key as Parameters<typeof msg>[1]) : status
}

const STATUS_PRIORITY: Record<string, number> = {
  needs_you: 0,
  in_progress: 1,
  waiting: 2,
  planned: 3
}

export function clipText(value: unknown, max: number): string {
  if (value == null) return ''
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? 'unknown error')
  return text
}

function resultOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    if ('result' in record && record.result && typeof record.result === 'object') {
      return record.result as Record<string, unknown>
    }
    return record
  }
  return {}
}

function parseBots(raw: unknown): RawBot[] {
  const result = resultOf(raw)
  const listValue = Array.isArray(result.bots) ? result.bots : Array.isArray(raw) ? raw : []
  const bots: RawBot[] = []
  const seen = new Set<string>()
  for (const value of listValue) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : name
    bots.push({
      id,
      name,
      agent: typeof record.agent === 'string' ? record.agent : '',
      specialty: typeof record.specialty === 'string' ? record.specialty : '',
      paused: record.paused === true
    })
  }
  return bots
}

function parseChats(raw: unknown): RawChat[] {
  const result = resultOf(raw)
  const listValue = Array.isArray(result.chats) ? result.chats : []
  const chats: RawChat[] = []
  for (const value of listValue) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id) continue
    const lastTurn =
      record.lastTurn && typeof record.lastTurn === 'object'
        ? (record.lastTurn as Record<string, unknown>)
        : null
    chats.push({
      id,
      title: typeof record.title === 'string' ? record.title.trim() : '',
      lastActivityAt: toFiniteNumber(record.lastActivityAt),
      lastTurnState: lastTurn && typeof lastTurn.state === 'string' ? lastTurn.state : '',
      lastTurnAt: lastTurn ? toFiniteNumber(lastTurn.at) : null,
      lastAsked: typeof record.lastAsked === 'string' ? record.lastAsked : '',
      lastSaid: typeof record.lastSaid === 'string' ? record.lastSaid : '',
      closed: record.closed === true,
      home: record.home === true
    })
  }
  return chats
}

function parseWorktrees(raw: unknown): RawWorktree[] {
  const result = resultOf(raw)
  const listValue = Array.isArray(result.worktrees) ? result.worktrees : []
  const worktrees: RawWorktree[] = []
  for (const value of listValue) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const displayName = typeof record.displayName === 'string' ? record.displayName.trim() : ''
    const bot = typeof record.bot === 'string' ? record.bot.trim() : ''
    const repo = typeof record.repo === 'string' ? record.repo.trim() : ''
    if (!displayName && !bot && !repo) continue
    const agents = Array.isArray(record.agents)
      ? record.agents
          .map((agent) =>
            agent && typeof agent === 'object'
              ? String((agent as Record<string, unknown>).conversationName ?? '')
              : ''
          )
          .filter(Boolean)
      : []
    const branchRaw = typeof record.branch === 'string' ? record.branch.trim() : ''
    worktrees.push({
      displayName,
      repo,
      branch: branchRaw.replace(/^refs\/heads\//, ''),
      status:
        typeof record.status === 'string'
          ? record.status
          : typeof record.workspaceStatus === 'string'
            ? record.workspaceStatus
            : '',
      lastActivityAt: toFiniteNumber(record.lastActivityAt),
      bot,
      agents
    })
  }
  return worktrees
}

function parseItem(
  raw: unknown,
  fallbackOwner: string,
  fallbackChatTitle: string,
  language: UiLanguage
): RawItem | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const status = typeof record.status === 'string' ? record.status : 'planned'
  if (status === 'done' || status === 'canceled' || status === 'cancelled') return null
  const numberValue = toFiniteNumber(record.number)
  const number = numberValue === null ? 0 : Math.trunc(numberValue)
  const title = clipText(record.title, 120)
  const ownerName =
    record.owner && typeof record.owner === 'object'
      ? clipText((record.owner as Record<string, unknown>).name, 60)
      : ''
  const assigneeName =
    record.assignee && typeof record.assignee === 'object'
      ? clipText((record.assignee as Record<string, unknown>).name, 60)
      : typeof record.assignee === 'string'
        ? clipText(record.assignee, 60)
        : ''
  const chatTitle =
    record.chat && typeof record.chat === 'object'
      ? clipText((record.chat as Record<string, unknown>).title, 60)
      : clipText(record.chatTitle, 60)
  const chatId =
    record.chat && typeof record.chat === 'object'
      ? typeof (record.chat as Record<string, unknown>).id === 'string'
        ? ((record.chat as Record<string, unknown>).id as string)
        : ''
      : ''
  const waitRecord = record.wait
  const waitText =
    waitRecord && typeof waitRecord === 'object'
      ? (waitRecord as Record<string, unknown>).text
      : waitRecord
  const questionRecord = record.question
  let questionText = ''
  if (questionRecord && typeof questionRecord === 'object') {
    const question = questionRecord as Record<string, unknown>
    questionText =
      typeof question.gist === 'string' && question.gist.trim()
        ? question.gist
        : typeof question.text === 'string'
          ? question.text
          : ''
  }
  const uid =
    typeof record.uid === 'string' && record.uid
      ? record.uid
      : typeof record.id === 'string' && record.id
        ? record.id
        : `item-${number}`
  const updatedAt =
    toFiniteNumber(record.updatedAt) ??
    toFiniteNumber(record.lastActivityAt) ??
    toFiniteNumber(record.createdAt)
  return {
    uid,
    number,
    title,
    doneMeans: clipText(record.doneMeans, 160),
    status,
    statusLabel: itemStatusLabel(status, language),
    wait: clipText(waitText, 140),
    question: clipText(questionText, 140),
    chatTitle: chatTitle || clipText(fallbackChatTitle, 60),
    chatId,
    ownerName: ownerName || clipText(fallbackOwner, 60),
    assigneeName,
    updatedAt
  }
}

function parseItems(raw: unknown, ownerName: string, language: UiLanguage): RawItem[] {
  const result = resultOf(raw)
  const listValue = Array.isArray(result.items) ? result.items : []
  const items: RawItem[] = []
  for (const value of listValue) {
    const item = parseItem(value, ownerName, '', language)
    if (item) items.push(item)
  }
  return items
}

type LimitedResult = { ok: true; value: unknown } | { ok: false; error: string }

async function runLimited(
  tasks: Array<() => Promise<unknown>>,
  limit: number
): Promise<LimitedResult[]> {
  const results: LimitedResult[] = new Array(tasks.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= tasks.length) return
      try {
        results[index] = { ok: true, value: await tasks[index]() }
      } catch (error) {
        results[index] = { ok: false, error: errorText(error) }
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, tasks.length)) }, () => worker())
  await Promise.all(workers)
  return results
}

function hashKey(input: string): string {
  let hash = 2166136261
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function sortItems(items: RawItem[]): RawItem[] {
  return items
    .slice()
    .sort((left, right) => {
      const priority =
        (STATUS_PRIORITY[left.status] ?? 9) - (STATUS_PRIORITY[right.status] ?? 9)
      if (priority !== 0) return priority
      const updated = (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
      if (updated !== 0) return updated
      return right.number - left.number
    })
}

function buildBlackboard(
  title: string,
  kind: 'group' | 'solo',
  memberCount: number,
  workingCount: number,
  items: RawItem[],
  language: UiLanguage
): { board: OfficeBlackboard; needsYouCount: number; waitingCount: number } {
  const sorted = sortItems(items)
  const top = sorted[0]
  const needsYou = sorted.find((item) => item.status === 'needs_you')
  const waiting = sorted.find((item) => item.status === 'waiting')
  const needsYouCount = sorted.filter((item) => item.status === 'needs_you').length
  const waitingCount = sorted.filter((item) => item.status === 'waiting').length
  const itemCount = sorted.length
  const idleCount = Math.max(0, memberCount - workingCount)

  const mission = top
    ? msg(language, 'board.missionItem', { number: top.number, title: clipText(top.title, 56) })
    : kind === 'solo'
      ? msg(language, 'board.missionSolo', { members: memberCount })
      : msg(language, 'board.missionEmpty', { title: clipText(title, 24) })

  const progress =
    workingCount > 0
      ? msg(language, 'board.progressWorking', { working: workingCount, idle: idleCount, items: itemCount })
      : msg(language, 'board.progressIdle', { members: memberCount, items: itemCount })

  let wait: string
  let tone: OfficeBlackboard['tone']
  if (needsYou) {
    const detail = clipText(needsYou.question || needsYou.wait || needsYou.title, 46)
    wait = msg(language, 'board.waitNeedsYou', { number: needsYou.number, detail })
    tone = 'needs_you'
  } else if (waiting) {
    const detail = clipText(waiting.wait || waiting.question || waiting.title, 52)
    wait = msg(language, 'board.waitWaiting', { number: waiting.number, detail })
    tone = 'waiting'
  } else if (workingCount > 0) {
    wait = msg(language, 'board.waitWorking', { working: workingCount })
    tone = 'working'
  } else {
    wait = msg(language, 'board.waitIdle')
    tone = 'idle'
  }

  return {
    board: { mission, progress, wait, tone },
    needsYouCount,
    waitingCount
  }
}

function pickWorktree(botName: string, worktrees: RawWorktree[]): OfficeWorktree | null {
  const matches = worktrees.filter(
    (worktree) => worktree.bot === botName || worktree.displayName === botName
  )
  if (matches.length === 0) return null
  matches.sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))
  const best = matches[0]
  return {
    name: clipText(best.displayName || best.repo || best.branch, 60),
    repo: clipText(best.repo, 40),
    branch: clipText(best.branch, 60),
    status: clipText(best.status, 24),
    updatedAt: best.lastActivityAt
  }
}

function bubbleFor(status: BotWorkStatus, paused: boolean, language: UiLanguage): string {
  if (status === 'needs_you') return msg(language, 'bubble.needs_you')
  if (status === 'working') return msg(language, 'bubble.working')
  if (status === 'waiting') return msg(language, 'bubble.waiting')
  if (paused) return msg(language, 'bubble.paused')
  return msg(language, 'bubble.idle')
}

function latestActivity(chats: RawChat[]): number | null {
  let best: number | null = null
  for (const chat of chats) {
    if (chat.lastActivityAt !== null && (best === null || chat.lastActivityAt > best)) {
      best = chat.lastActivityAt
    }
  }
  return best
}

export async function collectOfficeSnapshot(
  deps: CollectDeps,
  options: CollectOptions
): Promise<OfficeSnapshot> {
  const now = options.now ?? Date.now()
  const refreshIntervalSec = options.refreshIntervalSec
  const hideInactiveGroupsDays = options.hideInactiveGroupsDays
  const language: UiLanguage = options.language === 'en' ? 'en' : 'zh-CN'
  const warnings: string[] = []
  const warn = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) warnings.push(clipText(message, 170))
  }

  // 1. Bot list (root of every other query).
  let bots: RawBot[] = []
  try {
    const raw = await deps.runOrca(['bot', 'list', '--json'])
    bots = parseBots(raw)
  } catch (error) {
    warn(msg(language, 'warn.botList', { error: errorText(error) }))
  }

  // 2. Per-bot chats + items and the global worktree listing share a concurrency-4 queue.
  const tasks: Array<() => Promise<unknown>> = []
  const taskKeys: Array<{ kind: 'chats' | 'items' | 'worktrees'; bot: string }> = []
  for (const bot of bots) {
    tasks.push(() => deps.runOrca(['bot', 'chats', '--bot', bot.name, '--json']))
    taskKeys.push({ kind: 'chats', bot: bot.name })
    tasks.push(() => deps.runOrca(['bot', 'item', 'list', '--bot', bot.name, '--json']))
    taskKeys.push({ kind: 'items', bot: bot.name })
  }
  tasks.push(() => deps.runOrca(['worktree', 'ps', '--since', '24h', '--json']))
  taskKeys.push({ kind: 'worktrees', bot: '' })

  const limited = await runLimited(tasks, CLI_CONCURRENCY)

  const chatsByBot = new Map<string, RawChat[]>()
  const rawItemsByOwner = new Map<string, RawItem[]>()
  let worktrees: RawWorktree[] = []

  limited.forEach((outcome, index) => {
    const key = taskKeys[index]
    if (!key) return
    if (!outcome.ok) {
      if (key.kind === 'chats') warn(msg(language, 'warn.chats', { bot: key.bot, error: outcome.error }))
      else if (key.kind === 'items') warn(msg(language, 'warn.items', { bot: key.bot, error: outcome.error }))
      else warn(msg(language, 'warn.worktrees', { error: outcome.error }))
      return
    }
    if (key.kind === 'chats') chatsByBot.set(key.bot, parseChats(outcome.value))
    else if (key.kind === 'items') {
      rawItemsByOwner.set(key.bot, parseItems(outcome.value, key.bot, language))
    } else worktrees = parseWorktrees(outcome.value)
  })

  // 3. Optional read-only home scan (botId -> has avatar.png). Never reads secrets.
  const homeAvatarIds = new Set<string>()
  if (deps.scanBotHomes) {
    try {
      const homes = await deps.scanBotHomes()
      for (const home of homes) {
        if (home.botId && home.hasAvatar) homeAvatarIds.add(home.botId)
      }
    } catch (error) {
      warn(msg(language, 'warn.avatarScan', { error: errorText(error) }))
    }
  }

  // 4. Deduplicate active items by uid.
  const itemMap = new Map<string, RawItem>()
  for (const [owner, list] of rawItemsByOwner) {
    for (const item of list) {
      const existing = itemMap.get(item.uid)
      if (!existing) {
        itemMap.set(item.uid, item)
      } else {
        const existingUpdated = existing.updatedAt ?? 0
        const candidateUpdated = item.updatedAt ?? 0
        if (candidateUpdated > existingUpdated) itemMap.set(item.uid, item)
        else if (owner && !existing.ownerName) existing.ownerName = owner
      }
    }
  }
  const allItems = Array.from(itemMap.values())

  // 5. Dynamic group discovery: bot-group-member-* chats with the same title shared by >= 2 bots.
  interface GroupBucket {
    title: string
    byBot: Map<string, RawChat[]>
  }
  const groupBuckets = new Map<string, GroupBucket>()
  for (const bot of bots) {
    const chats = chatsByBot.get(bot.name) ?? []
    for (const chat of chats) {
      if (chat.closed) continue
      if (!chat.id.startsWith(GROUP_CHAT_PREFIX)) continue
      if (!chat.title) continue
      let bucket = groupBuckets.get(chat.title)
      if (!bucket) {
        bucket = { title: chat.title, byBot: new Map() }
        groupBuckets.set(chat.title, bucket)
      }
      const list = bucket.byBot.get(bot.name)
      if (list) list.push(chat)
      else bucket.byBot.set(bot.name, [chat])
    }
  }

  interface ActiveGroup {
    title: string
    members: string[]
    lastActivityAt: number | null
  }
  const activeGroups: ActiveGroup[] = []
  const inactiveMs = hideInactiveGroupsDays * DAY_MS
  for (const bucket of groupBuckets.values()) {
    if (bucket.byBot.size < 2) continue
    let activity: number | null = null
    for (const chats of bucket.byBot.values()) {
      const value = latestActivity(chats)
      if (value !== null && (activity === null || value > activity)) activity = value
    }
    const isActive = activity !== null && now - activity <= inactiveMs
    if (!isActive) continue
    const members = bots.filter((bot) => bucket.byBot.has(bot.name)).map((bot) => bot.name)
    if (members.length < 2) continue
    activeGroups.push({ title: bucket.title, members, lastActivityAt: activity })
  }
  activeGroups.sort((left, right) => {
    const activity = (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0)
    if (activity !== 0) return activity
    return left.title.localeCompare(right.title)
  })

  // 6. Bot status aggregation.
  const groupTitlesByBot = new Map<string, string[]>()
  for (const group of activeGroups) {
    for (const member of group.members) {
      const list = groupTitlesByBot.get(member)
      if (list) list.push(group.title)
      else groupTitlesByBot.set(member, [group.title])
    }
  }

  const botStatus = new Map<string, BotWorkStatus>()
  const botSummaries = new Map<string, OfficeBot>()
  const activityTargetByBot = new Map<string, string>()
  for (const bot of bots) {
    const chats = chatsByBot.get(bot.name) ?? []
    const openChat = chats
      .filter((chat) => !chat.closed && chat.lastTurnState === 'open')
      .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))[0]
    let summaryChat: RawChat | null = null
    for (const chat of chats) {
      if (
        !summaryChat ||
        (chat.lastActivityAt ?? 0) > (summaryChat.lastActivityAt ?? 0) ||
        ((chat.lastActivityAt ?? 0) === (summaryChat.lastActivityAt ?? 0) &&
          chat.lastTurnState === 'open')
      ) {
        summaryChat = chat
      }
    }
    const homeChat = chats.find((chat) => chat.home && !chat.closed) ?? null
    if (openChat || summaryChat) {
      activityTargetByBot.set(bot.name, (openChat ?? summaryChat)?.id ?? '')
    }
    const groupChats: Array<{ title: string; chatId: string }> = []
    for (const group of activeGroups) {
      if (!group.members.includes(bot.name)) continue
      const candidates = chats.filter(
        (chat) =>
          !chat.closed &&
          chat.id.startsWith(GROUP_CHAT_PREFIX) &&
          chat.title === group.title
      )
      if (candidates.length === 0) continue
      candidates.sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))
      groupChats.push({ title: clipText(group.title, 60), chatId: candidates[0].id })
    }
    const assigned = allItems.filter(
      (item) => item.ownerName === bot.name || item.assigneeName === bot.name
    )
    const hasNeedsYou = assigned.some((item) => item.status === 'needs_you')
    const hasWaiting = assigned.some((item) => item.status === 'waiting')
    let status: BotWorkStatus = 'idle'
    if (hasNeedsYou) status = 'needs_you'
    else if (openChat) status = 'working'
    else if (hasWaiting) status = 'waiting'
    botStatus.set(bot.name, status)

    const summary: OfficeBot = {
      id: bot.id,
      name: bot.name,
      agent: clipText(bot.agent, 30),
      specialty: clipText(bot.specialty, 80),
      paused: bot.paused,
      status,
      bubble: bubbleFor(status, bot.paused, language),
      lastActivityAt: latestActivity(chats),
      lastAsked: clipText(summaryChat?.lastAsked, 140),
      lastSaid: clipText(summaryChat?.lastSaid, 140),
      lastChatTitle: clipText(summaryChat?.title, 40),
      activeItemNumbers: assigned
        .map((item) => item.number)
        .filter((value, index, list) => list.indexOf(value) === index)
        .sort((left, right) => left - right),
      groupTitles: groupTitlesByBot.get(bot.name) ?? [],
      groupChats,
      homeChatId: homeChat?.id ?? '',
      lastChatId: summaryChat?.id ?? '',
      activitySummary: '',
      worktree: pickWorktree(bot.name, worktrees),
      hasLocalAvatar: homeAvatarIds.has(bot.id)
    }
    botSummaries.set(bot.name, summary)
  }

  // 6b. One-line activity summary for working bots only (best effort, silent '' on failure).
  const workingBots = bots.filter((bot) => botStatus.get(bot.name) === 'working')
  if (workingBots.length > 0) {
    const summaryResults = await runLimited(
      workingBots.map((bot) => async (): Promise<string> => {
        const sessionId = activityTargetByBot.get(bot.name) ?? ''
        if (!sessionId) return ''
        try {
          const raw = await deps.runOrca(['agent', 'read', sessionId, '--limit', SUMMARY_READ_LIMIT, '--json'])
          const { steps } = parseActivityEntries(raw)
          for (let index = steps.length - 1; index >= 0; index -= 1) {
            const step = steps[index]
            if (step.kind === 'tool') {
              return clipText(
                msg(language, 'summary.toolPrefix', { label: toolLabel(step.toolName, language) }),
                MAX_SUMMARY_LEN
              )
            }
          }
          for (let index = steps.length - 1; index >= 0; index -= 1) {
            const step = steps[index]
            if (step.kind === 'message') return clipText(step.label, 40)
          }
          return ''
        } catch {
          return ''
        }
      }),
      CLI_CONCURRENCY
    )
    workingBots.forEach((bot, index) => {
      const outcome = summaryResults[index]
      const summary = botSummaries.get(bot.name)
      if (summary) summary.activitySummary = outcome && outcome.ok ? String(outcome.value ?? '') : ''
    })
  }

  // 7. Build rooms: one per active group + solo studio for ungrouped bots.
  const rooms: OfficeRoom[] = []
  const usedKeys = new Set<string>()
  const groupedBots = new Set<string>()
  const groupAssignedUids = new Set<string>()

  for (const group of activeGroups) {
    let key = `group:${hashKey(group.title)}`
    let suffix = 1
    while (usedKeys.has(key)) {
      key = `group:${hashKey(group.title)}-${suffix}`
      suffix += 1
    }
    usedKeys.add(key)

    const memberBots: OfficeBot[] = []
    for (const bot of bots) {
      if (!group.members.includes(bot.name)) continue
      groupedBots.add(bot.name)
      const summary = botSummaries.get(bot.name)
      if (summary) memberBots.push(summary)
    }
    const groupTitle = group.title.trim().toLowerCase()
    const roomItems = sortItems(
      allItems.filter((item) => item.chatTitle && item.chatTitle.trim().toLowerCase() === groupTitle)
    )
    for (const item of roomItems) groupAssignedUids.add(item.uid)
    const workingCount = memberBots.filter((bot) => bot.status === 'working').length
    const built = buildBlackboard(group.title, 'group', memberBots.length, workingCount, roomItems, language)
    rooms.push({
      key,
      title: clipText(group.title, 60),
      kind: 'group',
      memberIds: memberBots.map((bot) => bot.id),
      itemNumbers: roomItems.map((item) => item.number),
      blackboard: built.board,
      lastActivityAt: group.lastActivityAt,
      workingCount,
      idleCount: Math.max(0, memberBots.length - workingCount),
      needsYouCount: built.needsYouCount,
      waitingCount: built.waitingCount
    })
  }

  const soloBots = bots.filter((bot) => !groupedBots.has(bot.name))
  if (soloBots.length > 0) {
    const key = 'solo'
    usedKeys.add(key)
    const memberBots = soloBots
      .map((bot) => botSummaries.get(bot.name))
      .filter((bot): bot is OfficeBot => Boolean(bot))
    const soloItems = sortItems(allItems.filter((item) => !groupAssignedUids.has(item.uid)))
    let soloActivity: number | null = null
    for (const bot of memberBots) {
      if (bot.lastActivityAt !== null && (soloActivity === null || bot.lastActivityAt > soloActivity)) {
        soloActivity = bot.lastActivityAt
      }
    }
    const workingCount = memberBots.filter((bot) => bot.status === 'working').length
    const soloTitle = msg(language, 'room.solo')
    const built = buildBlackboard(soloTitle, 'solo', memberBots.length, workingCount, soloItems, language)
    rooms.push({
      key,
      title: soloTitle,
      kind: 'solo',
      memberIds: memberBots.map((bot) => bot.id),
      itemNumbers: soloItems.map((item) => item.number),
      blackboard: built.board,
      lastActivityAt: soloActivity,
      workingCount,
      idleCount: Math.max(0, memberBots.length - workingCount),
      needsYouCount: built.needsYouCount,
      waitingCount: built.waitingCount
    })
  }

  // Group rooms first (needs_you / working / recent), solo room last.
  rooms.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'group' ? -1 : 1
    if (right.needsYouCount !== left.needsYouCount) return right.needsYouCount - left.needsYouCount
    if (right.workingCount !== left.workingCount) return right.workingCount - left.workingCount
    const activity = (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0)
    if (activity !== 0) return activity
    return left.title.localeCompare(right.title)
  })

  const botsOut = bots
    .map((bot) => botSummaries.get(bot.name))
    .filter((bot): bot is OfficeBot => Boolean(bot))

  const terms = allItems.map((item) => ({
    uid: item.uid,
    number: item.number,
    title: item.title,
    doneMeans: item.doneMeans,
    status: item.status,
    statusLabel: item.statusLabel,
    wait: item.wait,
    question: item.question,
    chatTitle: item.chatTitle,
    chatId: item.chatId,
    ownerName: item.ownerName,
    assigneeName: item.assigneeName,
    updatedAt: item.updatedAt
  }))
  terms.sort((left, right) => {
    const priority =
      (STATUS_PRIORITY[left.status] ?? 9) - (STATUS_PRIORITY[right.status] ?? 9)
    if (priority !== 0) return priority
    const updated = (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
    if (updated !== 0) return updated
    return right.number - left.number
  })

  const snapshot = emptySnapshot(now, refreshIntervalSec, hideInactiveGroupsDays, warnings, language)
  snapshot.rooms = rooms
  snapshot.bots = botsOut
  snapshot.items = terms
  snapshot.totals = {
    rooms: rooms.length,
    bots: botsOut.length,
    working: botsOut.filter((bot) => bot.status === 'working').length,
    idle: botsOut.filter((bot) => bot.status === 'idle').length,
    needsYou: terms.filter((item) => item.status === 'needs_you').length,
    waiting: terms.filter((item) => item.status === 'waiting').length,
    inProgress: terms.filter((item) => item.status === 'in_progress').length,
    planned: terms.filter((item) => item.status === 'planned').length,
    warnings: warnings.length
  }
  return snapshot
}
