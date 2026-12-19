/**
 * 源数据审计：加载只读 fixture、按「expectedPn 权威顺序」裁决期望料号，并保留 provenance。
 *
 * 权威顺序（高 → 低）：
 *   已冻结编码规则 / 正式订正记录 → 已确认测试期望 → 原始数据 PN（仅 evidence）
 *
 * 关键约束：
 * - 原始数据文件只读，不合并、不覆盖、不改写；
 * - 原始 PN **不自动**作为 oracle：只有当独立 oracle 依据描述显式字段重建出的料号与之一致时，
 *   该记录才成为「可确认正常数据」，并把 basis 记为漂结算码规则（而非「原始 PN」）；
 * - 无法确定正确期望的记录标记 `UNRESOLVED`，不计入 verified coverage。
 */
import { readFileSync } from 'fs'
import { fixtureFile } from './crosscheck-fixtures'
import type {
  AuditClass,
  AuditRecord,
  AuditResult,
  AuditSourceId,
  AuditSummary,
  ExpectedPnBasis,
  ExpectedSeriesBasis,
  RawRecord
} from './types'
import {
  ORACLE_GR_SIZES,
  ORACLE_TOL_CODE_BY_TEXT,
  decodePn,
  encodePn,
  readDescObservation
} from './pn-oracle'

/** 历史审计数据集的逻辑角色（只读）。 */
export const AUDIT_SOURCES: readonly AuditSourceId[] = [
  'gaintOhm.json',
  'other.json',
  'gaintOhm.csv',
  'ag_codes.json',
  'bclass_regen.json'
]

/**
 * 已确认测试期望（权威优先级第 2 级）：来自既有测试文件中的既有断言。
 * 仅登记「输入 → 期望料号」的既有冻结事实，不在此处新增产品语义。
 */
export const CONFIRMED_TEST_EXPECTATIONS: ReadonlyArray<{
  source: string
  input: string
  pn: string
}> = [
  {
    source: 'tests/part-number/parser-correctness.spec.ts:53-58',
    input: '0402 4K7 ±5%',
    pn: 'GR0402J4K7TAG00'
  },
  {
    source: 'tests/part-number/parser-correctness.spec.ts:126-130',
    input: '0603,10K,±1%',
    pn: 'GR0603F10KT5G00'
  },
  {
    source: 'tests/part-number/parser-correctness.spec.ts:172-180',
    input: 'Resistor,1000,0402,4K7,±5%,1/16W',
    pn: 'GR0402J4K7TAG00'
  }
]

/** JSON 行（字段名随源不同） */
interface JsonRow {
  rownum?: number
  pn?: string
  desc?: string
  brand?: string
  field?: string
}

export type AuditTextSource = (source: AuditSourceId) => string

function readHistoricalSource(source: AuditSourceId): string {
  return readFileSync(fixtureFile(source), 'utf-8')
}

function readJsonRows(source: AuditSourceId, read: AuditTextSource): JsonRow[] {
  const text = read(source)
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) return []
  return parsed as JsonRow[]
}

/**
 * `gaintOhm.csv` 简单 CSV 读取（表头 `pn,desc`，描述内含逗号，按首个逗号切分）。
 */
function readCsvRecords(source: AuditSourceId, read: AuditTextSource): RawRecord[] {
  const lines = read(source)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
  const records: RawRecord[] = []
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]
    const comma = line.indexOf(',')
    if (comma < 0) continue
    records.push({
      caseId: `${source}#${index + 1}`,
      source,
      locator: String(index + 1),
      pn: line.slice(0, comma).trim(),
      desc: line.slice(comma + 1).trim(),
      brand: '',
      isCorrection: false
    })
  }
  return records
}

/** 加载全部原始记录（只读；逐源保留 caseId 与 provenance） */
export function loadRawRecords(read: AuditTextSource = readHistoricalSource): RawRecord[] {
  const records: RawRecord[] = []
  for (const source of AUDIT_SOURCES) {
    if (source === 'gaintOhm.csv') {
      records.push(...readCsvRecords(source, read))
      continue
    }
    const rows = readJsonRows(source, read)
    rows.forEach((row, index) => {
      const locator = row.rownum === undefined ? String(index + 1) : String(row.rownum)
      records.push({
        caseId: `${source}#${locator}`,
        source,
        locator,
        pn: (row.pn ?? '').trim(),
        desc: (row.desc ?? '').trim(),
        brand: (row.brand ?? '').trim(),
        correctionField: row.field,
        isCorrection: source === 'bclass_regen.json'
      })
    })
  }
  return records
}

/** 分类计数骨架 */
function emptyClassCount(): Record<AuditClass, number> {
  return {
    CONFIRMED_NORMAL: 0,
    CONFIRMED_CORRECTION: 0,
    DESC_MULTI_PN: 0,
    PN_DESC_CONFLICT: 0,
    CORRECTION_UNSYNCED: 0,
    UNRESOLVED_EXPECTATION: 0,
    NO_RELIABLE_EXPECTED_PN: 0
  }
}

