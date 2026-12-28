import { invoke } from '@tauri-apps/api/core'

export type DiagnosticEvent = {
  event: 'ui_error' | 'catalog' | 'parse' | 'smart' | 'spec' | 'bom' | 'selection' | 'export'
  module: 'app' | 'catalog' | 'parse' | 'smart' | 'spec' | 'bom' | 'selection'
  stage:
    | 'setup'
    | 'reload'
    | 'refresh'
    | 'capture'
    | 'verify'
    | 'submit'
    | 'match'
    | 'apply'
    | 'add'
    | 'export'
  outcome: 'ok' | 'failed' | 'cancelled' | 'unavailable'
  duration_ms?: number
  count?: number
  operation_id?: string
  code?: 'unavailable' | 'invalid_event' | 'storage' | 'ipc' | 'cancelled'
}

const allowed = {
  event: ['ui_error', 'catalog', 'parse', 'smart', 'spec', 'bom', 'selection', 'export'],
  module: ['app', 'catalog', 'parse', 'smart', 'spec', 'bom', 'selection'],
  stage: [
    'setup',
    'reload',
    'refresh',
    'capture',
    'verify',
    'submit',
    'match',
    'apply',
    'add',
    'export'
  ],
  outcome: ['ok', 'failed', 'cancelled', 'unavailable'],
  code: ['unavailable', 'invalid_event', 'storage', 'ipc', 'cancelled']
} as const
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_QUEUE = 256
let available = true
let draining = false
let dropped = 0
const queue: DiagnosticEvent[] = []

/** Validate at the IPC boundary, including extra properties supplied by JS callers. */
export function validDiagnosticEvent(value: unknown): value is DiagnosticEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).some(
      (key) => ![...Object.keys(allowed), 'duration_ms', 'count', 'operation_id'].includes(key)
    )
  )
    return false
  for (const key of ['event', 'module', 'stage', 'outcome', 'code'] as const) {
    if (key === 'code' && record[key] === undefined) continue
    if (!(allowed[key] as readonly unknown[]).includes(record[key])) return false
  }
  for (const [key, max] of [
    ['duration_ms', 600000],
    ['count', 10000]
  ] as const) {
    if (
      record[key] !== undefined &&
      (!Number.isSafeInteger(record[key]) ||
        (record[key] as number) < 0 ||
        (record[key] as number) > max)
    )
      return false
  }
  return (
    record.operation_id === undefined ||
    (typeof record.operation_id === 'string' && UUID_V4.test(record.operation_id))
  )
}

export function diagnosticState(): Readonly<{
  available: boolean
  pending: number
  dropped: number
}> {
  return { available, pending: queue.length + Number(draining), dropped }
}

async function drain(): Promise<void> {
  try {
    while (queue.length) {
      const event = queue.shift()!
      try {
        await invoke('diagnostics_write', { event })
      } catch {
        available = false
        dropped += queue.length + 1
        queue.length = 0
        break
      }
    }
  } finally {
    draining = false
  }
}

export function isDiagnosticsAvailable(): boolean {
  return available
}
export async function writeDiagnostic(event: DiagnosticEvent): Promise<void> {
  if (!available || !validDiagnosticEvent(event) || queue.length + Number(draining) >= MAX_QUEUE) {
    dropped++
    return
  }
  // Copy the validated primitive fields: callers cannot mutate queued records later.
  queue.push({ ...event })
  if (!draining) {
    draining = true
    queueMicrotask(() => {
      void drain()
    })
  }
}
export async function refreshDiagnosticsStatus(): Promise<boolean> {
  try {
    available = (await invoke<unknown>('diagnostics_status')) === true
    return available
  } catch {
    available = false
    return false
  }
}
export async function exportDiagnostics(): Promise<'exported' | 'cancelled' | 'unavailable'> {
  try {
    const result = await invoke<unknown>('diagnostics_export')
    if (result === 'exported') return 'exported'
    if (result === null) return 'cancelled'
    available = false
    return 'unavailable'
  } catch {
    available = false
    return 'unavailable'
  }
}
