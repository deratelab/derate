/**
 * Series/Package Defaults + Override：**唯一的字段裁决实现**。
 *
 * 所有下游消费（Catalog Proposal 投影、四分类差分、报告）只读本模块产出的
 * `FieldResolution`，**不得**重新选值、换单位或重建 provenance。
 *
 * ## 统一裁决管线（有序，前一步不通过不进入下一步）
 *
 * ```
 * Verified Source → Applicable Facts → Qualification → Blocking
 *   → Semantic Consistency → Override → Field Resolution → Projection / Report（纯消费）
 * ```
 *
 * 1. **Verified Source** —— 只有经 `loadSupplement()`（逐字节复核归档原件）产出的来源对象可进入
 *    裁决；模块私有 `WeakSet` 品牌 + 每次裁决再次复核归档字节 + 每条事实的 `sourceId → sha256`
 *    必须在调用方提供的**已验证来源绑定表**中命中。绕过加载器或虚构 `sourceId` / `hash` /
 *    `locator` 一律 fail-closed。
 * 2. **Applicable Facts** —— 聚合该 PN 的**全部**适用事实（含 `projectableToCatalog=false`
 *    者，它们仍参与阻断）。事实按 `factId` 去重与全序排序；membership 同名字段重复且取值不一致
 *    即为冲突；来源证据同一属性出现多个不同取值即为歧义（**禁止 first/last-wins**）。
 * 3. **Qualification** —— 逐事实判定：来源绑定、locator、review 状态、可用标记、取值非空、
 *    取值语义、单位语义、角色语义（本体 vs 焊盘）、bounds 与取值自洽、测量条件。
 * 4. **Blocking** —— **在选择之前**聚合全部适用事实的 `CONFLICT` / `BLOCKED` / `REVIEW_REQUIRED`；
 *    命中即整字段阻断，默认值与低优先级事实不得回填。
 * 5. **Semantic Consistency** —— 比较 `(取值, 单位, 取值语义, 角色类别, bounds, 实际测量条件)`：
 *    数值相同但条件或 bounds 不同**不是同一事实**，不得判 `CONCORDANT`，也不得直接 `AVAILABLE`。
 * 6. **Override** —— 择胜必须由唯一事实声明 `overrideOf{replacedFactIds 覆盖其余全部候选,
 *    basis 非空}`；**即使双方各只有一条事实**、即使一方是系列默认值，缺少替代依据一律保持冲突。
 * 7. **Field Resolution** —— 唯一裁决结果：`status` / `selected` / `specString` / 全部候选与落选
 *    原因 / 裁决阶段与规则。`AVAILABLE` 必有有效选中事实（不变式强制）。
 * 8. **Projection / Report** —— 只消费 `specString` 与 `selected`；不换单位、不重标记、不重建
 *    provenance。状态、冲突计数与 `resolutionFingerprint` 全部从最终裁决生成。
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isExternalEvidence, isExternalReplayFile, PrivateEvidenceError, readEvidenceFile, readReplayFile } from './evidence-paths'
import path from 'node:path'

export type JsonRecord = Record<string, unknown>

export type SupplementApplicability =
  | 'EXACT_PN_FACT'
  | 'SERIES_PACKAGE_DEFAULT'
  | 'CODING_RULE_EXACT_CONFIRMED_PN'

export type ValueKind = 'NOMINAL' | 'TYPICAL' | 'MAX' | 'MIN'

export type FactReviewState = 'OK' | 'REVIEW_REQUIRED' | 'BLOCKED'

export type EffectiveFieldStatus = 'AVAILABLE' | 'UNKNOWN' | 'REVIEW_REQUIRED' | 'BLOCKED' | 'CONFLICT'

export type FactOrigin = 'MEMBERSHIP_EXACT' | 'SUPPLEMENT_EXACT' | 'SUPPLEMENT_DEFAULT'

export type ConsistencyDimension = 'value' | 'unit' | 'valueKind' | 'role' | 'bounds' | 'conditions'

export type AdjudicationStage =
  | 'APPLICABLE_FACTS'
  | 'QUALIFICATION'
  | 'BLOCKING'
  | 'CONSISTENCY'
  | 'OVERRIDE'
  | 'FIELD_RESOLUTION'

/** 角色语义守卫：本体尺寸不得由焊盘 / 载带尺寸冒充 */
export type RoleGuard = 'BODY_DIMENSION' | null

export interface SpecFieldRule {
  /** 来源列名链：链上任一出现字段都参与阻断聚合（不看是否可投影） */
  sources: readonly string[]
  requiredValueKind: ValueKind
  /** 目标字段要求的单位；`null` 表示该字段不带单位 */
  expectedUnit: string | null
  roleGuard: RoleGuard
}

/**
 * catalog `inductor` spec 字段 → 来源列名链 + 目标语义。
 * **唯一**的字段身份与语义来源：解析层与投影层都从这里读，不各自维护一份。
 */
export const CATALOG_SPEC_SOURCE_RULES: Readonly<Record<string, SpecFieldRule>> = {
  inductance: { sources: ['Inductance', 'inductance'], requiredValueKind: 'NOMINAL', expectedUnit: 'uH', roleGuard: null },
  dcr: { sources: ['DCR Max', 'DCR', 'dcr'], requiredValueKind: 'MAX', expectedUnit: 'mΩ', roleGuard: null },
  tolerance: { sources: ['Tolerance', 'tolerance'], requiredValueKind: 'NOMINAL', expectedUnit: null, roleGuard: null },
  size: { sources: ['size'], requiredValueKind: 'NOMINAL', expectedUnit: 'mm', roleGuard: 'BODY_DIMENSION' }
}

/** 来源列名 → 取值语义（补充事实声明必须与本表一致，否则解析层拒绝） */
export const SOURCE_FIELD_VALUE_KIND: Readonly<Record<string, ValueKind>> = {
  Inductance: 'NOMINAL',
  inductance: 'NOMINAL',
  'DCR Max': 'MAX',
  'DCR Typ': 'TYPICAL',
  DCR: 'MAX',
  dcr: 'MAX',
  'Isat Max': 'MAX',
  'Isat Typ': 'TYPICAL',
  'Irms Max': 'MAX',
  'Irms Typ': 'TYPICAL',
  size: 'NOMINAL',
  sizeTolerance: 'NOMINAL',
  Tolerance: 'NOMINAL',
  tolerance: 'NOMINAL',
  height: 'MAX'
}

/** 取值依赖测试条件的字段：必须声明真实条件（哨兵不算） */
export const CONDITION_DEPENDENT_FIELDS: readonly string[] = [
  'Inductance',
  'inductance',
  'DCR Max',
  'DCR Typ',
  'DCR',
  'dcr',
  'Isat Max',
  'Isat Typ',
  'Irms Max',
  'Irms Typ'
]

const CONDITION_SENTINELS = new Set(['', 'UNKNOWN', 'unknown', 'N/A', 'n/a', 'NONE', 'none'])
const PAD_ROLE_PATTERN = /pad|carrier|载带|焊盘|引脚|lead/i
const BODY_ROLE_PATTERN = /body|本体|尺寸|dimension/i
const SHA256_PATTERN = /^[A-Fa-f0-9]{64}$/

export function isMeaningfulCondition(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false
  return !CONDITION_SENTINELS.has(value.trim())
}

export interface SupplementSourceMetadata {
  sourceId: string
  path: string
  sha256: string
  byteLength: number
  title: string
  specNo: string
  revision: string
  effectiveDate: string
  origin: string
  extractionMethod: string
  reviewLevel: string
  reviewMethod: string
  humanVerified: boolean
}

export interface SupplementScope {
  manufacturer: string
  sourceSeriesKey: string
  productCode: string
  dimensionCode: string
  featureType: string
  specialSuffix: string | null
  packageNominal: string
  applicablePartNumbers: string[]
  scopeStatement: string
  scopeLocator: string
  unprovenDimensions: string[]
  crossVersionNote: string
}

export interface SupplementConfirmation {
  confirmedBy: string
  confirmedAt: string
  object: string
  basis: string
  scope: string
  result: string
}

export interface SupplementFactBounds {
  lower: string | null
  upper: string | null
}

export interface SupplementFactOverride {
  replacedFactIds: string[]
  basis: string
}

export interface SupplementFact {
  factId: string
  field: string
  role: string
  valueKind: ValueKind
  rawValue: string
  normalizedValue: string | null
  unit: string | null
  conditions: string | null
  bounds: SupplementFactBounds | null
  version: string
  locator: string
  applicability: SupplementApplicability
  applicablePartNumbers: string[]
  projectableToCatalog: boolean
  reviewState: FactReviewState
  usableForDownstream: boolean
  reviewLevel: string
  reviewMethod: string
  evidenceClass: string
  overrideOf: SupplementFactOverride | null
  notes: string[]
}

