import { t, tr } from '@/composables/useLocale'
import { edaReviewTable, type AuditedEdaRow } from '@/features/materials/files/eda-bom'
import { previewBomColumns } from '@/features/materials/files/bom-columns'
import { configureBomLayout, confirmBomColumns } from './bomImportDialogs'
import { computed, ref, shallowRef, watch } from 'vue'
import type { MaterialService } from '@/features/materials/application-service'
import type { BusinessInput, BusinessRunView } from '@/features/materials/engine'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import { inductorDcrWarning } from '@/features/materials/part-number/categories/inductor/projection'
import { buildEntrySummary } from '@/features/materials/part-number/part-summary'
import { dcrWarningText, entrySummaryFor, selectionTone, type BusinessCandidateRow } from './panels/businessCandidateDisplay'
import type { BomCandidateOption, BomRowView } from './panels/ui-run'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { type SelectionActions } from './selectionActions'

function pendingReason(reason?: string): string {
  switch (reason) {
    case 'voltage-required': return tr('请先确认所需耐压', 'Confirm the required voltage rating')
    case 'voltage-exceeded': return tr('工作电压超出参考上限', 'Working voltage exceeds the reference limit')
    case 'voltage-unverified': return tr('工作电压上限待核实', 'Check the working voltage limit')
    case 'zero-dcr': return tr('请核实器件库中的零直流电阻', 'Review the zero DCR in the catalog')
    case 'invalid-dcr': return tr('器件库直流电阻异常', 'Invalid catalog DCR')
    case 'equivalent': return tr('多个等效候选，请手动选择', 'Choose between equivalent candidates')
    case 'tradeoff':
    case 'incomparable': return tr('候选规格存在取舍，请手动比较', 'Compare the tradeoffs before selecting')
    case 'missing-evidence': return tr('候选缺少可核对的参数', 'Candidate specifications are incomplete')
    case 'unmet': return tr('候选不满足已指定条件', 'Candidates do not meet the requirements')
    default: return tr('当前行判定受阻或候选池不完整', 'Row blocked or candidate pool incomplete')
  }
}

