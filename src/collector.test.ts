import { assert, test } from 'orca/testing'
import {
  CLI_CONCURRENCY,
  DAY_MS,
  MAX_WARNINGS,
  collectOfficeSnapshot,
  type CollectDeps
} from './worker/collector'
import type { OfficeSnapshot } from './protocol'

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0)

interface ChatFixture {
  id?: string
  title?: string
  lastActivityAt?: number | null
  lastTurn?: { state?: string; at?: number; outcome?: string } | null
  lastAsked?: string | null
  lastSaid?: string | null
  closed?: boolean
  home?: boolean
}

interface ItemFixture {
  uid?: string
  number?: number
  title?: string
  doneMeans?: string | null
  status?: string
  chat?: { title?: string; id?: string }
  wait?: { text?: string } | null
  question?: { gist?: string } | null
  owner?: { name?: string }
  assignee?: { name?: string }
  updatedAt?: number | null
}

interface BotFixture {
  id?: string
  name: string
  agent?: string
  specialty?: string
  paused?: boolean
}

interface WorktreeFixture {
  displayName?: string
  repo?: string
  branch?: string
  status?: string
  lastActivityAt?: number
  bot?: string
  agents?: Array<{ conversationName?: string }>
}

interface Fixture {
  bots?: BotFixture[]
  chats?: Record<string, ChatFixture[]>
  items?: Record<string, ItemFixture[]>
  worktrees?: WorktreeFixture[]
  /** agent read results keyed by session id; default is an empty entry list. */
  agentReads?: Record<string, unknown>
  fail?: {
    botList?: string
    chats?: Record<string, string>
    items?: Record<string, string>
    worktrees?: string
    agentReads?: Record<string, string>
  }
}

function groupChat(id: string, title: string, lastActivityAt: number, turnState?: string): ChatFixture {
  return {
    id: `bot-group-member-${id}`,
    title,
    lastActivityAt,
    lastTurn: turnState ? { state: turnState, at: lastActivityAt, outcome: 'success' } : null,
    lastAsked: '',
    lastSaid: '',
    closed: false,
    home: false
  }
}

function makeRun(fixture: Fixture, calls?: string[][]) {
  const fail = fixture.fail || {}
  return async (args: string[]): Promise<unknown> => {
    if (calls) calls.push(args)
    if (args[0] === 'bot' && args[1] === 'list') {
      if (fail.botList) throw new Error(fail.botList)
      return { ok: true, result: { bots: fixture.bots || [] } }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      const failure = fail.chats && fail.chats[name]
      if (failure) throw new Error(failure)
      return { ok: true, result: { chats: (fixture.chats || {})[name] || [] } }
    }
    if (args[0] === 'bot' && args[1] === 'item') {
      const name = args[args.indexOf('--bot') + 1]
      const failure = fail.items && fail.items[name]
      if (failure) throw new Error(failure)
      return { ok: true, result: { items: (fixture.items || {})[name] || [] } }
    }
    if (args[0] === 'worktree' && args[1] === 'ps') {
      if (fail.worktrees) throw new Error(fail.worktrees)
      return { ok: true, result: { worktrees: fixture.worktrees || [] } }
    }
    if (args[0] === 'agent' && args[1] === 'read') {
      const sessionId = args[2]
      const failure = fail.agentReads && fail.agentReads[sessionId]
      if (failure) throw new Error(failure)
      const canned = fixture.agentReads && fixture.agentReads[sessionId]
      if (canned !== undefined) return canned
      return { ok: true, result: { entries: [] } }
    }
    throw new Error(`unexpected command: ${args.join(' ')}`)
  }
}

function makeDeps(fixture: Fixture, calls?: string[][]): CollectDeps {
  return {
    runOrca: makeRun(fixture, calls),
    scanBotHomes: () => []
  }
}

