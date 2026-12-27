<script setup lang="ts">
import { tr, t } from '@/composables/useLocale'
import { materialViewLabel } from './materialViewLabel'
import { powerCatalogItems } from '@/features/catalog-records/local-catalog-projection'
import {
  localCatalogIdentity,
  type LocalCatalogItem
} from '@/features/catalog-records/local-catalog'
/**
 * 电子物料选型 —— 物料会话页面（恢复 437062ba 的布局与交互）。
 *
 * 唯一业务链：getMaterialService → MaterialApplication/WorkbenchSession → BusinessEngine/RuleCore；
 * 库内已核验事实只来自 Rust 存储。已退役的 parser/module/evaluator 和旧目录公开同步不恢复。
 *
 * 页面只持有展示草稿/当前结果视图；选型集合唯一 owner 是 WorkbenchSession。
 */
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { DEFAULT_TOOL_ROUTE } from '@/app/router/paths'
import { useRoute, useRouter } from 'vue-router'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useSelectionQueries } from './useSelectionQueries'
import { useBomSelection } from './useBomSelection'
import { useSelectionHandoff } from './useSelectionHandoff'
import { useCandidateRuns } from './useCandidateRuns'
import { useCandidateDetails } from './useCandidateDetails'
import { useSelectionOutput } from './useSelectionOutput'
import SmartSelectionPanel from './panels/SmartSelectionPanel.vue'
import CategorySelectionPanel from './panels/CategorySelectionPanel.vue'
import BomMatchPanel from './panels/BomMatchPanel.vue'
import CandidateDetails from './panels/CandidateDetails.vue'
import SelectionResultPanel from './panels/SelectionResultPanel.vue'
import DisplaySettingsStatus from './panels/DisplaySettingsStatus.vue'
import FeedbackDialog from '@/features/settings/FeedbackDialog.vue'
import type { FeedbackContext } from '@/features/settings/feedback'
import type { BusinessCandidateRow } from './panels/businessCandidateDisplay'
import { hasCheckedCandidates, type UiRun } from './panels/ui-run'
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
import { getMaterialService } from '@/features/materials'
import { getCatalogApplication, type CatalogApplicationState } from '@/features/catalog'
import { formatCatalogUserError, isCatalogErrorMessage } from '@/features/catalog-records/read'
import { formatSpreadsheetError } from '@/features/materials/files/format'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import { buildEntrySummary } from '@/features/materials/part-number/part-summary'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

defineOptions({ name: 'PartSelectionTool' })

const service = getMaterialService()
const { workspace, application, files, saveSelectionExport } = service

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
    options.mode === 'smart' ? '智能选型' : options.mode === 'spec_form' ? '规格匹配' : '模糊搜索'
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
const {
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
} = useCandidateRuns({
  sessionView,
  application,
  workspace,
  act,
  getActiveRun: () => currentUiRun.value
})
const {
  resultDrawerVisible,
  resultColumnKeys,
  selectionCount,
  updateColumns,
  confirmSelection,
  removeSelection,
  clearSelections,
  exportSelection,
  copySelection
} = useSelectionOutput({ sessionView, application, files, saveSelectionExport, settingsStore, act })
const actions = { sessionView, application, busy, act, loadRun, currentRun }
const {
  activeSmartDraft,
  activeSmartRecentQueries,
  clearSmartRecent,
  resetCategoryForm,
  replaceCategoryForm,
  applyCategorySpecExample,
  runCategorySpecRecent,
  enterCategory,
  submitCategoryForm,
  submitActiveSmart
} = useSelectionQueries(actions, navigate, srStatus)

const {
  bomRows,
  bomOptionsView,
  setVisibleBomRows,
  hasEdaRows,
  exportEdaReview,
  batchBom,
  importBomFile,
  importBomMapped,
  importBomToken,
  importSelectionImport,
  runBomRow,
  openBomCandidates,
  closeBomCandidates,
  autoBomRow,
  autoBomSelected,
  applyBomCandidate,
  manualApplyBom
} = useBomSelection(actions, { files, saveSelectionExport, candidateRowsOf })

const {
  activeLinkageSession,
  consumeCalculatorHandoffIfPending,
  handleReturnToCalculator,
  handleDismissLinkage,
  handleBringBackCandidate
} = useSelectionHandoff({
  forms,
  specCategory,
  replaceCategoryForm,
  navigate,
  submitCategoryForm,
  router
})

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

