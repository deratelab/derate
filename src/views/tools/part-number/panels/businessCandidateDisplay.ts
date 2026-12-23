import { lifecycleAllowsAutoRecommendation } from '@/features/materials/part-number/catalog-authority'
import { recommendationState } from '@/features/materials/candidate-display'
/**
 * 物料候选的只读展示投影（正式物料界面）。
 *
 * 只读取 BusinessDecision / BusinessFact / CandidateFacts 与本次 application 捕获的
 * 自动推荐偏好决定；不调用 evaluator、不重算 hard/score/recommended，也不构造旧 MatchResult。
 */
import type { BusinessRecommendation } from '@/features/materials/material-application'
import type { BusinessSelection } from '@/features/materials/workbench-session'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core/business-parser'
import type { SpecScoreItem } from '@/domain/part-number/types'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import { buildEntrySummary, buildResistorParseDescription, missingResistorParseFields } from '@/features/materials/part-number/part-summary'
export type { CandidateGroupKey } from '@/features/materials/candidate-display'

export const MISSING = '未提供'

/** 候选行：勾选与偏好标签由页面按本次提交捕获，展示层只读。 */
export interface BusinessCandidateRow {
  decision: BusinessDecision
  checked: boolean
  recommendation: BusinessRecommendation
}

export function candidateIdentity(row: BusinessCandidateRow): string {
  return row.decision.fact.identity
}

export function entrySummaryFor(decision: BusinessDecision): string {
  return buildEntrySummary(decision.fact.entry)
}

/** 来源只按 fact.source 映射，不从 PN/厂家/分数推断。 */
export function sourceLabelOf(decision: BusinessDecision): string {
  switch (decision.fact.source) {
    case 'catalog-local':
      return mayAuthorizeLocalCatalog(decision.fact) ? '已核验库' : '本地 Catalog 1.0'
    case 'rule-parsed':
      return '规则解析'
    case 'rule-generated':
      return decision.fact.evidence.kind === 'rule-parsed' ? '规则解析' : '本地规则生成'
    case 'manual-unverified':
      return '人工记录'
    case 'bundled-unverified':
      return '随包参考'
    case 'history-only':
      return '历史记录'
    default:
      return '来源未确认'
  }
}

export function statusLabelOf(decision: BusinessDecision): string {
  if (decision.fact.evidence.ruleConflict) return '规则冲突'
  return decision.compatible ? '' : '参数待确认'
}

export type CandidateTone = 'verified' | 'rule' | 'reference' | 'warning'

export function candidateTone(decision: BusinessDecision): CandidateTone {
  if (
    decision.fact.evidence.ruleConflict ||
    !decision.compatible ||
    !lifecycleAllowsAutoRecommendation(decision.fact.entry) ||
    decision.comparison.voltageReference?.status === 'unsatisfied'
  )
    return 'warning'
  if (mayAuthorizeLocalCatalog(decision.fact)) return 'verified'
  return decision.fact.source === 'rule-generated' || decision.fact.source === 'rule-parsed'
    ? 'rule'
    : 'reference'
}

export function selectionTone(
  selection: Pick<BusinessSelection, 'trust' | 'fact'> | null | undefined
): CandidateTone {
  const fact = selection?.fact
  if (!fact) return 'reference'
  if (fact.evidence.ruleConflict || !lifecycleAllowsAutoRecommendation(fact.entry)) return 'warning'
  if (selection.trust === 'catalog-verified' && mayAuthorizeLocalCatalog(fact)) return 'verified'
  return fact.source === 'rule-generated' || fact.source === 'rule-parsed' ? 'rule' : 'reference'
}

export function candidateRecommendation(row: BusinessCandidateRow) {
  return recommendationState(row.decision, row.recommendation.allowed)
}

export function recommendationLabel(row: BusinessCandidateRow): string {
  const state = recommendationState(row.decision, row.recommendation.allowed)
  return state === 'recommended' ? '推荐' : state === 'preference-excluded' ? '偏好排除' : '—'
}

export function scorePercent(value: number): string {
  return `${(value * 100).toFixed(2).replace(/\.?0+$/, '')}%`
}

export function specMatchScoreText(decision: BusinessDecision): string {
  const score = decision.comparison.specMatch
  if (!score) return '未评估'
  return scorePercent(score.score)
}

