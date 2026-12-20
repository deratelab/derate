import { beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc }))
const event = { event: 'spec', module: 'spec', stage: 'submit', outcome: 'ok' } as const
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)) }
beforeEach(() => { vi.resetModules(); ipc.mockReset(); ipc.mockResolvedValue(undefined) })

describe('A bounded, non-blocking diagnostics facade', () => {
  it('copies validated primitive fields before IPC; never serializes business input', async () => {
    const d = await import('@/infrastructure/desktop/diagnostics')
    const input = { ...event, count: 2 }
    void d.writeDiagnostic(input)
    input.count = 90
    await settle()
    expect(ipc).toHaveBeenCalledWith('diagnostics_write', { event: { ...event, count: 2 } })
  })
  it.each([
    { ...event, message: 'SENTINEL-PN-凭据-https://private/?token=secret' },
    { ...event, count: -1 }, { ...event, count: 65536 },
    { ...event, duration_ms: NaN }, { ...event, duration_ms: 4294967296 },
    { ...event, operation_id: 'SENTINEL-private-path' },
    { ...event, event: 'arbitrary' }
  ])('rejects out-of-contract input without sending any bytes: %#', async value => {
    const d = await import('@/infrastructure/desktop/diagnostics')
    expect(d.validDiagnosticEvent(value)).toBe(false)
    await d.writeDiagnostic(value as never)
    await settle()
    expect(ipc).not.toHaveBeenCalled()
  })
  it('bounds the queue while IPC is stalled and reports dropped count', async () => {
    let release!: () => void
    ipc.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const d = await import('@/infrastructure/desktop/diagnostics')
    void d.writeDiagnostic(event)
    await settle()
    for (let i = 0; i < 1000; i++) void d.writeDiagnostic(event)
    expect(d.diagnosticState().pending).toBeLessThanOrEqual(256)
    expect(d.diagnosticState().dropped).toBeGreaterThanOrEqual(745)
    release()
    await settle()
  })
  it('write failure never rejects into business flow or recursively logs failure', async () => {
    ipc.mockRejectedValue(new Error('SENTINEL Authorization Bearer private'))
    const d = await import('@/infrastructure/desktop/diagnostics')
    await expect(d.writeDiagnostic(event)).resolves.toBeUndefined()
    await settle()
    expect(d.isDiagnosticsAvailable()).toBe(false)
    expect(ipc).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(ipc.mock.calls)).not.toContain('SENTINEL')
  })
  it('export cancellation is normal; failure and malformed IPC response are unavailable', async () => {
    const d = await import('@/infrastructure/desktop/diagnostics')
    ipc.mockResolvedValueOnce(null)
    expect(await d.exportDiagnostics()).toBe('cancelled')
    ipc.mockRejectedValueOnce(new Error('SENTINEL C:\\private'))
    expect(await d.exportDiagnostics()).toBe('unavailable')
    ipc.mockResolvedValueOnce({ path: 'SENTINEL' })
    expect(await d.exportDiagnostics()).toBe('unavailable')
  })
  it('status requires a literal boolean and can recover after failure', async () => {
    const d = await import('@/infrastructure/desktop/diagnostics')
    ipc.mockResolvedValueOnce('yes')
    expect(await d.refreshDiagnosticsStatus()).toBe(false)
    ipc.mockResolvedValueOnce(true)
    expect(await d.refreshDiagnosticsStatus()).toBe(true)
  })
})