export interface SupplementalSource {
  schemaVersion: 1
  supplementId: string
  task: string
  manufacturer: string
  sourceSeriesKey: string
  source: SupplementSourceMetadata
  scope: SupplementScope
  facts: SupplementFact[]
  excludedFromProjection: Array<{ field: string; reason: string }>
  confirmations: SupplementConfirmation[]
  reviewState: string
  usableForDownstream: boolean
}

export interface MembershipFieldInput {
  field: string
  status: string
  usableValue: string | null
  evidence: JsonRecord[]
}

export interface MembershipRecordInput {
  partNumber: string | null
  normalizedPartNumber: string | null
  seriesKey: string | null
  membershipStatus: string
  sourceEvidence: JsonRecord[]
  fields: MembershipFieldInput[]
}

/** 已验证来源绑定表：调用方提供的 `sourceId → sha256` */
export interface SourceBinding {
  sourceId: string
  sha256: string
}

export interface ResolutionOptions {
  /** 用于再次复核归档原件字节 */
  frontendRoot: string
  /** 已验证来源绑定（SC-2 契约 verified source metadata + 补充来源） */
  sourceBindings: readonly SourceBinding[]
}

export interface FieldResolutionCandidate {
  factId: string
  origin: FactOrigin
  sourceField: string
  sourceId: string
  sourceSha256: string
  locator: string
  rawValue: string
  normalizedValue: string | null
  unit: string | null
  role: string
  valueKind: ValueKind | null
  bounds: SupplementFactBounds | null
  conditions: string | null
  reviewState: string
  /** per-fact 可用标记：补充事实必须为 true；membership 侧的可用性由 SC-2 冻结门禁决定 */
  usableForDownstream: boolean
  reviewLevel: string
  reviewMethod: string
  evidenceClass: string | null
  projectableToCatalog: boolean
  disposition: 'SELECTED' | 'REJECTED'
  reason: string
}

export interface FieldResolution {
  /** 裁决目标的稳定键：catalog spec 名，或仅来源字段名 */
  key: string
  /** catalog spec 字段名；`null` = 该目标不进入 catalog specs */
  specField: string | null
  targetKind: 'CATALOG_SPEC' | 'SOURCE_FIELD_ONLY'
  sourceFields: string[]
  status: EffectiveFieldStatus
  /** AVAILABLE 时必非空 */
  selected: FieldResolutionCandidate | null
  /** 逐字写入 catalog specs 的字符串（value + unit，无换算、无重标记）；非 spec 目标为 null */
  specString: string | null
  valueKind: ValueKind | null
  requiredValueKind: ValueKind
  unit: string | null
  expectedUnit: string | null
  bounds: SupplementFactBounds | null
  conditions: string | null
  conditionMismatch: boolean
  conditionsUnknown: boolean
  conflictDimensions: ConsistencyDimension[]
  replacedFactIds: string[]
  decision: { stage: AdjudicationStage; rule: string; reason: string }
  candidates: FieldResolutionCandidate[]
  evidenceIds: string[]
  provenance: string[]
  blockingReasons: string[]
}

export interface ResolutionGate {
  fieldsResolved: number
  fieldsAvailable: number
  fieldsConflictRetained: number
  fieldsBlockedByApplicableFact: number
  fieldsConditionOrBoundsConflict: number
  fieldsConditionMismatch: number
  fieldsConditionsUnknown: number
  overridesApplied: number
  factsConsidered: number
  factsDisqualifiedSource: number
  factsNullValueRejected: number
  factsValueKindRejected: number
  factsUnitRejected: number
  factsRoleRejected: number
  factsBoundsInconsistentRejected: number
  factsConditionsRejected: number
  factsUnavailableExcluded: number
  factsBlockedExcluded: number
  factsExcludedByPrecedence: number
  factsDuplicateCollapsed: number
  factsExcludedOutOfScope: number
  /** 资格判定未通过（含 null / 语义 / 单位 / 角色 / bounds / 条件 / 来源）的事实总数 */
  factsIneligibleExcluded: number
  /** 兼容别名：等价于 `fieldsBlockedByApplicableFact`（阻断先于选择生效的字段数） */
  fieldsBlockedNotBypassed: number
}

export interface PartFieldResolution {
  partNumber: string
  seriesKey: string | null
  inScope: boolean
  scopeDecision: { basis: string; matchedDimensions: string[]; rejectedDimensions: string[] }
  /** 全部裁决结果，按 key 排序；含 catalog spec 与仅来源字段目标 */
  resolutions: FieldResolution[]
  /** 明确不可投影但已保留的补充事实（伴随事实） */
  retainedCompanions: Array<{
    factId: string
    field: string
    role: string
    valueKind: string
    normalizedValue: string | null
    unit: string | null
    bounds: SupplementFactBounds | null
    conditions: string | null
    reason: string
  }>
  gate: ResolutionGate
  notes: string[]
}

export class FieldDefaultsOverrideInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FieldDefaultsOverrideInputError'
  }
}

/** 只有经磁盘校验的来源对象才被登记；手写字面量无法进入裁决。 */
const VERIFIED_SUPPLEMENTS = new WeakSet<object>()

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex').toUpperCase()
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function recordValue(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new FieldDefaultsOverrideInputError(label + ' must be an object')
  return value
}

function recordsValue(value: unknown, label: string): JsonRecord[] {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) {
    throw new FieldDefaultsOverrideInputError(label + ' must be an array of objects')
  }
  return value as JsonRecord[]
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FieldDefaultsOverrideInputError(label + ' must be a non-empty string')
  }
  return value
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new FieldDefaultsOverrideInputError(label + ' must be a string or null')
  return value
}

function stringArrayValue(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new FieldDefaultsOverrideInputError(label + ' must be a string array')
  }
  return value as string[]
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new FieldDefaultsOverrideInputError(label + ' must be a boolean')
  return value
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new FieldDefaultsOverrideInputError(label + ' must be an integer')
  }
  return value
}

function oneOfValue<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  const text = stringValue(value, label)
  if (!(allowed as readonly string[]).includes(text)) {
    throw new FieldDefaultsOverrideInputError(`${label} must be one of ${allowed.join(' / ')}: ${text}`)
  }
  return text as T
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

function canonicalValue(value: string | null): string {
  if (value === null) return 'null'
  const trimmed = value.trim()
  const numeric = Number(trimmed)
  return trimmed !== '' && Number.isFinite(numeric) ? String(numeric) : trimmed
}

function normalizedBounds(candidate: {
  valueKind: ValueKind | null
  normalizedValue: string | null
  bounds: SupplementFactBounds | null
}): string | null {
  if (candidate.valueKind === 'MAX' || candidate.valueKind === 'MIN') return canonicalValue(candidate.normalizedValue)
  if (candidate.bounds === null) return null
  return JSON.stringify([canonicalValue(candidate.bounds.lower), canonicalValue(candidate.bounds.upper)])
}

function normalizedCondition(conditions: string | null): string | null {
  if (conditions === null) return null
  const trimmed = conditions.trim()
  return trimmed === '' ? null : trimmed
}

function roleClass(role: string): string {
  if (PAD_ROLE_PATTERN.test(role)) return 'PAD'
  if (BODY_ROLE_PATTERN.test(role)) return 'BODY'
  return 'OTHER'
}

function consistencyKey(candidate: FieldResolutionCandidate): string {
  return JSON.stringify([
    canonicalValue(candidate.normalizedValue),
    candidate.unit,
    candidate.valueKind,
    roleClass(candidate.role),
    normalizedBounds(candidate),
    normalizedCondition(candidate.conditions)
  ])
}

function consistencyDimensions(
  left: FieldResolutionCandidate,
  right: FieldResolutionCandidate
): ConsistencyDimension[] {
  const pairs: Array<[ConsistencyDimension, string, string]> = [
    ['conditions', String(normalizedCondition(left.conditions)), String(normalizedCondition(right.conditions))],
    ['bounds', String(normalizedBounds(left)), String(normalizedBounds(right))],
    ['role', roleClass(left.role), roleClass(right.role)],
    ['valueKind', String(left.valueKind), String(right.valueKind)],
    ['unit', String(left.unit), String(right.unit)],
    ['value', canonicalValue(left.normalizedValue), canonicalValue(right.normalizedValue)]
  ]
  return pairs.filter(([, a, b]) => a !== b).map(([dimension]) => dimension)
}

// ───────────────────────── Verified Source ─────────────────────────