function collect(
  fixture: Fixture,
  overrides: { hideInactiveGroupsDays?: number; refreshIntervalSec?: number; language?: 'zh-CN' | 'en' } = {}
): Promise<OfficeSnapshot> {
  return collectOfficeSnapshot(makeDeps(fixture), {
    now: NOW,
    refreshIntervalSec: overrides.refreshIntervalSec ?? 10,
    hideInactiveGroupsDays: overrides.hideInactiveGroupsDays ?? 7,
    language: overrides.language
  })
}

function roomByTitle(snapshot: OfficeSnapshot, title: string) {
  const room = snapshot.rooms.find((candidate) => candidate.title === title)
  assert.ok(room, `missing room ${title}; got ${snapshot.rooms.map((r) => r.title).join(', ')}`)
  return room
}

function botByName(snapshot: OfficeSnapshot, name: string) {
  const bot = snapshot.bots.find((candidate) => candidate.name === name)
  assert.ok(bot, `missing bot ${name}`)
  return bot
}

test('discovers groups dynamically by shared title and falls back to solo studio', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Bot-A', agent: 'opencode2', specialty: 'Alpha work' },
      { id: 'b', name: 'Bot-B', agent: 'kimi', specialty: 'Beta work' },
      { id: 'c', name: 'Bot-C', agent: 'antigravity', specialty: 'Gamma work' },
      { id: 'd', name: 'Bot-D', agent: 'kimi', specialty: 'Delta work' },
      { id: 'e', name: 'Bot-E', agent: 'opencode2', specialty: 'Solo work' }
    ],
    chats: {
      'Bot-A': [
        groupChat('a-roomx', 'Room-X', NOW - 1000, 'settled'),
        groupChat('a-only', 'Alone-Z', NOW - 500, 'open'),
        { id: 'a-home', title: 'Home', lastActivityAt: NOW - 5000, lastTurn: { state: 'settled' } }
      ],
      'Bot-B': [groupChat('b-roomx', 'Room-X', NOW - 2000, 'settled')],
      'Bot-C': [groupChat('c-roomy', 'Room-Y', NOW - 3000, 'open')],
      'Bot-D': [groupChat('d-roomy', 'Room-Y', NOW - 4000, 'settled')],
      'Bot-E': [{ id: 'e-home', title: 'Home', lastActivityAt: NOW - 6000, lastTurn: { state: 'settled' } }]
    },
    items: {},
    worktrees: []
  }
  const snapshot = await collect(fixture)
  assert.equal(snapshot.warnings.length, 0)
  assert.equal(snapshot.rooms.length, 3)
  assert.equal(snapshot.rooms.filter((room) => room.kind === 'group').length, 2)

  const roomX = roomByTitle(snapshot, 'Room-X')
  assert.deepEqual(
    roomX.memberIds.slice().sort(),
    ['a', 'b']
  )
  const roomY = roomByTitle(snapshot, 'Room-Y')
  assert.deepEqual(roomY.memberIds.slice().sort(), ['c', 'd'])

  const solo = roomByTitle(snapshot, '单兵工作室')
  assert.equal(solo.key, 'solo')
  assert.deepEqual(solo.memberIds, ['e'])

  // A one-bot chat with a bot-group-member- id is NOT a shared group.
  assert.equal(snapshot.rooms.some((room) => room.title === 'Alone-Z'), false)
  // No hardcoded room or bot names leak into an unrelated fixture.
  const serialized = JSON.stringify(snapshot)
  assert.equal(serialized.includes('研发组'), false)
  assert.equal(serialized.includes('Lucas'), false)
})

