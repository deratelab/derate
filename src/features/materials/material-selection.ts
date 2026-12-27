import {
  hasVerifiedLocalCatalogFact,
  mayAuthorizeLocalCatalog
} from '@/features/catalog-records/local-catalog-projection'
import { hydrateLocalCatalogFact } from '@/infrastructure/catalog/read'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import type { ManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { CandidateRequest } from '@/domain/part-number/request'
import { automaticAssessment } from './part-number/candidate-ranking'
import type { BusinessRow, BusinessSelection, WorkbenchSession } from './workbench-session'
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
import { snapshot, SELECTION_HISTORY_LIMIT, type BusinessContext } from './application-context'
import { readCandidatePages } from './candidate-pages'

/** Checks and publishes selections against the currently owned run and its captured evidence. */
export class MaterialSelection {
  private readonly automaticRuns = new Map<string, { aborted: boolean }>()

  constructor(
    private readonly workspace: WorkbenchSession,
    private readonly computation: BusinessComputationPort,
    private readonly pools: CandidatePoolOwnership,
    private readonly context: () => BusinessContext
  ) {}

  cancel(rowId: string): void {
    const automatic = this.automaticRuns.get(rowId)
    if (automatic) automatic.aborted = true
  }
  cancelAll(): void {
    for (const run of this.automaticRuns.values()) run.aborted = true
  }
  clear(): void {
    this.automaticRuns.clear()
  }

  private assertSelectionContext(rowId: string, view: BusinessRunView): void {
    this.pools.assertOwner(rowId, view)
    const key = this.pools.get(rowId)?.catalogKey
    if (key !== undefined && this.context().catalogRules?.key !== key)
      throw new Error('catalog-local-refresh-required')
  }
  private async verifiedDecision(
    rowId: string,
    view: BusinessRunView,
    decision: BusinessDecision
  ): Promise<BusinessDecision> {
    const assertLocalEligibility = () => {
      this.assertSelectionContext(rowId, view)
      if (decision.fact.source !== 'catalog-local') return
      const live = this.context()
      const captured = this.pools.get(rowId)?.preference
      const row = this.workspace.row(rowId)
      if (
        !captured ||
        captured.revision !== live.recommendation.revision ||
        (row?.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
          live.policy.revision ||
        !this.recommendationFor(rowId, decision)?.allowed
      )
        throw new Error('preference-changed-rerun-required')
    }
    assertLocalEligibility()
    let source = decision.fact
    if (source.source === 'catalog-local') {
      const projected = this.context().facts.find((fact) => fact.identity === source.identity)
      if (
        !projected ||
        !mayAuthorizeLocalCatalog(source) ||
        JSON.stringify(projected.entry) !== JSON.stringify(source.entry) ||
        JSON.stringify(projected.evidence) !== JSON.stringify(source.evidence)
      )
        throw new Error('catalog-local-projection-invalid')
      source = projected
    }
    const fact = source.source === 'catalog-local' ? await hydrateLocalCatalogFact(source) : source
    assertLocalEligibility()
    if (!hasVerifiedLocalCatalogFact(fact)) throw new Error('candidate-confirmation-ineligible')
    return fact === decision.fact ? decision : { ...decision, fact }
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
    for await (const page of readCandidatePages(this.computation, view, () =>
      this.pools.assertOwner(rowId, view)
    )) {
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
    const view = this.pools.view(rowId)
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
    const expectedSelection = this.selectionVersion(this.workspace.row(rowId)?.selection ?? null)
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
    manual = true,
    guard?: () => void
  ): Promise<void> {
    return this.workspace.update((doc) => {
      guard?.()
      this.assertSelectionContext(rowId, view)
      const row = this.workspace.row(rowId, doc)
      if (
        !row ||
        row.lastRun?.id !== view.id ||
        this.selectionVersion(row.selection) !== expectedSelection
      )
        throw new Error('session-selection-superseded')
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
    if (!row?.source.input) throw new Error('row-input-unsupported')
    const owner = this.pools.get(rowId)
    if (!owner || owner.view.id !== row.lastRun?.id || owner.view.blocked)
      throw new Error('row-pool-not-loaded')
    const { view } = owner
    const expectedSelection = this.selectionVersion(row.selection)
    const found = await this.computation.verifyTarget(view.id, partNumber)
    this.pools.assertOwner(rowId, view)
    if (!found) throw new Error('target-rule-unsupported')
    const observed = this.workspace.row(rowId)
    if (
      observed?.lastRun?.id !== view.id ||
      this.selectionVersion(observed?.selection ?? null) !== expectedSelection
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
    if (this.pools.get(rowId) === owner) owner.verifiedTarget = found
    return found
  }

  /** 仅退出当前活动选型；保留行、来源、历史与 receipt。草稿型派生行无历史时移除空壳。 */
  async removeSelection(rowId: string): Promise<void> {
    const row = this.workspace.row(rowId)
    if (!row?.selection) return
    // 冻结用户操作时看到的完整 selection 版本；只允许退出同一会话版本。
    const expected = this.selectionVersion(row.selection)
    const derived = typeof row.source.selectionOf === 'string'
    await this.workspace.update((doc) => {
      const current = this.workspace.row(rowId, doc)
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
  async applyVerified(rowId: string, decision: BusinessDecision): Promise<void> {
    if (!mayAuthorizeLocalCatalog(decision.fact) || !decision.eligibleForVerifiedSelection)
      throw new Error('candidate-confirmation-ineligible')
    const view = this.pools.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    const expectedSelection = this.selectionVersion(this.workspace.row(rowId)?.selection ?? null)
    const observed = await this.resolveDecision(rowId, decision)
    const found = await this.verifiedDecision(rowId, view, observed.found)
    if (this.selectionVersion(this.workspace.row(rowId)?.selection ?? null) !== expectedSelection)
      throw new Error('session-selection-superseded')
    await this.workspace.applyVerified(
      {
        rowId,
        automatic: false,
        factIdentity: found.fact.identity,
        runId: view.id
      },
      this.selectionSnapshot(
        found,
        '用户采用当前运行的库内已核验记录',
        this.recommendationFor(rowId, found),
        view.request
      ),
      () => this.assertSelectionContext(rowId, view)
    )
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
    if (row.selection.trust === 'catalog-verified') return
    // Source identity is already immutable on a derived selection; no parallel runtime link index.
    const sourceRowId = typeof row.source.selectionOf === 'string' ? row.source.selectionOf : rowId
    const runId =
      typeof row.source.selectionRunId === 'string' ? row.source.selectionRunId : row.lastRun?.id
    const view = this.pools.view(sourceRowId)
    if (!view || view.id !== runId) throw new Error('selection-source-run-unavailable')
    if (view.blocked) throw new Error('selection-input-unresolved')
    const observed = await this.findDecisionInView(sourceRowId, view, row.selection.fact.identity)
    if (!observed) throw new Error('candidate-not-in-pool')
    if (!observed.eligibleForVerifiedSelection) throw new Error('candidate-confirmation-ineligible')
    const found = await this.verifiedDecision(sourceRowId, view, observed)
    const recommendation = this.recommendationFor(sourceRowId, found)
    const expected = this.selectionVersion(row.selection)
    if (
      this.selectionVersion(
        this.workspace.current.rows.find((item) => item.id === rowId)?.selection ?? null
      ) !== expected
    )
      throw new Error('workspace-selection-superseded')
    await this.workspace.applyVerified(
      { rowId, automatic: false, factIdentity: found.fact.identity, runId: view.id },
      this.selectionSnapshot(
        found,
        '用户采用当前运行的库内已核验记录',
        recommendation,
        row.request
      ),
      () => this.assertSelectionContext(sourceRowId, view)
    )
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
      }
    )
    return { judgment, winner }
  }

  async defaultIdentity(rowId: string): Promise<string | undefined> {
    const view = this.pools.view(rowId)
    const row = this.workspace.row(rowId)
    const captured = this.pools.get(rowId)?.preference
    if (
      !view?.complete ||
      !view.request ||
      view.blocked ||
      !row ||
      !captured ||
      row.lastRun?.summary.replacementOutcome
    )
      return
    const eda = row.source.eda
    if (eda && typeof eda === 'object' && 'allowAutomatic' in eda && eda.allowAutomatic !== true)
      return
    const current = () => this.assertSelectionContext(rowId, view)
    const { winner, judgment } = await this.choice(rowId, view, false, current)
    current()
    if (
      this.workspace.row(rowId)?.lastRun?.id !== view.id ||
      captured.revision !== this.context().recommendation.revision ||
      (row.lastRun?.summary.policy as ManufacturerPolicySnapshot | undefined)?.revision !==
        this.context().policy.revision
    )
      return
    if (
      winner &&
      judgment.state !== 'pending' &&
      judgment.source === 'verified' &&
      judgment.identity === winner.fact.identity &&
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
    const view = this.pools.view(rowId)
    if (!view || !view.complete || view.blocked) return { outcome: 'blocked', checked: 0 }
    const target = this.workspace.row(rowId)
    const eda = target?.source.eda
    if (eda && typeof eda === 'object' && 'allowAutomatic' in eda && eda.allowAutomatic !== true)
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
      const originalSelection = this.selectionVersion(this.workspace.row(rowId)?.selection ?? null)
      const current = () => {
        if (automatic.aborted) throw new Error('cancelled')
        this.assertSelectionContext(rowId, view)
        const row = this.workspace.row(rowId)
        if (
          this.pools.view(rowId) !== view ||
          row?.lastRun?.id !== view.id ||
          row.lastRun.summary.replacementOutcome ||
          this.selectionVersion(row.selection) !== originalSelection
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
      if (!winner || winner.fact.identity !== judgment.identity)
        throw new Error('candidate-not-in-pool')
      const recommendation = this.recommendationFor(rowId, winner)
      const check = automaticAssessment(winner, target.request)
      if (!recommendation.allowed || !check.allowed || judgment.source !== check.source)
        throw new Error('candidate-confirmation-ineligible')
      if (judgment.source === 'verified') {
        const verified = await this.verifiedDecision(rowId, view, winner)
        current()
        await this.workspace.applyVerified(
          { rowId, automatic: true, factIdentity: winner.fact.identity, runId: view.id },
          this.selectionSnapshot(
            verified,
            '完整候选池判定通过，采用库内已核验记录',
            recommendation,
            target.request
          ),
          current
        )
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