const activeSmartHasChecked = computed(() => {
  void checkRevision.value
  return hasCheckedCandidates(activeSmartRun.value)
})

const activeSpecRun = computed<UiRun | null>(
  () => categoryRuns[activeSpecCategory.value].match ?? null
)
const activeSpecSubmitted = computed(() => categorySubmitted[activeSpecCategory.value].match ?? '')
const activeSpecRawError = computed(() => categoryErrors[activeSpecCategory.value].match)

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
// Catalog tasks and reads belong to the application, including while this page is unmounted.
const catalog = getCatalogApplication()
const catalogState = shallowRef<CatalogApplicationState>(catalog.state)
const {
  detailRow,
  detailOpen,
  detailWide,
  detailDrawerOpen,
  detailCatalog,
  detailCatalogLoading,
  detailCatalogError,
  loadDetailCatalog,
  openDetail,
  openOpaqueDetail,
  openPowerDetail,
  closeDetail,
  onDetailDrawerBeforeClose,
  onDetailDrawerChange,
  bindDetailViewport,
  unbindDetailViewport
} = useCandidateDetails({ application, currentRowId, catalogState })
const powerItems = computed(() =>
  catalogState.value.factsState === 'ready'
    ? powerCatalogItems(catalog.localFactsProjection?.snapshot)
    : []
)
function handlePowerDetail(item: LocalCatalogItem): void {
  const generation = catalog.localFactsProjection?.snapshot.summary.generation ?? 0
  openPowerDetail(item, generation)
}
async function handlePowerSelect(item: LocalCatalogItem): Promise<void> {
  await act(async (isCurrent) => {
    const projection = catalog.localFactsProjection
    const generation = projection?.snapshot.summary.generation ?? 0
    const identity = localCatalogIdentity(item, generation)
    const projectedFact = projection?.facts.find((fact) => fact.identity === identity)
    const fact = projectedFact ?? {
      identity,
      source: 'catalog-local' as const,
      parameterSupport: 'opaque' as const,
      entry: {
        partNumber: item.record.mpn,
        manufacturer:
          typeof item.record.manufacturerName === 'string' && item.record.manufacturerName.trim()
            ? item.record.manufacturerName
            : item.record.mfr,
        category: item.record.schemaKey,
        series:
          typeof item.record.seriesName === 'string' && item.record.seriesName.trim()
            ? item.record.seriesName
            : typeof item.record.series === 'string'
              ? item.record.series
              : '',
        description: typeof item.record.specsSummary === 'string' ? item.record.specsSummary : '',
        keywords: [],
        specs: {}
      },
      evidence: { localCatalogItem: item, generation }
    }
    const existing = workspace.current.rows.find(
      (row) => row.selection !== null && row.source.selectionFactIdentity === fact.identity
    )
    if (!existing) {
      await workspace.update((doc) => ({
        ...doc,
        rows: [
          ...doc.rows,
          {
            id: crypto.randomUUID(),
            entry: 'manual',
            source: {
              originalRaw: `${item.record.mfr}:${item.record.mpn}`,
              selectionFactIdentity: fact.identity,
              powerFilterCategory: item.record.schemaKey
            },
            request: null,
            ruleEvidence: [],
            selection: {
              userSelection: 'selected',
              trust: 'unverified',
              manual: true,
              recommended: false,
              reason: '手动从器件库电源筛选加入；仅供参考（未核验）',
              fact
            }
          }
        ]
      }))
    }
    if (!isCurrent()) return
    notice.value = t('materials.added-power-reference-selection')
  })
}
const catalogRecoveryRequired = computed(
  () => catalogState.value.summary?.state === 'recovery-required'
)
const catalogUnavailable = computed(() => catalogState.value.summary?.state === 'unavailable')
const catalogHealthReason = computed(() => formatCatalogUserError(catalogState.value.error))
const catalogActionError = computed(() =>
  catalogState.value.factsState === 'failed' && catalogState.value.error
    ? formatCatalogUserError(catalogState.value.error)
    : ''
)
const hasCatalogAlert = computed(
  () =>
    catalogRecoveryRequired.value || catalogUnavailable.value || Boolean(catalogActionError.value)
)
function displayActionError(raw: string): string {
  if (!isCatalogErrorMessage(raw)) return materialViewLabel(formatSpreadsheetError(raw))
  const message = formatCatalogUserError(raw)
  return hasCatalogAlert.value && message === catalogHealthReason.value ? '' : message
}
const displayError = computed(() => displayActionError(error.value))
const workspaceStatus = computed(() =>
  workspaceLoaded.value && mainMode.value === 'bom'
    ? tr('BOM 输入 ' + bomRows.value.length + ' 行', 'BOM input: ' + bomRows.value.length + ' rows')
    : ''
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
  const isCurrent = () =>
    revision === sessionView.feedbackRevision && generation === workspace.generationToken
  error.value = ''
  notice.value = ''
  if (channel === 'bom') {
    bomError.value = ''
    bomNotice.value = ''
  }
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

async function addBomCandidate(row: BusinessCandidateRow): Promise<void> {
  await addOne(bomCandidateRun.value, row)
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
      (route.query.fn !== undefined ||
        (route.query.view !== undefined && route.query.view !== 'smart'))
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
  bindDetailViewport()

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
        } else if (event.payload.token) {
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
  unbindDetailViewport()
})
</script>

