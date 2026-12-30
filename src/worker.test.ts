import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker/index'
import type { OfficeDeps, OfficeTimers } from './worker/core'
import { MAX_AVATAR_BYTES, createAvatarProvider, type BotHome } from './worker/avatar'
import { buildStatusBarUpdate } from './worker/status'
import { candidateOrcaPaths, createOrcaRunner, CLI_TIMEOUT_MS } from './worker/cli'
import {
  detectWorkerLocale,
  mapLocaleToLanguage,
  normalizeLanguageSetting,
  resolveLanguage
} from './worker/i18n'
import type {
  JsonValue
} from 'orca'
import type {
  OfficeBot,
  OfficeItem,
  OfficeRoom,
  OfficeSnapshot,
  OfficeTotals
} from './protocol'

const NOW = 1_800_000_000_000

interface FakeTimer {
  id: number
  fn: () => void
  ms: number
  cleared: boolean
  fired: boolean
}

function createFakeTimers() {
  let current = NOW
  let nextId = 1
  const list: FakeTimer[] = []
  const timers: OfficeTimers = {
    setTimeout(fn, ms) {
      const timer: FakeTimer = { id: nextId, fn, ms, cleared: false, fired: false }
      nextId += 1
      list.push(timer)
      return timer.id
    },
    clearTimeout(handle) {
      const timer = list.find((candidate) => candidate.id === handle)
      if (timer) timer.cleared = true
    },
    now() {
      return current
    }
  }
  return {
    timers,
    list,
    pending() {
      return list.filter((timer) => !timer.cleared && !timer.fired)
    },
    fire(handle: unknown): boolean {
      const timer = list.find((candidate) => candidate.id === handle)
      if (!timer || timer.cleared || timer.fired) return false
      timer.fired = true
      timer.fn()
      return true
    },
    setNow(value: number) {
      current = value
    },
    async flush() {
      for (let index = 0; index < 6; index += 1) await Promise.resolve()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  }
}

function makeRoom(overrides: Partial<OfficeRoom> = {}): OfficeRoom {
  return {
    key: 'group:test',
    title: 'Test-Room',
    kind: 'group',
    memberIds: ['b1'],
    itemNumbers: [],
    blackboard: {
      mission: '📌 总任务：#1 Test task',
      progress: '✅ 进展：全员 1 人待命 · 活跃任务 0 项',
      wait: '☕ 当前状态：全员空闲，待新任务',
      tone: 'idle'
    },
    lastActivityAt: NOW,
    workingCount: 0,
    idleCount: 1,
    needsYouCount: 0,
    waitingCount: 0,
    ...overrides
  }
}

function makeBot(overrides: Partial<OfficeBot> = {}): OfficeBot {
  return {
    id: 'b1',
    name: 'Bot-One',
    agent: 'opencode2',
    specialty: 'Testing',
    paused: false,
    status: 'idle',
    bubble: '☕ 空闲待命',
    lastActivityAt: NOW,
    lastAsked: '',
    lastSaid: '',
    lastChatTitle: 'Home',
    activeItemNumbers: [],
    groupTitles: ['Test-Room'],
    groupChats: [{ title: 'Test-Room', chatId: 'bot-group-member-x' }],
    homeChatId: 'home-1',
    lastChatId: 'bot-group-member-x',
    activitySummary: '',
    worktree: null,
    hasLocalAvatar: false,
    ...overrides
  }
}

function makeItem(overrides: Partial<OfficeItem> = {}): OfficeItem {
  return {
    uid: 'item-1',
    number: 1,
    title: 'Test task',
    doneMeans: 'Done means',
    status: 'planned',
    statusLabel: '计划中',
    wait: '',
    question: '',
    chatTitle: 'Test-Room',
    chatId: 'bot-group-member-x',
    ownerName: 'Bot-One',
    assigneeName: 'Bot-One',
    updatedAt: NOW,
    ...overrides
  }
}

function makeTotals(overrides: Partial<OfficeTotals> = {}): OfficeTotals {
  return {
    rooms: 1,
    bots: 1,
    working: 0,
    idle: 1,
    needsYou: 0,
    waiting: 0,
    inProgress: 0,
    planned: 0,
    warnings: 0,
    ...overrides
  }
}

function makeSnapshot(overrides: Partial<OfficeSnapshot> = {}): OfficeSnapshot {
  return {
    version: 1,
    generatedAt: NOW,
    refreshIntervalSec: 10,
    hideInactiveGroupsDays: 7,
    rooms: [makeRoom()],
    bots: [makeBot()],
    items: [],
    warnings: [],
    totals: makeTotals(),
    ...overrides
  }
}

interface WorkerContext {
  worker: Awaited<ReturnType<typeof mountWorker>>
  host: ReturnType<typeof mockHost>
  fake: ReturnType<typeof createFakeTimers>
  collectCalls: Array<{ refreshIntervalSec: number; hideInactiveGroupsDays: number; now: number; language?: string }>
  runCalls: string[][]
  protocolUrls: string[]
  collect: (options: { refreshIntervalSec: number; hideInactiveGroupsDays: number; now: number }) => Promise<OfficeSnapshot>
  deactivate: () => Promise<void>
}

async function mountTestWorker(options: {
  snapshot?: OfficeSnapshot
  collect?: (options: { refreshIntervalSec: number; hideInactiveGroupsDays: number; now: number; language?: string }) => Promise<OfficeSnapshot>
  runOrca?: (args: string[]) => Promise<unknown>
  readAvatar?: (botId: string) => Promise<{ found: boolean; botId: string; reason?: 'not_found' | 'too_large' | 'error'; dataUrl?: string; mimeType?: 'image/png'; bytes?: number }>
  debounceMs?: number
  openProtocolUrl?: (url: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  settings?: Record<string, JsonValue>
  systemLocale?: string
} = {}): Promise<WorkerContext> {
  const fake = createFakeTimers()
  const collectCalls: WorkerContext['collectCalls'] = []
  const runCalls: string[][] = []
  const protocolUrls: string[] = []
  const snapshot = options.snapshot ?? makeSnapshot()
  const collectImpl =
    options.collect ?? (async () => snapshot)
  const host = mockHost({
    settings: { refreshIntervalSec: 10, hideInactiveGroupsDays: 7, ...(options.settings ?? {}) }
  })
  const deps: Partial<OfficeDeps> = {
    collect: async (request) => {
      collectCalls.push(request)
      return collectImpl(request)
    },
    runOrca: async (args) => {
      runCalls.push(args)
      if (options.runOrca) return options.runOrca(args)
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      return 'ok'
    },
    readAvatar: options.readAvatar ?? (async (botId) => ({ found: false, botId, reason: 'not_found' as const })),
    timers: fake.timers,
    debounceMs: options.debounceMs,
    openProtocolUrl: async (url) => {
      protocolUrls.push(url)
      if (options.openProtocolUrl) await options.openProtocolUrl(url)
    },
    sleep: options.sleep ?? (async () => {}),
    // Keep existing Chinese default assertions deterministic regardless of host OS locale.
    systemLocale: options.systemLocale ?? 'zh-CN'
  }
  main.setWorkerTestDeps(deps)
  const worker = await mountWorker(main, { host })
  return {
    worker,
    host,
    fake,
    collectCalls,
    runCalls,
    protocolUrls,
    collect: collectImpl,
    deactivate: () => worker.deactivate()
  }
}

afterEach(() => {
  main.setWorkerTestDeps(null)
})

test('office.snapshot/office.refresh return snapshots, persist lastSnapshot and update status bar', async () => {
  const snapshot = makeSnapshot({
    items: [makeItem({ status: 'needs_you', statusLabel: '待拍板', question: 'Approve it' })],
    rooms: [makeRoom({ needsYouCount: 1, blackboard: { mission: '📌 总任务：#1 Test task', progress: '✅ 进展：全员 1 人待命 · 活跃任务 1 项', wait: '⏳ 大家在等：#1 Approve it（待老板拍板）', tone: 'needs_you' } })],
    totals: makeTotals({ needsYou: 1 })
  })
  const ctx = await mountTestWorker({ snapshot })
  try {
    const answer = await ctx.worker.request('office.snapshot', {})
    assert.deepEqual(answer, snapshot)
    const snapPosts = ctx.worker.posts.filter((post) => post.event === 'office.snapshot')
    assert.ok(snapPosts.length >= 1)
    assert.deepEqual(snapPosts[snapPosts.length - 1].payload, snapshot)
    assert.deepEqual(ctx.host.data().storage.lastSnapshot, snapshot)

    const statusCalls = ctx.host.callsOf('statusBar.update') as Array<Record<string, unknown>>
    assert.ok(statusCalls.length >= 1)
    const lastStatus = statusCalls[statusCalls.length - 1]
    assert.equal(lastStatus.id, 'office-status')
    assert.equal(typeof lastStatus.text, 'string')
    assert.ok(String(lastStatus.text).length <= 64)
    assert.equal(lastStatus.tone, 'warning')
    assert.match(String(lastStatus.tooltip), /待拍板 1/)

    const before = ctx.collectCalls.length
    const refreshed = await ctx.worker.request('office.refresh')
    assert.deepEqual(refreshed, snapshot)
    assert.ok(ctx.collectCalls.length > before)
    assert.ok(ctx.collectCalls.every((call) => call.refreshIntervalSec === 10 && call.hideInactiveGroupsDays === 7))
    assert.deepEqual(ctx.worker.refusals, [])
    assert.deepEqual(ctx.host.refusals, [])
  } finally {
    await ctx.deactivate()
  }
})

test('office.avatar serves a bounded local avatar and rejects missing / oversized files', async () => {
  const homes: BotHome[] = [
    { botId: 'small', name: 'Small', dir: '/a', hasAvatar: true, avatarPath: '/small.png' },
    { botId: 'bigfile', name: 'BigFile', dir: '/b', hasAvatar: true, avatarPath: '/bigfile.png' },
    { botId: 'bigout', name: 'BigOut', dir: '/c', hasAvatar: true, avatarPath: '/bigout.png' },
    { botId: 'err', name: 'Err', dir: '/d', hasAvatar: true, avatarPath: '/err.png' },
    { botId: 'noavatar', name: 'NoAvatar', dir: '/e', hasAvatar: false, avatarPath: null }
  ]
  const provider = createAvatarProvider({
    scan: () => homes,
    sizeOf: (path) => (path === '/bigfile.png' ? MAX_AVATAR_BYTES + 1 : 10),
    readFile: (path) => {
      if (path === '/err.png') throw new Error('read-error')
      return new Uint8Array([137, 80, 78, 71])
    },
    byteLength: (text) => (text.includes('bigout') ? MAX_AVATAR_BYTES + 1 : Buffer.byteLength(text, 'utf8'))
  })
  const ctx = await mountTestWorker({ readAvatar: provider })
  try {
    const found = await ctx.worker.request('office.avatar', { botId: 'small' })
    assert.equal(found.found, true)
    assert.equal(found.mimeType, 'image/png')
    assert.equal(found.bytes, 4)
    assert.match(String(found.dataUrl), /^data:image\/png;base64,/)
    assert.ok(Buffer.byteLength(JSON.stringify(found), 'utf8') <= MAX_AVATAR_BYTES)

    const missing = await ctx.worker.request('office.avatar', { botId: 'noavatar' })
    assert.equal(missing.found, false)
    assert.equal(missing.reason, 'not_found')

    const unknown = await ctx.worker.request('office.avatar', { botId: 'unknown' })
    assert.equal(unknown.found, false)
    assert.equal(unknown.reason, 'not_found')

    const bigFile = await ctx.worker.request('office.avatar', { botId: 'bigfile' })
    assert.equal(bigFile.found, false)
    assert.equal(bigFile.reason, 'too_large')

    const bigOutput = await ctx.worker.request('office.avatar', { botId: 'bigout' })
    assert.equal(bigOutput.found, false)
    assert.equal(bigOutput.reason, 'too_large')

    const errored = await ctx.worker.request('office.avatar', { botId: 'err' })
    assert.equal(errored.found, false)
    assert.equal(errored.reason, 'error')

    const empty = await ctx.worker.request('office.avatar', { botId: '' })
    assert.equal(empty.found, false)
    assert.equal(empty.reason, 'not_found')
    assert.deepEqual(ctx.worker.refusals, [])
  } finally {
    await ctx.deactivate()
  }
})

test('events are debounced into a single refresh after 0.4s', async () => {
  const snapshot = makeSnapshot()
  const ctx = await mountTestWorker({ snapshot })
  try {
    await ctx.worker.request('office.snapshot', {})
    await ctx.fake.flush()
    const baseCollect = ctx.collectCalls.length

    await ctx.worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: 1
    })
    assert.equal(ctx.fake.list.filter((timer) => timer.ms === 400 && !timer.cleared && !timer.fired).length, 1)
    assert.equal(ctx.collectCalls.length, baseCollect)

    await ctx.worker.emit('workspace.changed', { context: null })
    await ctx.worker.emit('workspace.created', {
      workspaceId: 'w1',
      kind: 'worktree',
      path: '/tmp/w1',
      branch: 'feature/x'
    })
    await ctx.worker.emit('workspace.removed', {
      workspaceId: 'w1',
      kind: 'worktree',
      path: '/tmp/w1'
    })
    assert.equal(ctx.collectCalls.length, baseCollect)
    const pendingDebounce = ctx.fake.list.filter((timer) => timer.ms === 400 && !timer.cleared && !timer.fired)
    assert.equal(pendingDebounce.length, 1)
    assert.ok(ctx.fake.list.filter((timer) => timer.ms === 400 && timer.cleared).length >= 3)

    assert.equal(ctx.fake.fire(pendingDebounce[0].id), true)
    await ctx.fake.flush()
    assert.equal(ctx.collectCalls.length, baseCollect + 1)
    assert.equal(ctx.collectCalls[ctx.collectCalls.length - 1].refreshIntervalSec, 10)
    assert.equal(ctx.collectCalls[ctx.collectCalls.length - 1].hideInactiveGroupsDays, 7)
  } finally {
    await ctx.deactivate()
  }
})

