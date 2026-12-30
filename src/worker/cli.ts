// Safe CLI bridge: every Orca CLI call goes through execFile with an argv array (never a shell string).
// Timeout is 8 s per command; the binary is discovered as ORCA_CLI -> orca on PATH -> bundled fallback.
import { execFile } from 'node:child_process'
import type { ExecFileCallback, ExecFileError, ExecFileOptions } from 'node:child_process'
import { existsSync } from 'node:fs'

export const CLI_TIMEOUT_MS = 8000
export const CLI_MAX_BUFFER = 8 * 1024 * 1024
export const ORCA_FALLBACK_PATH =
  'C:\\Users\\Administrator\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'

export interface OrcaRunner {
  run(args: string[], timeoutMs?: number): Promise<string>
  runJson(args: string[], timeoutMs?: number): Promise<unknown>
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: ExecFileCallback
) => unknown

export interface RunnerOptions {
  execFileImpl?: ExecFileLike
  env?: Record<string, string | undefined>
  timeoutMs?: number
  exists?: (path: string) => boolean
}

/** Candidate binaries in priority order, de-duplicated, without ever touching a shell. */
export function candidateOrcaPaths(env: Record<string, string | undefined> = process.env): string[] {
  const result: string[] = []
  const custom = typeof env.ORCA_CLI === 'string' ? env.ORCA_CLI.trim() : ''
  if (custom) result.push(custom)
  result.push('orca')
  result.push(ORCA_FALLBACK_PATH)
  return result.filter((value, index) => value.length > 0 && result.indexOf(value) === index)
}

function snippet(value: unknown, max = 180): string {
  const text = value == null ? '' : String(value).replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function asText(value: string | Uint8Array | null | undefined): string {
  if (typeof value === 'string') return value
  if (value && typeof value.toString === 'function') return String(value)
  return ''
}

function formatFailure(args: string[], error: ExecFileError, stderr: string): Error {
  const command = `orca ${args[0] ?? ''} ${args[1] ?? ''}`.trim()
  if (error && (error.killed || error.code === 'ETIMEDOUT')) {
    return new Error(`${command} 超时（>${CLI_TIMEOUT_MS}ms）`)
  }
  const detail = snippet(stderr || error?.message || error?.code || 'unknown error')
  return new Error(`${command} 失败: ${detail}`)
}

export function createOrcaRunner(options: RunnerOptions = {}): OrcaRunner {
  const env = options.env ?? process.env
  const timeoutMs = options.timeoutMs ?? CLI_TIMEOUT_MS
  const execFileImpl: ExecFileLike =
    options.execFileImpl ??
    ((file, args, opts, cb) => execFile(file, args, opts, cb as never))
  const exists = options.exists ?? existsSync
  let resolved: string | null = null

  const run = (args: string[], overrideTimeoutMs?: number): Promise<string> => {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      return Promise.reject(new Error('orca CLI 参数必须是字符串数组'))
    }
    const candidates = resolved ? [resolved] : candidateOrcaPaths(env)
    const limit = overrideTimeoutMs ?? timeoutMs

    return new Promise<string>((resolvePromise, rejectPromise) => {
      let index = 0
      const tryNext = (lastError: ExecFileError | null): void => {
        if (index >= candidates.length) {
          rejectPromise(
            new Error(`找不到可用的 orca CLI：${snippet(lastError?.message ?? 'not found')}`)
          )
          return
        }
        const bin = candidates[index++]
        // Static fallback (and a custom path that does not exist) is skipped cheaply.
        if ((bin === ORCA_FALLBACK_PATH || bin !== 'orca') && !exists(bin)) {
          if (bin !== 'orca') {
            tryNext(lastError)
            return
          }
        }
        let settled = false
        const callback: ExecFileCallback = (error, stdout, stderr) => {
          if (settled) return
          settled = true
          if (error) {
            const code = typeof error.code === 'string' ? error.code : ''
            if (
              code === 'ENOENT' ||
              code === 'EACCES' ||
              code === 'EPERM' ||
              (error.killed && !asText(stdout) && !asText(stderr))
            ) {
              if (error.killed && error.code !== 'ENOENT') {
                rejectPromise(formatFailure(args, error, asText(stderr)))
                return
              }
              tryNext(error)
              return
            }
            rejectPromise(formatFailure(args, error, asText(stderr)))
            return
          }
          resolved = bin
          resolvePromise(asText(stdout))
        }
        try {
          execFileImpl(
            bin,
            args,
            {
              timeout: limit,
              maxBuffer: CLI_MAX_BUFFER,
              windowsHide: true,
              encoding: 'utf8'
            },
            callback
          )
        } catch (thrown) {
          rejectPromise(
            new Error(
              `orca CLI 启动失败: ${snippet(thrown instanceof Error ? thrown.message : thrown)}`
            )
          )
        }
      }
      tryNext(null)
    })
  }

  const runJson = async (args: string[], overrideTimeoutMs?: number): Promise<unknown> => {
    const output = await run(args, overrideTimeoutMs)
    let parsed: unknown
    try {
      parsed = JSON.parse(output.replace(/^\uFEFF/, ''))
    } catch {
      throw new Error(`orca ${args[0] ?? ''} 返回了非 JSON 输出`)
    }
    if (parsed && typeof parsed === 'object' && (parsed as { ok?: unknown }).ok === false) {
      const errorField = (parsed as { error?: { message?: unknown; code?: unknown } }).error
      const message =
        errorField && typeof errorField.message === 'string'
          ? errorField.message
          : errorField && typeof errorField.code === 'string'
            ? errorField.code
            : '命令返回失败'
      throw new Error(`orca ${args[0] ?? ''} 失败: ${snippet(message)}`)
    }
    return parsed
  }

  return { run, runJson }
}
