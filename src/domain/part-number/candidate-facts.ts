/**
 * CandidateFacts（P0 契约）：**单个候选一次比较**产生、可复用的事实。
 *
 * 用途（P3 落地）：reasons / score / breakdown / 展示命中的匹配项都消费同一比较结果，
 * 不再在评价、评分与理由之间重复解析或互相反推；library 与 generated 共用一份结果装配。
 *
 * 边界：只描述候选事实，不产生 recommended / source / disposition / 排序（归公共 evaluator）。
 */
import type {
  PartCategory,
  PartDatabaseEntry,
  ReferenceReason,
  SpecScoreBasis,
  SpecScoreField,
  SpecScoreItem,
  SpecFieldRelation,
  VoltageReference
} from './types'
import { normalizeSize, normalizeToleranceKey, tolerancePercentOf } from '@/shared/units'
import {
  candidateCurrents,
  candidateTcr,
  candidateTemperatureRange,
  evaluateCurrentDimension,
  evaluateTcr,
  evaluateTemperature
} from './capability-model'
import type { CandidateRequest } from './request'
import type { RequestError } from './capability-model'

/** 基础规格计分事实（与 `MatchResult.specMatch*` 同义，一次计算） */
export interface SpecMatchFacts {
  /** 0–1 加权符合率 */
  score: number
  /** 同一次比较下已提交基础项的加权命中率 H；仅固定分母口径携带 */
  submittedScore?: number | null
  /** 已提交基础项权重占固定总预算的覆盖率 K；仅固定分母口径携带 */
  coverage?: number | null
  /** 固定总权重评分口径 */
  basis?: SpecScoreBasis
  /** 有界逐字段依据（含 requested=false 的未指定槽） */
  breakdown: SpecScoreItem[]
}

/** 单候选比较事实（候选条目由外层 BusinessFact 唯一持有，不在此重复挂载） */
export interface CandidateFacts {
  /** hard structural 是否通过（false 时该候选不返回） */
  hardMatched: boolean
  /** capability 不足／数据缺失原因（空 = compatible；非空 = reference） */
  capabilityReasons: ReferenceReason[]
  /** 基础规格计分（无有效请求时为 null，不补分） */
  specMatch: SpecMatchFacts | null
  /** 展示命中的匹配项（阻值/封装/精度/功率…，与既有顺序一致；hard 失败为空） */
  matchedItems: string[]
  /** 电阻封装 MWV 只读参考（仅电阻且请求含明确电压时存在） */
  voltageReference?: VoltageReference
}

/** 唯一兼容判定派生：由同一次比较的 hardMatched 与 capabilityReasons 得出。 */
export function isComparisonCompatible(
  comparison: Pick<CandidateFacts, 'hardMatched' | 'capabilityReasons'>
): boolean {
  return comparison.hardMatched && comparison.capabilityReasons.length === 0
}

/** 唯一展示/导出匹配态派生：避免 UI 与导出各自二次推断。 */
export function comparisonMatchState(
  comparison: Pick<CandidateFacts, 'hardMatched' | 'capabilityReasons'> | undefined
): 'not-evaluated' | 'compatible' | 'reference' {
  if (!comparison) return 'not-evaluated'
  return isComparisonCompatible(comparison) ? 'compatible' : 'reference'
}

// ═══════════════════════════════════════════
// 品类判定事实：一次比较产出 hard / reasons / score / breakdown / 命中项
// ═══════════════════════════════════════════

