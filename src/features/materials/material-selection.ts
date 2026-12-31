import { structuredReviewKey } from './bom-review-groups'
import { bomRowReviewIssues, isBomInputRow, isCurrentBomRun } from './bom-row-review'
import { placementPreventsSelection } from './part-number/bom-placement'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { hydrateCurrentCatalogFact } from '@/features/catalog/read'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import type { CandidateRequest, ManufacturerPolicySnapshot } from '@/domain/part-number'
import { automaticAssessment } from './part-number/candidate-ranking'
import {
  snapshot,
  SELECTION_HISTORY_LIMIT,
  type BusinessConfirmationIntent,
  type BusinessRow,
  type BusinessSelection,
  type WorkbenchSession
} from './workbench-session'
import type { BusinessInput, BusinessRunView } from './engine'
import type { BusinessComputationPort } from './worker-client'
import type { CandidatePoolOwnership } from './candidate-pool-ownership'
import {
  recommendationForDecision,
  recommendationState,
  assessCandidatePool,
  type AutomaticChoice,
  type BusinessRecommendation
} from './candidate-display'
import type { BusinessContext } from './application-context'
import { readCandidatePages } from './candidate-pages'
import { isActiveSelectionResult, isAutomaticBomDraft } from './selection-output'

export interface BomGroupPreview {
  readonly token: string
  readonly partNumber: string
  readonly rows: readonly { id: string; status: 'ready' | 'selected' | 'conflict' }[]
}
interface GroupTarget {
  row: BusinessRow
  view: BusinessRunView
  decision: BusinessDecision
}
/** Checks and publishes selections against the currently owned run and its captured evidence. */
export abstract class MaterialSelection {
  private groupPreviewRevision = 0
  private groupPreview: {
    token: string
    targets: readonly GroupTarget[]
    generation: number
  } | null = null
  private lastGroup: {
    generation: number
    selections: ReadonlyMap<string, BusinessSelection>
  } | null = null
  private readonly automaticRuns = new Map<string, { aborted: boolean }>()

  constructor(
    readonly workspace: WorkbenchSession,
    protected readonly computation: BusinessComputationPort,
    protected readonly pools: CandidatePoolOwnership,
    protected readonly context: () => BusinessContext
  ) {}

  view(rowId: string): BusinessRunView | null {
    return this.pools.get(rowId)?.view ?? null
  }
  protected cancelAutomatic(rowId: string): void {
    const automatic = this.automaticRuns.get(rowId)
    if (automatic) automatic.aborted = true
  }
  protected cancelAllAutomatic(): void {
    for (const run of this.automaticRuns.values()) run.aborted = true
  }
  protected clearAutomatic(): void {
    this.automaticRuns.clear()
  }

