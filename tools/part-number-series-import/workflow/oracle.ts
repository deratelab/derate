/**
 * 独立 oracle 校验：通用 runner 消费**外部转录**的 oracle corpus，
 * 与 prepare/字段裁决的**实际输出**比对，形成 corpus 验证记录。
 *
 * 独立性约束（规划 §oracle 独立）：
 * - oracle 是维护者单独从来源转录的 expected + locator 文件；
 * - 禁止从 manifest normalizedValue、adapter/parser/generator/proposal 输出回填；
 * - 批次自身生成的 source-corpus 不因名称而自动成为独立 oracle；
 * - 缺失或错误必须有效拒绝，不得静默通过。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

export class OracleError extends Error {}

export const ORACLE_SCHEMA_VERSION = 1
const ORACLE_SUFFIX = '.oracle-corpus.json'

export interface OracleExpectation {
  caseId: string
  partNumber: string
  /** 期望的 membership；oracle 不描述推荐资格 */
  expectMembership: 'CONFIRMED' | 'UNCONFIRMED'
  /** 期望字段取值；键为来源列名，值为归一后的字符串（不参照 catalog 目标值） */
  fields: Record<string, string | null>
  /** 该 expected 的来源定位（独立转录时记录） */
  locator: string
  note?: string
}

export interface OracleCorpus {
  schemaVersion: 1
  oracleId: string
  seriesKey: string
  /** 转录方式与复核层级，原样保留，不升级为人工确认 */
  provenance: { method: string; reviewer: string; note: string }
  expectations: OracleExpectation[]
}

export interface ActualCase {
  partNumber: string
  membership: 'CONFIRMED' | 'UNCONFIRMED'
  fields: Record<string, string | null>
  evidenceIds: string[]
}

export interface OracleCaseResult {
  caseId: string
  partNumber: string
  verdict: 'MATCH' | 'MISMATCH' | 'MISSING' | 'UNEXPECTED'
  mismatches: Array<{ dimension: 'membership' | string; expected: string | null; actual: string | null }>
}

export interface OracleRunResult {
  oracleId: string
  seriesKey: string
  cases: OracleCaseResult[]
  counts: Record<OracleCaseResult['verdict'], number>
  passed: boolean
}

// ────────────────────────── 解析 ──────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new OracleError(`${label} 必须是对象`)
  return value
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OracleError(`${label} 必须是非空字符串`)
  }
  return value.trim()
}

export function parseOracleCorpus(value: unknown): OracleCorpus {
  const root = record(value, 'oracle')
  if (root.schemaVersion !== ORACLE_SCHEMA_VERSION) {
    throw new OracleError(`oracle.schemaVersion 必须为 ${ORACLE_SCHEMA_VERSION}，收到 ${String(root.schemaVersion)}`)
  }
  for (const key of ['oracleId', 'seriesKey', 'provenance', 'expectations']) {
    if (root[key] === undefined) throw new OracleError(`oracle 缺少字段：${key}`)
  }
  const provenanceRaw = record(root.provenance, 'oracle.provenance')
  if (!Array.isArray(root.expectations) || root.expectations.length === 0) {
    throw new OracleError('oracle.expectations 必须是非空数组')
  }
  const expectations: OracleExpectation[] = root.expectations.map((item, index) => {
    const entry = record(item, `oracle.expectations[${index}]`)
    const fieldsRaw = record(entry.fields, `oracle.expectations[${index}].fields`)
    const fields: Record<string, string | null> = {}
    for (const [key, raw] of Object.entries(fieldsRaw)) {
      fields[key] = raw === null ? null : string(raw, `oracle.expectations[${index}].fields.${key}`)
    }
    const membership = string(entry.expectMembership, `oracle.expectations[${index}].expectMembership`)
    if (membership !== 'CONFIRMED' && membership !== 'UNCONFIRMED') {
      throw new OracleError(`oracle.expectations[${index}].expectMembership 取值非法：${membership}`)
    }
    return {
      caseId: string(entry.caseId, `oracle.expectations[${index}].caseId`),
      partNumber: string(entry.partNumber, `oracle.expectations[${index}].partNumber`),
      expectMembership: membership,
      fields,
      locator: string(entry.locator, `oracle.expectations[${index}].locator`),
      note: entry.note === undefined ? undefined : String(entry.note)
    }
  })
  const seen = new Set<string>()
  for (const item of expectations) {
    if (seen.has(item.partNumber)) throw new OracleError(`oracle 存在重复 partNumber：${item.partNumber}`)
    seen.add(item.partNumber)
  }
  return {
    schemaVersion: ORACLE_SCHEMA_VERSION,
    oracleId: string(root.oracleId, 'oracle.oracleId'),
    seriesKey: string(root.seriesKey, 'oracle.seriesKey'),
    provenance: {
      method: string(provenanceRaw.method, 'oracle.provenance.method'),
      reviewer: string(provenanceRaw.reviewer, 'oracle.provenance.reviewer'),
      note: String(provenanceRaw.note ?? '')
    },
    expectations
  }
}