/** 品类判定定义：唯一持有该品类的硬约束、能力比较、评分权重、命中项与可选生成 */
export interface CategoryEvaluation {
  readonly category: PartCategory
  /** 库条目的归一化核心参数（Ω / H / F） */
  entryCoreValue(entry: PartDatabaseEntry): number
  /** 显式系列 hard constraint */
  seriesMatches(request: CandidateRequest, entry: PartDatabaseEntry): boolean
  /** 品类额外 hard structural（MLCC 介质）；缺省无额外约束 */
  matchesExtraHard?(
    request: CandidateRequest,
    entry: PartDatabaseEntry,
    comparison: CandidateComparison
  ): boolean
  /** 完整能力原因（按既有顺序：tolerance → 品类字段 → 温度 → TCR） */
  capabilityReasons(
    request: CandidateRequest,
    entry: PartDatabaseEntry,
    comparison: CandidateComparison
  ): ReferenceReason[]
  requestErrors(request: CandidateRequest): RequestError[]
  /** 基础规格权重（仅该品类适用字段） */
  readonly weights: readonly { field: SpecScoreField; weight: number }[]
  /** 固定分母（电阻 90、MLCC 100）；缺省按已请求槽动态合计 */
  readonly fixedDenominator?: number
  /** 固定总权重评分口径；历史/动态口径不设置 */
  readonly basis?: SpecScoreBasis
  /** 单字段比较结论（评分用；只实现本品类权重表内的字段） */
  fieldStatus(
    request: CandidateRequest,
    entry: PartDatabaseEntry,
    field: SpecScoreField,
    comparison: CandidateComparison
  ): FieldStatusResult
  /** 展示命中项（结构化字段顺序） */
  matchedItems(entry: PartDatabaseEntry): string[]
  /** 电阻封装 MWV 只读参考（仅电阻提供） */
  voltageReference?(entry: PartDatabaseEntry, requestedV: number): VoltageReference
}

/** 核心参数（hard structural）：裸数字按多分支独立校验 */
export function matchesCoreValue(request: CandidateRequest, value: number): boolean {
  if (request.coreValueBranches && request.coreValue === undefined) {
    return request.coreValueBranches.some((branch) => sameValue(value, branch))
  }
  if (request.coreValue === undefined) return true
  return sameValue(value, request.coreValue)
}

/** 同值判定（与既有相对误差口径一致） */
export function sameValue(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  return scale > 0 && Math.abs(a - b) / scale <= 1e-9
}

/** 类别核心（阻值/容值/感值）是否明确输入（仅身份不构成规格比较依据） */
export function hasCategoryCore(request: CandidateRequest): boolean {
  return request.coreValue !== undefined || request.coreValueBranches !== undefined
}

/** 单个字段是否本次明确输入（仅包含该品类权重表内的字段会被调用） */
export function isSpecFieldRequested(request: CandidateRequest, field: SpecScoreField): boolean {
  const cap = request.capability
  switch (field) {
    case 'value':
      return hasCategoryCore(request)
    case 'package':
      return request.package !== undefined
    case 'tolerance':
      return cap.tolerance !== undefined
    case 'power':
      return cap.power !== undefined && cap.power > 0
    case 'voltage':
      return cap.voltage !== undefined && cap.voltage > 0
    case 'dielectric':
      return request.dielectric !== undefined
    case 'dcr':
      return cap.dcrLimit !== undefined && cap.dcrLimit > 0
    case 'current':
      return (
        !!cap.current &&
        Object.values(cap.current).some((value) => value !== undefined && value > 0)
      )
  }
}

/** 单字段比较结论（评分与 capability 共用同一比较事实） */
export interface FieldStatusResult {
  status: 'met' | 'unmet' | 'unknown'
  required: string
  actual: string
  relation?: SpecFieldRelation
}

/** 一次候选判定的局部事实；理由和评分读取相同字段结论，无跨请求缓存。 */
export interface CandidateComparison {
  coreValue: number
  coreMatched: boolean
  packageMatched: boolean
  packageStatus: FieldStatusResult
  fieldStatus(field: SpecScoreField): FieldStatusResult
  currentReasons(): ReferenceReason[]
}

export interface PreparedCandidateValues {
  readonly coreValue: number
  readonly package: string
}

export function prepareCandidateValues(
  def: CategoryEvaluation,
  entry: PartDatabaseEntry
): PreparedCandidateValues {
  return {
    coreValue: def.entryCoreValue(entry),
    package: normalizeSize(entry.specs.size ?? '')
  }
}

