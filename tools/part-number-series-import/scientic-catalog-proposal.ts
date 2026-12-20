/**
 * SC-3：Scientic 全系列可映射子集 → `PartDatabaseEntry` 的确定性 Catalog Proposal。
 *
 * 边界（与 `PART_NUMBER_SCIENTIC_ALL_SERIES_IMPORT_PLANNING.md` §SC-3 一致）：
 * - **只提案，不写源码**：`applied: false`，不写任何 catalog 源码；库内条目由调用方注入。
 * - **输入只来自 SC-2 的 source batch 输出**（`source-batch --profile scientic-all-series`）：
 *   confirmed membership、逐字段 status/usableValue、系列 runtime 映射状态。
 *   不读 SC-1 原始 jsonl，也不重新裁定来源事实。
 * - **confirmed PN ≠ 入库资格**：只采用 `membershipStatus === 'CONFIRMED'` 且字段
 *   来源有效（`status === 'AVAILABLE'` 且 `usableValue !== null`）的记录。
 * - **不得绕过阻断**：`REVIEW_REQUIRED` / `BLOCKED` 字段永不进入 `proposedSpecs`；
 *   `UNKNOWN` 字段视为缺失 → `DEFERRED`，不推断补全。
 * - **磁珠 / 共模保持 source-only**：`UNSUPPORTED_RUNTIME_MODEL` 系列不进入四分类条目。
 * - **模板不进入 proposal**：452 个含 `□` 串在任何路径都被排除。
 * - **复用 SI-3**：四分类、单位归一、同 PN 聚合与 fail-closed 全部走 `buildCatalogProposal`，
 *   不新建第二套差分逻辑；evaluator 由调用方用现有 `evaluateSearch/evaluateSpec/evaluateContext` 执行。
 */
import type { PartCategory, PartDatabaseEntry } from '../../src/domain/part-number/types'
import type { ConfirmedFieldEvidence, ConfirmedSkuRecord, FieldEvidence, SeriesImportReport } from './types'
import {
  buildCatalogProposal,
  CATEGORY_SPEC_FIELDS,
  ENTRY_TEMPLATES,
  type CatalogDisposition,
  type CatalogProposal,
  type CatalogProposalEntry,
  type CatalogSeriesIdentity,
  type SeriesCatalogInput
} from './catalog-proposal'
import {
  CATALOG_SPEC_SOURCE_RULES,
  resolutionFingerprint,
  resolutionView,
  resolvePartFields,
  type FieldResolution,
  type PartFieldResolution,
  type SourceBinding,
  type SupplementalSource
} from './field-defaults-override'
import { scienticAllSeriesSourceAdapter } from './adapters/scientic-all-series-source'

type JsonRecord = Record<string, unknown>

export const SCIENTIC_PROFILE_ID = 'scientic-all-series'

/** SC-2 source batch 输出的窄类型（运行时校验，不信任 `unknown` 直接下转型） */
interface SeriesContractEntry {
  seriesKey: string
  runtimeCategory: string | null
  runtimeMappingStatus: string
  runtimeMappingReason: string
  sourceContextCandidateCount: number
  templateCount: number
  sc1CandidateCount: number
  membershipCounts: { confirmed: number; deferred: number; blocked: number; crossSeriesConflicts: number }
}

interface MembershipField {
  field: string
  status: string
  usableValue: string | null
  /** 闭式 SI-1 记录把单位放在 `evidence[]`；手册行证据把单位放在 `sourceEvidence[].fieldEvidence[]` */
  evidence: JsonRecord[]
}

interface MembershipRecord {
  caseId: string
  provenanceKind: string
  candidateString: string
  partNumber: string | null
  normalizedPartNumber: string | null
  membershipStatus: 'CONFIRMED' | 'DEFERRED' | 'BLOCKED'
  reasonCode: string
  seriesKey: string | null
  sourceContextSeries: string[]
  sourceEvidence: JsonRecord[]
  fields: MembershipField[]
}

/** 保持 source-only、不进入四分类的系列 */
export interface ScienticSourceOnlySeries {
  seriesKey: string
  runtimeMappingStatus: string
  runtimeMappingReason: string
  candidateCount: number
  templateCount: number
  disposition: 'SOURCE_ONLY_NOT_PROPOSED'
  reason: string
}

/** 每个系列都有来源处置与映射状态（DoD：22 系列不得留下空白） */
export interface ScienticSeriesDisposition {
  seriesKey: string
  runtimeCategory: string | null
  runtimeMappingStatus: string
  sourceContextCandidates: number
  templateCount: number
  membership: { confirmed: number; deferred: number; blocked: number; crossSeriesConflicts: number }
  catalogDisposition: 'PROPOSED_INPUT' | 'SOURCE_ONLY_NOT_PROPOSED'
  /**
   * 主归属统计：每条 proposal 条目**只**计入其主系列（seriesKeys 排序后的首个），
   * 因此所有系列的 outcome 之和严格等于 proposal.counts，不重复也不漏计。
   */
  outcome: Record<CatalogDisposition, number>
  /** 跨系列条目中本系列**参与但非主归属**的条数（仅登记，不计入 outcome） */
  crossSeriesSharedCount: number
  reasons: string[]
}

export interface ScienticCatalogProposal {
  proposalVersion: 1
  /** 本阶段只提案：不写任何 catalog 源码
   */
  applied: false
  sourceProfileId: string
  /** SC-2 source batch fingerprint：提案与来源批次绑定，来源换版必然漂移 */
  sourceFingerprint: string
  /** 字段裁决指纹（由最终裁决生成；与 `sourceFingerprint` 的 SC-2 批次语义相互独立） */
  resolutionFingerprint: string
  sourceStatus: string
  seriesKeys: string[]
  entries: CatalogProposalEntry[]
  counts: Record<CatalogDisposition, number>
  duplicates: CatalogProposal['duplicates']
  acquisitionRequests: CatalogProposal['acquisitionRequests']
  /** 磁珠 / 共模 / 仅模板系列：保留来源，不伪装成普通电感 */
  sourceOnlySeries: ScienticSourceOnlySeries[]
  seriesDispositions: ScienticSeriesDisposition[]
  /** 字段门禁统计：证明阻断未被绕过 */
  fieldGate: {
    confirmedRecordsProjected: number
    /** 实际进入 catalog specs 的字段数（经列名映射后） */
    catalogFieldsProjected: number
    /** 被跳过的来源字段：状态非 AVAILABLE（含 UNKNOWN / REVIEW_REQUIRED / BLOCKED / CONFLICT） */
    fieldsSkippedNotAvailable: number
    fieldsSkippedNoUsableValue: number
    /**
     * 因链上**先出现的**来源字段处于阻断状态（CONFLICT / BLOCKED / REVIEW_REQUIRED）
     * 而拒绝回退到更低优先级来源的次数。
     */
    fieldsBlockedNoFallback: number
    /** 其中因未裁决冲突（CONFLICT）阻断的次数 */
    fieldsUnresolvedConflictBlocked: number
    /** 因取值语义与目标字段不符（Max/nominal/Typ 混用）而拒绝的次数 */
    fieldsValueKindRejected: number
    blockedMemberships: number
    deferredMemberships: number
    templateCandidatesExcluded: number
  }
  /**
   * 仅在显式传入补充来源时存在：字段级 Defaults / Override 的确定性处置报告。
   * 缺省（无补充输入）时本键**不出现**，输出与本次改动前逐字节一致。
   */
  packageDefaults?: ScienticPackageDefaultsReport
  notes: string[]
}