/** 依据计数骨架 */
function emptyBasisCount(): Record<ExpectedPnBasis, number> {
  return {
    FROZEN_ENCODING_RULES: 0,
    FORMAL_CORRECTION_RECORD: 0,
    CONFIRMED_TEST_EXPECTATION: 0,
    UNRESOLVED: 0
  }
}

/** 单条记录裁决结果的中间结构 */
interface Verdict {
  classification: AuditClass
  reason: string
  expectedPn: string | null
  basis: ExpectedPnBasis
  seriesBasis: ExpectedSeriesBasis
  unresolved: string | null
  productDecision: string | null
}

/** 描述中可独立确认的系列；raw PN 不得参与该判断。 */
function readExplicitSeries(desc: string): 'GR' | 'AG' | null {
  const matched = desc.match(/(?:^|[^A-Za-z0-9])(GR|AG)(?=\d|[^A-Za-z0-9]|$)/i)?.[1]
  return matched ? (matched.toUpperCase() as 'GR' | 'AG') : null
}

function expectedFromDescription(
  series: 'GR' | 'AG',
  size: string | null,
  tolerance: string | null,
  resistance: number | null
): string | null {
  if (!size || !tolerance || resistance === null || !ORACLE_GR_SIZES.includes(size)) return null
  if (!ORACLE_TOL_CODE_BY_TEXT[tolerance]) return null
  return encodePn({ series, size, tolText: tolerance, resistance })
}

/** 已确认测试期望只按其独立确认过的规格匹配，不读取 raw PN。 */
function matchesConfirmedExpectation(
  observation: ReturnType<typeof readDescObservation>,
  expectation: (typeof CONFIRMED_TEST_EXPECTATIONS)[number]
): boolean {
  const expected = decodePn(expectation.pn)
  return (
    expected !== null &&
    observation.size === expected.size &&
    observation.tolerance === expected.tolText &&
    observation.ohm === expected.resistance
  )
}

