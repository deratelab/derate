/**
 * CCTC TCC sparse joint matrix and manufacturer-local encoding facts.
 *
 * Imported cells retain the original ordinary thickness branch, source coordinate and raw
 * cell text. A missing cell is unsupported by this bounded data set and is never inferred.
 */
import type { PartNumberEvidence } from '../../types'
import { CCTC_TCC_MATRIX_0105 } from './cctc-tcc-matrix/0105'
import { CCTC_TCC_MATRIX_0201 } from './cctc-tcc-matrix/0201'
import { CCTC_TCC_MATRIX_0402 } from './cctc-tcc-matrix/0402'
import { CCTC_TCC_MATRIX_0603 } from './cctc-tcc-matrix/0603'
import { CCTC_TCC_MATRIX_0805 } from './cctc-tcc-matrix/0805'
import { CCTC_TCC_MATRIX_1206 } from './cctc-tcc-matrix/1206'
import { CCTC_TCC_MATRIX_1210 } from './cctc-tcc-matrix/1210'
import { CCTC_TCC_MATRIX_1812 } from './cctc-tcc-matrix/1812'
import { CCTC_TCC_MATRIX_2220 } from './cctc-tcc-matrix/2220'

export type CctcTccToleranceCode = 'A' | 'B' | 'C' | 'D' | 'J' | 'K' | 'M'
export type CctcTccThicknessCode = 'Y' | 'Z' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'H' | 'G' | 'M'
export type CctcTccToleranceProfile = 'cog' | 'class-ii'

export interface CctcTccMatrixCell {
  readonly sourcePage: number
  readonly voltageCode: string
  readonly rawCell: string
  readonly thicknessCodes: readonly CctcTccThicknessCode[]
  readonly longLeadThicknessCodes: readonly CctcTccThicknessCode[]
  readonly excludedBranches: readonly { readonly code: string; readonly reason: string }[]
}

export interface CctcTccMatrixRow {
  readonly capacitanceCode: string
  readonly capacitancePf: string
  readonly cells: readonly CctcTccMatrixCell[]
}

export interface CctcTccMatrixBlock {
  readonly packageCode: string
  readonly packageEia: string
  readonly dielectricCode: string
  readonly dielectric: string
  readonly toleranceProfile: CctcTccToleranceProfile
  readonly packingProfile: 'small-reel-t'
  readonly rows: readonly CctcTccMatrixRow[]
}

export const CCTC_TCC_SOURCE = {
  document: 'DRAAW108N/0 — 产品规格：通用系列',
  documentPath:
    'docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/三环MLCC.pdf',
  sha256: 'B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E'
} as const

/** Page 7: CCTC-local capacitance and rated-voltage code definitions. */
export const CCTC_TCC_VOLTAGE_V: Readonly<Record<string, number>> = {
  '2R5': 2.5,
  '4R0': 4,
  '6R3': 6.3,
  '100': 10,
  '160': 16,
  '250': 25,
  '350': 35,
  '500': 50,
  '101': 100,
  '201': 200,
  '251': 250,
  '501': 500,
  '631': 630,
  '102': 1000,
  '202': 2000
}

/** Page 7: manufacturer codebook thickness in mm; this is nominal thickness, not installed height. */
export const CCTC_TCC_THICKNESS_MM: Readonly<Record<CctcTccThicknessCode, number>> = {
  Y: 0.2,
  Z: 0.3,
  A: 0.5,
  B: 0.6,
  C: 0.8,
  D: 0.85,
  E: 1,
  F: 1.25,
  H: 1.6,
  G: 2,
  M: 2.5
}

/** Page 33: tolerance codes permitted by each dielectric class. */
export const CCTC_TCC_TOLERANCES: Readonly<
  Record<CctcTccToleranceProfile, readonly CctcTccToleranceCode[]>