/** 逐字段冲突候选：证明「不静默择新/择旧/择小」 */
export interface ScienticPackageDefaultsConflict {
  field: string
  candidates: Array<{
    factId: string
    origin: string
    sourceId: string
    version: string | null
    rawValue: string
    normalizedValue: string | null
    unit: string | null
    locator: string
  }>
  reason: string
}

/** 单条试点 PN 的字段级裁决与四分类处置 */
export interface ScienticPackageDefaultsPilotEntry {
  partNumber: string
  inScope: boolean
  scopeBasis: string
  disposition: CatalogDisposition | 'ABSENT'
  /** 该 PN 当前进入 catalog 的 spec 字段（按类别必需字段序） */
  filledFields: string[]
  /** 相对**原基线**新增补齐的字段（本阶段「补齐字段」口径） */
  newlyFilledFields: string[]
  stillMissing: string[]
  conflictFields: string[]
  /** 保持冲突的字段及其全部候选原值（不择胜） */
  conflictDetails: ScienticPackageDefaultsConflict[]
  /** 逐字段最终状态（来源列名 → AVAILABLE / UNKNOWN / REVIEW_REQUIRED / BLOCKED / CONFLICT） */
  fieldStatus: Record<string, string>
  /** 逐字段生效取值携带的测试条件（未取证时保留哨兵值，不伪造） */
  fieldConditions: Record<string, string | null>
  /** 跨来源条件不一致的字段（值一致但条件不同也登记） */
  conditionMismatchFields: string[]
  /** 逐字段一致性差异维度（空数组 = 五维完全一致） */
  fieldConflictDimensions: Record<string, string[]>
  /** 逐 spec 投影裁决（含被阻断 / 语义不符 / 缺失的原因） */
  fieldDecisions: CatalogFieldDecision[]
  /** 唯一裁决结果（报告与投影同源；specString 即写入 catalog 的字面值） */
  fieldResolutions: Array<{
    key: string
    specField: string | null
    targetKind: string
    status: string
    specString: string | null
    valueKind: string | null
    requiredValueKind: string
    conflictDimensions: string[]
    replacedFactIds: string[]
    decisionStage: string
    decisionRule: string
    decisionReason: string
    selectedFactId: string | null
  }>
  /** 保留但不投影的伴随事实（本体公差、高度 Max、DCR Typ），证明没有静默丢弃 */
  unprojectedCompanions: Array<{
    factId: string
    field: string
    role: string
    valueKind: string
    normalizedValue: string | null
    unit: string | null
    bounds: { lower: string | null; upper: string | null } | null
    conditions: string | null
    reason: string
  }>
  effectiveSpecs: Record<string, string>
  excludedFacts: Array<{ factId: string; origin: string; reason: string }>
  deferredReasons: string[]
}

/** 补充来源的确定性报告：补字段 / 仍 DEFERRED / 四分类差异 */
export interface ScienticPackageDefaultsReport {
  supplementIds: string[]
  sourceIds: string[]
  sourceSha256: string[]
  sourceRevisions: string[]
  sourceReviewLevels: string[]
  humanVerified: boolean
  scopePartNumbers: string[]
  /** 未启用补充来源时的四分类 */
  baselineCounts: Record<CatalogDisposition, number>
  /** 启用补充来源后的四分类 */
  counts: Record<CatalogDisposition, number>
  delta: Record<CatalogDisposition, number>
  pilot: ScienticPackageDefaultsPilotEntry[]
  totals: {
    partNumbersInScope: number
    fieldsFilledByDefault: number
    fieldsConfirmedByExact: number
    fieldsConflictRetained: number
    fieldsBlockedNotBypassed: number
    /** 相对基线新增补齐的 catalog 字段数 */
    fieldsNewlyFilled: number
    stillDeferred: number
    add: number
    unchanged: number
    conflict: number
  }
  /** 范围拒绝（真实数据）：同系列但不在声明集合内 + 同 product code 的其他系列 */
  scopeRejections: {
    outOfScopeSameSeries: string[]
    outOfScopeOtherSeries: Array<{ seriesKey: string; count: number }>
  }
  /** 逐事实资格与条件统计（证明五项字段契约门禁真的在拦） */
  /** 逐事实资格 / 阻断 / 一致性 / Override 统计：全部由最终裁决生成 */
  eligibility: Record<string, number>
  /** 投影门禁计数（与 fieldGate 同源，便于单点查看） */
  projectionGate: {
    fieldsBlockedNoFallback: number
    fieldsUnresolvedConflictBlocked: number
    fieldsValueKindRejected: number
  }
  /** 人工确认记录（确认人 / 对象 / 依据 / 范围 / 结果） */
  confirmations: Array<{
    supplementId: string
    confirmedBy: string
    confirmedAt: string
    object: string
    basis: string
    scope: string
    result: string
  }>
  excludedFromProjection: Array<{ supplementId: string; field: string; reason: string }>
  notes: string[]
}

export interface ScienticCatalogProposalOptions {
  /**
   * 显式输入的补充来源（字段级 Defaults / Override）。
   *
   * **不默认启用**：缺省或空数组时本模块完全不使用补充事实，输出与未实现本阶段时逐字节一致。
   * 同一来源系列不允许被两个补充来源同时声明（fail-closed）。
   */
  supplements?: readonly SupplementalSource[]
}

export class ScienticCatalogInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScienticCatalogInputError'
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new ScienticCatalogInputError(label + ' must be an object')
  return value
}

function records(value: unknown, label: string): JsonRecord[] {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) {
    throw new ScienticCatalogInputError(label + ' must be an array of objects')
  }
  return value as JsonRecord[]
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ScienticCatalogInputError(label + ' must be a non-empty string')
  }
  return value
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ScienticCatalogInputError(label + ' must be a string array')
  }
  return value as string[]
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ScienticCatalogInputError(label + ' must be an integer')
  }
  return value
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function eventKey(entry: CatalogProposalEntry): string {
  return entry.normalizedPartNumber
}

/** 共享规则表（唯一字段身份声明处）的再导出，供维护侧与测试直接断言契约 */
export { CATALOG_SPEC_SOURCE_RULES }

/** 逐 spec 的投影裁决记录（由唯一裁决机械派生，供复核） */
export interface CatalogFieldDecision {
  specField: string
  sourceField: string | null
  status: string
  valueKind: string | null
  requiredValueKind: string
  decision: 'PROJECTED' | 'BLOCKED_NO_FALLBACK'
  reason: string
}

function uniqueSortedText(values: readonly string[]): string[] {
  return [...new Set(values.filter((item) => item.length > 0))].sort(compareText)
}

/**
 * **无补充来源**时的既有 membership → specs 映射（冻结的 SC-3 基线，逐字节不变）。
 *
 * 该路径没有引入任何补充事实，因此没有字段裁决可消费；来源列名链直接派生自共享规则表
 * `CATALOG_SPEC_SOURCE_RULES`（唯一声明处），不另建第二套字段身份。
 */
const SPEC_FIELD_SOURCE_PRECEDENCE: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    Object.entries(CATALOG_SPEC_SOURCE_RULES).map(([specField, rule]) => [specField, Object.freeze([...rule.sources])])
  )
)

