// Panel-request handlers backed by the official Orca CLI and `orca://bot/` deep link.
// No private DB / jsonl / protobuf parsing, no thinking-text reads.
import { execFile } from 'node:child_process'
import type {
  ActivityResponse,
  ActivitySession,
  ActivityStep,
  OpenChatResponse,
  UiLanguage
} from '../protocol'
import {
  msg,
  toolLabel as translateToolLabel,
  toolLabelsFor,
  toolStateLabel as translateToolStateLabel
} from './i18n'

export const MAX_BOT_NAME_LEN = 100
export const MAX_CHAT_ID_LEN = 200
export const MAX_SESSION_ID_LEN = 120
export const MAX_ACTIVITY_SESSIONS = 10
export const ACTIVITY_READ_LIMIT = '30'
export const SUMMARY_READ_LIMIT = '10'
export const MAX_MESSAGE_LEN = 240
export const MAX_SUMMARY_LEN = 60

export interface ActivityDeps {
  runOrca: (args: string[]) => Promise<unknown>
  openProtocolUrl?: (url: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  /** Default display language when a request does not carry an explicit `language`. */
  language?: UiLanguage
}

const BOT_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/
const MAX_WORKSPACE_POLLS = 30
const WORKSPACE_POLL_INTERVAL_MS = 150

function defaultOpenProtocolUrl(url: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const launcher =
        process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
      execFile(launcher, [url], { timeout: 5000, windowsHide: true }, () => resolve())
    } catch {
      resolve()
    }
  })
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(() => resolve(), ms)
  })
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error ?? 'unknown error')
}

function clipText(value: unknown, max: number): string {
  if (value == null) return ''
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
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

/** Shared tool-name -> short Chinese label map (kept in sync with the panel copy). */
export const TOOL_LABELS: Record<string, string> = toolLabelsFor('zh-CN')

export function toolLabel(name: unknown, language: UiLanguage = 'zh-CN'): string {
  return translateToolLabel(name, language)
}

export function toolStateLabel(state: unknown, language: UiLanguage = 'zh-CN'): string {
  return translateToolStateLabel(state, language)
}

function explicitLanguage(value: unknown): UiLanguage | null {
  return value === 'zh-CN' || value === 'en' ? value : null
}

export interface ValidatedName {
  ok: true
  value: string
}

export interface InvalidName {
  ok: false
  error: string
}

/** Non-empty, length-capped and never starts with '-' (flag-injection guard). */
export function validateCliValue(
  value: unknown,
  field: string,
  max: number,
  language: UiLanguage = 'zh-CN'
): ValidatedName | InvalidName {
  if (typeof value !== 'string') return { ok: false, error: msg(language, 'error.mustBeString', { field }) }
  const trimmed = value.trim()
  if (!trimmed) return { ok: false, error: msg(language, 'error.required', { field }) }
  if (trimmed.length > max) return { ok: false, error: msg(language, 'error.tooLong', { field, max }) }
  if (trimmed.startsWith('-')) return { ok: false, error: msg(language, 'error.noLeadingDash', { field }) }
  return { ok: true, value: trimmed }
}

function objectArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? (value.filter((item) => item && typeof item === 'object') as Record<string, unknown>[])
    : []
}

function activeWorkspaceKey(raw: unknown): string {
  const windows = objectArray(resultOf(raw).windows)
  const win =
    windows.find((item) => item.windowKey === 'main') ||
    windows.find((item) => item.focused === true) ||
    windows[0]
  if (!win || !win.view || typeof win.view !== 'object') return ''
  const active = (win.view as Record<string, unknown>).activeWorkspace
  if (!active || typeof active !== 'object') return ''
  const key = (active as Record<string, unknown>).workspaceKey
  return typeof key === 'string' ? key : ''
}

