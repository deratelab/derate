<script setup lang="ts">
/**
 * 电子物料选型 —— 物料会话页面（恢复 437062ba 的布局与交互）。
 *
 * 唯一业务链：getMaterialService → MaterialApplication/WorkbenchSession → BusinessEngine/RuleCore；
 * 库内已核验事实只来自 Rust 存储。已退役的 parser/module/evaluator 和旧目录公开同步不恢复。
 *
 * 页面只持有展示草稿/当前结果视图；选型集合唯一 owner 是 WorkbenchSession。
 */
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { DEFAULT_TOOL_ROUTE } from '@/router/registry'
import { useRoute, useRouter } from 'vue-router'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useSelectionQueries } from './useSelectionQueries'
import { useBomSelection } from './useBomSelection'
import { useSelectionHandoff } from './useSelectionHandoff'
import SmartSelectionPanel from './panels/SmartSelectionPanel.vue'
import CategorySelectionPanel from './panels/CategorySelectionPanel.vue'
import BomMatchPanel from './panels/BomMatchPanel.vue'
import CandidateDetails from './panels/CandidateDetails.vue'
import SelectionResultPanel from './panels/SelectionResultPanel.vue'
import DisplaySettingsStatus from './panels/DisplaySettingsStatus.vue'
import FeedbackDialog from '@/components/FeedbackDialog.vue'
import { writeTextToClipboard } from '@/utils/clipboard'
import type { FeedbackContext } from '@/utils/feedback'
import type { BusinessCandidateRow } from './panels/businessCandidateDisplay'
import { isDefaultChecked } from './panels/businessCandidateDisplay'
import { createCandidateGroupView, hasCheckedCandidates } from './panels/ui-run'
import type { CategoryRunKind, UiRun } from './panels/ui-run'
import type { CandidateGroupKey } from '@/features/materials/candidate-display'
import {
  decodeMaterialWorkspaceRoute,
  encodeMaterialWorkspaceQuery,
  projectMaterialWorkspaceMode,
  sameMaterialWorkspaceRoute,
  type MaterialMainMode,
  type MaterialWorkspaceTarget,
  type PassiveWorkspaceCategory
} from './materialWorkspaceNavigation'
import {
  materialSessionView,
  syncMaterialSessionView,
  type SmartParseScope,
  type SmartQueryIntent
} from './sessionView'
import type { CatalogApplicationDetails } from '@/features/materials/material-application'
import { getMaterialService } from '@/features/materials/application-service'
import { getCatalogApplication, type CatalogApplicationState } from '@/data/catalog/application'
import { formatCatalogUserError, isCatalogErrorMessage } from '@/data/catalog/read'
import { saveBusinessExport } from '@/features/materials/native'
import { businessSelectionOutput } from '@/features/materials/selection-output'
import type { BusinessDecision, BusinessFact } from '@/data/part-number/candidate-evaluation'
import { formatSpreadsheetError } from '@/features/materials/files/format'
import type { RuleCategory as PartCategory } from '@/data/part-number/types'
import { PART_CATEGORY_LABELS } from '@/data/part-number/category-labels'
import { canonicalManufacturerName } from '@/data/part-number/manufacturer-policy'
import { buildEntrySummary } from '@/utils/part-summary'
import { useDesktopSettingsStoreWithOut } from '@/stores/desktopSettings'
import type { SelectionColumnKey } from '../../../data/part-number/selection-columns'

defineOptions({ name: 'PartSelectionTool' })

const service = getMaterialService()
const { workspace, application, files } = service

const feedbackVisible = ref(false)
const feedbackTitle = ref('反馈缺失规格')
const feedbackContext = ref<FeedbackContext>({ workspace: 'part-selection' })
const feedbackInitialDescription = ref('')
const srStatus = ref('')

function feedbackCatalogState() {
  const state = catalogState.value.summary?.state
  if (state === 'records' || state === 'no-verified' || state === 'no-active') return state
  return 'unknown'
}

function openMissingSpecFeedback(options: {
  mode: 'smart' | 'spec_form' | 'fuzzy'
  category?: string | null
  submittedText?: string
  candidateCount?: number
}): void {
  const category = options.category || 'unknown'
  const categoryLabel =
    category === 'resistor' || category === 'mlcc' || category === 'inductor'
      ? PART_CATEGORY_LABELS[category]
      : category === 'unknown'
        ? '未识别品类'
        : category
  const modeLabel =
    options.mode === 'smart'
      ? '智能选型'
      : options.mode === 'spec_form'
        ? '规格匹配'
        : '模糊搜索'
  const submittedLine = options.submittedText?.trim()
    ? `查询条件：${options.submittedText.trim()}\n`
    : ''
  feedbackTitle.value = '反馈缺失规格'
  feedbackContext.value = {
    workspace: 'part-selection',
    category,
    mode: options.mode,
    candidate_count: options.candidateCount ?? 0,
    catalog_state: feedbackCatalogState()
  }
  feedbackInitialDescription.value =
    `场景：${categoryLabel} · ${modeLabel}（返回 ${options.candidateCount ?? 0} 条候选）\n` +
    submittedLine +
    '补充说明（可删改）：请说明期望匹配的封装、参数或厂商系列。'
  feedbackVisible.value = true
}
const route = useRoute()
const router = useRouter()
const settingsStore = useDesktopSettingsStoreWithOut()