test('concurrent refreshes stay single-flight and trigger at most one rerun', async () => {
  let calls = 0
  let active = 0
  let maxActive = 0
  const control: { releaseFirst: ((snapshot: OfficeSnapshot) => void) | null } = { releaseFirst: null }
  const snapshot = makeSnapshot()
  const pendingCollect = (): Promise<OfficeSnapshot> =>
    new Promise<OfficeSnapshot>((resolve) => {
      const finish = (value: OfficeSnapshot): void => {
        active -= 1
        resolve(value)
      }
      if (calls === 1) control.releaseFirst = finish
      else finish(snapshot)
    })
  const ctx = await mountTestWorker({
    collect: () => {
      calls += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      return pendingCollect()
    }
  })
  try {
    await ctx.fake.flush()
    assert.equal(calls, 1)
    assert.ok(control.releaseFirst, 'startup collection should be in flight')
    const first = ctx.worker.request('office.refresh')
    const second = ctx.worker.request('office.refresh')
    await ctx.fake.flush()
    assert.equal(calls, 1)
    const releaseFirst = control.releaseFirst
    if (releaseFirst) releaseFirst(snapshot)
    await Promise.all([first, second])
    await ctx.fake.flush()
    assert.equal(calls, 2)
    assert.equal(maxActive, 1)
    await ctx.worker.request('office.snapshot', {})
    assert.equal(calls, 2)
  } finally {
    await ctx.deactivate()
  }
})