function assertArchiveDigest(frontendRoot: string, relativePath: string, expectedSha: string, expectedBytes: number): void {
  const label = path.basename(relativePath)
  let bytes: Buffer
  try {
    if (isExternalEvidence(relativePath)) {
      bytes = readEvidenceFile(relativePath, process.env, frontendRoot)
    } else {
      const root = realpathSync(frontendRoot)
      const candidate = realpathSync(path.resolve(root, relativePath))
      const relative = path.relative(root, candidate)
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new FieldDefaultsOverrideInputError('archived supplement path escapes frontend root: ' + label)
      }
      bytes = isExternalEvidence(relative)
        ? readEvidenceFile(relative, process.env, frontendRoot)
        : readFileSync(candidate)
    }
  } catch (error) {
    if (error instanceof PrivateEvidenceError || error instanceof FieldDefaultsOverrideInputError) throw error
    throw new FieldDefaultsOverrideInputError('archived supplement source is missing: ' + label)
  }
  const actualSha = sha256(bytes)
  if (actualSha !== expectedSha.toUpperCase()) {
    throw new FieldDefaultsOverrideInputError(
      `supplement source SHA-256 drift for ${label}: ${actualSha} != ${expectedSha.toUpperCase()}`
    )
  }
  const actualBytes = bytes.byteLength
  if (actualBytes !== expectedBytes) {
    throw new FieldDefaultsOverrideInputError(`supplement source byte length drift: ${actualBytes} != ${expectedBytes}`)
  }
}

/** 读取并逐字节校验补充来源；只有经此函数产出的对象可进入裁决。 */
export function loadSupplement(frontendRoot: string, relativePath: string): SupplementalSource {
  const absolute = path.resolve(frontendRoot, relativePath)
  const relative = path.relative(path.resolve(frontendRoot), absolute)
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new FieldDefaultsOverrideInputError('supplement path escapes frontend root: ' + relativePath)
  }
  const normalized = relative.split(path.sep).join('/')
  let bytes: Buffer
  try {
    bytes = readFileSync(absolute)
  } catch {
    if (isExternalReplayFile(normalized)) {
      bytes = readReplayFile(normalized, process.env, frontendRoot)
    } else {
      throw new FieldDefaultsOverrideInputError('supplement bytes are missing: ' + relativePath)
    }
  }
  const raw = JSON.parse(bytes.toString('utf8')) as unknown
  const source = recordValue(recordValue(raw, 'supplement').source, 'supplement.source')
  const expectedSha = stringValue(source.sha256, 'supplement.source.sha256').toUpperCase()
  const archivePath = stringValue(source.path, 'supplement.source.path')
  assertArchiveDigest(frontendRoot, archivePath, expectedSha, numberValue(source.byteLength, 'supplement.source.byteLength'))
  const supplement = parseSupplement(raw)
  VERIFIED_SUPPLEMENTS.add(supplement)
  return supplement
}

/** 每次裁决前重新核验：来源必须仍是经字节复核的归档原件。 */
export function assertSupplementVerified(supplement: SupplementalSource, frontendRoot: string): void {
  if (!VERIFIED_SUPPLEMENTS.has(supplement)) {
    throw new FieldDefaultsOverrideInputError(
      'supplement source is not verified: 必须经 loadSupplement() 或 verifySupplementSource() 校验后进入裁决（拒绝手写字面量）'
    )
  }
  if (supplement.reviewState !== 'OK' || supplement.usableForDownstream !== true) {
    throw new FieldDefaultsOverrideInputError(
      `supplement ${supplement.supplementId} is not usable for downstream: ${supplement.reviewState}`
    )
  }
  assertArchiveDigest(
    frontendRoot,
    supplement.source.path,
    supplement.source.sha256,
    supplement.source.byteLength
  )
}

/**
 * 登记一个**已复核归档字节**的来源对象（内容可被受控替换，用于反例 fixture）。
 *
 * 这里只重新核验归档原件字节，不放行任何伪造：`sourceId → sha256` 仍必须在裁决时
 * 命中调用方提供的已验证来源绑定表，因此虚构 sourceId / hash 依旧 fail-closed。
 */
export function verifySupplementSource(
  supplement: SupplementalSource,
  frontendRoot: string
): SupplementalSource {
  if (supplement.reviewState !== 'OK' || supplement.usableForDownstream !== true) {
    throw new FieldDefaultsOverrideInputError(
      `supplement ${supplement.supplementId} is not usable for downstream: ${supplement.reviewState}`
    )
  }
  assertArchiveDigest(
    frontendRoot,
    supplement.source.path,
    supplement.source.sha256,
    supplement.source.byteLength
  )
  VERIFIED_SUPPLEMENTS.add(supplement)
  return supplement
}

function assertBoundsConsistency(fact: SupplementFact): void {
  if (fact.valueKind === 'MAX') {
    if (!fact.bounds || fact.bounds.upper === null) {
      throw new FieldDefaultsOverrideInputError(`fact ${fact.factId}: MAX 取值必须声明上界 bounds.upper`)
    }
    if (fact.bounds.lower !== null) {
      throw new FieldDefaultsOverrideInputError(`fact ${fact.factId}: MAX 取值不得声明下界`)
    }
  } else if (fact.valueKind === 'MIN') {
    if (!fact.bounds || fact.bounds.lower === null) {
      throw new FieldDefaultsOverrideInputError(`fact ${fact.factId}: MIN 取值必须声明下界 bounds.lower`)
    }
    if (fact.bounds.upper !== null) {
      throw new FieldDefaultsOverrideInputError(`fact ${fact.factId}: MIN 取值不得声明上界`)
    }
  } else if (fact.bounds && (fact.bounds.lower === null) !== (fact.bounds.upper === null)) {
    throw new FieldDefaultsOverrideInputError(
      `fact ${fact.factId}: ${fact.valueKind} 取值的 bounds 必须两侧同时给出或同时缺省`
    )
  }
}

function parseBounds(value: unknown, factId: string): SupplementFactBounds | null {
  if (value === null || value === undefined) return null
  const raw = recordValue(value, factId + '.bounds')
  return {
    lower: nullableString(raw.lower, factId + '.bounds.lower'),
    upper: nullableString(raw.upper, factId + '.bounds.upper')
  }
}

function parseOverride(value: unknown, factId: string): SupplementFactOverride | null {
  if (value === null || value === undefined) return null
  const raw = recordValue(value, factId + '.overrideOf')
  return {
    replacedFactIds: uniqueSorted(stringArrayValue(raw.replacedFactIds, factId + '.overrideOf.replacedFactIds')),
    basis: stringValue(raw.basis, factId + '.overrideOf.basis')
  }
}

/**
 * 纯解析器（**不是**验证入口）：只做结构与声明自洽检查，不登记为已验证来源。
 * 反例测试可直接用内存对象调用；进入裁决必须走 `loadSupplement`。
 */