const sessionView = materialSessionView(workspace)
const {
  document,
  workspaceLoaded,
  error,
  notice,
  status,
  activeActions,
  visitedPages,
  specCategory,
  smartMode,
  forms,
  categoryRuns,
  categorySubmitted,
  categoryErrors,
  smartRun,
  smartSubmitted,
  smartError,
  smartParseRun,
  smartParseSubmitted,
  smartParseError,
  categoryDrafts,
  bomDraft,
  bomCandidateRun,
  bomCandidateRowId,
  bomError,
  bomNotice
} = sessionView
const busy = computed(() => activeActions.value > 0)
const actions = { sessionView, application, busy, act, loadRun, currentRun }
const {
  activeSmartDraft, activeSmartRecentQueries, resetCategoryForm, replaceCategoryForm,
  applyCategorySpecExample, runCategorySpecRecent, enterCategory, submitCategoryForm, submitActiveSmart
} = useSelectionQueries(actions, navigate, srStatus)

const {
  bomRows, bomOptionsView, batchBom, importBomFile, importBomToken, importSelectionImport,
  runBomRow, openBomCandidates, closeBomCandidates, autoBomRow, autoBomSelected,
  applyBomCandidate, manualApplyBom
} = useBomSelection(actions, { workspace, files, candidateRowsOf })

const {
  activeLinkageSession, consumeCalculatorHandoffIfPending,
  handleReturnToCalculator, handleDismissLinkage, handleBringBackCandidate
} = useSelectionHandoff({ forms, specCategory, replaceCategoryForm, navigate, submitCategoryForm, router })


const workspaceRoute = computed(() => decodeMaterialWorkspaceRoute(route.query))
const projectedMode = computed(() => projectMaterialWorkspaceMode(workspaceRoute.value))
const mainMode = computed<MaterialMainMode>(() => projectedMode.value.mainMode)
const activeSpecCategory = computed<PassiveWorkspaceCategory>(
  () => projectedMode.value.specCategory ?? specCategory.value
)

const activeSmartRun = computed<UiRun | null>(() => {
  if (smartMode.intent === 'auto') return smartRun.value
  if (smartMode.intent === 'fuzzy') return categoryRuns[smartMode.fuzzyCategory].fuzzy ?? null
  return smartMode.parseCategory === 'auto'
    ? smartParseRun.value
    : (categoryRuns[smartMode.parseCategory].parse ?? null)
})

const activeSmartSubmitted = computed(() => {
  if (smartMode.intent === 'auto') return smartSubmitted.value
  if (smartMode.intent === 'fuzzy') return categorySubmitted[smartMode.fuzzyCategory].fuzzy ?? ''
  return smartMode.parseCategory === 'auto'
    ? smartParseSubmitted.value
    : (categorySubmitted[smartMode.parseCategory].parse ?? '')
})

const activeSmartRawError = computed(() => {
  if (smartMode.intent === 'auto') return smartError.value
  if (smartMode.intent === 'fuzzy') return categoryErrors[smartMode.fuzzyCategory].fuzzy
  return smartMode.parseCategory === 'auto'
    ? smartParseError.value
    : categoryErrors[smartMode.parseCategory].parse
})

const activeSmartCategory = computed(() => {
  if (smartMode.intent === 'auto') return smartRun.value?.view.request?.category ?? null
  if (smartMode.intent === 'fuzzy') return smartMode.fuzzyCategory
  if (smartMode.parseCategory === 'auto') return smartParseRun.value?.view.request?.category ?? null
  return smartMode.parseCategory
})

const checkRevision = ref(0)
const activeSmartHasChecked = computed(() => {
  void checkRevision.value
  return hasCheckedCandidates(activeSmartRun.value)
})

const activeSpecRun = computed<UiRun | null>(() => categoryRuns[activeSpecCategory.value].match ?? null)
const activeSpecSubmitted = computed(() => categorySubmitted[activeSpecCategory.value].match ?? '')
const activeSpecRawError = computed(() => categoryErrors[activeSpecCategory.value].match)

const resultDrawerVisible = ref(false)
const resultColumnKeys = computed<SelectionColumnKey[]>(() => [...document.value.settings.columns])
const selectionCount = computed(() => document.value.rows.filter((row) => row.selection).length)
const currentUiRun = computed<UiRun | null>(() => {
  if (mainMode.value === 'smart') return activeSmartRun.value
  if (mainMode.value === 'spec') return activeSpecRun.value
  return bomCandidateRun.value
})
const currentRowId = computed(() => currentUiRun.value?.rowId ?? '')
const recommendationChanged = computed(() => {
  const captured = application.recommendationRevision(currentRowId.value)
  return captured !== null && captured !== settingsStore.recommendationRevision
})

// ── 只读候选详情（page-scoped 展示状态） ──
const detailRow = shallowRef<BusinessCandidateRow | null>(null)
const detailOpaque = shallowRef<BusinessFact | null>(null)
const detailOpen = computed(() => detailRow.value !== null || detailOpaque.value !== null)
const detailWide = ref(false)
const detailDrawerOpen = ref(false)
let detailMediaQuery: MediaQueryList | null = null
let detailMediaHandler: ((event: MediaQueryListEvent) => void) | null = null
let detailUserClosing = false

