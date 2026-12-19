/** Material file codec. Invoked in a disposable Worker after native resource preflight. */
import { FILE_LIMITS, checkShape, checkText, type ExportedTable, type ImportedSheet } from './contract'
import { rejectLegacyXls, type SpreadsheetFileFormat } from './format'

export { FILE_LIMITS } from './contract'
export type { ImportedSheet, SourceCell, SourceRow } from './contract'
export type FileFormat = SpreadsheetFileFormat | 'tsv'

/** Strict quoted delimited text; no type inference, formula execution or delimiter guessing. */
function delimited(text: string, separator: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  let closed = false
  let maxColumns = 0
  function cell() {
    row.push(checkText(value))
    value = ''
    closed = false
    if (row.length > FILE_LIMITS.columns) throw new Error('file-shape-limit')
  }
  function line() {
    cell()
    rows.push(row)
    maxColumns = Math.max(maxColumns, row.length)
    checkShape(rows.length, maxColumns)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else value += ch
    } else if (ch === '"' && !value && !closed) {
      quoted = true
    } else if (ch === separator) {
      cell()
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      line()
    } else {
      if (closed || ch === '"') throw new Error('file-delimited-invalid')
      value += ch
    }
    if (value.length > FILE_LIMITS.text) throw new Error('file-text-limit')
  }
  if (quoted) throw new Error('file-delimited-invalid')
  if (value || row.length || closed) line()
  return rows
}
export async function parseImport(bytes: Uint8Array, format: FileFormat): Promise<ImportedSheet> {
  if (bytes.byteLength > FILE_LIMITS.bytes) throw new Error('file-limit')
  rejectLegacyXls(bytes, format)
  if (format !== 'xlsx') {
    if (format !== 'csv' && format !== 'tsv') throw new Error('file-format-unsupported')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
    const data = delimited(text, format === 'csv' ? ',' : '\t')
    const columnCount = Math.max(0, ...data.map((row) => row.length))
    checkShape(data.length, columnCount)
    const header = Array.from({ length: columnCount }, (_, i) => data[0]?.[i] ?? '')
    return {
      header,
      columnCount,
      diagnostics: [],
      rows: data.slice(1).map((row, index) => ({
        rowNumber: index + 2,
        cells: header.map((name, column) => ({
          column,
          name,
          rawValue: row[column] ?? null,
          display: row[column] ?? '',
          empty: row[column] === undefined || row[column] === ''
        }))
      }))
    }
  }
  const { readWorkbook } = await import('./xlsx-codec')
  return readWorkbook(bytes)
}

export async function exportTable(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  format: FileFormat
): Promise<ExportedTable> {
  checkShape(rows.length + 1, header.length)
  if (rows.some((row) => row.length !== header.length)) throw new Error('file-columns-invalid')
  const data = [header, ...rows].map((row) => row.map(checkText))
  if (format === 'xlsx') {
    const { writeWorkbook } = await import('./xlsx-codec')
    return writeWorkbook(data)
  }
  if (format !== 'csv' && format !== 'tsv') throw new Error('file-format-unsupported')
  let escaped = false
  const separator = format === 'csv' ? ',' : '\t'
  const text =
    '\uFEFF' +
    data
      .map((row) =>
        row
          .map((value) => {
            if (/^[\s\u0000-\u001f]*[=+\-@]/.test(value)) {
              value = "'" + value
              escaped = true
            }
            return '"' + value.replace(/"/g, '""') + '"'
          })
          .join(separator)
      )
      .join('\r\n')
  const bytes = new TextEncoder().encode(text)
  if (bytes.byteLength > FILE_LIMITS.bytes) throw new Error('file-limit')
  return { bytes, diagnostics: escaped ? ['formula-like-text-prefixed'] : [] }
}