export function useBomSelection(
  { application, sessionView, busy, act, loadRun, currentRun }: SelectionActions,
  { files, saveSelectionExport, candidateRowsOf }: Pick<MaterialService, 'files' | 'saveSelectionExport'> & {
    candidateRowsOf: (decisions: readonly BusinessDecision[], rowId: string) => BusinessCandidateRow[]
  }
) {
  const { document, bomCandidateOptions, bomCandidateRun, bomCandidateRowId, bomError, bomNotice } = sessionView

  function bomRaw(row: (typeof document.value.rows)[number]): string {
    if (typeof row.source.originalRaw === 'string') return row.source.originalRaw
    const input = row.source.input as BusinessInput | undefined
    if (input?.kind === 'bom') {
      if (input.input.context === 'FULL_BOM_ROW') return input.input.text
      return input.input.fields.map((field) => `${field.name}:${field.value}`).join(' ')
    }
    const cells = Array.isArray(row.source.cells) ? row.source.cells : []
    return cells
      .map((cell) =>
        cell && typeof cell === 'object' && 'display' in cell ? String(cell.display) : ''
      )
      .filter(Boolean)
      .join(' ')
  }
  function bomCategoryOf(row: (typeof document.value.rows)[number]): string | null {
    const category = row.request?.category
    if (category) return PART_CATEGORY_LABELS[category]
    const input = row.source.input as BusinessInput | undefined
    if (input?.kind === 'bom' && input.input.category)
      return PART_CATEGORY_LABELS[input.input.category]
    return null
  }
  const rowsById = computed(() => new Map(document.value.rows.map((row) => [row.id, row])))
  const bomRowReasons = ref<Record<string, { runId: string; reason: string }>>({})
  function recordBomRowReasons(rowIds: readonly string[], reasons: Readonly<Record<string, string>>): void {
    const next = { ...bomRowReasons.value }
    for (const id of rowIds) {
      const reason = reasons[id]
      const runId = rowsById.value.get(id)?.lastRun?.id
      if (reason && runId) next[id] = { runId, reason }
      else delete next[id]
    }
    bomRowReasons.value = next
  }
  const visibleIds = ref<readonly string[]>([])
  function setVisibleBomRows(ids: readonly string[]): void {
    visibleIds.value = ids
  }
  const liveBomRows = computed<BomRowView[]>(() => {
    const jobs = new Set(document.value.jobs.flatMap((job) => job.state === 'running' ? job.rowIds : []))
    return document.value.rows
      .filter(
        (row) =>
          (row.entry === 'bom' || row.entry === 'import') &&
          typeof row.source.selectionOf !== 'string'
      )
      .map((row, index) => {
        const run = application.view(row.id)
        const selection = row.selection
        const lastRun = row.lastRun
        const running = jobs.has(row.id)
        const eda = row.source.eda as { excluded: boolean; issues: readonly string[] } | undefined
        const status = eda?.excluded ? t('materials.bom-status-dnp') : !lastRun && eda?.issues.length ? t('materials.bom-status-review') : running ? t('materials.bom-status-running')
          : lastRun?.summary.replacementOutcome === 'failed' ? t('materials.bom-status-failed-kept')
          : lastRun?.summary.replacementOutcome === 'unprocessed' ? t('materials.bom-status-unprocessed-kept')
          : lastRun?.state === 'partial' ? t('materials.bom-status-partial')
          : lastRun?.state === 'failed' ? lastRun.summary.outcome === 'failed' ? t('materials.bom-status-failed') : t('materials.bom-status-blocked')
          : lastRun?.state === 'cancelled' ? t('materials.bom-status-cancelled')
          : lastRun?.state === 'interrupted' ? t('materials.bom-status-unprocessed')
          : selection?.trust === 'catalog-verified' ? t('materials.bom-status-verified')
          : selection?.trust === 'unverified' ? t('materials.bom-status-draft')
          : selection?.trust === 'history-only' ? t('materials.source-history-record')
          : lastRun?.state === 'completed' ? t('materials.bom-status-completed')
          : t('materials.bom-status-pending')
        const category = bomCategoryOf(row)
        const hasRunWarning =
          lastRun?.state === 'failed' ||
          lastRun?.state === 'partial' ||
          lastRun?.summary.replacementOutcome === 'failed'
        const dcrWarning = selection ? inductorDcrWarning(selection.fact.entry, selection.fact.evidence.invalidDcr === true) : null
        const pending = !eda?.excluded && (selection?.trust !== 'catalog-verified' || hasRunWarning || Boolean(dcrWarning))
        const rowReason =
          (lastRun && bomRowReasons.value[row.id]?.runId === lastRun.id
            ? bomRowReasons.value[row.id].reason
            : undefined) ??
          (typeof lastRun?.summary.reason === 'string' ? lastRun.summary.reason : undefined)
        return {
          id: row.id,
          ordinal: typeof row.source.rowNumber === 'number' ? row.source.rowNumber : index + 1,
          raw: bomRaw(row),
          category: category ?? '未识别',
          recognized: category !== null,
          status,
          pending,
          warning: dcrWarningText(dcrWarning),
          pendingReason: pending ? (dcrWarningText(dcrWarning) || (rowReason ? pendingReason(rowReason) : status)) : '',
          matchedPartNumber: selection?.fact.entry.partNumber ?? '',
          selectionIdentity: selection?.fact.identity ?? '',
          selectionTrust: selection?.trust ?? null,
          trustTone:
            !category || eda?.issues.length || hasRunWarning ? 'warning' : selectionTone(selection),
          matchedDescription: selection ? buildEntrySummary(selection.fact.entry) : '',
          candidateCount: run && lastRun?.id === run.id ? run.availableCount : 0,
          hasSelection: Boolean(selection),
          canRun: Boolean(row.source.input)
        }
      })
  })
  // The table keeps its initial running rows during a batch. Worker progress still
  // commits to the workspace; avoid rebuilding 100 expensive table rows on each flush.
  const batchRows = shallowRef<BomRowView[] | null>(null)
  const bomRows = computed(() => batchRows.value ?? liveBomRows.value)
  const bomOptionsView = computed<Record<string, BomCandidateOption[]>>(() => {
    const result: Record<string, BomCandidateOption[]> = {}
    for (const [rowId, rows] of Object.entries(bomCandidateOptions.value))
      result[rowId] = rows.map((row) => ({
        identity: row.decision.fact.identity,
        label: `${row.decision.fact.entry.partNumber} · ${canonicalManufacturerName(
          row.decision.fact.entry.manufacturer,
          row.decision.fact.entry.category
        )} · ${entrySummaryFor(row.decision) || t('materials.specs-not-provided')}`
      }))
    return result
  })

  // Observe primitive run identities, not every document write. Cancelling a page
  // stops its serial reads; its one in-flight IPC result can no longer publish.
  const visibleRuns = computed(() => JSON.stringify(busy.value ? [] : visibleIds.value.map((id) =>
    [id, rowsById.value.get(id)?.lastRun?.id ?? null]
  )))
  watch(visibleRuns, async (_, __, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    const snapshot = visibleRuns.value
    const isCurrentPage = () => active && visibleRuns.value === snapshot
    bomCandidateOptions.value = {}
    if (busy.value) return
    for (const id of visibleIds.value) {
      if (!isCurrentPage()) return
      const view = application.view(id)
      if (!view?.availableCount || rowsById.value.get(id)?.lastRun?.id !== view.id) continue
      try {
        const decisions = await application.page(id, 0, 8)
        if (!isCurrentPage()) return
        if (application.view(id)?.id !== view.id) continue
        bomCandidateOptions.value = { ...bomCandidateOptions.value, [id]: candidateRowsOf(decisions, id) }
      } catch (reason) {
        if (!isCurrentPage()) return
        bomError.value = reason instanceof Error ? reason.message : String(reason)
      }
    }
  }, { immediate: true })

  function requireRowRun(rowId: string): BusinessRunView {
    const existing = application.view(rowId)
    if (!existing || existing.blocked || rowsById.value.get(rowId)?.lastRun?.id !== existing.id)
      throw new Error('row-pool-not-loaded')
    return existing
  }

  async function batchBom(text: string, category: PartCategory | null): Promise<void> {
    if (busy.value) return
    bomError.value = ''
    bomNotice.value = ''
    batchRows.value = liveBomRows.value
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
          const stop = watch(document, (next) => {
            if (!captured && isSessionCurrent() && next.jobs.some((job) =>
              job.state === 'running' && !existingJobs.has(job.id)
            )) {
              captured = true
              batchRows.value = liveBomRows.value
            }
          }, { flush: 'sync' })
          const batch = await application.runBomBatch(text, category, imported)
            .finally(stop)
          if (!isSessionCurrent()) return
          const { rowIds, textCount, summary, failure } = batch
          if (!summary.complete) {
            if (isCurrent()) {
              bomNotice.value = summary.total === 0 ? '没有可匹配的 BOM 行'
                : `BOM 匹配未全部完成：共 ${summary.total} 行，完成 ${summary.completed}、部分完成 ${summary.partial}、受阻 ${summary.blocked}、失败 ${summary.failed}、取消 ${summary.cancelled}、未处理 ${summary.unprocessed}`
              if (failure) bomError.value = failure.cause instanceof Error ? failure.cause.message : String(failure.cause)
            }

            if (!summary.total || failure || batch.cancelled || !summary.completed) return
          }
          const result = await application.applyBomRows(rowIds, batch)
          if (!isCurrent()) return
          recordBomRowReasons(rowIds, result.rowReasons)
          if (result.stopped) bomError.value = `自动选用已停止，未处理 ${result.unprocessed} 行（${result.stopped}）`
          const { drafted, selected: confirmed, retained } = result
          if (summary.complete) {
            if (textCount && imported.length)
              bomNotice.value = `已完成 ${textCount} 行文本与 ${imported.length} 行导入 BOM 匹配`
            else if (textCount) bomNotice.value = `已完成 ${textCount} 行 BOM 匹配`
            else bomNotice.value = `已完成 ${imported.length} 行导入 BOM 匹配`
          }
          const parts = [`自动填入草稿 ${drafted} 行`]
          if (confirmed > 0) parts.push(`已核验应用 ${confirmed} 行`)
          if (retained > 0) parts.push(`沿用原选型 ${retained} 行`)
          if (result.blocked) parts.push(`受阻 ${result.blocked} 行`)
          if (result.exhausted) parts.push(`无合格候选 ${result.exhausted} 行`)
          if (result.failed) parts.push(`失败 ${result.failed} 行`)
          if (result.firstReason) parts.push(pendingReason(result.firstReason))
          bomNotice.value += `（${parts.join('，')}）`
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

  async function importRows(source: ImportSource): Promise<void> {
    await act(
      async (isCurrent, isSessionCurrent) => {
        const { signal } = new AbortController()
        const mapped = source.kind === 'file' && source.mapped
        const layout = mapped ? await configureBomLayout() : undefined
        if (layout === null || !isSessionCurrent()) return
        const result = source.kind === 'drop'
          ? await files.consume(source.token, signal)
          : await files.choose(signal, layout, source.kind === 'file')
        if (!isSessionCurrent()) return
        if (!result) {
          if (isCurrent()) bomNotice.value = '已取消导入'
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
          if (report.status === 'unsupported') {
            bomNotice.value = `历史选型格式不支持：读取 0 行，未支持 ${report.unsupportedCount} 行`
            if (report.diagnostics.length) bomError.value = report.diagnostics.join('；')
            return
          }
          bomNotice.value = `历史记录：可读取 ${report.supportedCount} 行，未支持 ${report.unsupportedCount} 行；仅作历史展示，不产生新确认资格`
          return
        }
        const needsReview = mapped || previewBomColumns(result.sheet).some((column) => column.ambiguous)
        const roles = needsReview ? await confirmBomColumns(result.sheet, layout?.preset) : undefined
        if (roles === null || !isSessionCurrent()) return
        const ids = await application.importSheet(
          artifact, result.sheet, source.kind === 'file' ? source.category ?? undefined : undefined, roles, layout?.preset
        )

        if (!isCurrent()) return
        bomNotice.value = `已导入 ${ids.length} 行，保留来源列与物理行号`
      },
      (reason) => (bomError.value = reason),
      'bom'
    )
  }

  async function runBomRow(rowId: string): Promise<void> {
    await act(
      async (isCurrent) => {
        await application.runRow(rowId)
        recordBomRowReasons([rowId], {})

        const run = application.view(rowId)
        if (!isCurrent()) return
        bomNotice.value = run?.blocked
          ? '该行判定受阻；请查看诊断'
          : run?.complete
            ? `已判定 · ${run.availableCount} 条候选`
            : `部分完成 · ${run?.availableCount ?? 0} 条候选`
      },
      (reason) => (bomError.value = reason)
    )
  }
  async function openBomCandidates(rowId: string): Promise<void> {
    await act(
      async () => {
        await requireRowRun(rowId)
        bomCandidateRun.value = currentRun(await loadRun(rowId))
        bomCandidateRowId.value = rowId

      },
      (reason) => (bomError.value = reason)
    )
  }
  function closeBomCandidates(): void {
    bomCandidateRun.value = null
    bomCandidateRowId.value = ''
  }
  async function autoBomRow(rowId: string): Promise<void> {
    await act(
      async (isCurrent) => {
        await requireRowRun(rowId)
        const result = await application.autoApply(rowId)
        if (!isCurrent()) return
        recordBomRowReasons([rowId], result.reason ? { [rowId]: result.reason } : {})
        bomNotice.value =
          result.outcome === 'selected'
            ? '已自动选型并请求核验选用'
            : result.outcome === 'exhausted'
              ? '没有全部合格的自动候选'
              : result.outcome === 'retained'
                ? tr('已保留原选型', 'Kept the existing selection')
                : pendingReason(result.reason)

      },
      (reason) => (bomError.value = reason)
    )
  }
  async function autoBomSelected(ids: string[]): Promise<void> {
    await act(
      async (isCurrent) => {
        const result = await application.applyBomRows(ids)
        if (!isCurrent()) return
        recordBomRowReasons(ids, result.rowReasons)
        if (result.stopped) bomError.value = `自动选用已停止，未处理 ${result.unprocessed} 行（${result.stopped}）`
        bomNotice.value = `自动选型：选中 ${result.selected}，无合格 ${result.exhausted}，受阻 ${result.blocked}，沿用 ${result.retained}，失败 ${result.failed}`
        if (result.firstReason) bomNotice.value += `（${pendingReason(result.firstReason)}）`
      },
      (reason) => (bomError.value = reason)
    )
  }
  async function applyBomCandidate(rowId: string, identity: string): Promise<void> {
    const row = bomCandidateOptions.value[rowId]?.find(
      (candidate) => candidate.decision.fact.identity === identity
    )
    if (!row) return
    await act(
      async (isCurrent) => {
        requireRowRun(rowId)
        await application.saveDraft(
          rowId,
          row.decision,
          'BOM 行内候选选择；保留来源、原文与资格',
          row.recommendation
        )
        if (!isCurrent()) return
        bomNotice.value = '已应用 BOM 行目标（草稿）'
      },
      (reason) => (bomError.value = reason)
    )
  }
  async function manualApplyBom(rowId: string, partNumber: string): Promise<void> {
    await act(
      async (isCurrent) => {
        const found = await application.verifyAndApplySelection(
          rowId,
          partNumber,
          '人工料号按目标 BOM 原始请求经当前规则判定验证并应用；保留来源与资格'
        )

        if (!isCurrent()) return
        bomNotice.value = `已验证并应用 ${found.fact.entry.partNumber}（草稿；库内核验选用需另行执行）`
      },
      (reason) => (bomError.value = reason)
    )
  }
  const hasEdaRows = computed(() => document.value.rows.some((row) => row.source.eda))
  async function exportEdaReview(): Promise<void> {
    await act(async (isCurrent, isSessionCurrent) => {
      const rows = document.value.rows.flatMap((row): AuditedEdaRow[] => {
        const eda = row.source.eda as Pick<AuditedEdaRow, 'preset' | 'excluded' | 'issues'> | undefined
        if (!eda || !Array.isArray(row.source.cells) || typeof row.source.rowNumber !== 'number' ||
          typeof row.source.artifactId !== 'string') return []
        return [{ ...eda, cells: row.source.cells as AuditedEdaRow['cells'], rowNumber: row.source.rowNumber,
          artifactId: row.source.artifactId, selectedPartNumber: row.selection?.fact.entry.partNumber ?? '',
          columnRoles: row.source.columnRoles as AuditedEdaRow['columnRoles'] }]
      })
      if (!rows.length) return
      const matrix = edaReviewTable(rows)
      const result = await files.export(matrix.headers, matrix.rows, 'csv')
      if (!isSessionCurrent()) return
      const saved = await saveSelectionExport('derate-bom-review.csv', result.bytes)
      if (isCurrent()) bomNotice.value = saved ? '已导出 BOM 审核表' : '已取消保存'
    }, (reason) => { bomError.value = reason }, 'bom')
  }
  return {
    bomRows, bomOptionsView, setVisibleBomRows, hasEdaRows, exportEdaReview, batchBom, runBomRow, openBomCandidates, closeBomCandidates,
    autoBomRow, autoBomSelected, applyBomCandidate, manualApplyBom,
    importBomFile: (category: PartCategory | null) => importRows({ kind: 'file', category }),
    importBomMapped: (category: PartCategory | null) => importRows({ kind: 'file', category, mapped: true }),
    importBomToken: (token: string) => importRows({ kind: 'drop', token }),
    importSelectionImport: () => importRows({ kind: 'history' })
  }
}
