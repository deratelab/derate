import { t } from '@/composables/useLocale'
import { categoryText } from '../materialPresentation'
import {
  isDiscontinuedLifecycleStatus,
  lifecycleAllowsAutoRecommendation
} from '@/features/catalog-records/record-facts'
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
import type { BusinessParseMatch } from '@/domain/part-number/rule-core'
import {
  canonicalManufacturerName,
  inductorDcrWarning,
  type SpecScoreItem
} from '@/domain/part-number'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import {
  partDescription,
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
  return partDescription(decision.fact.entry, decision.fact.source)
}

/** 来源只按 fact.source 映射，不从 PN/厂家/分数推断。 */
export function sourceLabelOf(decision: BusinessDecision, compact = false): string {
  switch (decision.fact.source) {
    case 'catalog-local':
      return mayAuthorizeLocalCatalog(decision.fact)
        ? t('materials.source-verified-catalog')
        : compact
          ? t('materials.source-local-catalog-compact')
          : t('materials.source-local-catalog')
    case 'rule-parsed':
      return t('materials.source-rule-parsed')
    case 'rule-generated':
      return decision.fact.evidence.kind === 'rule-parsed'
        ? t('materials.source-rule-parsed')
        : compact
          ? t('materials.rule-generated')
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
      ? t('materials.excluded-by-preference-business-candidate-display')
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
      return t('materials.core-value')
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
      return t('materials.current-capability')
    case 'rated':
    case 'ratedCurrent':
      return t('materials.rated-current')
    case 'saturation':
    case 'saturationCurrent':
      return t('materials.saturation-current')
    case 'rms':
    case 'rmsCurrent':
      return t('materials.rms-current')
    case 'effectiveCurrentLimit':
      return t('materials.effective-current-limit')
    case 'temperature':
      return t('materials.operating-temperature')
    case 'tcr':
      return t('materials.tcr')
    default:
      return field
  }
}

function statusTextOf(status: 'met' | 'unmet' | 'unknown'): string {
  if (status === 'met') return t('materials.met')
  if (status === 'unmet') return t('materials.unmet')
  return t('materials.unknown')
}

function actualOf(item: SpecScoreItem): string {
  if (item.field === 'tolerance' && item.actual && item.actual !== 'unknown')
    return `±${item.actual.replace(/^±/, '')}`
  return item.actual
}

function shortComparison(item: SpecScoreItem): string {
  const label = fieldLabelOf(item.field)
  const actual = actualOf(item) || t('materials.unknown')
  switch (item.relation) {
    case 'equal':
      return t('materials.exact-match', { label: String(label) })
    case 'satisfied-different':
      return t('materials.satisfied-with-difference-req-actual', {
        label: String(label),
        required: String(item.required),
        value: String(actualOf(item))
      })
    case 'not-satisfied':
      return t('materials.unmet-req-actual', {
        label: String(label),
        required: String(item.required),
        actual: String(actual)
      })
    case 'unknown':
      return t('materials.unknown-business-candidate-display', { label: String(label) })
    default:
      if (item.status === 'unknown')
        return t('materials.unknown-business-candidate-display', { label: String(label) })
      if (item.status === 'unmet')
        return t('materials.unmet-req-actual', {
          label: String(label),
          required: String(item.required),
          actual: String(actual)
        })
      if (item.actual && item.required && item.actual !== item.required)
        return t('materials.met-req-actual', {
          label: String(label),
          required: String(item.required),
          value: String(actualOf(item))
        })
      return t('materials.met-business-candidate-display', { label: String(label) })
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
    : [t('materials.field-comparison-evidence-not-provided')]
  for (const reason of decision.comparison.capabilityReasons) {
    parts.push(
      t('materials.required-business-candidate-display', {
        value: String(fieldLabelOf(reason.field)),
        actual: String(reason.actual),
        required: String(reason.required)
      })
    )
  }
  return parts.join(t('materials.semicolon-separator'))
}

/** C/H/K 只格式化同一次判定快照，不重新比较或评分。 */
export function specMatchSummaryText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match) return t('materials.base-specification-match-not-evaluated-no-comparable-base-specs')
  const fixed = match.basis === 'resistor-fixed-90-v1' || match.basis === 'mlcc-fixed-100-v1'
  if (!fixed) {
    if (decision.fact.entry.category === 'resistor')
      return t('materials.existing-spec-score-legacy-snapshot-not-recalculated-with-fixed-weight')
    return t('materials.base-specification-match-submitted-modeled-base-fields-only')
  }
  const fixedWeight = match.basis === 'resistor-fixed-90-v1' ? 90 : 100
  const missing = missingText()
  return [
    t('materials.combined-score-c-fixed-weight', {
      value: String(scorePercent(match.score)),
      fixedWeight: String(fixedWeight)
    }),
    t('materials.submitted-base-hit-rate-h', {
      missing: String(
        typeof match.submittedScore === 'number' ? scorePercent(match.submittedScore) : missing
      )
    }),
    t('materials.request-coverage-k-business-candidate-display', {
      missing: String(typeof match.coverage === 'number' ? scorePercent(match.coverage) : missing)
    })
  ].join(t('materials.semicolon-separator'))
}

