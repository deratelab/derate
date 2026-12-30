/** Loaded only by the XLSX operations of the disposable file worker. */
import { inferBomHeader } from './bom-columns'
import type { ImportLayout } from './parser'
import type { CellValue } from 'exceljs'
import ExcelJS from 'virtual:derate-workbook'
import { format as excelDisplay } from 'ssf'
import { encodeXlsxText, hasXlsxEscape } from './xlsx-text'
import {
  FILE_LIMITS,
  checkShape,
  checkText,
  type ExportedTable,
  type ImportedSheet,
  type SourceCell,
  type SourceRow
} from './contract'

const errorCodes = {
  '#NULL!': 0,
  '#DIV/0!': 7,
  '#VALUE!': 15,
  '#REF!': 23,
  '#NAME?': 29,
  '#NUM!': 36,
  '#N/A': 42,
  '#GETTING_DATA': 43
} as const

function hasEscapedText(value: CellValue): boolean {
  if (typeof value === 'string') return hasXlsxEscape(value)
  if (value && typeof value === 'object') {
    if ('hyperlink' in value) return hasXlsxEscape(value.text)
    if ('richText' in value) return hasXlsxEscape(value.richText.map((item) => item.text).join(''))
  }
  return false
}

function displayCell(
  value: CellValue,
  numberFormat: string | undefined,
  date1904: boolean
): Pick<SourceCell, 'rawValue' | 'display'> {
  if (value === null || value === undefined) return { rawValue: null, display: '' }
  if (typeof value === 'object' && !(value instanceof Date)) {
    if ('error' in value)
      return { rawValue: errorCodes[value.error], display: checkText(value.error) }
    if ('hyperlink' in value) return displayCell(value.text, numberFormat, date1904)
    if ('richText' in value) {
      return displayCell(value.richText.map((item) => item.text).join(''), numberFormat, date1904)
    }
    throw new Error('file-cell-type-unsupported')
  }
  // ExcelJS exposes formatted serials as Date; downstream matching expects the
  // original Excel-epoch number, independently of the display format.
  const rawValue =
    value instanceof Date
      ? (value.getTime() + (25_569 - (date1904 ? 1_462 : 0)) * 86_400_000) / 86_400_000
      : typeof value === 'string'
        ? value.replace(/\r\n/g, '\n')
        : value
  if (typeof rawValue === 'number' && !Number.isFinite(rawValue)) {
    throw new Error('file-cell-value-invalid')
  }
  if (typeof rawValue === 'string') checkText(rawValue)
  let display: string
  try {
    display = excelDisplay(numberFormat || 'General', rawValue, { date1904 })
  } catch {
    // Unsupported local/custom presentation must not change imported raw values.
    display = excelDisplay('General', rawValue)
  }
  return { rawValue, display: checkText(display) }
}

