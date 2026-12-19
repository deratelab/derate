import path from 'node:path'
import { beforeAll } from 'vitest'
import { partDatabase } from '../../support/historical-reference-catalog'
import { readReplayFile } from '../../../../tools/part-number-series-import/evidence-paths'
import { scienticAllSeriesSourceAdapter } from '../../../../tools/part-number-series-import/adapters/scientic-all-series-source'
import {
  loadSupplement,
  resolvePartFields,
  resolutionView,
  verifySupplementSource,
  type JsonRecord,
  type MembershipRecordInput,
  type PartFieldResolution,
  type SourceBinding,
  type SourceFieldView,
  type SupplementFact,
  type SupplementalSource
} from '../../../../tools/part-number-series-import/field-defaults-override'
import { buildScienticCatalogProposal } from '../../../../tools/part-number-series-import/scientic-catalog-proposal'

export const frontendRoot = path.resolve(__dirname, '../../../..')
const SUPPLEMENT_DIR = 'docs/maintenance/evidence/part-number/scientic-all-series-source/supplements/swai252012h'
export const SUPPLEMENT_FILE = SUPPLEMENT_DIR + '/swai252012h-defaults.v1.json'
export const EXPECTED_FILE = SUPPLEMENT_DIR + '/expected-corpus.v1.json'

export const supplement = loadSupplement(frontendRoot, SUPPLEMENT_FILE)
export const expected = JSON.parse(readReplayFile(EXPECTED_FILE, process.env, frontendRoot).toString('utf8')) as {
  pilotPartNumbers: string[]
  expectedFields: Record<string, Record<string, { status: string; value?: string; basis?: string; role?: string; projected?: boolean }>>
  datasheetDcrMax: Record<string, string>
  datasheetDcrTyp: Record<string, string>
  expectedScopeRejections: Array<{ probe: string; reason: string; real: boolean }>
}
export const rawSupplement = JSON.parse(readReplayFile(SUPPLEMENT_FILE, process.env, frontendRoot).toString('utf8')) as JsonRecord

export const PILOT = supplement.scope.applicablePartNumbers
export const baseline = buildScienticCatalogProposal(frontendRoot, partDatabase)
export const augmented = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
export const report = (() => {
  const value = augmented.packageDefaults
  if (!value) throw new Error('packageDefaults report is missing')
  return value
})()

export let memberships: MembershipRecordInput[] = []
let sourceHashes: ReadonlyMap<string, string>
beforeAll(() => {
  const batch = scienticAllSeriesSourceAdapter.prepare(frontendRoot)
  const corpus = batch.corpus as { membershipCases: MembershipRecordInput[] }
  memberships = corpus.membershipCases
  const contract = batch.contract as { sourceMetadata: Array<{ sourceId: string; sha256: string }> }
  sourceHashes = new Map(contract.sourceMetadata.map(item => [item.sourceId, item.sha256.toUpperCase()]))
})

export function recordOf(partNumber: string): MembershipRecordInput {
  const record = memberships.find((item) => item.partNumber === partNumber)
  if (!record) throw new Error('membership not found: ' + partNumber)
  return record
}

/** 用真实记录克隆出「机制反例」探针；明确标注为 fixture，不冒充官方来源。 */
export function syntheticRecord(partNumber: string, options: { seriesKey?: string } = {}): MembershipRecordInput {
  const base = recordOf('SWAI252012HR24M')
  return {
    ...base,
    partNumber,
    normalizedPartNumber: partNumber,
    seriesKey: options.seriesKey ?? base.seriesKey,
    sourceEvidence: [...base.sourceEvidence],
    fields: base.fields.map((field) => ({ ...field, evidence: [...(field.evidence ?? [])] }))
  }
}

export function numericOf(value: string | null | undefined): number {
  return Number(String(value ?? '').replace(/[^0-9.]/g, ''))
}

export function brochureDcrMax(partNumber: string): string | null {
  const record = recordOf(partNumber)
  const field = record.fields.find((item) => item.field === 'DCR Max')
  return field && field.usableValue !== null ? field.usableValue : null
}

