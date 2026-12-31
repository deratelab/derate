import { ElMessageBox } from 'element-plus'
import {
  candidateReadFeedback,
  materialRawError,
  materialOutputDiagnostic,
  materialErrorCode
} from './materialFeedback'
import { structuredReviewKey } from '@/features/materials/bom-review-groups'
import { isAutomaticBomDraft } from '@/features/materials/selection-output'
import { isBomSourceRow } from '@/features/materials/bom-row-review'
import { placementPreventsSelection } from '@/features/materials/part-number/bom-placement'
import { categoryText } from './materialPresentation'
import { t } from '@/composables/useLocale'
import {
  edaReviewTable,
  edaColumnRole,
  type AuditedEdaRow
} from '@/features/materials/files/eda-bom'
import { previewBomColumns } from '@/features/materials/files/bom-columns'
import { useBomImportDialogs } from './bomImportDialogs'
import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { MaterialService } from '@/features/materials/application-service'
import type { BusinessInput, BusinessRunView } from '@/features/materials/engine'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { canonicalManufacturerName, type RuleCategory as PartCategory } from '@/domain/part-number'
import { partDescription } from '@/features/materials/part-number/part-summary'
import {
  dcrWarningText,
  entrySummaryFor,
  type BusinessCandidateRow
} from './panels/businessCandidateDisplay'
import { currentBomRun, projectBomRowState, resolvedByManualChoice } from './panels/bomRowState'
import { canSelectBomRow, type BomCandidateOption, type BomRowView } from './panels/ui-run'
import { type SelectionActions } from './selectionActions'

import type { BomGroupPreview } from '@/features/materials/material-selection'
import type { BomRowReason } from '@/features/materials/material-application'
import {
  matchNotice,
  pendingReason,
  publicationNotice,
  publicationSummary,
  stoppedNotice
} from './panels/bomMessages'