test('aggregates bot status with needs_you > working > waiting > idle priority', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Worker', agent: 'opencode2' },
      { id: 'b', name: 'Waiter', agent: 'kimi' },
      { id: 'c', name: 'Owner', agent: 'antigravity' },
      { id: 'd', name: 'Idler', agent: 'kimi' }
    ],
    chats: {
      Worker: [groupChat('w', 'Room-S', NOW - 100, 'open')],
      Waiter: [groupChat('s', 'Room-S', NOW - 200, 'settled')],
      Owner: [groupChat('o', 'Room-S', NOW - 300, 'settled')],
      Idler: [groupChat('i', 'Room-S', NOW - 400, 'settled')]
    },
    items: {
      Waiter: [
        { uid: '1', number: 1, title: 'Wait task', status: 'waiting', chat: { title: 'Room-S' }, assignee: { name: 'Waiter' }, owner: { name: 'Waiter' } }
      ],
      Owner: [
        { uid: '2', number: 2, title: 'Needs boss task', status: 'needs_you', chat: { title: 'Room-S' }, assignee: { name: 'Owner' }, owner: { name: 'Owner' } }
      ]
    },
    worktrees: [
      { bot: 'Worker', displayName: 'Worker', repo: 'demo', branch: 'refs/heads/feature/x', status: 'working', lastActivityAt: NOW - 10 }
    ]
  }
  const snapshot = await collect(fixture)
  assert.equal(botByName(snapshot, 'Worker').status, 'working')
  assert.equal(botByName(snapshot, 'Waiter').status, 'waiting')
  assert.equal(botByName(snapshot, 'Owner').status, 'needs_you')
  assert.equal(botByName(snapshot, 'Idler').status, 'idle')
  assert.equal(botByName(snapshot, 'Worker').bubble, '⚡ 正在干活')
  assert.equal(botByName(snapshot, 'Worker').worktree?.branch, 'feature/x')
  assert.equal(botByName(snapshot, 'Worker').worktree?.name, 'Worker')

  const room = roomByTitle(snapshot, 'Room-S')
  assert.equal(room.workingCount, 1)
  assert.equal(room.idleCount, 3)
  assert.equal(room.needsYouCount, 1)
  assert.equal(room.waitingCount, 1)
  assert.equal(snapshot.totals.working, 1)
  assert.equal(snapshot.totals.needsYou, 1)
  assert.equal(snapshot.totals.waiting, 1)
})

test('synthesizes the 3-line blackboard using needs_you > waiting > working priority', async () => {
  const baseBots: BotFixture[] = [
    { id: 'a', name: 'Worker', agent: 'opencode2' },
    { id: 'b', name: 'Idler', agent: 'kimi' }
  ]
  const baseChats = {
    Worker: [groupChat('w', 'Board-Room', NOW - 100, 'open')],
    Idler: [groupChat('i', 'Board-Room', NOW - 200, 'settled')]
  }
  const owner = { name: 'Task-Owner' }
  const items: ItemFixture[] = [
    { uid: 'p', number: 10, title: 'Planned-Task', status: 'planned', chat: { title: 'Board-Room' }, owner, assignee: owner, updatedAt: NOW - 10 },
    { uid: 'w', number: 11, title: 'Waiting-Task', status: 'waiting', chat: { title: 'Board-Room' }, wait: { text: 'Waiting-On-Review' }, owner, assignee: owner, updatedAt: NOW - 20 },
    { uid: 'i', number: 12, title: 'Progress-Task', status: 'in_progress', chat: { title: 'Board-Room' }, owner, assignee: owner, updatedAt: NOW - 30 },
    { uid: 'n', number: 13, title: 'Needs-Task', status: 'needs_you', chat: { title: 'Board-Room' }, question: { gist: 'Approve-Need-X' }, owner, assignee: owner, updatedAt: NOW - 40 }
  ]
  const full = await collect({
    bots: baseBots,
    chats: baseChats,
    items: { Worker: items },
    worktrees: []
  })
  const room = roomByTitle(full, 'Board-Room')
  assert.match(room.blackboard.mission, /Needs-Task/)
  assert.match(room.blackboard.mission, /📌 总任务/)
  assert.match(room.blackboard.progress, /1 人干活中/)
  assert.match(room.blackboard.progress, /1 人待命/)
  assert.match(room.blackboard.progress, /活跃任务 4 项/)
  assert.match(room.blackboard.wait, /Approve-Need-X/)
  assert.match(room.blackboard.wait, /待老板拍板/)
  assert.equal(room.blackboard.tone, 'needs_you')

  const withoutNeeds = await collect({
    bots: baseBots,
    chats: baseChats,
    items: { Worker: items.filter((item) => item.status !== 'needs_you') },
    worktrees: []
  })
  const room2 = roomByTitle(withoutNeeds, 'Board-Room')
  assert.match(room2.blackboard.mission, /Progress-Task/)
  assert.match(room2.blackboard.wait, /Waiting-On-Review/)
  assert.equal(room2.blackboard.tone, 'waiting')

  const onlyWorking = await collect({
    bots: baseBots,
    chats: baseChats,
    items: { Worker: items.filter((item) => item.status === 'in_progress' || item.status === 'planned') },
    worktrees: []
  })
  const room3 = roomByTitle(onlyWorking, 'Board-Room')
  assert.match(room3.blackboard.progress, /⚡ 进展/)
  assert.match(room3.blackboard.wait, /当前状态/)
  assert.match(room3.blackboard.wait, /暂无卡点/)
  assert.equal(room3.blackboard.tone, 'working')

  const calm = await collect({
    bots: baseBots,
    chats: {
      Worker: [groupChat('w', 'Board-Room', NOW - 100, 'settled')],
      Idler: [groupChat('i', 'Board-Room', NOW - 200, 'settled')]
    },
    items: {},
    worktrees: []
  })
  const room4 = roomByTitle(calm, 'Board-Room')
  assert.match(room4.blackboard.progress, /✅ 进展/)
  assert.match(room4.blackboard.wait, /☕ 当前状态/)
  assert.match(room4.blackboard.wait, /全员空闲/)
  assert.match(room4.blackboard.mission, /暂无活跃任务/)
  assert.equal(room4.blackboard.tone, 'idle')
})

