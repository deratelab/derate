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
  shiftDecimal,
  inductorDcrWarning,
  type SpecScoreItem
} from '@/domain/part-number'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { parsePower } from '@/shared/units'
import {
  partDescription,
  buildPartSummary,
  formatPowerSummary,
  formatResistanceSummary,
  formatReactiveSummary,
  buildResistorParseDescription,
  missingResistorParseFields,
  isDerivedResistorPowerFact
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

export function engineeringDisplayValue(
  category: BusinessDecision['fact']['entry']['category'],
  field: string,
  raw: string
): string {
  // Only known dimension labels permit bare SI values; never infer units from description text.
  const dimension =
    field === 'value'
      ? category === 'resistor'
        ? 'Ω'
        : category === 'mlcc'
          ? 'F'
          : category === 'inductor'
            ? 'H'
            : ''
      : ['resistance', 'resistanceOhm', 'dcr', 'dcrOhm'].includes(field)
        ? 'Ω'
        : ['capacitance', 'capacitanceF'].includes(field)
          ? 'F'
          : ['inductance', 'inductanceH'].includes(field)
            ? 'H'
            : ''
  if (!dimension) return raw
  const match = /^(-?\d+(?:\.\d+)?)(?:[eE]([+-]?\d+))?\s*([ΩFH])?$/.exec(raw.trim())
  if (match && (!match[3] || match[3] === dimension)) {
    const exponent = Number(match[2] ?? 0)
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100 || match[1].length > 256)
      return raw
    const decimal = shiftDecimal(match[1], exponent)
    return dimension === 'Ω'
      ? formatResistanceSummary(decimal + dimension)
      : formatReactiveSummary(decimal + dimension)
  }
  return dimension === 'Ω' ? formatResistanceSummary(raw) : formatReactiveSummary(raw)
}

function isEqualSpecItem(item: SpecScoreItem): boolean {
  if (item.relation === 'equal') return true
  if (item.relation || item.status !== 'met') return false
  if (item.actual === item.required) return true
  if (item.field === 'tolerance') {
    return item.actual.replace(/^±/, '') === item.required.replace(/^±/, '')
  }
  if (item.field === 'power') {
    const req = parsePower(item.required)
    const act = parsePower(item.actual)
    return req > 0 && act > 0 && Math.abs(req - act) <= 1e-9
  }
  if (item.field === 'current' && (item.actual === '满足' || item.actual === 'met')) {
    return true
  }
  return false
}

function formatCapabilityValue(
  category: BusinessDecision['fact']['entry']['category'],
  field: string,
  value: string
): string {
  if (!value) return value
  if (value === 'unknown') return t('materials.unknown')
  return engineeringDisplayValue(category, field, value)
}

function actualOf(
  item: SpecScoreItem,
  category?: BusinessDecision['fact']['entry']['category']
): string {
  if (item.field === 'tolerance' && item.actual && item.actual !== 'unknown')
    return `±${item.actual.replace(/^±/, '')}`
  if (item.status === 'met' && (item.actual === '满足' || item.actual === 'met'))
    return t('materials.met')
  return category ? engineeringDisplayValue(category, item.field, item.actual) : item.actual
}