test('status bar text stays within 64 chars and tones follow needs_you / working / clear / warning', () => {
  const warnSnapshot = makeSnapshot({
    rooms: [makeRoom({ title: '标题很长'.repeat(20), needsYouCount: 1, workingCount: 2 })],
    warnings: ['chats(Bot) 失败：timeout'],
    totals: makeTotals({ working: 2, needsYou: 1, warnings: 1 })
  })
  const warning = buildStatusBarUpdate(
    makeSnapshot({
      rooms: [makeRoom({ needsYouCount: 1 })],
      totals: makeTotals({ needsYou: 1 })
    })
  )
  assert.equal(warning.tone, 'warning')
  assert.match(warning.text, /待拍板1/)
  assert.ok(warning.text.length <= 64)

  const accent = buildStatusBarUpdate(
    makeSnapshot({
      rooms: [makeRoom({ workingCount: 2 })],
      bots: [makeBot({ status: 'working' }), makeBot({ id: 'b2', name: 'Bot-Two', status: 'working' })],
      totals: makeTotals({ bots: 2, working: 2, idle: 0 })
    })
  )
  assert.equal(accent.tone, 'accent')
  assert.match(accent.text, /2干活/)
  assert.ok(accent.text.length <= 64)

  const clear = buildStatusBarUpdate(
    makeSnapshot({
      rooms: [makeRoom({ workingCount: 0 })],
      totals: makeTotals({ working: 0, idle: 1 })
    })
  )
  assert.equal(clear.tone, 'success')
  assert.ok(clear.text.length <= 64)

  const neutral = buildStatusBarUpdate(warnSnapshot)
  assert.equal(neutral.tone, 'neutral')
  assert.match(neutral.text, /⚠1/)
  assert.match(neutral.tooltip, /异常/)
  assert.ok(neutral.text.length <= 64)
  assert.ok(neutral.tooltip.length <= 256)
  assert.ok(buildStatusBarUpdate(makeSnapshot({ rooms: [], bots: [], totals: makeTotals({ rooms: 0, bots: 0, idle: 0 }) })).text.length <= 64)
})