export function specMatchCoverageText(decision: BusinessDecision): string {
  const match = decision.comparison.specMatch
  if (!match || match.breakdown.length === 0)
    return match ? specMatchSummaryText(decision) : t('materials.not-evaluated')
  const label = (item: SpecScoreItem) => fieldLabelOf(item.field)
  const sep = t('materials.list-separator')
  const requested = match.breakdown.filter((item) => item.requested !== false)
  const unspecified = match.breakdown.filter((item) => item.requested === false)
  const parts = [specMatchSummaryText(decision)]
  const met = requested.filter((item) => item.status === 'met')
  const unknown = requested.filter((item) => item.status === 'unknown')
  const unmet = requested.filter((item) => item.status === 'unmet')
  if (met.length)
    parts.push(t('materials.met-fields-summary', { value: String(met.map(label).join(sep)) }))
  if (unspecified.length)
    parts.push(t('materials.unspecified', { value: String(unspecified.map(label).join(sep)) }))
  if (unknown.length)
    parts.push(
      t('materials.unknown-fields-summary', {
        value: String(unknown.map(label).join(sep))
      })
    )
  if (unmet.length)
    parts.push(
      t('materials.unmet-business-candidate-display', { value: String(unmet.map(label).join(sep)) })
    )
  return parts.join(t('materials.semicolon-separator'))
}