export function useBomSelection(
  { application, sessionView, busy, act, loadRun, currentRun }: SelectionActions,
  {
    files,
    saveSelectionExport,
    candidateRowsOf
  }: Pick<MaterialService, 'files' | 'saveSelectionExport'> & {
    candidateRowsOf: (
      decisions: readonly BusinessDecision[],
      rowId: string
    ) => BusinessCandidateRow[]
  }
) {
  watch(
    () => sessionView.bomDraft.text,
    () => {
      sessionView.bomDraft.inputCollapsed = false
    },
    { flush: 'sync' }
  )
  const bomImportDialogs = useBomImportDialogs()
  const { configureBomLayout, confirmBomColumns } = bomImportDialogs
  const { document, bomCandidateRun, bomCandidateRowId, bomRowReasons, bomError, bomNotice } =
    sessionView

  function bomRaw(row: (typeof document.value.rows)[number]): string {
    if (typeof row.source.originalRaw === 'string') return row.source.originalRaw
    // File source cells already carry the original display text and physical order.
    // Do not substitute the normalized matching request for the imported source.
    if (Array.isArray(row.source.cells) && row.source.cells.length)
      return row.source.cells
        .map((cell) =>
          cell && typeof cell === 'object' && 'display' in cell ? String(cell.display) : ''
        )
        .join('\t')
    const input = row.source.input as BusinessInput | undefined
    if (input?.kind === 'bom') {
      if (input.input.context === 'FULL_BOM_ROW') return input.input.text
      return input.input.fields.map((field) => `${field.name}:${field.value}`).join(' ')
    }
    return ''
  }
  function bomSourceField(
    row: (typeof document.value.rows)[number],
    role: 'referenceDesignator' | 'quantity' | 'manufacturerPartNumber'
  ): string {
    const cells = row.source.cells as AuditedEdaRow['cells'] | undefined
    const roles = row.source.columnRoles as AuditedEdaRow['columnRoles']
    const preset = (row.source.eda as AuditedEdaRow | undefined)?.preset
    return (
      cells
        ?.filter((cell) => (roles?.[cell.column] ?? edaColumnRole(cell.name, preset)) === role)
        .map((cell) => cell.display)
        .filter(Boolean)
        .join(' ') ?? ''
    )
  }
  function bomCategoryOf(row: (typeof document.value.rows)[number]) {
    const category = row.request?.category
    if (category) return category
    const input = row.source.input as BusinessInput | undefined
    if (input?.kind === 'bom' && input.input.category) return input.input.category
    return null
  }
  const rowsById = computed(() => new Map(document.value.rows.map((row) => [row.id, row])))
  function recordBomRowReasons(
    rowIds: readonly string[],
    reasons: Readonly<Record<string, BomRowReason>>
  ): void {
    const next = { ...bomRowReasons.value }
    for (const id of rowIds) {
      const issue = reasons[id]
      const runId = rowsById.value.get(id)?.lastRun?.id
      if (issue && runId) next[id] = { runId, issue }
      else delete next[id]
    }
    bomRowReasons.value = next
  }
  const runningRowIds = computed(
    () => new Set(document.value.jobs.flatMap((job) => (job.state === 'running' ? job.rowIds : [])))
  )
  // The dropdown cache is owned by this visible page, not by the session.
  // An entry without rows is the one in-flight request for that row/run.
  interface OptionEntry {
    runId: string
    rows?: readonly BusinessCandidateRow[]
  }
  const optionCache = shallowReactive(new Map<string, OptionEntry>())
  let visibleIds: readonly string[] = []
  let visibleSet = new Set<string>()
  function setVisibleBomRows(ids: readonly string[]): void {
    if (ids.length === visibleIds.length && ids.every((id, index) => id === visibleIds[index]))
      return
    visibleIds = [...ids]
    visibleSet = new Set(ids)
    optionCache.clear()
  }
  function currentOptionRun(rowId: string): BusinessRunView | undefined {
    if (!visibleSet.has(rowId)) return
    const row = rowsById.value.get(rowId)
    const view = currentBomRun(row, application.view(rowId), runningRowIds.value.has(rowId))
    if (!row?.source.input || placementPreventsSelection(row.source) || !view?.availableCount)
      return
    return view
  }
  // Iterate only rows actually opened. Ordinary selection updates keep the
  // existing run's cached list; a retired/replaced run drops even its held reply.
  watch(
    document,
    () => {
      for (const [id, entry] of optionCache) {
        if (currentOptionRun(id)?.id !== entry.runId) optionCache.delete(id)
      }
    },
    { flush: 'sync' }
  )
  onScopeDispose(() => {
    visibleIds = []
    visibleSet.clear()
    optionCache.clear()
  })
  async function openBomOptions(rowId: string): Promise<void> {
    if (busy.value) return
    const run = currentOptionRun(rowId)
    if (!run || optionCache.get(rowId)?.runId === run.id) return
    const feedback = candidateReadFeedback(bomError, run.id)
    const entry: OptionEntry = { runId: run.id }
    optionCache.set(rowId, entry)
    const stillCurrent = () =>
      optionCache.get(rowId) === entry && currentOptionRun(rowId)?.id === run.id
    try {
      const decisions = await application.page(rowId, 0, 8)
      if (!stillCurrent()) return
      optionCache.set(rowId, { runId: run.id, rows: candidateRowsOf(decisions.slice(0, 8), rowId) })
      feedback.succeeded()
    } catch (reason) {
      if (!stillCurrent()) return
      optionCache.delete(rowId)
      feedback.failed(reason)
    }
  }
  function bomOptionsView(rowId: string): BomCandidateOption[] {
    const entry = optionCache.get(rowId)
    if (!entry?.rows || currentOptionRun(rowId)?.id !== entry.runId) return []
    return entry.rows.map((row) => ({
      identity: row.decision.fact.identity,
      label: `${row.decision.fact.entry.partNumber} · ${canonicalManufacturerName(
        row.decision.fact.entry.manufacturer,
        row.decision.fact.entry.category
      )} · ${entrySummaryFor(row.decision) || t('materials.specs-not-provided')}`
    }))
  }
  function rowState(
    row: (typeof document.value.rows)[number],
    recognized = bomCategoryOf(row) !== null
  ) {
    return projectBomRowState(
      row,
      application.view(row.id),
      runningRowIds.value.has(row.id),
      recognized,
      bomRowReasons.value[row.id]
    )
  }
  const liveBomRows = computed<BomRowView[]>(() => {
    const sourceNames = new Map(document.value.sources.map((source) => [source.id, source.name]))
    return document.value.rows.filter(isBomSourceRow).map((row, index) => {
      const selection = row.selection
      const category = bomCategoryOf(row)
      const {
        statusKey,
        reviewReasons: descriptors,
        dcrWarning,
        ...state
      } = rowState(row, category !== null)
      const status = t(statusKey)
      const reviewReasons = descriptors.map(pendingReason)
      const warning = dcrWarningText(dcrWarning)
      return {
        ...state,
        id: row.id,
        ordinal: typeof row.source.rowNumber === 'number' ? row.source.rowNumber : index + 1,
        designator: bomSourceField(row, 'referenceDesignator'),
        quantity: bomSourceField(row, 'quantity'),
        source: sourceNames.get(String(row.source.artifactId ?? '')) ?? '',
        sourcePartNumber: bomSourceField(row, 'manufacturerPartNumber'),
        get structuredGroupKey() {
          return structuredReviewKey(row)
        },
        relatedGroupKey:
          row.request?.coreValue === undefined
            ? null
            : JSON.stringify([row.request.category, row.request.coreValue]),
        raw: bomRaw(row),
        category: category ? categoryText(category) : t('materials.unrecognized'),
        categoryId: category ?? 'unknown',
        recognized: category !== null,
        status,
        reviewReasons,
        warning,
        pendingReason: state.pending
          ? reviewReasons[0] || warning || status
          : reviewReasons[0] || '',
        matchedPartNumber: selection?.fact.entry.partNumber ?? '',
        selectionIdentity: selection?.fact.identity ?? '',
        selectionTrust: selection?.trust ?? null,
        autoDraft: isAutomaticBomDraft(selection),
        matchedDescription: selection
          ? partDescription(
              selection.fact.entry,
              selection.trust === 'history-only' ? 'history-only' : selection.fact.source
            )
          : ''
      }
    })
  })
  // The table keeps its initial running rows during a batch. Worker progress still
  // commits to the workspace; avoid rebuilding 100 expensive table rows on each flush.
  const batchRows = shallowRef<BomRowView[] | null>(null)
  const bomRows = computed(() => batchRows.value ?? liveBomRows.value)
  function requireRowRun(rowId: string): BusinessRunView {
    const existing = currentBomRun(
      rowsById.value.get(rowId),
      application.view(rowId),
      runningRowIds.value.has(rowId)
    )
    if (!existing || existing.blocked) throw new Error('row-pool-not-loaded')
    return existing
  }

  async function batchBom(text: string, category: PartCategory | null): Promise<void> {
    if (busy.value) return
    bomError.value = ''
    bomNotice.value = ''
    batchRows.value = liveBomRows.value
    sessionView.bomDraft.inputCollapsed = false
    try {
      await act(
        async (isCurrent, isSessionCurrent) => {
          const imported = document.value.rows
            .filter((row) => {
              if (row.entry !== 'import' || typeof row.source.selectionOf === 'string') return false
              const input = row.source.input as BusinessInput | undefined
              return input?.kind === 'bom' && input.input.context === 'STRUCTURED_BOM_FIELDS'
            })
            .map((row) => row.id)
          let captured = false
          const existingJobs = new Set(document.value.jobs.map((job) => job.id))
          const stop = watch(
            document,
            (next) => {
              if (
                !captured &&
                isSessionCurrent() &&
                next.jobs.some((job) => job.state === 'running' && !existingJobs.has(job.id))
              ) {
                captured = true
                batchRows.value = liveBomRows.value
              }
            },
            { flush: 'sync' }
          )
          const batch = await application
            .runBomBatch(text, category, imported, {
              replacePasteBatch: true,
              async confirmReplacement(total, affected) {
                try {
                  await ElMessageBox.confirm(
                    t('materials.bom-replace-warning', {
                      total: String(total),
                      affected: String(affected)
                    }),
                    t('materials.bom-replace-title'),
                    {
                      confirmButtonText: t('materials.replace-and-match'),
                      cancelButtonText: t('materials.cancel'),
                      type: 'warning'
                    }
                  )
                  return isCurrent() && isSessionCurrent() && sessionView.bomDraft.text === text
                } catch {
                  return false
                }
              }
            })
            .finally(stop)
          if (!isSessionCurrent() || (batch.cancelled && !batch.rowIds.length)) return
          const { rowIds, summary, failure, textCount } = batch
          const matched = { summary, textCount }
          if (!summary.complete) {
            if (isCurrent()) {
              bomNotice.value = () => matchNotice(matched)
              if (failure) bomError.value = materialRawError(failure.cause)
            }

            if (!summary.total || failure || batch.cancelled || !summary.completed) return
          }
          const result = await application.applyBomRows(rowIds, batch)
          if (!isCurrent()) return
          recordBomRowReasons(rowIds, result.rowReasons)
          const { stopped, unprocessed } = result
          if (stopped) bomError.value = () => stoppedNotice(stopped, unprocessed)
          const publication = publicationSummary(result)
          bomNotice.value = () => publicationNotice(publication, matched)
          if (
            summary.total > 0 &&
            summary.complete &&
            !failure &&
            !batch.cancelled &&
            !stopped &&
            !result.failed &&
            !unprocessed &&
            sessionView.bomDraft.text === text
          )
            sessionView.bomDraft.inputCollapsed = true
        },
        (reason) => {
          bomError.value = reason
        }
      )
    } finally {
      batchRows.value = null
    }
  }

  type ImportSource =
    | { kind: 'file'; category: PartCategory | null; mapped?: boolean }
    | { kind: 'drop'; token: string }
    | { kind: 'history' }

  const importing = ref(false)
  async function importRows(source: ImportSource): Promise<void> {
    if (importing.value) {
      bomNotice.value = () => t('materials.import-already-in-progress')
      return
    }
    importing.value = true
    try {
      await act(
        async (isCurrent, isSessionCurrent) => {
          const { signal } = new AbortController()
          const mapped = source.kind === 'file' && source.mapped
          const layout = mapped ? await configureBomLayout() : undefined
          if (layout === null || !isSessionCurrent()) return
          const result =
            source.kind === 'drop'
              ? await files.consume(source.token, signal)
              : await files.choose(signal, layout, source.kind === 'file')
          if (!isSessionCurrent()) return
          if (!result) {
            if (isCurrent()) bomNotice.value = () => t('materials.import-cancelled')
            return
          }
          const artifact = {
            id: crypto.randomUUID(),
            ...result.artifact,
            evidence: {
              header: result.sheet.header,
              columnCount: result.sheet.columnCount,
              diagnostics: result.sheet.diagnostics
            }
          }
          if (source.kind === 'history') {
            const report = await application.importSelectionImport(artifact, result.sheet)
            if (!isCurrent()) return
            const { supportedCount, unsupportedCount, diagnostics } = report
            if (report.status === 'unsupported') {
              bomNotice.value = () =>
                t('materials.unsupported-selection-format-read-0-unsupported', {
                  unsupportedCount: String(unsupportedCount)
                })
              if (diagnostics.length)
                bomError.value = () =>
                  diagnostics
                    .map(materialOutputDiagnostic)
                    .join(t('materials.semicolon-separator-use-bom-selection'))
              return
            }
            bomNotice.value = () =>
              t(
                'materials.history-only-readable-unsupported-imported-history-cannot-grant-verification',
                {
                  supportedCount: String(supportedCount),
                  unsupportedCount: String(unsupportedCount)
                }
              )
            return
          }
          const columns = mapped ? undefined : previewBomColumns(result.sheet, layout?.preset)
          const needsReview =
            mapped || columns?.some((column) => column.ambiguous || column.requiresConfirmation)
          const roles = needsReview
            ? await confirmBomColumns(result.sheet, layout?.preset, columns)
            : undefined
          if (roles === null || !isSessionCurrent()) return
          const ids = await application.importSheet(
            artifact,
            result.sheet,
            source.kind === 'file' ? (source.category ?? undefined) : undefined,
            roles,
            layout?.preset
          )

          if (!isCurrent()) return
          const length = String(ids.length)
          bomNotice.value = () =>
            t('materials.rows-imported-original-columns-and-row-numbers-retained', {
              length
            })
        },
        (reason) => (bomError.value = reason),
        'bom'
      )
    } finally {
      importing.value = false
    }
  }

  async function runBomRow(rowId: string): Promise<void> {
    if (busy.value || !liveBomRows.value.some((row) => row.id === rowId && canSelectBomRow(row)))
      return
    await act(
      async (isCurrent) => {
        await application.runRow(rowId)
        recordBomRowReasons([rowId], {})

        const run = application.view(rowId)
        if (!isCurrent()) return
        const blocked = run?.blocked,
          complete = run?.complete,
          availableCount = run?.availableCount ?? 0
        bomNotice.value = () =>
          blocked
            ? t('materials.row-blocked-review-the-diagnostics')
            : complete
              ? t('materials.complete-candidates', { availableCount: String(availableCount) })
              : t('materials.partial-candidates', { value: String(availableCount) })
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  function usableBomRun(rowId: string, viewing = false): BusinessRunView | undefined {
    const row = rowsById.value.get(rowId)
    const run = currentBomRun(row, application.view(rowId), runningRowIds.value.has(rowId))
    if (!run) {
      bomNotice.value = () => t('materials.match-bom-before-selecting')
      return
    }
    if (run.blocked && (!viewing || run.availableCount === 0)) {
      bomNotice.value = () => t('materials.row-blocked-review-the-diagnostics')
      return
    }
    return run
  }
  async function openBomCandidates(rowId: string): Promise<void> {
    if (busy.value || !liveBomRows.value.some((row) => row.id === rowId && canSelectBomRow(row)))
      return
    await act(
      async (isCurrent) => {
        const run = usableBomRun(rowId, true)
        if (!run) return
        const loaded = await loadRun(rowId)
        if (
          !isCurrent() ||
          application.view(rowId)?.id !== run.id ||
          rowsById.value.get(rowId)?.lastRun?.id !== run.id
        )
          return
        bomCandidateRun.value = currentRun(loaded)
        bomCandidateRowId.value = rowId
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  function closeBomCandidates(): void {
    bomCandidateRun.value = null
    bomCandidateRowId.value = ''
  }
  async function autoBomRow(rowId: string): Promise<void> {
    if (busy.value || !liveBomRows.value.some((row) => row.id === rowId && canSelectBomRow(row)))
      return
    await act(
      async (isCurrent) => {
        if (!usableBomRun(rowId)) return
        const result = await application.autoApply(rowId)
        if (!isCurrent()) return
        const { outcome } = result
        const issue = result.reason ? { reason: result.reason, field: result.field } : undefined
        recordBomRowReasons([rowId], issue ? { [rowId]: issue } : {})
        bomNotice.value = () =>
          outcome === 'selected'
            ? t('materials.selected-and-submitted-for-verification')
            : outcome === 'exhausted'
              ? t('materials.no-eligible-automatic-candidate')
              : outcome === 'retained'
                ? t('materials.kept-the-existing-selection')
                : pendingReason(issue ?? { reason: 'blocked' })
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  async function adoptBomDrafts(ids: readonly string[]): Promise<void> {
    if (busy.value) return
    const eligible = new Map(liveBomRows.value.filter(canSelectBomRow).map((row) => [row.id, row]))
    const targetIds = [...new Set(ids)].filter((id) => eligible.get(id)?.autoDraft)
    if (!targetIds.length) return
    await act(
      async (isCurrent) => {
        const adopted = await application.adoptBomDrafts(targetIds)
        if (!isCurrent() || !adopted) return
        bomNotice.value = () =>
          t('materials.bom-drafts-added-to-results', { count: String(adopted) })
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  function adoptBomDraft(rowId: string): Promise<void> {
    return adoptBomDrafts([rowId])
  }

  async function autoBomSelected(ids: string[]): Promise<void> {
    if (busy.value) return
    await act(
      async (isCurrent) => {
        const eligible = new Map(
          liveBomRows.value.filter(canSelectBomRow).map((row) => [row.id, row])
        )
        const selected = [...new Set(ids)].filter((id) => eligible.has(id))
        if (!selected.length) return
        const runnable = selected.filter((id) => eligible.get(id)?.hasRun)
        const skipped = selected.length - runnable.length
        if (!runnable.length) {
          bomNotice.value = () => t('materials.match-bom-before-selecting')
          return
        }
        const result = await application.applyBomRows(runnable)
        if (!isCurrent()) return
        recordBomRowReasons(runnable, result.rowReasons)
        const { stopped, unprocessed } = result
        if (stopped) bomError.value = () => stoppedNotice(stopped, unprocessed)
        const publication = publicationSummary(result)
        bomNotice.value = () =>
          publicationNotice(publication) +
          (skipped ? ' · ' + t('materials.bom-unmatched-skipped', { count: String(skipped) }) : '')
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  const groupPreview = shallowRef<BomGroupPreview | null>(null)
  const groupProgress = ref<number | null>(null)
  const groupUndoAvailable = ref(false)
  let groupController: AbortController | null = null
  function cancelBomGroup(): void {
    groupController?.abort()
    application.cancelBomGroupPreview()
    groupPreview.value = null
  }
  watch(
    document,
    () => {
      if (!application.hasGroupUndo && groupUndoAvailable.value) {
        groupUndoAvailable.value = false
        cancelBomGroup()
      }
    },
    { flush: 'sync' }
  )
  onScopeDispose(cancelBomGroup)
  async function previewBomGroup(ids: readonly string[], partNumber: string): Promise<void> {
    if (busy.value || groupController) return
    const controller = new AbortController()
    groupController = controller
    groupPreview.value = null
    groupProgress.value = 0
    try {
      await act(
        async (isCurrent) => {
          const result = await application.previewBomGroup(
            ids,
            partNumber,
            controller.signal,
            (done) => {
              groupProgress.value = done
            }
          )
          if (isCurrent() && !controller.signal.aborted) groupPreview.value = result
        },
        (reason) => {
          if (!controller.signal.aborted) bomError.value = reason
        },
        'bom'
      )
    } finally {
      groupProgress.value = null
      groupController = null
    }
  }
  async function confirmBomGroup(token: string): Promise<void> {
    if (busy.value || groupController || groupPreview.value?.token !== token) return
    const controller = new AbortController()
    groupController = controller
    groupProgress.value = 0
    try {
      await act(
        async (isCurrent) => {
          const count = await application.confirmBomGroup(token, controller.signal)
          if (isCurrent()) {
            groupUndoAvailable.value = count > 0
            bomNotice.value = () => t('materials.bom-group-applied', { length: String(count) })
          }
        },
        (reason) => {
          if (!controller.signal.aborted) bomError.value = reason
        },
        'bom'
      )
    } finally {
      groupPreview.value = null
      groupProgress.value = null
      groupController = null
    }
  }
  async function undoBomGroup(): Promise<void> {
    if (busy.value || !groupUndoAvailable.value) return
    await act(
      async (isCurrent) => {
        const count = await application.undoBomGroup()
        if (isCurrent()) {
          groupUndoAvailable.value = false
          bomNotice.value = () => t('materials.bom-group-undone', { length: String(count) })
        }
      },
      (reason) => {
        bomError.value = reason
      },
      'bom'
    )
  }
  async function clearBomTarget(rowId: string): Promise<void> {
    if (
      busy.value ||
      !liveBomRows.value.some((row) => row.id === rowId && row.hasSelection && canSelectBomRow(row))
    )
      return
    await act(
      async (isCurrent) => {
        await application.removeSelection(rowId)
        if (!isCurrent()) return
        bomNotice.value = () =>
          t(
            'materials.removed-active-selection-original-query-source-rows-and-confirmation-history'
          )
      },
      (reason) =>
        (bomError.value =
          materialErrorCode(reason) === 'workspace-selection-superseded'
            ? 'bom-target-changed-retry'
            : 'bom-clear-target-failed-retry'),
      'bom'
    )
  }
  function clearResolvedChoiceReason(rowId: string, runId: string): void {
    const recorded = bomRowReasons.value[rowId]
    if (
      rowsById.value.get(rowId)?.lastRun?.id === runId &&
      recorded?.runId === runId &&
      resolvedByManualChoice(recorded.issue.reason)
    )
      recordBomRowReasons([rowId], {})
  }
  async function applyBomCandidate(rowId: string, identity: string): Promise<void> {
    if (busy.value || !liveBomRows.value.some((row) => row.id === rowId && canSelectBomRow(row)))
      return
    const entry = optionCache.get(rowId)
    if (!entry || currentOptionRun(rowId)?.id !== entry.runId) return
    const row = entry.rows?.find((candidate) => candidate.decision.fact.identity === identity)
    if (!row) return
    await act(
      async (isCurrent) => {
        const run = requireRowRun(rowId)
        await application.saveDraft(
          rowId,
          row.decision,
          'BOM 行内候选选择；保留来源、原文与资格',
          row.recommendation
        )
        if (!isCurrent()) return
        clearResolvedChoiceReason(rowId, run.id)
        bomNotice.value = () => t('materials.bom-target-applied-as-a-draft')
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  async function manualApplyBom(rowId: string, partNumber: string): Promise<void> {
    if (busy.value || !liveBomRows.value.some((row) => row.id === rowId && canSelectBomRow(row)))
      return
    await act(
      async (isCurrent) => {
        const run = usableBomRun(rowId)
        if (!run) return
        const found = await application.verifyAndApplySelection(
          rowId,
          partNumber,
          '人工料号按目标 BOM 原始请求经当前规则判定验证并应用；保留来源与资格'
        )

        if (!isCurrent()) return
        clearResolvedChoiceReason(rowId, run.id)
        const verifiedPartNumber = String(found.fact.entry.partNumber)
        bomNotice.value = () =>
          t('materials.checked-and-applied-as-a-draft-catalog-verification-is-a', {
            partNumber: verifiedPartNumber
          })
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }
  function reviewExportRow(row: (typeof document.value.rows)[number]): AuditedEdaRow | null {
    if (
      !isBomSourceRow(row) ||
      !Array.isArray(row.source.cells) ||
      typeof row.source.rowNumber !== 'number' ||
      typeof row.source.artifactId !== 'string'
    )
      return null
    const eda = row.source.eda as Pick<AuditedEdaRow, 'preset' | 'excluded' | 'issues'> | undefined
    const issues = rowState(row).reasonCodes
    if (!eda && !issues.length) return null
    return {
      preset: eda?.preset,
      excluded: eda?.excluded ?? false,
      issues,
      cells: row.source.cells as AuditedEdaRow['cells'],
      rowNumber: row.source.rowNumber,
      artifactId: row.source.artifactId,
      selectedPartNumber: row.selection?.fact.entry.partNumber ?? '',
      columnRoles: row.source.columnRoles as AuditedEdaRow['columnRoles']
    }
  }
  const hasEdaRows = computed(() =>
    document.value.rows.some((row) => reviewExportRow(row) !== null)
  )
  async function exportEdaReview(): Promise<void> {
    await act(
      async (isCurrent, isSessionCurrent) => {
        const rows = document.value.rows.flatMap((row): AuditedEdaRow[] => {
          const entry = reviewExportRow(row)
          return entry ? [entry] : []
        })
        if (!rows.length) return
        const matrix = edaReviewTable(rows)
        const result = await files.export(matrix.headers, matrix.rows, 'csv')
        if (!isSessionCurrent()) return
        const saved = await saveSelectionExport('derate-bom-review.csv', result.bytes)
        if (isCurrent())
          bomNotice.value = () =>
            saved ? t('materials.bom-review-exported') : t('materials.save-cancelled')
      },
      (reason) => {
        bomError.value = reason
      },
      'bom'
    )
  }
  return {
    bomImportDialogs,
    importing,
    bomRows,
    bomOptionsView,
    setVisibleBomRows,
    openBomOptions,
    hasEdaRows,
    exportEdaReview,
    batchBom,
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
    importBomFile: (category: PartCategory | null) => importRows({ kind: 'file', category }),
    importBomMapped: (category: PartCategory | null) =>
      importRows({ kind: 'file', category, mapped: true }),
    importBomToken: (token: string) => importRows({ kind: 'drop', token }),
    importSelectionImport: () => importRows({ kind: 'history' })
  }
}