function unitFor(item: MembershipRecord, sourceField: string): string | null {
  for (const evidence of item.sourceEvidence) {
    const list = evidence.fieldEvidence
    if (!Array.isArray(list)) continue
    for (const fact of list) {
      if (!isRecord(fact)) continue
      if (String(fact.field) !== sourceField) continue
      if (fact.unit !== null && fact.unit !== undefined) return String(fact.unit)
    }
  }
  const field = item.fields.find((entry) => entry.field === sourceField)
  for (const fact of field?.evidence ?? []) {
    if (fact.unit !== null && fact.unit !== undefined) return String(fact.unit)
  }
  return null
}

function rawValueFor(item: MembershipRecord, sourceField: string): string {
  for (const evidence of item.sourceEvidence) {
    const list = evidence.fieldEvidence
    if (!Array.isArray(list)) continue
    for (const fact of list) {
      if (!isRecord(fact)) continue
      if (String(fact.field) === sourceField && fact.rawValue !== undefined) return String(fact.rawValue)
    }
  }
  return ''
}

/** 冻结基线路径：链上先出现的来源字段即决定，阻断不回退，取值语义不符不采用。 */
function projectConfirmedRecord(
  item: MembershipRecord,
  gate: ScienticCatalogProposal['fieldGate']
): ConfirmedSkuRecord {
  const available = new Map(item.fields.map((field) => [field.field, field]))
  const fields: ConfirmedFieldEvidence[] = []

  for (const [specField, sources] of Object.entries(SPEC_FIELD_SOURCE_PRECEDENCE)) {
    const presentInChain: Array<{ sourceField: string; field: MembershipField }> = []
    for (const sourceField of sources) {
      const field = available.get(sourceField)
      if (!field) continue
      presentInChain.push({ sourceField, field })
    }
    if (presentInChain.length === 0) continue

    const blocking = presentInChain.filter(
      ({ field }) =>
        field.status === 'CONFLICT' || field.status === 'BLOCKED' || field.status === 'REVIEW_REQUIRED'
    )
    if (blocking.length > 0) {
      gate.fieldsSkippedNotAvailable += 1
      gate.fieldsBlockedNoFallback += 1
      if (blocking.some(({ field }) => field.status === 'CONFLICT')) gate.fieldsUnresolvedConflictBlocked += 1
      continue
    }

    const deciding = presentInChain[0] as { sourceField: string; field: MembershipField }
    if (deciding.field.status !== 'AVAILABLE') {
      gate.fieldsSkippedNotAvailable += 1
      continue
    }
    if (deciding.field.usableValue === null || deciding.field.usableValue.trim() === '') {
      gate.fieldsSkippedNoUsableValue += 1
      continue
    }
    const requiredKind = CATALOG_SPEC_SOURCE_RULES[specField]?.requiredValueKind
    if (requiredKind !== undefined && SOURCE_FIELD_KIND[deciding.sourceField] !== undefined &&
      SOURCE_FIELD_KIND[deciding.sourceField] !== requiredKind) {
      gate.fieldsValueKindRejected += 1
      continue
    }

    const unit = unitFor(item, deciding.sourceField)
    const facts: FieldEvidence[] = item.sourceEvidence.map((evidence) => ({
      field: specField,
      rawValue: rawValueFor(item, deciding.sourceField),
      normalizedValue: deciding.field.usableValue ?? '',
      unit,
      sourceRef: {
        sourceId: String(evidence.sourceId ?? 'unknown'),
        locator: JSON.stringify(evidence.locator ?? {})
      }
    }))
    gate.catalogFieldsProjected += 1
    fields.push({ field: specField, facts })
  }

  gate.confirmedRecordsProjected += 1
  fields.sort((left, right) => compareText(left.field, right.field))
  return {
    normalizedPartNumber: String(item.partNumber),
    observedPartNumbers: uniqueSortedText([String(item.partNumber), String(item.candidateString)]),
    evidenceIds: uniqueSortedText(item.sourceEvidence.map((evidence) => String(evidence.evidenceId))),
    kinds: ['PRODUCT_ROW'],
    fields
  }
}

/** 来源列名 → 取值语义（共享表别名，避免重复声明） */
const SOURCE_FIELD_KIND: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CATALOG_SPEC_SOURCE_RULES).flatMap(([, rule]) =>
    rule.sources.map((sourceField) => [sourceField, rule.requiredValueKind])
  )
)

/**
 * **补充来源路径：纯消费唯一裁决结果。**
 *
 * - 逐字使用裁决的 `selected` 事实与 `specString`：不重新选值、不换单位、不重建 provenance；
 * - 事实顺序：选中事实在前（`mapConfirmedRecordToSpecs` 取 `facts[0]`），其余按 factId 全序；
 * - 非 `AVAILABLE` 一律不投影，表现为缺字段。
 */
function confirmedRecordFromResolutions(
  part: PartFieldResolution,
  record: MembershipRecord,
  supplementEvidenceIds: readonly string[],
  gate: ScienticCatalogProposal['fieldGate'],
  decisions: CatalogFieldDecision[]
): ConfirmedSkuRecord {
  const fields: ConfirmedFieldEvidence[] = []
  for (const resolution of part.resolutions) {
    if (resolution.specField === null) continue
    const sourceField = resolution.candidates[0]?.sourceField ?? resolution.sourceFields[0] ?? null
    if (resolution.status === 'AVAILABLE' && resolution.selected !== null) {
      const selected = resolution.selected
      const ordered = [selected, ...resolution.candidates.filter((item) => item.factId !== selected.factId)]
      fields.push({
        field: resolution.specField,
        facts: ordered.map((candidate) => ({
          field: resolution.specField as string,
          rawValue: candidate.rawValue,
          normalizedValue: candidate.normalizedValue ?? '',
          unit: candidate.unit,
          sourceRef: { sourceId: candidate.sourceId, locator: candidate.locator }
        }))
      })
      gate.catalogFieldsProjected += 1
      decisions.push({
        specField: resolution.specField,
        sourceField,
        status: resolution.status,
        valueKind: resolution.valueKind,
        requiredValueKind: resolution.requiredValueKind,
        decision: 'PROJECTED',
        reason: `选中 ${selected.factId}（${resolution.decision.rule}）→ specString=${resolution.specString ?? ''}`
      })
      continue
    }
    gate.fieldsSkippedNotAvailable += 1
    if (resolution.status === 'CONFLICT' || resolution.status === 'BLOCKED' || resolution.status === 'REVIEW_REQUIRED') {
      gate.fieldsBlockedNoFallback += 1
      if (resolution.status === 'CONFLICT') gate.fieldsUnresolvedConflictBlocked += 1
    }
    decisions.push({
      specField: resolution.specField,
      sourceField,
      status: resolution.status,
      valueKind: resolution.valueKind,
      requiredValueKind: resolution.requiredValueKind,
      decision: 'BLOCKED_NO_FALLBACK',
      reason: resolution.decision.reason
    })
  }
  gate.confirmedRecordsProjected += 1
  fields.sort((left, right) => compareText(left.field, right.field))
  return {
    normalizedPartNumber: String(record.normalizedPartNumber ?? record.partNumber),
    observedPartNumbers: uniqueSortedText([
      String(record.normalizedPartNumber ?? ''),
      String(record.partNumber ?? ''),
      String(record.candidateString)
    ]),
    evidenceIds: uniqueSortedText([
      ...part.resolutions.flatMap((resolution) => resolution.candidates.map((candidate) => candidate.factId)),
      ...supplementEvidenceIds
    ]),
    kinds: ['PRODUCT_ROW'],
    fields
  }
}

