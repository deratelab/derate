/** Unified application computation, hosted by the business Worker. Full pools stay here. */
import {
  understandBusinessForm,
  prepareBusinessText,
  prepareBusinessBom,
  supplementBusinessInput,
  hasSupplementOpportunity,
  type PreparedBusinessInput,
  submittedSpecFields,
  type BusinessFormInput,
  type BusinessBomInput
} from './part-number/input-understanding'
import {
  evaluateBusinessPoolAsync,
  BusinessFactIndex,
  evaluateBusinessPool,
  evaluateBusinessKeywords,
  type BusinessFact,
  type BusinessDecision
} from './part-number/candidate-evaluation'
import {
  generatedBusinessFact,
  parsedBusinessFact,
  parsedBusinessCandidate
} from './part-number/candidate-sources'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core/business-parser'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import type { BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import type { PartCategory, SpecScoreField } from '@/domain/part-number/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import {
  type ManufacturerPolicySnapshot,
  type ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
import { projectResistorParams } from './part-number/categories/resistor/projection'
import { projectMlccParams } from './part-number/categories/mlcc/projection'
import { projectInductorParams } from './part-number/categories/inductor/projection'
import { buildCandidateRequest } from './part-number/field-semantics'
import { readBomDecisionScore } from './part-number/bom-decision'
import type { SpecUnderstanding } from './part-number/spec-understanding-core'
import {
  buildCandidateDisplayIndex,
  readCandidateDisplayPage,
  type PreferenceCapture,
  type CandidateGroupOffsets,
  type CandidateGroupKey
} from './candidate-display'
import {
  localCatalogRuleConflict,
  ruleCatalogKey,
  verifyLocalCatalogFact,
  type LocalCatalogRuleVerification,
  type LocalCatalogRules
} from '@/features/catalog-records/local-catalog-projection'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import { catalogAssociationKey, associationRuleCandidate, type CatalogDetailPage } from '@/features/catalog-records/association'
const understandingEvidence = (value: SpecUnderstanding) => ({
  intent: value.intent,
  categoryEvidence: value.categoryEvidence,
  fieldOrigins: value.fieldOrigins,
  sourcePartNumbers: value.sourcePartNumbers,
  sourceManufacturer: value.sourceManufacturer,
  attributes: value.attributes,
  residualTokens: value.residualTokens
})

function projectParsedParams(
  category: PartCategory,
  parameters: BusinessParseMatch['parameters'],
  exactPartNumber: string
) {
  switch (category) {
    case 'resistor':
      return projectResistorParams(parameters, { exactPartNumber })
    case 'mlcc':
      return projectMlccParams(parameters, { exactPartNumber })
    case 'inductor':
      return projectInductorParams(parameters, { exactPartNumber })
    default: {
      throw new Error(`unsupported-category:${String(category)}`)
    }
  }
}

export type BusinessInput =
  | { readonly kind: 'parse'; readonly partNumber: string; readonly category?: PartCategory }
  | {
      readonly kind: 'manual'
      readonly partNumber: string
      readonly category: PartCategory
      readonly manufacturer: string
    }
  | { readonly kind: 'form'; readonly input: BusinessFormInput }
  | { readonly kind: 'text' | 'smart'; readonly text: string; readonly category?: PartCategory }
  | { readonly kind: 'bom'; readonly input: BusinessBomInput }
export interface BusinessRun {
  readonly id: string
  readonly input: BusinessInput
  readonly facts: readonly BusinessFact[]
  readonly policy: ManufacturerPolicySnapshot
  readonly preferredManufacturers: readonly ManufacturerId[]
  readonly budgetMs: number
  readonly reuseScope?: string
  readonly catalogRules?: LocalCatalogRules
}
export interface BusinessRunView {
  readonly inputEvidence: Readonly<Record<string, unknown>>
  readonly id: string
  readonly request: CandidateRequest | null
  readonly blocked: boolean
  readonly complete: boolean
  readonly totalCount: number | null
  readonly availableCount: number
  readonly opaqueCount: number
  readonly evaluatedCount: number
  readonly diagnostics: readonly unknown[]
  readonly ruleEvidence: readonly BusinessParseResult[]
}
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
/** Account for JSON bytes without allocating serialized pool strings or UTF-8 buffers. */
function serializedBytes(value: unknown, memo: WeakMap<object, number>): number {
  if (typeof value === 'string') {
    let bytes = 2
    for (let i = 0; i < value.length; i++) {
      const char = value.charCodeAt(i)
      if (char === 34 || char === 92 || char === 8 || char === 9 || char === 10 || char === 12 || char === 13) bytes += 2
      else if (char < 32) bytes += 6
      else if (char < 128) bytes++
      else if (char < 2048) bytes += 2
      else if (char >= 0xd800 && char <= 0xdbff && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += char >= 0xd800 && char <= 0xdfff ? 6 : 3
    }
    return bytes
  }
  if (value === null || value === undefined) return 4
  if (typeof value === 'number') return Number.isFinite(value) ? String(value).length : 4
  if (typeof value === 'boolean') return value ? 4 : 5
  if (typeof value !== 'object') throw new Error('business-pool-value-invalid')
  const previous = memo.get(value)
  if (previous !== undefined) return previous
  let bytes = 2
  if (Array.isArray(value)) {
    bytes += Math.max(0, value.length - 1)
    for (const item of value) bytes += serializedBytes(item, memo)
  } else {
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      bytes += serializedBytes(key, memo) + 1 + serializedBytes(item, memo) + Number(count++ > 0)
    }
  }
  memo.set(value, bytes)
  return bytes
}

class CatalogFactIndex extends BusinessFactIndex {
  readonly associations = new Map<string, BusinessFact[]>()
  readonly sizes = new WeakMap<object, number>()
  readonly factBytes: number
  readonly associationBytes: number

  constructor(facts: readonly BusinessFact[]) {
    super(facts)
    let bytes = 0
    for (const fact of facts) {
      if (fact.source !== 'catalog-local') continue
      const key = catalogAssociationKey(fact)
      if (key === null) continue
      const existing = this.associations.get(key)
      if (existing) existing.push(fact)
      else {
        this.associations.set(key, [fact])
        bytes += 96 + key.length * 2
      }
      bytes += 8
    }
    this.associationBytes = bytes
    this.factBytes = serializedBytes(facts, this.sizes)
  }
}
const MAX_FACTS = 50_000
export const BUSINESS_POOL_BUDGET = Object.freeze({ bytes: 64 * 1024 * 1024, candidates: 250_000, active: 64, decodeBytes: 1024 * 1024, decodeReservation: 64 * 1024 })
type EvaluatedPool = ReturnType<typeof evaluateBusinessPool>
interface SharedBomResult {
  readonly pool: EvaluatedPool
  readonly view: BusinessRunView
  readonly mode: 'identity' | 'spec' | 'text'
  readonly explicitlySubmittedFields: readonly SpecScoreField[]
  readonly rules: readonly BusinessFact[]
  readonly payloadBytes: number
  readonly candidates: number
  refs: number
}
function freezeResult<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freezeResult(child)
  }
  return value
}
export class BusinessEngine {
  private readonly sharedBomResults = new WeakMap<BusinessRun['facts'], Map<string, SharedBomResult>>()
  private readonly displayIndexes = new Map<
    string,
    { signature: string; index: ReadonlyMap<CandidateGroupKey, readonly number[]> }
  >()
  private readonly pools = new Map<string, ReturnType<typeof evaluateBusinessPool>>()
  private readonly decodeCharges = new Map<Map<string, BusinessParseResult>, number>()
  private readonly decodeErrors = new WeakMap<Map<string, BusinessParseResult>, Map<string, Error>>()
  private readonly factIndexes = new WeakMap<BusinessRun['facts'], CatalogFactIndex>()
  private factIndex(facts: BusinessRun['facts']): CatalogFactIndex {
    let index = this.factIndexes.get(facts)
    if (!index) {
      index = new CatalogFactIndex(facts)
      this.factIndexes.set(facts, index)
    }
    return index
  }
  private readonly retainedContexts = new Map<BusinessRun['facts'], { bytes: number; refs: number; sharedBytes: number; sharedCandidates: number }>()
  private readonly retained = new Map<string, { bytes: number; candidates: number; facts: BusinessRun['facts']; sharedKey?: string }>()
  get poolUsage() {
    return [...this.retained.values()].reduce((sum, item) => ({ bytes: sum.bytes + item.bytes, candidates: sum.candidates + item.candidates }), { bytes: [...this.retainedContexts.values()].reduce((sum, context) => sum + context.bytes + context.sharedBytes, 0) + [...this.decodeCharges.values()].reduce((sum, bytes) => sum + bytes, 0), candidates: [...this.retainedContexts.values()].reduce((sum, context) => sum + context.sharedCandidates, 0) })
  }
  private readonly detailContexts = new Map<string, { run: BusinessRun; rules: readonly BusinessFact[] }>()
  private bomReuseKey(run: BusinessRun): string | undefined {
    if (!run.reuseScope || run.input.kind !== 'bom' || run.input.input.context !== 'FULL_BOM_ROW')
      return undefined
    // Share exact text only. Structured source fields and their location evidence are not canonicalized.
    // The containing WeakMap keys by Worker fact-snapshot identity, not content similarity.
    return JSON.stringify([
      run.reuseScope, run.input, run.budgetMs, run.policy, run.preferredManufacturers, run.catalogRules,
      this.registry.rules.map((rule) => rule.identity)
    ])
  }
  private retain(
    id: string,
    pool: EvaluatedPool,
    run: BusinessRun,
    rules: readonly BusinessFact[] = [],
    sharedKey?: string
  ): { payloadBytes: number; candidates: number; rules: readonly BusinessFact[] } {
    const index = this.factIndex(run.facts)
    const context = this.retainedContexts.get(run.facts)
    const result = sharedKey ? this.sharedBomResults.get(run.facts)?.get(sharedKey) : undefined
    const contextBytes = context ? 0 : index.factBytes + index.bytes + index.associationBytes
    const measure = (value: unknown) => serializedBytes(value, index.sizes)
    const rowBytes = 1024 + measure([run.input, run.policy, run.preferredManufacturers])
    let payloadBytes = 0
    let candidates = 0
    let relatedRules: readonly BusinessFact[] = result?.rules ?? []
    if (!result) {
      const pooledIds = new Set<string>()
      for (let offset = 0; offset < pool.availableCount; offset += 1000) {
        const page = pool.page(offset, 1000)
        payloadBytes += measure(page)
        for (const decision of page) pooledIds.add(decision.fact.identity)
      }
      for (let offset = 0; offset < pool.opaqueCount; offset += 1000)
        payloadBytes += measure(pool.opaquePage(offset, 1000))
      relatedRules = rules.filter((fact) => {
        const key = catalogAssociationKey(fact)
        return key !== null && index.associations.has(key)
      })
      payloadBytes += relatedRules.length * 64 + measure(relatedRules.filter((fact) => !pooledIds.has(fact.identity)))
      candidates = pool.availableCount + pool.opaqueCount
      payloadBytes += candidates * 64
      if (sharedKey) payloadBytes += measure(sharedKey)
    }
    const bytes = rowBytes + payloadBytes
    const usage = this.poolUsage
    if (usage.bytes + contextBytes + bytes > this.limits.bytes || usage.candidates + candidates > this.limits.candidates)
      throw new Error('business-pool-budget-exceeded')
    this.retained.set(id, { bytes: sharedKey ? rowBytes : bytes, candidates: sharedKey ? 0 : candidates, facts: run.facts, sharedKey })
    if (context) context.refs++
    else this.retainedContexts.set(run.facts, { bytes: contextBytes, refs: 1, sharedBytes: 0, sharedCandidates: 0 })
    this.pools.set(id, pool)
    this.detailContexts.set(id, { run, rules: relatedRules })
    if (result) result.refs++
    return { payloadBytes, candidates, rules: relatedRules }
  }
  private readonly active = new Set<string>()
  private readonly contexts = new Map<
    string,
    {
      run: BusinessRun
      request: CandidateRequest
      mode: 'identity' | 'spec' | 'text'
      blocked: boolean
      explicitlySubmittedFields: ReadonlySet<SpecScoreField>
      parses: Map<string, BusinessParseResult>
    }
  >()
  /** Verify the explicit target against the captured original request, independently of generation pools. */
  verifyTarget(id: string, partNumber: string): BusinessDecision {
    const context = this.contexts.get(id)
    if (!context || !partNumber.trim() || partNumber.length > 512)
      throw new Error('target-context-unavailable')
    if (context.blocked) throw new Error('target-context-blocked')
    const target = partNumber.trim()
    const signed = (this.factIndex(context.run.facts).catalogParts.get(target) ?? [])
      .map(({ fact }) => fact)
      .filter((fact) => fact.entry.category === context.request.category)
    if (signed.length > 1) throw new Error('target-identity-ambiguous')
    const parsed = this.decode(context.parses, target)
    if (parsed?.status === 'matched' && new Set(parsed.matches.map((match) => match.category)).size > 1) throw new Error('target-identity-ambiguous')
    if (parsed?.status === 'matched' && parsed.matches[0]?.category !== context.request.category) throw new Error('target-category-conflict')
    if (parsed?.status === 'ambiguous') throw new Error('target-identity-ambiguous')
    const local = parsed?.status === 'matched'
      ? this.equivalentTargetFacts(parsed.matches).filter((fact) => this.ruleAvailable(context.run, fact))
      : []
    if (local.length > 1) throw new Error('target-identity-ambiguous')
    let facts: readonly BusinessFact[] = signed.length ? signed : local
    if (!facts.length)
      throw new Error(
        parsed?.status === 'rejected' ? 'target-category-conflict' : 'target-rule-unsupported'
      )
    if (signed[0]?.source === 'catalog-local' && parsed?.status === 'matched') {
      const item = signed[0].evidence.localCatalogItem as LocalCatalogItem | undefined
      if (item) {
        const checks = parsed.matches.map((match) =>
          verifyLocalCatalogFact(parsedBusinessCandidate(match), item)
        )
        if (checks.some((check) => check.state === 'conflict'))
          facts = [{ ...signed[0], evidence: { ...signed[0].evidence, ruleConflict: checks } }]
      }
    }
    const pool = evaluateBusinessPool({
      request: context.request,
      mode: context.mode,
      facts,
      policy: context.run.policy,
      preferredManufacturers: context.run.preferredManufacturers,
      enumerationComplete: true,
      explicitlySubmittedFields: context.explicitlySubmittedFields
    })
    const decisions = pool.page(0, 1000)
    if (decisions.length !== 1)
      throw new Error(decisions.length ? 'target-identity-ambiguous' : 'target-request-mismatch')
    return decisions[0]
  }
  private ruleAvailable(run: BusinessRun, fact: BusinessFact): boolean {
    if (!run.catalogRules) return true
    const key = ruleCatalogKey(fact)
    return !key || !run.catalogRules.ownedKeys.includes(key)
  }
  /** Merge evidence patterns only when the complete local rule interpretation is identical. */
  private equivalentTargetFacts(matches: readonly BusinessParseMatch[]): readonly BusinessFact[] {
    const groups = new Map<string, BusinessParseMatch[]>()
    for (const match of matches) {
      const key = JSON.stringify([
        match.ruleId,
        match.ruleVersion,
        match.contentHash,
        match.sourceModule,
        match.category,
        match.manufacturer,
        match.series,
        match.partNumber,
        match.provenance,
        match.skuVerified,
        match.parameters
          .map((parameter) => JSON.stringify([parameter.name, parameter.value]))
          .sort()
      ])
      const group = groups.get(key)
      if (group) group.push(match)
      else groups.set(key, [match])
    }
    return [...groups.values()].map((evidence) => {
      const fact = this.parsedFact(evidence[0])
      return evidence.length === 1
        ? fact
        : {
            ...fact,
            evidence: { ...fact.evidence, matches: Object.freeze([...evidence]) }
          }
    })
  }
  private resolveIdentityLookup(
    registry: RuleRegistry,
    run: BusinessRun,
    options: {
      partNumber: string
      category?: PartCategory
      includeAmbiguousMatches: boolean
      fallbackRequestWhenBlocked: boolean
    }
  ): {
    ruleEvidence: BusinessParseResult[]
    blocked: boolean
    diagnostics: readonly unknown[]
    request: CandidateRequest | null
    parsedFacts: BusinessFact[]
  } {
    const parsed = registry.parse!({
      kind: 'parse',
      partNumber: options.partNumber,
      category: options.category
    })
    let blocked = parsed.status !== 'matched'
    let request: CandidateRequest | null = null
    let parsedFacts: BusinessFact[] = []

    const useParsedMatches = options.includeAmbiguousMatches
      ? parsed.matches.length > 0
      : parsed.status === 'matched'
    if (useParsedMatches) {
      const match = parsed.matches[0]
      const projection = projectParsedParams(match.category, match.parameters, options.partNumber)
      request = buildCandidateRequest(match.category, projection, [])
      parsedFacts = parsed.matches.map((item) => this.parsedFact(item))
    } else {
      const signed = (this.factIndex(run.facts).catalogParts.get(options.partNumber) ?? [])
        .map(({ fact }) => fact)
      if (
        parsed.status === 'unknown' &&
        signed.length === 1 &&
        (!options.category || signed[0].entry.category === options.category)
      ) {
        request = {
          category: signed[0].entry.category,
          exactPartNumber: options.partNumber,
          textTokens: [],
          capability: {}
        }
        blocked = false
      } else if (options.fallbackRequestWhenBlocked && options.category) {
        request = {
          category: options.category,
          exactPartNumber: options.partNumber,
          textTokens: [],
          capability: {}
        }
      }
    }

    return {
      ruleEvidence: [parsed],
      blocked,
      diagnostics: parsed.diagnostics,
      request,
      parsedFacts
    }
  }

