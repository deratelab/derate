import { resolveGiantohmResistorSeries } from '@/domain/part-number/rule-core/capabilities'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { PartDatabaseEntry, SpecScoreItem } from '@/domain/part-number/types'
import {
  candidateCurrents,
  resolveEffectiveCurrentLimit
} from '@/domain/part-number/capability-model'
import {
  resolveManufacturerId,
  type ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
import {
  normalizeSize,
  parsePower,
  parseVoltage,
  tolerancePercentOf
} from '@/shared/units/component-units'
import type { BusinessDecision } from './candidate-evaluation'
import { lifecycleAllowsAutoRecommendation } from './catalog-authority'
import { inductorDcrWarning, readInductorDcr } from './categories/inductor/projection'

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
    case 'power':
      return ratedPower(entry) === cap.power
    case 'tolerance': {
      const required = tolerancePercentOf(cap.tolerance ?? '')
      return required === null ? item.required === item.actual : tolerance(entry) === required
    }
    case 'dcr':
      return readInductorDcr(entry) === cap.dcrLimit
    case 'current': {
      const actual = candidateCurrents(entry)
      return (['rated', 'rms', 'saturation', 'effective'] as const).every((key) => {
        const limit = cap.current?.[key]
        return (
          !limit ||
          limit === (key === 'effective' ? resolveEffectiveCurrentLimit(actual) : actual[key])
        )
      })
    }
    default:
      return true
  }
}

export function isExplicitRequirement(item: SpecScoreItem) {
  return item.explicitlySubmitted && item.requested
}

/** Count the recorded outcomes without re-evaluating the request or scoring a historical snapshot. */
export function explicitRequirementCounts(row: BusinessDecision) {
  let required = 0,
    met = 0
  for (const item of row.comparison.specMatch?.breakdown ?? []) {
    if (!isExplicitRequirement(item)) continue
    required++
    if (item.status === 'met') met++
  }
  return { met, required }
}

/** Explicit inputs alone determine fit. The original score and its coverage include source evidence. */
export function explicitFit(row: BusinessDecision, request: CandidateRequest) {
  const score = row.comparison.specMatch
  let required = 0,
    met = 0,
    equal = 0,
    weight = 0,
    matched = 0
  for (const item of score?.breakdown ?? []) {
    if (!isExplicitRequirement(item)) continue
    required++
    weight += item.weight
    if (item.status !== 'met') continue
    met++
    matched += item.weight
    if (equalField(item, row.fact.entry, request)) equal++
  }
  return {
    required,
    met,
    equal,
    different: met - equal,
    fit: weight ? matched / weight : null,
    coverage: score?.coverage ?? null
  }
}

/** Individual qualification only. A complete, permitted pool is required before any write. */
export function automaticAssessment(row: BusinessDecision, request: CandidateRequest) {
  const { fact, comparison } = row
  const source = row.eligibleForVerifiedSelection
    ? 'verified'
    : fact.source === 'rule-generated'
      ? 'draft'
      : 'reference'
  const warning = inductorDcrWarning(fact.entry, fact.evidence.invalidDcr === true)
  const mwv = comparison.voltageReference?.status
  const unmet = comparison.capabilityReasons.find((item) => item.actual !== 'unknown')
  const missing = comparison.capabilityReasons.find((item) => item.actual === 'unknown')
  const reason = unmet
    ? 'unmet'
    : mwv === 'unsatisfied'
      ? 'voltage-exceeded'
      : warning === 'invalid-dcr'
        ? warning
        : warning && request.capability.dcrLimit !== undefined
          ? warning
          : missing
            ? 'missing-evidence'
            : mwv === 'unverified'
              ? 'voltage-unverified'
              : request.category === 'mlcc' && !request.capability.voltage
                ? 'voltage-required'
                : request.coreValue === undefined && !request.coreValueBranches?.length
                  ? 'core-required'
                  : source === 'reference' ||
                      !row.compatible ||
                      !comparison.hardMatched ||
                      fact.parameterSupport !== 'supported' ||
                      fact.evidence.ruleConflict ||
                      !lifecycleAllowsAutoRecommendation(fact.entry)
                    ? 'reference'
                    : null
  const group = !reason ? 0 : reason === 'reference' ? 1 : unmet || mwv === 'unsatisfied' ? 3 : 2
  return {
    source,
    group,
    reason,
    field: unmet?.field ?? missing?.field,
    warning,
    allowed: reason === null
  } as const
}

