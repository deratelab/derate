import { afterEach, describe, expect, it, vi } from 'vitest'
import type { invoke } from '@tauri-apps/api/core'
import { CatalogApplication } from '@/features/catalog'
import { setLocale } from '@/composables/useLocale'
import { catalogErrorCode, formatCatalogUserError, isCatalogErrorMessage } from '@/features/catalog-records/read'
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
  it('keeps mounted source management available while over budget and resumes after recovery', async () => {
    const { owner, call } = ownerHarness()
    await owner.loadFacts()
    const restricted = { ...catalogNativeFixture('v2', 2).summary, projectionBytes: 18 * 1024 * 1024 }
    call.mockResolvedValueOnce(restricted)
    await owner.refreshStatus()
    expect(owner.state.native).toEqual(restricted)
    expect(owner.state.summary).toMatchObject({ state: 'unavailable', detail: 'catalog-local-projection-limit' })
    expect(owner.state.factsState).toBe('failed')
    expect(owner.state.error).toBe('catalog-local-projection-limit')
    expect(() => owner.localProjectionForRun()).toThrow('catalog-local-refresh-required')
    call.mockResolvedValueOnce(restricted)
    await expect(owner.loadFacts(true)).rejects.toThrow('catalog-local-projection-limit')
    expect(owner.state.native).toEqual(restricted)
    const recovered = catalogNativeFixture('v3', 3)
    call.mockResolvedValueOnce(recovered.summary).mockResolvedValueOnce(recovered.page).mockResolvedValueOnce(recovered.summary)
    await owner.loadFacts(true)
    expect(owner.localProjectionForRun()?.snapshot.summary.generation).toBe(3)
    expect(owner.state.factsState).toBe('ready')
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
  it('distinguishes local capacity, conflicts and future times without exposing raw diagnostics', () => {
    const raw = 'D:/test-data/synthetic-only.zip; database driver details'
    const cases = [
      ['catalog-local-budget', '快照容量'],
      ['catalog-conflict', '状态与请求冲突'],
      ['catalog-evidence-document-conflict', '厂家不符'],
      ['catalog-version-immutable', '摘要不同'],
      ['catalog-generated-in-future', '24 小时']
    ]
    for (const [code, label] of cases) {
      expect(isCatalogErrorMessage(code)).toBe(true)
      const result = formatCatalogUserError({ code, message: raw, member: raw })
      expect(result).toContain(label)
      expect(result).not.toContain(raw)
      expect(result).not.toContain(code)
    }
    expect(formatCatalogUserError({ code: 'catalog-conflict', packageId: 'sample', partKey: 'test:ORBIT-R' })).toContain('sample / test:ORBIT-R')
    const failure = { code: 'json-invalid', message: raw, member: 'parts.jsonl', row: 12 }
    expect(formatCatalogUserError(failure)).toContain('parts.jsonl 第 12 行')
    expect(formatCatalogUserError({ ...failure, row: 'private data' })).not.toContain('private data')
    expect(formatCatalogUserError('unrecognized reason: ' + raw)).not.toContain(raw)
  })
  it('maps a stringified Error prefix without displaying its internal diagnostic suffix', () => {
    const raw = 'Error: catalog-profile-in-use: synthetic-private-detail'
    expect(formatCatalogUserError(raw)).toContain('另一个工作台实例占用')
    expect(formatCatalogUserError(raw)).not.toContain('synthetic-private-detail')
    expect(formatCatalogUserError('unrelated reason: catalog-profile-in-use')).not.toContain('另一个工作台实例占用')
  })
  it('maps Catalog diagnostic codes to user-facing messages', () => {
    expect(isCatalogErrorMessage('database-recovery-required')).toBe(true)
    expect(formatCatalogUserError('file-dialog-active')).not.toContain('file-dialog-active')
  })
})

it('presents English catalog errors while retaining stable codes and safe diagnostic identities', () => {
  try {
    setLocale('en-US')
    const reason = { code: 'json-invalid', member: 'parts.jsonl', row: 12, message: 'private detail' }
    expect(catalogErrorCode(reason)).toBe('json-invalid')
    expect(formatCatalogUserError(reason)).toBe('The package could not be parsed. Check file integrity. (parts.jsonl, line 12)')
    expect(formatCatalogUserError({ code: 'catalog-conflict', packageId: 'sample', partKey: 'test:ORBIT-R' })).toContain('sample / test:ORBIT-R')
    expect(formatCatalogUserError('Error: catalog-profile-in-use: private detail')).toContain('Another workbench instance')
    expect(formatCatalogUserError('file-unavailable: private detail')).not.toContain('private detail')
    expect(formatCatalogUserError({ ...reason, member: 'private detail' })).not.toContain('private detail')
    expect(formatCatalogUserError('unexpected: private detail')).toBe('The local component catalog could not be read. Try again later.')
  } finally { setLocale('zh-CN') }
})
