import { t, tr } from '@/composables/useLocale'
import { materialViewLabel } from '../materialViewLabel'
import { lifecycleAllowsAutoRecommendation } from '@/features/materials/part-number/catalog-authority'
import {
  explicitRequirementCounts,
  isExplicitRequirement
} from '@/features/materials/part-number/candidate-ranking'
import {
  recommendationState,
  voltageReferenceAllowsAutoProcessing
} from '@/features/materials/candidate-display'
/**
 * 物料候选的只读展示投影（正式物料界面）。
 *
 * 只读取 BusinessDecision / BusinessFact / CandidateFacts 与本次 application 捕获的
 * 自动推荐偏好决定；不调用 evaluator、不重算 hard/score/recommended，也不构造旧 MatchResult。
 */
import type { BusinessRunView } from '@/features/materials/engine'
import type { BusinessRecommendation } from '@/features/materials/material-application'
import type { BusinessSelection } from '@/features/materials/workbench-session'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core/business-parser'
import { inductorDcrWarning } from '@/features/materials/part-number/categories/inductor/projection'
import type { SpecScoreItem } from '@/domain/part-number/types'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { isDiscontinuedLifecycleStatus } from '@/features/catalog-records/record-facts'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import {
  buildEntrySummary,
  buildResistorParseDescription,
  missingResistorParseFields
} from '@/features/materials/part-number/part-summary'
export type { CandidateGroupKey } from '@/features/materials/candidate-display'

export function missingText(): string {
  return t('materials.not-provided')
}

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
      return mayAuthorizeLocalCatalog(decision.fact)
        ? t('materials.source-verified-catalog')
        : t('materials.source-local-catalog')
    case 'rule-parsed':
      return t('materials.source-rule-parsed')
    case 'rule-generated':
      return decision.fact.evidence.kind === 'rule-parsed'
        ? t('materials.source-rule-parsed')
        : t('materials.local-rule-generated')
    case 'manual-unverified':
      return t('materials.source-manual-record')
    case 'bundled-unverified':
      return t('materials.source-bundled-reference')
    case 'history-only':
      return t('materials.source-history-record')
    default:
      return t('materials.source-unconfirmed')
  }
}

export function statusLabelOf(decision: BusinessDecision): string {
  if (decision.fact.evidence.ruleConflict) return t('materials.status-rule-conflict')
  return decision.compatible ? '' : t('materials.status-params-to-confirm')
}

export type CandidateTone = 'verified' | 'rule' | 'reference' | 'warning'

export function candidateTone(decision: BusinessDecision): CandidateTone {
  if (
    decision.fact.evidence.ruleConflict ||
    !decision.compatible ||
    !lifecycleAllowsAutoRecommendation(decision.fact.entry) ||
    !voltageReferenceAllowsAutoProcessing(decision)
  )
    return 'warning'
  if (mayAuthorizeLocalCatalog(decision.fact)) return 'verified'
  return decision.fact.source === 'rule-generated' || decision.fact.source === 'rule-parsed'
    ? 'rule'
    : 'reference'
}

/** Source identity and qualification are not the match or recommendation verdict. */
export function candidateSourceTone(decision: BusinessDecision): CandidateTone {
  if (decision.fact.evidence.ruleConflict) return 'warning'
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
  return state === 'recommended'
    ? t('materials.recommended')
    : state === 'preference-excluded'
      ? tr('偏好排除', 'Excluded by preference')
      : '—'
}

export function scorePercent(value: number): string {
  return `${(value * 100).toFixed(2).replace(/\.?0+$/, '')}%`
}

export function specMatchScoreText(decision: BusinessDecision): string {
  const score = decision.comparison.specMatch
  if (!score) return t('materials.not-evaluated')
  return scorePercent(score.score)
}

export function explicitRequirementText(decision: BusinessDecision): string {
  const { met, required } = explicitRequirementCounts(decision)
  return required ? `${met}/${required}` : t('materials.not-evaluated')
}

