/** Readable exported Selection records are history, never new SKU/authority evidence. */
import type { ImportedSheet, SourceRow } from './files/parser'
import type { BusinessRow, BusinessSource } from './workbench-session'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import {
  SELECTION_COLUMN_DEFS,
  selectionImportColumn,
  type SelectionColumnKey
} from './part-number/selection-columns'
import type { PartCategory } from '@/domain/part-number/types'

export interface SelectionImportReport {
  readonly status: 'history-only' | 'unsupported'
  readonly format: string
  readonly rows: readonly BusinessRow[]
  readonly supportedCount: number
  readonly unsupportedCount: number
  readonly diagnostics: readonly string[]
}
const exportCategoryAliases = new Map<string, PartCategory>(
  Object.entries(PART_CATEGORY_LABELS).flatMap(([key, label]) => [
    [key.toLowerCase(), key as PartCategory],
    [label.toLowerCase(), key as PartCategory]
  ])
)
const englishExportCategories: Readonly<Record<string, PartCategory>> = {
  capacitor: 'mlcc',
  'capacitor (mlcc)': 'mlcc',
  'dc/dc': 'dcdc',
  'dc-dc': 'dcdc',
  charger: 'charger',
  'charge management': 'charger',
  'battery charging': 'charger'
}
for (const [label, category] of Object.entries(englishExportCategories)) {
  exportCategoryAliases.set(label, category)
}
export function readSelectionImport(
  source: BusinessSource,
  sheet: ImportedSheet
): SelectionImportReport {
  const header = sheet.header
  const columns = header.map(selectionImportColumn)
  if (
    !columns.includes('partNumber') ||
    !columns.includes('category') ||
    columns.includes(undefined) ||
    new Set(columns).size !== columns.length
  ) {
    return {
      status: 'unsupported',
      format: 'selection-export',
      rows: [],
      supportedCount: 0,
      unsupportedCount: sheet.rows.length,
      diagnostics: ['selection-columns-unsupported-or-ambiguous']
    }
  }
  let supportedCount = 0
  let unsupportedCount = 0
  const rows = sheet.rows.map((row: SourceRow): BusinessRow => {
    const originalExportRow: Record<string, string> = {}
    const values: Partial<Record<SelectionColumnKey, string>> = {}
    for (const cell of row.cells) {
      const key = columns[cell.column]
      if (!key) continue
      values[key] = cell.display
      // Existing display/export history consumes the original Chinese aliases.
      const canonical = SELECTION_COLUMN_DEFS.find((column) => column.key === key)?.label
      originalExportRow[header[cell.column]] = cell.display
      if (canonical) originalExportRow[canonical] = cell.display
    }
    const category = exportCategoryAliases.get(values.category?.trim().toLowerCase() ?? '')
    const partNumber = values.partNumber ?? ''
    const manufacturer = values.manufacturer ?? ''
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
                description: values.partDescription ?? '',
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
