import type { LocalCatalogRules } from '@/features/catalog-records/local-catalog-projection'
import { holdLocalCatalogDetails } from '@/infrastructure/catalog/read'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import type { BusinessComputationPort } from './worker-client'
import type { BusinessRunView } from './engine'
import type { PreferenceCapture } from './candidate-display'

interface OwnedPool {
  readonly view: BusinessRunView
  readonly preference: PreferenceCapture
  readonly catalogKey?: string
  verifiedTarget?: BusinessDecision
}
/** Owns published run handles, in-flight retirement and Catalog detail leases. */
export class CandidatePoolOwnership {
  private readonly rowPools = new Map<string, OwnedPool>()
  private readonly retirements = new Map<string, Promise<void>>()
  private readonly detailLeases = new Map<string, () => Promise<void>>()

  constructor(
    private readonly computation: BusinessComputationPort,
    private readonly disposed: () => boolean
  ) {}

  get(rowId: string): OwnedPool | undefined {
    return this.rowPools.get(rowId)
  }
  view(rowId: string): BusinessRunView | null {
    return this.get(rowId)?.view ?? null
  }
  hasDetailLease(runId: string): boolean {
    return this.detailLeases.has(runId)
  }
  assertOwner(rowId: string, view: BusinessRunView, error = 'session-selection-superseded'): void {
    if (this.disposed() || this.rowPools.get(rowId)?.view !== view) throw new Error(error)
  }
  async holdDetails(runId: string, catalogRules: LocalCatalogRules): Promise<void> {
    const release = await holdLocalCatalogDetails(catalogRules)
    if (this.disposed()) {
      await release()
      throw new Error('business-application-disposed')
    }
    this.detailLeases.set(runId, release)
  }
  retire(runId: string): Promise<void> {
    const existing = this.retirements.get(runId)
    if (existing) return existing
    const release = Promise.resolve()
      .then(() => this.computation.release(runId))
      .finally(async () => {
        try {
          const releaseDetail = this.detailLeases.get(runId)
          this.detailLeases.delete(runId)
          if (releaseDetail) await releaseDetail()
        } finally {
          this.retirements.delete(runId)
        }
      })
    this.retirements.set(runId, release)
    return release
  }
  /** The session result must already be accepted; retire only the previous owner, never the new one. */
  publishPool(rowId: string, pool: OwnedPool): Promise<void> {
    const previous = this.rowPools.get(rowId)
    this.rowPools.set(rowId, pool)
    return previous ? this.retire(previous.view.id) : Promise.resolve()
  }
  pending(): readonly Promise<void>[] {
    return [...this.retirements.values()]
  }
  detachAll(): readonly Promise<void>[] {
    const pools = [...this.rowPools.values()]
    this.rowPools.clear()
    for (const { view } of pools) void this.retire(view.id)
    return this.pending()
  }
  async releaseRow(rowId: string): Promise<void> {
    const view = this.view(rowId)
    if (!view) return
    this.rowPools.delete(rowId)
    await this.retire(view.id)
  }
}