test('office.snapshot posts stay below 256 KiB and contain no avatar base64 payloads', async () => {
  const bigBots: OfficeBot[] = []
  for (let index = 0; index < 60; index += 1) {
    bigBots.push(
      makeBot({
        id: `bot-${index}`,
        name: `Bot-${index}`,
        lastAsked: '问'.repeat(140),
        lastSaid: '答'.repeat(140),
        activeItemNumbers: [1, 2, 3]
      })
    )
  }
  const snapshot = makeSnapshot({
    bots: bigBots,
    items: [makeItem()],
    totals: makeTotals({ bots: bigBots.length, idle: bigBots.length })
  })
  const ctx = await mountTestWorker({ snapshot })
  try {
    await ctx.worker.request('office.snapshot', {})
    const posts = ctx.worker.posts.filter((post) => post.event === 'office.snapshot')
    assert.ok(posts.length >= 1)
    const serialized = JSON.stringify(posts[posts.length - 1].payload)
    const bytes = Buffer.byteLength(serialized, 'utf8')
    assert.ok(bytes < 256 * 1024, `office.snapshot must be < 256 KiB, got ${bytes}`)
    assert.equal(serialized.includes('data:image'), false)
    assert.equal(serialized.includes('base64'), false)
  } finally {
    await ctx.deactivate()
  }
})

test('commands open the office panel with a discovered plugin key and refresh returns stats', async () => {
  const ctx = await mountTestWorker({
    snapshot: makeSnapshot({ totals: makeTotals({ rooms: 2, bots: 3, working: 1, needsYou: 1 }) }),
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') {
        return { ok: true, result: { plugins: [{ pluginKey: 'local.other' }, { pluginKey: 'dev.pixel-bot-office' }] } }
      }
      if (args[0] === 'plugin' && args[1] === 'open') return 'opened'
      return 'ok'
    }
  })
  try {
    const opened = await ctx.worker.command('pixel-bot-office.open')
    assert.match(String(opened), /dev\.pixel-bot-office/)
    assert.ok(ctx.runCalls.some((args) => args.join(' ') === 'plugin list --json'))
    assert.ok(ctx.runCalls.some((args) => args.join(' ') === 'plugin open dev.pixel-bot-office --panel office'))
    const refreshed = await ctx.worker.command('pixel-bot-office.refresh')
    assert.match(String(refreshed), /2 房间/)
    assert.match(String(refreshed), /待拍板 1/)
    assert.deepEqual(ctx.worker.refusals, [])
  } finally {
    await ctx.deactivate()
  }

  const fallbackCtx = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') throw new Error('list-broken')
      return 'ok'
    }
  })
  try {
    await fallbackCtx.worker.command('pixel-bot-office.open')
    assert.ok(fallbackCtx.runCalls.some((args) => args.join(' ') === 'plugin open local.pixel-bot-office --panel office'))
  } finally {
    await fallbackCtx.deactivate()
  }
})

