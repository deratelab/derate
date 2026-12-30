/** Material file codec. Invoked in a disposable Worker after native resource preflight. */
import {
  FILE_LIMITS,
  checkShape,
  checkText,
  type ExportedTable,
  type ImportedSheet
} from './contract'
import { inferBomHeader, inspectBomHeader } from './bom-columns'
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
type DelimitedRow = { fields: string[]; line: number }
type ProbedRow = DelimitedRow & { width: number; nonEmpty: boolean }
type Histogram = Map<number, number>
type DelimitedFailure =
  | 'file-delimited-invalid'
  | 'file-text-limit'
  | 'file-shape-limit:rows'
  | 'file-shape-limit:columns'
  | 'file-shape-limit:cells'
  | 'file-header-invalid'
  | 'file-header-ambiguous'

const formulaLike = /^[\s\u0000-\u001f]*[=+\-@]/
function legalDelimitedText(value: string, length: number): boolean {
  // The exporter adds exactly one literal apostrophe to prevent spreadsheet formula execution.
  // Keep the apostrophe in the imported data; only that recognized prefix may exceed the
  // original UTF-16 text budget by one code unit. Ordinary long text remains rejected.
  return (
    length <= FILE_LIMITS.text ||
    (length === FILE_LIMITS.text + 1 && value.startsWith("'") && formulaLike.test(value.slice(1)))
  )
}
function bump(histogram: Histogram, width: number, delta = 1) {
  const count = (histogram.get(width) ?? 0) + delta
  if (count) histogram.set(width, count)
  else histogram.delete(width)
}

/** One quoted-text grammar. A probe saves only the first 16 rows and width evidence;
 * the selected candidate alone is materialized. Its resource failures are retained,
 * not thrown out of the independent delimiter scan. */
function scanDelimited(text: string, separator: string, probe: boolean, headerRow?: number) {
  const rows: ProbedRow[] = []
  const widths: Histogram = new Map()
  const fromExplicit: Histogram = new Map()
  let explicitHeader: ProbedRow | undefined
  let error: DelimitedFailure | undefined
  let quoteValid = true
  let physical = 1,
    start = 1,
    rowCount = 0,
    maxColumns = 0
  let row: string[] = [],
    columns = 0,
    rowNonEmpty = false
  let value = '',
    length = 0,
    truncatedNonEmpty = false,
    quoted = false,
    closed = false
  const captureRow = () => !probe || rowCount < 16 || start === headerRow
  function fail(reason: DelimitedFailure) {
    if (!probe) throw new Error(reason)
    error ??= reason
    if (reason === 'file-delimited-invalid') quoteValid = false
  }
  function append(ch: string) {
    length++
    if (length <= FILE_LIMITS.text + 1) value += ch
    else {
      if (/\S/.test(ch)) truncatedNonEmpty = true
      fail('file-text-limit')
    }
  }
  function cell() {
    if (!legalDelimitedText(value, length)) fail('file-text-limit')
    rowNonEmpty ||= value.trim() !== '' || truncatedNonEmpty
    columns++
    if (columns > FILE_LIMITS.columns) fail('file-shape-limit:columns')
    if (captureRow() && columns <= FILE_LIMITS.columns) row.push(value)
    value = ''
    length = 0
    closed = false
    truncatedNonEmpty = false
  }
  function line() {
    cell()
    const entry = { fields: row, line: start, width: columns, nonEmpty: rowNonEmpty }
    if (probe && rowNonEmpty) {
      bump(widths, columns)
      if (explicitHeader || start === headerRow) bump(fromExplicit, columns)
    }
    if (captureRow()) {
      if (start === headerRow) explicitHeader = entry
      if (!probe || rowCount < 16) rows.push(entry)
    }
    rowCount++
    maxColumns = Math.max(maxColumns, columns)
    if (rowCount > FILE_LIMITS.rows) fail('file-shape-limit:rows')
    if (rowCount * maxColumns > FILE_LIMITS.cells) fail('file-shape-limit:cells')
    row = []
    columns = 0
    rowNonEmpty = false
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          append('"')
          i++
        } else {
          quoted = false
          closed = true
        }
      } else {
        append(ch)
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) physical++
      }
    } else if (ch === '"' && length === 0 && !closed) {
      quoted = true
    } else if (ch === separator) {
      cell()
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      line()
      start = ++physical
    } else {
      if (closed || ch === '"') {
        fail('file-delimited-invalid')
        // Broken quote grammar cannot reliably locate subsequent physical records.
        // Preserve already observed layout evidence, including this partial record.
        break
      }
      append(ch)
    }
  }
  if (quoted) fail('file-delimited-invalid')
  if (length || columns || closed || quoted) line()
  return { rows, widths, fromExplicit, explicitHeader, error, maxColumns, quoteValid }
}

function delimited(text: string, separator: string): DelimitedRow[] {
  return scanDelimited(text, separator, false).rows
}

