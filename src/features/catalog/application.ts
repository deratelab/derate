import { freeze } from '@/shared/immutable'
/** Application-lifetime owner of the native Catalog 1.0 projection. */
import { catalogErrorCode, type CatalogSourceSummary } from '@/features/catalog-records/read'
import {
  localCatalogReadRestricted,
  type LocalCatalogSummary
} from '@/features/catalog-records/local-catalog'
import { invoke } from '@tauri-apps/api/core'
import type { LocalCatalogProjection } from '@/features/catalog-records/local-catalog-projection'
import {
  LOCAL_CATALOG_CHANGE_EVENT,
  LOCAL_CATALOG_CHANGING_EVENT
} from '@/features/catalog-records/events'
import { loadLocalCatalogProjection, readLocalCatalogSummary } from '@/features/catalog/read'
export const hasNativeCatalog = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

function describeSummary(summary: LocalCatalogSummary): CatalogSourceSummary {
  const enabled = summary.mounts.filter((mount) => mount.enabled)
  const restricted = localCatalogReadRestricted(summary)
  return {
    state: restricted
      ? 'unavailable'
      : !enabled.length
        ? 'no-active'
        : summary.counts.verified > 0
          ? 'records'
          : 'no-verified',
    label: 'Catalog 1.0',
    detail: restricted
      ? 'catalog-local-projection-limit'
      : `代数 ${summary.generation} · ${summary.counts.draft} 条草稿`
  }
}