test('filters long-inactive groups by hideInactiveGroupsDays and moves their bots to solo', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Old-A' },
      { id: 'b', name: 'Old-B' },
      { id: 'c', name: 'Fresh-C' },
      { id: 'd', name: 'Fresh-D' }
    ],
    chats: {
      'Old-A': [groupChat('oa', 'Old-Group', NOW - 8 * DAY_MS, 'settled')],
      'Old-B': [groupChat('ob', 'Old-Group', NOW - 9 * DAY_MS, 'settled')],
      'Fresh-C': [groupChat('fc', 'Fresh-Group', NOW - 2 * DAY_MS, 'settled')],
      'Fresh-D': [groupChat('fd', 'Fresh-Group', NOW - 3 * DAY_MS, 'settled')]
    },
    items: {},
    worktrees: []
  }
  const snapshot = await collect(fixture, { hideInactiveGroupsDays: 7 })
  assert.equal(snapshot.rooms.some((room) => room.title === 'Old-Group'), false)
  const solo = roomByTitle(snapshot, '单兵工作室')
  assert.deepEqual(solo.memberIds.slice().sort(), ['a', 'b'])
  assert.ok(roomByTitle(snapshot, 'Fresh-Group'))

  const shown = await collect(fixture, { hideInactiveGroupsDays: 10 })
  assert.ok(roomByTitle(shown, 'Old-Group'))
  assert.equal(shown.rooms.some((room) => room.title === '单兵工作室'), false)
})

