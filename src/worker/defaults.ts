// Default worker dependencies wired to the real CLI runner, collector and local avatar provider.
import { createAvatarProvider, scanBotHomes } from './avatar'
import { createOrcaRunner } from './cli'
import { collectOfficeSnapshot } from './collector'
import { realTimers, type OfficeDeps } from './core'

export function createDefaultOfficeDeps(): OfficeDeps {
  const runner = createOrcaRunner()

  const runOrca = async (args: string[]): Promise<unknown> => {
    const text = await runner.run(args)
    const trimmed = text.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed.replace(/^\uFEFF/, ''))
      } catch {
        return text
      }
    }
    return text
  }

  return {
    collect: (options) =>
      collectOfficeSnapshot(
        {
          runOrca: (args) => runner.runJson(args),
          scanBotHomes: () => scanBotHomes()
        },
        options
      ),
    runOrca,
    readAvatar: createAvatarProvider(),
    timers: realTimers,
    setLanguage: (language) => runner.setLanguage?.(language)
  }
}