export function createCandidateComparison(
  def: CategoryEvaluation,
  request: CandidateRequest,
  entry: PartDatabaseEntry,
  prepared = prepareCandidateValues(def, entry)
): CandidateComparison {
  const coreValue = prepared.coreValue
  const actualPackage = entry.specs.size ?? ''
  const samePackage = prepared.package === normalizeSize(request.package ?? '')
  const fields = new Map<SpecScoreField, FieldStatusResult>()
  let currents: ReferenceReason[] | undefined
  const comparison: CandidateComparison = {
    coreValue,
    coreMatched: matchesCoreValue(request, coreValue),
    packageMatched: !request.package || (actualPackage !== '' && samePackage),
    packageStatus: {
      status: actualPackage.trim() !== '' && samePackage ? 'met' : 'unmet',
      required: request.package ?? '',
      actual: actualPackage || 'unknown'
    },
    fieldStatus(field) {
      let status = fields.get(field)
      if (!status) {
        status = def.fieldStatus(request, entry, field, comparison)
        fields.set(field, status)
      }
      return status
    },
    currentReasons() {
      return (currents ??= currentReasons(request, entry))
    }
  }
  return comparison
}

/** 品类显式采用的请求错误策略；电阻不采用此 TCR 规则。 */
export function unsupportedTcrErrors(request: CandidateRequest): RequestError[] {
  const tcr = request.capability.tcr
  return tcr?.kind === 'unsupported'
    ? [{ code: 'UNSUPPORTED_TCR_FORMAT', field: 'tcr', raw: tcr.raw }]
    : []
}

/** 基础规格计分事实（一次计算；无类别核心 → null，不伪造分数） */
export function computeSpecMatch(
  def: CategoryEvaluation,
  request: CandidateRequest,
  entry: PartDatabaseEntry,
  explicitlySubmittedFields?: ReadonlySet<SpecScoreField>
): SpecMatchFacts | null {
  if (!hasCategoryCore(request)) return null
  return scoreComparison(
    def,
    request,
    createCandidateComparison(def, request, entry),
    explicitlySubmittedFields
  )
}

function scoreComparison(
  def: CategoryEvaluation,
  request: CandidateRequest,
  comparison: CandidateComparison,
  explicitlySubmittedFields?: ReadonlySet<SpecScoreField>
): SpecMatchFacts | null {
  if (!hasCategoryCore(request)) return null
  const breakdown: SpecScoreItem[] = def.weights
    .filter(
      (slot) => def.fixedDenominator !== undefined || isSpecFieldRequested(request, slot.field)
    )
    .map((slot) => {
      if (!isSpecFieldRequested(request, slot.field)) {
        return {
          field: slot.field,
          weight: slot.weight,
          requested: false,
          status: 'unknown',
          required: '',
          actual: ''
        }
      }
      const outcome = comparison.fieldStatus(slot.field)
      return {
        field: slot.field,
        weight: slot.weight,
        requested: true,
        ...(explicitlySubmittedFields?.has(slot.field) ? { explicitlySubmitted: true } : {}),
        ...(explicitlySubmittedFields?.has(slot.field) && outcome.relation
          ? { relation: outcome.relation }
          : {}),
        status: outcome.status,
        required: outcome.required,
        actual: outcome.actual
      }
    })
  const requestedWeight = breakdown
    .filter((item) => item.requested !== false)
    .reduce((sum, item) => sum + item.weight, 0)
  const total = def.fixedDenominator ?? requestedWeight
  if (total === 0) return null
  const met = breakdown.reduce(
    (sum, item) => sum + (item.requested !== false && item.status === 'met' ? item.weight : 0),
    0
  )
  return {
    score: met / total,
    ...(def.basis
      ? {
          submittedScore: requestedWeight === 0 ? null : met / requestedWeight,
          coverage: requestedWeight / total
        }
      : {}),
    basis: def.basis,
    breakdown
  }
}

/**
 * 单候选一次比较：hard → capability → 规格计分 → 展示命中项。
 *
 * hard 不通过时仍返回事实（hardMatched=false），由 evaluator 过滤；不重复解析/比较。
 */
