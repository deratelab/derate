import { describe, expect, it, vi } from 'vitest'
import type { invoke } from '@tauri-apps/api/core'
import type { LocalCatalogSummary } from '@/features/catalog-records/local-catalog'

describe('Catalog 1.0 owner mutation fence', () => {
  it('blocks old runs synchronously and never publishes a pre-write in-flight refresh', async () => {
    const browser = new EventTarget()
    vi.stubGlobal('window', browser)
    try {
      Object.defineProperty(browser, '__TAURI_INTERNALS__', { value: {} })
      const { CatalogApplication } = await import('@/features/catalog')
      const { LOCAL_CATALOG_CHANGING_EVENT, LOCAL_CATALOG_CHANGE_EVENT } =
        await import('@/features/catalog-records/local-catalog-projection')
      let generation = 1
      let pending: Promise<LocalCatalogSummary> | null = null
      const summary = () => ({
        protocolVersion: 'derate.catalog/1.0' as const,
        generation, snapshotKey: String(generation),
        mounts: [], history: [], projectionBytes: 0, counts: { verified: 0, tombstone: 0, draft: 0 }
      })
      const call = (async (command: string) => {
        expect(command).toBe('catalog_local_summary')
        return pending ?? summary()
      }) as typeof invoke
      const owner = new CatalogApplication(call)
      try {
        await owner.loadFacts()
        expect(owner.localProjectionForRun()?.snapshot.summary.generation).toBe(1)
        let finish!: (value: LocalCatalogSummary) => void
        pending = new Promise(resolve => { finish = resolve })
        const starting = owner.loadFacts(true)
        const old = summary()
        browser.dispatchEvent(new Event(LOCAL_CATALOG_CHANGING_EVENT))
        expect(() => owner.localProjectionForRun()).toThrow('catalog-local-refresh-required')
        await expect(owner.loadFacts(true)).rejects.toThrow('catalog-local-refresh-required')
        pending = null
        finish(old)
        await starting
        expect(() => owner.localProjectionForRun()).toThrow('catalog-local-refresh-required')
        generation = 2
        browser.dispatchEvent(new Event(LOCAL_CATALOG_CHANGE_EVENT))
        await owner.loadFacts()
        expect(owner.localProjectionForRun()?.snapshot.summary.generation).toBe(2)
      } finally { owner.dispose() }
    } finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })
})