  private parsedFact(match: BusinessParseMatch): BusinessFact {
    const fact = parsedBusinessFact(match)
    const capability = this.registry.capabilities.find((item) => item.ruleId === match.ruleId)
    return capability ? { ...fact, entry: { ...fact.entry, series: capability.seriesCode } } : fact
  }
  private decode(cache: Map<string, BusinessParseResult>, partNumber: string, category?: PartCategory): BusinessParseResult | undefined {
    if (!this.registry.parse) return undefined
    let result = cache.get(partNumber)
    if (!result) {
      const error = this.decodeErrors.get(cache)?.get(partNumber)
      if (error) throw error
      const bytes = this.decodeCharges.get(cache) ?? 0
      if (bytes + this.limits.decodeReservation > this.limits.decodeBytes || this.poolUsage.bytes + this.limits.decodeReservation > this.limits.bytes) throw new Error('business-decode-budget-exceeded')
      result = this.registry.parse({ kind: 'parse', partNumber })
      const charge = new TextEncoder().encode(JSON.stringify([partNumber, result])).length + 64
      if (charge > this.limits.decodeReservation) {
        const errors = this.decodeErrors.get(cache) ?? new Map<string, Error>()
        const error = new Error('business-decode-result-too-large')
        errors.set(partNumber, error)
        this.decodeErrors.set(cache, errors)
        this.decodeCharges.set(cache, bytes + 256)
        throw error
      }
      cache.set(partNumber, result)
      this.decodeCharges.set(cache, bytes + charge)
    }
    if (!category) return result
    const matches = result.matches.filter((match) => match.category === category)
    if (matches.length === result.matches.length) return result
    const interpretations = new Set(matches.map((match) => JSON.stringify([match.ruleId, match.category, match.parameters.map((parameter) => [parameter.name, parameter.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))])))
    return { ...result, matches, status: interpretations.size > 1 ? 'ambiguous' : matches.length ? 'matched' : 'rejected', conflictingCategories: [...new Set(result.matches.filter((match) => match.category !== category).map((match) => match.category))], diagnostics: ['category-conflict'] }
  }
  constructor(private readonly registry: RuleRegistry, private readonly limits = BUSINESS_POOL_BUDGET) {}
  release(id: string): void {
    const retained = this.retained.get(id)
    if (retained) {
      const context = this.retainedContexts.get(retained.facts)
      if (context && retained.sharedKey) {
        const results = this.sharedBomResults.get(retained.facts)
        const result = results?.get(retained.sharedKey)
        if (result && --result.refs === 0) {
          results?.delete(retained.sharedKey)
          context.sharedBytes -= result.payloadBytes
          context.sharedCandidates -= result.candidates
        }
      }
      if (context && --context.refs === 0) this.retainedContexts.delete(retained.facts)
    }
    this.retained.delete(id)
    this.displayIndexes.delete(id)
    this.detailContexts.delete(id)
    this.pools.delete(id)
    const context = this.contexts.get(id)
    if (context) this.decodeCharges.delete(context.parses)
    this.contexts.delete(id)
  }
  page(id: string, offset: number, limit: number) {
    const pool = this.pools.get(id)
    if (!pool) throw new Error('pool-not-found')
    return pool.page(offset, limit)
  }
  /** Bounded detail page reads only the accepted run; it never queries current active. */
  catalogDetails(id: string, candidateIdentity: string, offset = 0, limit = 10): CatalogDetailPage {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20)
      throw new Error('catalog-detail-page-invalid')
    const context = this.detailContexts.get(id)
    const pool = this.pools.get(id)
    if (!context || !pool) throw new Error('pool-not-found')
    let candidate: BusinessFact | undefined
    const decisions = new Map<string, BusinessDecision>()
    for (let page = 0; page < pool.availableCount; page += 1000)
      for (const decision of pool.page(page, 1000)) {
        decisions.set(decision.fact.identity, decision)
        if (decision.fact.identity === candidateIdentity) candidate = decision.fact
      }
    if (!candidate) for (let page = 0; page < pool.opaqueCount; page += 1000)
      candidate ??= pool.opaquePage(page, 1000).find((fact) => fact.identity === candidateIdentity)
    if (!candidate) throw new Error('catalog-detail-candidate-unavailable')
    const key = catalogAssociationKey(candidate)
    const rule = candidate.source === 'rule-generated' || candidate.source === 'rule-parsed'
    const isCatalog = candidate.source === 'catalog-local'
    const catalogs = key !== null && (isCatalog || rule)
      ? (this.factIndex(context.run.facts).associations.get(key) ?? [])
      : isCatalog ? [candidate] : []
    const rules = rule ? [candidate] : key === null ? [] : context.rules.filter((fact) => catalogAssociationKey(fact) === key)
    const totalCount = catalogs.length * Math.max(1, rules.length)
    const items: CatalogDetailPage['items'][number][] = []
    // Enumerate only this page, including each complete Catalog identity separately.
    for (let index = offset; index < Math.min(totalCount, offset + limit); index++) {
      const fact = catalogs[Math.floor(index / Math.max(1, rules.length))]
      const other = rules[index % Math.max(1, rules.length)]
      const localCatalogItem = fact.evidence.localCatalogItem as LocalCatalogItem
      const check = other ? verifyLocalCatalogFact(associationRuleCandidate(other), localCatalogItem) : null
      items.push({ runId: id, candidateIdentity, catalogIdentity: fact.identity, localCatalogItem,
        rule: other ? { identity: other.identity, source: other.source, evidence: other.evidence } : null,
        state: fact.parameterSupport === 'opaque' ? 'opaque' : check?.state ?? 'unknown',
        fields: check?.fields ?? [], decision: decisions.get(fact.identity) ?? null })
    }
    return { runId: id, candidateIdentity, offset, totalCount, catalogIdentityCount: catalogs.length, items }
  }
  opaquePage(id: string, offset: number, limit: number) {
    const pool = this.pools.get(id)
    if (!pool) throw new Error('pool-not-found')
    return pool.opaquePage(offset, limit)
  }
  displayPage(
    id: string,
    captured: PreferenceCapture,
    category: PartCategory | null,
    offsets: CandidateGroupOffsets,
    size: number
  ) {
    const pool = this.pools.get(id)
    if (!pool) throw new Error('pool-not-found')
    const signature = JSON.stringify([captured, category])
    let cached = this.displayIndexes.get(id)
    if (cached && cached.signature !== signature) throw new Error('display-preference-mismatch')
    if (!cached) {
      cached = { signature, index: buildCandidateDisplayIndex(pool, captured, category) }
      this.displayIndexes.set(id, cached)
    }
    return readCandidateDisplayPage(pool, cached.index, offsets, size)
  }
  async run(run: BusinessRun, signal: { aborted: boolean }): Promise<BusinessRunView> {
    if (!run.id || this.pools.has(run.id) || this.active.has(run.id))
      throw new Error('pool-identity-conflict')
    if (this.active.size >= this.limits.active) throw new Error('business-active-limit')
    this.active.add(run.id)
    const parses = new Map<string, BusinessParseResult>()
    this.decodeCharges.set(parses, 0)
    try {
      const sharedKey = this.bomReuseKey(run)
      const existing = sharedKey ? this.sharedBomResults.get(run.facts)?.get(sharedKey) : undefined
      if (existing && sharedKey && existing.view.request) {
        if (signal.aborted) throw new Error('cancelled')
        this.retain(run.id, existing.pool, run, [], sharedKey)
        this.contexts.set(run.id, {
          run, parses, request: existing.view.request, mode: existing.mode, blocked: false,
          explicitlySubmittedFields: new Set(existing.explicitlySubmittedFields)
        })
        return { ...existing.view, id: run.id }
      }
      return await this.calculate(run, signal, parses, sharedKey)
    } finally {
      this.active.delete(run.id)
      if (!this.contexts.has(run.id)) this.decodeCharges.delete(parses)
    }
  }
  private async calculate(
    run: BusinessRun,
    signal: { aborted: boolean },
    parses: Map<string, BusinessParseResult>,
    sharedKey?: string
  ): Promise<BusinessRunView> {
    if (
      !Number.isSafeInteger(run.budgetMs) ||
      run.budgetMs < 1 ||
      run.budgetMs > 120_000 ||
      run.facts.length > MAX_FACTS
    )
      throw new Error('business-budget-invalid')
    const deadline = Date.now() + run.budgetMs
    const cancelled = () => {
      if (signal.aborted) throw new Error('cancelled')
    }
    cancelled()
    await turn()
    cancelled()
    let request: CandidateRequest | null = null
    let blocked = false
    let mode: 'identity' | 'spec' | 'text' = 'spec'
    let ruleEvidence: BusinessParseResult[] = []
    let diagnostics: readonly unknown[] = []
    let parsedFacts: BusinessFact[] = []
    let explicitlySubmittedFields: ReadonlySet<SpecScoreField> = new Set()
    const registry: RuleRegistry = { ...this.registry, parse: (input) => this.decode(parses, input.partNumber, input.category)! }
    let prepared: PreparedBusinessInput | undefined
    let supplementAttempted = false
    let supplementation: Readonly<Record<string, unknown>> = { stage: 'initial', requestVersion: 1 }
    const input = run.input
    let inputEvidence: Readonly<Record<string, unknown>> = { kind: input.kind }
    if (input.kind === 'manual') {
      if (
        !input.partNumber.trim() ||
        input.partNumber.length > 512 ||
        !input.manufacturer.trim() ||
        input.manufacturer.length > 256 ||
        !['resistor', 'mlcc', 'inductor'].includes(input.category)
      )
        throw new Error('manual-input-invalid')
      request = {
        category: input.category,
        exactPartNumber: input.partNumber,
        textTokens: [],
        capability: {}
      }
      mode = 'identity'
      parsedFacts = [
        {
          identity: `manual:${run.id}`,
          source: 'manual-unverified',
          parameterSupport: 'supported',
          entry: {
            partNumber: input.partNumber,
            manufacturer: input.manufacturer,
            category: input.category,
            series: '',
            description: '',
            keywords: [],
            specs: {}
          },
          evidence: { kind: 'manual-input', original: input, skuVerified: false }
        }
      ]
      diagnostics = [
        { kind: 'MANUAL_UNVERIFIED', message: '人工记录不证明规则、SKU 或当前可信资格' }
      ]
    } else if (input.kind === 'parse') {
      if (!this.registry.parse) throw new Error('parse-unsupported')
      mode = 'identity'
      const resolved = this.resolveIdentityLookup(registry, run, {
        partNumber: input.partNumber,
        category: input.category,
        includeAmbiguousMatches: true,
        fallbackRequestWhenBlocked: true
      })
      ruleEvidence = resolved.ruleEvidence
      blocked = resolved.blocked
      diagnostics = resolved.diagnostics
      request = resolved.request
      parsedFacts = resolved.parsedFacts
    } else if (input.kind === 'form') {
      const understood = understandBusinessForm(input.input)
      explicitlySubmittedFields = understood.explicitlySubmittedFields
      inputEvidence = understood.source
      request = understood.request
      blocked = request === null || understood.requestErrors.length > 0
      diagnostics = understood.requestErrors
    } else if (input.kind === 'bom') {
      // prepareBusinessBom 始终传入 bomContext，因此 BOM 不进入 IdentityLookupIntent；
      // 仅含 MPN 的 BOM 走后续有界来源补充，手填目标由 verifyTarget 独立核对。
      prepared = prepareBusinessBom(input.input, { facts: run.facts })
      request = prepared.request
      explicitlySubmittedFields = submittedSpecFields(prepared.understanding.fieldOrigins)
      blocked = prepared.blocked
      diagnostics = prepared.understanding.diagnostics
      ruleEvidence = [...prepared.ruleEvidence]
      inputEvidence = {
        ...understandingEvidence(prepared.understanding),
        inputIntent: prepared.intent,
        classification: prepared.classification,
        symbolRoles: prepared.symbolRoles,
        requestVersion: prepared.requestVersion
      }
    } else if (input.kind === 'text' || input.kind === 'smart') {
      prepared = prepareBusinessText(input.text, { facts: run.facts, fixedCategory: input.category })
      if (prepared.intent.kind === 'IdentityLookupIntent') {
        mode = 'identity'
        const target = prepared.intent.targetPartNumber!
        const resolved = this.resolveIdentityLookup(registry, run, {
          partNumber: target,
          category: input.category,
          includeAmbiguousMatches: false,
          fallbackRequestWhenBlocked: false
        })
        ruleEvidence = resolved.ruleEvidence
        blocked = resolved.blocked
        diagnostics = resolved.diagnostics
        request = resolved.request
        parsedFacts = resolved.parsedFacts
        inputEvidence = {
          ...understandingEvidence(prepared.understanding),
          intent: 'PN_ONLY',
          inputIntent: prepared.intent,
          symbolRoles: prepared.symbolRoles
        }
      } else {
        prepared = supplementBusinessInput(prepared, registry)
        request = prepared.request
        explicitlySubmittedFields = submittedSpecFields(prepared.understanding.fieldOrigins)
        blocked = prepared.blocked
        diagnostics = prepared.understanding.diagnostics
        ruleEvidence = [...prepared.ruleEvidence]
        inputEvidence = {
          ...understandingEvidence(prepared.understanding),
          inputIntent: prepared.intent,
          classification: prepared.classification,
          symbolRoles: prepared.symbolRoles,
          requestVersion: prepared.requestVersion
        }
        if (prepared.intent.kind === 'KeywordSearchIntent') {
          mode = 'text'
          blocked = blocked || !input.text.trim()
          if (prepared.intent.category && !blocked)
            request = {
              category: prepared.intent.category,
              textTokens: input.text.trim().split(/\s+/).filter(Boolean),
              capability: {}
            }
        }
      }
    }

    // The Catalog wins as a whole. A display alias never changes its canonical key.
    const owned = run.catalogRules ? new Set(run.catalogRules.ownedKeys) : null
    const localByKey = new Map(run.facts.filter((entry) => entry.source === 'catalog-local')
      .map((entry) => [entry.entry.localCatalog?.partKey, entry]))
    const localConflicts = new Map<string, LocalCatalogRuleVerification[]>()
    const foldedRules = new Map<string, BusinessFact>()
    const ruleAvailable = (fact: BusinessFact) => {
      if (!owned) return true
      const key = ruleCatalogKey(fact)
      if (key && (fact.source === 'rule-generated' || fact.source === 'rule-parsed')) {
        const local = localByKey.get(key)
        if (local) {
          foldedRules.set(fact.identity, fact)
          const item = local.evidence.localCatalogItem as LocalCatalogItem | undefined
          if (item && localCatalogRuleConflict(local, associationRuleCandidate(fact))) {
            const list = localConflicts.get(key) ?? []
            list.push(verifyLocalCatalogFact(associationRuleCandidate(fact), item))
            localConflicts.set(key, list)
          }
        }
      }
      return key === null || !owned.has(key)
    }
    parsedFacts = parsedFacts.filter(ruleAvailable)
    const exact = request?.exactPartNumber?.trim()
    if (exact && run.catalogRules) {
      const blocks = run.catalogRules.tombstones
        .filter(({ partKey }) => partKey.slice(partKey.indexOf(':') + 1) === exact)
      if (blocks.length) diagnostics = [...diagnostics, ...blocks.map((record) => ({
        kind: 'CATALOG_TOMBSTONE', ...record
      }))]
    }
    const index = this.factIndex(run.facts)
    const factCount = run.facts.length + parsedFacts.length
    let complete = true
    const generated: BusinessFact[] = []
    const generatedIds = new Set<string>()
    const derive = async (query: CandidateRequest) => {
      const plans = this.registry.rules.flatMap((rule) =>
        (rule.plan?.(query) ?? []).map((plan) => ({ ...plan, rule }))
      )
      for (const plan of plans) {
        let count = 0
        let total: number | undefined
        const iterator = plan.rule
          .generateChunked(plan.fields, { limit: MAX_FACTS, deadline, signal })
          [Symbol.iterator]()
        while (true) {
          cancelled()
          if (Date.now() >= deadline) {
            complete = false
            break
          }
          const step = iterator.next()
          if (step.done) break
          total = step.value.totalCount ?? total
          for (const candidate of step.value.candidates) {
            count++
            if (factCount + generated.length >= MAX_FACTS) {
              complete = false
              break
            }
            const fieldSources = { ...candidate.fieldSources }
            for (const field of plan.defaults) fieldSources[field] = 'default'
            const fact = generatedBusinessFact(
              {
                ...candidate,
                fieldSources,
                assumptions: [
                  ...candidate.assumptions,
                  ...plan.defaults.map((field) => `现有维度展开缺省：${field}`)
                ]
              },
              plan.rule.identity
            )
            if (ruleAvailable(fact) && !generatedIds.has(fact.identity)) {
              generatedIds.add(fact.identity)
              generated.push(fact)
            }
          }
          await turn()
          if (!complete) break
        }
        if (total !== undefined && count < total) complete = false
        if (!complete) break
      }
    }
    if (request && !blocked && mode === 'spec') await derive(request)
    cancelled()
    if (Date.now() >= deadline) complete = false
    // Signed records keep their own values; a contradictory derivation is visible and ineligible.
    const conflicts = new Map<string, unknown>()
    const projectFacts = () => {
      const byIdentity = new Map<string, BusinessFact[]>()
      for (const other of [...generated, ...parsedFacts]) {
        if (other.source !== 'rule-generated' && other.source !== 'rule-parsed') continue
        const key = catalogAssociationKey(other)
        if (key === null || !index.associations.has(key)) continue
        const existing = byIdentity.get(key)
        if (existing) existing.push(other)
        else byIdentity.set(key, [other])
      }
      const changed = new Map<BusinessFact, BusinessFact>()
      const diagnosticsByIdentity = new Map<string, { position: number; value: unknown }>()
      for (const [key, rules] of byIdentity) {
        for (const fact of index.associations.get(key) ?? []) {
          if (fact.source !== 'catalog-local') continue
          const item = fact.evidence.localCatalogItem as LocalCatalogItem | undefined
          if (!item) continue
          const comparisons = rules.map((other) => verifyLocalCatalogFact(associationRuleCandidate(other), item))
          if (!comparisons.some((value) => value.state === 'conflict')) continue
          diagnosticsByIdentity.set(fact.identity, {
            position: index.positions.get(fact) ?? 0,
            value: { kind: 'RULE_CATALOG_CONFLICT', factIdentity: fact.identity, localCatalogItem: item, comparisons }
          })
          changed.set(fact, { ...fact, evidence: { ...fact.evidence, ruleConflict: comparisons } })
        }
      }
      for (const [partKey, comparisons] of localConflicts) {
        const fact = localByKey.get(partKey)
        if (!fact || diagnosticsByIdentity.has(fact.identity)) continue
        const item = fact.evidence.localCatalogItem as LocalCatalogItem | undefined
        diagnosticsByIdentity.set(fact.identity, {
          position: index.positions.get(fact) ?? 0,
          value: { kind: 'RULE_CATALOG_CONFLICT', factIdentity: fact.identity, localCatalogItem: item, comparisons }
        })
      }
      for (const [identity, { value }] of [...diagnosticsByIdentity].sort((a, b) => a[1].position - b[1].position))
        conflicts.set(identity, value)
      return (fact: BusinessFact) => {
        if (fact.source === 'catalog-local') {
          const folded = localConflicts.get(fact.entry.localCatalog?.partKey ?? '')
          if (folded) return { ...fact, evidence: { ...fact.evidence, ruleConflict: folded } }
          return changed.get(fact) ?? fact
        }
        return fact
      }
    }
    if (
      !request &&
      mode === 'text' &&
      !blocked &&
      (input.kind === 'smart' || input.kind === 'text')
    ) {
      const tokens = input.text.trim().split(/\s+/).filter(Boolean)
      const pool = await evaluateBusinessKeywords(
        {
          facts: run.facts,
          policy: run.policy,
          preferredManufacturers: run.preferredManufacturers,
          enumerationComplete: true,
          textTokens: tokens
        },
        { signal, deadline },
        { index, extras: parsedFacts }
      )
      cancelled()
      this.retain(run.id, pool, run)
      return {
        id: run.id,
        request: null,
        blocked: false,
        complete: pool.complete,
        totalCount: pool.totalCount,
        availableCount: pool.availableCount,
        opaqueCount: pool.opaqueCount,
        evaluatedCount: pool.evaluatedCount,
        diagnostics,
        inputEvidence: { ...inputEvidence, scope: 'existing-three-categories', textTokens: tokens },
        ruleEvidence
      }
    }
    if (!request && input.kind === 'bom' && prepared && prepared.understanding.diagnostics.some((d) => d.kind === 'MISSING_CORE_PARAMETER') && hasSupplementOpportunity(prepared) && !signal.aborted && Date.now() < deadline) {
      supplementAttempted = true
      prepared = supplementBusinessInput(prepared, registry)
      request = prepared.request
      blocked = prepared.blocked
      diagnostics = prepared.understanding.diagnostics
      ruleEvidence = [...prepared.ruleEvidence]
      supplementation = { stage: 'supplemented', trigger: 'missing-core', requestVersion: prepared.requestVersion }
      inputEvidence = { ...inputEvidence, ...understandingEvidence(prepared.understanding), supplementation }
      if (request && !blocked) await derive(request)
    }
    if (!request)
      return {
        id: run.id,
        request: null,
        blocked: true,
        complete: false,
        totalCount: null,
        availableCount: 0,
        opaqueCount: 0,
        evaluatedCount: 0,
        diagnostics,
        inputEvidence,
        ruleEvidence
      }
    let pool = await evaluateBusinessPoolAsync(
      {
        request,
        mode,
        facts: run.facts,
        policy: run.policy,
        preferredManufacturers: run.preferredManufacturers,
        enumerationComplete: complete && !blocked,
        explicitlySubmittedFields
      },
      { signal, deadline },
      { index, extras: [...parsedFacts, ...generated], project: projectFacts() }
    )
    // BOM fallback is a single bounded second phase and uses the full first-stage judgment.
    if (input.kind === 'bom') {
      const first = pool.page(0, 1)[0]
      const score = first?.comparison.specMatch
      const decisionScore = score
        ? readBomDecisionScore({ category: first.fact.entry.category, ...score })
        : null
      const needsFallback =
        (blocked &&
          diagnostics.some(
            (d) =>
              typeof d === 'object' &&
              d !== null &&
              'kind' in d &&
              d.kind === 'MISSING_CORE_PARAMETER'
          )) ||
        Boolean(
          pool.complete && !blocked && decisionScore?.score !== null &&
            decisionScore?.score !== undefined &&
            decisionScore.score < 0.9
        )
      if (!supplementAttempted && needsFallback && prepared && hasSupplementOpportunity(prepared) && !signal.aborted && Date.now() < deadline && complete) {
        supplementAttempted = true
        const before = request
        const supplemented = supplementBusinessInput(prepared, registry)
        ruleEvidence = [...supplemented.ruleEvidence]
        const conflict = supplemented.understanding.diagnostics.filter((d) => d.kind === 'PN_FALLBACK_CONFLICT')
        supplementation = { stage: 'supplemented', trigger: blocked ? 'missing-core' : 'first-score-below-0.9', beforeRequest: before, requestVersion: supplemented.requestVersion, changed: supplemented.requestVersion === 2 }
        if (conflict.length && !blocked) diagnostics = [...diagnostics, ...conflict]
        else if (supplemented.request && JSON.stringify(supplemented.request) !== JSON.stringify(request)) {
          request = supplemented.request
          blocked = supplemented.blocked
          diagnostics = supplemented.understanding.diagnostics
          inputEvidence = { ...inputEvidence, ...understandingEvidence(supplemented.understanding) }
          generated.length = 0
          generatedIds.clear()
          localConflicts.clear()
          foldedRules.clear()
          if (!blocked) await derive(request)
          conflicts.clear()
          pool = await evaluateBusinessPoolAsync({ request, mode, facts: run.facts, policy: run.policy, preferredManufacturers: run.preferredManufacturers, enumerationComplete: complete && !blocked, explicitlySubmittedFields }, { signal, deadline }, { index, extras: [...parsedFacts, ...generated], project: projectFacts() })
        }
      }
      inputEvidence = { ...inputEvidence, supplementation }
    }

    cancelled()
    // Another caller may have completed the key while this run was evaluating.
    // Keep its existing handles and budget intact; charge this already-computed result independently.
    const resultKey = !blocked && pool.complete && sharedKey &&
      !this.sharedBomResults.get(run.facts)?.has(sharedKey) ? sharedKey : undefined
    const charge = this.retain(run.id, pool, run, [...generated, ...parsedFacts, ...foldedRules.values()], resultKey)
    this.contexts.set(run.id, { run, request, mode, blocked, explicitlySubmittedFields, parses })
    const view: BusinessRunView = {
      id: run.id,
      request,
      blocked,
      complete: pool.complete,
      totalCount: pool.totalCount,
      availableCount: pool.availableCount,
      opaqueCount: pool.opaqueCount,
      evaluatedCount: pool.evaluatedCount,
      diagnostics: [...diagnostics, ...conflicts.values()],
      inputEvidence,
      ruleEvidence
    }
    if (resultKey) {
      // Snapshot verified fields remain run-local. Only immutable result data and its budget
      // charge survive until the final published handle releases this exact result.
      for (let offset = 0; offset < pool.availableCount; offset += 1000)
        for (const decision of pool.page(offset, 1000)) freezeResult(decision)
      for (let offset = 0; offset < pool.opaqueCount; offset += 1000)
        for (const fact of pool.opaquePage(offset, 1000)) freezeResult(fact)
      const results = this.sharedBomResults.get(run.facts) ?? new Map<string, SharedBomResult>()
      results.set(resultKey, {
        pool, view: freezeResult(view), mode, explicitlySubmittedFields: [...explicitlySubmittedFields],
        ...charge, refs: 1
      })
      this.sharedBomResults.set(run.facts, results)
      const context = this.retainedContexts.get(run.facts)!
      context.sharedBytes += charge.payloadBytes
      context.sharedCandidates += charge.candidates
    }
    return view
  }
}