<template>
  <div class="part-selection">
    <div class="ps-header">
      <div class="ps-header-main">
        <h2>{{ t('materials.electronic-component-selection') }}</h2>
        <p v-if="workspaceStatus" class="catalog-source" data-testid="catalog-source-status">
          <template v-if="workspaceStatus">{{ workspaceStatus }}</template>
        </p>
      </div>
      <el-tooltip :content="t('materials.selection-results')" placement="left">
        <button
          type="button"
          class="ps-drawer-toggle"
          data-testid="selection-drawer-toggle"
          :aria-label="t('materials.open-selection-results')"
          aria-haspopup="dialog"
          :disabled="!selectionCount"
          @click="resultDrawerVisible = true"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="16" height="14" rx="2" />
            <path d="M12 3v14" />
          </svg>
          <span v-if="selectionCount" data-testid="selection-drawer-count">{{
            selectionCount
          }}</span>
        </button>
      </el-tooltip>
    </div>

    <div class="ps-feedback">
      <p
        v-if="catalogRecoveryRequired"
        class="ps-feedback-danger"
        role="alert"
        data-testid="catalog-health-warning"
      >
        {{ t('materials.catalog-recovery-required')
        }}<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template
        >。
        {{ t('materials.the-current-session-and-selections-are-preserved-and-local-rules') }}
      </p>
      <p
        v-else-if="catalogUnavailable"
        class="ps-feedback-warning"
        role="status"
        data-testid="catalog-health-warning"
      >
        {{ t('materials.catalog-currently-unavailable')
        }}<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template
        >。
        {{ t('materials.local-rules-remain-available') }}
      </p>
      <p
        v-else-if="catalogActionError"
        class="ps-feedback-danger"
        role="alert"
        data-testid="catalog-error"
      >
        {{ catalogActionError }}{{ t('materials.rule-capabilities-and-existing-results-retained') }}
      </p>
      <p v-if="displayError && !resultDrawerVisible" class="ps-feedback-danger" role="alert">{{
        materialViewLabel(displayError)
      }}</p>
      <DisplaySettingsStatus />
      <p
        v-if="recommendationChanged"
        class="ps-feedback-warning"
        role="status"
        data-testid="recommendation-changed"
      >
        {{
          t(
            'materials.automatic-recommendation-preferences-changed-results-retain-the-submitted-preferences-query'
          )
        }}
      </p>
    </div>

    <p
      v-if="!resultDrawerVisible && (srStatus || notice)"
      class="sr-only"
      role="status"
      aria-live="polite"
      data-testid="selection-live-status"
    >
      {{ materialViewLabel(srStatus || notice) }}
    </p>

    <div
      v-if="activeLinkageSession"
      class="ps-linkage-banner"
      role="region"
      :aria-label="t('materials.calculator-linkage-source')"
      data-testid="calculator-linkage-banner"
    >
      <div class="ps-linkage-info">
        <div class="ps-linkage-title">
          <strong>{{ t('materials.calculator-linkage') }}</strong>
          <span
            >{{ t('materials.from') }}「{{ activeLinkageSession.calculatorName }} ·
            {{ activeLinkageSession.slotLabel }}」</span
          >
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
          {{ t('materials.return-to-calculator') }}
        </el-button>
        <el-button size="small" text data-testid="linkage-dismiss" @click="handleDismissLinkage">
          {{ t('materials.end-linkage') }}
        </el-button>
      </div>
    </div>

    <nav
      class="ps-workspace-nav"
      role="tablist"
      :aria-label="t('materials.component-selection-mode')"
    >
      <button
        type="button"
        role="tab"
        data-testid="material-tab-smart"
        :aria-selected="mainMode === 'smart'"
        @click="navigateToMainMode('smart')"
      >
        {{ t('materials.smart-selection') }}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-spec"
        :aria-selected="mainMode === 'spec'"
        @click="navigateToMainMode('spec')"
      >
        {{ t('materials.specification-matching') }}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-bom"
        :aria-selected="mainMode === 'bom'"
        @click="navigateToMainMode('bom')"
      >
        {{ t('materials.bom-batch-matching') }}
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
            <h3
              >{{ t('materials.verified-catalog-records-identity-and-evidence-only') }} ·
              {{ currentUiRun.view.opaqueCount }} {{ t('materials.items') }}</h3
            >
            <p>{{
              t(
                'materials.this-category-displays-identity-parameters-and-manufacturer-evidence-only-it'
              )
            }}</p>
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
                    {{ materialViewLabel(PART_CATEGORY_LABELS[fact.entry.category]) }}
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
                >{{ t('materials.view-read-only-record') }}</el-button
              >
            </div>
          </div>
          <div v-if="currentUiRun.view.opaqueCount > 20" class="ps-opaque-paging">
            <el-button
              size="small"
              :disabled="!currentUiRun.opaqueOffset"
              @click="pageOpaque(Math.max(0, (currentUiRun!.opaqueOffset ?? 0) - 20))"
              >{{ t('materials.previous-reference-records') }}</el-button
            >
            <el-button
              size="small"
              :disabled="
                (currentUiRun.opaqueOffset ?? 0) + (currentUiRun.opaqueFacts?.length ?? 0) >=
                currentUiRun.view.opaqueCount
              "
              @click="pageOpaque((currentUiRun!.opaqueOffset ?? 0) + 20)"
              >{{ t('materials.next-reference-records') }}</el-button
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
            @clear-recent="clearSmartRecent"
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
            :power-items="powerItems"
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
            @power-detail="handlePowerDetail"
            @power-select="handlePowerSelect"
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
            :active="mainMode === 'bom'"
            :eda-review-available="hasEdaRows"
            :rows="bomRows"
            :candidate-run="bomCandidateRun"
            :candidate-row-id="bomCandidateRowId"
            :candidate-options="bomOptionsView"
            :busy="busy"
            :error="displayActionError(bomError)"
            :notice="bomNotice"
            @visible-rows="setVisibleBomRows"
            @batch-match="batchBom"
            @import-file="importBomFile"
            @import-mapped="importBomMapped"
            @export-eda-review="exportEdaReview"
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
        :aria-label="t('materials.candidate-details')"
      >
        <div class="ps-details-header">
          <span class="ps-details-title">{{ t('materials.candidate-details') }}</span>
          <el-button
            size="small"
            text
            :aria-label="t('materials.close-details')"
            @click="closeDetail"
            >{{ t('materials.close') }}</el-button
          >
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
      :title="t('materials.selection-results')"
      size="92%"
      append-to-body
    >
      <p v-if="notice" class="ps-notice" role="status" data-testid="selection-output-notice">{{
        materialViewLabel(notice)
      }}</p>
      <p
        v-if="displayError"
        class="ps-alert ps-alert--danger"
        role="alert"
        data-testid="selection-output-error"
        >{{ materialViewLabel(displayError) }}</p
      >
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
      :title="t('materials.candidate-details')"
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
      :title="materialViewLabel(feedbackTitle)"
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

.ps-drawer-toggle:enabled:hover {
  background: var(--tool-wb-selected);
}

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
  background: var(--tool-wb-raised);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card);
  box-shadow: var(--tool-wb-shadow-raised);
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
  font-family: var(--tool-font-mono);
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
