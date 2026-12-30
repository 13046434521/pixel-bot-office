// Worker main entry. Orca calls the default export once on start and awaits `deactivate` on stop.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  createOfficeController,
  type OfficeController,
  type OfficeDeps
} from './core'
import { createDefaultOfficeDeps } from './defaults'

let controller: OfficeController | null = null
let testDeps: Partial<OfficeDeps> | null = null

/**
 * Test seam used by `worker.test.ts`: `mountWorker` loads this module and calls the default
 * export, so tests inject fake CLI/collector/timer dependencies instead of spawning real Orca CLI.
 * Never called by production code.
 */
export function setWorkerTestDeps(deps: Partial<OfficeDeps> | null): void {
  testDeps = deps
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const base = createDefaultOfficeDeps()
  const merged: OfficeDeps = testDeps ? { ...base, ...testDeps } : base
  if (controller) controller.dispose()
  controller = createOfficeController(orca, merged)
  await controller.ready
}

export function deactivate(): void {
  if (controller) {
    controller.dispose()
    controller = null
  }
}
