/** Target candidate evaluation: one comparison per fact, explicit sources, full pool before paging. */
import { localCatalogPartKey, trimCatalogMpn } from '@/features/catalog-records/local-catalog'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import {
  candidatePartKey,
  computeCandidateFacts,
  hasCategoryCore,
  inductorSemantics,
  isComparisonCompatible,
  isManufacturerEnabled,
  matchesCoreValue,
  mlccSemantics,
  prepareCandidateValues,
  resolveEntryManufacturerId,
  resolveGiantohmResistorSeries,
  resolveManufacturerId,
  type BusinessFact,
  type CandidateFacts,
  type CandidateRequest,
  type CategoryEvaluation,
  type ManufacturerId,
  type ManufacturerPolicySnapshot,
  type PartCategory,
  type PartDatabaseEntry,
  type PreparedCandidateValues,
  type SpecScoreField
} from '@/domain/part-number'
import { resistorSemantics } from '@/domain/part-number/rule-core'
import { normalizeSize } from '@/shared/units'

import {
  markGroupLeaders,
  specificationKey,
  compareBusinessKeys,
  compareSpecificationKeys
} from './candidate-ranking'

const semantics: Readonly<Partial<Record<PartCategory, CategoryEvaluation>>> = Object.freeze({
  resistor: resistorSemantics,
  mlcc: mlccSemantics,
  inductor: inductorSemantics
})
/** Compare only independently supplied fields, before any source value is used to fill gaps. */
export function compareSubmittedSource(request: CandidateRequest | null, fact: BusinessFact) {
  const definition = semantics[fact.entry.category]
  const comparison =
    request && definition ? computeCandidateFacts(definition, request, fact.entry) : undefined
  const conflicts =
    comparison?.capabilityReasons.filter((reason) => reason.actual !== 'unknown') ?? []
  const voltage = comparison?.voltageReference
  if (voltage?.status === 'unsatisfied' && voltage.mwvV !== null) {
    conflicts.push({
      field: 'voltage',
      actual: String(voltage.mwvV),
      required: String(voltage.requestedV),
      text: 'working voltage exceeds MWV'
    })
  }
  return { comparison, conflicts }
}
export type { BusinessFact } from '@/domain/part-number'
export interface BusinessDecision {
  readonly fact: BusinessFact
  readonly comparison: CandidateFacts
  readonly compatible: boolean
  readonly relevance: 'strong' | 'partial'
  readonly textScore: number
  readonly eligibleForVerifiedSelection: boolean
  readonly automaticApplication: false
}
export interface BusinessEvaluationInput {
  readonly request: CandidateRequest
  readonly mode: 'identity' | 'spec' | 'text'
  /** A resolved rule or manual identity must never select another manufacturer's same-spelling record. */
  readonly identityKey?: string | null
  readonly facts: readonly BusinessFact[]
  readonly policy: ManufacturerPolicySnapshot
  readonly preferredManufacturers: readonly ManufacturerId[]
  readonly enumerationComplete: boolean
  /** Provenance of this submission only; never changes scoring or eligibility. */
  readonly explicitlySubmittedFields?: ReadonlySet<SpecScoreField>
}

function decisionKey(
  decision: BusinessDecision,
  preferred: ReadonlySet<ManufacturerId>,
  exact: ReadonlySet<string>
) {
  const { fact } = decision
  const upperPn = fact.entry.partNumber.toUpperCase()
  const rank = decision.compatible
    ? decision.relevance === 'strong'
      ? exact.has(upperPn)
        ? 0
        : 1
      : 2
    : decision.relevance === 'strong'
      ? 3
      : 4
  const id = fact.entry.localCatalog
    ? (fact.entry.catalogPreferenceId ?? null)
    : (fact.entry.catalogPreferenceId ??
      resolveManufacturerId(fact.entry.manufacturer, fact.entry.category))
  return {
    rank,
    textScore: decision.textScore,
    preferred: id !== null && preferred.has(id) ? 0 : 1,
    upperPn,
    identity: fact.identity
  }
}

