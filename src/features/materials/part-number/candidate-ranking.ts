import type { CandidateRequest } from '@/domain/part-number/request'
import type { PartDatabaseEntry, SpecScoreItem } from '@/domain/part-number/types'
import { candidateCurrents, resolveEffectiveCurrentLimit } from '@/domain/part-number/capability-model'
import { resolveManufacturerId, type ManufacturerId } from '@/domain/part-number/manufacturer-policy'
import { normalizeSize, parsePower, parseVoltage, tolerancePercentOf } from '@/shared/units/component-units'
import type { BusinessDecision } from './candidate-evaluation'
import { lifecycleAllowsAutoRecommendation } from './catalog-authority'
import { readInductorDcr } from './categories/inductor/projection'

const resistorPreset = { sizes: ['0402', '0201', '0603'], tolerance: [5, 1] }
const capacitorPreset = { dielectric: ['X5R'], voltage: [6.3, 10, 16, 25, 50] }

function position<T>(values: T[], value: T | null) {
  if (value === null || value === '') return values.length + 1
  const index = values.indexOf(value)
  return index < 0 ? values.length : index
}

export function ratedPower(entry: PartDatabaseEntry) {
  const facts = entry.catalogResistorFacts
  return facts ? Number(facts.ratedPowerW) || null : parsePower(entry.specs.power ?? '') || null
}

export function tolerance(entry: PartDatabaseEntry) {
  const facts = entry.catalogResistorFacts ?? entry.catalogFacts
  if (facts) return facts.tolerancePercent === null ? null : Number(facts.tolerancePercent)
  return tolerancePercentOf(entry.specs.tolerance ?? '')
}

function equalField(item: SpecScoreItem, entry: PartDatabaseEntry, request: CandidateRequest) {
  if (item.relation) return item.relation === 'equal'
  const cap = request.capability
  switch (item.field) {
    case 'power': return ratedPower(entry) === cap.power
    case 'tolerance': {
      const required = tolerancePercentOf(cap.tolerance ?? '')
      return required === null ? item.required === item.actual : tolerance(entry) === required
    }
    case 'dcr': return readInductorDcr(entry) === cap.dcrLimit
    case 'current': {
      const actual = candidateCurrents(entry)
      return (['rated', 'rms', 'saturation', 'effective'] as const).every((key) => {
        const limit = cap.current?.[key]
        return !limit || limit === (key === 'effective' ? resolveEffectiveCurrentLimit(actual) : actual[key])
      })
    }
    default: return true
  }
}

/** Explicit inputs alone determine fit. The original score and its coverage include source evidence. */
export function explicitFit(row: BusinessDecision, request: CandidateRequest) {
  const score = row.comparison.specMatch
  let required = 0, met = 0, equal = 0, weight = 0, matched = 0
  for (const item of score?.breakdown ?? []) {
    if (!item.explicitlySubmitted || !item.requested) continue
    required++
    weight += item.weight
    if (item.status !== 'met') continue
    met++
    matched += item.weight
    if (equalField(item, row.fact.entry, request)) equal++
  }
  return {
    required, met, equal, different: met - equal,
    fit: weight ? matched / weight : null,
    coverage: score?.coverage ?? null
  }
}

