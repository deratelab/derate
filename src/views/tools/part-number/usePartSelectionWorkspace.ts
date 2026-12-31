import { t } from '@/composables/useLocale'
import { powerCatalogItems } from '@/features/catalog-records/local-catalog-projection'
import {
  localCatalogIdentity,
  type LocalCatalogItem
} from '@/features/catalog-records/local-catalog'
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
import type { BusinessInput } from '@/features/materials/engine'
import { getCatalogApplication, type CatalogApplicationState } from '@/features/catalog'
import { formatCatalogUserError, isCatalogErrorMessage } from '@/features/catalog-records/read'
import {
  localizedNoticeRef,
  materialErrorMessage,
  materialRawError,
  materialErrorCode,
  hasSafeErrorDiagnostic,
  feedbackValue,
  type MaterialError
} from './materialFeedback'
import { categoryText } from './materialPresentation'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

export function usePartSelectionWorkspace() {
  /**
   * 电子物料选型 —— 物料会话页面（恢复 437062ba 的布局与交互）。
   *
   * 唯一业务链：getMaterialService → MaterialApplication/WorkbenchSession → BusinessEngine/RuleCore；
   * 库内已核验事实只来自 Rust 存储。已退役的 parser/module/evaluator 和旧目录公开同步不恢复。
   *
   * 页面只持有展示草稿/当前结果视图；选型集合唯一 owner 是 WorkbenchSession。
   */

  const service = getMaterialService()
  const { workspace, application, files, saveSelectionExport } = service

  const feedbackVisible = ref(false)
  const feedbackTitle = computed(() => t('materials.report-missing-specifications'))
  const feedbackContext = ref<FeedbackContext>({ workspace: 'part-selection' })
  const feedbackInitialDescription = ref('')
  const srStatus = localizedNoticeRef()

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
        ? categoryText(category)
        : category === 'unknown'
          ? t('materials.unrecognized')
          : category
    const modeLabel =
      options.mode === 'smart'
        ? t('materials.smart-selection')
        : options.mode === 'spec_form'
          ? t('materials.specification-matching')
          : t('materials.category-fuzzy-search')
    const submittedLine = options.submittedText?.trim()
      ? t('materials.feedback-submitted', { text: options.submittedText.trim() }) + '\n'
      : ''
    feedbackContext.value = {
      workspace: 'part-selection',
      category,
      mode: options.mode,
      candidate_count: options.candidateCount ?? 0,
      catalog_state: feedbackCatalogState()
    }
    feedbackInitialDescription.value =
      t('materials.feedback-scene', {
        category: categoryLabel,
        mode: modeLabel,
        count: String(options.candidateCount ?? 0)
      }) +
      '\n' +
      submittedLine +
      t('materials.feedback-description')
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
  } = useSelectionOutput({
    sessionView,
    application,
    files,
    saveSelectionExport,
    settingsStore,
    act
  })
  const actions = { sessionView, application, busy, act, loadRun, currentRun }
  const {
    activeSmartDraft,
    formInput,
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
    openBomOptions,
    bomImportDialogs,
    importing,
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
    adoptBomDraft,
    adoptBomDrafts,
    groupPreview,
    groupProgress,
    groupUndoAvailable,
    previewBomGroup,
    confirmBomGroup,
    cancelBomGroup,
    undoBomGroup,
    clearBomTarget,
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
    if (smartMode.parseCategory === 'auto')
      return smartParseRun.value?.view.request?.category ?? null
    return smartMode.parseCategory
  })

  const activeSmartHasChecked = computed(() => hasCheckedCandidates(activeSmartRun.value))

  const activeSpecRun = computed<UiRun | null>(
    () => categoryRuns[activeSpecCategory.value].match ?? null
  )
  const activeSpecSubmitted = computed(
    () => categorySubmitted[activeSpecCategory.value].match ?? ''
  )
  const activeSpecDraftChanged = computed(() => {
    const run = activeSpecRun.value
    const submitted = run
      ? (workspace.row(run.rowId)?.source.input as BusinessInput | undefined)
      : undefined
    const draft = formInput(activeSpecCategory.value)
    if (!submitted || submitted.kind !== 'form' || draft.kind !== 'form') return true
    return (
      submitted.input.category !== draft.input.category ||
      Object.entries(draft.input.fields).some(
        ([key, value]) =>
          Object.entries(submitted.input.fields).find(([field]) => field === key)?.[1] !== value
      )
    )
  })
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
    detailKey,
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
      notice.value = () => t('materials.added-power-reference-selection')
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
  function displayActionError(error: MaterialError): string {
    const raw = feedbackValue(error)
    const message = materialErrorMessage(raw)
    return typeof raw === 'string' &&
      isCatalogErrorMessage(materialErrorCode(raw)) &&
      hasCatalogAlert.value &&
      message === catalogHealthReason.value
      ? ''
      : message
  }
  const displayError = computed(() => displayActionError(error.value))
  const workspaceStatus = computed(() =>
    workspaceLoaded.value && mainMode.value === 'bom'
      ? t('materials.bom-input-row-count', { count: String(bomRows.value.length) })
      : ''
  )
  let stopSession: (() => void) | undefined
  let stop: UnlistenFn | undefined
  let stopCatalog: (() => void) | undefined
  function refresh(): void {
    document.value = workspace.current
    workspaceLoaded.value = true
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
      const text = materialRawError(reason)
      if (isCurrent()) {
        if (onError) onError(text)
        else error.value = text
      }
      if (materialErrorCode(text) === 'catalog-recovery-required') {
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
      if (mounted && listenerRevision === sessionView.feedbackRevision)
        error.value = materialRawError(reason)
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
  return {
    workspace,
    feedbackVisible,
    feedbackTitle,
    feedbackContext,
    feedbackInitialDescription,
    srStatus,
    openMissingSpecFeedback,
    document,
    error,
    notice,
    visitedPages,
    smartMode,
    forms,
    categoryDrafts,
    bomDraft,
    bomCandidateRun,
    bomCandidateRowId,
    bomError,
    bomNotice,
    busy,
    pageOpaque,
    toggleCandidate,
    pageRun,
    pageGroupRun,
    pageCategory,
    addCheckedRun,
    addOne,
    resultDrawerVisible,
    resultColumnKeys,
    selectionCount,
    updateColumns,
    confirmSelection,
    removeSelection,
    clearSelections,
    exportSelection,
    copySelection,
    actions,
    activeSmartDraft,
    activeSmartRecentQueries,
    clearSmartRecent,
    resetCategoryForm,
    applyCategorySpecExample,
    runCategorySpecRecent,
    enterCategory,
    submitCategoryForm,
    submitActiveSmart,
    bomRows,
    bomOptionsView,
    setVisibleBomRows,
    openBomOptions,
    bomImportDialogs,
    importing,
    hasEdaRows,
    exportEdaReview,
    batchBom,
    importBomFile,
    importBomMapped,
    importSelectionImport,
    runBomRow,
    openBomCandidates,
    closeBomCandidates,
    autoBomRow,
    autoBomSelected,
    adoptBomDraft,
    adoptBomDrafts,
    groupPreview,
    groupProgress,
    groupUndoAvailable,
    previewBomGroup,
    confirmBomGroup,
    cancelBomGroup,
    undoBomGroup,
    clearBomTarget,
    applyBomCandidate,
    manualApplyBom,
    activeLinkageSession,
    handleReturnToCalculator,
    handleDismissLinkage,
    handleBringBackCandidate,
    mainMode,
    activeSpecCategory,
    activeSmartRun,
    activeSmartSubmitted,
    activeSmartRawError,
    activeSmartCategory,
    activeSmartHasChecked,
    activeSpecRun,
    activeSpecSubmitted,
    activeSpecDraftChanged,
    activeSpecRawError,
    currentUiRun,
    recommendationChanged,
    catalog,
    detailRow,
    detailOpen,
    detailKey,
    detailWide,
    detailDrawerOpen,
    detailCatalog,
    detailCatalogLoading,
    detailCatalogError,
    loadDetailCatalog,
    openDetail,
    openOpaqueDetail,
    closeDetail,
    onDetailDrawerBeforeClose,
    onDetailDrawerChange,
    powerItems,
    handlePowerDetail,
    handlePowerSelect,
    catalogRecoveryRequired,
    catalogUnavailable,
    catalogHealthReason,
    catalogActionError,
    hasCatalogAlert,
    displayActionError,
    hasSafeErrorDiagnostic,
    displayError,
    workspaceStatus,
    openSmartMissingSpecFeedback,
    addBomCandidate,
    navigateToMainMode,
    selectSpecCategory,
    setSmartIntent,
    setSmartFuzzyCategory,
    setSmartParseCategory
  }
}
