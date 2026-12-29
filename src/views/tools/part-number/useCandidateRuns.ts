import { t } from '@/composables/useLocale'
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { CandidateGroupKey } from '@/features/materials/candidate-display'
import type { MaterialService } from '@/features/materials/application-service'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { candidateReadFeedback } from './materialFeedback'
import type { RuleCategory as PartCategory } from '@/domain/part-number'
import { isDefaultChecked, type BusinessCandidateRow } from './panels/businessCandidateDisplay'
import { createCandidateGroupView, type CategoryRunKind, type UiRun } from './panels/ui-run'
import type { SelectionActions } from './selectionActions'

type CandidateRunPort = Pick<MaterialService, 'workspace' | 'application'> &
  Pick<SelectionActions, 'sessionView' | 'act'> & { getActiveRun(): UiRun | null }

/** Owns page-local projections and revision fences; the workspace still owns runs and candidates. */
export function useCandidateRuns({
  sessionView,
  workspace,
  application,
  act,
  getActiveRun
}: CandidateRunPort) {
  const { smartRun, smartParseRun, bomCandidateRun, categoryRuns, error, notice } = sessionView
  const checkRevision = ref(0)

  // ── 查询/候选视图 ──
  function candidateRowsOf(
    decisions: readonly BusinessDecision[],
    rowId: string,
    manualChecks: ReadonlyMap<string, boolean> = new Map(),
    defaultIdentity?: string
  ): BusinessCandidateRow[] {
    return decisions.map((decision) => {
      const row: BusinessCandidateRow = {
        decision,
        checked: false,
        recommendation: application.recommendationFor(rowId, decision)
      }
      row.checked =
        manualChecks.get(decision.fact.identity) ??
        (decision.fact.identity === defaultIdentity && isDefaultChecked(row))
      return row
    })
  }

  async function loadRun(
    rowId: string,
    offset = 0,
    limit = 20,
    previous?: UiRun,
    pages = previous?.groupView.pageByGroup
  ): Promise<UiRun> {
    const view = application.view(rowId)
    if (!view) throw new Error('row-pool-not-loaded')
    if (previous && previous.view.id !== view.id) throw new Error('session-view-superseded')
    const entry = workspace.current.rows.find((row) => row.id === rowId)?.entry
    const grouped = entry === 'form' || entry === 'text' || entry === 'smart'
    const groupView = previous
      ? {
          resetKey: previous.groupView.resetKey,
          pageByGroup: { ...previous.groupView.pageByGroup, ...pages },
          expanded: previous.groupView.expanded
        }
      : createCandidateGroupView()
    const manualChecks = previous?.manualChecks ?? new Map<string, boolean>()
    const display =
      grouped && view.availableCount
        ? await application.displayPage(
            rowId,
            Object.fromEntries(
              Object.entries(groupView.pageByGroup).map(([key, page]) => [key, page * 8])
            )
          )
        : null
    const defaultIdentity = view.availableCount
      ? await application.defaultIdentity(rowId)
      : undefined
    const groups = grouped
      ? (display?.groups ?? []).map((group) => ({
          key: group.key,
          label: group.label,
          count: group.count,
          offset: group.offset,
          rows: candidateRowsOf(group.decisions, rowId, manualChecks, defaultIdentity)
        }))
      : undefined
    const decisions =
      !grouped && view.availableCount ? await application.page(rowId, offset, limit) : []
    const opaqueOffset = previous?.opaqueOffset ?? 0
    const opaqueFacts = view.opaqueCount
      ? (previous?.opaqueFacts ?? (await application.opaquePage(rowId, opaqueOffset)))
      : []
    if (
      workspace.current.rows.find((row) => row.id === rowId)?.lastRun?.id !== view.id ||
      application.view(rowId)?.id !== view.id
    )
      throw new Error('session-view-superseded')
    const rows = groups
      ? groups.flatMap((group) => group.rows)
      : candidateRowsOf(decisions, rowId, manualChecks, defaultIdentity)
    return {
      rowId,
      view,
      rows,
      opaqueFacts,
      opaqueOffset,
      groups,
      offset,
      totalCount: view.totalCount,
      hasMore: !grouped && offset + rows.length < view.availableCount,
      hasPrevious: offset > 0,
      groupView,
      manualChecks,
      pageRevision: 0
    }
  }

  // 替换浅引用，使当前意图的资料、候选和分组分页都触发视图更新。
  function publishPage(run: UiRun, next: UiRun): void {
    if (run === smartRun.value) smartRun.value = next
    if (run === smartParseRun.value) smartParseRun.value = next
    if (run === bomCandidateRun.value) bomCandidateRun.value = next
    for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
      for (const kind of ['match', 'fuzzy', 'parse'] as const) {
        if (categoryRuns[category][kind] === run) categoryRuns[category][kind] = next
      }
    }
  }

  async function pageOpaque(offset: number): Promise<void> {
    const run = getActiveRun()
    if (!run) return
    const revision = ++run.pageRevision
    const feedback = candidateReadFeedback(error, run.view.id)
    try {
      const facts = await application.opaquePage(run.rowId, offset)
      if (getActiveRun() !== run || revision !== run.pageRevision) return
      feedback.succeeded()
      publishPage(run, { ...run, opaqueFacts: facts, opaqueOffset: offset })
    } catch (reason) {
      if (getActiveRun() === run && revision === run.pageRevision) {
        feedback.failed(reason)
      }
    }
  }
  function currentRun(run: UiRun): UiRun {
    if (workspace.current.rows.find((row) => row.id === run.rowId)?.lastRun?.id !== run.view.id)
      throw new Error('session-view-superseded')
    return run
  }
  function assertDisplayedRun(run: UiRun): void {
    currentRun(run)
    const displayed =
      run === smartRun.value ||
      run === smartParseRun.value ||
      run === bomCandidateRun.value ||
      (['resistor', 'mlcc', 'inductor'] as const).some((category) =>
        (['match', 'fuzzy', 'parse'] as const).some((kind) => categoryRuns[category][kind] === run)
      )
    if (!displayed) throw new Error('session-view-superseded')
  }
  function toggleCandidate(run: UiRun | null, row: BusinessCandidateRow): void {
    if (!run) return
    assertDisplayedRun(run)
    const identity = row.decision.fact.identity
    const current = run.rows.find((item) => item.decision.fact.identity === identity)
    if (!current) return
    const nextChecked = !current.checked
    run.manualChecks.set(identity, nextChecked)
    const mapRow = (item: BusinessCandidateRow): BusinessCandidateRow =>
      item.decision.fact.identity === identity ? { ...item, checked: nextChecked } : item
    const nextGroups = run.groups?.map((group) => ({
      ...group,
      rows: group.rows.map(mapRow)
    }))
    const nextRows = nextGroups ? nextGroups.flatMap((group) => group.rows) : run.rows.map(mapRow)
    publishPage(run, {
      ...run,
      rows: nextRows,
      groups: nextGroups
    })
    checkRevision.value++
  }
  async function pageRun(run: UiRun, offset: number): Promise<void> {
    const revision = ++run.pageRevision
    await act(async () => {
      const next = currentRun(await loadRun(run.rowId, Math.max(0, offset), 20, run))
      if (run.pageRevision !== revision) return
      publishPage(run, next)
    })
  }
  async function pageGroupRun(
    run: UiRun | null,
    key: CandidateGroupKey,
    page: number
  ): Promise<void> {
    if (!run || !run.groups) return
    assertDisplayedRun(run)
    const revision = ++run.pageRevision
    await act(async () => {
      const pages = { ...run.groupView.pageByGroup, [key]: page }
      const next = currentRun(await loadRun(run.rowId, 0, 20, run, pages))
      if (run.pageRevision !== revision) return
      publishPage(run, next)
    })
  }
  function pageCategory(category: PartCategory, kind: CategoryRunKind, direction: -1 | 1): void {
    const run = categoryRuns[category][kind]
    if (run) void pageRun(run, run.offset + direction * 20)
  }

  async function addCheckedRun(run: UiRun | null, rows: BusinessCandidateRow[]): Promise<void> {
    if (!run) return
    const choiceKey = JSON.stringify(
      [...run.manualChecks].sort(([left], [right]) => left.localeCompare(right))
    )
    const assertCurrent = () => {
      if (
        JSON.stringify(
          [...run.manualChecks].sort(([left], [right]) => left.localeCompare(right))
        ) !== choiceKey
      )
        throw new Error('session-checks-superseded')
      assertDisplayedRun(run)
    }
    await act(async (isCurrent) => {
      assertCurrent()
      const selected = new Map(
        rows.filter((row) => row.checked).map((row) => [row.decision.fact.identity, row])
      )
      const needed = new Set(
        [...run.manualChecks]
          .filter(([identity, checked]) => checked && !selected.has(identity))
          .map(([identity]) => identity)
      )
      // Only identities persist across pages. Resolve chosen decisions from this same Worker pool.
      for (let offset = 0; needed.size && offset < run.view.availableCount; offset += 20) {
        const decisions = await application.page(run.rowId, offset, 20)
        assertCurrent()
        for (const row of candidateRowsOf(decisions, run.rowId, run.manualChecks)) {
          if (needed.delete(row.decision.fact.identity))
            selected.set(row.decision.fact.identity, row)
        }
      }
      if (needed.size) throw new Error('selected-candidate-unavailable')
      if (!selected.size) {
        ElMessage.warning(t('materials.select-candidates-first'))
        return
      }
      for (const row of selected.values()) {
        assertCurrent()
        await application.addSelection(
          run.rowId,
          row.decision,
          '用户从候选表加入；保留来源、评分与资格',
          row.recommendation,
          assertCurrent
        )
      }
      if (!isCurrent()) return
      const count = String(selected.size)
      notice.value = () => t('materials.added-selection-count', { count })
    })
  }

  async function addOne(run: UiRun | null, row: BusinessCandidateRow): Promise<void> {
    if (!run) return
    await act(async (isCurrent) => {
      assertDisplayedRun(run)
      await application.addSelection(
        run.rowId,
        row.decision,
        '用户从候选表加入；保留来源、评分与资格',
        row.recommendation,
        () => assertDisplayedRun(run)
      )
      if (!isCurrent()) return
      const partNumber = row.decision.fact.entry.partNumber
      notice.value = () => t('materials.added') + partNumber
    })
  }

  return {
    checkRevision,
    candidateRowsOf,
    loadRun,
    currentRun,
    pageOpaque,
    toggleCandidate,
    pageRun,
    pageGroupRun,
    pageCategory,
    addCheckedRun,
    addOne
  }
}