export function parseSupplement(raw: unknown): SupplementalSource {
  const root = recordValue(raw, 'supplement')
  const sourceRaw = recordValue(root.source, 'supplement.source')
  const scopeRaw = recordValue(root.scope, 'supplement.scope')
  const source: SupplementSourceMetadata = {
    sourceId: stringValue(sourceRaw.sourceId, 'source.sourceId'),
    path: stringValue(sourceRaw.path, 'source.path'),
    sha256: stringValue(sourceRaw.sha256, 'source.sha256').toUpperCase(),
    byteLength: numberValue(sourceRaw.byteLength, 'source.byteLength'),
    title: stringValue(sourceRaw.title, 'source.title'),
    specNo: stringValue(sourceRaw.specNo, 'source.specNo'),
    revision: stringValue(sourceRaw.revision, 'source.revision'),
    effectiveDate: stringValue(sourceRaw.effectiveDate, 'source.effectiveDate'),
    origin: stringValue(sourceRaw.origin, 'source.origin'),
    extractionMethod: stringValue(sourceRaw.extractionMethod, 'source.extractionMethod'),
    reviewLevel: stringValue(sourceRaw.reviewLevel, 'source.reviewLevel'),
    reviewMethod: stringValue(sourceRaw.reviewMethod, 'source.reviewMethod'),
    humanVerified: booleanValue(sourceRaw.humanVerified, 'source.humanVerified')
  }
  if (!SHA256_PATTERN.test(source.sha256)) {
    throw new FieldDefaultsOverrideInputError('supplement.source.sha256 must be a 64-hex digest')
  }
  const scope: SupplementScope = {
    manufacturer: stringValue(scopeRaw.manufacturer, 'scope.manufacturer'),
    sourceSeriesKey: stringValue(scopeRaw.sourceSeriesKey, 'scope.sourceSeriesKey'),
    productCode: stringValue(scopeRaw.productCode, 'scope.productCode'),
    dimensionCode: stringValue(scopeRaw.dimensionCode, 'scope.dimensionCode'),
    featureType: stringValue(scopeRaw.featureType, 'scope.featureType'),
    specialSuffix: nullableString(scopeRaw.specialSuffix, 'scope.specialSuffix'),
    packageNominal: stringValue(scopeRaw.packageNominal, 'scope.packageNominal'),
    applicablePartNumbers: uniqueSorted(stringArrayValue(scopeRaw.applicablePartNumbers, 'scope.applicablePartNumbers')),
    scopeStatement: stringValue(scopeRaw.scopeStatement, 'scope.scopeStatement'),
    scopeLocator: stringValue(scopeRaw.scopeLocator, 'scope.scopeLocator'),
    unprovenDimensions: stringArrayValue(scopeRaw.unprovenDimensions, 'scope.unprovenDimensions'),
    crossVersionNote: stringValue(scopeRaw.crossVersionNote, 'scope.crossVersionNote')
  }
  if (scope.applicablePartNumbers.length === 0) {
    throw new FieldDefaultsOverrideInputError('scope.applicablePartNumbers must not be empty')
  }
  const facts: SupplementFact[] = recordsValue(root.facts, 'supplement.facts').map((item) => {
    const fact: SupplementFact = {
      factId: stringValue(item.factId, 'fact.factId'),
      field: stringValue(item.field, 'fact.field'),
      role: stringValue(item.role, 'fact.role'),
      valueKind: oneOfValue(item.valueKind, ['NOMINAL', 'TYPICAL', 'MAX', 'MIN'] as const, 'fact.valueKind'),
      rawValue: stringValue(item.rawValue, 'fact.rawValue'),
      normalizedValue: nullableString(item.normalizedValue, 'fact.normalizedValue'),
      unit: nullableString(item.unit, 'fact.unit'),
      conditions: nullableString(item.conditions, 'fact.conditions'),
      bounds: parseBounds(item.bounds, String(item.factId)),
      version: stringValue(item.version, 'fact.version'),
      locator: stringValue(item.locator, 'fact.locator'),
      applicability: oneOfValue(
        item.applicability,
        ['EXACT_PN_FACT', 'SERIES_PACKAGE_DEFAULT', 'CODING_RULE_EXACT_CONFIRMED_PN'] as const,
        'fact.applicability'
      ),
      applicablePartNumbers: uniqueSorted(stringArrayValue(item.applicablePartNumbers, 'fact.applicablePartNumbers')),
      projectableToCatalog: booleanValue(item.projectableToCatalog, 'fact.projectableToCatalog'),
      reviewState: oneOfValue(item.reviewState, ['OK', 'REVIEW_REQUIRED', 'BLOCKED'] as const, 'fact.reviewState'),
      usableForDownstream: booleanValue(item.usableForDownstream, 'fact.usableForDownstream'),
      reviewLevel: stringValue(item.reviewLevel, 'fact.reviewLevel'),
      reviewMethod: stringValue(item.reviewMethod, 'fact.reviewMethod'),
      evidenceClass: stringValue(item.evidenceClass, 'fact.evidenceClass'),
      overrideOf: parseOverride(item.overrideOf, String(item.factId)),
      notes: stringArrayValue(item.notes ?? [], 'fact.notes')
    }
    const expectedKind = SOURCE_FIELD_VALUE_KIND[fact.field] ?? null
    if (expectedKind === null) {
      throw new FieldDefaultsOverrideInputError(`fact ${fact.factId}: 字段 ${fact.field} 未登记取值语义，拒绝兜底`)
    }
    if (expectedKind !== fact.valueKind) {
      throw new FieldDefaultsOverrideInputError(
        `fact ${fact.factId}: valueKind=${fact.valueKind} 与字段 ${fact.field} 要求的 ${expectedKind} 不一致`
      )
    }
    assertBoundsConsistency(fact)
    if (
      CONDITION_DEPENDENT_FIELDS.includes(fact.field) &&
      fact.reviewState === 'OK' &&
      fact.usableForDownstream &&
      !isMeaningfulCondition(fact.conditions)
    ) {
      throw new FieldDefaultsOverrideInputError(
        `fact ${fact.factId}: 字段 ${fact.field} 的取值依赖测试条件，必须声明真实条件（哨兵 UNKNOWN 不算）`
      )
    }
    return fact
  })
  if (facts.length === 0) throw new FieldDefaultsOverrideInputError('supplement.facts must not be empty')
  const factIds = new Set<string>()
  for (const fact of facts) {
    if (factIds.has(fact.factId)) throw new FieldDefaultsOverrideInputError('duplicate factId: ' + fact.factId)
    factIds.add(fact.factId)
  }
  return {
    schemaVersion: 1,
    supplementId: stringValue(root.supplementId, 'supplementId'),
    task: stringValue(root.task, 'supplement.task'),
    manufacturer: stringValue(root.manufacturer, 'supplement.manufacturer'),
    sourceSeriesKey: stringValue(root.sourceSeriesKey, 'supplement.sourceSeriesKey'),
    source,
    scope,
    facts,
    excludedFromProjection: recordsValue(root.excludedFromProjection ?? [], 'supplement.excludedFromProjection').map(
      (item) => ({
        field: stringValue(item.field, 'excluded.field'),
        reason: stringValue(item.reason, 'excluded.reason')
      })
    ),
    confirmations: recordsValue(root.confirmations ?? [], 'supplement.confirmations').map((item) => ({
      confirmedBy: stringValue(item.confirmedBy, 'confirmation.confirmedBy'),
      confirmedAt: stringValue(item.confirmedAt, 'confirmation.confirmedAt'),
      object: stringValue(item.object, 'confirmation.object'),
      basis: stringValue(item.basis, 'confirmation.basis'),
      scope: stringValue(item.scope, 'confirmation.scope'),
      result: stringValue(item.result, 'confirmation.result')
    })),
    reviewState: stringValue(root.reviewState, 'supplement.reviewState'),
    usableForDownstream: booleanValue(root.usableForDownstream, 'supplement.usableForDownstream')
  }
}

// ───────────────────────── 事实装配 ─────────────────────────

function decideScope(
  record: MembershipRecordInput,
  supplement: SupplementalSource
): { inScope: boolean; basis: string; matched: string[]; rejected: string[] } {
  const partNumber = record.normalizedPartNumber ?? record.partNumber
  const matched: string[] = []
  const rejected: string[] = []
  if (partNumber === null || partNumber.trim() === '') {
    return { inScope: false, basis: 'NO_NORMALIZED_PART_NUMBER', matched, rejected: ['partNumber'] }
  }
  if (record.membershipStatus !== 'CONFIRMED') {
    return { inScope: false, basis: 'MEMBERSHIP_NOT_CONFIRMED', matched, rejected: ['membershipStatus=' + record.membershipStatus] }
  }
  matched.push('membershipStatus=CONFIRMED')
  if (record.seriesKey !== supplement.sourceSeriesKey) {
    rejected.push('sourceSeriesKey=' + String(record.seriesKey) + ' != ' + supplement.sourceSeriesKey)
    return { inScope: false, basis: 'CROSS_SERIES_NOT_INHERITED', matched, rejected }
  }
  matched.push('sourceSeriesKey=' + supplement.sourceSeriesKey)
  if (!supplement.scope.applicablePartNumbers.includes(partNumber)) {
    rejected.push('partNumber not in declared applicable set')
    return { inScope: false, basis: 'NOT_IN_DECLARED_APPLICABLE_SET', matched, rejected }
  }
  matched.push('partNumber in declared applicable set')
  return { inScope: true, basis: 'DECLARED_APPLICABLE_SET_AND_IDENTITY', matched, rejected }
}

/** 来源证据里某属性的取值：出现多个不同取值即为歧义（禁止 first-wins）。 */
function evidenceAttribute(
  record: MembershipRecordInput,
  field: string,
  key: string
): { value: string | null; ambiguous: boolean } {
  const seen = new Set<string>()
  for (const evidence of record.sourceEvidence) {
    const list = evidence.fieldEvidence
    if (!Array.isArray(list)) continue
    for (const fact of list) {
      if (!isRecord(fact)) continue
      if (String(fact.field) !== field) continue
      const value = fact[key]
      if (value === null || value === undefined) continue
      seen.add(String(value))
    }
  }
  if (seen.size === 0) return { value: null, ambiguous: false }
  if (seen.size > 1) return { value: null, ambiguous: true }
  return { value: [...seen][0] as string, ambiguous: false }
}

interface MembershipEvidenceRef {
  evidenceId: string
  sourceId: string
  sourceSha256: string
  locator: JsonRecord
}