export function specificationKey(
  row: BusinessDecision,
  request: CandidateRequest,
  preferred: ReadonlySet<ManufacturerId>
) {
  const entry = row.fact.entry
  const maker =
    entry.catalogPreferenceId ??
    (entry.localCatalog ? null : resolveManufacturerId(entry.manufacturer, entry.category))
  const manufacturer = entry.localCatalog?.manufacturerSlug ?? maker ?? entry.manufacturer
  const size = normalizeSize(entry.specs.size ?? '')
  const dielectric = (
    entry.catalogFacts?.dielectric?.code ??
    entry.specs.dielectric ??
    ''
  ).toUpperCase()
  const volts = entry.catalogFacts
    ? Number(entry.catalogFacts.ratedVoltageV)
    : parseVoltage(entry.specs.voltage ?? '')
  const minimum = request.category === 'mlcc' ? request.capability.voltage : undefined
  const preset =
    request.category === 'resistor'
      ? [
          request.package ? 0 : position(resistorPreset.sizes, size),
          request.capability.tolerance ? 0 : position(resistorPreset.tolerance, tolerance(entry))
        ]
      : request.category === 'mlcc'
        ? [
            request.dielectric ? 0 : position(capacitorPreset.dielectric, dielectric),
            minimum ? 0 : position(capacitorPreset.voltage, volts || null)
          ]
        : []
  const fit = explicitFit(row, request)
  const assessment = automaticAssessment(row, request)
  const source = assessment.source === 'verified' ? 0 : assessment.source === 'draft' ? 1 : 2
  const group = assessment.group
  // Mixed specification searches retain keyword strength within the same qualification tier.
  const priority = [
    group,
    ...(request.textTokens.length ? [-row.textScore] : []),
    source,
    Number(!fit.required || fit.equal !== fit.required),
    -fit.equal,
    Number(!maker || !preferred.has(maker)),
    minimum && volts >= minimum ? volts - minimum : 0,
    ...preset
  ]
  const core = row.comparison.specMatch?.breakdown.find((item) => item.field === 'value')?.actual
  const structure = JSON.stringify([entry.category, core, size, dielectric])
  const tier =
    entry.category === 'resistor'
      ? tolerance(entry)
      : entry.category === 'mlcc'
        ? volts || null
        : null
  const candidate = row.fact.evidence.candidate as
    | { fieldSources?: Record<string, string> }
    | undefined
  const defaults = Object.values(candidate?.fieldSources ?? {}).filter(
    (value) => value === 'default'
  ).length
  return {
    priority,
    core,
    structure,
    tier,
    assessment,
    defaults,
    manufacturer,
    mpn: entry.partNumber,
    identity: row.fact.identity,
    best: false
  }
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
  return (
    comparePriority(a, b) ||
    lexical(a.structure, b.structure) ||
    Number(b.best) - Number(a.best) ||
    a.defaults - b.defaults
  )
}
export function compareSpecificationKeys(a: SpecificationKey, b: SpecificationKey) {
  return (
    compareBusinessKeys(a, b) ||
    lexical(a.manufacturer, b.manufacturer) ||
    lexical(a.mpn, b.mpn) ||
    lexical(a.identity, b.identity)
  )
}

type Ranked = { decision: BusinessDecision; key: SpecificationKey }
type Measure = (entry: PartDatabaseEntry) => number | null | undefined

/** Orient every participating dimension toward a maximum, preserving missing evidence. */
function measures(request: CandidateRequest) {
  const fields = new Map<string, Measure>()
  const cap = request.capability
  if (request.category === 'resistor') {
    if (!cap.power) fields.set('power', ratedPower)
    return fields
  }
  if (!cap.tolerance)
    fields.set('tolerance', (entry) => {
      const value = tolerance(entry)
      return value === null ? null : -value
    })
  if (request.category === 'inductor') {
    for (const kind of ['rated', 'saturation', 'rms'] as const)
      if (!cap.current?.[kind]) fields.set(kind, (entry) => candidateCurrents(entry)[kind])
    if (!cap.dcrLimit)
      fields.set('dcr', (entry) => {
        const value = readInductorDcr(entry)
        return value && value > 0 ? -value : null
      })
  }
  return fields
}

type Dimension = { field: string; read: Measure; best?: number; unknown: boolean }
type Group = { members: Ranked[]; dimensions: Dimension[]; winners: Ranked[] }

/** Temporary groups only. Keys belong to this invocation, never to shared decisions. */
export function markGroupLeaders(rows: Ranked[], request: CandidateRequest) {
  const fields = measures(request)
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const id = JSON.stringify([row.key.priority, row.key.structure, row.key.tier])
    let group = groups.get(id)
    if (!group) {
      group = {
        members: [],
        winners: [],
        dimensions: Array.from(fields, ([field, read]) => ({ field, read, unknown: false }))
      }
      groups.set(id, group)
    }
    group.members.push(row)
    for (const dimension of group.dimensions) {
      const value = dimension.read(row.decision.fact.entry)
      if (value == null || !Number.isFinite(value)) dimension.unknown = true
      else if (dimension.best === undefined || value > dimension.best) dimension.best = value
    }
  }
  for (const group of groups.values()) {
    for (const row of group.members) {
      row.key.best = group.dimensions.every(
        (dimension) =>
          dimension.best !== undefined && dimension.read(row.decision.fact.entry) === dimension.best
      )
      if (row.key.best) group.winners.push(row)
    }
  }
  return groups
}

