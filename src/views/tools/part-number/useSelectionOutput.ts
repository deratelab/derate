import { materialOutputDiagnostic } from './materialFeedback'
import { t } from '@/composables/useLocale'
import { computed, ref } from 'vue'
import type { SelectionColumnKey } from '@/features/materials/part-number/selection-columns'
import type { MaterialService } from '@/features/materials'
import { inductorDcrWarning } from '@/domain/part-number'
import { dcrWarningText } from './panels/businessCandidateDisplay'
import {
  businessSelectionOutput,
  isActiveSelectionResult
} from '@/features/materials/selection-output'
import type { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import type { SelectionActions } from './selectionActions'

type SelectionOutputPort = Pick<MaterialService, 'application' | 'files' | 'saveSelectionExport'> &
  Pick<SelectionActions, 'sessionView' | 'act'> & {
    settingsStore: Pick<ReturnType<typeof useDesktopSettingsStoreWithOut>, 'applySelectionColumns'>
  }

/** Drawer and output effects; rows and selection mutations remain owned by WorkbenchSession. */
export function useSelectionOutput({
  sessionView,
  application,
  files,
  saveSelectionExport,
  settingsStore,
  act
}: SelectionOutputPort) {
  const { document, error, notice } = sessionView
  const resultDrawerVisible = ref(false)
  const resultColumnKeys = computed<SelectionColumnKey[]>(() => [
    ...document.value.settings.columns
  ])
  const selectionCount = computed(
    () => document.value.rows.filter((row) => isActiveSelectionResult(row.selection)).length
  )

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
      notice.value = () =>
        t('materials.applied-verified-catalog-record-and-retained-source-snapshot')
    })
  }
  async function removeSelection(rowId: string): Promise<void> {
    await act(async (isCurrent) => {
      await application.removeSelection(rowId)
      if (!isCurrent()) return
      notice.value = () =>
        t('materials.removed-active-selection-original-query-source-rows-and-confirmation-history')
    })
  }
  async function clearSelections(): Promise<void> {
    await act(async (isCurrent) => {
      const result = await application.clearSelections()
      if (!isCurrent()) return
      notice.value = () =>
        t('materials.cleared-active-selection', { removed: String(result.removed) }) +
        (result.retained
          ? t('materials.retained-verified-history', { retained: String(result.retained) })
          : '')
    })
  }
  function warningCodes() {
    return [
      ...new Set(
        document.value.rows.flatMap((row) =>
          isActiveSelectionResult(row.selection)
            ? [
                inductorDcrWarning(
                  row.selection.fact.entry,
                  row.selection.fact.evidence.invalidDcr === true
                )
              ]
            : []
        )
      )
    ].filter((code): code is NonNullable<typeof code> => code !== null)
  }
  async function exportSelection(format: 'csv' | 'xlsx'): Promise<void> {
    await act(
      async (isCurrent, isSessionCurrent) => {
        const warnings = warningCodes()
        const matrix = businessSelectionOutput(document.value)
        const result = await files.export(matrix.headers, matrix.rows, format)
        if (!isSessionCurrent()) return
        const saved = await saveSelectionExport(`选型清单.${format}`, result.bytes)
        if (!isCurrent()) return
        const diagnostics = [...result.diagnostics]
        notice.value = () =>
          saved
            ? [
                t('materials.exported', { format: String(format) }),
                ...warnings.map(dcrWarningText),
                ...diagnostics.map(materialOutputDiagnostic)
              ]
                .filter(Boolean)
                .join(' · ')
            : t('materials.export-canceled')
      },
      (reason) => {
        error.value = reason
      }
    )
  }
  async function copySelection(): Promise<void> {
    await act(
      async (isCurrent, isSessionCurrent) => {
        const warnings = warningCodes()
        const matrix = businessSelectionOutput(document.value)
        if (!matrix.rows.length) return
        const result = await files.export(matrix.headers, matrix.rows, 'tsv')
        if (!isSessionCurrent()) return
        const text = new TextDecoder().decode(result.bytes).replace(/^\uFEFF/, '')
        const outcome = await writeTextToClipboard(text)
        if (!isCurrent()) return
        if (!outcome.ok) throw new Error('copy-failed')
        const diagnostics = [...result.diagnostics]
        const length = String(matrix.rows.length)
        notice.value = () =>
          [
            t('materials.copied-selection-results-to-clipboard', {
              length
            }),
            ...warnings.map(dcrWarningText),
            ...diagnostics.map(materialOutputDiagnostic)
          ]
            .filter(Boolean)
            .join(' · ')
      },
      (reason) => {
        error.value = reason
      }
    )
  }

  return {
    resultDrawerVisible,
    resultColumnKeys,
    selectionCount,
    updateColumns,
    confirmSelection,
    removeSelection,
    clearSelections,
    exportSelection,
    copySelection
  }
}