export function fieldLabelOf(field: string): string {
  switch (field) {
    case 'value':
      return tr('核心值', 'Core value')
    case 'package':
      return t('materials.package')
    case 'tolerance':
      return t('materials.tolerance')
    case 'power':
      return t('materials.power')
    case 'voltage':
      return t('materials.rated-voltage')
    case 'dielectric':
      return t('materials.dielectric')
    case 'dcr':
      return 'DCR'
    case 'current':
      return tr('电流能力', 'Current capability')
    case 'rated':
    case 'ratedCurrent':
      return tr('额定电流', 'Rated current')
    case 'saturation':
    case 'saturationCurrent':
      return tr('饱和电流', 'Saturation current')
    case 'rms':
    case 'rmsCurrent':
      return tr('有效值电流', 'RMS current')
    case 'effectiveCurrentLimit':
      return tr('有效电流上限', 'Effective current limit')
    case 'temperature':
      return tr('工作温度', 'Operating temperature')
    case 'tcr':
      return tr('电阻温度系数', 'TCR')
    default:
      return field
  }
}

function statusTextOf(status: 'met' | 'unmet' | 'unknown'): string {
  if (status === 'met') return tr('满足', 'Met')
  if (status === 'unmet') return tr('不满足', 'Unmet')
  return tr('未知', 'Unknown')
}

function actualOf(item: SpecScoreItem): string {
  if (item.field === 'tolerance' && item.actual && item.actual !== 'unknown')
    return `±${item.actual.replace(/^±/, '')}`
  return item.actual
}

function shortComparison(item: SpecScoreItem): string {
  const label = fieldLabelOf(item.field)
  const actual = actualOf(item) || tr('未知', 'Unknown')
  switch (item.relation) {
    case 'equal':
      return tr(`${label}相等`, `${label} exact match`)
    case 'satisfied-different':
      return tr(
        `${label}满足但不同（要求${item.required}，候选${actualOf(item)}）`,
        `${label} satisfied with difference (req ${item.required}, actual ${actualOf(item)})`
      )
    case 'not-satisfied':
      return tr(
        `${label}不满足（要求${item.required}，候选${actual}）`,
        `${label} unmet (req ${item.required}, actual ${actual})`
      )
    case 'unknown':
      return tr(`${label}未知`, `${label} unknown`)
    default:
      if (item.status === 'unknown') return tr(`${label}未知`, `${label} unknown`)
      if (item.status === 'unmet')
        return tr(
          `${label}不满足（要求${item.required}，候选${actual}）`,
          `${label} unmet (req ${item.required}, actual ${actual})`
        )
      if (item.actual && item.required && item.actual !== item.required)
        return tr(
          `${label}满足（要求${item.required}，候选${actualOf(item)}）`,
          `${label} met (req ${item.required}, actual ${actualOf(item)})`
        )
      return tr(`${label}满足`, `${label} met`)
  }
}

export function shouldSuggestMlccPackage(run: BusinessRunView | null): boolean {
  const req = run?.request
  return (
    !!run?.complete &&
    !run.blocked &&
    run.totalCount === 0 &&
    !run.opaqueCount &&
    req?.category === 'mlcc' &&
    req.coreValue !== undefined &&
    !req.package &&
    !req.dielectric &&
    !req.series &&
    !req.exactPartNumber &&
    !req.partNumberTokens?.length &&
    !req.textTokens.length &&
    !Object.keys(req.capability).length
  )
}

export function dcrWarningText(code: 'zero-dcr' | 'invalid-dcr' | null): string {
  return code === 'zero-dcr'
    ? t('materials.dcr-zero-warning')
    : code === 'invalid-dcr'
      ? t('materials.dcr-invalid-warning')
      : ''
}

export function candidateDcrWarningText(decision: BusinessDecision): string {
  return dcrWarningText(
    inductorDcrWarning(decision.fact.entry, decision.fact.evidence.invalidDcr === true)
  )
}

export function candidateRelationRows(decision: BusinessDecision) {
  return (decision.comparison.specMatch?.breakdown ?? [])
    .filter(isExplicitRequirement)
    .map((item) => ({
      field: fieldLabelOf(item.field),
      required: item.required || missingText(),
      actual: actualOf(item) || missingText(),
      text: shortComparison(item),
      tone:
        item.relation === 'not-satisfied' || item.status === 'unmet'
          ? 'danger'
          : item.relation === 'unknown' || item.status === 'unknown'
            ? 'warning'
            : 'normal'
    }))
}