test('deactivate clears the interval timer, pending debounce and subscriptions', async () => {
  const ctx = await mountTestWorker({ snapshot: makeSnapshot() })
  try {
    await ctx.worker.request('office.snapshot', {})
    await ctx.fake.flush()
    await ctx.worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-2',
      state: 'done',
      receivedAt: 2
    })
    const before = ctx.fake.pending()
    assert.ok(before.some((timer) => timer.ms === 10000))
    assert.ok(before.some((timer) => timer.ms === 400))
    const pendingIds = before.map((timer) => timer.id)
    await ctx.deactivate()
    assert.equal(ctx.fake.pending().length, 0)
    for (const id of pendingIds) {
      const timer = ctx.fake.list.find((candidate) => candidate.id === id)
      assert.ok(timer && timer.cleared)
    }
    const collectCount = ctx.collectCalls.length
    for (const timer of ctx.fake.list) {
      if (!timer.cleared && !timer.fired) ctx.fake.fire(timer.id)
    }
    await ctx.fake.flush()
    assert.equal(ctx.collectCalls.length, collectCount)
  } finally {
    await ctx.deactivate()
  }
})

test('CLI runner resolves paths in priority order and enforces the 8s timeout option', async () => {
  const envPaths = candidateOrcaPaths({ ORCA_CLI: 'C:\\custom\\orca.exe' })
  assert.deepEqual(envPaths, ['C:\\custom\\orca.exe', 'orca', 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'])
  assert.equal(candidateOrcaPaths({})[0], 'orca')
  assert.equal(CLI_TIMEOUT_MS, 8000)

  const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = []
  const runner = createOrcaRunner({
    env: {},
    exists: () => true,
    execFileImpl: (file, args, options, callback) => {
      calls.push({ file, args, options: options as Record<string, unknown> })
      callback(null, JSON.stringify({ ok: true, result: { fine: true } }), '')
      return undefined
    }
  })
  const parsed = await runner.runJson(['bot', 'list', '--json'])
  assert.deepEqual(parsed, { ok: true, result: { fine: true } })
  assert.equal(calls[0].file, 'orca')
  assert.deepEqual(calls[0].args, ['bot', 'list', '--json'])
  assert.equal(calls[0].options.timeout, 8000)
  assert.equal(calls[0].options.windowsHide, true)

  // ENOENT falls back to the next candidate (the bundled path), still via execFile argv.
  const tried: string[] = []
  const fallbackRunner = createOrcaRunner({
    env: {},
    exists: () => true,
    execFileImpl: (file, args, _options, callback) => {
      tried.push(file)
      if (file === 'orca') {
        const error = Object.assign(new Error('not found'), { code: 'ENOENT' })
        callback(error, '', '')
      } else {
        callback(null, 'plain-output', '')
      }
      return undefined
    }
  })
  const text = await fallbackRunner.run(['plugin', 'open', 'local.pixel-bot-office', '--panel', 'office'])
  assert.equal(text, 'plain-output')
  assert.equal(tried[0], 'orca')
  assert.ok(tried[1].endsWith('orca.exe'))
})

test('office.openChat runs argv bot chats open and returns readable errors without throwing', async () => {
  const ctx = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      if (args[0] === 'bot' && args[1] === 'list') return { result: { bots: [{ id: 'bot-id-1', name: 'Bot-One' }] } }
      if (args[0] === 'agent' && args[1] === 'list') {
        return { result: { agents: [{ workspace: 'Bot-One', worktreeId: 'folder:ws-1' }] } }
      }
      if (args[0] === 'window' && args[1] === 'list') {
        return { result: { windows: [{ windowKey: 'main', view: { activeWorkspace: { workspaceKey: 'folder:ws-1' } } }] } }
      }
      if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') return { ok: true }
      return 'ok'
    }
  })
  try {
    const okAnswer = await ctx.worker.request('office.openChat', {
      botName: 'Bot-One',
      chatId: 'bot-group-member-abc'
    })
    assert.deepEqual(okAnswer, { ok: true })
    assert.deepEqual(ctx.protocolUrls, [], 'already active workspace skips deep link')
    assert.ok(
      ctx.runCalls.some(
        (args) =>
          args.join(' ') === 'bot chats open bot-group-member-abc --bot Bot-One --focus'
      )
    )

    const callsBefore = ctx.runCalls.length
    const badInputs: Array<Record<string, unknown>> = [
      { botName: '', chatId: 'x' },
      { botName: 'Bot-One', chatId: '' },
      { botName: '-flag', chatId: 'x' },
      { botName: 'Bot-One', chatId: '--focus' },
      { botName: 'a'.repeat(101), chatId: 'x' },
      { botName: 'Bot-One', chatId: 'b'.repeat(201) },
      { botName: 42, chatId: 'x' },
      { botName: 'Bot-One', chatId: 'x', botId: '-evil' }
    ]
    for (const bad of badInputs) {
      const answer = await ctx.worker.request('office.openChat', bad as { botName: string; chatId: string })
      assert.equal(answer.ok, false, JSON.stringify(bad))
      assert.equal(typeof answer.error, 'string')
      assert.ok((answer.error || '').length > 0)
    }
    assert.equal(ctx.runCalls.length, callsBefore, 'invalid input must never reach the CLI')
    assert.deepEqual(ctx.protocolUrls, [])
    assert.deepEqual(ctx.worker.refusals, [])
  } finally {
    await ctx.deactivate()
  }

  const failing = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      throw new Error('chat not found')
    }
  })
  try {
    const answer = await failing.worker.request('office.openChat', {
      botName: 'Bot-One',
      chatId: 'bot-group-member-abc'
    })
    assert.equal(answer.ok, false)
    assert.match(answer.error || '', /chat not found/)
    assert.deepEqual(failing.worker.refusals, [])
  } finally {
    await failing.deactivate()
  }
})