function fixedSpecifications(entry: PartDatabaseEntry, request: CandidateRequest) {
  const cap = request.capability
  const values: (string | number | null | undefined)[] = [normalizeSize(entry.specs.size ?? '')]
  if (entry.category === 'resistor' || cap.tolerance) values.push(tolerance(entry))
  if (entry.category === 'resistor' && cap.power) values.push(ratedPower(entry))
  if (entry.category === 'mlcc')
    values.push(
      (entry.catalogFacts?.dielectric?.code ?? entry.specs.dielectric ?? '').toUpperCase(),
      entry.catalogFacts
        ? Number(entry.catalogFacts.ratedVoltageV) || null
        : parseVoltage(entry.specs.voltage ?? '') || null
    )
  if (entry.category === 'inductor') {
    if (cap.dcrLimit) values.push(readInductorDcr(entry))
    const currents = candidateCurrents(entry)
    for (const kind of ['rated', 'saturation', 'rms'] as const)
      if (cap.current?.[kind]) values.push(currents[kind])
  }
  return values.some((value) => value == null || value === '') ? null : JSON.stringify(values)
}

export type PoolJudgment =
  | { state: 'pending'; reason: string; field?: string }
  | {
      state: 'unique' | 'dominant' | 'equivalent'
      source: 'verified' | 'draft'
      identity: string
      equivalentCount: number
      unresolvedTie?: true
    }

/** Only rows already permitted for this operation enter the comparison. Never resolve tradeoffs by identity. */
export function judgePermitted(
  rows: Iterable<BusinessDecision>,
  request: CandidateRequest,
  preferred: ReadonlySet<ManufacturerId>,
  allowDraft: boolean,
  select?: (row: BusinessDecision) => void
): PoolJudgment {
  let top: Ranked[] = []
  let pending: SpecificationKey | undefined
  const branching = request.coreValue === undefined && (request.coreValueBranches?.length ?? 0) > 1
  let ambiguousCore = false
  for (const decision of rows) {
    const key = specificationKey(decision, request, preferred)
    if (!allowDraft && key.assessment.source === 'draft') continue
    if (!key.assessment.allowed) {
      if (!pending || compareSpecificationKeys(key, pending) < 0) pending = key
      continue
    }
    // A package, manufacturer or source preference cannot resolve a missing unit.
    // Keep scanning even after ambiguity so paging and cancellation are still checked.
    if (
      branching &&
      (!key.core || key.core === 'unknown' || (top.length && top[0].key.core !== key.core))
    )
      ambiguousCore = true
    const order = top.length ? comparePriority(key, top[0].key) : -1
    if (order < 0) top = []
    if (order <= 0) top.push({ decision, key })
  }
  if (ambiguousCore) return { state: 'pending', reason: 'ambiguous-core', field: 'value' }
  if (!top.length)
    return {
      state: 'pending',
      reason: pending?.assessment.reason ?? 'no-candidate',
      field: pending?.assessment.field
    }
  const source = top[0].decision.eligibleForVerifiedSelection ? 'verified' : 'draft'
  if (top.length === 1) {
    select?.(top[0].decision)
    return { state: 'unique', source, identity: top[0].key.identity, equivalentCount: 1 }
  }
  const groups = markGroupLeaders(top, request)
  if (new Set(top.map((row) => row.key.structure)).size !== 1)
    return { state: 'pending', reason: 'incomparable' }
  if (groups.size !== 1) return { state: 'pending', reason: 'tradeoff' }
  const [group] = groups.values()
  const missing = group.dimensions.find((dimension) => dimension.unknown)
  if (missing) return { state: 'pending', reason: 'missing-evidence', field: missing.field }
  const fixed = new Set(
    top.map(({ decision }) => fixedSpecifications(decision.fact.entry, request))
  )
  if (fixed.has(null)) return { state: 'pending', reason: 'missing-evidence' }
  if (fixed.size > 1 || !group.winners.length) return { state: 'pending', reason: 'tradeoff' }
  const fewest = group.winners.reduce((count, row) => Math.min(count, row.key.defaults), Infinity)
  let finalists = group.winners.filter((row) => row.key.defaults === fewest)
  // Only the established GR/AG series preference can break a tie between those two series.
  if (
    !request.series &&
    request.category === 'resistor' &&
    finalists.length > 1 &&
    finalists.every(({ decision }) => resolveGiantohmResistorSeries(decision.fact.entry))
  ) {
    const gr = finalists.filter(
      ({ decision }) => resolveGiantohmResistorSeries(decision.fact.entry) === 'GR'
    )
    if (gr.length) finalists = gr
  }
  const winner = finalists.reduce((a, b) => (compareSpecificationKeys(a.key, b.key) <= 0 ? a : b))
  if (finalists.length === 1) select?.(winner.decision)
  return {
    state: group.winners.length === 1 ? 'dominant' : 'equivalent',
    source,
    identity: winner.key.identity,
    equivalentCount: group.winners.length,
    ...(finalists.length > 1 ? { unresolvedTie: true as const } : {})
  }
}