const FIELD_LABELS: Record<string, string> = {
  value: '核心值',
  package: '封装',
  tolerance: '精度',
  power: '功率',
  voltage: '耐压',
  dielectric: '介质',
  dcr: 'DCR',
  current: '电流能力'
}

const STATUS_LABELS: Record<'met' | 'unmet' | 'unknown', string> = {
  met: '满足',
  unmet: '不满足',
  unknown: '未知'
}

function actualOf(item: SpecScoreItem): string {
  if (item.field === 'tolerance' && item.actual && item.actual !== 'unknown')
    return `±${item.actual.replace(/^±/, '')}`
  return item.actual
}

function shortComparison(item: SpecScoreItem): string {
  const label = FIELD_LABELS[item.field] ?? item.field
  switch (item.relation) {
    case 'equal':
      return `${label}相等`
    case 'satisfied-different':
      return `${label}满足但不同（要求${item.required}，候选${actualOf(item)}）`
    case 'not-satisfied':
      return `${label}不满足（要求${item.required}，候选${actualOf(item) || '未知'}）`
    case 'unknown':
      return `${label}未知`
    default:
      if (item.status === 'unknown') return `${label}未知`
      if (item.status === 'unmet')
        return `${label}不满足（要求${item.required}，候选${actualOf(item) || '未知'}）`
      if (item.actual && item.required && item.actual !== item.required)
        return `${label}满足（要求${item.required}，候选${actualOf(item)}）`
      return `${label}满足`
  }
}

export function specMatchTooltipText(decision: BusinessDecision): string {
  const fields = (decision.comparison.specMatch?.breakdown ?? []).filter(
    (item) => item.explicitlySubmitted === true
  )
  const parts = fields.length ? fields.map(shortComparison) : ['字段比较证据未提供']
  for (const reason of decision.comparison.capabilityReasons) {
    parts.push(
      `${FIELD_LABELS[reason.field] ?? reason.field}：${reason.actual} / 需要${reason.required}`
    )
  }
  return parts.join('；')
}

/** C/H/K 只格式化同一次判定快照，不重新比较或评分。 */
export function specMatchSummaryText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match) return '基础规格匹配度：未评估（本次无可比基础规格）'
  const fixed = match.basis === 'resistor-fixed-90-v1' || match.basis === 'mlcc-fixed-100-v1'
  if (!fixed) {
    if (decision.fact.entry.category === 'resistor')
      return '既有规格分（旧规则快照，未按固定总权重90重算）'
    return '基础规格匹配度（仅针对已输入、已建模基础项）'
  }
  const fixedWeight = match.basis === 'resistor-fixed-90-v1' ? 90 : 100
  return [
    `综合匹配度C ${scorePercent(match.score)}（固定总权重${fixedWeight}）`,
    `已提交基础项命中率H ${typeof match.submittedScore === 'number' ? scorePercent(match.submittedScore) : '未提供'}`,
    `请求覆盖率K ${typeof match.coverage === 'number' ? scorePercent(match.coverage) : '未提供'}`
  ].join('；')
}

export function specMatchCoverageText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match || match.breakdown.length === 0)
    return match ? specMatchSummaryText(decision) : '未评估'
  const label = (item: SpecScoreItem) => FIELD_LABELS[item.field] ?? item.field
  const requested = match.breakdown.filter((item) => item.requested !== false)
  const unspecified = match.breakdown.filter((item) => item.requested === false)
  const parts = [specMatchSummaryText(decision)]
  const met = requested.filter((item) => item.status === 'met')
  const unknown = requested.filter((item) => item.status === 'unknown')
  const unmet = requested.filter((item) => item.status === 'unmet')
  if (met.length) parts.push(`已满足 ${met.map(label).join('、')}`)
  if (unspecified.length) parts.push(`未指定 ${unspecified.map(label).join('、')}`)
  if (unknown.length) parts.push(`未知 ${unknown.map(label).join('、')}`)
  if (unmet.length) parts.push(`不满足 ${unmet.map(label).join('、')}`)
  return parts.join('；')
}

export function referenceSummaryOf(decision: BusinessDecision): string {
  const reasons = decision.comparison.capabilityReasons
  if (reasons.length === 0) return ''
  const first = reasons[0]
  const field = FIELD_LABELS[first.field] ?? first.field
  const head = `${field} 实际 ${first.actual} / 需要 ${first.required}`
  return reasons.length > 1 ? `参考：${head} 等 ${reasons.length} 项` : `参考：${head}`
}