const detailCatalog = shallowRef<CatalogApplicationDetails | null>(null)
const detailCatalogLoading = ref(false)
const detailCatalogError = ref('')
let detailCatalogRevision = 0
let detailSourceRowId = ''
async function loadDetailCatalog(offset = 0): Promise<void> {
  const candidate = detailRow.value?.decision.fact ?? detailOpaque.value
  if (!candidate || !detailSourceRowId) return
  const revision = ++detailCatalogRevision
  const rowId = detailSourceRowId
  const identity = candidate.identity
  detailCatalogLoading.value = true
  detailCatalogError.value = ''
  try {
    const page = await application.catalogDetails(rowId, identity, offset)
    if (
      revision !== detailCatalogRevision ||
      (detailRow.value?.decision.fact ?? detailOpaque.value) !== candidate ||
      detailSourceRowId !== rowId
    )
      return
    detailCatalog.value = page
    const source = catalogState.value.summary?.state
    if (offset === 0 && !page.catalogIdentityCount && (source === 'no-active' || source === 'no-verified')) {
      ElMessage.info({ message: '当前库暂无已核验记录，仍可查看规则依据。', customClass: 'wb-message' })
    }
  } catch (reason) {
    if (revision === detailCatalogRevision) {
      detailCatalog.value = null
      detailCatalogError.value = formatCatalogUserError(reason)
    }
  } finally {
    if (revision === detailCatalogRevision) detailCatalogLoading.value = false
  }
}
function openDetail(row: BusinessCandidateRow): void {
  detailCatalog.value = null
  detailOpaque.value = null
  detailSourceRowId = currentRowId.value
  detailRow.value = row
  void loadDetailCatalog()
  detailDrawerOpen.value = !detailWide.value
}
function openOpaqueDetail(fact: BusinessFact): void {
  closeDetail()
  detailSourceRowId = currentRowId.value
  detailOpaque.value = fact
  detailDrawerOpen.value = !detailWide.value
  void loadDetailCatalog()
}
function closeDetail(): void {
  detailCatalogRevision++
  detailSourceRowId = ''
  detailCatalog.value = null
  detailCatalogLoading.value = false
  detailCatalogError.value = ''
  detailRow.value = null
  detailOpaque.value = null
  detailDrawerOpen.value = false
}
function syncDetailWide(wide: boolean): void {
  detailWide.value = wide
  detailDrawerOpen.value = detailOpen.value && !wide
}
function onDetailDrawerBeforeClose(done: () => void): void {
  detailUserClosing = true
  done()
}
function onDetailDrawerChange(open: boolean): void {
  if (open) {
    detailUserClosing = false
    return
  }
  if (detailUserClosing) {
    detailUserClosing = false
    closeDetail()
  }
}