/** Individual qualification only. A complete, permitted pool is required before any write. */
export function automaticAssessment(row: BusinessDecision, request: CandidateRequest) {
  const { fact, comparison } = row
  const source = row.eligibleForVerifiedSelection ? 'verified' : fact.source === 'rule-generated' ? 'draft' : 'reference'
  const dcr = fact.entry.catalogInductorFacts?.dcrOhm
  const warning = fact.evidence.invalidDcr ? 'invalid-dcr' : dcr === 0 ? 'zero-dcr' : null
  const mwv = comparison.voltageReference?.status
  const unmet = comparison.capabilityReasons.find((item) => item.actual !== 'unknown')
  const missing = comparison.capabilityReasons.find((item) => item.actual === 'unknown')
  const reason = unmet ? 'unmet' : mwv === 'unsatisfied' ? 'voltage-exceeded' :
    warning === 'invalid-dcr' ? warning :
    warning && request.capability.dcrLimit !== undefined ? warning :
    missing ? 'missing-evidence' : mwv === 'unverified' ? 'voltage-unverified' :
    request.category === 'mlcc' && !request.capability.voltage ? 'voltage-required' :
    request.coreValue === undefined && !request.coreValueBranches?.length ? 'core-required' :
    source === 'reference' || !row.compatible || !comparison.hardMatched || fact.parameterSupport !== 'supported' ||
    fact.evidence.ruleConflict || !lifecycleAllowsAutoRecommendation(fact.entry) ? 'reference' : null
  const group = !reason ? 0 : reason === 'reference' ? 1 : unmet || mwv === 'unsatisfied' ? 3 : 2
  return { source, group, reason, field: unmet?.field ?? missing?.field, warning, allowed: reason === null } as const
}

export function specificationKey(row: BusinessDecision, request: CandidateRequest, preferred: ReadonlySet<ManufacturerId>) {
  const entry = row.fact.entry
  const maker = entry.catalogPreferenceId ?? (entry.localCatalog ? null : resolveManufacturerId(entry.manufacturer, entry.category))
  const manufacturer = entry.localCatalog?.manufacturerSlug ?? maker ?? entry.manufacturer
  const size = normalizeSize(entry.specs.size ?? '')
  const dielectric = (entry.catalogFacts?.dielectric?.code ?? entry.specs.dielectric ?? '').toUpperCase()
  const volts = entry.catalogFacts ? Number(entry.catalogFacts.ratedVoltageV) : parseVoltage(entry.specs.voltage ?? '')
  const minimum = request.category === 'mlcc' ? request.capability.voltage : undefined
  const preset = request.category === 'resistor'
    ? [request.package ? 0 : position(resistorPreset.sizes, size),
        request.capability.tolerance ? 0 : position(resistorPreset.tolerance, tolerance(entry))]
    : request.category === 'mlcc'
      ? [request.dielectric ? 0 : position(capacitorPreset.dielectric, dielectric),
          minimum ? 0 : position(capacitorPreset.voltage, volts || null)]
      : []
  const fit = explicitFit(row, request)
  const assessment = automaticAssessment(row, request)
  const source = assessment.source === 'verified' ? 0 : assessment.source === 'draft' ? 1 : 2
  const group = assessment.group
  const priority = [group, source, Number(!fit.required || fit.equal !== fit.required), -fit.equal,
    Number(!maker || !preferred.has(maker)), minimum && volts >= minimum ? volts - minimum : 0, ...preset]
  const core = row.comparison.specMatch?.breakdown.find((item) => item.field === 'value')?.actual
  const structure = JSON.stringify([entry.category, core, size, dielectric])
  const candidate = row.fact.evidence.candidate as { fieldSources?: Record<string, string> } | undefined
  const defaults = Object.values(candidate?.fieldSources ?? {}).filter((value) => value === 'default').length
  return { priority, structure, defaults, manufacturer, mpn: entry.partNumber, identity: row.fact.identity, best: false }
}

export type SpecificationKey = ReturnType<typeof specificationKey>
export function comparePriority(a: SpecificationKey, b: SpecificationKey) {
  for (let i = 0; i < a.priority.length; i++) {
    const difference = a.priority[i] - b.priority[i]
    if (difference) return difference
  }
  return 0
}
function lexical(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
export function compareBusinessKeys(a: SpecificationKey, b: SpecificationKey) {
  return comparePriority(a, b) || lexical(a.structure, b.structure) || Number(b.best) - Number(a.best) || a.defaults - b.defaults
}
export function compareSpecificationKeys(a: SpecificationKey, b: SpecificationKey) {
  return compareBusinessKeys(a, b) || lexical(a.manufacturer, b.manufacturer) ||
    lexical(a.mpn, b.mpn) || lexical(a.identity, b.identity)
}
