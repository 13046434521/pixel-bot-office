// Local bot home discovery (read-only): only `bot.json` and `avatar.png` are ever touched.
// Encrypted files, cookies, credentials and any other bot-home data are intentionally ignored.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AvatarResponse } from '../protocol'

export const MAX_AVATAR_BYTES = 512 * 1024

export interface BotHome {
  botId: string
  name: string
  dir: string
  hasAvatar: boolean
  avatarPath: string | null
}

/** Read-only scan of `%USERPROFILE%\.orca\bots\*\bot.json` + existence check for `avatar.png`. */
export function scanBotHomes(homeDir: string = homedir()): BotHome[] {
  const root = join(homeDir, '.orca', 'bots')
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const homes: BotHome[] = []
  for (const entry of entries) {
    const dir = join(root, entry)
    const metaPath = join(dir, 'bot.json')
    if (!existsSync(metaPath)) continue
    try {
      const raw = readFileSync(metaPath, { encoding: 'utf8' })
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as { id?: unknown; name?: unknown }
      const botId = typeof parsed.id === 'string' ? parsed.id.trim() : ''
      if (!botId) continue
      const avatarPath = join(dir, 'avatar.png')
      const hasAvatar = existsSync(avatarPath)
      homes.push({
        botId,
        name: typeof parsed.name === 'string' ? parsed.name : '',
        dir,
        hasAvatar,
        avatarPath: hasAvatar ? avatarPath : null
      })
    } catch {
      // A malformed bot.json simply yields no entry; never abort the whole scan.
    }
  }
  return homes
}

export interface AvatarDeps {
  scan: () => BotHome[]
  readFile: (path: string) => Uint8Array
  byteLength: (text: string) => number
  sizeOf?: (path: string) => number
}

export type AvatarProvider = (botId: string) => Promise<AvatarResponse>

function defaultDeps(): AvatarDeps {
  return {
    scan: () => scanBotHomes(),
    readFile: (path) => readFileSync(path),
    byteLength: (text) => Buffer.byteLength(text, 'utf8'),
    sizeOf: (path) => statSync(path).size
  }
}

/**
 * Single-avatar request handler. Both the original file and the JSON answer must stay
 * within 512 KB; anything bigger is rejected so the panel falls back to the built-in SVG bot.
 */
export function createAvatarProvider(deps: AvatarDeps = defaultDeps()): AvatarProvider {
  return async (botId: string): Promise<AvatarResponse> => {
    const id = typeof botId === 'string' ? botId.trim() : ''
    if (!id) return { found: false, botId: '', reason: 'not_found' }
    try {
      const home = deps.scan().find((item) => item.botId === id && item.hasAvatar && item.avatarPath)
      if (!home || !home.avatarPath) return { found: false, botId: id, reason: 'not_found' }
      if (deps.sizeOf) {
        if (deps.sizeOf(home.avatarPath) > MAX_AVATAR_BYTES) {
          return { found: false, botId: id, reason: 'too_large' }
        }
      }
      const bytes = deps.readFile(home.avatarPath)
      if (!bytes || bytes.length === 0 || bytes.length > MAX_AVATAR_BYTES) {
        return { found: false, botId: id, reason: bytes && bytes.length > MAX_AVATAR_BYTES ? 'too_large' : 'not_found' }
      }
      const dataUrl = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
      const response: AvatarResponse = {
        found: true,
        botId: id,
        mimeType: 'image/png',
        bytes: bytes.length,
        dataUrl
      }
      if (deps.byteLength(JSON.stringify(response)) > MAX_AVATAR_BYTES) {
        return { found: false, botId: id, reason: 'too_large' }
      }
      return response
    } catch {
      return { found: false, botId: id, reason: 'error' }
    }
  }
}