> = {
  cog: ['A', 'B', 'C', 'D', 'J'],
  'class-ii': ['J', 'K', 'M']
}
export const CCTC_TCC_TOLERANCE_TEXT: Readonly<Record<CctcTccToleranceCode, string>> = {
  A: '±0.05pF',
  B: '±0.1pF',
  C: '±0.25pF',
  D: '±0.5pF',
  J: '±5%',
  K: '±10%',
  M: '±20%'
}

// Packed as JSON text so TypeScript need not derive types for thousands of literal cells.
type EncodedCell = [
  number,
  string,
  string,
  CctcTccThicknessCode[],
  CctcTccThicknessCode[],
  [string, string][]
]
type EncodedRow = [string, string, EncodedCell[]]
type EncodedBlock = [
  string,
  string,
  string,
  string,
  CctcTccToleranceProfile,
  'small-reel-t',
  EncodedRow[]
]

function decodeBlocks(text: string): CctcTccMatrixBlock[] {
  const blocks: EncodedBlock[] = JSON.parse(text)
  return blocks.map(
    ([
      packageCode,
      packageEia,
      dielectricCode,
      dielectric,
      toleranceProfile,
      packingProfile,
      rows
    ]) => ({
      packageCode,
      packageEia,
      dielectricCode,
      dielectric,
      toleranceProfile,
      packingProfile,
      rows: rows.map(([capacitanceCode, capacitancePf, cells]) => ({
        capacitanceCode,
        capacitancePf,
        cells: cells.map(
          ([
            sourcePage,
            voltageCode,
            rawCell,
            thicknessCodes,
            longLeadThicknessCodes,
            excludedBranches
          ]) => ({
            sourcePage,
            voltageCode,
            rawCell,
            thicknessCodes,
            longLeadThicknessCodes,
            excludedBranches: excludedBranches.map(([code, reason]) => ({ code, reason }))
          })
        )
      }))
    })
  )
}

/** Sparse ordinary cells, in source block/row order. */
export const CCTC_TCC_MATRIX_BLOCKS: readonly CctcTccMatrixBlock[] = [
  CCTC_TCC_MATRIX_0105,
  CCTC_TCC_MATRIX_0201,
  CCTC_TCC_MATRIX_0402,
  CCTC_TCC_MATRIX_0603,
  CCTC_TCC_MATRIX_0805,
  CCTC_TCC_MATRIX_1206,
  CCTC_TCC_MATRIX_1210,
  CCTC_TCC_MATRIX_1812,
  CCTC_TCC_MATRIX_2220
].flatMap(decodeBlocks)

let blocksByCode: ReadonlyMap<string, CctcTccMatrixBlock> | undefined
const rowsByCode = new WeakMap<CctcTccMatrixBlock, ReadonlyMap<string, CctcTccMatrixRow>>()

function rowsForCodes(block: CctcTccMatrixBlock): ReadonlyMap<string, CctcTccMatrixRow> {
  let index = rowsByCode.get(block)
  if (!index) {
    index = new Map(
      block.rows
        .slice()
        .reverse()
        .map((row) => [row.capacitanceCode, row])
    )
    rowsByCode.set(block, index)
  }
  return index
}

const rowsByValue = new WeakMap<
  CctcTccMatrixBlock,
  readonly { value: number; position: number; row: CctcTccMatrixRow }[]
>()
function orderedRowsForValue(
  block: CctcTccMatrixBlock,
  requestedPf: number
): readonly CctcTccMatrixRow[] {
  if (!Number.isFinite(requestedPf)) return block.rows
  let index = rowsByValue.get(block)
  if (!index) {
    index = block.rows
      .map((row, position) => ({ value: Number(row.capacitancePf), position, row }))
      .sort((a, b) => a.value - b.value)
    rowsByValue.set(block, index)
  }
  const margin = 4 * Number.EPSILON * requestedPf
  let start = 0
  let end = index.length
  while (start < end) {
    const middle = (start + end) >>> 1
    if (index[middle].value < requestedPf - margin) start = middle + 1
    else end = middle
  }
  const found: (typeof index)[number][] = []
  for (let i = start; i < index.length && index[i].value <= requestedPf + margin; i++) {
    const item = index[i]
    const roundingError = Number.EPSILON * Math.max(Math.abs(item.value), Math.abs(requestedPf))
    if (item.value === requestedPf || Math.abs(item.value - requestedPf) <= roundingError)
      found.push(item)
  }
  return found.sort((a, b) => a.position - b.position).map(({ row }) => row)
}

