import { computed, ref } from 'vue'
import type { SelectionColumnKey } from '@/features/materials/part-number/selection-columns'
import type { MaterialService } from '@/features/materials'
import { businessSelectionOutput } from '@/features/materials/selection-output'
import type { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import type { SelectionActions } from './selectionActions'

type SelectionOutputPort = Pick<MaterialService, 'application' | 'files' | 'saveSelectionExport'> &
  Pick<SelectionActions, 'sessionView' | 'act'> & {
    settingsStore: Pick<ReturnType<typeof useDesktopSettingsStoreWithOut>, 'applySelectionColumns'>
  }

/** Drawer and output effects; rows and selection mutations remain owned by WorkbenchSession. */
export function useSelectionOutput({ sessionView, application, files, saveSelectionExport, settingsStore, act }: SelectionOutputPort) {
  const { document, error, notice } = sessionView
  const resultDrawerVisible = ref(false)
  const resultColumnKeys = computed<SelectionColumnKey[]>(() => [...document.value.settings.columns])
  const selectionCount = computed(() => document.value.rows.filter((row) => row.selection).length)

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
        const saved = await saveSelectionExport(`选型清单.${format}`, result.bytes)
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

  return {
    resultDrawerVisible, resultColumnKeys, selectionCount, updateColumns, confirmSelection,
    removeSelection, clearSelections, exportSelection, copySelection
  }
}