test('degrades gracefully when individual subcommands fail and records warnings', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' }
    ],
    chats: {
      Alpha: [groupChat('a', 'Still-Here', NOW - 100, 'open')],
      Beta: [groupChat('b', 'Still-Here', NOW - 200, 'settled')]
    },
    items: {
      Beta: [
        { uid: 'i1', number: 7, title: 'Still visible task', status: 'needs_you', chat: { title: 'Still-Here' }, question: { gist: 'Still waiting' } }
      ]
    },
    fail: {
      chats: { Beta: 'chats-boom' },
      items: { Alpha: 'items-boom' },
      worktrees: 'worktree-boom'
    }
  }
  const snapshot = await collect(fixture)
  assert.ok(snapshot.warnings.length >= 3)
  assert.ok(snapshot.warnings.some((line) => line.includes('chats(Beta)') && line.includes('chats-boom')))
  assert.ok(snapshot.warnings.some((line) => line.includes('items(Alpha)') && line.includes('items-boom')))
  assert.ok(snapshot.warnings.some((line) => line.includes('worktree ps') && line.includes('worktree-boom')))
  assert.equal(snapshot.totals.warnings, snapshot.warnings.length)
  // Beta's chats failed, so Beta becomes solo; Alpha still forms with itself only? no — solo for both, but items still present.
  assert.equal(snapshot.items.some((item) => item.number === 7), true)
  assert.ok(snapshot.rooms.length >= 1)
  assert.equal(roomByTitle(snapshot, '单兵工作室').blackboard.tone, 'needs_you')

  const rootFailure = await collect({ fail: { botList: 'root-boom' } })
  assert.ok(rootFailure.warnings.some((line) => line.includes('bot list') && line.includes('root-boom')))
  assert.equal(rootFailure.bots.length, 0)
  assert.equal(rootFailure.rooms.length, 0)
  assert.ok(rootFailure.warnings.length <= MAX_WARNINGS)
})

test('passes XSS-sensitive text through unchanged and caps warning count', async () => {
  const xssTitle = '<img src=x onerror=alert(1)>'
  const xssQuestion = '"><svg onload=alert(2)>'
  const xssWait = '<script>alert(3)</script>'
  const xssSaid = '<b onmouseover=alert(4)>reply</b>'
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'X-Bot' },
      { id: 'b', name: 'Y-Bot' }
    ],
    chats: {
      'X-Bot': [
        {
          ...groupChat('x', 'X-Room', NOW - 100, 'settled'),
          lastSaid: xssSaid
        }
      ],
      'Y-Bot': [groupChat('y', 'X-Room', NOW - 200, 'settled')]
    },
    items: {
      'X-Bot': [
        {
          uid: 'x1',
          number: 1,
          title: xssTitle,
          status: 'needs_you',
          chat: { title: 'X-Room' },
          question: { gist: xssQuestion },
          wait: { text: xssWait }
        }
      ]
    },
    worktrees: []
  }
  const snapshot = await collect(fixture)
  const item = snapshot.items.find((candidate) => candidate.number === 1)
  assert.ok(item)
  assert.equal(item.title, xssTitle)
  assert.equal(item.question, xssQuestion)
  assert.equal(item.wait, xssWait)
  assert.equal(botByName(snapshot, 'X-Bot').lastSaid, xssSaid)
  const board = roomByTitle(snapshot, 'X-Room').blackboard
  assert.ok(board.mission.includes(xssTitle))
  assert.ok(board.wait.includes(xssQuestion))
  const serialized = JSON.stringify(snapshot)
  assert.ok(serialized.includes(xssTitle))
  assert.ok(serialized.includes(xssQuestion))
})