/** 构造一个只含 `confirmedSkuEvidence.records` 的 report 骨架（其余层不参与差分） */
function reportShell(seriesKey: string, confirmed: ConfirmedSkuRecord[]): SeriesImportReport {
  return {
    reportVersion: 1,
    manifestFingerprint: 'scientic-source-batch:' + seriesKey,
    seriesKey,
    status: 'PARTIAL',
    normalizedSourceMetadata: {
      manufacturer: 'Scientic',
      category: 'inductor',
      series: seriesKey,
      scope: 'SC-2 source batch projection',
      sources: []
    },
    parserCoverage: {
      status: 'PARTIAL',
      mode: 'EXACT_ONLY',
      adapterPath: '',
      grammarEvidenceIds: [],
      gaps: []
    },
    codingRuleEvidence: { status: 'PARTIAL', records: [], gaps: [] },
    confirmedSkuEvidence: {
      status: confirmed.length > 0 ? 'PARTIAL' : 'PARTIAL',
      coverage: 'OBSERVED_SUBSET',
      records: confirmed,
      exclusions: [],
      conflicts: [],
      gaps: []
    },
    corpusCases: [],
    catalogProposal: { status: 'DEFERRED', entries: [] },
    importResult: {
      status: 'PARTIAL',
      confirmedPartNumbers: confirmed.map((item) => item.normalizedPartNumber),
      conflicts: [],
      gaps: [],
      acquisitionRequests: []
    }
  }
}

function emptyCounts(): Record<CatalogDisposition, number> {
  return { ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 }
}

/**
 * 补充来源的确定性报告：补字段 / 仍 DEFERRED / 四分类差异。
 *
 * 全部数字由「原基线」与「补充后」两次四分类实际结果差分而来，不从补充来源回填，
 * 也不以 1435 条补齐率或 ADD 数作为验收口径。
 */