function compareKeys(a: ReturnType<typeof decisionKey>, b: ReturnType<typeof decisionKey>): number {
  return (
    a.rank - b.rank ||
    b.textScore - a.textScore ||
    a.preferred - b.preferred ||
    a.upperPn.localeCompare(b.upperPn) ||
    a.identity.localeCompare(b.identity)
  )
}

export function businessDecisionComparator(
  preferredManufacturers: readonly ManufacturerId[],
  partNumberTokens: readonly string[] = []
): (a: BusinessDecision, b: BusinessDecision) => number {
  const preferred = new Set(preferredManufacturers)
  const exact = new Set(partNumberTokens.map((part) => part.toUpperCase()))
  return (a, b) => compareKeys(decisionKey(a, preferred, exact), decisionKey(b, preferred, exact))
}

function reorderGiantohmGrAgSlots<K>(
  ordered: Array<{ decision: BusinessDecision; key: K }>,
  sameTier: (a: K, b: K) => boolean
): void {
  let start = 0
  while (start < ordered.length) {
    const tier = ordered[start].key
    let end = start + 1
    while (end < ordered.length && sameTier(ordered[end].key, tier)) {
      end++
    }
    const slots: number[] = []
    const grItems: (typeof ordered)[number][] = []
    const agItems: (typeof ordered)[number][] = []
    for (let i = start; i < end; i++) {
      const series = resolveGiantohmResistorSeries(ordered[i].decision.fact.entry)
      if (series === 'GR') {
        slots.push(i)
        grItems.push(ordered[i])
      } else if (series === 'AG') {
        slots.push(i)
        agItems.push(ordered[i])
      }
    }
    if (grItems.length > 0 && agItems.length > 0) {
      const reordered = [...grItems, ...agItems]
      for (let i = 0; i < slots.length; i++) ordered[slots[i]] = reordered[i]
    }
    start = end
  }
}

function sortDecisions(
  decisions: BusinessDecision[],
  preferredManufacturers: readonly ManufacturerId[],
  partNumberTokens: readonly string[] = [],
  explicitSeries = false,
  specification?: CandidateRequest
): void {
  if (decisions.length < 2) return
  const preferred = new Set(preferredManufacturers)
  const exact = new Set(partNumberTokens.map((part) => part.toUpperCase()))
  if (specification) {
    const ranked = decisions.map((decision) => ({
      decision,
      key: specificationKey(decision, specification, preferred)
    }))
    markGroupLeaders(ranked, specification)
    ranked.sort((a, b) => compareSpecificationKeys(a.key, b.key))
    if (!explicitSeries) reorderGiantohmGrAgSlots(ranked, (a, b) => compareBusinessKeys(a, b) === 0)
    for (let i = 0; i < ranked.length; i++) decisions[i] = ranked[i].decision
    return
  }
  const ordered = decisions.map((decision) => ({
    decision,
    key: decisionKey(decision, preferred, exact)
  }))
  ordered.sort((a, b) => compareKeys(a.key, b.key))
  if (!explicitSeries)
    reorderGiantohmGrAgSlots(
      ordered,
      (a, b) => a.rank === b.rank && a.textScore === b.textScore && a.preferred === b.preferred
    )
  for (let i = 0; i < ordered.length; i++) decisions[i] = ordered[i].decision
}

function searchableText(entry: PartDatabaseEntry): string {
  return [
    entry.partNumber,
    entry.manufacturer,
    entry.series,
    entry.description,
    ...entry.keywords,
    ...Object.values(entry.specs)
  ]
    .join(' ')
    .toLowerCase()
}

type IndexedFact = { readonly position: number; readonly fact: BusinessFact }
function append<Key>(index: Map<Key, IndexedFact[]>, key: Key, item: IndexedFact): void {
  const existing = index.get(key)
  if (existing) existing.push(item)
  else index.set(key, [item])
}