test('keeps CLI argv shell-free, bounds concurrency at 4 and keeps snapshots compact', async () => {
  const bots: BotFixture[] = []
  const chats: Record<string, ChatFixture[]> = {}
  const items: Record<string, ItemFixture[]> = {}
  const calls: string[][] = []
  for (let index = 0; index < 12; index += 1) {
    const name = `LoadBot-${index}`
    bots.push({ id: `b${index}`, name, agent: 'opencode2', specialty: `specialty ${index}` })
    chats[name] = [
      groupChat(`g${index}`, `Load-Group-${index % 3}`, NOW - index * 1000, index % 2 === 0 ? 'open' : 'settled'),
      groupChat(`h${index}`, `Load-Group-${index % 3}`, NOW - index * 1000 - 1, 'settled')
    ]
    items[name] = [
      {
        uid: `item-${index}`,
        number: index + 1,
        title: `Task title ${index} `.repeat(4),
        doneMeans: `Done means ${index} `.repeat(4),
        status: index === 0 ? 'needs_you' : index % 3 === 0 ? 'waiting' : 'planned',
        chat: { title: `Load-Group-${index % 3}` },
        wait: { text: `waiting text ${index} `.repeat(3) },
        question: { gist: `question gist ${index} `.repeat(3) },
        owner: { name },
        assignee: { name },
        updatedAt: NOW - index
      }
    ]
  }
  let active = 0
  let maxActive = 0
  const fixture: Fixture = { bots, chats, items, worktrees: [] }
  const baseRun = makeRun(fixture, calls)
  const deps: CollectDeps = {
    scanBotHomes: () => [],
    runOrca: async (args: string[]) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        await new Promise<void>((resolve) => setTimeout(resolve, 1))
        return await baseRun(args)
      } finally {
        active -= 1
      }
    }
  }
  const snapshot = await collectOfficeSnapshot(deps, {
    now: NOW,
    refreshIntervalSec: 10,
    hideInactiveGroupsDays: 7
  })
  assert.ok(maxActive <= CLI_CONCURRENCY, `expected <= ${CLI_CONCURRENCY} concurrent CLI calls, got ${maxActive}`)
  assert.ok(maxActive >= 2)

  // Every call is an argv array; bot names are passed as separate arguments, never via a shell string.
  assert.ok(calls.length > 0)
  for (const args of calls) {
    assert.ok(Array.isArray(args))
    for (const arg of args) assert.equal(typeof arg, 'string')
  }
  const chatCall = calls.find((args) => args[0] === 'bot' && args[1] === 'chats')
  assert.deepEqual(chatCall, ['bot', 'chats', '--bot', 'LoadBot-0', '--json'])
  assert.ok(calls.some((args) => args.join(' ') === 'worktree ps --since 24h --json'))

  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
  assert.ok(bytes < 256 * 1024, `snapshot must stay below 256 KiB, got ${bytes}`)
  assert.ok(bytes <= 30 * 1024, `representative snapshot should stay near 30 KiB target, got ${bytes}`)
})

test('extracts chatId, homeChatId, lastChatId and groupChats for one-click jumps', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Bot-A', agent: 'opencode2' },
      { id: 'b', name: 'Bot-B', agent: 'kimi' }
    ],
    chats: {
      'Bot-A': [
        groupChat('a-x1', 'Jump-Room', NOW - 100, 'open'),
        groupChat('a-x2', 'Jump-Room', NOW - 5000, 'settled'),
        { id: 'a-home', title: 'Home', lastActivityAt: NOW - 300, home: true },
        { id: 'a-home2', title: 'Home-Closed', lastActivityAt: NOW - 200, home: true, closed: true },
        groupChat('a-other', 'Other-Room', NOW - 50, 'settled')
      ],
      'Bot-B': [
        groupChat('b-x1', 'Jump-Room', NOW - 200, 'settled'),
        groupChat('b-y1', 'Other-Room', NOW - 60, 'settled')
      ]
    },
    items: {
      'Bot-A': [
        { uid: 'j1', number: 1, title: 'Jump task', status: 'in_progress', chat: { title: 'Jump-Room', id: 'bot-group-member-a-x1' }, owner: { name: 'Bot-A' } },
        { uid: 'j2', number: 2, title: 'No chat id task', status: 'planned', chat: { title: 'Jump-Room' }, owner: { name: 'Bot-A' } }
      ]
    },
    worktrees: []
  }
  const calls: string[][] = []
  const snapshot = await collectOfficeSnapshot(makeDeps({ ...fixture }, calls), {
    now: NOW,
    refreshIntervalSec: 10,
    hideInactiveGroupsDays: 7
  })
  const botA = botByName(snapshot, 'Bot-A')
  assert.equal(botA.homeChatId, 'a-home', 'homeChatId skips closed home chats')
  assert.equal(botA.lastChatId, 'bot-group-member-a-other', 'lastChatId follows the newest summaryChat')
  assert.deepEqual(botA.groupChats, [
    { title: 'Other-Room', chatId: 'bot-group-member-a-other' },
    { title: 'Jump-Room', chatId: 'bot-group-member-a-x1' }
  ], 'groupChats keeps activeGroups order and picks the latest open session per group')
  assert.deepEqual(
    botA.groupChats.map((entry) => entry.title),
    botA.groupTitles,
    'groupChats order matches groupTitles order'
  )
  const botB = botByName(snapshot, 'Bot-B')
  assert.deepEqual(botB.groupChats, [
    { title: 'Other-Room', chatId: 'bot-group-member-b-y1' },
    { title: 'Jump-Room', chatId: 'bot-group-member-b-x1' }
  ])

  const jumpTask = snapshot.items.find((item) => item.uid === 'j1')
  assert.equal(jumpTask?.chatId, 'bot-group-member-a-x1')
  const noChatTask = snapshot.items.find((item) => item.uid === 'j2')
  assert.equal(noChatTask?.chatId, '')

  // No hardcoded names leak.
  const serialized = JSON.stringify(snapshot)
  assert.equal(serialized.includes('研发组'), false)
  assert.equal(calls.length > 0, true)
})

