import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC_DIR = fileURLToPath(new URL('.', import.meta.url))
const ROOT_DIR = join(SRC_DIR, '..')
const PANEL_HTML = readFileSync(join(SRC_DIR, 'panel', 'index.html'), { encoding: 'utf8' })

interface ManifestSetting {
  key: string
  title: string
  description?: string
  type: string
  default: unknown
  enum?: unknown[]
  enumLabels?: string[]
}

interface Manifest {
  name: string
  description: string
  contributes: {
    panels: Array<{ id: string; title: string }>
    commands: Array<{ id: string; title: string }>
    settings: ManifestSetting[]
  }
  capabilities: Array<{ kind: string }>
}

const MANIFEST = JSON.parse(readFileSync(join(ROOT_DIR, 'orca-plugin.json'), { encoding: 'utf8' })) as Manifest

const CJK_OR_FULLWIDTH_RE = /[\u3000-\u9fff\uff00-\uffef]/
const KEY_RE =
  /^(app|common|controls|sync|warn|footer|empty|door|time|status|tool|toolState|jump|scene|board|compact|item|tv|activity|boss|error|room)\.[A-Za-z0-9_.]+$/

function extractScript(html: string): string {
  const match = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(match && match[1].length > 1000)
  return match[1]
}

function extractObjectLiteral(source: string, marker: string): string {
  const start = source.indexOf(marker)
  assert.ok(start >= 0, `missing ${marker}`)
  const open = source.indexOf('{', start + marker.length)
  assert.ok(open >= 0, `missing object after ${marker}`)
  let depth = 0
  let inString: string | null = null
  let escaped = false
  let index = open
  for (; index < source.length; index += 1) {
    const ch = source[index]
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inString) inString = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  assert.equal(depth, 0, `unbalanced object after ${marker}`)
  return source.slice(open, index + 1)
}

function loadPanelDictionary(): Record<string, Record<string, string>> {
  const script = extractScript(PANEL_HTML)
  const literal = extractObjectLiteral(script, 'var I18N = ')
  const evaluate = new Function(`return (${literal})`) as () => Record<string, Record<string, string>>
  return evaluate()
}

test('panel dictionaries cover every data-i18n/t() key and English copy has no CJK', () => {
  const script = extractScript(PANEL_HTML)
  const i18n = loadPanelDictionary()
  const zh = i18n['zh-CN']
  const en = i18n['en']
  assert.ok(zh && en)
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh-CN and en must share the same keys')

  const referenced = new Set<string>()
  for (const match of PANEL_HTML.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) referenced.add(match[1])
  const code = script.slice(script.indexOf('var DOOR_HINT_KEY'))
  for (const match of code.matchAll(/\bt\(\s*'([^']+)'/g)) referenced.add(match[1])
  for (const match of code.matchAll(/:\s*'([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)'/g)) {
    if (KEY_RE.test(match[1])) referenced.add(match[1])
  }
  assert.ok(referenced.size >= 120, `expected >= 120 referenced keys, got ${referenced.size}`)
  for (const key of referenced) {
    assert.equal(typeof zh[key], 'string', `zh-CN missing ${key}`)
    assert.equal(typeof en[key], 'string', `en missing ${key}`)
    assert.ok(zh[key].trim().length > 0, `zh-CN empty ${key}`)
    assert.ok(en[key].trim().length > 0, `en empty ${key}`)
  }
  for (const [key, value] of Object.entries(zh)) {
    assert.ok(value.trim().length > 0, `zh-CN empty ${key}`)
  }
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value.trim().length > 0, `en empty ${key}`)
    assert.equal(CJK_OR_FULLWIDTH_RE.test(value), false, `en copy for ${key} still has CJK: ${value}`)
  }
})

test('footer copy stays compact and door hint is first-visit only with dismiss persistence', () => {
  const script = extractScript(PANEL_HTML)
  const i18n = loadPanelDictionary()
  assert.equal(i18n['zh-CN']['footer.live'], '实时同步 · 更新于 {time}')
  assert.equal(i18n['en']['footer.live'], 'Live · Updated {time}')
  assert.equal(i18n['zh-CN']['footer.live'].includes('每 '), false)
  assert.equal(i18n['zh-CN']['footer.live'].includes('隐藏'), false)
  assert.equal(i18n['zh-CN']['footer.waiting'], '实时同步 · 等待 Worker 数据')
  assert.equal(i18n['zh-CN']['door.hint'], '点人弹小电视 📺 · 点绿黑板看规划 📋')

  // Top controls stay present.
  for (const id of ['btn-refresh', 'btn-pause', 'btn-view', 'btn-lang', 'door-hint', 'door-hint-close']) {
    assert.match(PANEL_HTML, new RegExp(`id="${id}"`))
  }
  assert.match(PANEL_HTML, /data-i18n="door\.hint"/)
  assert.match(script, /var DOOR_HINT_KEY = 'pixel-bot-office\.doorHintSeen'/)
  assert.match(script, /localStorage\.setItem\(DOOR_HINT_KEY, '1'\)/)
  assert.match(script, /localStorage\.getItem\(DOOR_HINT_KEY\) === '1'/)
  assert.match(script, /function hideDoorHint\(\)/)
  assert.match(script, /function openModal\(modal\) \{\s*hideDoorHint\(\)/)
  // Language switching wires settings change + globe button and updates relative time via t().
  assert.match(script, /api\.settings\.onDidChange/)
  assert.match(script, /setLanguageSetting\(target\)/)
  assert.match(script, /t\('time\.secondsAgo'/)
  assert.match(script, /t\('scene\.roomBadge'/)
  assert.match(script, /state\.uiLanguage = resolvePanelLanguage/)
})

test('manifest declares the language setting enum and keeps capabilities unchanged', () => {
  const language = MANIFEST.contributes.settings.find((setting) => setting.key === 'language')
  assert.ok(language, 'language setting missing')
  assert.equal(language.type, 'string')
  assert.equal(language.default, 'auto')
  assert.deepEqual(language.enum, ['auto', 'zh-CN', 'en'])
  assert.deepEqual(language.enumLabels, ['自动 / Auto', '简体中文', 'English'])
  assert.ok(language.title.includes('语言') && language.title.includes('Language'))
  assert.deepEqual(
    MANIFEST.capabilities.map((capability) => capability.kind),
    ['workspace:read', 'agent:read', 'settings:own', 'storage:own']
  )
  assert.match(MANIFEST.name, /Pixel Office/)
})