export interface CandidateEvidenceView {
  label: string
  summary: string
  detail: string
}

/** 只展示 fact 已有的来源/生命周期/逐 PN 证据，不补造文件或确认状态。 */
export function candidateEvidenceOf(decision: BusinessDecision): CandidateEvidenceView | null {
  const fact = decision.fact
  const lifecycle = fact.entry.catalogLifecycle
  const lifecycleText = lifecycle
    ? `生命周期 ${(lifecycle.sourceText || ({unknown:'未知',active:'在产',nrnd:'不推荐新设计',eol:'停产中',obsolete:'已停产'} as Record<string,string>)[lifecycle.status] || '未知')}${['nrnd', 'eol', 'obsolete'].includes(lifecycle.status) ? '：人工选用请注意供货/替代风险；不参与自动应用' : ''}`
    : ''
  if (fact.source === 'catalog-local') {
    const authorized = mayAuthorizeLocalCatalog(fact)
    return {
      label: authorized ? '库内已核验记录' : '本地 Catalog 1.0',
      summary: '原快照证据独立读取，库内状态不是签名或采购授权。',
      detail: [lifecycleText, fact.evidence.ruleConflict ? '与规则参数冲突，不能核验选用' : ''].filter(Boolean).join('；')
    }
  }
  if (fact.source === 'rule-generated' || fact.source === 'rule-parsed') {
    return {
      label: '规则生成/解析',
      summary: '由当前规则与请求字段推导；不证明实际 SKU、原厂资料或供货。',
      detail: lifecycleText || '规则生成事实，未取得库内已核验完整记录。'
    }
  }
  if (fact.source === 'manual-unverified') {
    return {
      label: '人工记录',
      summary: '人工录入；不证明规则、SKU 或当前可信资格。',
      detail: '人工输入事实。'
    }
  }
  if (fact.source === 'bundled-unverified') {
    return {
      label: '随包参考',
      summary: '随包或离线比较材料；不取得库内已核验身份。',
      detail: '非签名来源。'
    }
  }
  return {
    label: '历史记录',
    summary: '历史导出记录；原始分数/推荐不作为新确认资格。',
    detail: '历史记录事实。'
  }
}

export interface CandidateDetailsView {
  partNumber: string
  manufacturer: string
  category: string
  series: string
  summary: string
  recommended: string
  isRecommended: boolean
  compatible: boolean
  tone: CandidateTone
  sourceAuthorized: boolean
  source: string
  evidence: CandidateEvidenceView | null
  disposition: string
  matchedItems: string[]
  referenceReasons: { field: string; actual: string; required: string; text: string }[]
  specs: { name: string; value: string }[]
  description: string
  voltageReference: { name: string; value: string }[]
  specMatchScore: string
  specMatchScoreLabel: string
  specMatchSubmittedScore: string
  specMatchCoverageRate: string
  specMatchCoverage: string
  specMatchBreakdown: Array<{
    field: string
    weight: number
    requested: boolean
    status: string
    required: string
    actual: string
  }>
  specMatchModel: string
}

function voltageRows(decision: BusinessDecision): { name: string; value: string }[] {
  const reference = decision.comparison.voltageReference
  if (!reference) return []
  const rows = [
    { name: '请求电压', value: `${reference.requestedV}V` },
    { name: '封装 MWV', value: reference.mwvV === null ? '未确认' : `${reference.mwvV}V` },
    {
      name: '参考结论',
      value:
        reference.status === 'satisfied'
          ? '封装MWV参考满足'
          : reference.status === 'unsatisfied'
            ? '电压不满足'
            : '电压未验证'
    }
  ]
  if (reference.reason) rows.push({ name: '未验证原因', value: reference.reason })
  rows.push({ name: '来源', value: reference.source })
  rows.push({
    name: '说明',
    value: '仅核对封装最大工作电压（MWV）；具体阻值的额定电压还受功率限制，不代表安全选型。'
  })
  return rows
}