export function computeCandidateFacts(
  def: CategoryEvaluation,
  request: CandidateRequest,
  entry: PartDatabaseEntry,
  explicitlySubmittedFields?: ReadonlySet<SpecScoreField>,
  prepared?: PreparedCandidateValues
): CandidateFacts {
  // 异类别不解析规格；未通过 hard 的候选也不计算能力、评分和展示命中项。
  const comparison =
    entry.category === request.category
      ? createCandidateComparison(def, request, entry, prepared)
      : null
  const hardMatched =
    comparison !== null &&
    (!request.exactPartNumber || entry.partNumber === request.exactPartNumber) &&
    comparison.coreMatched &&
    comparison.packageMatched &&
    def.seriesMatches(request, entry) &&
    (def.matchesExtraHard ? def.matchesExtraHard(request, entry, comparison) : true)
  const capabilityReasons = hardMatched ? def.capabilityReasons(request, entry, comparison!) : []
  // B 卡只读封装 MWV 参考：与旧 evaluator 相同，仅在品类提供该能力且请求显式输入
  // 正值电压时出现；不删除/不改写 hard、能力、评分或来源结论。
  const requestedV = request.capability.voltage
  const voltageReference =
    hardMatched && def.voltageReference && requestedV !== undefined && requestedV > 0
      ? def.voltageReference(entry, requestedV)
      : undefined
  return {
    hardMatched,
    capabilityReasons,
    specMatch: hardMatched
      ? scoreComparison(def, request, comparison!, explicitlySubmittedFields)
      : null,
    matchedItems: hardMatched ? def.matchedItems(entry) : [],
    ...(voltageReference ? { voltageReference } : {})
  }
}
// ═══════════════════════════════════════════
// 共享能力比较原语（品类组合，不在此判断品类）
// ═══════════════════════════════════════════

/** 精度比较结论：数值允差按 ≤；不可比较保持 unknown（不放宽为满足） */
export function toleranceStatus(
  requiredTolerance: string,
  actualTolerance: string | undefined,
  actualPercent = tolerancePercentOf(actualTolerance ?? '')
): 'met' | 'unmet' | 'unknown' {
  const actual = (actualTolerance ?? '').trim()
  const requiredPercent = tolerancePercentOf(requiredTolerance)
  if (requiredPercent !== null && actualPercent !== null) {
    return actualPercent <= requiredPercent ? 'met' : 'unmet'
  }
  if (!actual) return 'unknown'
  if (normalizeToleranceKey(actual) === normalizeToleranceKey(requiredTolerance)) return 'met'
  return 'unknown'
}

/** 精度原因（显式输入且未通过/未知时产生） */
export function toleranceReason(
  request: CandidateRequest,
  comparison: CandidateComparison
): ReferenceReason | null {
  const required = request.capability.tolerance
  if (!required) return null
  const { actual, status } = comparison.fieldStatus('tolerance')
  if (status === 'met') return null
  return {
    field: 'tolerance',
    actual: status === 'unknown' ? 'unknown' : actual,
    required,
    text: status === 'unknown' ? 'tolerance unknown' : 'tolerance != required'
  }
}

/** 温度原因（三品类共用） */
export function temperatureReason(
  request: CandidateRequest,
  entry: PartDatabaseEntry
): ReferenceReason | null {
  const required = request.capability.temperature
  if (!required) return null
  return evaluateTemperature(required, candidateTemperatureRange(entry))
}

/** TCR 原因（仅非电阻品类使用；电阻 TCR 暂不参与资格） */
export function tcrReason(
  request: CandidateRequest,
  entry: PartDatabaseEntry
): ReferenceReason | null {
  const required = request.capability.tcr
  if (!required || required.kind !== 'value') return null
  return evaluateTcr(required, candidateTcr(entry))
}

/** 四维电流原因（逐维独立；缺证 → unknown） */
export function currentReasons(
  request: CandidateRequest,
  entry: PartDatabaseEntry
): ReferenceReason[] {
  const required = request.capability.current
  if (!required) return []
  const currents = candidateCurrents(entry)
  const reasons: ReferenceReason[] = []
  for (const dimension of ['effective', 'rated', 'saturation', 'rms'] as const) {
    const value = required[dimension]
    if (value === undefined || value <= 0) continue
    const reason = evaluateCurrentDimension(dimension, value, currents)
    if (reason) reasons.push(reason)
  }
  return reasons
}

export interface BusinessFact {
  readonly parameterSupport: 'supported' | 'opaque'
  readonly identity: string
  readonly source:
    | 'catalog-local'
    | 'bundled-unverified'
    | 'rule-generated'
    | 'rule-parsed'
    | 'manual-unverified'
    | 'history-only'
  readonly entry: PartDatabaseEntry
  readonly evidence: Readonly<Record<string, unknown>>
}
