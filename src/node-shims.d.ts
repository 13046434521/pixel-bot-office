// Minimal Node typings for this plugin: Orca ships no @types/node, and the worker
// only uses a narrow, audited subset of Node built-ins. Kept in src so `tsc -p .` passes.

declare const process: {
  env: Record<string, string | undefined>
  platform: string
  cwd(): string
}

declare interface BufferLike extends Uint8Array {
  toString(encoding?: string): string
}

declare const Buffer: {
  from(input: Uint8Array | string, encoding?: string): BufferLike
  byteLength(input: string, encoding?: string): number
}

declare module 'node:child_process' {
  export interface ExecFileError extends Error {
    code?: string | number | null
    killed?: boolean
    signal?: string | null
  }
  export type ExecFileCallback = (
    error: ExecFileError | null,
    stdout: string | Uint8Array,
    stderr: string | Uint8Array
  ) => void
  export interface ExecFileOptions {
    timeout?: number
    maxBuffer?: number
    encoding?: string
    windowsHide?: boolean
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: ExecFileCallback
  ): unknown
}

declare module 'node:fs' {
  export interface ReadResult extends Uint8Array {
    toString(encoding?: string): string
  }
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, options: { encoding: string }): string
  export function readFileSync(path: string): ReadResult
  export function readdirSync(path: string): string[]
  export function statSync(path: string): { size: number }
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function basename(path: string): string
  export const sep: string
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}
