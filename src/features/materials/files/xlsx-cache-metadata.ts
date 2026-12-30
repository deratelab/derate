/**
 * ExcelJS owns workbook decoding. This narrow compatibility pass only recovers
 * scalar XML fields that its public model normalizes or omits: numeric date
 * serials (before Date's millisecond rounding), explicitly empty caches, and
 * escaped legacy strings.
 * One bounded selected-sheet pass also recovers inline rich cells that ExcelJS
 * drops and raw scalar entities. No second workbook parser or external target.
 */
import { unzipSync } from 'fflate'
import { SaxesParser, type SaxesTagPlain } from 'saxes'
import { checkText, FILE_LIMITS } from './contract'
import { decodeXlsxText } from './xlsx-text'

const WORKBOOK = 'xl/workbook.xml'
const RELATIONSHIPS = 'xl/_rels/workbook.xml.rels'
// Mirrors the native per-member limit. Native also checks all ZIP entries before IPC.
const MEMBER_LIMIT = 16 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const localName = (name: string) => name.slice(name.lastIndexOf(':') + 1)

function readEntries(zip: Uint8Array, names: ReadonlySet<string>) {
  const result = unzipSync(zip, {
    filter({ name, originalSize }) {
      if (!names.has(name)) return false
      if (originalSize > MEMBER_LIMIT) throw new Error('xlsx-member-limit')
      return true
    }
  })
  return (name: string) => {
    const data = result[name]
    if (!data || data.byteLength > MEMBER_LIMIT) throw new Error('xlsx-required-member-missing')
    return decoder.decode(data)
  }
}

function xml(
  input: string,
  onTag: (tag: SaxesTagPlain) => void,
  onClose?: (name: string) => void,
  onText?: (text: string) => void
) {
  const parser = new SaxesParser({ xmlns: false })
  parser.on('doctype', () => {
    throw new Error('xlsx-doctype-denied')
  })
  parser.on('opentag', onTag)
  if (onClose) parser.on('closetag', (tag) => onClose(localName(tag.name)))
  if (onText) {
    parser.on('text', onText)
    parser.on('cdata', onText)
  }
  parser.write(input).close()
}

function localMember(path: string): string {
  const target = path.startsWith('/') ? path.slice(1) : `xl/${path}`
  if (
    !target.startsWith('xl/') ||
    !target.endsWith('.xml') ||
    /[:\\]/.test(target) ||
    target.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  )
    throw new Error('xlsx-required-member-missing')
  return target
}

// Collect original XML scalar pieces, never already-decoded ExcelJS text. Raw
// pieces are bounded by the containing member; the decoded total owns the
// UTF-16 business limit. Each <t> is an independent ST_Xstring (rich runs must
// not join before escape decoding), and phonetic annotation is not cell text.
interface ScalarPieces {
  raw: string
  text: string
  active: boolean
  phonetic: boolean
}
function pieces(): ScalarPieces {
  return { raw: '', text: '', active: false, phonetic: false }
}
function appendRaw(value: ScalarPieces, text: string) {
  if (value.active) {
    if (value.raw.length + text.length > MEMBER_LIMIT) throw new Error('xlsx-member-limit')
    value.raw += text
  }
}
function startPiece(value: ScalarPieces) {
  value.raw = ''
  value.active = true
}
function finishPiece(value: ScalarPieces) {
  if (!value.active) return
  value.active = false
  value.text = checkText(value.text + decodeXlsxText(value.raw))
  value.raw = ''
}

// ExcelJS resolves an omitted cell reference only after an addressed cell in
// the same row. Follow the same next-column rule for raw cache recovery.
function nextAddress(previous: string | undefined): string | undefined {
  const match = previous && /^([A-Z]{1,3})(\d+)$/.exec(previous)
  if (!match) return
  let column =
    [...match[1]].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) + 1
  if (column > 16_384) throw new Error('xlsx-container-invalid')
  let letters = ''
  while (column) {
    column--
    letters = String.fromCharCode(65 + (column % 26)) + letters
    column = Math.floor(column / 26)
  }
  return letters + match[2]
}