  private bomAttemptUnavailable(rowId: string, view: BusinessRunView): boolean {
    const row = this.workspace.row(rowId)
    return (
      isBomInputRow(row) &&
      !isCurrentBomRun(row, view.id, this.workspace.runningJobs(rowId).length > 0)
    )
  }
  private assertBomAttempt(rowId: string, view: BusinessRunView): void {
    if (this.bomAttemptUnavailable(rowId, view)) throw new Error('session-selection-superseded')
  }
  private assertPoolContext(rowId: string, view: BusinessRunView): void {
    this.pools.assertOwner(rowId, view)
    const key = this.pools.get(rowId)?.catalogKey
    if (this.context().catalogRules?.key !== key) throw new Error('catalog-local-refresh-required')
  }
  private assertSelectionContext(rowId: string, view: BusinessRunView): void {
    this.assertPoolContext(rowId, view)
    this.assertBomAttempt(rowId, view)
  }
  /** Manual, derived and automatic confirmations share one transaction. */
  private async confirm(
    rowId: string,
    sourceId: string,
    view: BusinessRunView,
    decision: BusinessDecision,
    expected: BusinessSelection | null,
    request: CandidateRequest | null | undefined,
    automaticGuard?: () => void
  ): Promise<void> {
    if (!decision.eligibleForVerifiedSelection || decision.fact.source !== 'catalog-local')
      throw new Error('candidate-confirmation-ineligible')
    const recommendation = this.recommendationFor(sourceId, decision)
    const current = () => {
      if (placementPreventsSelection(this.workspace.row(sourceId)?.source ?? {}))
        throw new Error('placement-state-ambiguous')
      if (automaticGuard) return automaticGuard()
      this.assertSelectionContext(sourceId, view)
      const live = this.context()
      const row = this.workspace.row(sourceId)
      if (this.workspace.row(rowId)?.selection !== expected || row?.lastRun?.id !== view.id)
        throw new Error('session-selection-superseded')
      if (
        recommendation.revision !== live.recommendation.revision ||
        !recommendation.allowed ||
        (row.lastRun.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
          live.policy.revision
      )
        throw new Error('preference-changed-rerun-required')
    }
    current()
    const fact = await hydrateCurrentCatalogFact(decision.fact, this.context().facts, 'selection')
    current()
    await this.workspace.applyVerified(
      { rowId, automatic: !!automaticGuard, factIdentity: fact.identity, runId: view.id },
      this.selectionSnapshot(
        { ...decision, fact },
        automaticGuard
          ? '完整候选池判定通过，采用库内已核验记录'
          : '用户采用当前运行的库内已核验记录',
        recommendation,
        request
      ),
      current
    )
  }
  /** 本次提交捕获的偏好 revision，供设置变更提示使用；历史结果不追溯重算。 */
  recommendationRevision(rowId: string): number | null {
    return this.pools.get(rowId)?.preference?.revision ?? null
  }
  /** 结果标签 / 默认勾选 / 详情与自动应用共用本次提交捕获的偏好决定，不读取实时设置。 */
  recommendationFor(rowId: string, decision: BusinessDecision): BusinessRecommendation {
    const captured = this.pools.get(rowId)?.preference
    if (!captured) return { revision: -1, allowed: true, key: null, reason: 'included' }
    return recommendationForDecision(captured, decision)
  }
  private async findDecisionInView(
    rowId: string,
    view: BusinessRunView,
    identity: string
  ): Promise<BusinessDecision | undefined> {
    this.assertBomAttempt(rowId, view)
    for await (const page of readCandidatePages(this.computation, view, () => {
      this.pools.assertOwner(rowId, view)
      this.assertBomAttempt(rowId, view)
    })) {
      const found = page.find((candidate) => candidate.fact.identity === identity)
      if (found) return found
    }
    this.pools.assertOwner(rowId, view)
    const target = this.pools.get(rowId)?.verifiedTarget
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
    this.pools.assertOwner(rowId, view)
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
      recommendationState(found, recommendation?.allowed === true) === 'recommended' &&
      (!request || automaticAssessment(found, request).allowed)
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
  private assertGroupTarget(target: GroupTarget, generation: number): void {
    const { row, view, decision } = target
    if (
      this.workspace.generationToken !== generation ||
      this.workspace.row(row.id) !== row ||
      row.selection ||
      !structuredReviewKey(row) ||
      bomRowReviewIssues(row).length ||
      placementPreventsSelection(row.source)
    )
      throw new Error('session-selection-superseded')
    this.assertSelectionContext(row.id, view)
    const recommendation = this.recommendationFor(row.id, decision)
    if (
      !view.complete ||
      view.blocked ||
      !row.request ||
      !decision.eligibleForVerifiedSelection ||
      decision.fact.source !== 'catalog-local' ||
      !mayAuthorizeLocalCatalog(decision.fact) ||
      recommendation.revision !== this.context().recommendation.revision ||
      !recommendation.allowed ||
      !automaticAssessment(decision, row.request).allowed ||
      (view.inputEvidence.automaticSourceIdentity !== undefined &&
        view.inputEvidence.automaticSourceIdentity !== decision.fact.identity) ||
      (row.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
        this.context().policy.revision
    )
      throw new Error('candidate-confirmation-ineligible')
  }

  /** Preview a single explicit target identity, independently checked in every selected row. */
  async previewBomGroup(
    ids: readonly string[],
    partNumber: string,
    signal: AbortSignal,
    progress: (done: number) => void
  ): Promise<BomGroupPreview> {
    const revision = ++this.groupPreviewRevision
    this.groupPreview = null
    if (!ids.length || new Set(ids).size !== ids.length || !partNumber.trim())
      throw new Error('batch-identities-invalid')
    const generation = this.workspace.generationToken
    const originals = ids.map((id) => this.workspace.row(id))
    const key = originals[0] && structuredReviewKey(originals[0])
    if (!key || originals.some((row) => !row || structuredReviewKey(row) !== key))
      throw new Error('candidate-confirmation-ineligible')
    const targets: GroupTarget[] = []
    const rows: BomGroupPreview['rows'][number][] = []
    const guard = () => {
      if (
        signal.aborted ||
        revision !== this.groupPreviewRevision ||
        generation !== this.workspace.generationToken
      )
        throw new Error('cancelled')
    }
    let identity: string | undefined
    for (const row of originals) {
      guard()
      if (!row) throw new Error('session-selection-superseded')
      if (row.selection) rows.push({ id: row.id, status: 'selected' })
      else {
        const view = this.view(row.id)
        if (!view) rows.push({ id: row.id, status: 'conflict' })
        else {
          let candidate: BusinessDecision | undefined
          let ambiguous = false
          for await (const page of readCandidatePages(this.computation, view, () => {
            guard()
            this.assertSelectionContext(row.id, view)
            if (this.workspace.row(row.id) !== row) throw new Error('session-selection-superseded')
          })) {
            for (const decision of page) {
              if (
                decision.fact.entry.partNumber !== partNumber.trim() ||
                !decision.eligibleForVerifiedSelection ||
                !mayAuthorizeLocalCatalog(decision.fact)
              )
                continue
              if (candidate && candidate.fact.identity !== decision.fact.identity) ambiguous = true
              candidate = decision
            }
          }
          if (!candidate || ambiguous || (identity && identity !== candidate.fact.identity))
            rows.push({ id: row.id, status: 'conflict' })
          else {
            const target = { row, view, decision: candidate }
            try {
              this.assertGroupTarget(target, generation)
              identity = candidate.fact.identity
              targets.push(target)
              rows.push({ id: row.id, status: 'ready' })
            } catch {
              rows.push({ id: row.id, status: 'conflict' })
            }
          }
        }
      }
      progress(rows.length)
      // Yield periodically even for cache hits so cancellation and progress reach the UI.
      if (rows.length % 20 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    guard()
    const token = crypto.randomUUID()
    this.groupPreview = { token, targets, generation }
    return { token, partNumber: partNumber.trim(), rows }
  }

  cancelBomGroupPreview(): void {
    this.groupPreviewRevision++
    this.groupPreview = null
  }

  get hasGroupUndo(): boolean {
    return Boolean(this.lastGroup && this.lastGroup.generation === this.workspace.generationToken)
  }

  protected clearGroupState(): void {
    this.groupPreviewRevision++
    this.groupPreview = null
    this.lastGroup = null
  }

  /** Confirm exactly the previewed ready set; no partial per-row publication. */
  async confirmBomGroup(token: string, signal: AbortSignal): Promise<number> {
    const preview = this.groupPreview
    const revision = ++this.groupPreviewRevision
    this.groupPreview = null
    if (!preview || preview.token !== token || !preview.targets.length)
      throw new Error('session-selection-superseded')
    const guard = () => {
      if (signal.aborted || revision !== this.groupPreviewRevision) throw new Error('cancelled')
      for (const target of preview.targets) this.assertGroupTarget(target, preview.generation)
    }
    guard()
    const entries: { intent: BusinessConfirmationIntent; candidate: BusinessSelection }[] = []
    for (const target of preview.targets) {
      if (signal.aborted || revision !== this.groupPreviewRevision) throw new Error('cancelled')
      this.assertGroupTarget(target, preview.generation)
      const fact = await hydrateCurrentCatalogFact(
        target.decision.fact,
        this.context().facts,
        'selection'
      )
      this.assertGroupTarget(target, preview.generation)
      entries.push({
        intent: {
          rowId: target.row.id,
          automatic: false,
          factIdentity: fact.identity,
          runId: target.view.id
        },
        candidate: this.selectionSnapshot(
          { ...target.decision, fact },
          '用户确认结构化 BOM 同组目标',
          this.recommendationFor(target.row.id, target.decision),
          target.row.request
        )
      })
    }
    const selections = await this.workspace.applyVerifiedGroup(entries, guard)
    this.lastGroup = { generation: preview.generation, selections }
    return selections.size
  }

  /** Undo only this batch's still-current objects, preserving history and subsequent edits. */
  async undoBomGroup(): Promise<number> {
    const group = this.lastGroup
    if (!group || group.generation !== this.workspace.generationToken)
      throw new Error('session-selection-superseded')
    let removed = 0
    await this.workspace.update((doc) => ({
      ...doc,
      rows: doc.rows.map((row) => {
        if (!row.selection || group.selections.get(row.id) !== row.selection) return row
        const history = this.replacedHistory(row)
        removed++
        return { ...row, ...(history ? { selectionHistory: history } : {}), selection: null }
      })
    }))
    this.lastGroup = null
    return removed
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
    if (placementPreventsSelection(this.workspace.row(rowId)?.source ?? {}))
      throw new Error('placement-state-ambiguous')
    const expectedSelection = this.workspace.row(rowId)?.selection ?? null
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
    expectedSelection: BusinessSelection | null,
    manual = true,
    guard?: () => void
  ): Promise<void> {
    return this.workspace.update((doc) => {
      guard?.()
      this.assertSelectionContext(rowId, view)
      const row = this.workspace.row(rowId, doc)
      if (!row || row.lastRun?.id !== view.id || row.selection !== expectedSelection)
        throw new Error('session-selection-superseded')
      if (placementPreventsSelection(row.source)) throw new Error('placement-state-ambiguous')
      const selection = {
        ...this.selectionSnapshot(found, reason, recommendation, row.request),
        manual
      }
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
    if (placementPreventsSelection(this.workspace.row(sourceRowId)?.source ?? {}))
      throw new Error('placement-state-ambiguous')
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
      const sourceRow = this.workspace.row(sourceRowId, doc)
      if (!sourceRow || sourceRow.lastRun?.id !== view.id) throw new Error('workspace-superseded')
      if (placementPreventsSelection(sourceRow.source)) throw new Error('placement-state-ambiguous')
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
    const row = this.workspace.row(rowId)
    if (placementPreventsSelection(row?.source ?? {})) throw new Error('placement-state-ambiguous')
    if (!row?.source.input) throw new Error('row-input-unsupported')
    const owner = this.pools.get(rowId)
    if (!owner || owner.view.id !== row.lastRun?.id || owner.view.blocked)
      throw new Error('row-pool-not-loaded')
    const { view } = owner
    this.assertBomAttempt(rowId, view)
    const expectedSelection = row.selection
    const found = await this.computation.verifyTarget(view.id, partNumber)
    this.pools.assertOwner(rowId, view)
    if (!found) throw new Error('target-rule-unsupported')
    const observed = this.workspace.row(rowId)
    if (observed?.lastRun?.id !== view.id || (observed?.selection ?? null) !== expectedSelection)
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
    if (this.pools.get(rowId) === owner) owner.verifiedTarget = found
    return found
  }

  /** 仅退出当前活动选型；保留行、来源、历史与 receipt。草稿型派生行无历史时移除空壳。 */
  async removeSelection(rowId: string): Promise<void> {
    const row = this.workspace.row(rowId)
    if (!row?.selection) return
    // 冻结用户操作时看到的完整 selection 版本；只允许退出同一会话版本。
    const expected = row.selection
    const derived = typeof row.source.selectionOf === 'string'
    await this.workspace.update((doc) => {
      const current = this.workspace.row(rowId, doc)
      if (!current || current.selection !== expected)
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

  /** Promote inline automatic BOM drafts into active manual selections without elevating verification or recommendation. */
  async adoptBomDrafts(rowIds: readonly string[]): Promise<number> {
    const unique = [...new Set(rowIds)]
    if (!unique.length) return 0
    const expected = new Map<string, BusinessSelection>()
    for (const rowId of unique) {
      const row = this.workspace.row(rowId)
      if (!row || placementPreventsSelection(row.source) || !isAutomaticBomDraft(row.selection))
        continue
      expected.set(rowId, row.selection)
    }
    if (!expected.size) return 0
    await this.workspace.update((doc) => {
      for (const [rowId, selection] of expected) {
        const current = this.workspace.row(rowId, doc)
        if (
          !current ||
          placementPreventsSelection(current.source) ||
          current.selection !== selection
        )
          throw new Error('session-selection-superseded')
      }
      return {
        ...doc,
        rows: doc.rows.map((row) => {
          const prior = expected.get(row.id)
          if (!prior || !row.selection) return row
          return {
            ...row,
            selection: {
              ...row.selection,
              manual: true,
              reason: '用户确认采用 BOM 自动草稿；保留来源与资格'
            }
          }
        })
      }
    })
    return expected.size
  }

  /** 清空当前活动选型（不是 Workspace.clear）；保留未采用的 BOM 行内自动草稿，已核验选用项原样进入 history，上限明确失败。 */
  async clearSelections(): Promise<{ removed: number; retained: number }> {
    const current = this.workspace.current
    const selected = current.rows.filter((row) => isActiveSelectionResult(row.selection))
    if (selected.length === 0) return { removed: 0, retained: 0 }
    // 冻结完整目标集合与每个 selection 版本；任何并发替换/新增都拒绝整次清空。
    const expected = new Map(selected.map((row) => [row.id, row.selection]))
    const confirmed = selected.filter((row) => row.selection?.trust === 'catalog-verified').length
    await this.workspace.update((doc) => {
      const observed = doc.rows.filter((row) => isActiveSelectionResult(row.selection))
      if (observed.length !== expected.size) throw new Error('selection-clear-superseded')
      for (const row of observed) {
        if (expected.get(row.id) !== row.selection) throw new Error('selection-clear-superseded')
      }
      const rows = doc.rows
        .filter(
          (row) =>
            !isActiveSelectionResult(row.selection) ||
            row.selection.trust === 'catalog-verified' ||
            Boolean(row.selectionHistory?.length) ||
            typeof row.source.selectionOf !== 'string'
        )
        .map((row) => {
          if (!isActiveSelectionResult(row.selection)) return row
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
  async applyVerified(rowId: string, decision: BusinessDecision): Promise<void> {
    if (!decision.eligibleForVerifiedSelection || decision.fact.source !== 'catalog-local')
      throw new Error('candidate-confirmation-ineligible')
    if (placementPreventsSelection(this.workspace.row(rowId)?.source ?? {}))
      throw new Error('placement-state-ambiguous')
    const expected = this.workspace.row(rowId)?.selection ?? null
    const { view, found } = await this.resolveDecision(rowId, decision)
    return this.confirm(rowId, rowId, view, found, expected, view.request)
  }

  /**
   * 确认当前行已保存的 draft（含 addSelection 产生的派生选型行）。
   *
   * 派生行不复制/别名候选池：通过源行 link + 源 run id 回到唯一 pool 重新解析事实；
   * 源 run 已替换/释放/清空时拒绝。选用状态由当前会话按事实身份与运行修订检查后发布。
   */
  async applyStoredVerifiedSelection(rowId: string): Promise<void> {
    const row = this.workspace.row(rowId)
    if (!row?.selection) throw new Error('selection-not-found')
    if (placementPreventsSelection(row.source)) throw new Error('placement-state-ambiguous')
    if (row.selection.trust === 'catalog-verified') return
    // Source identity is already immutable on a derived selection; no parallel runtime link index.
    const sourceRowId = typeof row.source.selectionOf === 'string' ? row.source.selectionOf : rowId
    const runId =
      typeof row.source.selectionRunId === 'string' ? row.source.selectionRunId : row.lastRun?.id
    const view = this.view(sourceRowId)
    if (!view || view.id !== runId) throw new Error('selection-source-run-unavailable')
    if (view.blocked) throw new Error('selection-input-unresolved')
    const observed = await this.findDecisionInView(sourceRowId, view, row.selection.fact.identity)
    if (!observed) throw new Error('candidate-not-in-pool')
    return this.confirm(rowId, sourceRowId, view, observed, row.selection, row.request)
  }

  /** Production scans in the Worker. In-process ports can supply bounded pages instead. */
  private async choice(
    rowId: string,
    view: BusinessRunView,
    allowDraft: boolean,
    current: () => void
  ): Promise<AutomaticChoice> {
    const captured = this.pools.get(rowId)?.preference
    if (
      !captured ||
      !view.request ||
      !view.complete ||
      view.blocked ||
      view.totalCount !== view.availableCount
    )
      return { judgment: { state: 'pending', reason: 'incomplete' } }
    const sourceIdentity = view.inputEvidence.automaticSourceIdentity
    if (sourceIdentity === null)
      return { judgment: { state: 'pending', reason: 'source-review-required' } }
    if (this.computation.automaticChoice)
      return this.computation.automaticChoice(view.id, captured, allowDraft)
    const rows: BusinessDecision[] = []
    for await (const page of readCandidatePages(this.computation, view, current)) {
      rows.push(...page)
      if (rows.length < view.availableCount) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        current()
      }
    }
    let winner: BusinessDecision | undefined
    const judgment = assessCandidatePool(
      {
        complete: true,
        totalCount: view.totalCount,
        availableCount: view.availableCount,
        page: (start, limit) => rows.slice(start, start + limit)
      },
      view.request,
      this.workspace.current.settings.preferred,
      captured,
      allowDraft,
      { aborted: false },
      (row) => {
        winner = row
      },
      view.inputEvidence.automaticSourceIdentity as string | null | undefined
    )
    return { judgment, winner }
  }

  async defaultIdentity(rowId: string): Promise<string | undefined> {
    const view = this.view(rowId)
    const captured = this.pools.get(rowId)?.preference
    if (
      !view?.complete ||
      !view.request ||
      view.blocked ||
      !captured ||
      this.bomAttemptUnavailable(rowId, view)
    )
      return
    // Read-only default discovery never authorizes. Preserve the existing stale
    // Catalog/pool checks; an obsolete BOM attempt simply has no default.
    const current = () => this.assertPoolContext(rowId, view)
    const eligible = () => {
      const row = this.workspace.row(rowId)
      const live = this.context()
      return (
        row?.lastRun?.id === view.id &&
        row.lastRun.state === 'completed' &&
        !row.lastRun.summary.replacementOutcome &&
        !placementPreventsSelection(row.source) &&
        !bomRowReviewIssues(row).length &&
        captured.revision === live.recommendation.revision &&
        (row.lastRun.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision ===
          live.policy.revision
      )
    }
    current()
    if (this.bomAttemptUnavailable(rowId, view) || !eligible()) return
    const { winner, judgment } = await this.choice(rowId, view, false, current)
    // The Worker can reuse a completed scan, never the live application authorization.
    current()
    if (this.bomAttemptUnavailable(rowId, view) || !eligible()) return
    if (
      winner &&
      judgment.state !== 'pending' &&
      judgment.source === 'verified' &&
      judgment.identity === winner.fact.identity &&
      (view.inputEvidence.automaticSourceIdentity === undefined ||
        view.inputEvidence.automaticSourceIdentity === winner.fact.identity) &&
      !judgment.unresolvedTie &&
      winner.eligibleForVerifiedSelection &&
      mayAuthorizeLocalCatalog(winner.fact) &&
      this.recommendationFor(rowId, winner).allowed &&
      automaticAssessment(winner, view.request).allowed
    )
      return winner.fact.identity
  }

  async autoApply(
    rowId: string,
    mode: 'catalog-verified' | 'bom-default' = 'catalog-verified'
  ): Promise<{
    outcome: 'selected' | 'drafted' | 'retained' | 'exhausted' | 'blocked'
    checked: number
    reason?: string
    field?: string
  }> {
    if (mode === 'bom-default') {
      const row = this.workspace.row(rowId)
      if (
        (row?.source.input as BusinessInput | undefined)?.kind !== 'bom' ||
        typeof row?.source.selectionOf === 'string'
      )
        throw new Error('bom-default-input-required')
    }
    if (this.workspace.row(rowId)?.selection) return { outcome: 'retained', checked: 0 }
    const view = this.view(rowId)
    const target = this.workspace.row(rowId)
    const eda = target?.source.eda as { excluded?: boolean } | undefined
    const issue = target && bomRowReviewIssues(target)[0]
    if (eda?.excluded || issue)
      return { outcome: 'blocked', checked: 0, reason: issue ?? 'placement-state-ambiguous' }
    if (!view || !view.complete || view.blocked || this.bomAttemptUnavailable(rowId, view))
      return { outcome: 'blocked', checked: 0 }
    const lastRun = target?.lastRun
    if (
      !target?.request ||
      lastRun?.id !== view.id ||
      lastRun.state !== 'completed' ||
      lastRun.summary.replacementOutcome
    )
      return { outcome: 'blocked', checked: 0 }
    if (
      (lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
      this.workspace.current.settings.revision
    )
      throw new Error('policy-changed-rerun-required')
    // 推荐偏好变化不清已核验选用目标或人工操作，只取消尚未发布的旧自动决定；历史结果按本次捕获展示。
    const captured = this.pools.get(rowId)?.preference
    if (captured && captured.revision !== this.context().recommendation.revision)
      throw new Error('preference-changed-rerun-required')
    const previousAutomatic = this.automaticRuns.get(rowId)
    if (previousAutomatic) previousAutomatic.aborted = true
    const automatic = { aborted: false }
    this.automaticRuns.set(rowId, automatic)
    try {
      const originalSelection = this.workspace.row(rowId)?.selection ?? null
      const current = () => {
        if (automatic.aborted) throw new Error('cancelled')
        this.assertSelectionContext(rowId, view)
        const row = this.workspace.row(rowId)
        if (
          row?.lastRun?.id !== view.id ||
          row.lastRun.summary.replacementOutcome ||
          row.selection !== originalSelection
        )
          throw new Error('session-selection-superseded')
        if (captured && captured.revision !== this.context().recommendation.revision)
          throw new Error('preference-changed-rerun-required')
        if (
          (row.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
          this.context().policy.revision
        )
          throw new Error('policy-changed-rerun-required')
      }
      const allowDraft = mode === 'bom-default'
      const { judgment, winner } = await this.choice(rowId, view, allowDraft, current)
      current()
      const checked = view.availableCount
      if (judgment.state === 'pending') {
        if (['reference', 'no-candidate'].includes(judgment.reason))
          return { outcome: 'exhausted', checked }
        return { outcome: 'blocked', checked, reason: judgment.reason, field: judgment.field }
      }
      if (judgment.unresolvedTie) return { outcome: 'blocked', checked, reason: 'equivalent' }
      if (
        !winner ||
        winner.fact.identity !== judgment.identity ||
        (view.inputEvidence.automaticSourceIdentity !== undefined &&
          (winner.fact.identity !== view.inputEvidence.automaticSourceIdentity ||
            judgment.source !== 'verified'))
      )
        throw new Error('candidate-not-in-pool')
      const recommendation = this.recommendationFor(rowId, winner)
      const check = automaticAssessment(winner, target.request)
      if (!recommendation.allowed || !check.allowed || judgment.source !== check.source)
        throw new Error('candidate-confirmation-ineligible')
      if (judgment.source === 'verified') {
        await this.confirm(rowId, rowId, view, winner, originalSelection, target.request, current)
        return { outcome: 'selected', checked }
      }
      if (!allowDraft || winner.fact.source !== 'rule-generated')
        throw new Error('candidate-confirmation-ineligible')
      await this.commitSelection(
        rowId,
        view,
        winner,
        '完整候选池判定通过，填入未核验规则草稿',
        recommendation,
        originalSelection,
        false,
        current
      )
      return { outcome: 'drafted', checked }
    } finally {
      if (this.automaticRuns.get(rowId) === automatic) this.automaticRuns.delete(rowId)
    }
  }
}