test('fills activitySummary only for working bots and degrades silently on read failure', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'w', name: 'Worker', agent: 'opencode2' },
      { id: 't', name: 'Talker', agent: 'kimi' },
      { id: 'i', name: 'Idler', agent: 'kimi' }
    ],
    chats: {
      Worker: [groupChat('w1', 'Act-Room', NOW - 100, 'open')],
      Talker: [groupChat('t1', 'Act-Room', NOW - 200, 'open')],
      Idler: [groupChat('i1', 'Act-Room', NOW - 300, 'settled')]
    },
    items: {},
    worktrees: [],
    agentReads: {
      'bot-group-member-w1': {
        ok: true,
        result: {
          entries: [
            { kind: 'message', role: 'assistant', text: '先读一下配置文件看看问题' },
            { kind: 'tool', name: 'read_file', state: 'completed' },
            { kind: 'tool', name: 'write_file', state: 'completed' }
          ]
        }
      },
      'bot-group-member-t1': {
        ok: true,
        result: {
          entries: [
            { kind: 'message', role: 'assistant', text: 'NO_REPLY' },
            { kind: 'message', role: 'assistant', text: '正在整理最终结论，准备汇报给老板审阅确认' }
          ]
        }
      }
    }
  }
  const calls: string[][] = []
  const snapshot = await collectOfficeSnapshot(makeDeps(fixture, calls), {
    now: NOW,
    refreshIntervalSec: 10,
    hideInactiveGroupsDays: 7
  })
  assert.equal(botByName(snapshot, 'Worker').activitySummary, '🔧 写文件', 'newest tool entry wins')
  assert.equal(
    botByName(snapshot, 'Talker').activitySummary,
    '正在整理最终结论，准备汇报给老板审阅确认',
    'valid assistant message is used when no tool entry exists'
  )
  assert.equal(botByName(snapshot, 'Idler').activitySummary, '')

  const readCalls = calls.filter((args) => args[0] === 'agent' && args[1] === 'read')
  assert.equal(readCalls.length, 2, 'only working bots trigger agent read')
  assert.ok(readCalls.every((args) => typeof args[2] === 'string' && args[2].startsWith('bot-group-member-')))
  assert.ok(readCalls.every((args) => args[3] === '--limit' && args[4] === '10'))
  assert.equal(snapshot.warnings.length, 0, 'activity read failures must not pollute warnings')

  // Read failure degrades to '' without warnings.
  const failing: Fixture = {
    bots: [{ id: 'w', name: 'Worker', agent: 'opencode2' }],
    chats: { Worker: [groupChat('w1', 'Solo-Room', NOW - 100, 'open')] },
    items: {},
    worktrees: [],
    fail: { agentReads: { 'bot-group-member-w1': 'boom' } }
  }
  const failingSnapshot = await collect(failing)
  assert.equal(botByName(failingSnapshot, 'Worker').activitySummary, '')
  assert.equal(failingSnapshot.warnings.length, 0)

  // Snapshot stays compact and free of base64 payloads even with summaries.
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
  assert.ok(bytes < 30 * 1024, `snapshot should stay near 30 KiB, got ${bytes}`)
  const serialized = JSON.stringify(snapshot)
  assert.equal(serialized.includes('data:image'), false)
  assert.equal(serialized.includes('base64'), false)
})