test('office.openChat activates bot workspace via deep link before opening chat tab', async () => {
  const events: string[] = []
  const switched = { value: false }
  const ctx = await mountTestWorker({
    openProtocolUrl: async (url) => {
      events.push('url:' + url)
      switched.value = true
    },
    runOrca: async (args) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return { result: { agents: [{ workspace: 'Bot-One', worktreeId: 'folder:target-ws' }] } }
      }
      if (args[0] === 'window' && args[1] === 'list') {
        return {
          result: {
            windows: [
              { windowKey: 'main', view: { activeWorkspace: { workspaceKey: switched.value ? 'folder:target-ws' : 'folder:other-ws' } } }
            ]
          }
        }
      }
      if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
        events.push('open:' + args[3])
        return 'Opened and focused'
      }
      return 'ok'
    }
  })
  try {
    const answer = await ctx.worker.request('office.openChat', {
      botName: 'Bot-One',
      botId: '11111111-2222-3333-4444-555555555555',
      chatId: 'chat-xyz'
    })
    assert.deepEqual(answer, { ok: true })
    assert.deepEqual(ctx.protocolUrls, ['orca://bot/11111111-2222-3333-4444-555555555555'])
    assert.deepEqual(events, ['url:orca://bot/11111111-2222-3333-4444-555555555555', 'open:chat-xyz'])
  } finally {
    await ctx.deactivate()
  }
})

test('office.openChat reports failure honestly and never opens tab when workspace cannot switch', async () => {
  const ctx = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return { result: { agents: [{ workspace: 'Bot-One', worktreeId: 'folder:target-ws' }] } }
      }
      if (args[0] === 'window' && args[1] === 'list') {
        return { result: { windows: [{ windowKey: 'main', view: { activeWorkspace: { workspaceKey: 'folder:stuck' } } }] } }
      }
      return 'ok'
    }
  })
  try {
    const answer = await ctx.worker.request('office.openChat', {
      botName: 'Bot-One',
      botId: '11111111-2222-3333-4444-555555555555',
      chatId: 'chat-xyz'
    })
    assert.equal(answer.ok, false)
    assert.match(answer.error || '', /工作区/)
    assert.equal(ctx.protocolUrls.length, 1)
    assert.ok(!ctx.runCalls.some((args) => args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open'))
  } finally {
    await ctx.deactivate()
  }
})

test('office.activity filters bot sessions, prefers working, maps tool/message entries', async () => {
  const agents = [
    {
      orcaSessionId: 'idle-1',
      workspace: 'Bot-One',
      title: '闲聊',
      state: 'done',
      updatedAt: 100
    },
    {
      orcaSessionId: 'work-1',
      workspace: 'Bot-One',
      title: '干活会话',
      state: 'working',
      updatedAt: 200
    },
    {
      orcaSessionId: 'other-1',
      workspace: 'Someone-Else',
      title: 'Bot-One',
      state: 'working',
      updatedAt: 300
    }
  ]
  const entries = [
    { kind: 'message', role: 'user', text: 'ignored user text' },
    { kind: 'message', role: 'assistant', text: '' },
    { kind: 'message', role: 'assistant', text: 'no_reply' },
    { kind: 'message', role: 'assistant', text: '  第一步\n  做完了  ' },
    { kind: 'tool', name: 'read_file', state: 'completed' },
    { kind: 'tool', name: 'shell', state: 'running' }
  ]
  const ctx = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      if (args[0] === 'agent' && args[1] === 'list') return { ok: true, result: { agents } }
      if (args[0] === 'agent' && args[1] === 'read') {
        return { ok: true, result: { orcaSessionId: args[2], state: 'working', entries } }
      }
      return 'ok'
    }
  })
  try {
    const answer = await ctx.worker.request('office.activity', { botName: 'Bot-One' })
    assert.equal(answer.ok, true)
    assert.equal(answer.sessions.length, 2, 'workspace match wins; title match of another bot is ignored when workspace matches exist')
    assert.equal(answer.sessionId, 'work-1', 'working session is picked by default')
    assert.equal(answer.state, 'working')
    assert.deepEqual(answer.steps, [
      { kind: 'message', label: '第一步 做完了' },
      { kind: 'tool', toolName: 'read_file', toolState: 'completed' },
      { kind: 'tool', toolName: 'shell', toolState: 'running' }
    ])
    assert.ok(ctx.runCalls.some((args) => args.join(' ') === 'agent list --json'))
    assert.ok(
      ctx.runCalls.some((args) => args.join(' ') === 'agent read work-1 --limit 30 --json')
    )

    const explicit = await ctx.worker.request('office.activity', {
      botName: 'Bot-One',
      sessionId: 'idle-1'
    })
    assert.equal(explicit.sessionId, 'idle-1')
    assert.ok(ctx.runCalls.some((args) => args.join(' ') === 'agent read idle-1 --limit 30 --json'))

    for (const bad of [
      { botName: '' },
      { botName: '-x' },
      { botName: 'Bot-One', sessionId: '-x' },
      { botName: 'Bot-One', sessionId: 'bad id with spaces' }
    ]) {
      const rejected = await ctx.worker.request('office.activity', bad)
      assert.equal(rejected.ok, false, JSON.stringify(bad))
    }
    assert.deepEqual(ctx.worker.refusals, [])
  } finally {
    await ctx.deactivate()
  }
})