/** 逐条裁决（不含跨记录的去重/多料号检查）。raw PN 仅作 evidence / conflict source。 */
function judgeRecord(record: RawRecord): Verdict {
  const mergedPns = Array.from(
    new Set(
      record.pn
        .split('/')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
  const primary = mergedPns[0] ?? ''
  const rawBreakdown = decodePn(primary)
  const observation = readDescObservation(record.desc)

  const unresolved = (reason: string, decision: string | null = null): Verdict => ({
    classification: 'NO_RELIABLE_EXPECTED_PN',
    reason,
    expectedPn: null,
    basis: 'UNRESOLVED',
    seriesBasis: null,
    unresolved: reason,
    productDecision: decision
  })

  const unresolvedExpectation = (reason: string): Verdict => ({
    classification: 'UNRESOLVED_EXPECTATION',
    reason,
    expectedPn: null,
    basis: 'UNRESOLVED',
    seriesBasis: null,
    unresolved: reason,
    productDecision: null
  })

  if (mergedPns.length > 1) {
    return {
      classification: 'DESC_MULTI_PN',
      reason: `同一单元格列出多个料号：${mergedPns.join(' / ')}`,
      expectedPn: null,
      basis: 'UNRESOLVED',
      seriesBasis: null,
      unresolved: '合并单元格无法确定唯一期望料号',
      productDecision: null
    }
  }

  if (observation.ohm === null) {
    return unresolved('描述中无法独立读出阻值')
  }
  if (observation.tolerance === null) {
    return unresolved('描述中无法独立读出精度')
  }
  if (!ORACLE_TOL_CODE_BY_TEXT[observation.tolerance]) {
    return unresolved(
      `精度 ${observation.tolerance} 无冻结 GR 精度码（仅 D/F/G/J/K 有码）`,
      `精度 ${observation.tolerance} 应如何编码（是否允许降级到最近冻结码）需要产品决策`
    )
  }

  const matchedExpectation = CONFIRMED_TEST_EXPECTATIONS.find((item) =>
    matchesConfirmedExpectation(observation, item)
  )
  if (matchedExpectation) {
    const expectedBreakdown = decodePn(matchedExpectation.pn)
    if (!expectedBreakdown) return unresolved(`已确认测试期望 ${matchedExpectation.source} 不符合冻结算码结构`)
    if (rawBreakdown && rawBreakdown.pn !== expectedBreakdown.pn) {
      return {
        classification: 'PN_DESC_CONFLICT',
        reason: `raw 料号 ${rawBreakdown.pn} 与已确认测试期望 ${expectedBreakdown.pn} 冲突`,
        expectedPn: null,
        basis: 'UNRESOLVED',
        seriesBasis: null,
        unresolved: 'raw PN 与已确认测试期望冲突，需数据侧确认',
        productDecision: null
      }
    }
    return {
      classification: 'CONFIRMED_NORMAL',
      reason: `与已确认测试期望一致（${matchedExpectation.source}）`,
      expectedPn: expectedBreakdown.pn,
      basis: 'CONFIRMED_TEST_EXPECTATION',
      seriesBasis: 'CONFIRMED_TEST_EXPECTATION',
      unresolved: null,
      productDecision: null
    }
  }

  const series = readExplicitSeries(record.desc)
  if (!series) {
    return unresolvedExpectation(
      record.isCorrection
        ? `订正记录（${record.correctionField ?? '未知字段'}）未独立记录 GR/AG；raw PN 只能作 evidence，不得反推系列`
        : '描述未显式给出 GR/AG，且不存在已确认测试期望；raw PN 不得反推系列'
    )
  }
  if (!observation.size) return unresolved('描述中无法独立读出封装')
  const expectedPn = expectedFromDescription(series, observation.size, observation.tolerance, observation.ohm)
  if (!expectedPn) return unresolved('依据描述显式字段无法用冻结规则编码')
  if (!rawBreakdown) {
    return unresolved('raw 料号不符合 GR/AG 冻结算码结构，无法作为冲突证据')
  }
  if (expectedPn !== rawBreakdown.pn) {
    return {
      classification: 'PN_DESC_CONFLICT',
      reason: `raw 料号 ${rawBreakdown.pn} 与描述独立重建结果 ${expectedPn} 冲突`,
      expectedPn: null,
      basis: 'UNRESOLVED',
      seriesBasis: null,
      unresolved: '料号与描述冲突，需数据侧确认以哪一侧为准',
      productDecision: null
    }
  }
  return {
    classification: 'CONFIRMED_NORMAL',
    reason: '描述显式字段经冻结规则独立重建后与 raw PN evidence 一致',
    expectedPn,
    basis: 'FROZEN_ENCODING_RULES',
    seriesBasis: 'DESCRIPTION_EXPLICIT',
    unresolved: null,
    productDecision: null
  }
}

/** 描述归一化（仅用于「同一描述对应不同料号」的比对，不改变源数据） */
function normalizeForCompare(desc: string): string {
  return desc.replace(/["'“”]/g, '').replace(/\s+/g, '').toLowerCase()
}

/** 执行审计 */
export function buildAudit(rawRecords = loadRawRecords()): AuditResult {
  const records: AuditRecord[] = rawRecords.map((record) => {
    const mergedPns = Array.from(
      new Set(
        record.pn
          .split('/')
          .map((item) => item.trim())
          .filter(Boolean)
      )
    )
    const verdict = judgeRecord(record)
    return {
      ...record,
      classification: verdict.classification,
      reason: verdict.reason,
      mergedPns,
      rawBreakdown: decodePn(mergedPns[0] ?? ''),
      breakdown: verdict.expectedPn ? decodePn(verdict.expectedPn) : null,
      observation: readDescObservation(record.desc),
      expectedPn: verdict.expectedPn,
      basis: verdict.basis,
      seriesBasis: verdict.seriesBasis,
      unresolved: verdict.unresolved,
      productDecision: verdict.productDecision
    }
  })

  // 跨记录检查：同一描述对应不同期望料号 → 全部降级为 DESC_MULTI_PN（不允许同时接受多个 PN）
  const descToPns = new Map<string, Set<string>>()
  for (const record of records) {
    if (record.expectedPn === null) continue
    const key = normalizeForCompare(record.desc)
    if (!descToPns.has(key)) descToPns.set(key, new Set())
    descToPns.get(key)!.add(record.expectedPn)
  }
  for (const record of records) {
    if (record.expectedPn === null) continue
    const pns = descToPns.get(normalizeForCompare(record.desc))
    if (!pns || pns.size <= 1) continue
    record.classification = 'DESC_MULTI_PN'
    record.reason = `同一描述在不同记录中对应多个料号：${[...pns].sort().join(' / ')}`
    record.unresolved = '同一描述对应多个料号，无法确定唯一期望'
    record.expectedPn = null
    record.basis = 'UNRESOLVED'
    record.seriesBasis = null
    record.breakdown = null
  }

  const byClassification = emptyClassCount()
  const byBasis = emptyBasisCount()
  const rowsBySource: Record<string, number> = {}
  for (const source of AUDIT_SOURCES) rowsBySource[source] = 0

  const distinctPns = new Set<string>()
  const verifiedDistinctPns = new Set<string>()
  const productDecisions = new Set<string>()
  const verifiedRecords: AuditRecord[] = []

  for (const record of records) {
    byClassification[record.classification] += 1
    byBasis[record.basis] += 1
    rowsBySource[record.source] = (rowsBySource[record.source] ?? 0) + 1
    if (record.rawBreakdown) distinctPns.add(record.rawBreakdown.pn)
    if (record.productDecision) productDecisions.add(record.productDecision)
    if (record.expectedPn !== null) {
      verifiedRecords.push(record)
      verifiedDistinctPns.add(record.expectedPn)
    }
  }

  const summary: AuditSummary = {
    rowsBySource,
    totalRows: records.length,
    byClassification,
    byBasis,
    verified: verifiedRecords.length,
    unresolved: records.length - verifiedRecords.length,
    distinctPns: distinctPns.size,
    verifiedDistinctPns: verifiedDistinctPns.size,
    productDecisions: [...productDecisions].sort()
  }

  const byCaseId = new Map<string, AuditRecord>()
  for (const record of records) byCaseId.set(record.caseId, record)

  return { records, summary, verifiedRecords, byCaseId }
}