/** A decoded sparse member; it carries both encoding facts and the original cell location. */
export interface CctcTccMatrixFact {
  readonly packageCode: string
  readonly packageEia: string
  readonly dielectricCode: string
  readonly dielectric: string
  readonly capacitanceCode: string
  readonly capacitancePf: string
  readonly capacitanceF: number
  readonly voltageCode: string
  readonly voltage: string
  readonly voltageV: number
  readonly toleranceCode: CctcTccToleranceCode
  readonly tolerance: string
  readonly thicknessCode: CctcTccThicknessCode
  readonly thicknessMm: number
  readonly packagingCode: 'T'
  readonly packingCarrier: 'paper tape' | 'plastic tape'
  readonly packingQuantity: number
  readonly longLead: boolean
  readonly source: {
    readonly page: number
    readonly row: string
    readonly column: string
    readonly rawCell: string
  }
}

export const CCTC_TCC_EXACT_PN_EVIDENCE: Readonly<Record<string, PartNumberEvidence>> = {
  TCC0603X7R104K500CT: {
    kind: 'manufacturer-confirmed-pn',
    document: 'DRAAW108N/0 — 产品规格：通用系列 / Reel Label',
    documentPath:
      'docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/三环MLCC.pdf',
    sha256: 'B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E',
    pages: [48],
    statement: '原厂页48标签图形明确显示完整 PN；标签示例不代表实际供货、可订购或额外认证。'
  },
  TCC0603X5R106M6R3CT: {
    kind: 'manufacturer-confirmed-pn',
    document: 'DRAAW108N/0 — 产品规格：通用系列 / 特性曲线',
    documentPath:
      'docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/三环MLCC.pdf',
    sha256: 'B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E',
    pages: [56],
    statement: '原厂页56特性曲线标题明确显示完整 PN；曲线示例不代表实际供货、可订购或额外认证。'
  },
  TCC0603COG821J101CT: {
    kind: 'manufacturer-confirmed-pn',
    document: 'DRAAW108M/1-2023 — TCC0603COG821J101CT',
    documentPath:
      'docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/TCC0603COG821J101CT.pdf',
    sha256: 'AAAC9D6974E037D999047672342DC807FF7174DBB7269FCA26D2EEEAC2134A99',
    pages: [1, 5, 6],
    statement: '承认书逐 PN 显示；不代表实际供货、可订购或额外认证。'
  },
  TCC0603X5R106M250CT: {
    kind: 'manufacturer-confirmed-pn',
    document: 'DRAAW108N/1-2025 — TCC0603X5R106M250CT',
    documentPath:
      'docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/TCC0603X5R106M250CT.pdf',
    sha256: 'BBCF37A7DF22994CBF0880F00F7E66C624BF585DB566FF372A8E1EC845688EC8',
    pages: [1, 5, 6],
    statement: '承认书逐 PN 显示；不代表实际供货、可订购或额外认证。'
  }
}