test('office.activity falls back to title match, honors empty session lists and read failures', async () => {
  const ctx = await mountTestWorker({
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          ok: true,
          result: {
            agents: [
              { orcaSessionId: 't-1', workspace: '别的空间', title: 'Solo-Bot', state: 'done', updatedAt: 5 },
              { workspace: 'Solo-Bot', title: 'draft', state: 'working', updatedAt: 9 }
            ]
          }
        }
      }
      if (args[0] === 'agent' && args[1] === 'read') {
        if (args[2] === 't-1') throw new Error('read exploded')
        return { ok: true, result: { entries: [] } }
      }
      return 'ok'
    }
  })
  try {
    const byTitle = await ctx.worker.request('office.activity', { botName: 'Solo-Bot' })
    assert.equal(byTitle.ok, false, 'agent read failure surfaces as ok:false with readable error')
    assert.match(byTitle.error || '', /read exploded/)
    assert.equal(byTitle.sessions.length, 1, 'draft without orcaSessionId is dropped; title fallback kept')
    assert.equal(byTitle.sessions[0].sessionId, 't-1')
    assert.equal(byTitle.sessionId, 't-1')

    const empty = await mountTestWorker({
      runOrca: async (args) => {
        if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
        if (args[0] === 'agent' && args[1] === 'list') return { ok: true, result: { agents: [] } }
        throw new Error('agent read must not be called')
      }
    })
    try {
      const answer = await empty.worker.request('office.activity', { botName: 'Nobody' })
      assert.deepEqual(answer, { ok: true, sessions: [], sessionId: '', state: 'done', steps: [] })
      assert.ok(
        !empty.runCalls.some((args) => args[0] === 'agent' && args[1] === 'read'),
        'empty session list must not call agent read'
      )
    } finally {
      await empty.deactivate()
    }
  } finally {
    await ctx.deactivate()
  }
})

const CJK_RE = /[\u3000-\u9fff\uff00-\uffef]/