/** Per immutable catalog snapshot. No request, policy, or trust decisions are retained here. */
export class BusinessFactIndex {
  readonly identities = new Set<string>()
  readonly storedParts: ReadonlySet<string>
  readonly positions = new Map<BusinessFact, number>()
  readonly categories = new Map<PartCategory, IndexedFact[]>()
  readonly catalogParts = new Map<string, IndexedFact[]>()
  private readonly otherParts = new Map<string, IndexedFact[]>()
  private readonly values = new WeakMap<PartDatabaseEntry, PreparedCandidateValues>()
  private readonly manufacturers = new WeakMap<BusinessFact, ManufacturerId | null>()
  private readonly text = new WeakMap<PartDatabaseEntry, string>()
  valid = true
  get bytes(): number {
    return this.indexBytes + this.textBudget
  }
  private indexBytes = 0
  private readonly textBudget: number
  private textBytes = 0

  constructor(readonly facts: readonly BusinessFact[]) {
    const storedParts = new Set<string>()
    this.storedParts = storedParts
    this.textBudget = Math.min(facts.length * 576, 2 * 1024 * 1024)
    for (let position = 0; position < facts.length; position++) {
      const fact = facts[position]
      const item = { position, fact }
      const pn = fact.entry.partNumber
      if (!fact.identity || this.identities.has(fact.identity)) this.valid = false
      this.identities.add(fact.identity)
      this.positions.set(fact, position)
      append(this.categories, fact.entry.category, item)
      if (fact.source === 'catalog-local') {
        append(this.catalogParts, trimCatalogMpn(pn), item)
        const key = businessCandidatePartKey(fact.entry)
        if (!storedParts.has(key)) {
          storedParts.add(key)
          this.indexBytes += 64 + key.length * 2
        }
      } else append(this.otherParts, pn.toUpperCase(), item)
      // Account for the index nodes, keys and preprocessed values in the retained context.
      this.indexBytes += 320 + (pn.length + fact.identity.length) * 2
    }
  }

  matches(request: CandidateRequest): readonly IndexedFact[] {
    const exact = request.exactPartNumber
    if (!exact) return this.categories.get(request.category) ?? []
    return [
      ...(this.catalogParts.get(exact) ?? []),
      ...(this.otherParts.get(exact.toUpperCase()) ?? [])
    ]
      .filter(({ fact }) => fact.entry.category === request.category)
      .sort((a, b) => a.position - b.position)
  }

  candidateValues(entry: PartDatabaseEntry): PreparedCandidateValues {
    let value = this.values.get(entry)
    if (!value) {
      const definition = semantics[entry.category]
      if (!definition) throw new Error('category-parameter-unsupported')
      value = prepareCandidateValues(definition, entry)
      this.values.set(entry, value)
    }
    return value
  }

  manufacturer(fact: BusinessFact): ManufacturerId | null {
    const known = this.manufacturers.get(fact)
    if (known !== undefined) return known
    const id = manufacturerForEligibility(fact)
    this.manufacturers.set(fact, id)
    return id
  }

  searchableText(entry: PartDatabaseEntry): string {
    const existing = this.text.get(entry)
    if (existing !== undefined) return existing
    const value = searchableText(entry)
    // Reuse bounded text; large descriptions still use the original substring semantics.
    const bytes = 64 + value.length * 2
    if (value.length <= 256 && this.textBytes + bytes <= this.textBudget) {
      this.text.set(entry, value)
      this.textBytes += bytes
    }
    return value
  }

  canSkip(extras: readonly BusinessFact[]): boolean {
    if (!this.valid) return false
    const identities = new Set<string>()
    return extras.every(({ identity }) => {
      if (!identity || this.identities.has(identity) || identities.has(identity)) return false
      identities.add(identity)
      return true
    })
  }
}

function businessCandidatePartKey(entry: PartDatabaseEntry): string {
  if (entry.localCatalog) return entry.localCatalog.partKey
  const id = entry.catalogPreferenceId ?? resolveManufacturerId(entry.manufacturer, entry.category)
  if (id) {
    try {
      return localCatalogPartKey(id, entry.partNumber)
    } catch {
      // Synthetic or unstructured part numbers fall back to the display key.
    }
  }
  return candidatePartKey(entry)
}