export async function handleOpenChat(deps: ActivityDeps, input: unknown): Promise<OpenChatResponse> {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const language = explicitLanguage(record.language) ?? deps.language ?? 'zh-CN'
  const botName = validateCliValue(record.botName, 'botName', MAX_BOT_NAME_LEN, language)
  if (!botName.ok) return { ok: false, error: botName.error }
  const chatId = validateCliValue(record.chatId, 'chatId', MAX_CHAT_ID_LEN, language)
  if (!chatId.ok) return { ok: false, error: chatId.error }
  let botId = ''
  if (record.botId !== undefined && record.botId !== '') {
    if (typeof record.botId !== 'string' || !BOT_ID_RE.test(record.botId)) {
      return { ok: false, error: msg(language, 'error.invalidBotId') }
    }
    botId = record.botId
  }
  try {
    if (!botId) {
      const listed = await deps.runOrca(['bot', 'list', '--json'])
      const found = objectArray(resultOf(listed).bots).find((item) => item.name === botName.value)
      if (found && typeof found.id === 'string' && BOT_ID_RE.test(found.id)) botId = found.id
    }

    let targetWorkspaceKey = ''
    try {
      const agents = objectArray(resultOf(await deps.runOrca(['agent', 'list', '--json'])).agents)
      const mine = agents.find(
        (item) =>
          item.workspace === botName.value &&
          typeof item.worktreeId === 'string' &&
          String(item.worktreeId).startsWith('folder:')
      )
      if (mine) targetWorkspaceKey = String(mine.worktreeId)
    } catch {
      // worktreeId hint is optional; deep link still resolves the workspace
    }

    if (botId) {
      let currentKey = ''
      try {
        currentKey = activeWorkspaceKey(await deps.runOrca(['window', 'list', '--json']))
      } catch {
        currentKey = ''
      }
      if (!targetWorkspaceKey || currentKey !== targetWorkspaceKey) {
        const initialKey = currentKey
        const openUrl = deps.openProtocolUrl ?? defaultOpenProtocolUrl
        const sleep = deps.sleep ?? defaultSleep
        await openUrl(`orca://bot/${botId}`)
        for (let attempt = 0; attempt < MAX_WORKSPACE_POLLS; attempt++) {
          await sleep(WORKSPACE_POLL_INTERVAL_MS)
          currentKey = activeWorkspaceKey(await deps.runOrca(['window', 'list', '--json']))
          if (targetWorkspaceKey ? currentKey === targetWorkspaceKey : currentKey.startsWith('folder:') && currentKey !== initialKey) {
            break
          }
        }
        if (targetWorkspaceKey && currentKey !== targetWorkspaceKey) {
          return { ok: false, error: msg(language, 'error.workspaceNotSwitched') }
        }
      }
    }

    await deps.runOrca(['bot', 'chats', 'open', chatId.value, '--bot', botName.value, '--focus'])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: clipText(errorText(error), 160) }
  }
}

interface RawAgentEntry {
  orcaSessionId: string
  title: string
  state: string
  updatedAt: number | null
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function pickBotSessions(raw: unknown, botName: string, requestedSessionId: string): ActivitySession[] {
  const result = resultOf(raw)
  const list = Array.isArray(result.agents) ? result.agents : []
  const matches: ActivitySession[] = []
  const fallback: ActivitySession[] = []
  for (const value of list) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const sessionId = typeof record.orcaSessionId === 'string' ? record.orcaSessionId.trim() : ''
    if (!sessionId) continue
    const entry: RawAgentEntry = {
      orcaSessionId: sessionId,
      title: clipText(record.title, 60),
      state: String(record.state ?? '').slice(0, 20),
      updatedAt: toFiniteNumber(record.updatedAt)
    }
    const session: ActivitySession = {
      sessionId: entry.orcaSessionId,
      title: entry.title,
      state: entry.state,
      updatedAt: entry.updatedAt
    }
    if (record.workspace === botName) {
      matches.push(session)
      continue
    }
    if (
      entry.title === botName ||
      (requestedSessionId && entry.orcaSessionId === requestedSessionId)
    ) {
      fallback.push(session)
    }
  }
  const chosen = matches.length > 0 ? matches : fallback
  chosen.sort((left, right) => {
    const working = (right.state === 'working' ? 1 : 0) - (left.state === 'working' ? 1 : 0)
    if (working !== 0) return working
    return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
  })
  return chosen.slice(0, MAX_ACTIVITY_SESSIONS)
}