function buildPackageDefaultsReport(params: {
  supplements: readonly SupplementalSource[]
  resolutions: ReadonlyMap<string, PartFieldResolution>
  decisionsByPn: ReadonlyMap<string, CatalogFieldDecision[]>
  gate: ScienticCatalogProposal['fieldGate']
  baselineEntries: readonly CatalogProposalEntry[]
  entries: readonly CatalogProposalEntry[]
  baselineCounts: Record<CatalogDisposition, number>
  counts: Record<CatalogDisposition, number>
  memberships: readonly MembershipRecord[]
}): ScienticPackageDefaultsReport {
  const required = CATEGORY_SPEC_FIELDS.inductor
  const entryByPn = new Map(params.entries.map((entry) => [entry.normalizedPartNumber, entry]))
  const baselineByPn = new Map(params.baselineEntries.map((entry) => [entry.normalizedPartNumber, entry]))
  const pilot: ScienticPackageDefaultsPilotEntry[] = []
  const totals: ScienticPackageDefaultsReport['totals'] = {
    partNumbersInScope: 0,
    fieldsFilledByDefault: 0,
    fieldsConfirmedByExact: 0,
    fieldsConflictRetained: 0,
    fieldsBlockedNotBypassed: 0,
    fieldsNewlyFilled: 0,
    stillDeferred: 0,
    add: 0,
    unchanged: 0,
    conflict: 0
  }

  for (const supplement of params.supplements) {
    for (const partNumber of supplement.scope.applicablePartNumbers) {
      const resolution = params.resolutions.get(partNumber)
      const entry = entryByPn.get(partNumber)
      const baselineEntry = baselineByPn.get(partNumber)
      const specs = entry ? { ...entry.proposedSpecs } : {}
      const baselineSpecs = baselineEntry ? baselineEntry.proposedSpecs : {}
      const filledFields = required.filter((field) => specs[field] !== undefined)
      const newlyFilledFields = filledFields.filter((field) => baselineSpecs[field] === undefined)
      const stillMissing = required.filter((field) => specs[field] === undefined)
      // 报告只读同一裁决的派生视图：不重新判定、不重新选值
      const view = resolution ? resolutionView(resolution.resolutions) : []
      const fieldStatus: Record<string, string> = {}
      for (const field of view) fieldStatus[field.field] = field.status
      const conflictFields = view
        .filter((field) => field.status === 'CONFLICT')
        .map((field) => field.field)
        .sort(compareText)
      const conflictDetails: ScienticPackageDefaultsConflict[] = view
        .filter((field) => field.status === 'CONFLICT')
        .map((field) => ({
          field: field.field,
          candidates: field.facts.map((fact) => ({
            factId: fact.factId,
            origin: fact.origin,
            sourceId: fact.sourceId,
            version: null,
            rawValue: fact.rawValue,
            normalizedValue: fact.normalizedValue,
            unit: fact.unit,
            locator: fact.locator
          })),
          reason: field.decisionReason
        }))
        .sort((left, right) => compareText(left.field, right.field))
      const excludedFacts = view.flatMap((field) =>
        field.candidates
          .filter((candidate) => candidate.disposition === 'REJECTED')
          .map((candidate) => ({ factId: candidate.factId, origin: candidate.origin, reason: candidate.reason }))
      )
      const fieldConditions: Record<string, string | null> = {}
      for (const field of view) fieldConditions[field.field] = field.conditions
      const conditionMismatchFields = view
        .filter((field) => field.conditionMismatch)
        .map((field) => field.field)
        .sort(compareText)
      const fieldConflictDimensions: Record<string, string[]> = {}
      for (const field of view) {
        fieldConflictDimensions[field.field] = [...field.conflictDimensions]
      }
      // 伴随事实 = 已裁决可用、但不投影进 catalog 的来源事实（由同一裁决派生）
      const unprojectedCompanions = (resolution?.resolutions ?? [])
        .filter((item) => item.specField === null && item.status === 'AVAILABLE' && item.selected !== null)
        .map((item) => ({
          factId: item.selected?.factId ?? '',
          field: item.selected?.sourceField ?? item.key,
          role: item.selected?.role ?? 'unknown',
          valueKind: item.valueKind ?? '',
          normalizedValue: item.selected?.normalizedValue ?? null,
          unit: item.unit,
          bounds: item.bounds,
          conditions: item.conditions,
          reason: 'catalog 无对应字段（或取值语义不匹配）：保留维护侧事实，不投影，名义值不吞掉公差/Max 界'
        }))
        .sort((left, right) => compareText(left.factId, right.factId))
      const disposition = entry ? entry.disposition : ('ABSENT' as const)
      const deferredReasons = entry ? [...entry.reasons] : []
      if (entry && entry.disposition === 'DEFERRED' && conflictDetails.length > 0) {
        deferredReasons.push(
          `跨版本 exact 来源冲突（${conflictDetails.map((item) => item.field).join(', ')}）：未取得替代/例外依据前保持 CONFLICT，不择新、不择旧、不择小`
        )
      }
      pilot.push({
        partNumber,
        inScope: resolution ? resolution.inScope : false,
        scopeBasis: resolution ? resolution.scopeDecision.basis : 'NO_RESOLUTION',
        disposition,
        filledFields,
        newlyFilledFields,
        stillMissing,
        conflictFields,
        conflictDetails,
        fieldStatus,
        fieldConditions,
        conditionMismatchFields,
        fieldConflictDimensions,
        fieldDecisions: params.decisionsByPn.get(partNumber) ?? [],
        fieldResolutions: (resolution?.resolutions ?? []).map((item) => ({
          key: item.key,
          specField: item.specField,
          targetKind: item.targetKind,
          status: item.status,
          specString: item.specString,
          valueKind: item.valueKind,
          requiredValueKind: item.requiredValueKind,
          conflictDimensions: item.conflictDimensions,
          replacedFactIds: item.replacedFactIds,
          decisionStage: item.decision.stage,
          decisionRule: item.decision.rule,
          decisionReason: item.decision.reason,
          selectedFactId: item.selected?.factId ?? null
        })),
        unprojectedCompanions,
        effectiveSpecs: specs,
        excludedFacts,
        deferredReasons
      })
      totals.partNumbersInScope += 1
      totals.fieldsFilledByDefault += (resolution?.resolutions ?? []).filter(
        (item) => item.specField !== null && item.status === 'AVAILABLE'
      ).length
      totals.fieldsConflictRetained += resolution?.gate.fieldsConflictRetained ?? 0
      totals.fieldsBlockedNotBypassed += resolution?.gate.fieldsBlockedByApplicableFact ?? 0
      totals.fieldsNewlyFilled += newlyFilledFields.length
      if (disposition === 'DEFERRED') totals.stillDeferred += 1
      if (disposition === 'ADD') totals.add += 1
      if (disposition === 'UNCHANGED') totals.unchanged += 1
      if (disposition === 'CONFLICT') totals.conflict += 1
    }
  }
  pilot.sort((left, right) => compareText(left.partNumber, right.partNumber))

  // 范围拒绝（真实数据）：同系列但不在声明集合内 + 同 product code 的其他系列（跨系列不继承）
  const outOfScopeSameSeries: string[] = []
  const otherSeriesCounts = new Map<string, number>()
  for (const supplement of params.supplements) {
    for (const item of params.memberships) {
      if (item.membershipStatus !== 'CONFIRMED') continue
      const partNumber = item.normalizedPartNumber ?? item.partNumber ?? ''
      if (item.seriesKey === supplement.sourceSeriesKey) {
        if (!supplement.scope.applicablePartNumbers.includes(partNumber)) outOfScopeSameSeries.push(partNumber)
        continue
      }
      if (item.seriesKey !== null && item.seriesKey.startsWith(supplement.scope.productCode)) {
        otherSeriesCounts.set(item.seriesKey, (otherSeriesCounts.get(item.seriesKey) ?? 0) + 1)
      }
    }
  }

  const delta = emptyCounts()
  for (const key of Object.keys(delta) as CatalogDisposition[]) {
    delta[key] = params.counts[key] - params.baselineCounts[key]
  }

  // 资格 / 条件统计只汇总本次试点范围的 PN 裁决。
  // 资格 / 阻断 / 一致性 / Override 统计：直接累加最终裁决的 gate（不从另一处重算）
  const aggregatedEligibility: Record<string, number> = {}
  for (const supplement of params.supplements) {
    for (const partNumber of supplement.scope.applicablePartNumbers) {
      const resolution = params.resolutions.get(partNumber)
      if (!resolution) continue
      for (const [key, value] of Object.entries(resolution.gate)) {
        aggregatedEligibility[key] = (aggregatedEligibility[key] ?? 0) + (value as number)
      }
    }
  }

  return {
    supplementIds: params.supplements.map((item) => item.supplementId),
    sourceIds: [...new Set(params.supplements.map((item) => item.source.sourceId))].sort(compareText),
    sourceSha256: [...new Set(params.supplements.map((item) => item.source.sha256))].sort(compareText),
    sourceRevisions: [...new Set(params.supplements.map((item) => item.source.revision))].sort(compareText),
    sourceReviewLevels: [...new Set(params.supplements.map((item) => item.source.reviewLevel))].sort(compareText),
    humanVerified: params.supplements.some((item) => item.source.humanVerified),
    scopePartNumbers: [...new Set(params.supplements.flatMap((item) => item.scope.applicablePartNumbers))].sort(compareText),
    baselineCounts: { ...params.baselineCounts },
    counts: { ...params.counts },
    delta,
    pilot,
    totals,
    scopeRejections: {
      outOfScopeSameSeries: [...new Set(outOfScopeSameSeries)].sort(compareText),
      outOfScopeOtherSeries: [...otherSeriesCounts.entries()]
        .map(([seriesKey, count]) => ({ seriesKey, count }))
        .sort((left, right) => compareText(left.seriesKey, right.seriesKey))
    },
    eligibility: aggregatedEligibility,
    projectionGate: {
      fieldsBlockedNoFallback: params.gate.fieldsBlockedNoFallback,
      fieldsUnresolvedConflictBlocked: params.gate.fieldsUnresolvedConflictBlocked,
      fieldsValueKindRejected: params.gate.fieldsValueKindRejected
    },
    confirmations: params.supplements.flatMap((supplement) =>
      supplement.confirmations.map((confirmation) => ({ supplementId: supplement.supplementId, ...confirmation }))
    ),
    excludedFromProjection: params.supplements.flatMap((item) =>
      item.excludedFromProjection.map((excluded) => ({ supplementId: item.supplementId, ...excluded }))
    ),
    notes: [
      'exact PN 事实优于系列/package 默认；M/N 不可互换；编码规则只投影既有 confirmed PN，不展开 SKU',
      'Max / nominal 不混用：本体高度 Max 单独保留、不折叠进 size；DCR Typ 不参与 catalog 投影',
      '两个 exact 来源跨版本不同且无裁决时保持 CONFLICT——来源日期、后端存储位置与输入先后都不决定胜者',
      'REVIEW_REQUIRED / BLOCKED 不被默认值或 exact Override 绕过；链上先出现的字段一旦冲突/阻断即整条 spec 拒绝，不回退到更低优先级来源（DCR Max 冲突不回退 Typ）',
      'null 取值、取值语义不符（Max/nominal/Typ 混用）与缺少真实测试条件的事实一律不可用，且不参与冲突分组',
      '阻断先于选择：聚合全部适用事实（含未具资格者）的 CONFLICT / BLOCKED / REVIEW_REQUIRED 后，默认值与低优先级事实一律不得回填',
      'membership exact 与补充事实执行同等来源资格检查；一致性比较纳入 value / unit / valueKind / bounds / 实际测量条件，数值相同但条件或 bounds 不同不得判 CONCORDANT',
      '范围只由显式 applicablePartNumbers 与 membership 身份授予，不按 PN 前缀推导',
      'catalog 恒不变，`applied:false`；补齐字段不回写 catalog，也不解除 membership 的来源 review 阻断'
    ]
  }
}