/** membership 侧来源资格：可追溯来源（sourceId / 64hex sha256 / 非空 locator）。 */
function qualifyingMembershipEvidence(record: MembershipRecordInput): MembershipEvidenceRef | { reason: string } {
  if (record.sourceEvidence.length === 0) {
    return { reason: 'membership 事实没有任何来源证据：不具来源资格' }
  }
  // 选取与输入顺序**无关**：收集全部合格证据后按 evidenceId 全序取首条（禁止 first-wins）
  const qualified: MembershipEvidenceRef[] = []
  for (const evidence of record.sourceEvidence) {
    const sourceId = typeof evidence.sourceId === 'string' ? evidence.sourceId.trim() : ''
    const sourceSha = typeof evidence.sourceSha256 === 'string' ? evidence.sourceSha256.trim() : ''
    const locator = evidence.locator
    if (sourceId === '' || sourceId === 'unknown') continue
    if (!SHA256_PATTERN.test(sourceSha)) continue
    if (!isRecord(locator) || Object.keys(locator).length === 0) continue
    qualified.push({
      evidenceId: String(evidence.evidenceId ?? 'membership'),
      sourceId,
      sourceSha256: sourceSha.toUpperCase(),
      locator
    })
  }
  if (qualified.length === 0) {
    return { reason: 'membership 事实缺少可追溯来源（sourceId / sourceSha256(64hex) / locator 三者齐备才算具资格）' }
  }
  qualified.sort((left, right) => compareText(left.evidenceId, right.evidenceId))
  return qualified[0] as MembershipEvidenceRef
}

function membershipCandidate(
  record: MembershipRecordInput,
  field: MembershipFieldInput,
  evidence: MembershipEvidenceRef,
  duplicateDivergent: boolean
): FieldResolutionCandidate {
  const read = (key: string) => evidenceAttribute(record, field.field, key)
  const unit = read('unit')
  const raw = read('rawValue')
  const role = read('role')
  const conditions = read('conditions')
  const ambiguous = duplicateDivergent || unit.ambiguous || conditions.ambiguous
  return {
    factId: `${evidence.evidenceId}:${field.field}`,
    origin: 'MEMBERSHIP_EXACT',
    sourceField: field.field,
    sourceId: evidence.sourceId,
    sourceSha256: evidence.sourceSha256,
    locator: JSON.stringify(evidence.locator),
    rawValue: ambiguous ? '' : (raw.value ?? ''),
    normalizedValue: field.usableValue,
    unit: ambiguous ? null : unit.value,
    role: ambiguous ? 'unknown' : (role.value ?? 'unknown'),
    valueKind: SOURCE_FIELD_VALUE_KIND[field.field] ?? null,
    bounds: null,
    conditions: ambiguous ? null : conditions.value,
    reviewState: field.status,
    usableForDownstream: field.status === 'AVAILABLE',
    reviewLevel: 'AUTO_CHECK',
    reviewMethod: 'SC2_MEMBERSHIP_ROW',
    evidenceClass: 'MEMBERSHIP_SOURCE_ROW',
    projectableToCatalog: true,
    disposition: 'REJECTED',
    reason: ''
  }
}

function supplementCandidate(
  fact: SupplementFact,
  supplement: SupplementalSource,
  origin: FactOrigin
): FieldResolutionCandidate {
  return {
    factId: fact.factId,
    origin,
    sourceField: fact.field,
    sourceId: supplement.source.sourceId,
    sourceSha256: supplement.source.sha256,
    locator: fact.locator,
    rawValue: fact.rawValue,
    normalizedValue: fact.normalizedValue,
    unit: fact.unit,
    role: fact.role,
    valueKind: fact.valueKind,
    bounds: fact.bounds,
    conditions: fact.conditions,
    reviewState: fact.reviewState,
    usableForDownstream: fact.usableForDownstream,
    reviewLevel: fact.reviewLevel,
    reviewMethod: fact.reviewMethod,
    evidenceClass: fact.evidenceClass,
    projectableToCatalog: fact.projectableToCatalog,
    disposition: 'REJECTED',
    reason: ''
  }
}

// ───────────────────────── 目标与裁决 ─────────────────────────

interface TargetSpec {
  key: string
  specField: string | null
  targetKind: 'CATALOG_SPEC' | 'SOURCE_FIELD_ONLY'
  sourceFields: string[]
  requiredValueKind: ValueKind
  expectedUnit: string | null
  enforceUnit: boolean
  roleGuard: RoleGuard
}

function buildTargets(applicableSupplementFields: readonly string[]): TargetSpec[] {
  const targets: TargetSpec[] = Object.entries(CATALOG_SPEC_SOURCE_RULES).map(([specField, rule]) => ({
    key: specField,
    specField,
    targetKind: 'CATALOG_SPEC' as const,
    sourceFields: [...rule.sources],
    requiredValueKind: rule.requiredValueKind,
    expectedUnit: rule.expectedUnit,
    enforceUnit: true,
    roleGuard: rule.roleGuard
  }))
  const chained = new Set(targets.flatMap((target) => target.sourceFields))
  for (const field of applicableSupplementFields) {
    if (chained.has(field)) continue
    const kind = SOURCE_FIELD_VALUE_KIND[field] ?? null
    if (kind === null) continue
    targets.push({
      key: field,
      specField: null,
      targetKind: 'SOURCE_FIELD_ONLY',
      sourceFields: [field],
      requiredValueKind: kind,
      expectedUnit: null,
      enforceUnit: false,
      roleGuard: null
    })
  }
  return targets.sort((left, right) => compareText(left.key, right.key))
}

function baseResolution(
  target: TargetSpec,
  stage: AdjudicationStage,
  rule: string,
  reason: string
): FieldResolution {
  return {
    key: target.key,
    specField: target.specField,
    targetKind: target.targetKind,
    sourceFields: [...target.sourceFields],
    status: 'UNKNOWN',
    selected: null,
    specString: null,
    valueKind: null,
    requiredValueKind: target.requiredValueKind,
    unit: null,
    expectedUnit: target.expectedUnit,
    bounds: null,
    conditions: null,
    conditionMismatch: false,
    conditionsUnknown: false,
    conflictDimensions: [],
    replacedFactIds: [],
    decision: { stage, rule, reason },
    candidates: [],
    evidenceIds: [],
    provenance: [],
    blockingReasons: []
  }
}

function provenanceOf(candidates: readonly FieldResolutionCandidate[]): string[] {
  return uniqueSorted(candidates.map((item) => `${item.sourceField}@${item.factId}|${item.sourceId}:${item.locator}`))
}

function finish(
  target: TargetSpec,
  status: EffectiveFieldStatus,
  selected: FieldResolutionCandidate | null,
  candidates: FieldResolutionCandidate[],
  decision: { stage: AdjudicationStage; rule: string; reason: string },
  extra: Partial<FieldResolution> = {},
  /** 条件一致性只按「合格候选」计算（资格阶段已被拒的事实不参与比较） */
  conditionBasis: readonly FieldResolutionCandidate[] = candidates
): FieldResolution {
  const sorted = [...candidates].sort((left, right) => compareText(left.factId, right.factId))
  const meaningful = new Set<string>()
  let withoutCondition = 0
  for (const candidate of conditionBasis) {
    if (isMeaningfulCondition(candidate.conditions)) meaningful.add(String(candidate.conditions).trim())
    else withoutCondition += 1
  }
  const conditionMismatch = meaningful.size > 1 || (meaningful.size > 0 && withoutCondition > 0)
  const conditionsUnknown = sorted.length > 0 && meaningful.size === 0
  const specString =
    status === 'AVAILABLE' && selected !== null && target.specField !== null
      ? `${selected.normalizedValue ?? ''}${selected.unit ?? ''}`
      : null
  const resolution: FieldResolution = {
    key: target.key,
    specField: target.specField,
    targetKind: target.targetKind,
    sourceFields: [...target.sourceFields],
    status,
    selected,
    specString,
    valueKind: selected?.valueKind ?? null,
    requiredValueKind: target.requiredValueKind,
    unit: selected?.unit ?? null,
    expectedUnit: target.expectedUnit,
    bounds: selected?.bounds ?? null,
    conditions: selected?.conditions ?? null,
    conditionMismatch,
    conditionsUnknown,
    conflictDimensions: [],
    replacedFactIds: [],
    decision,
    candidates: sorted,
    evidenceIds: uniqueSorted(sorted.map((item) => item.factId)),
    provenance: provenanceOf(sorted),
    blockingReasons: [],
    ...extra
  }
  // 不变式：AVAILABLE 必须存在有效选中事实
  if (resolution.status === 'AVAILABLE') {
    if (resolution.selected === null || resolution.selected.normalizedValue === null) {
      throw new FieldDefaultsOverrideInputError(
        `resolution invariant violated: ${target.key} AVAILABLE without a qualified selected fact`
      )
    }
    if (target.specField !== null && resolution.specString === null) {
      throw new FieldDefaultsOverrideInputError(`resolution invariant violated: ${target.key} AVAILABLE without specString`)
    }
  }
  return resolution
}