export function specMatchTooltipText(decision: BusinessDecision): string {
  const fields = (decision.comparison.specMatch?.breakdown ?? []).filter(isExplicitRequirement)
  const parts = fields.length
    ? fields.map(shortComparison)
    : [tr('字段比较证据未提供', 'Field comparison evidence not provided')]
  for (const reason of decision.comparison.capabilityReasons) {
    parts.push(
      tr(
        `${fieldLabelOf(reason.field)}：${reason.actual} / 需要${reason.required}`,
        `${fieldLabelOf(reason.field)}: ${reason.actual} / required ${reason.required}`
      )
    )
  }
  return parts.join(tr('；', '; '))
}

/** C/H/K 只格式化同一次判定快照，不重新比较或评分。 */
export function specMatchSummaryText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match)
    return tr(
      '基础规格匹配度：未评估（本次无可比基础规格）',
      'Base specification match: Not evaluated (no comparable base specs)'
    )
  const fixed = match.basis === 'resistor-fixed-90-v1' || match.basis === 'mlcc-fixed-100-v1'
  if (!fixed) {
    if (decision.fact.entry.category === 'resistor')
      return tr(
        '既有规格分（旧规则快照，未按固定总权重90重算）',
        'Existing spec score (legacy snapshot; not recalculated with fixed weight 90)'
      )
    return tr(
      '基础规格匹配度（仅针对已输入、已建模基础项）',
      'Base specification match (submitted modeled base fields only)'
    )
  }
  const fixedWeight = match.basis === 'resistor-fixed-90-v1' ? 90 : 100
  const missing = missingText()
  return [
    tr(
      `综合匹配度C ${scorePercent(match.score)}（固定总权重${fixedWeight}）`,
      `Combined score C ${scorePercent(match.score)} (fixed weight ${fixedWeight})`
    ),
    tr(
      `已提交基础项命中率H ${typeof match.submittedScore === 'number' ? scorePercent(match.submittedScore) : missing}`,
      `Submitted base hit rate H ${typeof match.submittedScore === 'number' ? scorePercent(match.submittedScore) : missing}`
    ),
    tr(
      `请求覆盖率K ${typeof match.coverage === 'number' ? scorePercent(match.coverage) : missing}`,
      `Request coverage K ${typeof match.coverage === 'number' ? scorePercent(match.coverage) : missing}`
    )
  ].join(tr('；', '; '))
}

export function specMatchCoverageText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match || match.breakdown.length === 0)
    return match ? specMatchSummaryText(decision) : t('materials.not-evaluated')
  const label = (item: SpecScoreItem) => fieldLabelOf(item.field)
  const sep = tr('、', ', ')
  const requested = match.breakdown.filter((item) => item.requested !== false)
  const unspecified = match.breakdown.filter((item) => item.requested === false)
  const parts = [specMatchSummaryText(decision)]
  const met = requested.filter((item) => item.status === 'met')
  const unknown = requested.filter((item) => item.status === 'unknown')
  const unmet = requested.filter((item) => item.status === 'unmet')
  if (met.length)
    parts.push(tr(`已满足 ${met.map(label).join(sep)}`, `Met: ${met.map(label).join(sep)}`))
  if (unspecified.length)
    parts.push(
      tr(
        `未指定 ${unspecified.map(label).join(sep)}`,
        `Unspecified: ${unspecified.map(label).join(sep)}`
      )
    )
  if (unknown.length)
    parts.push(
      tr(`未知 ${unknown.map(label).join(sep)}`, `Unknown: ${unknown.map(label).join(sep)}`)
    )
  if (unmet.length)
    parts.push(tr(`不满足 ${unmet.map(label).join(sep)}`, `Unmet: ${unmet.map(label).join(sep)}`))
  return parts.join(tr('；', '; '))
}