function manufacturerForEligibility(fact: BusinessFact): ManufacturerId | null {
  const { entry } = fact
  return entry.localCatalog
    ? (entry.catalogPreferenceId ?? null)
    : resolveEntryManufacturerId(entry)
}

function createBusinessEvaluation(input: BusinessEvaluationInput, index?: BusinessFactIndex) {
  const { request } = input
  const definition = semantics[request.category]
  const errors = definition?.requestErrors(request) ?? []
  const missingCore = input.mode === 'spec' && (!definition || !hasCategoryCore(request))
  const decisions: BusinessDecision[] = []
  const opaque: BusinessFact[] = []
  const rejected: Record<string, number> = { hard: 0, policy: 0, text: 0 }
  let evaluatedCount = 0
  const seen = new Set<string>()
  const partPositions = new Map<string, number>()
  const opaqueParts = new Set<string>()
  // Reserve stored records even when a local derivation would pass a different hard filter.
  // Only the exact snapshot owns these reservations. Extras and projections are per request.
  const storedParts =
    index?.facts === input.facts
      ? index.storedParts
      : new Set(
          input.facts
            .filter((fact) => fact.source === 'catalog-local')
            .map((fact) => businessCandidatePartKey(fact.entry))
        )
  const tokens = request.textTokens.map((token) => token.toLowerCase())
  const requestedPackage = normalizeSize(request.package ?? '')
  const accept = (fact: BusinessFact, indexed = false): void => {
    if (errors.length || missingCore) return
    if (!fact.identity || seen.has(fact.identity)) throw new Error('fact-identity-conflict')
    seen.add(fact.identity)
    // Offline oracle/reference facts are not production catalog candidates; preserve their independent evidence.
    const partKey =
      fact.source === 'bundled-unverified'
        ? JSON.stringify(['reference', fact.identity])
        : businessCandidatePartKey(fact.entry)
    if (fact.source !== 'catalog-local' && storedParts.has(partKey)) return
    evaluatedCount += 1
    const entry = fact.entry
    const exact = request.exactPartNumber
    const legacyCase = fact.source !== 'catalog-local'
    const identityMatches =
      !exact ||
      (legacyCase
        ? entry.partNumber.toUpperCase() === exact.toUpperCase()
        : trimCatalogMpn(entry.partNumber) === exact &&
          (input.identityKey === undefined || input.identityKey === partKey))
    if (entry.category !== request.category || !identityMatches) {
      rejected.hard += 1
      return
    }
    if (fact.parameterSupport === 'opaque' || !definition) {
      if (!opaqueParts.has(partKey)) {
        opaqueParts.add(partKey)
        opaque.push(fact)
      }
      return
    }
    const manufacturer =
      indexed && index ? index.manufacturer(fact) : manufacturerForEligibility(fact)
    if (
      (manufacturer === null && fact.source !== 'catalog-local') ||
      (manufacturer !== null && !isManufacturerEnabled(input.policy, entry.category, manufacturer))
    ) {
      rejected.policy += 1
      return
    }
    const prepared = indexed ? index?.candidateValues(entry) : undefined
    if (
      prepared &&
      (!matchesCoreValue(request, prepared.coreValue) ||
        (request.package && (!entry.specs.size || prepared.package !== requestedPackage)))
    ) {
      rejected.hard += 1
      return
    }
    const comparison = computeCandidateFacts(
      definition,
      exact && identityMatches && entry.partNumber !== exact
        ? { ...request, exactPartNumber: entry.partNumber }
        : request,
      entry,
      input.explicitlySubmittedFields,
      prepared
    )
    if (!comparison.hardMatched || !identityMatches) {
      rejected.hard += 1
      return
    }
    let hitCount = 0
    if (tokens.length) {
      const text = indexed && index ? index.searchableText(entry) : searchableText(entry)
      for (const token of tokens) if (text.includes(token)) hitCount++
      if (!hitCount) {
        rejected.text += 1
        return
      }
    }
    const relevance = hitCount === tokens.length ? 'strong' : 'partial'
    const compatible = isComparisonCompatible(comparison)
    const decision = Object.freeze({
      fact,
      comparison,
      compatible,
      relevance,
      textScore: tokens.length ? hitCount / tokens.length : 1,
      eligibleForVerifiedSelection:
        input.enumerationComplete && compatible && mayAuthorizeLocalCatalog(fact),
      automaticApplication: false as const
    })
    const position = partPositions.get(partKey)
    const priority = (source: BusinessFact['source']) =>
      source === 'catalog-local' ? 0 : source === 'bundled-unverified' ? 2 : 1
    if (position === undefined) {
      partPositions.set(partKey, decisions.length)
      decisions.push(decision)
    } else if (priority(fact.source) < priority(decisions[position].fact.source))
      decisions[position] = decision
  }
  const finish = (complete: boolean, sort = true) => {
    if (!complete)
      for (let i = 0; i < decisions.length; i++)
        if (decisions[i].eligibleForVerifiedSelection)
          decisions[i] = Object.freeze({ ...decisions[i], eligibleForVerifiedSelection: false })
    if (sort)
      sortDecisions(
        decisions,
        input.preferredManufacturers,
        request.partNumberTokens,
        Boolean(request.series),
        input.mode === 'spec' ? request : undefined
      )
    return Object.freeze({
      complete: complete && !errors.length && !missingCore,
      totalCount: complete && !errors.length && !missingCore ? decisions.length : null,
      availableCount: decisions.length,
      evaluatedCount,
      rejected: Object.freeze(rejected),
      requestErrors: Object.freeze(errors),
      missingCore,
      opaqueCount: opaque.length,
      opaquePage(offset: number, limit: number): readonly BusinessFact[] {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 1000
        )
          throw new Error('page-invalid')
        return Object.freeze(opaque.slice(offset, offset + limit))
      },
      page(offset: number, limit: number): readonly BusinessDecision[] {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 1000
        )
          throw new Error('page-invalid')
        return Object.freeze(decisions.slice(offset, offset + limit))
      }
    })
  }
  const skipHard = (count: number): void => {
    if (errors.length || missingCore) return
    evaluatedCount += count
    rejected.hard += count
  }
  return { accept, finish, skipHard, decisions, opaque }
}

