/** Readable exported Selection records are history, never new SKU/authority evidence. */
import type { ImportedSheet, SourceRow } from './files/parser'
import type { BusinessRow, BusinessSource } from './workbench-session'
import { PART_CATEGORY_LABELS } from '../../data/part-number/category-labels'
import { SELECTION_COLUMN_DEFS } from '../../data/part-number/selection-columns'
import type { PartCategory } from '../../data/part-number/types'

export interface SelectionImportReport {
  readonly status: 'history-only' | 'unsupported'
  readonly format: string
  readonly rows: readonly BusinessRow[]
  readonly supportedCount: number
  readonly unsupportedCount: number
  readonly diagnostics: readonly string[]
}
const categories = Object.entries(PART_CATEGORY_LABELS) as [PartCategory, string][]
const labels = new Set([
  ...SELECTION_COLUMN_DEFS.filter((column) => column.key !== 'actions').map(
    (column) => column.label
  ),
  '规格'
])
export function readSelectionImport(
  source: BusinessSource,
  sheet: ImportedSheet
): SelectionImportReport {
  const header = sheet.header
  if (
    !header.includes('料号') ||
    !header.includes('类别') ||
    new Set(header).size !== header.length ||
    header.some((name) => !labels.has(name))
  )
    return {
      status: 'unsupported',
      format: 'selection-export',
      rows: [],
      supportedCount: 0,
      unsupportedCount: sheet.rows.length,
      diagnostics: ['selection-columns-unsupported-or-ambiguous']
    }
  let supportedCount = 0
  let unsupportedCount = 0
  const rows = sheet.rows.map((row: SourceRow): BusinessRow => {
    const originalExportRow: Record<string, string> = {}
    for (const cell of row.cells) originalExportRow[header[cell.column]] = cell.display
    const category = categories.find(
      ([key, label]) => originalExportRow['类别'] === label || originalExportRow['类别'] === key
    )?.[0]
    const partNumber = originalExportRow['料号'] ?? ''
    const manufacturer = originalExportRow['厂商'] ?? ''
    const supported = Boolean(category && partNumber)
    supported ? supportedCount++ : unsupportedCount++
    const identity = `selection-import:${source.sha256}:${row.rowNumber}`
    return {
      id: `${source.id}:${row.rowNumber}`,
      entry: 'import',
      source: {
        artifactId: source.id,
        rowNumber: row.rowNumber,
        cells: row.cells,
        originalExportRow,
        status: supported ? 'history-only' : 'unsupported',
        format: 'selection-visible-columns-v1'
      },
      request: null,
      ruleEvidence: [],
      selection: supported
        ? {
            userSelection: 'selected',
            trust: 'history-only',
            manual: true,
            reason: '历史导出记录；原始分数/推荐不作为新确认资格',
            recommended: false,
            fact: {
              identity,
              source: 'history-only',
              parameterSupport: 'opaque',
              entry: {
                partNumber,
                manufacturer,
                category: category!,
                series: '',
                description: originalExportRow['料号描述'] ?? '',
                keywords: [],
                specs: {}
              },
              evidence: {
                artifactId: source.id,
                sha256: source.sha256,
                rowNumber: row.rowNumber,
                originalExportRow
              }
            }
          }
        : null
    }
  })
  return {
    status: 'history-only',
    format: 'selection-visible-columns-v1',
    rows,
    supportedCount,
    unsupportedCount,
    diagnostics: unsupportedCount ? ['unsupported-history-rows-retained'] : []
  }
}