function qualifyCandidate(
  candidate: FieldResolutionCandidate,
  target: TargetSpec,
  bindings: ReadonlyMap<string, string>,
  gate: ResolutionGate
): boolean {
  const reject = (reason: string, counter: keyof ResolutionGate): false => {
    candidate.disposition = 'REJECTED'
    candidate.reason = reason
    gate[counter] = (gate[counter] as number) + 1
    gate.factsIneligibleExcluded += 1
    return false
  }
  const bound = bindings.get(candidate.sourceId)
  if (bound === undefined || bound.toUpperCase() !== candidate.sourceSha256.toUpperCase()) {
    return reject(
      `来源未绑定或 hash 不匹配（${candidate.sourceId} / ${candidate.sourceSha256.slice(0, 12)}…）`,
      'factsDisqualifiedSource'
    )
  }
  if (candidate.locator.trim().length === 0) return reject('缺少可核验 locator', 'factsDisqualifiedSource')
  if (candidate.reviewState !== 'AVAILABLE' && candidate.reviewState !== 'OK') {
    return reject(`事实状态 ${candidate.reviewState}：非可用状态`, 'factsUnavailableExcluded')
  }
  // per-fact 可用标记：membership 侧已由 SC-2 门禁折算进 reviewState，这里只约束补充事实
  if (candidate.origin !== 'MEMBERSHIP_EXACT' && candidate.usableForDownstream !== true) {
    return reject('事实 usableForDownstream !== true：不可作为有效事实', 'factsUnavailableExcluded')
  }
  if (candidate.normalizedValue === null || candidate.normalizedValue.trim() === '') {
    return reject('null 门禁：取值为空，既不成为有效值也不参与冲突分组', 'factsNullValueRejected')
  }
  if (candidate.valueKind !== target.requiredValueKind) {
    return reject(
      `取值语义 ${String(candidate.valueKind)} ≠ 目标 ${target.requiredValueKind}：Max/nominal/Typ 不混用`,
      'factsValueKindRejected'
    )
  }
  if (target.enforceUnit && candidate.unit !== target.expectedUnit) {
    return reject(
      `单位语义 ${String(candidate.unit)} ≠ 目标 ${String(target.expectedUnit)}：不得换算或重标记`,
      'factsUnitRejected'
    )
  }
  if (target.roleGuard === 'BODY_DIMENSION' && roleClass(candidate.role) !== 'BODY') {
    return reject(`角色「${candidate.role}」不是本体尺寸：焊盘/载带尺寸不得充当 body`, 'factsRoleRejected')
  }
  if (
    (candidate.valueKind === 'MAX' && candidate.bounds !== null && candidate.bounds.upper !== null &&
      canonicalValue(candidate.bounds.upper) !== canonicalValue(candidate.normalizedValue)) ||
    (candidate.valueKind === 'MIN' && candidate.bounds !== null && candidate.bounds.lower !== null &&
      canonicalValue(candidate.bounds.lower) !== canonicalValue(candidate.normalizedValue))
  ) {
    return reject('bounds 与取值不自洽：界必须等于该取值', 'factsBoundsInconsistentRejected')
  }
  // 条件门禁只作用于**本模块引入的补充事实**：membership 侧的资格由 SC-2 冻结门禁决定
  // （其测试条件可能确实未取证）；这类事实仍然参与一致性比较，条件差异表现为冲突而非被静默丢弃。
  if (
    candidate.origin !== 'MEMBERSHIP_EXACT' &&
    CONDITION_DEPENDENT_FIELDS.includes(candidate.sourceField) &&
    !isMeaningfulCondition(candidate.conditions)
  ) {
    return reject(`字段 ${candidate.sourceField} 的取值依赖测试条件，但补充事实未声明真实条件`, 'factsConditionsRejected')
  }
  candidate.disposition = 'REJECTED'
  candidate.reason = 'QUALIFIED'
  return true
}

/**
 * 裁决单个目标：Blocking → Qualification → Semantic Consistency → Override → Field Resolution。
 * 全部适用事实（含不可投影者）先聚合，再统一裁决。
 */
function adjudicate(
  target: TargetSpec,
  allCandidates: FieldResolutionCandidate[],
  supplementFacts: ReadonlyMap<string, SupplementFact>,
  bindings: ReadonlyMap<string, string>,
  gate: ResolutionGate
): FieldResolution {
  gate.factsConsidered += allCandidates.length
  if (allCandidates.length === 0) {
    return baseResolution(target, 'APPLICABLE_FACTS', 'NO_APPLICABLE_FACT', '该目标没有任何适用事实')
  }

  // ── Blocking：聚合全部适用事实，先于任何选择 ──
  const blockers = allCandidates
    .filter((item) => item.reviewState === 'BLOCKED' || item.reviewState === 'REVIEW_REQUIRED' || item.reviewState === 'CONFLICT')
    .map((item) => `${item.factId}=${item.reviewState}`)
  if (blockers.length > 0) {
    const status: EffectiveFieldStatus = blockers.some((item) => item.includes('BLOCKED'))
      ? 'BLOCKED'
      : blockers.some((item) => item.includes('CONFLICT'))
        ? 'CONFLICT'
        : 'REVIEW_REQUIRED'
    const blocked = allCandidates.map((item) => ({
      ...item,
      disposition: 'REJECTED' as const,
      reason: `阻断：${item.reviewState}`
    }))
    gate.factsBlockedExcluded += blocked.length
    return finish(target, status, null, blocked, {
      stage: 'BLOCKING',
      rule: 'BLOCKED_BY_APPLICABLE_FACT',
      reason: `${status} 先于选择生效：适用事实 [${uniqueSorted(blockers).join('；')}] 阻断；默认值与低优先级事实不得回填`
    })
  }

  // ── Qualification ──
  const qualified: FieldResolutionCandidate[] = []
  for (const candidate of allCandidates) {
    if (qualifyCandidate(candidate, target, bindings, gate)) qualified.push(candidate)
  }
  if (qualified.length === 0) {
    // 保留全部适用候选（资格阶段落选者）及其原因，便于复核「为什么不生效」
    return finish(
      target,
      'UNKNOWN',
      null,
      allCandidates,
      {
        stage: 'QUALIFICATION',
        rule: 'NO_QUALIFIED_FACT',
        reason: '全部适用事实均未通过资格判定（来源绑定 / 状态 / 可用标记 / 取值 / 语义 / 条件）'
      },
      {},
      []
    )
  }

  // ── Semantic Consistency ──
  const exact = qualified.filter((item) => item.origin === 'MEMBERSHIP_EXACT' || item.origin === 'SUPPLEMENT_EXACT')
  const defaults = qualified.filter((item) => item.origin === 'SUPPLEMENT_DEFAULT')
  const groups = new Map<string, FieldResolutionCandidate[]>()
  for (const candidate of exact.length > 0 ? exact : defaults) {
    const key = consistencyKey(candidate)
    groups.set(key, [...(groups.get(key) ?? []), candidate])
  }
  const pool = exact.length > 0 ? exact : defaults

  // ── Override ──
  // 声明方资格：**只有具资格的 exact-PN 事实**可以声明胜出。系列/package 默认与编码规则
  //   （origin = SUPPLEMENT_DEFAULT）不得自行声明覆盖有效 exact —— 裁决权来自
  //   「exact 优先 + 可核验例外」，不来自默认值自身、录入身份或日期。
  // 覆盖完整性：被替代清单必须覆盖**其余全部合格候选**（按 factId 全序），而不是
  //   「与胜出者取值不一致的那些」。数值一致但证据身份不同的第三条同样是候选；
  //   漏掉它会让未声明的候选被错误标记为已替代。
  const overrideReplacedIds = (claimant: FieldResolutionCandidate): string[] =>
    qualified
      .filter((item) => item.factId !== claimant.factId)
      .map((item) => item.factId)
      .sort(compareText)

  const resolveOverride = (): { winner: FieldResolutionCandidate; replacedFactIds: string[] } | null => {
    const claimants = qualified
      .filter((candidate) => candidate.origin === 'MEMBERSHIP_EXACT' || candidate.origin === 'SUPPLEMENT_EXACT')
      .filter((candidate) => {
        const override = supplementFacts.get(candidate.factId)?.overrideOf ?? null
        if (override === null) return false
        if (override.basis.trim().length === 0) return false
        // 覆盖基准 = 全部合格候选减去声明者自身（与取值是否相同无关）
        const others = overrideReplacedIds(candidate)
        return (
          others.length > 0 &&
          override.replacedFactIds.length === others.length &&
          override.replacedFactIds.every((id, index) => id === others[index])
        )
      })
      .map((candidate) => ({ winner: candidate, replacedFactIds: overrideReplacedIds(candidate) }))
    return claimants.length === 1
      ? (claimants[0] as { winner: FieldResolutionCandidate; replacedFactIds: string[] })
      : null
  }

  /**
   * 施加显式裁决：只有**实际列入 replacedFactIds** 的候选才被标记为已替代。
   * 声明方资格与覆盖完整性已在上游校验通过，这里不再二次放宽。
   */
  const applyOverride = (
    resolution: { winner: FieldResolutionCandidate; replacedFactIds: string[] },
    rule: string,
    reason: string
  ): FieldResolution => {
    const { winner, replacedFactIds } = resolution
    const basis = (supplementFacts.get(winner.factId)?.overrideOf?.basis ?? '').slice(0, 60)
    for (const candidate of qualified) {
      if (replacedFactIds.includes(candidate.factId)) {
        candidate.disposition = 'REJECTED'
        candidate.reason = `被显式替代（依据：${basis}）`
        gate.factsExcludedByPrecedence += 1
      } else {
        candidate.disposition = 'SELECTED'
        candidate.reason = '凭显式替代依据胜出'
      }
    }
    return finish(
      target,
      'AVAILABLE',
      winner,
      allCandidates,
      { stage: 'OVERRIDE', rule, reason },
      { replacedFactIds },
      qualified
    )
  }

  if (groups.size > 1) {
    const representative = pool[0] as FieldResolutionCandidate
    const dimensions = new Set<ConsistencyDimension>()
    for (const candidate of pool.slice(1)) {
      for (const dimension of consistencyDimensions(representative, candidate)) dimensions.add(dimension)
    }
    const conflictDimensions = [...dimensions]
    const override = resolveOverride()
    if (override) {
      return applyOverride(
        override,
        'EXPLICIT_REPLACEMENT_DECISION',
        '唯一具资格 exact 事实的显式裁决覆盖其余全部合格候选'
      )
    }
    for (const candidate of qualified) {
      candidate.disposition = 'REJECTED'
      candidate.reason = `未裁决差异 [${conflictDimensions.join(', ')}]`
    }
    return finish(target, 'CONFLICT', null, allCandidates, {
      stage: 'CONSISTENCY',
      rule: 'UNRESOLVED_SEMANTIC_DIFFERENCE',
      reason:
        `${groups.size} 组事实在 [${conflictDimensions.join(', ')}] 上不同且无完整替代依据：保持 CONFLICT，不择新、不择旧、不择小；` +
        `参与事实 ${uniqueSorted(qualified.map((item) => item.factId)).join(' / ')}`
    }, { conflictDimensions }, qualified)
  }

  const group = [...groups.values()][0] ?? []
  const representative = group[0] as FieldResolutionCandidate

  // exact 与 default 不同值同样需要完整替代依据（即使双方各只有一条）
  const conflictingDefaults = defaults.filter((item) => consistencyKey(item) !== consistencyKey(representative))
  if (conflictingDefaults.length > 0) {
    const override = resolveOverride()
    // 显式依据（已覆盖其余全部候选）本身即可取代主组：不要求与主组取值一致
    if (override) {
      const applied = applyOverride(
        override,
        'EXPLICIT_REPLACEMENT_DECISION',
        'exact 与默认取值不同，凭具资格 exact 事实的显式且覆盖全部候选的替代依据择胜'
      )
      return { ...applied, conflictDimensions: ['value'] }
    }
    for (const candidate of qualified) {
      candidate.disposition = 'REJECTED'
      candidate.reason = '与另一来源取值不同且无完整替代依据'
    }
    return finish(target, 'CONFLICT', null, allCandidates, {
      stage: 'OVERRIDE',
      rule: 'CROSS_ORIGIN_VALUE_DIFFERENCE_WITHOUT_BASIS',
      reason:
        'exact 与系列/package 默认取值不同，且未提供覆盖全部被替代事实的有效依据：保持 CONFLICT；' +
        `参与事实 ${uniqueSorted(qualified.map((item) => `${item.factId}(${item.origin})`)).join(' / ')}`
    }, { conflictDimensions: ['value'] }, qualified)
  }

  // ── 单一一致组：代表事实按 factId 全序确定（与输入顺序无关，非 first/last-wins）──
  for (const candidate of qualified) {
    if (candidate.factId === representative.factId) {
      candidate.disposition = 'SELECTED'
      candidate.reason = group.length > 1 ? 'CONCORDANT_FACTS' : 'SINGLE_QUALIFIED_FACT'
    } else if (consistencyKey(candidate) !== consistencyKey(representative)) {
      candidate.disposition = 'REJECTED'
      candidate.reason = '被更高优先级事实排除'
      gate.factsExcludedByPrecedence += 1
    } else {
      candidate.disposition = 'REJECTED'
      candidate.reason = '与选中事实一致（保留为佐证）'
    }
  }
  return finish(target, 'AVAILABLE', representative, allCandidates, {
    stage: 'FIELD_RESOLUTION',
    rule: group.length > 1 ? 'CONCORDANT_FACTS' : 'SINGLE_QUALIFIED_FACT',
    reason:
      group.length > 1
        ? '全部合格事实在取值/单位/语义/角色/bounds/条件上完全一致'
        : '唯一合格事实'
  })
}