// Catalog tasks and reads belong to the application, including while this page is unmounted.
const catalog = getCatalogApplication()
const catalogState = shallowRef<CatalogApplicationState>(catalog.state)
const catalogRecoveryRequired = computed(() => catalogState.value.summary?.state === 'recovery-required')
const catalogUnavailable = computed(() => catalogState.value.summary?.state === 'unavailable')
const catalogHealthReason = computed(() => formatCatalogUserError(catalogState.value.error))
const catalogActionError = computed(() =>
  catalogState.value.factsState === 'failed' && catalogState.value.error
    ? formatCatalogUserError(catalogState.value.error)
    : ''
)
const hasCatalogAlert = computed(
  () => catalogRecoveryRequired.value || catalogUnavailable.value || Boolean(catalogActionError.value)
)
function displayActionError(raw: string): string {
  if (!isCatalogErrorMessage(raw)) return formatSpreadsheetError(raw)
  const message = formatCatalogUserError(raw)
  return hasCatalogAlert.value && message === catalogHealthReason.value ? '' : message
}
const displayError = computed(() => displayActionError(error.value))
const workspaceStatus = computed(() =>
  workspaceLoaded.value && mainMode.value === 'bom' ? 'BOM 输入 ' + bomRows.value.length + ' 行' : ''
)
let stopSession: (() => void) | undefined
let stop: UnlistenFn | undefined
let stopCatalog: (() => void) | undefined
function refresh(): void {
  document.value = workspace.current
  workspaceLoaded.value = true
  status.value = '当前会话'
}
async function act(
  action: (isCurrent: () => boolean, isSessionCurrent: () => boolean) => Promise<void>,
  onError?: (reason: string) => void,
  channel: 'global' | 'bom' = 'global'
): Promise<void> {
  const revision = ++sessionView.feedbackRevision
  const generation = workspace.generationToken
  const isCurrent = () => revision === sessionView.feedbackRevision && generation === workspace.generationToken
  error.value = ''
  notice.value = ''
  if (channel === 'bom') { bomError.value = ''; bomNotice.value = '' }
  activeActions.value++
  try {
    workspaceLoaded.value = true
    await action(isCurrent, () => generation === workspace.generationToken)
  } catch (reason) {
    const text = String(reason)
    if (isCurrent()) {
      if (onError) onError(text)
      else error.value = text
    }
    if (text.includes('catalog-recovery-required')) {
      catalog.requireRecovery(text)
      await catalog.loadFacts(true).catch(() => {})
    }
  } finally {
    refresh()
    activeActions.value--
  }
}
// ── 查询/候选视图 ──
function candidateRowsOf(
  decisions: readonly BusinessDecision[],
  rowId: string,
  manualChecks: ReadonlyMap<string, boolean> = new Map(),
  allowDefault = true
): BusinessCandidateRow[] {
  return decisions.map((decision) => {
    const row: BusinessCandidateRow = {
      decision,
      checked: false,
      recommendation: application.recommendationFor(rowId, decision)
    }
    row.checked =
      manualChecks.get(decision.fact.identity) ?? (allowDefault && isDefaultChecked(row))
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
  const groups = grouped
    ? (display?.groups ?? []).map((group, index) => ({
        key: group.key,
        label: group.label,
        count: group.count,
        offset: group.offset,
        // Only the primary default group inherits default checks; preloading other pages is not user intent.
        rows: candidateRowsOf(group.decisions, rowId, manualChecks, index === 0)
      }))
    : undefined
  const decisions =
    !grouped && view.availableCount ? await application.page(rowId, offset, limit) : []
  const opaqueOffset = previous?.opaqueOffset ?? 0
  const opaqueFacts = view.opaqueCount ? await application.opaquePage(rowId, opaqueOffset) : []
  if (
    workspace.current.rows.find((row) => row.id === rowId)?.lastRun?.id !== view.id ||
    application.view(rowId)?.id !== view.id
  )
    throw new Error('session-view-superseded')
  const rows = groups
    ? groups.flatMap((group) => group.rows)
    : candidateRowsOf(decisions, rowId, manualChecks)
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
  const run = currentUiRun.value
  if (!run) return
  const revision = ++run.pageRevision
  try {
    const facts = await application.opaquePage(run.rowId, offset)
    if (currentUiRun.value !== run || revision !== run.pageRevision) return
    publishPage(run, { ...run, opaqueFacts: facts, opaqueOffset: offset })
  } catch (reason) {
    if (currentUiRun.value === run && revision === run.pageRevision) {
      error.value = formatCatalogUserError(reason)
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

function openSmartMissingSpecFeedback(): void {
  if (smartMode.intent === 'parse') return
  if (smartMode.intent === 'fuzzy') {
    openMissingSpecFeedback({
      mode: 'fuzzy',
      category: smartMode.fuzzyCategory,
      submittedText: activeSmartSubmitted.value,
      candidateCount: activeSmartRun.value?.totalCount ?? 0
    })
    return
  }
  openMissingSpecFeedback({
    mode: 'smart',
    category: smartRun.value?.view.request?.category ?? null,
    submittedText: smartSubmitted.value,
    candidateCount: smartRun.value?.totalCount ?? 0
  })
}

async function addCheckedRun(run: UiRun | null, rows: BusinessCandidateRow[]): Promise<void> {
  if (!run) return
  const choiceKey = JSON.stringify(
    [...run.manualChecks].sort(([left], [right]) => left.localeCompare(right))
  )
  const assertCurrent = () => {
    if (
      JSON.stringify([...run.manualChecks].sort(([left], [right]) => left.localeCompare(right))) !==
      choiceKey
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
        if (needed.delete(row.decision.fact.identity)) selected.set(row.decision.fact.identity, row)
      }
    }
    if (needed.size) throw new Error('selected-candidate-unavailable')
    if (!selected.size) {
      ElMessage.warning({ message: '请先勾选候选', customClass: 'wb-message' })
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
    notice.value = '已加入 ' + selected.size + ' 条选型结果'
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
    notice.value = '已加入 ' + row.decision.fact.entry.partNumber
  })
}

async function addBomCandidate(row: BusinessCandidateRow): Promise<void> {
  await addOne(bomCandidateRun.value, row)
}

// ── 选型集合（WorkbenchSession 唯一 owner） ──
async function updateColumns(value: SelectionColumnKey[]): Promise<void> {
  await act(async () => {
    settingsStore.applySelectionColumns(value)
  })
}
async function confirmSelection(rowId: string): Promise<void> {
  await act(async (isCurrent) => {
    await application.applyStoredVerifiedSelection(rowId)
    if (!isCurrent()) return
    notice.value = '已采用库内已核验记录并保留来源快照'
  })
}
async function removeSelection(rowId: string): Promise<void> {
  await act(async (isCurrent) => {
    await application.removeSelection(rowId)
    if (!isCurrent()) return
    notice.value = '已退出当前活动选型；原始查询/来源行与确认历史保留'
  })
}
async function clearSelections(): Promise<void> {
  await act(async (isCurrent) => {
    const result = await application.clearSelections()
    if (!isCurrent()) return
    notice.value = `已清空当前活动选型 ${result.removed} 条${
      result.retained ? `；${result.retained} 条已核验选用记录保留在历史` : ''
    }`
  })
}
async function exportSelection(format: 'csv' | 'xlsx'): Promise<void> {
  await act(
    async (isCurrent, isSessionCurrent) => {
      const matrix = businessSelectionOutput(document.value)
      const result = await files.export(matrix.headers, matrix.rows, format)
      if (!isSessionCurrent()) return
      const saved = await saveBusinessExport(`选型清单.${format}`, result.bytes)
      if (!isCurrent()) return
      notice.value = saved ? `已导出 ${format}` : '已取消导出'
      if (saved && result.diagnostics.length) notice.value += '；' + result.diagnostics.join('；')
    },
    (reason) => {
      error.value = reason
    }
  )
}
async function copySelection(): Promise<void> {
  await act(
    async (isCurrent, isSessionCurrent) => {
      const matrix = businessSelectionOutput(document.value)
      if (!matrix.rows.length) return
      const result = await files.export(matrix.headers, matrix.rows, 'tsv')
      if (!isSessionCurrent()) return
      const text = new TextDecoder().decode(result.bytes).replace(/^\uFEFF/, '')
      const outcome = await writeTextToClipboard(text)
      if (!isCurrent()) return
      if (!outcome.ok) throw new Error(`复制失败：${outcome.reason}`)
      notice.value = `已复制 ${matrix.rows.length} 条选型结果到剪贴板`
      if (result.diagnostics.length) notice.value += '；' + result.diagnostics.join('；')
    },
    (reason) => {
      error.value = reason
    }
  )
}

// ── 路由导航（纯 query，三主模式投影） ──

watch(
  projectedMode,
  (mode) => {
    visitedPages.value[mode.mainMode] = true
    if (mode.specCategory) {
      specCategory.value = mode.specCategory
    }
    if (mode.smartParseCategory) {
      smartMode.intent = 'parse'
      smartMode.parseCategory = mode.smartParseCategory
    } else if (
      mode.mainMode === 'smart' &&
      (route.query.fn !== undefined || (route.query.view !== undefined && route.query.view !== 'smart'))
    ) {
      // 无效的显式入口不能继承上一条专业解析；普通工作区往返仍保留当前意图。
      smartMode.intent = 'auto'
    }
  },
  { immediate: true }
)
async function navigate(target: MaterialWorkspaceTarget): Promise<void> {
  if (sameMaterialWorkspaceRoute(workspaceRoute.value, target)) return
  await router.replace({ query: encodeMaterialWorkspaceQuery(route.query, target) })
}
function navigateToMainMode(mode: MaterialMainMode): void {
  if (mainMode.value === mode) return
  if (mode === 'smart') {
    void navigate({ view: 'smart', action: 'auto' })
  } else if (mode === 'spec') {
    void navigate({ view: specCategory.value, action: 'match' })
  } else {
    void navigate({ view: 'bom', action: 'bom' })
  }
}
function selectSpecCategory(category: PassiveWorkspaceCategory): void {
  specCategory.value = category
  void navigate({ view: category, action: 'match' })
}
function setSmartIntent(intent: SmartQueryIntent): void {
  smartMode.intent = intent
  if (workspaceRoute.value.action === 'parse' && intent !== 'parse') {
    void navigate({ view: 'smart', action: 'auto' })
  }
}
function setSmartFuzzyCategory(category: PassiveWorkspaceCategory): void {
  smartMode.fuzzyCategory = category
  if (workspaceRoute.value.action === 'parse') {
    void navigate({ view: 'smart', action: 'auto' })
  }
}
function setSmartParseCategory(category: SmartParseScope): void {
  smartMode.parseCategory = category
  if (workspaceRoute.value.action === 'parse') {
    if (category === 'auto') void navigate({ view: 'smart', action: 'auto' })
    else void navigate({ view: category, action: 'parse' })
  }
}
let mounted = false
onMounted(() => {
  mounted = true
  refresh()
  void consumeCalculatorHandoffIfPending()
  stopCatalog = catalog.subscribe((state) => {
    catalogState.value = state
  })
  void catalog.loadFacts().catch(() => {})
  stopSession = workspace.subscribe(() => syncMaterialSessionView(sessionView, workspace))
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    detailMediaQuery = window.matchMedia('(min-width: 1281px)')
    detailMediaHandler = (event) => syncDetailWide(event.matches)
    syncDetailWide(detailMediaQuery.matches)
    detailMediaQuery.addEventListener?.('change', detailMediaHandler)
  } else {
    syncDetailWide(true)
  }

  const listenerRevision = sessionView.feedbackRevision
  void (async () => {
    // File grants and drop events remain available even if Catalog cannot be loaded.
    const unlisten = await listen<{ token?: string; error?: string }>(
      'material-file-drop',
      (event) => {
        if (!mounted) return
        if (event.payload.error) {
          sessionView.feedbackRevision++
          bomError.value = ''
          bomNotice.value = ''
          notice.value = ''
          error.value = event.payload.error
        }
        else if (event.payload.token) {
          if (route.path === DEFAULT_TOOL_ROUTE) navigateToMainMode('bom')
          void importBomToken(event.payload.token)
        }
      }
    )
    if (!mounted) {
      unlisten()
      return
    }
    stop = unlisten
  })().catch((reason) => {
    if (mounted && listenerRevision === sessionView.feedbackRevision) error.value = String(reason)
  })
})

onUnmounted(() => {
  mounted = false
  closeDetail()
  stopSession?.()
  stop?.()
  stopCatalog?.()
  stopCatalog = undefined
  if (detailMediaQuery && detailMediaHandler)
    detailMediaQuery.removeEventListener?.('change', detailMediaHandler)
  detailMediaQuery = null
  detailMediaHandler = null
})
</script>

<template>
  <div class="part-selection">
    <div class="ps-header">
      <div class="ps-header-main">
        <h2>电子物料选型</h2>
        <p v-if="workspaceStatus" class="catalog-source" data-testid="catalog-source-status">
          <template v-if="workspaceStatus">{{ workspaceStatus }}</template>
        </p>
      </div>
      <el-tooltip content="选型结果" placement="left">
        <button
          type="button"
          class="ps-drawer-toggle"
          data-testid="selection-drawer-toggle"
          aria-label="打开选型结果"
          aria-haspopup="dialog"
          :disabled="!selectionCount"
          @click="resultDrawerVisible = true"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <rect x="2" y="3" width="16" height="14" rx="2" />
            <path d="M12 3v14" />
          </svg>
          <span v-if="selectionCount" data-testid="selection-drawer-count">{{ selectionCount }}</span>
        </button>
      </el-tooltip>
    </div>

    <div class="ps-feedback">
      <p v-if="catalogRecoveryRequired" class="ps-feedback-danger" role="alert" data-testid="catalog-health-warning">
        元器件库需要恢复<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template>。
        当前会话与已有选型保留，本地规则仍可使用。
      </p>
      <p v-else-if="catalogUnavailable" class="ps-feedback-warning" role="status" data-testid="catalog-health-warning">
        元器件库当前不可用<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template>。
        本地规则仍可使用。
      </p>
      <p v-else-if="catalogActionError" class="ps-feedback-danger" role="alert" data-testid="catalog-error">
        {{ catalogActionError }}；规则能力与既有结果保留
      </p>
      <p v-if="displayError && !resultDrawerVisible" class="ps-feedback-danger" role="alert">{{ displayError }}</p>
      <DisplaySettingsStatus />
      <p v-if="recommendationChanged" class="ps-feedback-warning" role="status" data-testid="recommendation-changed">
        自动推荐偏好已变化；当前结果按提交时的偏好展示，重新查询可采用新偏好，人工选择仍可使用。
      </p>
    </div>

    <p
      v-if="!resultDrawerVisible && (srStatus || notice)"
      class="sr-only"
      role="status"
      aria-live="polite"
      data-testid="selection-live-status"
    >
      {{ srStatus || notice }}
    </p>

    <div
      v-if="activeLinkageSession"
      class="ps-linkage-banner"
      role="region"
      aria-label="计算器联动来源"
      data-testid="calculator-linkage-banner"
    >
      <div class="ps-linkage-info">
        <div class="ps-linkage-title">
          <strong>计算器联动</strong>
          <span>来自「{{ activeLinkageSession.calculatorName }} · {{ activeLinkageSession.slotLabel }}」</span>
        </div>
        <p class="ps-linkage-note">{{ activeLinkageSession.summaryNote }}</p>
        <p v-if="activeLinkageSession.advisoryNote" class="ps-linkage-advisory">
          {{ activeLinkageSession.advisoryNote }}
        </p>
      </div>
      <div class="ps-linkage-actions">
        <el-button
          size="small"
          type="primary"
          plain
          data-testid="linkage-return-calculator"
          @click="handleReturnToCalculator"
        >
          返回原计算器
        </el-button>
        <el-button
          size="small"
          text
          data-testid="linkage-dismiss"
          @click="handleDismissLinkage"
        >
          结束联动
        </el-button>
      </div>
    </div>

    <nav class="ps-workspace-nav" role="tablist" aria-label="物料选型入口">
      <button
        type="button"
        role="tab"
        data-testid="material-tab-smart"
        :aria-selected="mainMode === 'smart'"
        @click="navigateToMainMode('smart')"
      >
        智能选型
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-spec"
        :aria-selected="mainMode === 'spec'"
        @click="navigateToMainMode('spec')"
      >
        规格匹配
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-bom"
        :aria-selected="mainMode === 'bom'"
        @click="navigateToMainMode('bom')"
      >
        BOM 批量匹配
      </button>
    </nav>

    <div class="ps-body" :class="{ 'ps-body--with-details': detailOpen && detailWide }">
      <div class="ps-main">
        <section
          v-if="currentUiRun?.view.opaqueCount"
          class="ps-opaque"
          data-testid="opaque-catalog-results"
        >
          <div class="ps-opaque-head">
            <h3>库内已核验资料（仅展示身份与证据）· {{ currentUiRun.view.opaqueCount }} 条</h3>
            <p>该品类仅展示身份、核心参数与原厂证据，不参与参数推荐或自动应用。</p>
          </div>
          <div class="ps-opaque-list">
            <div
              v-for="fact in currentUiRun.opaqueFacts"
              :key="fact.identity"
              class="ps-opaque-item"
              data-testid="opaque-catalog-item"
            >
              <div class="ps-opaque-main">
                <div class="ps-opaque-identity">
                  <span class="ps-opaque-mpn">{{ fact.entry.partNumber }}</span>
                  <el-tag size="small" type="info">
                    {{ PART_CATEGORY_LABELS[fact.entry.category] }}
                  </el-tag>
                  <span class="ps-opaque-mfr">
                    {{ canonicalManufacturerName(fact.entry.manufacturer, fact.entry.category) }}
                  </span>
                </div>
                <div
                  v-if="buildEntrySummary(fact.entry)"
                  class="ps-opaque-summary"
                  data-testid="opaque-summary"
                >
                  {{ buildEntrySummary(fact.entry) }}
                </div>
              </div>
              <el-button
                size="small"
                type="primary"
                link
                data-testid="opaque-detail-btn"
                @click="openOpaqueDetail(fact)"
                >查看只读资料</el-button
              >
            </div>
          </div>
          <div v-if="currentUiRun.view.opaqueCount > 20" class="ps-opaque-paging">
            <el-button
              size="small"
              :disabled="!currentUiRun.opaqueOffset"
              @click="pageOpaque(Math.max(0, (currentUiRun!.opaqueOffset ?? 0) - 20))"
              >上一页参考资料</el-button
            >
            <el-button
              size="small"
              :disabled="
                (currentUiRun.opaqueOffset ?? 0) + (currentUiRun.opaqueFacts?.length ?? 0) >=
                currentUiRun.view.opaqueCount
              "
              @click="pageOpaque((currentUiRun!.opaqueOffset ?? 0) + 20)"
              >下一页参考资料</el-button
            >
          </div>
        </section>
        <section
          v-if="visitedPages.smart"
          v-show="mainMode === 'smart'"
          data-testid="material-view-smart"
        >
          <SmartSelectionPanel
            v-model:draft="activeSmartDraft"
            :intent="smartMode.intent"
            :fuzzy-category="smartMode.fuzzyCategory"
            :parse-category="smartMode.parseCategory"
            :recent-queries="activeSmartRecentQueries"
            :group-view="activeSmartRun?.groupView"
            :groups="activeSmartRun?.groups"
            :run="activeSmartRun?.view ?? null"
            :submitted="activeSmartSubmitted"
            :rows="activeSmartRun?.rows ?? []"
            :has-checked="activeSmartHasChecked"
            :category="activeSmartCategory"
            :total-count="activeSmartRun?.totalCount ?? undefined"
            :page-offset="activeSmartRun?.offset ?? 0"
            :has-more="activeSmartRun?.hasMore ?? false"
            :has-previous="activeSmartRun?.hasPrevious ?? false"
            :busy="busy"
            :error="displayActionError(activeSmartRawError)"
            :catalog-degraded="hasCatalogAlert"
            @update:intent="setSmartIntent"
            @update:fuzzy-category="setSmartFuzzyCategory"
            @update:parse-category="setSmartParseCategory"
            @submit="submitActiveSmart"
            @run-example="(text) => submitActiveSmart(text, { skipRecent: true })"
            @add="addOne(activeSmartRun, $event)"
            @add-checked="addCheckedRun(activeSmartRun, $event)"
            @toggle="toggleCandidate(activeSmartRun, $event)"
            @detail="openDetail"
            @next-page="activeSmartRun && pageRun(activeSmartRun, activeSmartRun.offset + 20)"
            @previous-page="activeSmartRun && pageRun(activeSmartRun, activeSmartRun.offset - 20)"
            @group-page="(key, page) => pageGroupRun(activeSmartRun, key, page)"
            @enter-category="enterCategory"
            @feedback-missing-spec="openSmartMissingSpecFeedback"
          />
        </section>

        <section
          v-if="visitedPages.spec"
          v-show="mainMode === 'spec'"
          data-testid="material-view-spec"
          :data-category="activeSpecCategory"
        >
          <CategorySelectionPanel
            :category="activeSpecCategory"
            :form="forms[activeSpecCategory]"
            :run="activeSpecRun"
            :submitted="activeSpecSubmitted"
            :recent-queries="categoryDrafts[activeSpecCategory].recentQueries"
            :allow-bring-back="activeLinkageSession?.category === activeSpecCategory"
            :busy="busy"
            :error="displayActionError(activeSpecRawError)"
            :catalog-degraded="hasCatalogAlert"
            @select-category="selectSpecCategory"
            @field="(key, value) => (forms[activeSpecCategory][key] = value)"
            @reset-form="resetCategoryForm(activeSpecCategory)"
            @apply-spec-example="applyCategorySpecExample(activeSpecCategory, $event)"
            @run-recent-spec="runCategorySpecRecent(activeSpecCategory, $event)"
            @submit-form="submitCategoryForm(activeSpecCategory)"
            @add="addOne(activeSpecRun, $event)"
            @add-checked="addCheckedRun(activeSpecRun, $event)"
            @toggle="toggleCandidate(activeSpecRun, $event)"
            @next-page="pageCategory(activeSpecCategory, 'match', 1)"
            @previous-page="pageCategory(activeSpecCategory, 'match', -1)"
            @group-page="(key, page) => pageGroupRun(activeSpecRun, key, page)"
            @detail="openDetail"
            @bring-back="handleBringBackCandidate"
            @feedback-missing-spec="
              openMissingSpecFeedback({
                mode: 'spec_form',
                category: activeSpecCategory,
                submittedText: activeSpecSubmitted,
                candidateCount: activeSpecRun?.totalCount ?? 0
              })
            "
          />
        </section>

        <section
          v-if="visitedPages.bom"
          v-show="mainMode === 'bom'"
          data-testid="material-view-bom"
        >
          <BomMatchPanel
            :draft="bomDraft"
            :rows="bomRows"
            :candidate-run="bomCandidateRun"
            :candidate-row-id="bomCandidateRowId"
            :candidate-options="bomOptionsView"
            :busy="busy"
            :error="displayActionError(bomError)"
            :notice="bomNotice"
            @batch-match="batchBom"
            @import-file="importBomFile"
            @import-selection="importSelectionImport"
            @run-row="runBomRow"
            @auto-row="autoBomRow"
            @auto-selected="autoBomSelected"
            @open-candidates="openBomCandidates"
            @manual-apply="manualApplyBom"
            @apply-candidate="applyBomCandidate"
            @add="addBomCandidate"
            @detail="openDetail"
            @close-candidates="closeBomCandidates"
            @toggle="toggleCandidate(bomCandidateRun, $event)"
            @next-page="bomCandidateRun && pageRun(bomCandidateRun, bomCandidateRun.offset + 20)"
            @previous-page="
              bomCandidateRun && pageRun(bomCandidateRun, bomCandidateRun.offset - 20)
            "
          />
        </section>
      </div>

      <aside
        v-if="detailOpen && detailWide"
        class="ps-details"
        data-testid="details-aside"
        aria-label="候选详情"
      >
        <div class="ps-details-header">
          <span class="ps-details-title">候选详情</span>
          <el-button size="small" text aria-label="关闭详情" @click="closeDetail">关闭</el-button>
        </div>
        <div class="ps-details-body">
          <CandidateDetails
            :catalog-details="detailCatalog"
            :catalog-loading="detailCatalogLoading"
            :catalog-error="detailCatalogError"
            @catalog-page="loadDetailCatalog"
            :decision="detailRow?.decision ?? null"
            :recommendation="detailRow?.recommendation ?? null"
          />
        </div>
      </aside>
    </div>

    <el-drawer
      v-model="resultDrawerVisible"
      class="wb-overlay"
      title="选型结果"
      size="92%"
      append-to-body
    >
      <p v-if="notice" class="ps-notice" role="status" data-testid="selection-output-notice">{{ notice }}</p>
      <p v-if="displayError" class="ps-alert ps-alert--danger" role="alert" data-testid="selection-output-error">{{ displayError }}</p>
      <SelectionResultPanel
        :document="document"
        :visible-columns="resultColumnKeys"
        embedded
        @remove="removeSelection"
        @confirm="confirmSelection"
        @clear="clearSelections"
        @update:visible-columns="updateColumns"
        @export="exportSelection"
        @copy="copySelection"
      />
    </el-drawer>

    <el-drawer
      v-model="detailDrawerOpen"
      class="wb-overlay"
      title="候选详情"
      size="460px"
      append-to-body
      :before-close="onDetailDrawerBeforeClose"
      @update:model-value="onDetailDrawerChange"
    >
      <CandidateDetails
        :catalog-details="detailCatalog"
        :catalog-loading="detailCatalogLoading"
        :catalog-error="detailCatalogError"
        @catalog-page="loadDetailCatalog"
        :decision="detailRow?.decision ?? null"
        :recommendation="detailRow?.recommendation ?? null"
      />
    </el-drawer>

    <FeedbackDialog
      v-model="feedbackVisible"
      kind="missing_spec"
      :title="feedbackTitle"
      :context="feedbackContext"
      :initial-description="feedbackInitialDescription"
    />
  </div>
</template>

<style scoped lang="scss">
.ps-linkage-banner {
  display: flex;
  padding: 10px 12px;
  margin-bottom: 10px;
  color: var(--el-text-color-primary);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-5);
  border-radius: 8px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.ps-linkage-info {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.ps-linkage-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.ps-linkage-note {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.ps-linkage-advisory {
  margin: 0;
  font-size: 11.5px;
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
}

.ps-linkage-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.part-selection {
  --ps-header-height: 44px;

  padding: var(--tool-page-padding);
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-canvas);
}

.ps-header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  height: var(--ps-header-height);
  background: var(--tool-wb-canvas);
  align-items: center;
  justify-content: space-between;
  gap: var(--tool-gap);
}

.ps-header-main {
  display: flex;
  align-items: baseline;
  gap: var(--tool-gap);
  flex: 1;
  min-width: 0;
}

.ps-drawer-toggle {
  display: inline-flex;
  padding: 6px 8px;
  color: var(--tool-wb-accent);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 8px;
  align-items: center;
  gap: 5px;
}

.ps-drawer-toggle:disabled {
  color: var(--tool-wb-text-secondary);
  cursor: default;
}

.ps-drawer-toggle:enabled:hover { background: var(--tool-wb-selected); }

.ps-header h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.catalog-source {
  margin: 0;
  font-size: 13px;
  color: var(--tool-wb-text-primary);
}

.ps-feedback:not(:empty) {
  display: grid;
  padding: 4px 8px;
  margin: 4px 0 8px;
  font-size: 12.5px;
  color: var(--tool-wb-text-secondary);
  border-left: 2px solid var(--tool-wb-border);
  gap: 3px;
}

.ps-feedback p {
  margin: 0;
}

.ps-feedback-warning {
  color: var(--el-color-warning);
}

.ps-feedback-danger {
  color: var(--el-color-danger);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.ps-alert,
.ps-notice {
  padding: 8px 10px;
  margin: 8px 0;
  font-size: 12.5px;
  line-height: 1.6;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm, 4px);
}

.ps-alert {
  color: var(--el-color-warning);
}

.ps-alert--danger {
  color: var(--el-color-danger);
}

.ps-notice {
  color: var(--el-text-color-secondary);
}

.ps-workspace-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}

.ps-workspace-nav button {
  padding: 8px 14px;
  color: var(--tool-wb-text-secondary);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
}

.ps-workspace-nav button:hover {
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-hover);
}

.ps-workspace-nav button[aria-selected='true'] {
  font-weight: 600;
  color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
  border-color: var(--tool-wb-accent);
}

.ps-body {
  display: block;
}

.ps-body--with-details {
  display: flex;
  gap: var(--tool-gap);
  align-items: flex-start;
}

.ps-main {
  flex: 1;
  min-width: 0;
}

.ps-details {
  position: sticky;
  top: var(--ps-header-height);
  flex: 0 0 420px;
  width: 420px;
  max-height: calc(100vh - 120px - var(--ps-header-height));
  padding: var(--tool-card-padding);
  overflow: auto;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card);
}

.ps-opaque {
  display: flex;
  padding: 12px;
  margin-bottom: 12px;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-card, 6px);
  flex-direction: column;
  gap: 8px;
}

.ps-opaque-head h3 {
  margin: 0 0 2px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-head p {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.ps-opaque-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ps-opaque-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.ps-opaque-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.ps-opaque-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.ps-opaque-mpn {
  font-family: Consolas, Monaco, monospace;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-mfr {
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}

.ps-opaque-summary {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.ps-opaque-paging {
  display: flex;
  gap: 8px;
}

.ps-details-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.ps-details-title {
  font-size: 14px;
  font-weight: 600;
}
</style>