test('language helpers normalize settings and map auto locales', () => {
  assert.equal(normalizeLanguageSetting('zh-CN'), 'zh-CN')
  assert.equal(normalizeLanguageSetting('en'), 'en')
  assert.equal(normalizeLanguageSetting('auto'), 'auto')
  assert.equal(normalizeLanguageSetting('fr-FR'), 'auto')
  assert.equal(normalizeLanguageSetting(undefined), 'auto')
  assert.equal(mapLocaleToLanguage('zh-TW'), 'zh-CN')
  assert.equal(mapLocaleToLanguage('zh_Hans_CN'), 'zh-CN')
  assert.equal(mapLocaleToLanguage('zh'), 'zh-CN')
  assert.equal(mapLocaleToLanguage('en-US'), 'en')
  assert.equal(mapLocaleToLanguage('fr-FR'), 'en')
  assert.equal(mapLocaleToLanguage(''), 'zh-CN')
  assert.equal(mapLocaleToLanguage('', 'en'), 'en')
  assert.equal(resolveLanguage('auto', 'zh-TW'), 'zh-CN')
  assert.equal(resolveLanguage('auto', 'en-US'), 'en')
  assert.equal(resolveLanguage('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolveLanguage('en', 'zh-CN'), 'en')
  assert.equal(resolveLanguage('bogus', 'en-US'), 'en')
  assert.equal(typeof detectWorkerLocale(), 'string')
})

test('worker language setting drives collector, status bar, commands and failure copy', async () => {
  const cases: Array<{ settings: Record<string, JsonValue>; systemLocale: string; expected: 'en' | 'zh-CN' }> = [
    { settings: { language: 'en' }, systemLocale: 'zh-CN', expected: 'en' },
    { settings: { language: 'auto' }, systemLocale: 'en-US', expected: 'en' },
    { settings: { language: 'auto' }, systemLocale: 'zh-TW', expected: 'zh-CN' },
    { settings: { language: 'zh-CN' }, systemLocale: 'en-US', expected: 'zh-CN' }
  ]
  for (const item of cases) {
    const snapshot = makeSnapshot({
      language: item.expected,
      rooms: [makeRoom({ title: 'Room-A', workingCount: 1 })],
      bots: [makeBot({ status: 'working' }), makeBot({ id: 'b2', name: 'Bot-Two', status: 'idle' })],
      totals: makeTotals({ bots: 2, working: 1, idle: 1 })
    })
    const ctx = await mountTestWorker({
      snapshot,
      settings: item.settings,
      systemLocale: item.systemLocale
    })
    try {
      await ctx.worker.request('office.snapshot', {})
      await ctx.fake.flush()
      const lastCall = ctx.collectCalls[ctx.collectCalls.length - 1]
      assert.equal(lastCall.language, item.expected, JSON.stringify(item.settings))
      const statusCalls = ctx.host.callsOf('statusBar.update') as Array<Record<string, unknown>>
      const lastStatus = statusCalls[statusCalls.length - 1]
      const refreshed = await ctx.worker.command('pixel-bot-office.refresh')
      const opened = await ctx.worker.command('pixel-bot-office.open')
      if (item.expected === 'en') {
        assert.match(String(lastStatus.text), /working/)
        assert.match(String(lastStatus.tooltip), /Pixel Office/)
        assert.equal(CJK_RE.test(String(lastStatus.text) + String(lastStatus.tooltip)), false)
        assert.match(String(refreshed), /Pixel Office refreshed/)
        assert.match(String(opened), /Opened Pixel Office/)
        assert.equal(CJK_RE.test(String(refreshed) + String(opened)), false)
      } else {
        assert.match(String(lastStatus.text), /干活/)
        assert.match(String(lastStatus.tooltip), /像素办公室/)
        assert.match(String(refreshed), /像素办公室已刷新/)
        assert.match(String(opened), /已打开像素办公室/)
      }
    } finally {
      await ctx.deactivate()
    }
  }

  const failing = await mountTestWorker({
    settings: { language: 'en' },
    systemLocale: 'en-US',
    collect: async () => {
      throw new Error('collect-boom')
    }
  })
  try {
    const answer = await failing.worker.request('office.snapshot', { refresh: true })
    assert.equal(answer.language, 'en')
    assert.ok(answer.warnings.some((line) => line.includes('Collection failed: collect-boom')))
    assert.equal(CJK_RE.test(JSON.stringify(answer.warnings)), false)
  } finally {
    await failing.deactivate()
  }
})

test('office.activity and office.openChat localize explicit/configured language copy', async () => {
  const agents = [
    { orcaSessionId: 'work-1', workspace: 'Bot-One', title: 'Work', state: 'working', updatedAt: 200 }
  ]
  const entries = [
    { kind: 'tool', name: 'execute', state: 'completed' },
    { kind: 'tool', name: 'read_file', state: 'running' },
    { kind: 'message', role: 'assistant', text: 'Done step' }
  ]
  const ctx = await mountTestWorker({
    settings: { language: 'en' },
    systemLocale: 'zh-CN',
    runOrca: async (args) => {
      if (args[0] === 'plugin' && args[1] === 'list') return { ok: true, result: { plugins: [] } }
      if (args[0] === 'agent' && args[1] === 'list') return { ok: true, result: { agents } }
      if (args[0] === 'agent' && args[1] === 'read') {
        return { ok: true, result: { orcaSessionId: args[2], state: 'working', entries } }
      }
      return 'ok'
    }
  })
  try {
    const answer = await ctx.worker.request('office.activity', { botName: 'Bot-One', language: 'en' })
    assert.equal(answer.ok, true)
    assert.equal(answer.language, 'en')
    const tools = answer.steps.filter((step) => step.kind === 'tool')
    assert.deepEqual(tools[0], {
      kind: 'tool',
      toolName: 'execute',
      toolState: 'completed',
      toolLabel: 'Run command',
      toolStateLabel: '✓ Completed'
    })
    assert.deepEqual(tools[1], {
      kind: 'tool',
      toolName: 'read_file',
      toolState: 'running',
      toolLabel: 'Read file',
      toolStateLabel: '⏳ Running'
    })
    assert.equal(CJK_RE.test(JSON.stringify(answer)), false)

    const badActivity = await ctx.worker.request('office.activity', { botName: '' })
    assert.equal(badActivity.ok, false)
    assert.match(badActivity.error || '', /must not be empty/)
    assert.equal(CJK_RE.test(String(badActivity.error)), false)

    const badChat = await ctx.worker.request('office.openChat', { botName: '', chatId: 'chat-1' })
    assert.equal(badChat.ok, false)
    assert.match(badChat.error || '', /must not be empty/)
    assert.equal(CJK_RE.test(String(badChat.error)), false)

    const zhAnswer = await ctx.worker.request('office.activity', {
      botName: 'Bot-One',
      language: 'zh-CN'
    })
    assert.equal(zhAnswer.language, 'zh-CN')
    const zhTools = zhAnswer.steps.filter((step) => step.kind === 'tool')
    assert.equal(zhTools[0].kind === 'tool' && zhTools[0].toolLabel, '执行命令')
  } finally {
    await ctx.deactivate()
  }
})