function emptyGate(): ResolutionGate {
  return {
    fieldsResolved: 0,
    fieldsAvailable: 0,
    fieldsConflictRetained: 0,
    fieldsBlockedByApplicableFact: 0,
    fieldsConditionOrBoundsConflict: 0,
    fieldsConditionMismatch: 0,
    fieldsConditionsUnknown: 0,
    overridesApplied: 0,
    factsConsidered: 0,
    factsDisqualifiedSource: 0,
    factsNullValueRejected: 0,
    factsValueKindRejected: 0,
    factsUnitRejected: 0,
    factsRoleRejected: 0,
    factsBoundsInconsistentRejected: 0,
    factsConditionsRejected: 0,
    factsUnavailableExcluded: 0,
    factsBlockedExcluded: 0,
    factsExcludedByPrecedence: 0,
    factsDuplicateCollapsed: 0,
    factsExcludedOutOfScope: 0,
    factsIneligibleExcluded: 0,
    fieldsBlockedNotBypassed: 0
  }
}

/**
 * 裁决一个 PN 的全部字段。**唯一的裁决入口。**
 */
export function resolvePartFields(
  record: MembershipRecordInput,
  supplement: SupplementalSource,
  options: ResolutionOptions
): PartFieldResolution {
  assertSupplementVerified(supplement, options.frontendRoot)
  const bindings = new Map(options.sourceBindings.map((item) => [item.sourceId, item.sha256.toUpperCase()]))
  const scope = decideScope(record, supplement)
  const partNumber = record.normalizedPartNumber ?? record.partNumber ?? ''
  const gate = emptyGate()

  if (!scope.inScope) {
    gate.factsExcludedOutOfScope = supplement.facts.filter((fact) =>
      fact.applicability !== 'EXACT_PN_FACT' || fact.applicablePartNumbers.includes(partNumber)
    ).length
    return {
      partNumber,
      seriesKey: record.seriesKey,
      inScope: false,
      scopeDecision: { basis: scope.basis, matchedDimensions: scope.matched, rejectedDimensions: scope.rejected },
      resolutions: [],
      retainedCompanions: [],
      gate,
      notes: [
        '补充来源对本 PN 不授予范围：不参与字段裁决。',
        '范围只由显式 applicablePartNumbers 与 membership 身份授予，不按 PN 前缀推导。'
      ]
    }
  }

  const supplementFactById = new Map(supplement.facts.map((fact) => [fact.factId, fact]))
  // 适用事实：按 factId 去重 + 全序（重复与换序不改变结果）
  const applicableSupplement = [
    ...new Map(
      supplement.facts
        .filter((fact) => fact.applicablePartNumbers.includes(partNumber))
        .map((fact) => [fact.factId, fact])
    ).values()
  ].sort((left, right) => compareText(left.factId, right.factId))
  gate.factsDuplicateCollapsed = supplement.facts.length - applicableSupplement.length

  const membershipEvidence = qualifyingMembershipEvidence(record)
  // membership 同名字段：完全一致则去重，取值不同即为重复冲突（禁止 last-wins）
  const membershipByName = new Map<string, MembershipFieldInput>()
  const divergentDuplicates = new Set<string>()
  for (const field of record.fields) {
    const existing = membershipByName.get(field.field)
    if (!existing) {
      membershipByName.set(field.field, field)
      continue
    }
    const same = existing.status === field.status && existing.usableValue === field.usableValue
    if (same) {
      gate.factsDuplicateCollapsed += 1
      continue
    }
    divergentDuplicates.add(field.field)
  }

  const membershipFields = [...membershipByName.values()].sort((left, right) => compareText(left.field, right.field))
  const applicableFieldNames = uniqueSorted([
    ...membershipFields.map((field) => field.field),
    ...applicableSupplement.map((fact) => fact.field)
  ])
  const targets = buildTargets(applicableFieldNames)

  const resolutions: FieldResolution[] = []
  for (const target of targets) {
    const candidates: FieldResolutionCandidate[] = []
    for (const fieldName of target.sourceFields) {
      const membershipField = membershipByName.get(fieldName)
      if (membershipField) {
        if ('reason' in membershipEvidence) {
          candidates.push({
            factId: `membership:${fieldName}`,
            origin: 'MEMBERSHIP_EXACT',
            sourceField: fieldName,
            sourceId: 'unverified',
            sourceSha256: '',
            locator: '',
            rawValue: '',
            normalizedValue: membershipField.usableValue,
            unit: null,
            role: 'unknown',
            valueKind: SOURCE_FIELD_VALUE_KIND[fieldName] ?? null,
            bounds: null,
            conditions: null,
            reviewState: membershipField.status,
            usableForDownstream: false,
            reviewLevel: 'AUTO_CHECK',
            reviewMethod: 'SC2_MEMBERSHIP_ROW',
            evidenceClass: 'MEMBERSHIP_SOURCE_ROW',
            projectableToCatalog: target.specField !== null,
            disposition: 'REJECTED',
            reason: membershipEvidence.reason
          })
        } else {
          const candidate = membershipCandidate(
            record,
            membershipField,
            membershipEvidence,
            divergentDuplicates.has(fieldName)
          )
          candidate.projectableToCatalog = target.specField !== null
          if (divergentDuplicates.has(fieldName)) {
            candidate.reviewState = 'CONFLICT'
            candidate.reason = 'DUPLICATE_MEMBERSHIP_FIELD'
          }
          candidates.push(candidate)
        }
      }
      for (const fact of applicableSupplement.filter((item) => item.field === fieldName)) {
        const origin: FactOrigin =
          fact.applicability === 'EXACT_PN_FACT' ? 'SUPPLEMENT_EXACT' : 'SUPPLEMENT_DEFAULT'
        const candidate = supplementCandidate(fact, supplement, origin)
        candidate.projectableToCatalog = target.specField !== null && fact.projectableToCatalog
        candidates.push(candidate)
      }
    }
    const resolution = adjudicate(target, candidates, supplementFactById, bindings, gate)
    resolutions.push(resolution)
  }

  // 明确不可投影的补充事实：保留为伴随事实（不参与 spec 裁决，但已记录来源）
  const retainedCompanions = applicableSupplement
    .filter((fact) => !fact.projectableToCatalog)
    .filter((fact) => !targets.some((target) => target.sourceFields.includes(fact.field)))
    .map((fact) => ({
      factId: fact.factId,
      field: fact.field,
      role: fact.role,
      valueKind: fact.valueKind,
      normalizedValue: fact.normalizedValue,
      unit: fact.unit,
      bounds: fact.bounds,
      conditions: fact.conditions,
      reason: '不进入 catalog specs（catalog 无对应字段或语义不匹配）：保留维护侧事实，不投影'
    }))
    .sort((left, right) => compareText(left.factId, right.factId))

  // fields* 统一从**最终裁决结果**派生（基本单位 = (PN, FieldResolution.key)）：
  // 任何分支内的中间状态都不得直接计数，阻断分支保留的 CONFLICT 同样计入。
  // facts* 仍为逐候选事实口径（见上方各分支），两者不得互相混入。
  gate.fieldsResolved = resolutions.length
  gate.fieldsAvailable = resolutions.filter((item) => item.status === 'AVAILABLE').length
  gate.fieldsConflictRetained = resolutions.filter((item) => item.status === 'CONFLICT').length
  gate.fieldsBlockedByApplicableFact = resolutions.filter((item) => item.decision.stage === 'BLOCKING').length
  gate.fieldsBlockedNotBypassed = gate.fieldsBlockedByApplicableFact
  gate.fieldsConditionMismatch = resolutions.filter((item) => item.conditionMismatch).length
  gate.fieldsConditionsUnknown = resolutions.filter((item) => item.conditionsUnknown).length
  gate.overridesApplied = resolutions.filter(
    (item) => item.decision.stage === 'OVERRIDE' && item.status === 'AVAILABLE'
  ).length
  // 条件/bounds/role 冲突数：只计最终 CONFLICT、无 value 差异且含上述维度者；
  // 成功 Override 不算留存冲突。
  gate.fieldsConditionOrBoundsConflict = resolutions.filter(
    (item) =>
      item.status === 'CONFLICT' &&
      !item.conflictDimensions.includes('value') &&
      item.conflictDimensions.some(
        (dimension) => dimension === 'conditions' || dimension === 'bounds' || dimension === 'role'
      )
  ).length

  return {
    partNumber,
    seriesKey: record.seriesKey,
    inScope: true,
    scopeDecision: { basis: scope.basis, matchedDimensions: scope.matched, rejectedDimensions: scope.rejected },
    resolutions,
    retainedCompanions,
    gate,
    notes: [
      '统一管线：Verified Source → Applicable Facts → Qualification → Blocking → Semantic Consistency → Override → Field Resolution → Projection/Report。',
      '投影与报告只消费本裁决结果：不重新选值、不换单位、不重建 provenance。',
      '来源日期、后端存储位置与输入先后都不决定胜者。'
    ]
  }
}

