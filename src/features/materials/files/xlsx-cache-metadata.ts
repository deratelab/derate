/**
 * ExcelJS owns workbook decoding. This narrow compatibility pass only recovers
 * scalar XML fields that its public model normalizes or omits: numeric date
 * serials (before Date's millisecond rounding), explicitly empty caches, and
 * escaped legacy strings.
 * No stylesheet, text, formula, link, or worksheet contents are opened twice
 * unless a relevant cell was already found by ExcelJS. Targets are ZIP-local.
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
  xml(index(RELATIONSHIPS), ({ name, attributes }) => {
    if (
      relationship &&
      localName(name) === 'Relationship' &&
      attributes.Id === relationship &&
      attributes.Type?.endsWith('/worksheet') &&
      attributes.TargetMode !== 'External'
    ) {
      const path = attributes.Target?.trim()
      if (path) target = path.startsWith('/') ? path.slice(1) : `xl/${path}`
    }
  })
  if (
    !target.startsWith('xl/worksheets/') ||
    !target.endsWith('.xml') ||
    /[:\\]/.test(target) ||
    target.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  )
    throw new Error('xlsx-required-member-missing')
  const read = readEntries(zip, new Set([target]))
  const recovered = new Map<string, number | string>()
  let cell: { address: string; type: string | undefined; text: string; hasValue: boolean } | null =
    null
  let inValue = false
  xml(
    read(target),
    ({ name, attributes }) => {
      const tag = localName(name)
      if (tag === 'c' && addresses.has(attributes.r)) {
        cell = { address: attributes.r, type: attributes.t, text: '', hasValue: false }
      } else if (cell && (tag === 'v' || (tag === 't' && cell.type === 'inlineStr'))) {
        cell.hasValue = true
        inValue = true
      }
    },
    (tag) => {
      if (tag === 'v' || (tag === 't' && cell?.type === 'inlineStr')) inValue = false
      if (tag !== 'c' || !cell) return
      if (cell.hasValue && (cell.type === 'str' || cell.type === 'inlineStr')) {
        // Read the original scalar, not ExcelJS's partially decoded result.
        // Shared strings have their own escape decoding and aren't touched.
        recovered.set(cell.address, decodeXlsxText(cell.text))
      } else if (
        cell.hasValue &&
        (cell.type === undefined || cell.type === 'n') &&
        cell.text.trim()
      ) {
        const serial = Number(cell.text)
        if (Number.isFinite(serial)) recovered.set(cell.address, serial)
      }
      cell = null
    },
    (text) => {
      if (cell && inValue) {
        if (text.length + cell.text.length > FILE_LIMITS.text) throw new Error('file-text-limit')
        cell.text = checkText(cell.text + text)
      }
    }
  )
  return recovered
}