export function recoverScalarCaches(
  zip: Uint8Array,
  sheetId: number,
  addresses: ReadonlySet<string>
): ReadonlyMap<string, number | string> {
  const index = readEntries(zip, new Set([WORKBOOK, RELATIONSHIPS]))
  let relationship = ''
  xml(index(WORKBOOK), ({ name, attributes }) => {
    if (localName(name) === 'sheet' && Number(attributes.sheetId) === sheetId) {
      relationship = Object.entries(attributes).find(([key]) => key.endsWith(':id'))?.[1] ?? ''
    }
  })
  let target = ''
  let sharedStrings = ''
  xml(index(RELATIONSHIPS), ({ name, attributes }) => {
    if (localName(name) !== 'Relationship' || attributes.TargetMode === 'External') return
    const path = attributes.Target?.trim()
    if (!path) return
    if (relationship && attributes.Id === relationship && attributes.Type?.endsWith('/worksheet'))
      target = localMember(path)
    if (attributes.Type?.endsWith('/sharedStrings')) sharedStrings = localMember(path)
  })
  if (!target) throw new Error('xlsx-required-member-missing')
  const read = readEntries(zip, new Set([target]))
  const recovered = new Map<string, number | string>()
  const refs = new Map<number, string[]>()
  let previousAddress: string | undefined
  let currentAddress: string | undefined
  let addressHasModel = false
  let addressDataText = false
  let cell: {
    address: string
    type: string | undefined
    pieces: ScalarPieces
    hasValue: boolean
  } | null = null
  function remember(address: string, value: number | string) {
    recovered.set(address, value)
    if (recovered.size > FILE_LIMITS.cells) throw new Error('file-shape-limit:cells')
  }
  xml(
    read(target),
    ({ name, attributes }) => {
      const tag = localName(name)
      if (tag === 'row') previousAddress = undefined
      if (tag === 'c') {
        const address = attributes.r?.toUpperCase() ?? nextAddress(previousAddress)
        currentAddress = address
        addressHasModel = Number(attributes.s ?? 0) > 0
        addressDataText = false
        const type = attributes.t
        // ExcelJS may omit an inline rich cell containing phonetic annotations,
        // or decode an original scalar/entity twice. Recover these two text forms
        // irrespective of the public model; other caches remain on-demand.
        if (address && (type === 'inlineStr' || type === 'str' || addresses.has(address)))
          cell = { address, type, pieces: pieces(), hasValue: false }
        else cell = null
        return
      }
      if (currentAddress && (tag === 'v' || tag === 't' || tag === 'f')) addressDataText = true
      if (currentAddress && tag === 'f') addressHasModel = true
      if (!cell) return
      if (tag === 'rPh') cell.pieces.phonetic = true
      else if (tag === 'v' || (tag === 't' && cell.type === 'inlineStr' && !cell.pieces.phonetic)) {
        cell.hasValue = true
        startPiece(cell.pieces)
      }
    },
    (tag) => {
      if (tag === 'v' || tag === 't' || tag === 'f') addressDataText = false
      if (tag === 'c') {
        if (addressHasModel) previousAddress = currentAddress
        currentAddress = undefined
      }
      if (!cell) return
      if (tag === 'rPh') cell.pieces.phonetic = false
      else if (tag === 't' && cell.type === 'inlineStr' && !cell.pieces.phonetic)
        finishPiece(cell.pieces)
      else if (tag === 'v') {
        if (cell.type === 'str') finishPiece(cell.pieces)
        else cell.pieces.active = false
      } else if (tag === 'c') {
        if (cell.hasValue && (cell.type === 'str' || cell.type === 'inlineStr'))
          remember(cell.address, cell.pieces.text)
        else if (cell.hasValue && cell.type === 's' && /^\d+$/.test(cell.pieces.raw)) {
          const idx = Number(cell.pieces.raw)
          if (Number.isSafeInteger(idx)) {
            const group = refs.get(idx) ?? []
            group.push(cell.address)
            refs.set(idx, group)
          }
        } else if (
          cell.hasValue &&
          (cell.type === undefined || cell.type === 'n') &&
          cell.pieces.raw.trim()
        ) {
          const serial = Number(cell.pieces.raw)
          if (Number.isFinite(serial)) remember(cell.address, serial)
        }
        cell = null
      }
    },
    (text) => {
      if (addressDataText && text.length) addressHasModel = true
      if (cell) appendRaw(cell.pieces, text)
    }
  )
  if (refs.size) {
    if (!sharedStrings) throw new Error('xlsx-required-member-missing')
    const readShared = readEntries(zip, new Set([sharedStrings]))
    let index = -1
    let current: ScalarPieces | undefined
    xml(
      readShared(sharedStrings),
      ({ name }) => {
        const tag = localName(name)
        if (tag === 'si') {
          index++
          current = refs.has(index) ? pieces() : undefined
        } else if (current && tag === 'rPh') current.phonetic = true
        else if (current && tag === 't' && !current.phonetic) startPiece(current)
      },
      (tag) => {
        if (!current) return
        if (tag === 'rPh') current.phonetic = false
        else if (tag === 't' && !current.phonetic) finishPiece(current)
        else if (tag === 'si') {
          for (const address of refs.get(index) ?? []) remember(address, current.text)
          refs.delete(index)
          current = undefined
        }
      },
      (text) => {
        if (current) appendRaw(current, text)
      }
    )
    if (refs.size) throw new Error('xlsx-required-member-missing')
  }
  return recovered
}