/** Page 45 packing profiles for the bounded T small-reel option. */
export function cctcTccPackingFor(
  packageCode: string,
  thicknessMm: number
): { carrier: 'paper tape' | 'plastic tape'; quantity: number } | null {
  if (packageCode === '0105') return { carrier: 'paper tape', quantity: 20000 }
  if (packageCode === '0201') return { carrier: 'paper tape', quantity: 15000 }
  if (packageCode === '0402') return { carrier: 'paper tape', quantity: 10000 }
  if (packageCode === '0603') return { carrier: 'paper tape', quantity: 4000 }
  if (packageCode === '0805')
    return thicknessMm <= 0.85
      ? { carrier: 'paper tape', quantity: 4000 }
      : { carrier: 'plastic tape', quantity: 3000 }
  if (packageCode === '1206') {
    if (thicknessMm <= 0.85) return { carrier: 'paper tape', quantity: 4000 }
    if (thicknessMm <= 1.25) return { carrier: 'plastic tape', quantity: 3000 }
    if (thicknessMm === 1.6) return { carrier: 'plastic tape', quantity: 2000 }
    return null
  }
  if (packageCode === '1210')
    return thicknessMm <= 2
      ? { carrier: 'plastic tape', quantity: 2000 }
      : { carrier: 'plastic tape', quantity: 1500 }
  if (packageCode === '1812') return { carrier: 'plastic tape', quantity: 1000 }
  if (packageCode === '2220')
    return thicknessMm <= 1.25
      ? { carrier: 'plastic tape', quantity: 1000 }
      : { carrier: 'plastic tape', quantity: 700 }
  return null
}

function factsForCell(
  block: CctcTccMatrixBlock,
  row: CctcTccMatrixRow,
  cell: CctcTccMatrixCell,
  thicknessCode: CctcTccThicknessCode,
  toleranceCode: CctcTccToleranceCode
): CctcTccMatrixFact | null {
  const voltageV = CCTC_TCC_VOLTAGE_V[cell.voltageCode]
  const thicknessMm = CCTC_TCC_THICKNESS_MM[thicknessCode]
  const packing = cctcTccPackingFor(block.packageCode, thicknessMm)
  if (voltageV === undefined || thicknessMm === undefined || !packing) return null
  return {
    packageCode: block.packageCode,
    packageEia: block.packageEia,
    dielectricCode: block.dielectricCode,
    dielectric: block.dielectric,
    capacitanceCode: row.capacitanceCode,
    capacitancePf: row.capacitancePf,
    capacitanceF: Number(row.capacitancePf) * 1e-12,
    voltageCode: cell.voltageCode,
    voltage: `${voltageV}V`,
    voltageV,
    toleranceCode,
    tolerance: CCTC_TCC_TOLERANCE_TEXT[toleranceCode],
    thicknessCode,
    thicknessMm,
    packagingCode: 'T',
    packingCarrier: packing.carrier,
    packingQuantity: packing.quantity,
    longLead: cell.longLeadThicknessCodes.includes(thicknessCode),
    source: {
      page: cell.sourcePage,
      row: row.capacitanceCode,
      column: `${block.dielectricCode}/${voltageV}V`,
      rawCell: cell.rawCell
    }
  }
}

export const CCTC_TCC_PART_NUMBER_PATTERN =
  /^TCC(0105|0201|0402|0603|0805|1206|1210|1812|2220)(COG|X7R|X7S|X7T|X6S|X6T|X5R)((?:\d{3}|\dR\d|R\d{2}))([A-Z])([0-9R]{3})([A-Z])([A-Z])(?![\s\S])/

export type CctcTccPartNumberParseResult =
  | { readonly status: 'matched'; readonly fact: CctcTccMatrixFact }
  | { readonly status: 'invalid-input' }
  | { readonly status: 'matrix-miss' }

/** Shared strict TCC decoder used by both the RuleModule and business-parser definitions. */
export function parseCctcTccMatrixPartNumber(partNumber: string): CctcTccPartNumberParseResult {
  const match = CCTC_TCC_PART_NUMBER_PATTERN.exec(partNumber)
  if (!match) return { status: 'invalid-input' }
  const fact = findCctcTccMatrixMember({
    packageCode: match[1],
    dielectricCode: match[2],
    capacitanceCode: match[3],
    toleranceCode: match[4],
    voltageCode: match[5],
    thicknessCode: match[6],
    packagingCode: match[7]
  })
  return fact ? { status: 'matched', fact } : { status: 'matrix-miss' }
}