export function referenceSummaryOf(decision: BusinessDecision): string {
  const reasons = decision.comparison.capabilityReasons
  if (reasons.length === 0) return ''
  const first = reasons[0]
  const field = fieldLabelOf(first.field)
  const head = tr(
    `${field} 实际 ${first.actual} / 需要 ${first.required}`,
    `${field} actual ${first.actual} / required ${first.required}`
  )
  return reasons.length > 1
    ? tr(`参考：${head} 等 ${reasons.length} 项`, `Ref: ${head} (+${reasons.length - 1} more)`)
    : tr(`参考：${head}`, `Ref: ${head}`)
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
  const lifecycleMap: Record<string, string> = {
    unknown: tr('未知', 'Unknown'),
    active: tr('在产', 'Active'),
    nrnd: tr('不推荐新设计', 'NRND'),
    eol: tr('停产中', 'EOL'),
    obsolete: tr('已停产', 'Obsolete')
  }
  const lifecycleText = lifecycle
    ? tr(
        `生命周期 ${lifecycle.sourceText || lifecycleMap[lifecycle.status] || '未知'}${isDiscontinuedLifecycleStatus(lifecycle.status) ? '：人工选用请注意供货/替代风险；不参与自动应用' : ''}`,
        `Lifecycle: ${lifecycle.sourceText || lifecycleMap[lifecycle.status] || 'Unknown'}${isDiscontinuedLifecycleStatus(lifecycle.status) ? ' — check supply/replacement risk for manual selection; excluded from automatic application' : ''}`
      )
    : ''
  if (fact.source === 'catalog-local') {
    const authorized = mayAuthorizeLocalCatalog(fact)
    return {
      label: authorized
        ? tr('库内已核验记录', 'Verified catalog record')
        : t('materials.source-local-catalog'),
      summary: tr(
        '原快照证据独立读取，库内状态不是签名或采购授权。',
        'Original snapshot evidence is read independently; catalog status is not a signature or procurement approval.'
      ),
      detail: [
        lifecycleText,
        fact.evidence.ruleConflict
          ? tr(
              '与规则参数冲突，不能核验选用',
              'Conflicts with rule parameters; cannot be confirmed as verified'
            )
          : ''
      ]
        .filter(Boolean)
        .join(tr('；', '; '))
    }
  }
  if (fact.source === 'rule-generated' || fact.source === 'rule-parsed') {
    return {
      label: tr('规则生成/解析', 'Rule generated / parsed'),
      summary: tr(
        '由当前规则与请求字段推导；不证明实际 SKU、原厂资料或供货。',
        'Derived from current rules and requested fields; does not prove actual SKU, manufacturer datasheet, or supply.'
      ),
      detail:
        lifecycleText ||
        tr(
          '规则生成事实，未取得库内已核验完整记录。',
          'Rule-derived fact without a verified local catalog record.'
        )
    }
  }
  if (fact.source === 'manual-unverified') {
    return {
      label: t('materials.source-manual-record'),
      summary: tr(
        '人工录入；不证明规则、SKU 或当前可信资格。',
        'Manually entered; does not prove rules, SKU, or verified eligibility.'
      ),
      detail: tr('人工输入事实。', 'Manual input fact.')
    }
  }
  if (fact.source === 'bundled-unverified') {
    return {
      label: t('materials.source-bundled-reference'),
      summary: tr(
        '随包或离线比较材料；不取得库内已核验身份。',
        'Bundled or offline reference material; does not grant verified catalog status.'
      ),
      detail: tr('非签名来源。', 'Unsigned source.')
    }
  }
  return {
    label: t('materials.source-history-record'),
    summary: tr(
      '历史导出记录；原始分数/推荐不作为新确认资格。',
      'Historical exported record; prior scores/recommendations do not grant new verification.'
    ),
    detail: tr('历史记录事实。', 'Historical record fact.')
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
  sourceTone: CandidateTone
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
    { name: tr('请求电压', 'Requested voltage'), value: `${reference.requestedV}V` },
    {
      name: tr('封装 MWV', 'Package MWV'),
      value: reference.mwvV === null ? tr('未确认', 'Unconfirmed') : `${reference.mwvV}V`
    },
    {
      name: tr('参考结论', 'Reference result'),
      value:
        reference.status === 'satisfied'
          ? tr('封装MWV参考满足', 'Package MWV satisfied')
          : reference.status === 'unsatisfied'
            ? tr('电压不满足', 'Voltage exceeded')
            : tr('电压未验证', 'Voltage unverified')
    }
  ]
  if (reference.reason)
    rows.push({ name: tr('未验证原因', 'Unverified reason'), value: reference.reason })
  rows.push({ name: t('materials.source'), value: reference.source })
  rows.push({
    name: tr('说明', 'Note'),
    value: t('materials.only-package-maximum-working-voltage-mwv-is-checked-rated-voltage')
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
  const missing = missingText()
  const rawCategory = PART_CATEGORY_LABELS[entry.category]
  return {
    partNumber: entry.partNumber || missing,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category) || missing,
    category: rawCategory ? materialViewLabel(rawCategory) : missing,
    series: entry.series || missing,
    summary: entrySummaryFor(decision) || missing,
    isRecommended:
      recommendationState(decision, recommendation?.allowed !== false) === 'recommended',
    compatible: decision.compatible,
    tone: candidateTone(decision),
    sourceTone: candidateSourceTone(decision),
    sourceAuthorized: mayAuthorizeLocalCatalog(decision.fact),
    recommended:
      recommendationState(decision, recommendation?.allowed !== false) === 'recommended'
        ? t('materials.recommended')
        : t('materials.not-recommended'),
    source: sourceLabelOf(decision),
    evidence: candidateEvidenceOf(decision),
    disposition: decision.compatible ? tr('兼容', 'Compatible') : tr('参考', 'Reference'),
    matchedItems: decision.comparison.matchedItems,
    referenceReasons: decision.comparison.capabilityReasons.map((reason) => ({
      field: reason.field,
      actual: reason.actual,
      required: reason.required,
      text: reason.text
    })),
    specs: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    description: entry.description || missing,
    voltageReference: voltageRows(decision),
    specMatchScore: specMatchScoreText(decision),
    specMatchScoreLabel: fixed
      ? tr('综合匹配度 C', 'Combined score C')
      : tr('基础规格匹配度', 'Base spec match'),
    specMatchSubmittedScore: fixed
      ? typeof match?.submittedScore === 'number'
        ? scorePercent(match.submittedScore)
        : missing
      : '',
    specMatchCoverageRate: fixed
      ? typeof match?.coverage === 'number'
        ? scorePercent(match.coverage)
        : missing
      : '',
    specMatchCoverage: specMatchCoverageText(decision),
    specMatchBreakdown: (match?.breakdown ?? []).map((item) => ({
      field: fieldLabelOf(item.field),
      weight: item.weight,
      requested: item.requested !== false,
      status: item.requested === false ? tr('未指定', 'Unspecified') : statusTextOf(item.status),
      required: item.required,
      actual: item.actual
    })),
    specMatchModel: mayAuthorizeLocalCatalog(decision.fact)
      ? tr(
          '本次分数只比较已建模基础字段；库内收录不等同实际 SKU、原厂资料或设计适用已确认。',
          'Score compares modeled base fields only; catalog inclusion does not confirm actual SKU, manufacturer datasheet, or design suitability.'
        )
      : decision.fact.source === 'rule-generated'
        ? tr(
            '本次分数只比较已建模基础字段；规则生成/解析候选不可自动确认，不证明实际 SKU 或原厂资料。',
            'Score compares modeled base fields only; rule-generated/parsed candidates cannot be auto-confirmed and do not prove actual SKU or manufacturer datasheet.'
          )
        : tr(
            '本次分数只比较已建模基础字段；来源未取得库内已核验资格。',
            'Score compares modeled base fields only; source does not hold verified catalog eligibility.'
          )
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
    resistorDescription:
      match.category === 'resistor'
        ? {
            text: buildResistorParseDescription(parsed),
            missing: missingResistorParseFields(parsed)
          }
        : undefined,
    partNumber: match.partNumber,
    manufacturer: canonicalManufacturerName(match.manufacturer, match.category),
    category: materialViewLabel(PART_CATEGORY_LABELS[match.category]),
    series: match.series,
    params: match.parameters.map((parameter) => ({
      name: parameter.name,
      value:
        parameter.name === '厂商'
          ? canonicalManufacturerName(parameter.value, match.category)
          : parameter.value,
      ...(parameter.description ? { description: parameter.description } : {})
    })),
    provenance: tr('规则解析（未验证 SKU）', 'Rule parsed (unverified SKU)')
  }
}

export function parsedIdentityFromDecision(decision: BusinessDecision): ParsedIdentityView {
  const entry = decision.fact.entry
  return {
    partNumber: entry.partNumber,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category),
    category: materialViewLabel(PART_CATEGORY_LABELS[entry.category]),
    series: entry.series,
    params: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    provenance: mayAuthorizeLocalCatalog(decision.fact)
      ? tr('库内已核验身份', 'Verified catalog identity')
      : sourceLabelOf(decision)
  }
}

export function voltageHintOf(decision: BusinessDecision): string {
  const reference = decision.comparison.voltageReference
  if (!reference) return ''
  if (reference.status === 'satisfied') return tr('封装MWV参考满足', 'Package MWV satisfied')
  if (reference.status === 'unsatisfied') return tr('电压不满足', 'Voltage exceeded')
  return tr('电压未验证', 'Voltage unverified')
}