export function evaluateBusinessPool(input: BusinessEvaluationInput) {
  const evaluation = createBusinessEvaluation(input)
  for (const fact of input.facts) evaluation.accept(fact)
  return evaluation.finish(input.enumerationComplete)
}

type EnumerationControls = { readonly signal: { aborted: boolean }; readonly deadline: number }
const TIME_SLICE_MS = 8

function enumeration(controls: EnumerationControls) {
  let started = performance.now()
  return {
    shouldYield: () => performance.now() - started >= TIME_SLICE_MS,
    async yield() {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      started = performance.now()
    },
    continue() {
      if (controls.signal.aborted) throw new Error('cancelled')
      return Date.now() < controls.deadline
    }
  }
}

type IndexedEvaluation = {
  readonly index: BusinessFactIndex
  readonly extras: readonly BusinessFact[]
  project?(fact: BusinessFact): BusinessFact
}

/** Worker execution shares the same evaluator; elapsed CPU time controls event-loop turns. */
export async function evaluateBusinessPoolAsync(
  input: BusinessEvaluationInput,
  options: EnumerationControls,
  indexed?: IndexedEvaluation
) {
  const evaluation = createBusinessEvaluation(input, indexed?.index)
  const clock = enumeration(options)
  let complete = input.enumerationComplete
  const visit = async (
    select: Iterable<IndexedFact>,
    end: number,
    useIndex: boolean,
    project: (fact: BusinessFact) => BusinessFact
  ) => {
    let cursor = 0
    for (const { position, fact } of select) {
      if (clock.shouldYield()) await clock.yield()
      if (!clock.continue()) return false
      evaluation.skipHard(position - cursor)
      evaluation.accept(project(fact), useIndex)
      cursor = position + 1
    }
    if (!clock.continue()) return false
    evaluation.skipHard(end - cursor)
    return true
  }
  function* entries(facts: readonly BusinessFact[]): Iterable<IndexedFact> {
    for (let position = 0; position < facts.length; position++)
      yield { position, fact: facts[position] }
  }
  const identity = (fact: BusinessFact) => fact
  if (indexed) {
    const { index, extras, project = identity } = indexed
    const canSkip = index.canSkip(extras)
    const base = canSkip ? index.matches(input.request) : entries(index.facts)
    if (
      !(await visit(base, index.facts.length, true, project)) ||
      !(await visit(entries(extras), extras.length, false, identity))
    )
      complete = false
  } else if (!(await visit(entries(input.facts), input.facts.length, false, identity))) {
    complete = false
  }
  return evaluation.finish(complete)
}