export async function readWorkbook(
  bytes: Uint8Array,
  layout: ImportLayout = {}
): Promise<ImportedSheet> {
  // A named .xlsx file must actually contain an OOXML ZIP; never accept CSV or
  // legacy binary files as an implicit fallback. Native has already preflighted
  // entry counts, expansion and XML before sending the byte frame to the worker.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('xlsx-container-invalid')
  }
  const workbook = new ExcelJS.Workbook()
  try {
    // The worker already owns an exact buffer. Direct callers can pass a bounded view.
    const buffer = bytes.buffer
    await workbook.xlsx.load(
      buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === buffer.byteLength
        ? buffer
        : new Uint8Array(bytes).buffer,
      // BOM reads values and number formats, never Excel input controls.
      // ExcelJS would expand sqref data-validation ranges one address at a time.
      { ignoreNodes: ['dataValidations'] }
    )
  } catch {
    throw new Error('xlsx-container-invalid')
  }
  const selectedSheet =
    layout.worksheet === undefined
      ? workbook.worksheets[0]
      : workbook.getWorksheet(layout.worksheet)
  if (!selectedSheet)
    throw new Error(layout.worksheet ? 'file-worksheet-invalid' : 'xlsx-container-invalid')
  const sheet = selectedSheet
  let firstRow = Infinity,
    firstCol = Infinity,
    lastRow = 0,
    lastCol = 0
  let populatedCells = 0
  const needsCacheMetadata = new Set<string>()
  const populatedAddresses = new Set<string>()
  sheet.eachRow((row, r) => {
    row.eachCell((cell, c) => {
      if (cell.isMerged && cell.master.address !== cell.address) return
      const formula = cell.formula
      const value = formula ? cell.result : cell.value
      // Ignore pure-style blank cells (e.g., whole-row formatting extending to XFD).
      if (!formula && cell.value == null) return
      populatedAddresses.add(cell.address)
      populatedCells += 1
      if (populatedCells > FILE_LIMITS.cells) throw new Error('file-shape-limit:cells')
      if (value instanceof Date || (formula && value == null) || hasEscapedText(value)) {
        needsCacheMetadata.add(cell.address)
      }
      firstRow = Math.min(firstRow, r)
      firstCol = Math.min(firstCol, c)
      lastRow = Math.max(lastRow, r)
      lastCol = Math.max(lastCol, c)
    })
  })
  // ExcelJS may omit inline rich cells or alter raw scalar strings. A single
  // bounded metadata pass recovers them and any needed dates/shared caches.
  const { recoverScalarCaches } = await import('./xlsx-cache-metadata')
  const recovered = recoverScalarCaches(bytes, sheet.id, needsCacheMetadata)
  for (const address of recovered.keys()) {
    if (populatedAddresses.has(address)) continue
    const match = /^([A-Z]{1,3})(\d{1,7})$/.exec(address)
    if (!match) throw new Error('xlsx-container-invalid')
    const r = Number(match[2])
    const c = [...match[1]].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
    if (r < 1 || r > 1_048_576 || c < 1 || c > 16_384) throw new Error('xlsx-container-invalid')
    populatedCells++
    if (populatedCells > FILE_LIMITS.cells) throw new Error('file-shape-limit:cells')
    firstRow = Math.min(firstRow, r)
    firstCol = Math.min(firstCol, c)
    lastRow = Math.max(lastRow, r)
    lastCol = Math.max(lastCol, c)
  }
  if (lastRow === 0) return { header: [], columnCount: 0, rows: [], diagnostics: [] }
  // Limit the actual used rectangle before allocating rows × columns. Absolute
  // coordinates are retained and do not themselves consume business quota.
  checkShape(lastRow - firstRow + 1, lastCol - firstCol + 1)
  if (layout.headerRow !== undefined) {
    if (
      !Number.isSafeInteger(layout.headerRow) ||
      layout.headerRow < firstRow ||
      layout.headerRow > lastRow
    )
      throw new Error('file-header-invalid')
    firstRow = layout.headerRow
  }
  const diagnostics = new Set<string>()
  const columnCount = lastCol - firstCol + 1
  const date1904 = workbook.properties.date1904 === true
  function readCell(row: number, col: number, name = ''): SourceCell {
    const column = col - firstCol
    const location = firstCol === 1 ? { column } : { column, sourceColumn: col }
    const cell = sheet.getCell(row, col)
    if (
      (cell.isMerged && cell.master.address !== cell.address) ||
      (cell.value == null && !recovered.has(cell.address))
    ) {
      return { ...location, name, rawValue: null, display: '', empty: true }
    }
    const formula = cell.formula
    // An absent cache is an empty cell; never calculate a formula or treat an
    // empty cache as numeric zero. Explicit cached 0/false/'' stay distinct.
    const value = recovered.get(cell.address) ?? (formula ? cell.result : cell.value)
    if (formula && value == null) {
      return { ...location, name, rawValue: null, display: '', empty: true }
    }
    if (formula) diagnostics.add('formula-cached-value-only')
    const { rawValue, display } = displayCell(value, cell.numFmt, date1904)
    return {
      ...location,
      name,
      rawValue,
      display,
      empty: false,
      ...(formula ? { formula: checkText(formula) } : {})
    }
  }
  const displayHeader = (row: number) =>
    Array.from({ length: columnCount }, (_, i) => readCell(row, firstCol + i).display)
  if (layout.headerRow === undefined) {
    firstRow += inferBomHeader(
      Array.from({ length: Math.min(16, lastRow - firstRow + 1) }, (_, i) =>
        displayHeader(firstRow + i)
      )
    )
  }
  if (layout.worksheet === undefined && workbook.worksheets.length > 1)
    diagnostics.add('worksheet-selection-available')
  const header = displayHeader(firstRow)
  const rows: SourceRow[] = []
  for (let r = firstRow + 1; r <= lastRow; r++) {
    rows.push({
      rowNumber: r,
      cells: header.map((name, i) => readCell(r, firstCol + i, name))
    })
  }
  return { header, columnCount, rows, diagnostics: [...diagnostics] }
}

export async function writeWorkbook(data: readonly (readonly string[])[]): Promise<ExportedTable> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('选型清单')
  // ExcelJS only serializes formula or hyperlink objects as executable metadata.
  // Strings, including formula-looking strings, stay literal and preserve IDs.
  for (const row of data) sheet.addRow(row.map(encodeXlsxText))
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
  if (bytes.byteLength > FILE_LIMITS.bytes) throw new Error('file-limit')
  return { bytes, diagnostics: [] }
}