export function referenceSummaryOf(decision: BusinessDecision): string {
  const reasons = decision.comparison.capabilityReasons
  if (reasons.length === 0) return ''
  const first = reasons[0]
  const field = fieldLabelOf(first.field)
  const head = t('materials.actual-required', {
    field: String(field),
    actual: String(first.actual),
    required: String(first.required)
  })
  return reasons.length > 1
    ? t('materials.reference-more', { head: String(head), additional: String(reasons.length - 1) })
    : t('materials.ref', { head: String(head) })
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
    unknown: t('materials.unknown'),
    active: t('materials.active'),
    nrnd: t('materials.nrnd'),
    eol: t('materials.eol'),
    obsolete: t('materials.lifecycle-obsolete')
  }
  const lifecycleText = lifecycle
    ? t('materials.lifecycle-status', {
        status: String(
          lifecycle.sourceText || lifecycleMap[lifecycle.status] || t('materials.unknown')
        )
      }) +
      (isDiscontinuedLifecycleStatus(lifecycle.status)
        ? t('materials.lifecycle-discontinued-warning')
        : '')
    : ''
  if (fact.source === 'catalog-local') {
    const authorized = mayAuthorizeLocalCatalog(fact)
    return {
      label: authorized
        ? t('materials.verified-catalog-record')
        : t('materials.source-local-catalog'),
      summary: t(
        'materials.original-snapshot-evidence-is-read-independently-catalog-status-is-not'
      ),
      detail: [
        lifecycleText,
        fact.evidence.ruleConflict
          ? t('materials.conflicts-with-rule-parameters-cannot-be-confirmed-as-verified')
          : ''
      ]
        .filter(Boolean)
        .join(t('materials.semicolon-separator'))
    }
  }
  if (fact.source === 'rule-generated' || fact.source === 'rule-parsed') {
    return {
      label: t('materials.rule-generated-parsed'),
      summary: t('materials.derived-from-current-rules-and-requested-fields-does-not-prove'),
      detail:
        lifecycleText || t('materials.rule-derived-fact-without-a-verified-local-catalog-record')
    }
  }
  if (fact.source === 'manual-unverified') {
    return {
      label: t('materials.source-manual-record'),
      summary: t('materials.manually-entered-does-not-prove-rules-sku-or-verified-eligibility'),
      detail: t('materials.manual-input-fact')
    }
  }
  if (fact.source === 'bundled-unverified') {
    return {
      label: t('materials.source-bundled-reference'),
      summary: t('materials.bundled-or-offline-reference-material-does-not-grant-verified-catalog'),
      detail: t('materials.unsigned-source')
    }
  }
  return {
    label: t('materials.source-history-record'),
    summary: t(
      'materials.historical-exported-record-prior-scores-recommendations-do-not-grant-new'
    ),
    detail: t('materials.historical-record-fact')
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
    { name: t('materials.requested-voltage'), value: `${reference.requestedV}V` },
    {
      name: t('materials.package-mwv'),
      value: reference.mwvV === null ? t('materials.unconfirmed') : `${reference.mwvV}V`
    },
    {
      name: t('materials.reference-result'),
      value:
        reference.status === 'satisfied'
          ? t('materials.package-mwv-satisfied')
          : reference.status === 'unsatisfied'
            ? t('materials.voltage-exceeded')
            : t('materials.voltage-unverified')
    }
  ]
  if (reference.reason)
    rows.push({ name: t('materials.unverified-reason'), value: reference.reason })
  rows.push({ name: t('materials.source'), value: reference.source })
  rows.push({
    name: t('materials.note'),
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
  return {
    partNumber: entry.partNumber || missing,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category) || missing,
    category: categoryText(entry.category) || missing,
    series: entry.series || missing,
    summary: entrySummaryFor(decision) || t('materials.description-unavailable'),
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
    disposition: decision.compatible ? t('materials.compatible') : t('materials.reference'),
    matchedItems: decision.comparison.matchedItems,
    referenceReasons: decision.comparison.capabilityReasons.map((reason) => ({
      field: reason.field,
      actual: reason.actual,
      required: reason.required,
      text: reason.text
    })),
    specs: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    description: entrySummaryFor(decision) || t('materials.description-unavailable'),
    voltageReference: voltageRows(decision),
    specMatchScore: specMatchScoreText(decision),
    specMatchScoreLabel: fixed ? t('materials.combined-score-c') : t('materials.base-spec-match'),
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
      status:
        item.requested === false
          ? t('materials.unspecified-business-candidate-display')
          : statusTextOf(item.status),
      required: item.required,
      actual: item.actual
    })),
    specMatchModel: mayAuthorizeLocalCatalog(decision.fact)
      ? t('materials.score-compares-modeled-base-fields-only-catalog-inclusion-does-not')
      : decision.fact.source === 'rule-generated'
        ? t('materials.score-compares-modeled-base-fields-only-rule-generated-parsed-candidates')
        : t('materials.score-compares-modeled-base-fields-only-source-does-not-hold')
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
    category: categoryText(match.category),
    series: match.series,
    params: match.parameters.map((parameter) => ({
      name: parameter.name,
      value:
        parameter.name === '厂商'
          ? canonicalManufacturerName(parameter.value, match.category)
          : parameter.value,
      ...(parameter.description ? { description: parameter.description } : {})
    })),
    provenance: t('materials.rule-parsed-unverified-sku')
  }
}

export function parsedIdentityFromDecision(decision: BusinessDecision): ParsedIdentityView {
  const entry = decision.fact.entry
  return {
    partNumber: entry.partNumber,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category),
    category: categoryText(entry.category),
    series: entry.series,
    params: Object.entries(entry.specs ?? {}).map(([name, value]) => ({ name, value })),
    provenance: mayAuthorizeLocalCatalog(decision.fact)
      ? t('materials.verified-catalog-identity')
      : sourceLabelOf(decision)
  }
}

export function voltageHintOf(decision: BusinessDecision): string {
  const reference = decision.comparison.voltageReference
  if (!reference) return ''
  if (reference.status === 'satisfied') return t('materials.package-mwv-satisfied')
  if (reference.status === 'unsatisfied') return t('materials.voltage-exceeded')
  return t('materials.voltage-unverified')
}