export function readOracleCorpus(corpusPath: string): OracleCorpus {
  const absolute = path.resolve(corpusPath)
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new OracleError(`oracle corpus 文件不存在：${corpusPath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    throw new OracleError(`oracle corpus 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  return parseOracleCorpus(parsed)
}

/** 通用 runner：自动发现目录下的数据 corpus（按文件名排序，确定性）。 */
export function discoverOracleCorpora(directory: string): Array<{ file: string; corpus: OracleCorpus }> {
  const absolute = path.resolve(directory)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new OracleError(`oracle 目录不存在：${directory}`)
  }
  return readdirSync(absolute)
    .filter((name) => name.endsWith(ORACLE_SUFFIX))
    .sort()
    .map((file) => ({ file, corpus: readOracleCorpus(path.join(absolute, file)) }))
}

// ────────────────────────── 比对 ──────────────────────────

export function runOracleVerification(
  corpus: OracleCorpus,
  actuals: readonly ActualCase[],
  seriesKey: string
): OracleRunResult {
  if (corpus.seriesKey !== seriesKey) {
    throw new OracleError(
      `oracle ${corpus.oracleId} 的 seriesKey=${corpus.seriesKey} 与本次 seriesKey=${seriesKey} 不一致`
    )
  }
  const actualByPn = new Map(actuals.map((item) => [item.partNumber, item]))
  const cases: OracleCaseResult[] = []

  for (const expectation of corpus.expectations) {
    const actual = actualByPn.get(expectation.partNumber)
    if (!actual) {
      // oracle 声明 PN 但实际侧完全没有该 PN 记录：
      // 期望 UNCONFIRMED 时「不存在」即为正确（未确认不得出现），否则 MISSING。
      cases.push({
        caseId: expectation.caseId,
        partNumber: expectation.partNumber,
        verdict: expectation.expectMembership === 'UNCONFIRMED' ? 'MATCH' : 'MISSING',
        mismatches:
          expectation.expectMembership === 'UNCONFIRMED'
            ? []
            : [{ dimension: 'membership', expected: expectation.expectMembership, actual: null }]
      })
      continue
    }
    const mismatches: OracleCaseResult['mismatches'] = []
    if (actual.membership !== expectation.expectMembership) {
      mismatches.push({
        dimension: 'membership',
        expected: expectation.expectMembership,
        actual: actual.membership
      })
    }
    for (const [field, expected] of Object.entries(expectation.fields).sort()) {
      const got = actual.fields[field] ?? null
      if (got !== expected) {
        mismatches.push({ dimension: field, expected, actual: got })
      }
    }
    cases.push({
      caseId: expectation.caseId,
      partNumber: expectation.partNumber,
      verdict: mismatches.length === 0 ? 'MATCH' : 'MISMATCH',
      mismatches
    })
  }

  // 实际侧存在但 oracle 未声明 → 不得静默计入成功
  const declared = new Set(corpus.expectations.map((item) => item.partNumber))
  for (const actual of [...actuals].sort((left, right) => (left.partNumber < right.partNumber ? -1 : 1))) {
    if (declared.has(actual.partNumber)) continue
    cases.push({
      caseId: `undeclared:${actual.partNumber}`,
      partNumber: actual.partNumber,
      verdict: actual.membership === 'UNCONFIRMED' ? 'MATCH' : 'UNEXPECTED',
      mismatches:
        actual.membership === 'UNCONFIRMED'
          ? []
          : [{ dimension: 'membership', expected: null, actual: actual.membership }]
    })
  }

  const counts: Record<OracleCaseResult['verdict'], number> = { MATCH: 0, MISMATCH: 0, MISSING: 0, UNEXPECTED: 0 }
  for (const item of cases) counts[item.verdict] += 1
  return {
    oracleId: corpus.oracleId,
    seriesKey: corpus.seriesKey,
    cases,
    counts,
    passed: counts.MISMATCH === 0 && counts.MISSING === 0 && counts.UNEXPECTED === 0
  }
}