export const entryOf = (partNumber: string) => augmented.entries.find((entry) => entry.normalizedPartNumber === partNumber) ?? null

/**
 * 已验证来源绑定表：verified source metadata + 补充来源。
 * 与目录提案共用来源绑定，保证「同一来源、同一 hash」在两处一致。
 */
export function buildSourceBindings(extra: readonly SupplementalSource[] = []): SourceBinding[] {
  // 基础来源与 membership 来自同一次来源校验，补充来源只写入本次裁决的副本。
  const bindings = new Map(sourceHashes)
  for (const item of extra) bindings.set(item.source.sourceId, item.source.sha256.toUpperCase())
  return [...bindings.entries()].map(([sourceId, sha256]) => ({ sourceId, sha256 })).sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1))
}

/**
 * 兼容包装：把统一裁决结果按来源列名展开为只读视图（机械派生，非二次判定）。
 * 既有语料按 `field === 'DCR Max' | 'Inductance' | 'size' | ...` 查阅，口径不变。
 */
export function resolveEffectiveFields(record: MembershipRecordInput, supp: SupplementalSource) {
  const part: PartFieldResolution = resolvePartFields(record, supp, {
    frontendRoot,
    sourceBindings: buildSourceBindings([supp])
  })
  return {
    partNumber: part.partNumber,
    inScope: part.inScope,
    scopeDecision: part.scopeDecision,
    fields: resolutionView(part.resolutions) as SourceFieldView[],
    retainedCompanions: part.retainedCompanions,
    resolutions: part.resolutions,
    gate: part.gate
  }
}

/** 按 (PN, 字段) 取唯一事实：事实 id 由来源清单决定，测试不硬编码命名 */
function factOf(partNumber: string, field: string): SupplementFact {
  const matches = supplement.facts.filter(
    (item) => item.field === field && item.applicablePartNumbers.includes(partNumber)
  )
  if (matches.length !== 1) {
    throw new Error(`expected exactly one ${field} fact for ${partNumber}, got ${matches.length}`)
  }
  return matches[0]!
}

export const factIdOf = (partNumber: string, field: string) => factOf(partNumber, field).factId

/** 构造一条**明确标注为测试 fixture**的事实，不冒充官方来源。 */
export function fixtureFact(partNumber: string, field: string, overrides: Partial<SupplementFact> = {}): SupplementFact {
  return {
    ...factOf(partNumber, field),
    ...overrides,
    evidenceClass: 'TEST_FIXTURE_LABELED_NOT_OFFICIAL',
    notes: ['测试 fixture：只用于验证门禁机制，不是官方来源事实']
  }
}

/** 用给定事实构造受控 fixture 来源（必须重新核验归档字节才能进入裁决） */
export function supplementWith(facts: readonly SupplementFact[]): SupplementalSource {
  return verifySupplementSource({ ...supplement, facts: [...facts] }, frontendRoot)
}

/**
 * 构造带**合成 `size` 行级证据**的 membership 记录（单位与条件齐备）。
 * SWAI 手册本身没有 size 列，所以这是明确标注的 fixture，不是官方事实。
 */
export function withSyntheticSizeEvidence(
  record: MembershipRecordInput,
  size: { rawValue: string; normalizedValue: string; unit: string | null; conditions: string | null }
): MembershipRecordInput {
  return {
    ...record,
    sourceEvidence: (record.sourceEvidence as JsonRecord[]).map((evidence, index) =>
      index === 0
        ? {
            ...evidence,
            evidenceId: `${String(evidence.evidenceId)}-SIZE-FIXTURE`,
            fieldEvidence: [
              ...((evidence.fieldEvidence as JsonRecord[]) ?? []),
              {
                field: 'size',
                role: 'body_dimension_nominal',
                rawValue: size.rawValue,
                normalizedValue: size.normalizedValue,
                unit: size.unit,
                unitStatus: size.unit === null ? 'unknown' : 'defined',
                conditions: size.conditions,
                reviewState: 'OK'
              }
            ]
          }
        : evidence
    )
  }
}

export function resolveOf(supp: SupplementalSource, partNumber: string) {
  return resolveEffectiveFields(recordOf(partNumber), supp)
}