export interface CatalogApplicationState {
  readonly summary: CatalogSourceSummary | null
  readonly native: LocalCatalogSummary | null
  readonly factsState: 'not-loaded' | 'loading' | 'ready' | 'failed'
  readonly error: string
}
export class CatalogApplication {
  private value: CatalogApplicationState = freeze({
    summary: null,
    native: null,
    factsState: 'not-loaded',
    error: ''
  })
  private readonly listeners = new Set<(state: CatalogApplicationState) => void>()
  private disposed = false
  private local: LocalCatalogProjection | null = null
  private localLoading: Promise<LocalCatalogProjection | null> | null = null
  private localSequence = 0
  private localMutations = 0
  private readonly localChanging = () => {
    this.localMutations++
    this.localSequence++
    this.local = null
    this.localLoading = null
    this.patch({ factsState: 'loading' })
  }
  private readonly localChanged = () => {
    this.localMutations = Math.max(0, this.localMutations - 1)
    if (this.localMutations) return
    this.local = null
    void this.loadFacts(true).catch(() => {})
  }
  constructor(private readonly call: typeof invoke = invoke) {
    if (hasNativeCatalog() && typeof window !== 'undefined') {
      window.addEventListener(LOCAL_CATALOG_CHANGING_EVENT, this.localChanging)
      window.addEventListener(LOCAL_CATALOG_CHANGE_EVENT, this.localChanged)
    }
  }
  get localFactsProjection(): LocalCatalogProjection | null {
    return this.local
  }
  localProjectionForRun(): LocalCatalogProjection | null {
    if (!hasNativeCatalog()) return null
    if (!this.local) throw new Error('catalog-local-refresh-required')
    return this.local
  }
  private loadLocal(force: boolean): Promise<LocalCatalogProjection | null> {
    if (this.localMutations) return Promise.reject(new Error('catalog-local-refresh-required'))
    if (!force && this.localLoading) return this.localLoading
    if (!force && this.local) return Promise.resolve(this.local)
    const sequence = ++this.localSequence
    this.local = null
    this.patch({ factsState: 'loading' })
    const request = (async (): Promise<LocalCatalogProjection | null> => {
      try {
        const observed = await readLocalCatalogSummary(this.call)
        if (localCatalogReadRestricted(observed)) {
          if (!this.disposed && this.localSequence === sequence)
            this.patch({ native: observed, summary: describeSummary(observed) })
          throw new Error('catalog-local-projection-limit')
        }
        const projection = freeze(await loadLocalCatalogProjection(this.call, observed))
        if (!this.disposed && this.localSequence === sequence) {
          this.local = projection
          this.patch({
            factsState: 'ready',
            native: projection.snapshot.summary,
            summary: describeSummary(projection.snapshot.summary),
            error: ''
          })
        }
        return this.localSequence === sequence ? this.local : null
      } catch (reason) {
        if (this.localSequence === sequence) {
          const code = catalogErrorCode(reason)
          if (code.startsWith('database-')) this.requireRecovery(code)
          else
            this.patch({
              factsState: 'failed',
              error: code,
              summary: this.value.summary ?? {
                state: 'read-failed',
                label: '元器件库读取失败',
                detail: code
              }
            })
        }
        throw reason
      } finally {
        if (this.localSequence === sequence) this.localLoading = null
      }
    })()
    this.localLoading = request
    return request
  }
  get state() {
    return this.value
  }
  subscribe(listener: (state: CatalogApplicationState) => void): () => void {
    this.listeners.add(listener)
    listener(this.value)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private patch(change: Partial<CatalogApplicationState>) {
    if (this.disposed) return
    this.value = freeze({ ...this.value, ...change })
    for (const fn of this.listeners) fn(this.value)
  }
  requireRecovery(reason: string): void {
    this.localSequence++
    this.local = null
    this.localLoading = null
    this.patch({
      native: null,
      factsState: 'failed',
      summary: { state: 'recovery-required', label: '元器件库需要恢复', detail: reason },
      error: reason
    })
  }
  async refreshSummary(): Promise<void> {
    await this.loadFacts(true).catch(() => {})
  }
  async refreshStatus(): Promise<void> {
    if (!hasNativeCatalog()) {
      await this.loadFacts()
      return
    }
    if (this.disposed || this.localMutations) return
    const sequence = this.localSequence
    try {
      const observed = await readLocalCatalogSummary(this.call)
      if (
        this.disposed ||
        this.localSequence !== sequence ||
        observed.generation < (this.value.native?.generation ?? 0)
      )
        return
      const prior = this.local?.snapshot.summary
      if (
        localCatalogReadRestricted(observed) ||
        (prior &&
          (prior.generation !== observed.generation ||
            prior.snapshotKey !== observed.snapshotKey ||
            prior.projectionBytes !== observed.projectionBytes)) ||
        (this.localLoading && observed.generation !== this.value.native?.generation)
      ) {
        this.localSequence++
        this.localLoading = null
        this.local = null
      }
      this.patch({
        native: observed,
        summary: describeSummary(observed),
        factsState: localCatalogReadRestricted(observed)
          ? 'failed'
          : this.local
            ? 'ready'
            : 'not-loaded',
        error: localCatalogReadRestricted(observed) ? 'catalog-local-projection-limit' : ''
      })
    } catch (reason) {
      if (this.disposed || this.localSequence !== sequence) return
      const code = catalogErrorCode(reason)
      if (code.startsWith('database-')) this.requireRecovery(code)
      else
        this.patch({
          error: code,
          summary: this.value.summary ?? {
            label: '元器件库读取失败',
            state: 'read-failed',
            detail: code
          }
        })
    }
  }
  loadFacts(force = false): Promise<LocalCatalogProjection | null> {
    if (this.disposed) return Promise.resolve(null)
    if (hasNativeCatalog()) return this.loadLocal(force)
    this.patch({
      factsState: 'ready',
      summary: { state: 'no-active', label: '浏览器模式', detail: '本地元器件库仅在桌面应用可用' }
    })
    return Promise.resolve(null)
  }
  dispose(): void {
    if (hasNativeCatalog() && typeof window !== 'undefined') {
      window.removeEventListener(LOCAL_CATALOG_CHANGING_EVENT, this.localChanging)
      window.removeEventListener(LOCAL_CATALOG_CHANGE_EVENT, this.localChanged)
    }
    this.local = null
    this.localSequence++
    this.disposed = true
    this.listeners.clear()
  }
}
let instance: CatalogApplication | null = null
export function getCatalogApplication(): CatalogApplication {
  return (instance ??= new CatalogApplication())
}
export function disposeCatalogApplication(): void {
  instance?.dispose()
  instance = null
}
