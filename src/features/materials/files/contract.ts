import { MAX_FILE_BYTES } from '@/shared/spreadsheet'

/** File-resource invariants shared by the text and workbook codecs. */
export const FILE_LIMITS = Object.freeze({
  bytes: MAX_FILE_BYTES,
  rows: 20_000,
  columns: 256,
  cells: 250_000,
  text: 16_384
})

export interface SourceCell {
  readonly column: number
  /** Absolute, one-based worksheet column when the used range does not start at A. */
  readonly sourceColumn?: number
  readonly name: string
  readonly rawValue: string | number | boolean | null
  readonly display: string
  readonly empty: boolean
  readonly formula?: string
}
export interface SourceRow {
  readonly rowNumber: number
  readonly cells: readonly SourceCell[]
}
export interface ImportedSheet {
  readonly header: readonly string[]
  readonly columnCount: number
  readonly rows: readonly SourceRow[]
  readonly diagnostics: readonly string[]
}
export interface ExportedTable {
  readonly bytes: Uint8Array
  readonly diagnostics: readonly string[]
}

export function checkText(value: string): string {
  if (value.length > FILE_LIMITS.text) throw new Error('file-text-limit')
  return value
}

export function checkShape(rows: number, columns: number): void {
  if (rows > FILE_LIMITS.rows) throw new Error('file-shape-limit:rows')
  if (columns > FILE_LIMITS.columns) throw new Error('file-shape-limit:columns')
  if (rows * columns > FILE_LIMITS.cells) throw new Error('file-shape-limit:cells')
}
