import { assert, test } from 'orca/testing'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC_DIR = fileURLToPath(new URL('.', import.meta.url))
const PANEL_DIR = join(SRC_DIR, 'panel')

test('HTML panel keeps sandbox hygiene: no external URLs, no 100vh, no innerHTML or console calls', () => {
  const html = readFileSync(join(PANEL_DIR, 'index.html'), { encoding: 'utf8' })
  assert.ok(html.length > 10000)
  assert.equal(html.includes('100vh'), false)
  assert.equal(/https?:\/\//i.test(html), false)
  assert.equal(html.includes('innerHTML'), false)
  assert.equal(html.includes('outerHTML'), false)
  assert.equal(html.includes('eval('), false)
  assert.equal(html.includes('console.'), false)
  assert.match(html, /textContent/)
  assert.match(html, /orca\.on\('theme'/)
  assert.match(html, /office\.snapshot/)
  assert.match(html, /office\.refresh/)
  assert.match(html, /office\.avatar/)
  assert.match(html, /office\.openChat/)
  assert.match(html, /office\.activity/)
  assert.match(html, /ResizeObserver/)
  assert.match(html, /520/)
  assert.match(html, /wall-board-spot/)
  assert.match(html, /boss-door-spot/)
  assert.match(html, /boss-badge/)
  assert.match(html, /seat-spot/)
  assert.match(html, /av-head/)
  assert.match(html, /seat-bubble/)
  assert.match(html, /seat-plate/)
  assert.match(html, /tv-unit/)
  assert.match(html, /big-board/)
  assert.match(html, /compact-list/)
  assert.match(html, /--orca-background/)
  assert.match(html, /--orca-foreground/)
  assert.match(html, /data:image/)
  assert.match(html, /assets\/avatars\//)

  // The inline panel script must parse without a syntax error (compile only, never executed here).
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch && scriptMatch[1].length > 1000)
  const compile = new Function(scriptMatch[1]) as unknown
  assert.equal(typeof compile, 'function')
})

test('bundled avatar thumbnails are valid 128x128 PNGs with bounded size', () => {
  const dir = join(PANEL_DIR, 'assets', 'avatars')
  const files = readdirSync(dir).filter((name) => name.endsWith('.png'))
  assert.ok(files.length >= 1)
  let total = 0
  for (const name of files) {
    assert.match(name, /^[A-Za-z0-9_-]+\.png$/)
    const full = join(dir, name)
    const bytes = readFileSync(full)
    total += statSync(full).size
    assert.ok(bytes.length > 100 && bytes.length < 128 * 1024, `${name} size ${bytes.length}`)
    // PNG signature and IHDR width/height (big-endian at offsets 16 and 20).
    assert.deepEqual(Array.from(bytes.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10])
    const width = bytes[16] * 16777216 + bytes[17] * 65536 + bytes[18] * 256 + bytes[19]
    const height = bytes[20] * 16777216 + bytes[21] * 65536 + bytes[22] * 256 + bytes[23]
    assert.equal(width, 128, `${name} width`)
    assert.equal(height, 128, `${name} height`)
  }
  assert.ok(total < 1024 * 1024)
})