export function candidateDetailsView(
  decision: BusinessDecision | null,
  recommendation: BusinessRecommendation | null
): CandidateDetailsView | null {
  if (!decision) return null
  const { entry } = decision.fact
  const match = decision.comparison.specMatch
  const fixed = match?.basis === 'resistor-fixed-90-v1' || match?.basis === 'mlcc-fixed-100-v1'
  return {
    partNumber: entry.partNumber || MISSING,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category) || MISSING,
    category: PART_CATEGORY_LABELS[entry.category] || MISSING,
    series: entry.series || MISSING,
    summary: entrySummaryFor(decision) || MISSING,
    isRecommended: recommendationState(decision, recommendation?.allowed !== false) === 'recommended',
    compatible: decision.compatible,
    tone: candidateTone(decision),
    sourceAuthorized: mayAuthorizeLocalCatalog(decision.fact),
    recommended:
      recommendationState(decision, recommendation?.allowed !== false) === 'recommended' ? '推荐' : '未推荐',
    source: sourceLabelOf(decision),
    evidence: candidateEvidenceOf(decision),
    disposition: decision.compatible ? '兼容' : '参考',
    matchedItems: decision.comparison.matchedItems,
    referenceReasons: decision.comparison.capabilityReasons.map((reason) => ({
      field: reason.field,
      actual: reason.actual,
      required: reason.required,
      text: reason.text
    })),
    specs: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    description: entry.description || MISSING,
    voltageReference: voltageRows(decision),
    specMatchScore: specMatchScoreText(decision),
    specMatchScoreLabel: fixed ? '综合匹配度 C' : '基础规格匹配度',
    specMatchSubmittedScore: fixed
      ? typeof match?.submittedScore === 'number'
        ? scorePercent(match.submittedScore)
        : '未提供'
      : '',
    specMatchCoverageRate: fixed
      ? typeof match?.coverage === 'number'
        ? scorePercent(match.coverage)
        : '未提供'
      : '',
    specMatchCoverage: specMatchCoverageText(decision),
    specMatchBreakdown: (match?.breakdown ?? []).map((item) => ({
      field: FIELD_LABELS[item.field] ?? item.field,
      weight: item.weight,
      requested: item.requested !== false,
      status: item.requested === false ? '未指定' : STATUS_LABELS[item.status],
      required: item.required,
      actual: item.actual
    })),
    specMatchModel:
      mayAuthorizeLocalCatalog(decision.fact)
        ? '本次分数只比较已建模基础字段；库内收录不等同实际 SKU、原厂资料或设计适用已确认。'
        : decision.fact.source === 'rule-generated'
          ? '本次分数只比较已建模基础字段；规则生成/解析候选不可自动确认，不证明实际 SKU 或原厂资料。'
          : '本次分数只比较已建模基础字段；来源未取得库内已核验资格。'
  }
}

export function isDefaultChecked(row: BusinessCandidateRow): boolean {
  return recommendationState(row.decision, row.recommendation.allowed) === 'recommended'
}

export interface ParsedIdentityView {
  resistorDescription?: { text: string; missing: string[] }
  partNumber: string
  manufacturer: string
  category: string
  series: string
  params: { name: string; value: string; description?: string }[]
  provenance: string
}

export function parsedIdentityFromMatch(
  match: BusinessParseMatch | undefined
): ParsedIdentityView | null {
  if (!match) return null
  const parsed = { ...match, params: [...match.parameters] }
  return {
    resistorDescription: match.category === 'resistor'
      ? { text: buildResistorParseDescription(parsed), missing: missingResistorParseFields(parsed) }
      : undefined,
    partNumber: match.partNumber,
    manufacturer: canonicalManufacturerName(match.manufacturer, match.category),
    category: PART_CATEGORY_LABELS[match.category],
    series: match.series,
    params: match.parameters.map((parameter) => ({
      name: parameter.name,
      value:
        parameter.name === '厂商'
          ? canonicalManufacturerName(parameter.value, match.category)
          : parameter.value,
      ...(parameter.description ? { description: parameter.description } : {})
    })),
    provenance: '规则解析（未验证 SKU）'
  }
}

export function parsedIdentityFromDecision(decision: BusinessDecision): ParsedIdentityView {
  const entry = decision.fact.entry
  return {
    partNumber: entry.partNumber,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category),
    category: PART_CATEGORY_LABELS[entry.category],
    series: entry.series,
    params: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    provenance:
      mayAuthorizeLocalCatalog(decision.fact) ? '库内已核验身份' : sourceLabelOf(decision)
  }
}

export function voltageHintOf(decision: BusinessDecision): string {
  const reference = decision.comparison.voltageReference
  if (!reference) return ''
  if (reference.status === 'satisfied') return '封装MWV参考满足'
  if (reference.status === 'unsatisfied') return '电压不满足'
  return '电压未验证'
}