function shortComparison(
  item: SpecScoreItem,
  category?: BusinessDecision['fact']['entry']['category']
): string {
  const label = fieldLabelOf(item.field)
  const actual = actualOf(item, category) || t('materials.unknown')
  switch (item.relation) {
    case 'equal':
      return t('materials.exact-match', { label: String(label) })
    case 'satisfied-different':
      return t('materials.satisfied-with-difference-req-actual', {
        label: String(label),
        required: String(
          category ? engineeringDisplayValue(category, item.field, item.required) : item.required
        ),
        value: String(actualOf(item, category))
      })
    case 'not-satisfied':
      return t('materials.unmet-req-actual', {
        label: String(label),
        required: String(
          category ? engineeringDisplayValue(category, item.field, item.required) : item.required
        ),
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
          required: String(
            category ? engineeringDisplayValue(category, item.field, item.required) : item.required
          ),
          actual: String(actual)
        })
      if (!isEqualSpecItem(item) && item.actual && item.required && item.actual !== item.required)
        return t('materials.met-req-actual', {
          label: String(label),
          required: String(
            category ? engineeringDisplayValue(category, item.field, item.required) : item.required
          ),
          value: String(actualOf(item, category))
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

export function candidateRelationRows(decision: BusinessDecision, differencesOnly = false) {
  const category = decision.fact.entry.category
  const rank = (item: SpecScoreItem) =>
    item.relation === 'not-satisfied' || item.status === 'unmet'
      ? 0
      : item.relation === 'unknown' || item.status === 'unknown'
        ? 1
        : isEqualSpecItem(item)
          ? 3
          : 2
  return (decision.comparison.specMatch?.breakdown ?? [])
    .filter(isExplicitRequirement)
    .filter((item) => !differencesOnly || rank(item) !== 3)
    .sort((a, b) => rank(a) - rank(b))
    .map((item) => ({
      field: fieldLabelOf(item.field),
      required: engineeringDisplayValue(category, item.field, item.required) || missingText(),
      actual: actualOf(item, category) || missingText(),
      text: shortComparison(item, category),
      tone: rank(item) === 0 ? 'danger' : rank(item) === 1 ? 'warning' : 'normal'
    }))
}

export function specMatchTooltipText(decision: BusinessDecision): string {
  const category = decision.fact.entry.category
  const fields = (decision.comparison.specMatch?.breakdown ?? []).filter(isExplicitRequirement)
  const parts = fields.length
    ? fields.map((item) => shortComparison(item, category))
    : [t('materials.field-comparison-evidence-not-provided')]
  for (const reason of decision.comparison.capabilityReasons) {
    parts.push(
      t('materials.required-business-candidate-display', {
        value: String(fieldLabelOf(reason.field)),
        actual: String(formatCapabilityValue(category, reason.field, reason.actual)),
        required: String(formatCapabilityValue(category, reason.field, reason.required))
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
  const category = decision.fact.entry.category
  const first = reasons[0]
  const field = fieldLabelOf(first.field)
  const head = t('materials.actual-required', {
    field: String(field),
    actual: String(formatCapabilityValue(category, first.field, first.actual)),
    required: String(formatCapabilityValue(category, first.field, first.required))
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
  powerReferenceNote: string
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

const RAW_SPEC_CANONICAL_PAIR: Readonly<Record<string, string>> = {
  resistanceOhm: 'resistance',
  capacitanceF: 'capacitance',
  inductanceH: 'inductance',
  tolerancePercent: 'tolerance',
  ratedPowerW: 'power',
  ratedVoltageV: 'voltage',
  dcrOhm: 'dcr',
  ratedCurrentA: 'ratedCurrent',
  saturationCurrentA: 'saturationCurrent',
  rmsCurrentA: 'rmsCurrent'
}

function specRowLabel(name: string, derivedResistorPower: boolean): string {
  switch (name) {
    case 'size':
      return t('materials.package')
    case 'resistance':
    case 'resistanceOhm':
      return t('materials.resistance')
    case 'capacitance':
    case 'capacitanceF':
      return t('materials.capacitance')
    case 'inductance':
    case 'inductanceH':
      return t('materials.inductance')
    case 'tolerance':
    case 'tolerancePercent':
      return t('materials.tolerance')
    case 'power':
    case 'ratedPowerW':
      return derivedResistorPower ? t('materials.power-package-ref-label') : t('materials.power')
    case 'voltage':
    case 'ratedVoltageV':
      return t('materials.rated-voltage')
    case 'dielectric':
      return t('materials.dielectric')
    case 'dcr':
    case 'dcrOhm':
      return 'DCR'
    case 'ratedCurrent':
    case 'ratedCurrentA':
      return t('materials.rated-current')
    case 'saturationCurrent':
    case 'saturationCurrentA':
      return t('materials.saturation-current')
    case 'rmsCurrent':
    case 'rmsCurrentA':
      return t('materials.rms-current')
    case 'tcr':
    case 'tcrPpmPerC':
      return t('materials.tcr')
    default:
      return name
  }
}

function formatSpecRowValue(
  category: BusinessDecision['fact']['entry']['category'],
  name: string,
  value: string
): string {
  if (name === 'power' || name === 'ratedPowerW') {
    const withUnit =
      name === 'ratedPowerW' && !/W$/i.test(value.trim()) ? `${value.trim()}W` : value
    return formatPowerSummary(withUnit)
  }
  return engineeringDisplayValue(category, name, value)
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
  const summaryText = entrySummaryFor(decision)
  const derivedResistorPower = isDerivedResistorPowerFact(decision.fact)
  const powerReferenceNote =
    derivedResistorPower && entry.specs?.power
      ? t('materials.power-package-reference-note', {
          power: formatPowerSummary(entry.specs.power)
        })
      : ''
  const rawSpecs = entry.specs ?? {}
  const formattedSpecs = Object.entries(rawSpecs)
    .filter(([name]) => {
      const canonical = RAW_SPEC_CANONICAL_PAIR[name]
      return !canonical || rawSpecs[canonical] === undefined
    })
    .map(([name, value]) => ({
      name: specRowLabel(name, derivedResistorPower),
      value: formatSpecRowValue(entry.category, name, value)
    }))
  const isRuleSource =
    decision.fact.source === 'rule-generated' || decision.fact.source === 'rule-parsed'
  const rawOriginalDescription = isRuleSource ? '' : (entry.description ?? '').trim()
  const originalDescription =
    rawOriginalDescription &&
    rawOriginalDescription !== '?' &&
    rawOriginalDescription !== summaryText
      ? rawOriginalDescription
      : ''
  return {
    partNumber: entry.partNumber || missing,
    manufacturer: canonicalManufacturerName(entry.manufacturer, entry.category) || missing,
    category: categoryText(entry.category) || missing,
    series: entry.series || missing,
    summary: summaryText || t('materials.description-unavailable'),
    powerReferenceNote,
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
    matchedItems: decision.comparison.matchedItems.map((text) => {
      const [label, value] = text.split(':', 2)
      const field = (
        { 阻值: 'resistance', 容值: 'capacitance', 感值: 'inductance', DCR: 'dcr' } as Record<
          string,
          string
        >
      )[label]
      return field && value !== undefined
        ? label + ':' + engineeringDisplayValue(entry.category, field, value)
        : text
    }),
    referenceReasons: decision.comparison.capabilityReasons.map((reason) => ({
      field: fieldLabelOf(reason.field),
      actual: formatCapabilityValue(entry.category, reason.field, reason.actual),
      required: formatCapabilityValue(entry.category, reason.field, reason.required),
      text: ''
    })),
    specs: formattedSpecs,
    description: originalDescription,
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
      required: engineeringDisplayValue(entry.category, item.field, item.required),
      actual: actualOf(item, entry.category)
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
  summary?: string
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
    summary: match.category === 'resistor' ? undefined : buildPartSummary(parsed, 'display'),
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
    summary: entrySummaryFor(decision),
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
