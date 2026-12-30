// Worker controller: single-flight collection, timers/debounce, settings, handlers and commands.
import type { OrcaWorkerApi } from 'orca/worker'
import type { AvatarResponse, LanguageSetting, OfficeSnapshot, UiLanguage } from '../protocol'
import { emptySnapshot } from '../protocol'
import { handleActivity, handleOpenChat } from './activity'
import {
  detectWorkerLocale,
  msg,
  normalizeLanguageSetting,
  resolveLanguage
} from './i18n'
import { buildStatusBarUpdate } from './status'

export const DEFAULT_REFRESH_INTERVAL_SEC = 10
export const DEFAULT_HIDE_INACTIVE_DAYS = 7
export const MIN_REFRESH_INTERVAL_SEC = 5
export const MAX_REFRESH_INTERVAL_SEC = 120
export const MIN_HIDE_INACTIVE_DAYS = 1
export const MAX_HIDE_INACTIVE_DAYS = 90
export const EVENT_DEBOUNCE_MS = 400
export const STORAGE_KEY = 'lastSnapshot'
export const PLUGIN_FALLBACK_KEY = 'local.pixel-bot-office'

export interface OfficeTimers {
  setTimeout(handler: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
}

export const realTimers: OfficeTimers = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  now: () => Date.now()
}

export interface CollectRunOptions {
  refreshIntervalSec: number
  hideInactiveGroupsDays: number
  now: number
  language: UiLanguage
}

export interface OfficeDeps {
  collect: (options: CollectRunOptions) => Promise<OfficeSnapshot>
  /** Runs an Orca CLI command as argv; JSON output is parsed, plain text returned as a string. */
  runOrca: (args: string[]) => Promise<unknown>
  readAvatar: (botId: string) => Promise<AvatarResponse>
  timers: OfficeTimers
  debounceMs?: number
  openProtocolUrl?: (url: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  /** Test seam / override for the worker's environment locale under `language: auto`. */
  systemLocale?: string
  /** Lets the worker forward its resolved UI language to shared helpers such as the CLI bridge. */
  setLanguage?: (language: UiLanguage) => void
}

export interface OfficeController {
  readonly ready: Promise<void>
  dispose(): void
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error ?? 'unknown error')
}

function pickPluginKey(raw: unknown): string {
  const root =
    raw && typeof raw === 'object' && 'result' in raw
      ? (raw as { result?: unknown }).result
      : raw
  const plugins =
    root && typeof root === 'object' && Array.isArray((root as { plugins?: unknown }).plugins)
      ? ((root as { plugins: unknown[] }).plugins as unknown[])
      : []
  for (const value of plugins) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const key = typeof record.pluginKey === 'string' ? record.pluginKey : ''
    if (!key) continue
    if (
      key === PLUGIN_FALLBACK_KEY ||
      key.endsWith('.pixel-bot-office') ||
      record.id === 'pixel-bot-office'
    ) {
      return key
    }
  }
  return PLUGIN_FALLBACK_KEY
}