/** Smart keyword search retains category order for opaque results and sorts the result only once. */
export async function evaluateBusinessKeywords(
  input: Omit<BusinessEvaluationInput, 'request' | 'mode'> & {
    readonly textTokens: readonly string[]
  },
  options: EnumerationControls,
  indexed?: { readonly index: BusinessFactIndex; readonly extras: readonly BusinessFact[] }
) {
  const base = indexed?.index ?? new BusinessFactIndex(input.facts)
  const extras = indexed ? new BusinessFactIndex(indexed.extras) : undefined
  if (!base.valid || (extras && (!extras.valid || !base.canSkip(extras.facts))))
    throw new Error('fact-identity-conflict')
  const decisions: BusinessDecision[] = []
  const opaque: BusinessFact[] = []
  const clock = enumeration(options)
  let complete = input.enumerationComplete
  let evaluatedCount = 0
  const rejected = { hard: 0, policy: 0, text: 0 }
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    const evaluation = createBusinessEvaluation(
      {
        ...input,
        request: { category, textTokens: [...input.textTokens], capability: {} },
        mode: 'text'
      },
      base
    )
    let exhausted = true
    for (const index of extras ? [base, extras] : [base]) {
      for (const { fact } of index.categories.get(category) ?? []) {
        if (clock.shouldYield()) await clock.yield()
        if (!clock.continue()) {
          exhausted = false
          break
        }
        evaluation.accept(fact, index === indexed?.index)
      }
      if (!exhausted) break
    }
    const result = evaluation.finish(exhausted, false)
    complete &&= result.complete
    evaluatedCount += result.evaluatedCount
    rejected.hard += result.rejected.hard
    rejected.policy += result.rejected.policy
    rejected.text += result.rejected.text
    for (const decision of evaluation.decisions) decisions.push(decision)
    for (const fact of evaluation.opaque) opaque.push(fact)
  }
  if (options.signal.aborted) throw new Error('cancelled')
  if (!complete)
    for (let i = 0; i < decisions.length; i++)
      if (decisions[i].eligibleForVerifiedSelection)
        decisions[i] = Object.freeze({ ...decisions[i], eligibleForVerifiedSelection: false })
  sortDecisions(decisions, input.preferredManufacturers)
  const page = <T>(items: readonly T[], offset: number, limit: number): readonly T[] => {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 1000
    )
      throw new Error('page-invalid')
    return Object.freeze(items.slice(offset, offset + limit))
  }
  return Object.freeze({
    complete,
    totalCount: complete ? decisions.length : null,
    availableCount: decisions.length,
    evaluatedCount,
    rejected: Object.freeze(rejected),
    requestErrors: Object.freeze([]),
    missingCore: false,
    opaqueCount: opaque.length,
    page: (offset: number, limit: number) => page(decisions, offset, limit),
    opaquePage: (offset: number, limit: number) => page(opaque, offset, limit)
  })
}
