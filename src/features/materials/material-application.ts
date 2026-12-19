import {
  hasVerifiedLocalCatalogFact,
  hydrateLocalCatalogFact,
  holdLocalCatalogDetails,
  mayAuthorizeLocalCatalog,
  readRetainedLocalCatalogDetail,
  type LocalCatalogRules
} from '../../data/catalog/local-catalog-projection'
import type { LocalCatalogDetail } from '../../data/catalog/local-catalog'
import { lifecycleAllowsAutoRecommendation } from '@/data/part-number/catalog-authority'
/** Business entries share one application-lifetime memory session and computation port. */
import {
  WorkbenchSession,
  type BusinessEntry,
  type BusinessRow,
  type BusinessSelection,
  type BusinessSource
} from './workbench-session'
import type { BusinessComputationPort } from './worker-client'
import type { BusinessInput, BusinessRunView } from './engine'
import type { BusinessFact, BusinessDecision } from '../../data/part-number/candidate-evaluation'
import type {
  ManufacturerPolicySnapshot,
  ManufacturerId
} from '../../data/part-number/manufacturer-policy'
import type { ImportedSheet } from './files/parser'
import type { PartCategory } from '../../data/part-number/types'
import type { CandidateRequest } from '../../data/part-number/request'
import { readBomDecisionScore } from '../../data/part-number/bom-decision'
import { readSelectionImport, type SelectionImportReport } from './selection-import'
import {
  type AutoRecommendationNamespace,
  type AutoRecommendationSnapshot
} from '../../data/part-number/auto-recommendation-preferences'
import {
  recommendationForDecision,
  recommendationState,
  type PreferenceCapture,
  type BusinessRecommendation,
  type CandidateGroupOffsets
} from './candidate-display'
import type { CatalogDetailPage } from '../../data/catalog/association'
export type CatalogApplicationDetails = CatalogDetailPage & { readonly recommendations: readonly (BusinessRecommendation | null)[] }
export type { BusinessRecommendation } from './candidate-display'
export interface BusinessContext {
  readonly facts: readonly BusinessFact[]
  readonly catalogRules?: LocalCatalogRules
  readonly policy: ManufacturerPolicySnapshot
  readonly preferredManufacturers: readonly ManufacturerId[]
  /** 唯一设置 owner 的不可变偏好快照；每次提交捕获一次，结果标签/默认选择/自动应用共用。 */
  readonly recommendation: AutoRecommendationSnapshot
  readonly recommendationNamespace: AutoRecommendationNamespace
}
const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** 当前会话选型历史的硬上限（validateSessionSnapshot 同源约束）。 */
export const SELECTION_HISTORY_LIMIT = 16
interface BatchSummary {
  readonly total: number
  readonly completed: number
  readonly partial: number
  readonly blocked: number
  readonly failed: number
  readonly cancelled: number
  readonly unprocessed: number
  readonly complete: boolean
}
interface BatchResult {
  readonly summary: BatchSummary
  readonly cancelled: boolean
  readonly failure?: { readonly cause: unknown }
}
interface BomBatchResult extends BatchResult {
  readonly rowIds: readonly string[]
  readonly textCount: number
}
interface OwnedPool {
  readonly view: BusinessRunView
  readonly preference: PreferenceCapture
  readonly catalogKey?: string
  verifiedTarget?: BusinessDecision
}
export class MaterialApplication {
  private readonly rowPools = new Map<string, OwnedPool>()
  private readonly retirements = new Map<string, Promise<void>>()
  private readonly detailLeases = new Map<string, () => Promise<void>>()
  private readonly automaticRuns = new Map<string, { aborted: boolean }>()
  private capturedContext: BusinessContext | null = null
  private contextSignature = ''
  private contextFacts: BusinessContext['facts'] | null = null
  private captureContext(): BusinessContext {
    const value = this.context()
    const signature = JSON.stringify([value.policy, value.preferredManufacturers, value.recommendation, value.recommendationNamespace, value.catalogRules?.key])
    if (this.capturedContext && this.contextFacts === value.facts && this.contextSignature === signature) return this.capturedContext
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
  constructor(
    readonly workspace: WorkbenchSession,
    private readonly computation: BusinessComputationPort,
    private readonly context: () => BusinessContext
  ) {}
  private assertOpen(): void {
    if (this.disposed) throw new Error('business-application-disposed')
  }
  private assertGeneration(generation: number): void {
    if (this.disposed || this.workspace.generationToken !== generation)
      throw new Error('workspace-superseded')
  }
  private assertOwner(rowId: string, view: BusinessRunView, error = 'session-selection-superseded'): void {
    if (this.disposed || this.rowPools.get(rowId)?.view !== view) throw new Error(error)
  }
  private assertSelectionContext(rowId: string, view: BusinessRunView): void {
    this.assertOwner(rowId, view)
    const key = this.rowPools.get(rowId)?.catalogKey
    if (key !== undefined && this.context().catalogRules?.key !== key)
      throw new Error('catalog-local-refresh-required')
  }
  private async verifiedDecision(rowId: string, view: BusinessRunView, decision: BusinessDecision): Promise<BusinessDecision> {
    const assertLocalEligibility = () => {
      this.assertSelectionContext(rowId, view)
      if (decision.fact.source !== 'catalog-local') return
      const live = this.context()
      const captured = this.rowPools.get(rowId)?.preference
      const row = this.workspace.current.rows.find((item) => item.id === rowId)
      if (!captured || captured.revision !== live.recommendation.revision ||
        (row?.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !== live.policy.revision ||
        !this.recommendationFor(rowId, decision)?.allowed)
        throw new Error('preference-changed-rerun-required')
    }
    assertLocalEligibility()
    let source = decision.fact
    if (source.source === 'catalog-local') {
      const projected = this.context().facts.find((fact) => fact.identity === source.identity)
      if (!projected || !mayAuthorizeLocalCatalog(source) ||
        JSON.stringify(projected.entry) !== JSON.stringify(source.entry) ||
        JSON.stringify(projected.evidence) !== JSON.stringify(source.evidence))
        throw new Error('catalog-local-projection-invalid')
      source = projected
    }
    const fact = source.source === 'catalog-local' ? await hydrateLocalCatalogFact(source) : source
    assertLocalEligibility()
    if (!hasVerifiedLocalCatalogFact(fact)) throw new Error('candidate-confirmation-ineligible')
    return fact === decision.fact ? decision : { ...decision, fact }
  }
  private async holdDetails(runId: string, catalogRules: LocalCatalogRules): Promise<void> {
    const release = await holdLocalCatalogDetails(catalogRules)
    if (this.disposed) {
      await release()
      throw new Error('business-application-disposed')
    }
    this.detailLeases.set(runId, release)
  }
  private retire(runId: string): Promise<void> {
    const existing = this.retirements.get(runId)
    if (existing) return existing
    const release = Promise.resolve().then(() => this.computation.release(runId))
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
  private publishPool(rowId: string, pool: OwnedPool): Promise<void> {
    const previous = this.rowPools.get(rowId)
    this.rowPools.set(rowId, pool)
    return previous ? this.retire(previous.view.id) : Promise.resolve()
  }
  private detachAllPools(): readonly Promise<void>[] {
    const pools = [...this.rowPools.values()]
    this.rowPools.clear()
    this.automaticRuns.clear()
    this.bomTextBatch = null
    this.activeBomBatch = null
    this.capturedContext = null
    this.contextFacts = null
    this.contextSignature = ''
    for (const { view } of pools) void this.retire(view.id)
    return [...this.retirements.values()]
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
    const view = await this.execute(rowId, id, input, () => this.workspace.update((doc) => ({
      ...doc,
      rows: [...doc.rows, row],
      jobs: [...doc.jobs, { id, rowIds: [rowId], state: 'running', summary: {} }]
    })))
    return { rowId, view }
  }
  /** Repeat the current paste batch without duplicating physical rows. */
  async submitBomText(text: string, category: PartCategory | null): Promise<readonly string[]> {
    const result = await this.runBomBatch(text, category, [])
    if (result.failure) throw result.failure.cause
    return result.rowIds
  }
  async runBomBatch(
    text: string, category: PartCategory | null, importedIds: readonly string[]
  ): Promise<BomBatchResult> {
    this.assertOpen()
    if (this.activeBomBatch) {
      const active = this.activeBomBatch
      if (active.text === text && active.category === category &&
          active.importedIds.length === importedIds.length &&
          active.importedIds.every((id, index) => id === importedIds[index])) return active.pending
      throw new Error('row-run-active')
    }
    const rowsById = new Map(this.workspace.current.rows.map((row) => [row.id, row]))
    for (const id of importedIds) {
      const row = rowsById.get(id)
      const input = row?.source.input as BusinessInput | undefined
      if (row?.entry !== 'import' || typeof row.source.selectionOf === 'string' ||
          input?.kind !== 'bom' || input.input.context !== 'STRUCTURED_BOM_FIELDS')
        throw new Error('batch-import-input-unsupported')
    }
    const previous = this.bomTextBatch
    const reuse = previous?.text === text && previous.category === category &&
      previous.rowIds.every((id) => rowsById.has(id))
    const rows: BusinessRow[] = reuse ? [] : text.split(/\r?\n/).flatMap((raw, index) => raw.trim() ? [{
      id: crypto.randomUUID(), entry: 'bom' as const,
      source: { input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: raw, ...(category ? { category } : {}) } }, rowNumber: index + 1, origin: 'paste' },
      request: null, ruleEvidence: [], selection: null
    }] : [])
    const pasted = reuse ? previous.rowIds : rows.map((row) => row.id)
    const rowIds = [...pasted, ...importedIds]
    if (!rowIds.length) return {
      rowIds, textCount: 0, cancelled: false,
      summary: { total: 0, completed: 0, partial: 0, blocked: 0, failed: 0, cancelled: 0, unprocessed: 0, complete: false }
    }
    const generation = this.workspace.generationToken
    const pending = this.executeRows(rowIds, rows).then((result) => ({ ...result, rowIds, textCount: pasted.length }))
    const active = { text, category, importedIds: [...importedIds], pending }
    this.activeBomBatch = active
    // Rows and their job are appended in one session update. Failed computation can retry those same rows.
    if (rows.length && this.workspace.current.rows.some((row) => row.id === pasted[0]))
      this.bomTextBatch = { text, category, rowIds: pasted }
    try {
      const result = await pending
      if (this.workspace.generationToken !== generation) throw new Error('workspace-superseded')
      return result
    } finally {
      if (this.activeBomBatch === active) this.activeBomBatch = null
    }
  }
  async importSheet(
    source: BusinessSource,
    sheet: ImportedSheet,
    category?: PartCategory
  ): Promise<readonly string[]> {
    const rows: BusinessRow[] = sheet.rows.map((row) => ({
      id: `${source.id}:${row.rowNumber}`,
      entry: 'import',
      source: snapshot({
        artifactId: source.id,
        rowNumber: row.rowNumber,
        cells: row.cells,
        diagnostics: sheet.diagnostics,
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            category,
            fields: row.cells.map((cell) => ({ name: cell.name, value: cell.display }))
          }
        }
      }),
      request: null,
      ruleEvidence: [],
      selection: null
    }))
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
    const row = this.workspace.current.rows.find((row) => row.id === rowId)
    if (!row) throw new Error('row-not-found')
    if (
      this.workspace.current.jobs.some(
        (job) => job.state === 'running' && job.rowIds.includes(rowId)
      )
    )
      throw new Error('row-run-active')
    const input = row.source.input as BusinessInput | undefined
    if (!input) throw new Error('row-input-unsupported')
    const id = crypto.randomUUID()
    return this.execute(rowId, id, input, () => this.workspace.update((doc) => ({
      ...doc,
      jobs: [...doc.jobs, { id, rowIds: [rowId], state: 'running', summary: {} }]
    })))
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
  private async executeRows(
    rowIds: readonly string[], added: readonly BusinessRow[] = []
  ): Promise<BatchResult> {
    this.assertOpen()
    const generation = this.workspace.generationToken
    if (!rowIds.length || rowIds.length > 20_000 || new Set(rowIds).size !== rowIds.length)
      throw new Error('batch-identities-invalid')
    const document = this.workspace.current
    const rowsById = new Map([...document.rows, ...added].map((row) => [row.id, row]))
    const requested = new Map(rowIds.map((id, index) => [id, index]))
    const originals = rowIds.map((id) => {
      const row = rowsById.get(id)
      if (!row?.source.input) throw new Error('row-input-unsupported')
      return { id, input: snapshot(row.source.input as BusinessInput) }
    })
    if (document.jobs.some(
      (job) => job.state === 'running' && job.rowIds.some((id) => requested.has(id))
    )) throw new Error('row-run-active')
    const id = crypto.randomUUID()
    const context = this.captureContext()
    const outcomes = { completed: 0, partial: 0, blocked: 0 }
    let aborted = false
    let current = ''
    let processed = 0
    const summarize = (failed = 0, cancelled = 0): BatchSummary => ({
      total: rowIds.length, ...outcomes, failed, cancelled,
      unprocessed: rowIds.length - processed - failed - cancelled,
      complete: !aborted && failed === 0 && outcomes.completed === rowIds.length
    })
    const evidence = (summary: BatchSummary, count: number) => ({
      ...summary, processed: count, policy: context.policy,
      recommendationRevision: context.recommendation.revision
    })
    const assertRunning = (doc: typeof document): void => {
      this.assertGeneration(generation)
      if (!doc.jobs.some((job) => job.id === id && job.state === 'running'))
        throw new Error('workspace-superseded')
    }
    const cancel = () => {
      if (aborted) return
      aborted = true
      if (current) this.computation.cancel(current)
    }
    this.workspace.cancellations.set(id, cancel)
    type PendingRow = {
      row: (typeof originals)[number]
      view: BusinessRunView
      outcome: keyof typeof outcomes
      result: Pick<BusinessRow, 'request' | 'ruleEvidence' | 'lastRun'>
    }
    const pending = new Map<string, PendingRow>()
    let lastFlush = performance.now()
    const flush = async (): Promise<void> => {
      if (!pending.size) return
      const entries = [...pending.values()]
      const next = { ...outcomes }
      for (const { outcome } of entries) next[outcome]++
      const nextProcessed = processed + entries.length
      await this.workspace.update((doc) => {
        assertRunning(doc)
        return {
          ...doc,
          rows: doc.rows.map((item) => {
            const update = pending.get(item.id)
            return update ? { ...item, ...update.result } : item
          }),
          jobs: doc.jobs.map((job) => job.id === id
            ? { ...job, summary: evidence({ ...summarize(), ...next, unprocessed: rowIds.length - nextProcessed }, nextProcessed) }
            : job)
        }
      })
      this.assertGeneration(generation)
      const retired = entries.map(({ row, view }) =>
        this.publishPool(row.id, { view, catalogKey: context.catalogRules?.key, preference: this.capturePreference(context, row.input, view) })
      )
      pending.clear()
      processed = nextProcessed
      Object.assign(outcomes, next)
      lastFlush = performance.now()
      await Promise.allSettled(retired)
    }
    const finish = async (failure?: { cause: unknown }): Promise<BatchResult> => {
      const summary = summarize(failure ? 1 : 0, aborted ? rowIds.length - processed : 0)
      const state = aborted ? 'cancelled' : failure ? 'failed'
        : summary.complete ? 'completed' : summary.blocked === summary.total ? 'failed' : 'partial'
      await this.workspace.update((doc) => {
        assertRunning(doc)
        return {
          ...doc,
          rows: doc.rows.map((row) => {
            const index = requested.get(row.id)
            if (index === undefined || index < processed) return row
            const outcome = aborted ? 'cancelled' : index === processed && failure ? 'failed' : 'unprocessed'
            // A failed replacement or an untouched tail did not supersede its last accepted pool.
            // Keep this attempt's outcome visible without rebinding the previous candidates.
            if (!aborted && row.lastRun && this.view(row.id)?.id === row.lastRun.id)
              return { ...row, lastRun: { ...row.lastRun, summary: { ...row.lastRun.summary, replacementOutcome: outcome } } }
            return {
              ...row,
              lastRun: {
                id: id + ':' + index,
                state: outcome === 'unprocessed' ? 'interrupted' : outcome,
                summary: { outcome, complete: false, recommendationRevision: context.recommendation.revision }
              }
            }
          }),
          jobs: doc.jobs.map((job) => job.id === id
            ? {
                ...job, state, summary: {
                  ...evidence(summary, processed),
                  ...(failure ? { error: String(failure.cause) } : {})
                }
              } : job)
        }
      })
      return { summary, cancelled: aborted, ...(failure ? { failure } : {}) }
    }
    try {
      await this.workspace.update((doc) => ({
        ...doc,
        rows: added.length ? [...doc.rows, ...added] : doc.rows,
        jobs: [...doc.jobs, { id, rowIds: [...rowIds], state: 'running', summary: evidence(summarize(), 0) }]
      }))
      for (const row of originals) {
        if (aborted) break
        current = id + ':' + (processed + pending.size)
        let view: BusinessRunView
        try {
          if (context.catalogRules) {
            await this.holdDetails(current, context.catalogRules)
            if (aborted) throw new Error('cancelled')
            this.assertGeneration(generation)
          }
          view = await this.computation.run({
            id: current, input: row.input, facts: context.facts, catalogRules: context.catalogRules, policy: context.policy,
            preferredManufacturers: context.preferredManufacturers, budgetMs: 30_000
          })
        } catch (cause) {
          await this.retire(current).catch(() => {})
          current = ''
          await flush()
          return await finish(aborted ? undefined : { cause })
        }
        current = ''
        if (aborted) {
          await this.retire(view.id).catch(() => {})
          break
        }
        const outcome = view.blocked ? 'blocked' : view.complete ? 'completed' : 'partial'
        const summary = snapshot({
          outcome,
          complete: outcome === 'completed',
          totalCount: view.totalCount,
          availableCount: view.availableCount,
          evaluatedCount: view.evaluatedCount,
          diagnostics: view.diagnostics,
          inputEvidence: view.inputEvidence,
          policy: context.policy,
          preferredManufacturers: context.preferredManufacturers,
          recommendationRevision: context.recommendation.revision
        })
        pending.set(row.id, { row, view, outcome, result: {
          request: view.request,
          ruleEvidence: snapshot(view.ruleEvidence) as unknown as readonly Readonly<Record<string, unknown>>[],
          lastRun: { id: view.id, state: outcome === 'blocked' ? 'failed' : outcome, summary }
        } })
        if (processed === 0 || pending.size >= 16 || performance.now() - lastFlush >= 100)
          await flush()
      }
      await flush()
      return await finish()
    } catch (error) {
      for (const { view } of pending.values()) await this.retire(view.id).catch(() => {})
      if (!this.disposed && this.workspace.current.jobs.some((job) => job.id === id && job.state === 'running')) {
        // The save itself could have failed. Never publish uncommitted row outcomes as successful.
        await this.workspace.update((doc) => ({
          ...doc,
          jobs: doc.jobs.map((job) => job.id === id
            ? { ...job, state: aborted ? 'cancelled' : 'failed', summary: { ...evidence(summarize(0, aborted ? rowIds.length - processed : 0), processed), error: String(error) } }
            : job)
        }))
      }
      throw error
    } finally {
      this.workspace.cancellations.delete(id)
    }
  }
  cancelAll(): void {
    for (const run of this.automaticRuns.values()) run.aborted = true
    for (const cancel of this.workspace.cancellations.values()) cancel()
  }
  /** 应用退出：取消在途任务并阻止迟到结果回写共享会话；普通页面导航不调用。 */
  async dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.cancelAll()
      await Promise.allSettled(this.detachAllPools())
    } else {
      await Promise.allSettled([...this.retirements.values()])
    }
  }
  /** 本次提交捕获的偏好 revision，供设置变更提示使用；历史结果不追溯重算。 */
  recommendationRevision(rowId: string): number | null {
    return this.rowPools.get(rowId)?.preference?.revision ?? null
  }
  /** 结果标签 / 默认勾选 / 详情与自动应用共用本次提交捕获的偏好决定，不读取实时设置。 */
  recommendationFor(rowId: string, decision: BusinessDecision): BusinessRecommendation {
    const captured = this.rowPools.get(rowId)?.preference
    if (!captured) return { revision: -1, allowed: true, key: null, reason: 'included' }
    return recommendationForDecision(captured, decision)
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
    rowId: string, id: string, input: BusinessInput, begin: () => Promise<void>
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
        await this.holdDetails(id, context.catalogRules)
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
        if (!doc.jobs.some((job) => job.id === id && job.state === 'running'))
          throw new Error('workspace-superseded')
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
      const retired = this.publishPool(rowId, { view, catalogKey: context.catalogRules?.key, preference: this.capturePreference(context, input, view) })
      published = true
      await retired.catch(() => {})
      this.assertOwner(rowId, view, 'session-view-superseded')
      return view
    } catch (error) {
      if (!published) await this.retire(id).catch(() => {})
      if (
        !this.disposed &&
        this.workspace.current.jobs.some((job) => job.id === id && job.state === 'running')
      ) {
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
    return this.rowPools.get(rowId)?.view ?? null
  }
  page(rowId: string, offset: number, limit: number): Promise<readonly BusinessDecision[]> {
    const view = this.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    return this.computation.page(view.id, offset, limit).then((result) => {
      this.assertOwner(rowId, view, 'session-view-superseded')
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
  async catalogDetails(rowId: string, candidateIdentity: string, offset = 0): Promise<CatalogApplicationDetails> {
    const view = this.view(rowId)
    if (!view || !this.computation.catalogDetails) throw new Error('catalog-detail-unavailable')
    const page = await this.computation.catalogDetails(view.id, candidateIdentity, offset, 10)
    if (this.disposed || this.view(rowId) !== view || page.runId !== view.id || page.candidateIdentity !== candidateIdentity)
      throw new Error('catalog-detail-superseded')
    const items = await Promise.all(
      page.items.map(async (item) => {
        if (item.detail) return item
        const hydrated = item.decision?.fact.evidence.catalogDetail as LocalCatalogDetail | undefined
        if (hydrated) return { ...item, detail: hydrated }
        const generation = item.decision?.fact.evidence.generation
        if (typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0 && this.detailLeases.has(view.id)) {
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
    return { ...page, items, recommendations: items.map((item) => item.decision ? this.recommendationFor(rowId, item.decision) : null) }
  }
  displayPage(rowId: string, offsets: CandidateGroupOffsets, size = 8) {
    const view = this.view(rowId)
    const captured = this.rowPools.get(rowId)?.preference
    if (!view || !captured) throw new Error('row-pool-not-loaded')
    return this.computation.displayPage(
      view.id,
      captured,
      view.request?.category ?? null,
      offsets,
      size
    ).then((result) => {
      this.assertOwner(rowId, view, 'session-view-superseded')
      return result
    })
  }
  private async findDecisionInView(
    rowId: string,
    view: BusinessRunView,
    identity: string
  ): Promise<BusinessDecision | undefined> {
    for (let offset = 0; offset < view.availableCount; offset += 1000) {
      const page = await this.computation.page(view.id, offset, 1000)
      this.assertOwner(rowId, view)
      const found = page.find((candidate) => candidate.fact.identity === identity)
      if (found) return found
    }
    this.assertOwner(rowId, view)
    const target = this.rowPools.get(rowId)?.verifiedTarget
    return target?.fact.identity === identity ? target : undefined
  }
  private async resolveDecision(
    rowId: string,
    decision: BusinessDecision
  ): Promise<{ view: BusinessRunView; found: BusinessDecision }> {
    const view = this.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    if (view.blocked) throw new Error('selection-input-unresolved')
    const found = await this.findDecisionInView(rowId, view, decision.fact.identity)
    if (!found) throw new Error('candidate-not-in-pool')
    this.assertOwner(rowId, view)
    return { view, found }
  }
  private selectionSnapshot(
    found: BusinessDecision,
    reason: string,
    recommendation: BusinessRecommendation | undefined,
    request: CandidateRequest | null | undefined
  ): BusinessSelection {
    // 推荐标签沿用当前资格门槛：只有 eligibleForVerifiedSelection 的候选才可能被偏好纳入；
    // 调用方传入的 allowed=true 不能把生成/参考/未验证候选提升为推荐。
    const eligible =
      recommendationState(found, recommendation?.allowed === true) === 'recommended'
    return {
      userSelection: 'selected',
      trust: 'unverified',
      manual: true,
      fact: snapshot(found.fact),
      reason,
      comparison: snapshot({
        hardMatched: found.comparison.hardMatched,
        capabilityReasons: found.comparison.capabilityReasons,
        specMatch: found.comparison.specMatch
      }),
      request: request ?? null,
      recommended: eligible,
      ...(recommendation && found.eligibleForVerifiedSelection
        ? { autoRecommendation: snapshot(recommendation) }
        : {})
    }
  }
  private selectionVersion(selection: BusinessSelection | null): string {
    return selection ? JSON.stringify(selection) : ''
  }
  private replacedHistory(row: BusinessRow): readonly BusinessSelection[] | undefined {
    // 已核验选用目标退出活动集合时，按现有替换策略原样保全到 history；达到上限明确失败。
    if (row.selection?.trust !== 'catalog-verified') return row.selectionHistory
    const history = [...(row.selectionHistory ?? []), row.selection]
    if (history.length > SELECTION_HISTORY_LIMIT)
      throw new Error('selection-history-limit:' + row.id)
    return history
  }
  async saveDraft(
    rowId: string,
    decision: BusinessDecision,
    reason: string,
    recommendation?: BusinessRecommendation
  ): Promise<void> {
    if (!reason.trim()) throw new Error('manual-reason-required')
    const expectedSelection = this.selectionVersion(
      this.workspace.current.rows.find((row) => row.id === rowId)?.selection ?? null
    )
    const { view, found } = await this.resolveDecision(rowId, decision)
    return this.commitSelection(rowId, view, found, reason, recommendation, expectedSelection)
  }
  /** One synchronous session mutation checks both run and the caller's observed choice. */
  private commitSelection(
    rowId: string,
    view: BusinessRunView,
    found: BusinessDecision,
    reason: string,
    recommendation: BusinessRecommendation | undefined,
    expectedSelection: string,
    manual = true
  ): Promise<void> {
    return this.workspace.update((doc) => {
      this.assertSelectionContext(rowId, view)
      const row = doc.rows.find((item) => item.id === rowId)
      if (
        !row ||
        row.lastRun?.id !== view.id ||
        this.selectionVersion(row.selection) !== expectedSelection
      )
        throw new Error('session-selection-superseded')
      const selection = { ...this.selectionSnapshot(found, reason, recommendation, row.request), manual }
      const history = this.replacedHistory(row)
      return {
        ...doc,
        rows: doc.rows.map((item) =>
          item.id === rowId
            ? {
                ...item,
                ...(history ? { selectionHistory: history } : {}),
                selection
              }
            : item
        )
      }
    })
  }

  /**
   * 从唯一候选池追加一个独立会话选型行（多目标加入）。
   *
   * 源查询/BOM 行保持原样；新行通过 source.selectionOf 关联源行，复制源行输入身份，
   * selection 快照来自当前池同一 BusinessDecision。新行只创建 draft，不伪造 receipt。
   */
  async addSelection(
    sourceRowId: string,
    decision: BusinessDecision,
    reason: string,
    recommendation?: BusinessRecommendation,
    assertCurrentIntent?: () => void
  ): Promise<string> {
    if (!reason.trim()) throw new Error('manual-reason-required')
    const { view, found } = await this.resolveDecision(sourceRowId, decision)
    this.assertSelectionContext(sourceRowId, view)
    assertCurrentIntent?.()
    const existing = this.workspace.current.rows.find(
      (row) =>
        row.selection !== null &&
        row.source.selectionOf === sourceRowId &&
        row.source.selectionFactIdentity === found.fact.identity
    )
    if (existing) return existing.id
    const rowId = crypto.randomUUID()
    await this.workspace.update((doc) => {
      this.assertSelectionContext(sourceRowId, view)
      const sourceRow = doc.rows.find((row) => row.id === sourceRowId)
      if (!sourceRow || sourceRow.lastRun?.id !== view.id) throw new Error('workspace-superseded')
      // The caller can veto a superseded UI intent; this never grants candidate or trust eligibility.
      assertCurrentIntent?.()
      return {
        ...doc,
        rows: [
          ...doc.rows,
          {
            id: rowId,
            entry: sourceRow.entry,
            source: snapshot({
              ...sourceRow.source,
              selectionOf: sourceRowId,
              selectionRunId: view.id,
              selectionFactIdentity: found.fact.identity
            }),
            request: sourceRow.request,
            ruleEvidence: sourceRow.ruleEvidence,
            selection: this.selectionSnapshot(found, reason, recommendation, sourceRow.request),
            lastRun: {
              id: view.id,
              state: sourceRow.lastRun?.state ?? 'completed',
              summary: sourceRow.lastRun?.summary ?? {}
            }
          }
        ]
      }
    })
    return rowId
  }

  /**
   * 手工料号验证并应用：始终按**目标行自身原始输入/request**使用当前 Engine 核验，
   * 独立解析显式目标 PN。hard 冲突或身份歧义不会被应用；
   * 生成的参考候选只保存为 draft，不取得 recommended/confirmed 资格。
   */
  async verifyAndApplySelection(
    rowId: string,
    partNumber: string,
    reason: string
  ): Promise<BusinessDecision> {
    if (!reason.trim()) throw new Error('manual-reason-required')
    const row = this.workspace.current.rows.find((item) => item.id === rowId)
    if (!row?.source.input) throw new Error('row-input-unsupported')
    const owner = this.rowPools.get(rowId)
    if (!owner || owner.view.id !== row.lastRun?.id || owner.view.blocked)
      throw new Error('row-pool-not-loaded')
    const { view } = owner
    const expectedSelection = this.selectionVersion(row.selection)
    const target = partNumber.trim()
    const found = await this.computation.verifyTarget(view.id, target)
    this.assertOwner(rowId, view)
    if (!found) throw new Error('target-rule-unsupported')
    if (
      this.workspace.current.rows.find((item) => item.id === rowId)?.lastRun?.id !== view.id ||
      this.selectionVersion(
        this.workspace.current.rows.find((item) => item.id === rowId)?.selection ?? null
      ) !== expectedSelection
    )
      throw new Error('session-selection-superseded')
    const recommendation = this.recommendationFor(rowId, found)
    await this.commitSelection(
      rowId,
      view,
      found,
      reason,
      found.eligibleForVerifiedSelection ? recommendation : undefined,
      expectedSelection
    )
    // Cache only committed decisions, on the same live pool, never on a retired run.
    if (this.rowPools.get(rowId) === owner) owner.verifiedTarget = found
    return found
  }

  /** 仅退出当前活动选型；保留行、来源、历史与 receipt。草稿型派生行无历史时移除空壳。 */
  async removeSelection(rowId: string): Promise<void> {
    const row = this.workspace.current.rows.find((item) => item.id === rowId)
    if (!row?.selection) return
    // 冻结用户操作时看到的完整 selection 版本；只允许退出同一会话版本。
    const expected = this.selectionVersion(row.selection)
    const derived = typeof row.source.selectionOf === 'string'
    await this.workspace.update((doc) => {
      const current = doc.rows.find((item) => item.id === rowId)
      if (!current || this.selectionVersion(current.selection) !== expected)
        throw new Error('workspace-selection-superseded')
      const history = this.replacedHistory(current)
      if (derived && current.selection?.trust !== 'catalog-verified' && !history?.length)
        return { ...doc, rows: doc.rows.filter((item) => item.id !== rowId) }
      return {
        ...doc,
        rows: doc.rows.map((item) =>
          item.id === rowId
            ? { ...item, ...(history ? { selectionHistory: history } : {}), selection: null }
            : item
        )
      }
    })
  }

  /** 清空当前活动选型（不是 Workspace.clear）；已核验选用项原样进入 history，上限明确失败。 */
  async clearSelections(): Promise<{ removed: number; retained: number }> {
    const current = this.workspace.current
    const selected = current.rows.filter((row) => row.selection)
    if (selected.length === 0) return { removed: 0, retained: 0 }
    // 冻结完整目标集合与每个 selection 版本；任何并发替换/新增都拒绝整次清空。
    const expected = new Map(selected.map((row) => [row.id, this.selectionVersion(row.selection)]))
    const confirmed = selected.filter((row) => row.selection?.trust === 'catalog-verified').length
    await this.workspace.update((doc) => {
      const observed = doc.rows.filter((row) => row.selection)
      if (observed.length !== expected.size) throw new Error('selection-clear-superseded')
      for (const row of observed) {
        if (expected.get(row.id) !== this.selectionVersion(row.selection))
          throw new Error('selection-clear-superseded')
      }
      const rows = doc.rows
        .filter(
          (row) =>
            !row.selection ||
            row.selection.trust === 'catalog-verified' ||
            Boolean(row.selectionHistory?.length) ||
            typeof row.source.selectionOf !== 'string'
        )
        .map((row) => {
          if (!row.selection) return row
          const history = this.replacedHistory(row)
          return {
            ...row,
            ...(history ? { selectionHistory: history } : {}),
            selection: null
          }
        })
      return { ...doc, rows }
    })
    return { removed: selected.length, retained: confirmed }
  }
  cancel(rowId: string): void {
    const automatic = this.automaticRuns.get(rowId)
    if (automatic) automatic.aborted = true
    for (const job of this.workspace.current.jobs) {
      if (job.rowIds.includes(rowId) && job.state === 'running') this.workspace.cancellations.get(job.id)?.()
    }
  }
  async applyVerified(rowId: string, decision: BusinessDecision): Promise<void> {
    if (!mayAuthorizeLocalCatalog(decision.fact) || !decision.eligibleForVerifiedSelection) throw new Error('candidate-confirmation-ineligible')
    const view = this.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    const expectedSelection = this.selectionVersion(
      this.workspace.current.rows.find((row) => row.id === rowId)?.selection ?? null
    )
    const observed = await this.resolveDecision(rowId, decision)
    const found = await this.verifiedDecision(rowId, view, observed.found)
    if (this.selectionVersion(this.workspace.current.rows.find((row) => row.id === rowId)?.selection ?? null) !== expectedSelection)
      throw new Error('session-selection-superseded')
    await this.workspace.applyVerified({
      rowId,
      automatic: false,
      factIdentity: found.fact.identity,
      runId: view.id
    }, this.selectionSnapshot(found, '用户采用当前运行的库内已核验记录',
      this.recommendationFor(rowId, found), view.request), () => this.assertSelectionContext(rowId, view))
  }

  /**
   * 确认当前行已保存的 draft（含 addSelection 产生的派生选型行）。
   *
   * 派生行不复制/别名候选池：通过源行 link + 源 run id 回到唯一 pool 重新解析事实；
   * 源 run 已替换/释放/清空时拒绝。选用状态由当前会话按事实身份与运行修订检查后发布。
   */
  async applyStoredVerifiedSelection(rowId: string): Promise<void> {
    const row = this.workspace.current.rows.find((item) => item.id === rowId)
    if (!row?.selection) throw new Error('selection-not-found')
    if (row.selection.trust === 'catalog-verified') return
    // Source identity is already immutable on a derived selection; no parallel runtime link index.
    const sourceRowId = typeof row.source.selectionOf === 'string' ? row.source.selectionOf : rowId
    const runId = typeof row.source.selectionRunId === 'string' ? row.source.selectionRunId : row.lastRun?.id
    const view = this.view(sourceRowId)
    if (!view || view.id !== runId) throw new Error('selection-source-run-unavailable')
    if (view.blocked) throw new Error('selection-input-unresolved')
    const observed = await this.findDecisionInView(sourceRowId, view, row.selection.fact.identity)
    if (!observed) throw new Error('candidate-not-in-pool')
    if (!observed.eligibleForVerifiedSelection) throw new Error('candidate-confirmation-ineligible')
    const found = await this.verifiedDecision(sourceRowId, view, observed)
    const recommendation = this.recommendationFor(sourceRowId, found)
    const expected = this.selectionVersion(row.selection)
    if(this.selectionVersion(this.workspace.current.rows.find(item=>item.id===rowId)?.selection??null)!==expected)throw new Error('workspace-selection-superseded')
    await this.workspace.applyVerified({rowId,automatic:false,factIdentity:found.fact.identity,runId:view.id},
      this.selectionSnapshot(found,'用户采用当前运行的库内已核验记录',recommendation,row.request), () => this.assertSelectionContext(sourceRowId, view))
  }

  async autoApply(
    rowId: string,
    mode: 'catalog-verified' | 'bom-default' = 'catalog-verified'
  ): Promise<{ outcome: 'selected' | 'drafted' | 'retained' | 'exhausted' | 'blocked'; checked: number }> {
    if (mode === 'bom-default') {
      const row = this.workspace.current.rows.find((item) => item.id === rowId)
      if ((row?.source.input as BusinessInput | undefined)?.kind !== 'bom' || typeof row?.source.selectionOf === 'string')
        throw new Error('bom-default-input-required')
      if (row?.selection) return { outcome: 'retained', checked: 0 }
    }
    const view = this.view(rowId)
    if (!view || !view.complete || view.blocked) return { outcome: 'blocked', checked: 0 }
    const target = this.workspace.current.rows.find((row) => row.id === rowId)
    const lastRun = target?.lastRun
    if (!target?.request || lastRun?.id !== view.id || lastRun.state !== 'completed' || lastRun.summary.replacementOutcome)
      return { outcome: 'blocked', checked: 0 }
    if (
      (lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
      this.workspace.current.settings.revision
    )
      throw new Error('policy-changed-rerun-required')
    // 推荐偏好变化不清已核验选用目标或人工操作，只取消尚未发布的旧自动决定；历史结果按本次捕获展示。
    const captured = this.rowPools.get(rowId)?.preference
    if (
      captured &&
      !captured.bypass &&
      captured.revision !== this.context().recommendation.revision
    )
      throw new Error('preference-changed-rerun-required')
    const previousAutomatic = this.automaticRuns.get(rowId)
    if (previousAutomatic) previousAutomatic.aborted = true
    const automatic = { aborted: false }
    this.automaticRuns.set(rowId, automatic)
    try {
      const originalSelection = this.selectionVersion(
        this.workspace.current.rows.find((row) => row.id === rowId)?.selection ?? null
      )
      const current = () => {
        if (automatic.aborted) throw new Error('cancelled')
        this.assertSelectionContext(rowId, view)
        const row = this.workspace.current.rows.find((row) => row.id === rowId)
        if (
          this.view(rowId) !== view ||
          row?.lastRun?.id !== view.id ||
          row.lastRun.summary.replacementOutcome ||
          this.selectionVersion(row.selection) !== originalSelection
        )
          throw new Error('session-selection-superseded')
        if (captured && !captured.bypass && captured.revision !== this.context().recommendation.revision)
          throw new Error('preference-changed-rerun-required')
        if (
          (row.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
          this.context().policy.revision
        )
          throw new Error('policy-changed-rerun-required')
      }
      let checked = 0
      let yieldedAt = Date.now()
      for (let offset = 0; offset < view.availableCount; offset += 1000) {
        const decisions = await this.computation.page(view.id, offset, 1000)
        current()
        for (const decision of decisions) {
          checked++
          if (checked % 50 === 0 || Date.now() - yieldedAt >= 8) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0))
            yieldedAt = Date.now()
          }
          current()
          const generatedDraft =
            mode === 'bom-default' &&
            decision.fact.source === 'rule-generated' &&
            decision.fact.parameterSupport === 'supported' &&
            decision.compatible && decision.comparison.hardMatched
          if (
            ((!decision.eligibleForVerifiedSelection || !mayAuthorizeLocalCatalog(decision.fact)) && !generatedDraft) ||
            !lifecycleAllowsAutoRecommendation(decision.fact.entry)
          ) continue
          // 本机偏好：与结果标签/默认勾选共用本次捕获的决定；自定义空系列/空介质不参与自动推荐。
          const recommendation = this.recommendationFor(rowId, decision)
          if (!recommendation.allowed) continue
          const score = decision.comparison.specMatch
            ? readBomDecisionScore({
                category: decision.fact.entry.category,
                ...decision.comparison.specMatch
              }).score
            : null
          if (score === null || score < 0.9) continue
          if (generatedDraft) {
            if (score !== 1) continue
            await this.commitSelection(rowId, view, decision,
              'BOM 匹配后按候选原序自动填入 100% 规则候选；未确认草稿',
              recommendation, originalSelection, false)
            return { outcome: 'drafted', checked }
          }
          const verified = await this.verifiedDecision(rowId, view, decision)
          current()
          await this.workspace.applyVerified(
            {
              rowId,
              automatic: true,
              factIdentity: decision.fact.identity,
              runId: view.id
            },
            this.selectionSnapshot(
              verified,
              '完整候选池判定通过；采用库内已核验记录',
              recommendation,
              this.workspace.current.rows.find((row) => row.id === rowId)?.request ?? null
            ),
            current
          )
          return { outcome: 'selected', checked }
        }
      }
      return { outcome: 'exhausted', checked }
    } finally {
      if (this.automaticRuns.get(rowId) === automatic) this.automaticRuns.delete(rowId)
    }
  }
  async release(rowId: string): Promise<void> {
    const view = this.view(rowId)
    if (!view) return
    this.rowPools.delete(rowId)
    await this.retire(view.id)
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
