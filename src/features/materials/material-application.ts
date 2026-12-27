import { prepareEdaBomRow, type EdaBomPreset } from './files/eda-bom'
import { validateBomOverrides, type BomColumnOverrides } from './files/bom-columns'
import { readRetainedLocalCatalogDetail } from '@/infrastructure/catalog/read'
import type { LocalCatalogDetail } from '@/features/catalog-records/local-catalog'
/** Business entries share one application-lifetime memory session and computation port. */
import {
  WorkbenchSession,
  type BusinessEntry,
  type BusinessRow,
  type BusinessSource
} from './workbench-session'
import type { BusinessComputationPort } from './worker-client'
import type { BusinessInput, BusinessRunView } from './engine'
import type {
  BusinessFact,
  BusinessDecision
} from '@/features/materials/part-number/candidate-evaluation'
import type { ImportedSheet } from './files/parser'
import type { PartCategory } from '@/domain/part-number/types'
import { readSelectionImport, type SelectionImportReport } from './selection-import'
import type {
  PreferenceCapture,
  BusinessRecommendation,
  CandidateGroupOffsets
} from './candidate-display'
import { snapshot, type BusinessContext } from './application-context'
import { CandidatePoolOwnership } from './candidate-pool-ownership'
import { MaterialSelection } from './material-selection'
import { executeMaterialBatch, type BatchResult, type BomBatchResult } from './material-batch'
import type { CatalogDetailPage } from '@/features/catalog-records/association'
export type { BusinessContext } from './application-context'
export { SELECTION_HISTORY_LIMIT } from './application-context'
export type CatalogApplicationDetails = CatalogDetailPage & {
  readonly recommendations: readonly (BusinessRecommendation | null)[]
}
export type { BusinessRecommendation } from './candidate-display'
export interface BomRowReason {
  readonly reason: string
  readonly field?: string
}
export class MaterialApplication {
  private readonly pools: CandidatePoolOwnership
  private readonly selection: MaterialSelection
  private capturedContext: BusinessContext | null = null
  private contextSignature = ''
  private contextFacts: BusinessContext['facts'] | null = null
  private captureContext(): BusinessContext {
    const value = this.context()
    const signature = JSON.stringify([
      value.policy,
      value.preferredManufacturers,
      value.recommendation,
      value.recommendationNamespace,
      value.catalogRules?.key
    ])
    if (
      this.capturedContext &&
      this.contextFacts === value.facts &&
      this.contextSignature === signature
    )
      return this.capturedContext
    this.contextFacts = value.facts
    this.contextSignature = signature
    const { facts, catalogRules, ...settings } = value
    this.capturedContext = {
      ...snapshot(settings),
      // Catalog owner publishes readonly snapshots; settings capture must not copy the full catalog.
      facts,
      catalogRules
    }
    return this.capturedContext
  }
  private bomTextBatch: {
    text: string
    category: PartCategory | null
    rowIds: readonly string[]
  } | null = null
  private activeBomBatch: {
    text: string
    category: PartCategory | null
    importedIds: readonly string[]
    pending: Promise<BomBatchResult>
  } | null = null
  private disposed = false
  private publicationRevision = 0
  constructor(
    readonly workspace: WorkbenchSession,
    private readonly computation: BusinessComputationPort,
    private readonly context: () => BusinessContext
  ) {
    this.pools = new CandidatePoolOwnership(computation, () => this.disposed)
    this.selection = new MaterialSelection(workspace, computation, this.pools, context)
  }
  private assertOpen(): void {
    if (this.disposed) throw new Error('business-application-disposed')
  }
  private assertGeneration(generation: number): void {
    if (this.disposed || this.workspace.generationToken !== generation)
      throw new Error('workspace-superseded')
  }
  private detachAllPools(): readonly Promise<void>[] {
    this.selection.clear()
    this.bomTextBatch = null
    this.activeBomBatch = null
    this.capturedContext = null
    this.contextFacts = null
    this.contextSignature = ''
    return this.pools.detachAll()
  }
  async submit(
    input: BusinessInput,
    source: Readonly<Record<string, unknown>> = {}
  ): Promise<{ rowId: string; view: BusinessRunView }> {
    this.assertOpen()
    const rowId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const row: BusinessRow = {
      id: rowId,
      entry: input.kind as BusinessEntry,
      source: snapshot({ input, ...source }),
      request: null,
      ruleEvidence: [],
      selection: null
    }
    const view = await this.execute(rowId, id, input, () =>
      this.workspace.update((doc) => ({
        ...doc,
        rows: [...doc.rows, row],
        jobs: [...doc.jobs, { id, rowIds: [rowId], state: 'running', summary: {} }]
      }))
    )
    return { rowId, view }
  }
  /** Repeat the current paste batch without duplicating physical rows. */
  async submitBomText(text: string, category: PartCategory | null): Promise<readonly string[]> {
    const result = await this.runBomBatch(text, category, [])
    if (result.failure) throw result.failure.cause
    return result.rowIds
  }
  async runBomBatch(
    text: string,
    category: PartCategory | null,
    importedIds: readonly string[]
  ): Promise<BomBatchResult> {
    this.assertOpen()
    if (this.activeBomBatch) {
      const active = this.activeBomBatch
      if (
        active.text === text &&
        active.category === category &&
        active.importedIds.length === importedIds.length &&
        active.importedIds.every((id, index) => id === importedIds[index])
      )
        return active.pending
      throw new Error('row-run-active')
    }
    const document = this.workspace.current
    for (const id of importedIds) {
      const row = this.workspace.row(id, document)
      const input = row?.source.input as BusinessInput | undefined
      if (
        row?.entry !== 'import' ||
        typeof row.source.selectionOf === 'string' ||
        input?.kind !== 'bom' ||
        input.input.context !== 'STRUCTURED_BOM_FIELDS'
      )
        throw new Error('batch-import-input-unsupported')
    }
    const previous = this.bomTextBatch
    const reuse =
      previous?.text === text &&
      previous.category === category &&
      previous.rowIds.every((id) => this.workspace.row(id, document))
    const rows: BusinessRow[] = reuse
      ? []
      : text.split(/\r?\n/).flatMap((raw, index) =>
          raw.trim()
            ? [
                {
                  id: crypto.randomUUID(),
                  entry: 'bom' as const,
                  source: {
                    input: {
                      kind: 'bom',
                      input: {
                        context: 'FULL_BOM_ROW',
                        text: raw,
                        ...(category ? { category } : {})
                      }
                    },
                    rowNumber: index + 1,
                    origin: 'paste'
                  },
                  request: null,
                  ruleEvidence: [],
                  selection: null
                }
              ]
            : []
        )
    const pasted = reuse ? previous.rowIds : rows.map((row) => row.id)
    const rowIds = [...pasted, ...importedIds]
    if (!rowIds.length)
      return {
        rowIds,
        textCount: 0,
        cancelled: false,
        completedRuns: new Map(),
        summary: {
          total: 0,
          completed: 0,
          partial: 0,
          blocked: 0,
          failed: 0,
          cancelled: 0,
          unprocessed: 0,
          complete: false
        }
      }
    const generation = this.workspace.generationToken
    const pending = this.executeRows(rowIds, rows).then((result) => ({
      ...result,
      rowIds,
      textCount: pasted.length
    }))
    const active = { text, category, importedIds: [...importedIds], pending }
    this.activeBomBatch = active
    // Rows and their job are appended in one session update. Failed computation can retry those same rows.
    if (rows.length && this.workspace.row(pasted[0]))
      this.bomTextBatch = { text, category, rowIds: pasted }
    try {
      const result = await pending
      if (this.workspace.generationToken !== generation) throw new Error('workspace-superseded')
      return result
    } finally {
      if (this.activeBomBatch === active) this.activeBomBatch = null
    }
  }
  /** Publish only completed rows from this batch. A stale context ends the whole write loop. */
  async applyBomRows(ids: readonly string[], batch?: BomBatchResult) {
    const rowReasons: Record<string, BomRowReason> = {}
    const counts = {
      drafted: 0,
      selected: 0,
      retained: 0,
      blocked: 0,
      exhausted: 0,
      failed: 0,
      unprocessed: ids.length,
      firstReason: undefined as BomRowReason | undefined,
      rowReasons
    }
    const generation = this.workspace.generationToken
    const revision = this.publicationRevision
    const runs = batch?.completedRuns ?? new Map(ids.map((id) => [id, this.view(id)?.id]))
    if (
      batch &&
      (batch.failure || batch.cancelled || batch.summary.failed || batch.summary.unprocessed)
    )
      return { ...counts, stopped: batch.cancelled ? 'cancelled' : 'batch-failed' }
    for (const id of ids) {
      if (revision !== this.publicationRevision) return { ...counts, stopped: 'cancelled' }
      const runId = runs.get(id)
      if (!runId) {
        counts.blocked++
        counts.unprocessed--
        continue
      }
      const row = this.workspace.row(id)
      if (
        this.disposed ||
        this.workspace.generationToken !== generation ||
        this.view(id)?.id !== runId ||
        row?.lastRun?.id !== runId ||
        row.lastRun.summary.replacementOutcome
      )
        return { ...counts, stopped: 'session-selection-superseded' }
      const context = this.context()
      if (
        row.lastRun.summary.recommendationRevision !== context.recommendation.revision ||
        (row.lastRun.summary.policy as BusinessContext['policy'])?.revision !==
          context.policy.revision ||
        this.pools.get(id)?.catalogKey !== context.catalogRules?.key
      )
        return { ...counts, stopped: 'context-changed-rerun-required' }
      try {
        const result = await this.autoApply(id, batch ? 'bom-default' : 'catalog-verified')
        counts[result.outcome]++
        if (result.reason) {
          const issue = { reason: result.reason, field: result.field }
          rowReasons[id] = issue
          counts.firstReason ??= issue
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (
          /^(cancelled|catalog-local-|policy-changed|preference-changed|session-|workspace-|business-worker-|pool-not-found|page-invalid)/.test(
            reason
          )
        )
          return { ...counts, stopped: reason }
        counts.failed++
      }
      counts.unprocessed--
    }
    return { ...counts, stopped: null }
  }

  async importSheet(
    source: BusinessSource,
    sheet: ImportedSheet,
    category?: PartCategory,
    overrides?: BomColumnOverrides,
    preset?: EdaBomPreset
  ): Promise<readonly string[]> {
    if (overrides) validateBomOverrides(sheet, overrides, preset)
    const rows: BusinessRow[] = sheet.rows.map((row) => {
      const adapted = preset ? prepareEdaBomRow(row, preset, overrides) : undefined
      const eda = adapted && {
        preset,
        excluded: adapted.excluded,
        issues: adapted.issues,
        allowAutomatic: adapted.allowAutomatic
      }
      return {
        id: `${source.id}:${row.rowNumber}`,
        entry: 'import',
        source: snapshot({
          artifactId: source.id,
          rowNumber: row.rowNumber,
          cells: row.cells,
          diagnostics: sheet.diagnostics,
          ...(overrides ? { columnRoles: overrides } : {}),
          ...(eda ? { eda } : {}),
          input: eda?.excluded
            ? undefined
            : {
                kind: 'bom',
                input: {
                  context: 'STRUCTURED_BOM_FIELDS',
                  category,
                  fields:
                    adapted?.fields ??
                    row.cells.flatMap((cell) => {
                      const role = overrides?.[cell.column]
                      return role === 'unknown'
                        ? []
                        : [{ name: role ?? cell.name, value: cell.display }]
                    })
                }
              }
        }),
        request: null,
        ruleEvidence: [],
        selection: null
      }
    })
    await this.workspace.update((doc) => {
      const old = doc.sources.find((item) => item.id === source.id)
      if (old) {
        if (JSON.stringify(old) !== JSON.stringify(source))
          throw new Error('import-operation-conflict')
        return doc
      }
      return { ...doc, sources: [...doc.sources, source], rows: [...doc.rows, ...rows] }
    })
    return rows.map((row) => row.id)
  }
  async runRow(rowId: string): Promise<BusinessRunView> {
    this.assertOpen()
    const row = this.workspace.row(rowId)
    if (!row) throw new Error('row-not-found')
    if (this.workspace.runningJobs(rowId).length) throw new Error('row-run-active')
    const input = row.source.input as BusinessInput | undefined
    if (!input) throw new Error('row-input-unsupported')
    const id = crypto.randomUUID()
    return this.execute(rowId, id, input, () =>
      this.workspace.update((doc) => ({
        ...doc,
        jobs: [...doc.jobs, { id, rowIds: [rowId], state: 'running', summary: {} }]
      }))
    )
  }
  async importSelectionImport(
    source: BusinessSource,
    sheet: ImportedSheet
  ): Promise<SelectionImportReport> {
    const report = readSelectionImport(source, sheet)
    if (report.status === 'unsupported') return report
    await this.workspace.update((doc) => {
      const old = doc.sources.find((item) => item.id === source.id)
      if (old) {
        if (JSON.stringify(old) !== JSON.stringify(source))
          throw new Error('import-operation-conflict')
        return doc
      }
      return { ...doc, sources: [...doc.sources, source], rows: [...doc.rows, ...report.rows] }
    })
    return report
  }
  async runRows(
    rowIds: readonly string[]
  ): Promise<{ processed: number; blocked: number; cancelled: boolean }> {
    const { summary, cancelled, failure } = await this.executeRows(rowIds)
    if (failure) throw failure.cause
    return {
      processed: summary.completed + summary.partial + summary.blocked,
      blocked: summary.blocked,
      cancelled
    }
  }
  private executeRows(
    rowIds: readonly string[],
    added: readonly BusinessRow[] = []
  ): Promise<BatchResult> {
    this.assertOpen()
    return executeMaterialBatch(
      {
        workspace: this.workspace,
        computation: this.computation,
        pools: this.pools,
        captureContext: () => this.captureContext(),
        capturePreference: (context, input, view) => this.capturePreference(context, input, view),
        assertGeneration: (generation) => this.assertGeneration(generation),
        isDisposed: () => this.disposed
      },
      rowIds,
      added
    )
  }
  cancelAll(): void {
    this.publicationRevision++
    this.selection.cancelAll()
    for (const cancel of this.workspace.cancellations.values()) cancel()
  }
  /** 应用退出：取消在途任务并阻止迟到结果回写共享会话；普通页面导航不调用。 */
  async dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.cancelAll()
      await Promise.allSettled(this.detachAllPools())
    } else {
      await Promise.allSettled(this.pools.pending())
    }
  }
  recommendationRevision(rowId: string): number | null {
    return this.selection.recommendationRevision(rowId)
  }
  recommendationFor(rowId: string, decision: BusinessDecision): BusinessRecommendation {
    return this.selection.recommendationFor(rowId, decision)
  }
  private capturePreference(
    context: BusinessContext,
    input: BusinessInput,
    view: BusinessRunView
  ): PreferenceCapture {
    // 完整 PN 身份与 Parse 路径旁路；其余按 namespace/厂家/系列（MLCC 逐系列介质）匹配。
    const bypass =
      input.kind === 'parse' || input.kind === 'manual' || Boolean(view.request?.exactPartNumber)
    return {
      revision: context.recommendation.revision,
      snapshot: context.recommendation,
      namespace: context.recommendationNamespace,
      bypass
    }
  }
  private async execute(
    rowId: string,
    id: string,
    input: BusinessInput,
    begin: () => Promise<void>
  ): Promise<BusinessRunView> {
    const generation = this.workspace.generationToken
    let aborted = false
    let published = false
    this.workspace.cancellations.set(id, () => {
      if (aborted) return
      aborted = true
      this.computation.cancel(id)
    })
    try {
      await begin()
      this.assertGeneration(generation)
      if (aborted) throw new Error('cancelled')
      const context = this.captureContext()
      // 偏好不进入计算请求或 evaluator；后续显示索引只消费本次捕获，不改集合与评分。
      if (context.catalogRules) {
        await this.pools.holdDetails(id, context.catalogRules)
        if (aborted) throw new Error('cancelled')
        this.assertGeneration(generation)
      }
      const view = await this.computation.run({
        id,
        input,
        facts: context.facts,
        catalogRules: context.catalogRules,
        policy: context.policy,
        preferredManufacturers: context.preferredManufacturers,
        budgetMs: 30_000
      })
      if (aborted) throw new Error('cancelled')
      if (this.disposed) throw new Error('business-application-disposed')
      const state = view.blocked ? 'failed' : view.complete ? 'completed' : 'partial'
      const summary = snapshot({
        complete: view.complete,
        totalCount: view.totalCount,
        availableCount: view.availableCount,
        evaluatedCount: view.evaluatedCount,
        diagnostics: view.diagnostics,
        inputEvidence: view.inputEvidence,
        policy: context.policy,
        preferredManufacturers: context.preferredManufacturers,
        recommendationRevision: context.recommendation.revision
      })
      await this.workspace.update((doc) => {
        this.assertGeneration(generation)
        if (!this.workspace.isRunning(id, doc)) throw new Error('workspace-superseded')
        return {
          ...doc,
          rows: doc.rows.map((row) =>
            row.id === rowId
              ? {
                  ...row,
                  request: view.request,
                  lastRun: { id, state, summary },
                  ruleEvidence: snapshot(view.ruleEvidence) as unknown as readonly Readonly<
                    Record<string, unknown>
                  >[]
                }
              : row
          ),
          jobs: doc.jobs.map((job) => (job.id === id ? { ...job, state, summary } : job))
        }
      })
      this.assertGeneration(generation)
      const retired = this.pools.publishPool(rowId, {
        view,
        catalogKey: context.catalogRules?.key,
        preference: this.capturePreference(context, input, view)
      })
      published = true
      await retired.catch(() => {})
      this.pools.assertOwner(rowId, view, 'session-view-superseded')
      return view
    } catch (error) {
      if (!published) await this.pools.retire(id).catch(() => {})
      if (!this.disposed && this.workspace.isRunning(id)) {
        await this.workspace.update((doc) => ({
          ...doc,
          jobs: doc.jobs.map((job) =>
            job.id === id
              ? {
                  ...job,
                  state:
                    error instanceof Error && error.message === 'cancelled'
                      ? 'cancelled'
                      : 'failed',
                  summary: { error: error instanceof Error ? error.message : String(error) }
                }
              : job
          )
        }))
      }
      throw error
    } finally {
      this.workspace.cancellations.delete(id)
    }
  }
  view(rowId: string): BusinessRunView | null {
    return this.pools.view(rowId)
  }
  page(rowId: string, offset: number, limit: number): Promise<readonly BusinessDecision[]> {
    const view = this.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    return this.computation.page(view.id, offset, limit).then((result) => {
      this.pools.assertOwner(rowId, view, 'session-view-superseded')
      return result
    })
  }
  async opaquePage(rowId: string, offset: number, limit = 20): Promise<readonly BusinessFact[]> {
    const view = this.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    const page = await this.computation.opaquePage(view.id, offset, limit)
    if (this.disposed || this.view(rowId) !== view) throw new Error('catalog-detail-superseded')
    return page
  }
  async catalogDetails(
    rowId: string,
    candidateIdentity: string,
    offset = 0
  ): Promise<CatalogApplicationDetails> {
    const view = this.view(rowId)
    if (!view || !this.computation.catalogDetails) throw new Error('catalog-detail-unavailable')
    const page = await this.computation.catalogDetails(view.id, candidateIdentity, offset, 10)
    if (
      this.disposed ||
      this.view(rowId) !== view ||
      page.runId !== view.id ||
      page.candidateIdentity !== candidateIdentity
    )
      throw new Error('catalog-detail-superseded')
    const items = await Promise.all(
      page.items.map(async (item) => {
        if (item.detail) return item
        const hydrated = item.decision?.fact.evidence.catalogDetail as
          | LocalCatalogDetail
          | undefined
        if (hydrated) return { ...item, detail: hydrated }
        const generation = item.decision?.fact.evidence.generation
        if (
          typeof generation === 'number' &&
          Number.isSafeInteger(generation) &&
          generation > 0 &&
          this.pools.hasDetailLease(view.id)
        ) {
          try {
            const detail = await readRetainedLocalCatalogDetail({
              generation,
              partKey: item.localCatalogItem.partKey,
              packageId: item.localCatalogItem.packageId,
              version: item.localCatalogItem.version,
              archiveSha256: item.localCatalogItem.archiveSha256
            })
            return { ...item, detail }
          } catch {
            return item
          }
        }
        return item
      })
    )
    if (this.disposed || this.view(rowId) !== view) throw new Error('catalog-detail-superseded')
    return {
      ...page,
      items,
      recommendations: items.map((item) =>
        item.decision ? this.recommendationFor(rowId, item.decision) : null
      )
    }
  }
  displayPage(rowId: string, offsets: CandidateGroupOffsets, size = 8) {
    const view = this.view(rowId)
    const captured = this.pools.get(rowId)?.preference
    if (!view || !captured) throw new Error('row-pool-not-loaded')
    return this.computation
      .displayPage(view.id, captured, view.request?.category ?? null, offsets, size)
      .then((result) => {
        this.pools.assertOwner(rowId, view, 'session-view-superseded')
        return result
      })
  }
  saveDraft(
    ...args: Parameters<MaterialSelection['saveDraft']>
  ): ReturnType<MaterialSelection['saveDraft']> {
    return this.selection.saveDraft(...args)
  }
  addSelection(
    ...args: Parameters<MaterialSelection['addSelection']>
  ): ReturnType<MaterialSelection['addSelection']> {
    return this.selection.addSelection(...args)
  }
  verifyAndApplySelection(
    ...args: Parameters<MaterialSelection['verifyAndApplySelection']>
  ): ReturnType<MaterialSelection['verifyAndApplySelection']> {
    return this.selection.verifyAndApplySelection(...args)
  }
  removeSelection(
    ...args: Parameters<MaterialSelection['removeSelection']>
  ): ReturnType<MaterialSelection['removeSelection']> {
    return this.selection.removeSelection(...args)
  }
  clearSelections(
    ...args: Parameters<MaterialSelection['clearSelections']>
  ): ReturnType<MaterialSelection['clearSelections']> {
    return this.selection.clearSelections(...args)
  }
  applyVerified(
    ...args: Parameters<MaterialSelection['applyVerified']>
  ): ReturnType<MaterialSelection['applyVerified']> {
    return this.selection.applyVerified(...args)
  }
  applyStoredVerifiedSelection(
    ...args: Parameters<MaterialSelection['applyStoredVerifiedSelection']>
  ): ReturnType<MaterialSelection['applyStoredVerifiedSelection']> {
    return this.selection.applyStoredVerifiedSelection(...args)
  }
  defaultIdentity(rowId: string) {
    return this.selection.defaultIdentity(rowId)
  }
  autoApply(
    ...args: Parameters<MaterialSelection['autoApply']>
  ): ReturnType<MaterialSelection['autoApply']> {
    return this.selection.autoApply(...args)
  }
  cancel(rowId: string): void {
    this.selection.cancel(rowId)
    for (const job of this.workspace.runningJobs(rowId))
      this.workspace.cancellations.get(job.id)?.()
  }
  release(rowId: string): Promise<void> {
    return this.pools.releaseRow(rowId)
  }
  async clear(): Promise<void> {
    this.assertOpen()
    this.cancelAll()
    const clearing = this.workspace.clear()
    const retired = this.detachAllPools()
    this.computation.reset?.()
    await clearing
    await Promise.allSettled(retired)
  }
  async pruneFinishedJobs(): Promise<void> {
    await this.workspace.update((doc) => ({
      ...doc,
      jobs: doc.jobs.filter((job) => job.state === 'running')
    }))
  }
}