/** Shared parser membership check: grammar alone never makes an unsupported sparse cell valid. */
export function findCctcTccMatrixMember(fields: {
  packageCode: string
  dielectricCode: string
  capacitanceCode: string
  toleranceCode: string
  voltageCode: string
  thicknessCode: string
  packagingCode: string
}): CctcTccMatrixFact | null {
  if (fields.packagingCode !== 'T') return null
  blocksByCode ??= new Map(
    CCTC_TCC_MATRIX_BLOCKS.slice()
      .reverse()
      .map((block) => [block.packageCode + ':' + block.dielectricCode, block])
  )
  const block = blocksByCode.get(fields.packageCode + ':' + fields.dielectricCode)
  if (!block) return null
  const row = rowsForCodes(block).get(fields.capacitanceCode)
  if (
    !row ||
    !(CCTC_TCC_TOLERANCES[block.toleranceProfile] as readonly string[]).includes(
      fields.toleranceCode
    )
  )
    return null
  const cell = row.cells.find(
    (item) =>
      item.voltageCode === fields.voltageCode &&
      item.thicknessCodes.includes(fields.thicknessCode as CctcTccThicknessCode)
  )
  if (!cell) return null
  return factsForCell(
    block,
    row,
    cell,
    fields.thicknessCode as CctcTccThicknessCode,
    fields.toleranceCode as CctcTccToleranceCode
  )
}

/** Cooperative emitter. Capacitor rows are selected first; matching variants still yield in bounded batches. */
export function* cctcTccMatrixFactBatchesForRequest(
  packageEia: string,
  capacitanceF: number,
  dielectric?: string,
  shouldStop: () => boolean = () => false
): Generator<CctcTccMatrixFact[]> {
  if (!Number.isFinite(capacitanceF) || capacitanceF <= 0 || !packageEia) return
  const dielectricFilter = dielectric ? [dielectric] : ['C0G', 'X7R', 'X5R']
  const requestedPf = capacitanceF * 1e12
  for (const block of CCTC_TCC_MATRIX_BLOCKS) {
    if (shouldStop()) return
    if (block.packageEia !== packageEia || !dielectricFilter.includes(block.dielectric)) continue
    let facts: CctcTccMatrixFact[] = []
    for (const row of orderedRowsForValue(block, requestedPf)) {
      for (const cell of row.cells) {
        for (const thicknessCode of cell.thicknessCodes) {
          for (const toleranceCode of CCTC_TCC_TOLERANCES[block.toleranceProfile]) {
            if (shouldStop()) return
            const fact = factsForCell(block, row, cell, thicknessCode, toleranceCode)
            if (fact) facts.push(fact)
            if (facts.length >= 32) {
              yield facts
              facts = []
            }
          }
        }
      }
    }
    if (facts.length) yield facts
  }
}

/** One local encoder shared by generation and tests; exact field facts still come from the sparse member. */
export function encodeCctcTccPartNumber(fact: CctcTccMatrixFact): string {
  return `TCC${fact.packageCode}${fact.dielectricCode}${fact.capacitanceCode}${fact.toleranceCode}${fact.voltageCode}${fact.thicknessCode}${fact.packagingCode}`
}

export function cctcTccEvidenceFor(fact: CctcTccMatrixFact): PartNumberEvidence {
  return {
    kind: 'specification-derived',
    document: CCTC_TCC_SOURCE.document,
    documentPath: CCTC_TCC_SOURCE.documentPath,
    sha256: CCTC_TCC_SOURCE.sha256,
    pages: [...new Set([7, fact.source.page, 33, 45])].sort((a, b) => a - b),
    statement: `规格表推导：联合矩阵物理页${fact.source.page}，行${fact.source.row}、列${fact.source.column}，原始单元格“${fact.source.rawCell}”；分段编码见物理页7、容差 profile 见页33、T包装 profile 见页45。完整PN未逐条证实，制造与订购待确认。`
  }
}