/**
 * 生成 Scientic 全系列的确定性 catalog proposal。
 *
 * 步骤：
 * 1. 跑 SC-2 source batch（内部固定 SC-1 输入 hash，漂移即抛错）；
 * 2. 按 `contract.series[].runtimeCategory` 分流：inductor → 参与四分类；其余 → source-only；
 * 3. CONFIRMED membership → 投影为 `ConfirmedSkuRecord[]` → 复用 `buildCatalogProposal`；
 *    若显式传入补充来源，则在投影前插入共享的字段级 Defaults / Override 裁决；
 * 4. DEFERRED / BLOCKED membership → 显式条目（带 SC-2 的 `reasonCode`），不伪装成缺字段；
 * 5. 452 个模板在任何路径都被排除；合并排序后重算 counts。
 */
export function buildScienticCatalogProposal(
  frontendRoot: string,
  existingEntries: readonly PartDatabaseEntry[],
  options: ScienticCatalogProposalOptions = {}
): ScienticCatalogProposal {
  const batch = scienticAllSeriesSourceAdapter.prepare(frontendRoot)
  const contract = record(batch.contract, 'source-batch contract')
  const corpus = record(batch.corpus, 'source-batch corpus')

  const seriesEntries: SeriesContractEntry[] = records(contract.series, 'contract.series').map((item) => ({
    seriesKey: string(item.seriesKey, 'contract.series.seriesKey'),
    runtimeCategory: item.runtimeCategory === null ? null : String(item.runtimeCategory),
    runtimeMappingStatus: string(item.runtimeMappingStatus, 'contract.series.runtimeMappingStatus'),
    runtimeMappingReason: String(item.runtimeMappingReason ?? ''),
    sourceContextCandidateCount: numberValue(item.sourceContextCandidateCount, 'contract.series.sourceContextCandidateCount'),
    templateCount: numberValue(item.templateCount, 'contract.series.templateCount'),
    sc1CandidateCount: numberValue(item.sc1CandidateCount, 'contract.series.sc1CandidateCount'),
    membershipCounts: {
      confirmed: numberValue(record(item.membershipCounts, 'membershipCounts').confirmed, 'membershipCounts.confirmed'),
      deferred: numberValue(record(item.membershipCounts, 'membershipCounts').deferred, 'membershipCounts.deferred'),
      blocked: numberValue(record(item.membershipCounts, 'membershipCounts').blocked, 'membershipCounts.blocked'),
      crossSeriesConflicts: numberValue(
        record(item.membershipCounts, 'membershipCounts').crossSeriesConflicts,
        'membershipCounts.crossSeriesConflicts'
      )
    }
  }))

  const memberships: MembershipRecord[] = records(corpus.membershipCases, 'corpus.membershipCases').map((item) => ({
    caseId: string(item.caseId, 'membership.caseId'),
    provenanceKind: string(item.provenanceKind, 'membership.provenanceKind'),
    candidateString: string(item.candidateString, 'membership.candidateString'),
    partNumber: item.partNumber === null ? null : String(item.partNumber),
    normalizedPartNumber: item.normalizedPartNumber === null ? null : String(item.normalizedPartNumber),
    membershipStatus: string(item.membershipStatus, 'membership.membershipStatus') as MembershipRecord['membershipStatus'],
    reasonCode: string(item.reasonCode, 'membership.reasonCode'),
    seriesKey: item.seriesKey === null ? null : String(item.seriesKey),
    sourceContextSeries: stringArray(item.sourceContextSeries ?? [], 'membership.sourceContextSeries'),
    sourceEvidence: records(item.sourceEvidence, 'membership.sourceEvidence'),
    fields: records(item.fields ?? [], 'membership.fields').map((field) => ({
      field: string(field.field, 'field.field'),
      status: string(field.status, 'field.status'),
      usableValue: field.usableValue === null || field.usableValue === undefined ? null : String(field.usableValue),
      evidence: records(field.evidence ?? [], 'field.evidence')
    })).sort((left, right) => compareText(left.field, right.field))
  }))

  const templates = records(corpus.excludedTemplateCases, 'corpus.excludedTemplateCases').map((item) =>
    String(item.partNumber)
  )
  if (templates.some((partNumber) => partNumber.includes('\u25a1') === false)) {
    throw new ScienticCatalogInputError('excluded template set contains a non-placeholder string')
  }

  // —— 补充来源（字段级 Defaults / Override）：显式输入，缺省完全不启用 ——
  const supplements = [...(options.supplements ?? [])].sort((left, right) =>
    compareText(left.supplementId, right.supplementId)
  )
  const supplementBySeries = new Map<string, SupplementalSource>()
  for (const supplement of supplements) {
    if (supplementBySeries.has(supplement.sourceSeriesKey)) {
      throw new ScienticCatalogInputError(
        'multiple supplements declare the same source series: ' + supplement.sourceSeriesKey
      )
    }
    supplementBySeries.set(supplement.sourceSeriesKey, supplement)
  }

  /**
   * 跑一遍完整四分类。`activeSupplements` 为空时与本次改动前**逐字节一致**；
   * 非空时在 `projectConfirmedRecord` **之前**用共享解析层裁决字段——
   * 投影前裁决，不是投影后再修饰。
   */
  /**
   * 已验证来源绑定表：SC-2 契约的 verified source metadata + 显式补充来源。
   * 裁决层据此校验每条事实的 `sourceId → sha256`，虚构 hash 无法通过。
   */
  const buildSourceBindings = (activeSupplements: readonly SupplementalSource[]): SourceBinding[] => {
    const bindings = new Map<string, string>()
    for (const item of records(contract.sourceMetadata, 'contract.sourceMetadata')) {
      bindings.set(String(item.sourceId), String(item.sha256).toUpperCase())
    }
    for (const supplement of activeSupplements) {
      bindings.set(supplement.source.sourceId, supplement.source.sha256.toUpperCase())
    }
    return [...bindings.entries()]
      .map(([sourceId, sha256]) => ({ sourceId, sha256 }))
      .sort((left, right) => compareText(left.sourceId, right.sourceId))
  }

  const runCore = (activeSupplements: readonly SupplementalSource[]) => {
    const sourceBindings = buildSourceBindings(activeSupplements)
    const gate: ScienticCatalogProposal['fieldGate'] = {
      confirmedRecordsProjected: 0,
      catalogFieldsProjected: 0,
      fieldsSkippedNotAvailable: 0,
      fieldsSkippedNoUsableValue: 0,
      fieldsBlockedNoFallback: 0,
      fieldsUnresolvedConflictBlocked: 0,
      fieldsValueKindRejected: 0,
      blockedMemberships: 0,
      deferredMemberships: 0,
      templateCandidatesExcluded: templates.length
    }

    // —— 1) inductor 可映射系列 → 参与四分类；其余 → source-only ——
    const sourceOnlySeries: ScienticSourceOnlySeries[] = []
    const inputs: SeriesCatalogInput[] = []
    const seriesDispositions: ScienticSeriesDisposition[] = []
    /** 本次唯一裁决结果：PN → Field Resolution（含范围外条目，保留排除依据） */
    const resolutions = new Map<string, PartFieldResolution>()
    /** 本次投影裁决：PN → 逐 spec 决策 */
    const decisionsByPn = new Map<string, CatalogFieldDecision[]>()
    /**
     * adapter 键 → 来源系列键。
     *
     * `buildCatalogProposal` 用 `adapter.seriesKey` 标记条目，而系列处置账单按**来源系列**
     * （SKFB / SCCB / …）组织；两者是不同命名空间（SKFB 的 adapter 键沿用 SI-3 的
     * `scientic-skfb`）。回填 outcome 前必须经本表翻译，不能用 PN 前缀猜测归属，
     * 也不引入第二套系列身份。
     */
    const sourceSeriesByAdapterKey = new Map<string, string>()

    for (const series of seriesEntries) {
      const isInductor = series.runtimeCategory === 'inductor'
      if (!isInductor) {
        sourceOnlySeries.push({
          seriesKey: series.seriesKey,
          runtimeMappingStatus: series.runtimeMappingStatus,
          runtimeMappingReason: series.runtimeMappingReason,
          candidateCount: series.sc1CandidateCount,
          templateCount: series.templateCount,
          disposition: 'SOURCE_ONLY_NOT_PROPOSED',
          reason:
            series.runtimeMappingStatus === 'TEMPLATE_ONLY_NO_EXACT_SKU'
              ? '该系列只有含 □ 的命名模板，没有 exact PN；保持来源记录，不进入 catalog proposal'
              : '当前 PartCategory 模型不支持磁珠 / 共模类别与阻抗 / 频率 hard 匹配；保持 source-only，不伪装成普通电感'
        })
        seriesDispositions.push({
          seriesKey: series.seriesKey,
          runtimeCategory: series.runtimeCategory,
          runtimeMappingStatus: series.runtimeMappingStatus,
          sourceContextCandidates: series.sourceContextCandidateCount,
          templateCount: series.templateCount,
          membership: series.membershipCounts,
          catalogDisposition: 'SOURCE_ONLY_NOT_PROPOSED',
          outcome: emptyCounts(),
          crossSeriesSharedCount: 0,
          reasons: [series.runtimeMappingReason || 'runtime mapping unsupported']
        })
        continue
      }

      const seriesMemberships = memberships.filter((item) => item.seriesKey === series.seriesKey)
      const confirmed = seriesMemberships.filter((item) => item.membershipStatus === 'CONFIRMED')
      const supplement = activeSupplements.find((item) => item.sourceSeriesKey === series.seriesKey)
      const projected: ConfirmedSkuRecord[] = []
      for (const item of confirmed) {
        const partNumber = String(item.normalizedPartNumber ?? item.partNumber ?? '')
        if (!supplement) {
          // 无补充来源：冻结基线路径（逐字节不变）
          projected.push(projectConfirmedRecord(item, gate))
          continue
        }
        const part = resolvePartFields(item, supplement, {
          frontendRoot,
          sourceBindings
        })
        resolutions.set(partNumber, part)
        const decisions: CatalogFieldDecision[] = []
        if (!part.inScope) {
          // 范围外：该 PN 没有任何补充事实参与裁决 → 沿用冻结基线投影，
          // 不得因启用补充来源而丢失它本来的字段。
          projected.push(projectConfirmedRecord(item, gate))
          continue
        }
        projected.push(
          confirmedRecordFromResolutions(part, item, [supplement.supplementId + ':source'], gate, decisions)
        )
        decisionsByPn.set(partNumber, decisions)
      }

      const identity: CatalogSeriesIdentity = {
        // SKFB 沿用 SI-3 的 seriesKey：唯一 ADD（SKFB252010PL2R2M）走既有展示模板
        seriesKey: series.seriesKey === 'SKFB' ? 'scientic-skfb' : `scientic-source:${series.seriesKey}`,
        manufacturer: 'Scientic',
        category: 'inductor' as PartCategory,
        series: series.seriesKey
      }
      sourceSeriesByAdapterKey.set(identity.seriesKey, series.seriesKey)
      inputs.push({
        adapter: identity,
        report: reportShell(series.seriesKey, projected),
        existingEntries,
        // 展示模板门禁：缺模板的系列不 ADD（缺省 true，既有系列不受影响）
        templateAvailable: Object.prototype.hasOwnProperty.call(ENTRY_TEMPLATES, identity.seriesKey)
      })
      seriesDispositions.push({
        seriesKey: series.seriesKey,
        runtimeCategory: series.runtimeCategory,
        runtimeMappingStatus: series.runtimeMappingStatus,
        sourceContextCandidates: series.sourceContextCandidateCount,
        templateCount: series.templateCount,
        membership: series.membershipCounts,
        catalogDisposition: 'PROPOSED_INPUT',
        outcome: emptyCounts(),
        crossSeriesSharedCount: 0,
        reasons: [
          `来源 confirmed ${series.membershipCounts.confirmed} / deferred ${series.membershipCounts.deferred} / blocked ${series.membershipCounts.blocked}`,
          supplement
            ? `已显式启用补充来源 ${supplement.supplementId}（${supplement.source.revision}）：字段级 Defaults / Override 在投影前裁决`
            : '手册未定义名义 L×W 与公差码：size / tolerance 保持 UNKNOWN，相关 PN 判 DEFERRED'
        ]
      })
    }

    const core = buildCatalogProposal(inputs)

    // —— 2) 非 CONFIRMED membership：显式条目，保留 SC-2 的 reasonCode ——
    const explicit: CatalogProposalEntry[] = []
    const existingByPn = new Map(existingEntries.map((entry) => [entry.partNumber.toUpperCase(), entry]))
    for (const item of memberships) {
      if (item.membershipStatus === 'CONFIRMED') continue
      const key = item.candidateString
      const existing = existingByPn.get(key.toUpperCase()) ?? null
      const evidenceIds = [...new Set(item.sourceEvidence.map((evidence) => String(evidence.evidenceId)))].sort(compareText)
      const provenance = [
        ...new Set(
          item.sourceEvidence.map(
            (evidence) => `${String(evidence.evidenceId)}@${String(evidence.sourceId)}:${JSON.stringify(evidence.locator ?? {})}`
          )
        )
      ].sort(compareText)

      if (item.membershipStatus === 'BLOCKED') {
        gate.blockedMemberships += 1
        explicit.push({
          seriesKey: item.seriesKey ?? 'UNRESOLVED',
          seriesKeys: [...new Set(item.sourceContextSeries)].sort(compareText),
          normalizedPartNumber: key,
          category: 'inductor',
          manufacturer: 'Scientic',
          disposition: 'CONFLICT',
          proposedSpecs: {},
          existingSpecs: existing ? { ...existing.specs } : null,
          fieldDiffs: [],
          evidenceIds,
          provenance,
          reasons: [
            `SC-2 membership BLOCKED（${item.reasonCode}）：来源上下文跨 ${[...new Set(item.sourceContextSeries)].sort(compareText).join(' / ')}，保留全部出现、不归并、不择胜，暂停 ADD`
          ]
        })
        continue
      }

      gate.deferredMemberships += 1
      explicit.push({
        seriesKey: item.seriesKey ?? 'UNRESOLVED',
        seriesKeys: [...new Set(item.sourceContextSeries)].sort(compareText),
        normalizedPartNumber: key,
        category: 'inductor',
        manufacturer: 'Scientic',
        disposition: 'DEFERRED',
        proposedSpecs: {},
        existingSpecs: existing ? { ...existing.specs } : null,
        fieldDiffs: [],
        evidenceIds,
        provenance,
        reasons: [
          `SC-2 membership DEFERRED（${item.reasonCode}）：来源 PN 的印刷形与规范化形不一致，不晋升为 exact PN，也不提案`
        ]
      })
    }

    const merged = [...core.entries, ...explicit].sort((left, right) => compareText(eventKey(left), eventKey(right)))

    // —— 条目归属归一化：adapter 键 → 来源系列键（去重 + 排序，与输入顺序无关）——
    const entries: CatalogProposalEntry[] = merged.map((entry) => {
      const seriesKeys = [...new Set(entry.seriesKeys.map((key) => sourceSeriesByAdapterKey.get(key) ?? key))].sort(compareText)
      return {
        ...entry,
        // 统一契约：`seriesKey` 恒为 `seriesKeys` 的主归属（排序后首个）。
        // 跨系列条目（如 SCHT0640-R15M）没有唯一归属，主归属只用于统计口径，
        // 全部分歧来源仍保留在 `seriesKeys` 里，不因取首个而丢失或归并。
        seriesKey: seriesKeys[0] ?? entry.seriesKey,
        seriesKeys
      }
    })

    const counts = emptyCounts()
    for (const entry of entries) counts[entry.disposition] += 1

    // —— 系列级结果回填：按**主归属**（seriesKeys 排序后首个）计一次，避免跨系列条目重复计数 ——
    const bySeriesKey = new Map(seriesDispositions.map((item) => [item.seriesKey, item]))
    for (const entry of entries) {
      const primary = entry.seriesKeys[0]
      if (!primary) throw new ScienticCatalogInputError('proposal entry has no series attribution: ' + entry.normalizedPartNumber)
      const disposition = bySeriesKey.get(primary)
      if (!disposition) throw new ScienticCatalogInputError('proposal entry maps to unknown series: ' + primary)
      disposition.outcome[entry.disposition] += 1
      for (const shared of entry.seriesKeys.slice(1)) {
        const participant = bySeriesKey.get(shared)
        if (participant) participant.crossSeriesSharedCount += 1
      }
    }

    // 对账：逐系列 outcome 之和必须等于四分类总数（不重复、不漏计）
    const outcomeTotals = emptyCounts()
    for (const item of seriesDispositions) {
      for (const key of Object.keys(outcomeTotals) as CatalogDisposition[]) {
        outcomeTotals[key] += item.outcome[key]
      }
    }
    for (const key of Object.keys(counts) as CatalogDisposition[]) {
      if (outcomeTotals[key] !== counts[key]) {
        throw new ScienticCatalogInputError(
          `series outcome reconciliation failed for ${key}: ${outcomeTotals[key]} != ${counts[key]}`
        )
      }
    }

    // —— 3) 不变式：模板与 source-only 系列不得出现在条目里 ——
    const sourceOnlyKeys = new Set(sourceOnlySeries.map((item) => item.seriesKey))
    const leakedSourceOnly = entries.filter((entry) => entry.seriesKeys.some((key) => sourceOnlyKeys.has(key)))
    if (leakedSourceOnly.length > 0) {
      throw new ScienticCatalogInputError('source-only series leaked into catalog proposal: ' + leakedSourceOnly[0]?.normalizedPartNumber)
    }
    const templateSet = new Set(templates)
    const leakedTemplates = entries.filter((entry) => templateSet.has(entry.normalizedPartNumber))
    if (leakedTemplates.length > 0) {
      throw new ScienticCatalogInputError('placeholder template leaked into catalog proposal: ' + leakedTemplates[0]?.normalizedPartNumber)
    }
    // 阻断字段不得进入 ADD 的 proposedSpecs
    for (const entry of entries) {
      if (entry.disposition !== 'ADD') continue
      if (Object.keys(entry.proposedSpecs).length === 0) {
        throw new ScienticCatalogInputError('ADD entry without source-backed specs: ' + entry.normalizedPartNumber)
      }
    }

    return { core, gate, entries, counts, sourceOnlySeries, seriesDispositions, resolutions, decisionsByPn }
  }

  // 原基线（无补充输入）恒被计算：报告需要给出「原基线与补充后四分类差异及原因」。
  const baseline = runCore([])
  const active = supplements.length > 0 ? runCore(supplements) : baseline

  // 字段裁决指纹：只由最终裁决内容生成（无路径 / 无时间 / 与遍历顺序无关）；
  // `sourceFingerprint` 仍保留 SC-2 原批次指纹语义。
  const resolutionPrint = resolutionFingerprint(
    supplements.flatMap((supplement) =>
      supplement.scope.applicablePartNumbers.flatMap((partNumber) =>
        (active.resolutions.get(partNumber)?.resolutions ?? []) as FieldResolution[]
      )
    )
  )

  return {
    proposalVersion: 1,
    applied: false,
    sourceProfileId: SCIENTIC_PROFILE_ID,
    sourceFingerprint: batch.fingerprint,
    resolutionFingerprint: resolutionPrint,

    sourceStatus: batch.status,
    seriesKeys: seriesEntries.map((item) => item.seriesKey),
    entries: active.entries,
    counts: active.counts,
    duplicates: active.core.duplicates,
    acquisitionRequests: active.core.acquisitionRequests,
    sourceOnlySeries: active.sourceOnlySeries.sort((left, right) => compareText(left.seriesKey, right.seriesKey)),
    seriesDispositions: active.seriesDispositions.sort((left, right) => compareText(left.seriesKey, right.seriesKey)),
    fieldGate: active.gate,
    // 无补充来源时本键不出现：输出与本次改动前逐字节一致。
    ...(supplements.length > 0
      ? {
          packageDefaults: buildPackageDefaultsReport({
            supplements,
            resolutions: active.resolutions,
            decisionsByPn: active.decisionsByPn,
            gate: active.gate,
            baselineEntries: baseline.entries,
            entries: active.entries,
            baselineCounts: baseline.counts,
            counts: active.counts,
            memberships
          })
        }
      : {}),
    notes: [
      '本阶段只产出提案：不写任何 catalog 源码，catalog 内容与总数由调用方输入保持不变',
      'confirmed PN 不等于入库资格：只有 SC-2 `membershipStatus === CONFIRMED` 且字段来源有效（status=AVAILABLE 且 usableValue 非空）的记录参与投影',
      'REVIEW_REQUIRED / BLOCKED 字段永不进入 proposedSpecs，且不得被系列默认值或 exact Override 绕过；UNKNOWN 仅在无阻断且有合格适用事实时可补',
      '四分类、单位归一、同 PN 聚合与 fail-closed 全部复用 SI-3 `buildCatalogProposal`；DEFERRED / BLOCKED membership 另立显式条目以保留 SC-2 的 reasonCode',
      '磁珠（SHCB / SHDB）与共模（SWCM / SWPC）保持 source-only，不进入四分类条目，不伪装成普通电感',
      '452 个含 □ 模板在任何路径都被排除；模板系列（SHCI / SZCC / SZFC）无 exact SKU',
      '展示模板门禁：无展示模板的系列即使字段齐备仍判 DEFERRED，不编造 description / keywords',
      '补充来源为**显式输入**（`options.supplements`），不默认启用；缺省时 `packageDefaults` 不出现，输出与未实现本阶段时逐字节一致',
      'ADD 只是候选：入库需独立授权；SKFB252010PL2R2M 的 corpus-only 状态在本次未被改变',
      'matching 验证由调用方用现有 evaluateSearch / evaluateSpec / evaluateContext 对「真实库 ∪ 提案条目」执行，不另建 evaluator'
    ]
  }
}