function inferDelimiter(
  text: string,
  fallback: ',' | ';' | '\t',
  headerRow?: number
): DelimitedRow[] {
  const candidates = ([',', ';', '\t'] as const).map((separator) => {
    const scan = scanDelimited(text, separator, true, headerRow)
    const inferred = inspectBomHeader(scan.rows.map((row) => row.fields))
    const header = headerRow === undefined ? scan.rows[inferred.index] : scan.explicitHeader
    // An invalid explicit header must not remove evidence for the actual separator.
    const evidence = header ?? scan.rows[inferred.index]
    const headerCols = evidence?.width ?? 0
    let error = scan.error
    if (headerRow !== undefined && !header) error ??= 'file-header-invalid'
    else if (headerRow === undefined && inferred.ambiguous) error ??= 'file-header-ambiguous'
    const body = headerRow !== undefined && header ? scan.fromExplicit : new Map(scan.widths)
    if (headerRow === undefined || !header) {
      for (const row of scan.rows.slice(0, inferred.index)) {
        if (row.nonEmpty) bump(body, row.width, -1)
      }
    }
    const count = (histogram: Histogram) => [...histogram.values()].reduce((sum, n) => sum + n, 0)
    const all = count(scan.widths),
      after = count(body)
    return {
      separator,
      error,
      quoteValid: scan.quoteValid,
      hasExplicitHeader: Boolean(scan.explicitHeader),
      maxColumns: scan.maxColumns,
      headerCols,
      known:
        headerRow !== undefined && header
          ? inspectBomHeader([header.fields]).known
          : inferred.known,
      consistentFromHeader: headerCols > 1 && after > 0 && body.get(headerCols) === after,
      consistentAll: headerCols > 1 && all > 0 && scan.widths.get(headerCols) === all,
      matchRatio: all ? (scan.widths.get(headerCols) ?? 0) / all : 0,
      repeatedMulti: [...scan.widths].some(
        ([width, count]) => width > 1 && count > 1 && count >= all - 1
      )
    }
  })
  if (headerRow !== undefined && candidates.every((candidate) => !candidate.hasExplicitHeader))
    throw new Error('file-header-invalid')
  const multi = candidates.filter((candidate) => candidate.maxColumns > 1)
  const headed = multi.filter((candidate) => candidate.headerCols > 1)
  const preferredSingle = candidates.find(
    (candidate) => candidate.separator === fallback && candidate.maxColumns <= 1 && !candidate.error
  )
  // A recognized single-column header followed only by incidental punctuation is not
  // multi-column evidence. An unrecognized title, however, cannot hide a failed
  // wider table: retain evidence of actual excessive width or repeated multi-column rows.
  const failedWide = multi.filter(
    (c) => c.error && (c.maxColumns > FILE_LIMITS.columns || c.repeatedMulti)
  )
  if (!headed.length && preferredSingle && (preferredSingle.known > 0 || !failedWide.length))
    return delimited(text, fallback)
  let pool = headed.length ? headed : preferredSingle && failedWide.length ? failedWide : multi
  if (!pool.length) return delimited(text, fallback)
  const narrow = (predicate: (c: (typeof pool)[number]) => boolean) => {
    const matching = pool.filter(predicate)
    if (matching.length) pool = matching
  }
  // A recognized multi-field BOM header is stronger evidence than an incidental
  // separator producing rows of coincidentally equal width.
  narrow((c) => c.known >= 2)
  narrow((c) => c.consistentFromHeader)
  narrow((c) => c.consistentAll)
  const bestRatio = Math.max(...pool.map((c) => c.matchRatio))
  narrow((c) => Math.abs(c.matchRatio - bestRatio) < 1e-9)
  const mostKnown = Math.max(...pool.map((c) => c.known))
  narrow((c) => c.known === mostKnown)
  // Valid quote grammar is independent evidence when otherwise equally plausible.
  narrow((c) => c.quoteValid)
  if (pool.length !== 1) throw new Error('file-delimiter-ambiguous')
  if (pool[0].error) throw new Error(pool[0].error)
  return delimited(text, pool[0].separator)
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
  if (
    layout.headerRow !== undefined &&
    (!Number.isSafeInteger(layout.headerRow) || layout.headerRow < 1)
  )
    throw new Error('file-header-invalid')
  const text = decodeText(bytes, layout.encoding)
  const fallback = format === 'csv' ? ',' : '\t'
  const data =
    layout.separator || format === 'tsv'
      ? delimited(text, layout.separator ?? fallback)
      : inferDelimiter(text, fallback, layout.headerRow)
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
  if (format === 'xlsx') {
    const data = [header, ...rows].map((row) => row.map(checkText))
    const { writeWorkbook } = await import('./xlsx-codec')
    return writeWorkbook(data)
  }
  if (format !== 'csv' && format !== 'tsv') throw new Error('file-format-unsupported')
  const data = [header, ...rows].map((row) =>
    row.map((value) => {
      if (!legalDelimitedText(value, value.length)) throw new Error('file-text-limit')
      return value
    })
  )
  let escaped = false
  const separator = format === 'csv' ? ',' : '\t'
  const text =
    '\uFEFF' +
    data
      .map((row) =>
        row
          .map((value) => {
            if (formulaLike.test(value)) {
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
