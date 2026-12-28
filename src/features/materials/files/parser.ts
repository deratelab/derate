/** Material file codec. Invoked in a disposable Worker after native resource preflight. */
import {
  FILE_LIMITS,
  checkShape,
  checkText,
  type ExportedTable,
  type ImportedSheet
} from './contract'
import { inferBomHeader } from './bom-columns'
import { rejectLegacyXls, type SpreadsheetFileFormat } from '@/shared/spreadsheet'

export { FILE_LIMITS } from './contract'
export type { ImportedSheet, SourceCell, SourceRow } from './contract'
export type FileFormat = SpreadsheetFileFormat

export interface ImportLayout {
  readonly encoding?: 'utf-8' | 'gbk' | 'utf-16le'
  readonly separator?: ',' | ';' | '\t'
  readonly headerRow?: number
  readonly worksheet?: string
}
function decodeText(bytes: Uint8Array, selected?: ImportLayout['encoding']): string {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) throw new Error('file-encoding-invalid')
  const bom =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
        ? 'utf-8'
        : undefined
  const length = Math.min(bytes.length, 512)
  let oddZeros = 0,
    evenZeros = 0
  for (let i = 0; i < length; i++) {
    if (bytes[i] === 0) i % 2 ? oddZeros++ : evenZeros++
  }
  if (bom && selected && selected !== bom) throw new Error('file-encoding-conflict')
  const names = [
    selected ??
      bom ??
      (oddZeros > 2 && oddZeros * 4 >= length && evenZeros === 0 ? 'utf-16le' : 'utf-8')
  ]
  if (!bom && !selected && names[0] === 'utf-8') names.push('gbk')
  for (const name of names) {
    if (name === 'gbk') {
      // WHATWG implementations may accept private-use single bytes. Reject malformed
      // multibyte sequences before decoding instead of inferring a permissive codepage.
      let wellFormed = true
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] < 0x80) continue
        const lead = bytes[i],
          trail = bytes[++i]
        if (
          lead < 0x81 ||
          lead > 0xfe ||
          trail === undefined ||
          trail < 0x40 ||
          trail > 0xfe ||
          trail === 0x7f
        ) {
          wellFormed = false
          break
        }
      }
      if (!wellFormed) continue
    }
    try {
      const text = new TextDecoder(name, { fatal: true }).decode(bytes)
      if (!text.includes('\0')) return text
    } catch {
      /* Try the next strictly decodable encoding. */
    }
  }
  throw new Error('file-encoding-invalid')
}
/** Strict quoted delimited text without formula execution or value coercion. */
function delimited(text: string, separator: string): { fields: string[]; line: number }[] {
  const rows: { fields: string[]; line: number }[] = []
  let physical = 1,
    start = 1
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
    rows.push({ fields: row, line: start })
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
      } else {
        value += ch
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) physical++
      }
    } else if (ch === '"' && !value && !closed) {
      quoted = true
    } else if (ch === separator) {
      cell()
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      line()
      start = ++physical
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
function inferDelimiter(
  text: string,
  fallback: ',' | ';' | '\t'
): { fields: string[]; line: number }[] {
  type Candidate = {
    rows: { fields: string[]; line: number }[]
    headerCols: number
    consistentFromHeader: boolean
    consistentAll: boolean
    matchRatio: number
  }
  const candidates: Candidate[] = []
  for (const separator of [',', ';', '\t'] as const) {
    try {
      const rows = delimited(text, separator)
      const nonEmpty = rows.filter((row) => row.fields.some((cell) => cell.trim() !== ''))
      if (!nonEmpty.some((row) => row.fields.length > 1)) continue
      const headerIdx = inferBomHeader(rows.slice(0, 16).map((row) => row.fields))
      const headerCols = rows[headerIdx]?.fields.length ?? 0
      const bodyFromHeader = rows
        .slice(headerIdx)
        .filter((row) => row.fields.some((cell) => cell.trim() !== ''))
      const matchedFromHeader =
        headerCols > 1 ? bodyFromHeader.filter((row) => row.fields.length === headerCols).length : 0
      const matchedAll =
        headerCols > 1 ? nonEmpty.filter((row) => row.fields.length === headerCols).length : 0
      candidates.push({
        rows,
        headerCols,
        consistentFromHeader:
          headerCols > 1 &&
          bodyFromHeader.length > 0 &&
          matchedFromHeader === bodyFromHeader.length,
        consistentAll: headerCols > 1 && nonEmpty.length > 0 && matchedAll === nonEmpty.length,
        matchRatio: nonEmpty.length ? matchedAll / nonEmpty.length : 0
      })
    } catch (reason) {
      if (!(reason instanceof Error) || reason.message !== 'file-delimited-invalid') throw reason
    }
  }
  if (candidates.length === 0) return delimited(text, fallback)
  if (candidates.length === 1) return candidates[0].rows

  const pickUnique = (pool: Candidate[]): Candidate[] => (pool.length ? pool : candidates)
  const withHeader = pickUnique(candidates.filter((c) => c.headerCols > 1))
  const consistent = pickUnique(withHeader.filter((c) => c.consistentFromHeader))
  const fullyConsistent = consistent.filter((c) => c.consistentAll)
  const pool = fullyConsistent.length ? fullyConsistent : consistent
  if (pool.length === 1) return pool[0].rows

  const bestRatio = Math.max(...pool.map((c) => c.matchRatio))
  const tied = pool.filter((c) => Math.abs(c.matchRatio - bestRatio) < 1e-9)
  if (tied.length === 1) return tied[0].rows
  throw new Error('file-delimiter-ambiguous')
}

export async function parseImport(
  bytes: Uint8Array,
  format: FileFormat,
  layout: ImportLayout = {}
): Promise<ImportedSheet> {
  if (bytes.byteLength > FILE_LIMITS.bytes) throw new Error('file-limit')
  rejectLegacyXls(bytes, format)
  if (format === 'xlsx') {
    const { readWorkbook } = await import('./xlsx-codec')
    return readWorkbook(bytes, layout)
  }
  if (format !== 'csv' && format !== 'tsv') throw new Error('file-format-unsupported')
  const text = decodeText(bytes, layout.encoding)
  const fallback = format === 'csv' ? ',' : '\t'
  const data =
    layout.separator || format === 'tsv'
      ? delimited(text, layout.separator ?? fallback)
      : inferDelimiter(text, fallback)
  const columnCount = data.reduce((max, row) => Math.max(max, row.fields.length), 0)
  checkShape(data.length, columnCount)
  const index =
    layout.headerRow === undefined
      ? inferBomHeader(data.slice(0, 16).map((row) => row.fields))
      : data.findIndex((row) => row.line === layout.headerRow)
  if (index < 0) throw new Error('file-header-invalid')
  const header = Array.from({ length: columnCount }, (_, i) => data[index]?.fields[i] ?? '')
  return {
    header,
    columnCount,
    diagnostics: [],
    rows: data.slice(index + 1).map(({ fields, line }) => ({
      rowNumber: line,
      cells: header.map((name, column) => ({
        column,
        name,
        rawValue: fields[column] ?? null,
        display: fields[column] ?? '',
        empty: fields[column] === undefined || fields[column] === ''
      }))
    }))
  }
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