export function createOfficeController(orca: OrcaWorkerApi, deps: OfficeDeps): OfficeController {
  const timers = deps.timers
  const debounceMs = deps.debounceMs ?? EVENT_DEBOUNCE_MS
  const disposables: Array<{ dispose(): void }> = []

  let disposed = false
  let lastSnapshot: OfficeSnapshot | null = null
  let refreshIntervalSec = DEFAULT_REFRESH_INTERVAL_SEC
  let hideInactiveGroupsDays = DEFAULT_HIDE_INACTIVE_DAYS
  let languageSetting: LanguageSetting = 'auto'
  let uiLanguage: UiLanguage = resolveLanguage('auto', deps.systemLocale ?? detectWorkerLocale())
  let intervalTimer: unknown = null
  let debounceTimer: unknown = null
  let inFlight: Promise<OfficeSnapshot> | null = null
  let rerunRequested = false

  const log = (message: string): void => {
    try {
      orca.log(message)
    } catch {
      // Logging must never break a refresh.
    }
  }

  const fallbackSnapshot = (warning?: string): OfficeSnapshot =>
    emptySnapshot(
      timers.now(),
      refreshIntervalSec,
      hideInactiveGroupsDays,
      warning ? [warning] : [],
      uiLanguage
    )

  const loadSettings = async (): Promise<void> => {
    try {
      const values = await orca.settings.get()
      const record = values && typeof values === 'object' ? values : {}
      refreshIntervalSec = clampInteger(
        (record as Record<string, unknown>).refreshIntervalSec,
        DEFAULT_REFRESH_INTERVAL_SEC,
        MIN_REFRESH_INTERVAL_SEC,
        MAX_REFRESH_INTERVAL_SEC
      )
      hideInactiveGroupsDays = clampInteger(
        (record as Record<string, unknown>).hideInactiveGroupsDays,
        DEFAULT_HIDE_INACTIVE_DAYS,
        MIN_HIDE_INACTIVE_DAYS,
        MAX_HIDE_INACTIVE_DAYS
      )
      languageSetting = normalizeLanguageSetting((record as Record<string, unknown>).language)
      uiLanguage = resolveLanguage(languageSetting, deps.systemLocale ?? detectWorkerLocale())
      try {
        deps.setLanguage?.(uiLanguage)
      } catch {
        // Forwarding the display language to helpers must never break a refresh.
      }
    } catch (error) {
      log(msg(uiLanguage, 'log.readSettings', { error: errorText(error) }))
    }
  }

  const runRefresh = async (reason: string): Promise<OfficeSnapshot> => {
    let snapshot: OfficeSnapshot
    try {
      snapshot = await deps.collect({
        refreshIntervalSec,
        hideInactiveGroupsDays,
        now: timers.now(),
        language: uiLanguage
      })
    } catch (error) {
      log(msg(uiLanguage, 'log.collect', { reason, error: errorText(error) }))
      snapshot = fallbackSnapshot(msg(uiLanguage, 'warn.collectFailed', { error: errorText(error) }))
    }
    if (disposed) return snapshot
    lastSnapshot = snapshot
    try {
      const serialized = JSON.stringify(snapshot)
      if (serialized.length < 256 * 1024) {
        await orca.storage.set(STORAGE_KEY, snapshot as unknown as never)
      } else {
        log(msg(uiLanguage, 'log.snapshotTooLarge'))
      }
    } catch (error) {
      log(msg(uiLanguage, 'log.persistFailed', { error: errorText(error) }))
    }
    try {
      const update = buildStatusBarUpdate(snapshot, uiLanguage)
      await orca.host.call('statusBar.update', update)
    } catch (error) {
      log(msg(uiLanguage, 'log.statusFailed', { error: errorText(error) }))
    }
    if (disposed) return snapshot
    try {
      orca.panels.post('office.snapshot', snapshot)
    } catch (error) {
      log(msg(uiLanguage, 'log.postFailed', { error: errorText(error) }))
    }
    return snapshot
  }

  // Single-flight: concurrent triggers share the in-flight promise and ask for one rerun afterwards.
  const refresh = (reason: string): Promise<OfficeSnapshot> => {
    if (disposed) return Promise.resolve(lastSnapshot ?? fallbackSnapshot())
    if (inFlight) {
      rerunRequested = true
      return inFlight
    }
    const current = runRefresh(reason).finally(() => {
      if (inFlight === current) inFlight = null
      if (rerunRequested && !disposed) {
        rerunRequested = false
        void refresh('rerun')
      }
    })
    inFlight = current
    return current
  }

  const scheduleInterval = (): void => {
    if (disposed) return
    if (intervalTimer !== null) {
      timers.clearTimeout(intervalTimer)
      intervalTimer = null
    }
    const delay = refreshIntervalSec * 1000
    intervalTimer = timers.setTimeout(() => {
      intervalTimer = null
      if (disposed) return
      void refresh('timer')
        .catch(() => undefined)
        .finally(() => {
          if (!disposed && intervalTimer === null) scheduleInterval()
        })
    }, delay)
  }

  const scheduleDebouncedRefresh = (): void => {
    if (disposed) return
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer)
      debounceTimer = null
    }
    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null
      if (disposed) return
      void refresh('event').catch(() => undefined)
    }, debounceMs)
  }

  const handleSettingsChange = async (key: string): Promise<void> => {
    if (disposed) return
    if (key !== 'refreshIntervalSec' && key !== 'hideInactiveGroupsDays' && key !== 'language') return
    await loadSettings()
    if (disposed) return
    scheduleInterval()
    void refresh('settings').catch(() => undefined)
  }

  // Panel handlers
  disposables.push(
    orca.panels.handle('office.snapshot', async (input): Promise<OfficeSnapshot> => {
      if (input && typeof input === 'object' && (input as { refresh?: boolean }).refresh === true) {
        return refresh('snapshot-refresh')
      }
      if (inFlight) return inFlight
      if (lastSnapshot) return lastSnapshot
      return refresh('snapshot')
    })
  )
  disposables.push(
    orca.panels.handle('office.refresh', async (): Promise<OfficeSnapshot> => refresh('request'))
  )
  disposables.push(
    orca.panels.handle('office.avatar', async (input): Promise<AvatarResponse> => {
      const botId = input && typeof input.botId === 'string' ? input.botId.trim() : ''
      if (!botId) return { found: false, botId: '', reason: 'not_found' }
      try {
        return await deps.readAvatar(botId)
      } catch {
        return { found: false, botId, reason: 'error' }
      }
    })
  )

  disposables.push(
    orca.panels.handle('office.openChat', async (input) =>
      handleOpenChat(
        {
          runOrca: deps.runOrca,
          openProtocolUrl: deps.openProtocolUrl,
          sleep: deps.sleep,
          language: uiLanguage
        },
        input
      )
    )
  )
  disposables.push(
    orca.panels.handle('office.activity', async (input) =>
      handleActivity({ runOrca: deps.runOrca, language: uiLanguage }, input)
    )
  )

  // Commands
  disposables.push(
    orca.commands.register('pixel-bot-office.open', async (): Promise<string> => {
      let pluginKey = PLUGIN_FALLBACK_KEY
      try {
        const listed = await deps.runOrca(['plugin', 'list', '--json'])
        pluginKey = pickPluginKey(listed)
      } catch (error) {
        log(msg(uiLanguage, 'log.pluginListFailed', { error: errorText(error) }))
      }
      try {
        await deps.runOrca(['plugin', 'open', pluginKey, '--panel', 'office'])
        return msg(uiLanguage, 'command.opened', { pluginKey })
      } catch (error) {
        return msg(uiLanguage, 'command.openFailed', { error: errorText(error) })
      }
    })
  )
  disposables.push(
    orca.commands.register('pixel-bot-office.refresh', async (): Promise<string> => {
      const snapshot = await refresh('command')
      return msg(uiLanguage, 'command.refreshed', {
        rooms: snapshot.totals.rooms,
        bots: snapshot.totals.bots,
        working: snapshot.totals.working,
        needsYou: snapshot.totals.needsYou
      })
    })
  )

  // Events (400 ms debounce)
  const eventNames = [
    'agent.status.changed',
    'workspace.changed',
    'workspace.created',
    'workspace.removed'
  ] as const
  for (const eventName of eventNames) {
    disposables.push(
      orca.events.on(eventName, () => {
        scheduleDebouncedRefresh()
      })
    )
  }

  // Settings changes re-arm the interval and refresh once.
  disposables.push(
    orca.settings.onDidChange((change) => {
      if (!change || typeof change.key !== 'string') return
      void handleSettingsChange(change.key)
    })
  )

  const ready = (async (): Promise<void> => {
    await loadSettings()
    if (disposed) return
    scheduleInterval()
    void refresh('startup').catch(() => undefined)
  })()

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    if (intervalTimer !== null) {
      timers.clearTimeout(intervalTimer)
      intervalTimer = null
    }
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer)
      debounceTimer = null
    }
    for (const disposable of disposables) {
      try {
        disposable.dispose()
      } catch {
        // Ignore teardown errors from a surface that is already gone.
      }
    }
    disposables.length = 0
    lastSnapshot = null
  }

  return { ready, dispose }
}