export function parseActivityEntries(raw: unknown): { state: string; steps: ActivityStep[] } {
  const result = resultOf(raw)
  const state = typeof result.state === 'string' && result.state ? result.state.slice(0, 20) : 'unknown'
  const entries = Array.isArray(result.entries) ? result.entries : []
  const steps: ActivityStep[] = []
  for (const value of entries) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    if (record.kind === 'tool') {
      steps.push({
        kind: 'tool',
        toolName: String(record.name ?? '').slice(0, 40),
        toolState: String(record.state ?? '').slice(0, 20)
      })
      continue
    }
    if (record.kind === 'message' && record.role === 'assistant') {
      const text = clipText(record.text, MAX_MESSAGE_LEN)
      if (!text || text.toUpperCase() === 'NO_REPLY') continue
      steps.push({ kind: 'message', label: text })
    }
  }
  return { state, steps }
}

function isSessionIdSafe(sessionId: string): boolean {
  if (!sessionId || sessionId.length > MAX_SESSION_ID_LEN) return false
  if (sessionId.startsWith('-')) return false
  return /^[A-Za-z0-9_.:-]+$/.test(sessionId)
}

export async function handleActivity(deps: ActivityDeps, input: unknown): Promise<ActivityResponse> {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const explicit = explicitLanguage(record.language)
  const language = explicit ?? deps.language ?? 'zh-CN'
  // Older callers omit `language`; keep their exact response shape, while an explicit language
  // (always sent by the panel) gets pre-translated step labels plus the language echo.
  const localizedSteps = explicit !== null
  const baseExtra: { language?: UiLanguage } = explicit ? { language: explicit } : {}
  const botName = validateCliValue(record.botName, 'botName', MAX_BOT_NAME_LEN, language)
  if (!botName.ok) {
    return { ok: false, error: botName.error, sessions: [], sessionId: '', state: 'unknown', steps: [], ...baseExtra }
  }
  let requestedSessionId = ''
  if (record.sessionId !== undefined && record.sessionId !== null && record.sessionId !== '') {
    const session = validateCliValue(record.sessionId, 'sessionId', MAX_SESSION_ID_LEN, language)
    if (!session.ok) {
      return { ok: false, error: session.error, sessions: [], sessionId: '', state: 'unknown', steps: [], ...baseExtra }
    }
    if (!isSessionIdSafe(session.value)) {
      return {
        ok: false,
        error: msg(language, 'error.invalidSessionId'),
        sessions: [],
        sessionId: '',
        state: 'unknown',
        steps: [],
        ...baseExtra
      }
    }
    requestedSessionId = session.value
  }

  let sessions: ActivitySession[] = []
  try {
    const listed = await deps.runOrca(['agent', 'list', '--json'])
    sessions = pickBotSessions(listed, botName.value, requestedSessionId)
  } catch (error) {
    return {
      ok: false,
      error: clipText(msg(language, 'error.agentList', { error: errorText(error) }), 160),
      sessions: [],
      sessionId: '',
      state: 'unknown',
      steps: [],
      ...baseExtra
    }
  }
  if (sessions.length === 0) {
    return { ok: true, sessions: [], sessionId: '', state: 'done', steps: [], ...baseExtra }
  }

  let target = requestedSessionId
  if (!target || !sessions.some((session) => session.sessionId === target)) {
    const working = sessions.find((session) => session.state === 'working')
    target = (working ?? sessions[0]).sessionId
  }

  try {
    const read = await deps.runOrca(['agent', 'read', target, '--limit', ACTIVITY_READ_LIMIT, '--json'])
    const parsed = parseActivityEntries(read)
    const steps = localizedSteps ? localizeSteps(parsed.steps, language) : parsed.steps
    return { ok: true, sessions, sessionId: target, state: parsed.state, steps, ...baseExtra }
  } catch (error) {
    return {
      ok: false,
      error: clipText(msg(language, 'error.agentRead', { error: errorText(error) }), 160),
      sessions,
      sessionId: target,
      state: 'unknown',
      steps: [],
      ...baseExtra
    }
  }
}

function localizeSteps(steps: ActivityStep[], language: UiLanguage): ActivityStep[] {
  return steps.map((step) =>
    step.kind === 'tool'
      ? {
          ...step,
          toolLabel: toolLabel(step.toolName, language),
          toolStateLabel: toolStateLabel(step.toolState, language)
        }
      : step
  )
}