test('renders English snapshot copy with no residual Chinese when language is en', async () => {
  const fixture: Fixture = {
    bots: [
      { id: 'a', name: 'Worker-A', agent: 'opencode2', specialty: 'Build things' },
      { id: 'b', name: 'Worker-B', agent: 'kimi', specialty: 'Review things' },
      { id: 'c', name: 'Solo-Bot', agent: 'kimi', specialty: 'Solo things' }
    ],
    chats: {
      'Worker-A': [groupChat('a1', 'Group-One', NOW - 100, 'open')],
      'Worker-B': [groupChat('b1', 'Group-One', NOW - 200, 'settled')],
      'Solo-Bot': [groupChat('c1', 'Alone-Room', NOW - 300, 'settled')]
    },
    items: {
      'Worker-B': [
        {
          uid: 'en-1',
          number: 1,
          title: 'Needs review',
          status: 'needs_you',
          chat: { title: 'Group-One' },
          question: { gist: 'Approve release' },
          owner: { name: 'Worker-B' },
          assignee: { name: 'Worker-B' },
          updatedAt: NOW - 10
        },
        {
          uid: 'en-2',
          number: 2,
          title: 'Waiting task',
          status: 'waiting',
          chat: { title: 'Group-One' },
          wait: { text: 'Waiting on reviewer' },
          owner: { name: 'Worker-B' },
          updatedAt: NOW - 20
        }
      ]
    },
    worktrees: [],
    agentReads: {
      'bot-group-member-a1': {
        ok: true,
        result: {
          entries: [
            { kind: 'message', role: 'assistant', text: 'Almost done' },
            { kind: 'tool', name: 'read_file', state: 'completed' }
          ]
        }
      }
    }
  }
  const snapshot = await collect(fixture, { language: 'en' })
  assert.equal(snapshot.language, 'en')
  assert.equal(botByName(snapshot, 'Worker-A').bubble, '⚡ Working')
  assert.equal(botByName(snapshot, 'Worker-A').activitySummary, '🔧 Read file')
  assert.equal(botByName(snapshot, 'Worker-B').bubble, '📋 Needs your call')
  assert.equal(snapshot.items.find((item) => item.uid === 'en-1')?.statusLabel, 'Needs decision')
  assert.equal(snapshot.items.find((item) => item.uid === 'en-2')?.statusLabel, 'Waiting')
  const group = roomByTitle(snapshot, 'Group-One')
  assert.match(group.blackboard.mission, /Mission/)
  assert.match(group.blackboard.mission, /Needs review/)
  assert.match(group.blackboard.progress, /Progress/)
  assert.match(group.blackboard.wait, /Waiting on you/)
  assert.equal(group.blackboard.tone, 'needs_you')
  const solo = roomByTitle(snapshot, 'Solo Studio')
  assert.equal(solo.title, 'Solo Studio')
  assert.match(solo.blackboard.mission, /Solo Studio/)
  const serialized = JSON.stringify(snapshot)
  assert.equal(/[\u3000-\u9fff\uff00-\uffef]/.test(serialized), false, serialized)

  // Failure warnings also follow the language and keep the raw error detail.
  const failing = await collect(
    {
      bots: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
      chats: { Alpha: [groupChat('a', 'Group-One', NOW - 100, 'open')] },
      fail: { botList: 'root-boom' }
    },
    { language: 'en' }
  )
  assert.ok(failing.warnings.some((line) => line.includes('bot list failed: root-boom')))
  assert.equal(/[\u3000-\u9fff\uff00-\uffef]/.test(failing.warnings.join('\n')), false)

  // Default remains zh-CN for old callers.
  const zh = await collect(fixture)
  assert.equal(zh.language, 'zh-CN')
  assert.equal(botByName(zh, 'Worker-A').bubble, '⚡ 正在干活')
})
