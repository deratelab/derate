import { afterEach, describe, expect, it, vi } from 'vitest'
import type { invoke } from '@tauri-apps/api/core'
import { CatalogApplication } from '@/features/catalog'
import { formatCatalogUserError, isCatalogErrorMessage } from '@/features/catalog-records/read'
import { catalogNativeFixture } from './native-fixture'

function ownerHarness(native = true) {
  if (native) vi.stubGlobal('window', Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }))
  else vi.stubGlobal('window', new EventTarget())
  let fixture = catalogNativeFixture()
  const call = vi.fn(async (command: string): Promise<unknown> => {
    if (command === 'catalog_local_summary') return fixture.summary
    if (command === 'catalog_local_parts') return fixture.page
    throw new Error('unexpected command ' + command)
  })
  const owner = new CatalogApplication(call as unknown as typeof invoke)
  return { owner, call, next: (version: string, generation: number) => { fixture = catalogNativeFixture(version, generation) } }
}
afterEach(() => { vi.unstubAllGlobals() })
describe('Catalog 1.0 application owner', () => {
  it('plain browser uses no native Catalog IPC', async () => {
    const { owner, call } = ownerHarness(false)
    await owner.loadFacts()
    expect(owner.state.summary?.state).toBe('no-active')
    expect(call).not.toHaveBeenCalled()
    owner.dispose()
  })
  it('deduplicates complete projection reads and freezes accepted facts', async () => {
    const { owner, call } = ownerHarness()
    const first = owner.loadFacts(), second = owner.loadFacts()
    expect(first).toBe(second)
    const projection = await first
    expect(projection?.facts[0].source).toBe('catalog-local')
    expect(Object.isFrozen(projection?.snapshot.parts[0].record)).toBe(true)
    expect(call.mock.calls.map(([cmd]) => cmd)).toEqual(['catalog_local_summary', 'catalog_local_parts', 'catalog_local_summary'])
    expect(await owner.loadFacts()).toBe(projection)
    owner.dispose()
  })
  it('summary-only refresh drops stale facts but keeps the captured snapshot immutable', async () => {
    const { owner, call, next } = ownerHarness()
    const old = await owner.loadFacts()
    next('v2', 2)
    call.mockClear()
    await owner.refreshStatus()
    expect(call.mock.calls.map(([cmd]) => cmd)).toEqual(['catalog_local_summary'])
    expect(owner.state.native?.generation).toBe(2)
    expect(old?.snapshot.summary.generation).toBe(1)
    expect(() => owner.localProjectionForRun()).toThrow('catalog-local-refresh-required')
    expect((await owner.loadFacts())?.snapshot.summary.generation).toBe(2)
    owner.dispose()
  })
  it('does not publish mismatched pages or read a retired protocol', async () => {
    const { owner, call } = ownerHarness()
    call.mockResolvedValueOnce({ protocol_version: 'partbench.lite/2.0' })
    await expect(owner.loadFacts()).rejects.toThrow('catalog-local-invalid')
    const { summary, page } = catalogNativeFixture()
    call.mockResolvedValueOnce(summary).mockResolvedValueOnce({ ...page, generation: 0 })
    await expect(owner.loadFacts()).rejects.toThrow('stale-generation')
    expect(owner.localFactsProjection).toBeNull()
    owner.dispose()
  })
  it('retains read-only summary on transport failure and revokes authority on confirmed corruption', async () => {
    const { owner, call } = ownerHarness()
    await owner.loadFacts()
    call.mockRejectedValueOnce(new Error('transport'))
    await owner.refreshStatus()
    expect(owner.state.native?.generation).toBe(1)
    expect(owner.state.error).toBe('transport')
    call.mockRejectedValueOnce({ code: 'database-recovery-required' })
    await owner.refreshStatus()
    expect(owner.state.summary?.state).toBe('recovery-required')
    expect(owner.localFactsProjection).toBeNull()
    expect(owner.state.native).toBeNull()
    owner.dispose()
  })
  it('maps Catalog diagnostic codes to user-facing messages', () => {
    expect(isCatalogErrorMessage('database-recovery-required')).toBe(true)
    expect(formatCatalogUserError('file-dialog-active')).not.toContain('file-dialog-active')
  })
})