/**
 * 从最终裁决生成指纹（只含裁决内容，不含路径 / 时间 / 遍历顺序）。
 */
export function resolutionFingerprint(resolutions: readonly FieldResolution[]): string {
  const canonical = [...resolutions]
    .sort((left, right) => compareText(left.key, right.key))
    .map((resolution) => ({
      key: resolution.key,
      targetKind: resolution.targetKind,
      status: resolution.status,
      specString: resolution.specString,
      selectedFactId: resolution.selected?.factId ?? null,
      valueKind: resolution.valueKind,
      conflictDimensions: resolution.conflictDimensions,
      replacedFactIds: resolution.replacedFactIds,
      decisionRule: resolution.decision.rule
    }))
  return sha256(JSON.stringify(canonical))
}

/** 兼容视图：按来源列名给出裁决（供维护侧按字段维度查阅，不参与投影）。 */
export function resolutionForSourceField(
  resolution: PartFieldResolution,
  sourceField: string
): FieldResolution | undefined {
  return resolution.resolutions.find(
    (item) => item.specField === sourceField || item.sourceFields.includes(sourceField)
  )
}

/** 按来源列名展开的只读视图（由同一裁决机械派生，不参与投影） */
export interface SourceFieldView {
  field: string
  specField: string | null
  status: EffectiveFieldStatus
  effectiveValue: string | null
  specString: string | null
  unit: string | null
  valueKind: ValueKind | null
  requiredValueKind: ValueKind
  bounds: SupplementFactBounds | null
  conditions: string | null
  conditionMismatch: boolean
  conditionsUnknown: boolean
  conflictDimensions: ConsistencyDimension[]
  replacedFactIds: string[]
  projectable: boolean
  selectedFactId: string | null
  selectionBasis: string
  decisionStage: AdjudicationStage
  decisionReason: string
  facts: FieldResolutionCandidate[]
  excluded: Array<{ factId: string; origin: string; reason: string }>
  blockingReasons: string[]
  candidates: FieldResolutionCandidate[]
}

function toView(resolution: FieldResolution, field: string): SourceFieldView {
  const related = resolution.candidates.filter((candidate) => candidate.sourceField === field)
  return {
    field,
    specField: resolution.specField,
    status: resolution.status,
    effectiveValue: resolution.selected?.normalizedValue ?? null,
    specString: resolution.specField === field ? resolution.specString : null,
    unit: resolution.unit,
    valueKind: resolution.valueKind,
    requiredValueKind: resolution.requiredValueKind,
    bounds: resolution.bounds,
    conditions: resolution.conditions,
    conditionMismatch: resolution.conditionMismatch,
    conditionsUnknown: resolution.conditionsUnknown,
    conflictDimensions: resolution.conflictDimensions,
    replacedFactIds: resolution.replacedFactIds,
    projectable: resolution.specString !== null,
    selectedFactId: resolution.selected?.factId ?? null,
    selectionBasis: resolution.decision.rule,
    decisionStage: resolution.decision.stage,
    decisionReason: resolution.decision.reason,
    facts: related,
    excluded: related
      .filter((candidate) => candidate.disposition === 'REJECTED')
      .map((candidate) => ({ factId: candidate.factId, origin: candidate.origin, reason: candidate.reason })),
    blockingReasons: resolution.blockingReasons,
    candidates: related
  }
}

/** 把裁决结果按来源列名展开为只读视图；同一裁决的机械投影，不引入新判定。 */
export function resolutionView(resolutions: readonly FieldResolution[]): SourceFieldView[] {
  const views: SourceFieldView[] = []
  for (const resolution of resolutions) {
    const fields = new Set(resolution.candidates.map((candidate) => candidate.sourceField))
    if (resolution.targetKind === 'SOURCE_FIELD_ONLY') fields.add(resolution.key)
    for (const field of [...fields].sort(compareText)) views.push(toView(resolution, field))
  }
  return views.sort((left, right) => compareText(left.field, right.field))
}
