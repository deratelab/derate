import { freeze, equal, serializedBytes } from '@/shared/immutable'
/** Pool retention, shared BOM ref-counting, byte accounting, and decode-charge lifecycle for BusinessEngine. */
import {
  BusinessFactIndex,
  evaluateBusinessPool,
  type BusinessFact
} from './part-number/candidate-evaluation'
import type { BusinessParseResult } from '@/domain/part-number/rule-core'
import type { CandidateRequest, PartCategory, SpecScoreField } from '@/domain/part-number'
import {
  buildCandidateDisplayIndex,
  readCandidateDisplayPage,
  type PreferenceCapture,
  type AutomaticChoice,
  type CandidateGroupOffsets,
  type CandidateGroupKey
} from './candidate-display'
import { catalogAssociationKey } from '@/features/materials/catalog-association'
import type { BusinessRun, BusinessRunView } from './engine'

export const BUSINESS_POOL_BUDGET = Object.freeze({
  bytes: 64 * 1024 * 1024,
  candidates: 250_000,
  active: 64,
  decodeBytes: 1024 * 1024,
  decodeReservation: 64 * 1024
})

export type EvaluatedPool = ReturnType<typeof evaluateBusinessPool>

export interface RetainedRunContext {
  readonly run: BusinessRun
  readonly request: CandidateRequest
  readonly mode: 'identity' | 'spec' | 'text'
  readonly blocked: boolean
  readonly explicitlySubmittedFields: ReadonlySet<SpecScoreField>
  readonly automaticSourceIdentity?: string | null
  readonly parses: Map<string, BusinessParseResult>
}

export interface DetailContext {
  readonly run: BusinessRun
  readonly rules: readonly BusinessFact[]
}

interface SharedBomResult {
  readonly inputs: readonly unknown[]
  readonly pool: EvaluatedPool
  readonly view: BusinessRunView
  readonly mode: 'identity' | 'spec' | 'text'
  readonly explicitlySubmittedFields: readonly SpecScoreField[]
  readonly rules: readonly BusinessFact[]
  readonly payloadBytes: number
  readonly candidates: number
  refs: number
}

export class CatalogFactIndex extends BusinessFactIndex {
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

export class EnginePoolStore {
  private readonly sharedBomResults = new WeakMap<
    BusinessRun['facts'],
    Map<string, SharedBomResult>
  >()
  private readonly displayIndexes = new Map<
    string,
    { signature: readonly unknown[]; index: ReadonlyMap<CandidateGroupKey, readonly number[]> }
  >()
  private readonly decodeCharges = new WeakMap<Map<string, BusinessParseResult>, number>()
  private readonly decodeErrors = new WeakMap<
    Map<string, BusinessParseResult>,
    Map<string, Error>
  >()
  private readonly factIndexes = new WeakMap<BusinessRun['facts'], CatalogFactIndex>()
  private readonly retainedContexts = new WeakMap<
    BusinessRun['facts'],
    { bytes: number; refs: number }
  >()
  private readonly retained = new Map<
    string,
    {
      bytes: number
      candidates: number
      pool: EvaluatedPool
      details: DetailContext
      context?: RetainedRunContext
      sharedKey?: string
      automaticChoices?: {
        capture: PreferenceCapture
        bytes: number
        verified?: AutomaticChoice
        draft?: AutomaticChoice
      }
    }
  >()
  private readonly active = new Set<string>()

  constructor(private readonly limits: typeof BUSINESS_POOL_BUDGET = BUSINESS_POOL_BUDGET) {}

  factIndex(facts: BusinessRun['facts']): CatalogFactIndex {
    let index = this.factIndexes.get(facts)
    if (!index) {
      index = new CatalogFactIndex(facts)
      this.factIndexes.set(facts, index)
    }
    return index
  }

  // Admission is per row. Charge a shared payload once and refund it on the last release,
  // without scanning every retained row for each new admission.
  private readonly usage = { bytes: 0, candidates: 0 }

  get poolUsage() {
    return { ...this.usage }
  }

  private releaseDecodes(cache: Map<string, BusinessParseResult>) {
    this.usage.bytes -= this.decodeCharges.get(cache) ?? 0
    this.decodeCharges.delete(cache)
  }

  beginRun(id: string): Map<string, BusinessParseResult> {
    if (!id || this.retained.has(id) || this.active.has(id))
      throw new Error('pool-identity-conflict')
    if (this.active.size >= this.limits.active) throw new Error('business-active-limit')
    this.active.add(id)
    const parses = new Map<string, BusinessParseResult>()
    this.decodeCharges.set(parses, 0)
    return parses
  }

  endRun(id: string, parses: Map<string, BusinessParseResult>): void {
    this.active.delete(id)
    if (!this.retained.get(id)?.context) this.releaseDecodes(parses)
  }

  decodeWithBudget(
    cache: Map<string, BusinessParseResult>,
    partNumber: string,
    parseFn: (input: { kind: 'parse'; partNumber: string }) => BusinessParseResult
  ): BusinessParseResult {
    let result = cache.get(partNumber)
    if (!result) {
      const error = this.decodeErrors.get(cache)?.get(partNumber)
      if (error) throw error
      const bytes = this.decodeCharges.get(cache) ?? 0
      if (
        bytes + this.limits.decodeReservation > this.limits.decodeBytes ||
        this.usage.bytes + this.limits.decodeReservation > this.limits.bytes
      )
        throw new Error('business-decode-budget-exceeded')
      result = parseFn({ kind: 'parse', partNumber })
      const charge = serializedBytes([partNumber, result], new WeakMap()) + 64
      if (charge > this.limits.decodeReservation) {
        const errors = this.decodeErrors.get(cache) ?? new Map<string, Error>()
        const sizeError = new Error('business-decode-result-too-large')
        errors.set(partNumber, sizeError)
        this.decodeErrors.set(cache, errors)
        this.usage.bytes += 256
        this.decodeCharges.set(cache, bytes + 256)
        throw sizeError
      }
      cache.set(partNumber, result)
      this.usage.bytes += charge
      this.decodeCharges.set(cache, bytes + charge)
    }
    return result
  }

  bomReuseKey(run: BusinessRun): string | undefined {
    if (!run.reuseScope || run.input.kind !== 'bom' || run.input.input.context !== 'FULL_BOM_ROW')
      return undefined
    // Share exact text only. Structured source fields and their location evidence are not canonicalized.
    // The containing WeakMap keys by Worker fact-snapshot identity, not content similarity.
    return run.reuseScope.length + ':' + run.reuseScope + run.input.input.text
  }

  // Each store belongs to one immutable rule registry. Check other inputs before sharing.
  private reuseInputs(run: BusinessRun) {
    return [run.input, run.budgetMs, run.policy, run.preferredManufacturers, run.catalogRules]
  }

  reuseSharedBom(
    run: BusinessRun,
    sharedKey: string,
    parses: Map<string, BusinessParseResult>,
    signal: { aborted: boolean }
  ): BusinessRunView | undefined {
    const existing = this.sharedBomResults.get(run.facts)?.get(sharedKey)
    if (!existing?.view.request || !equal(existing.inputs, this.reuseInputs(run))) return undefined
    if (signal.aborted) throw new Error('cancelled')
    this.retain(run.id, existing.pool, run, [], sharedKey)
    this.setContext(run.id, {
      run,
      parses,
      request: existing.view.request,
      mode: existing.mode,
      blocked: false,
      explicitlySubmittedFields: new Set(existing.explicitlySubmittedFields),
      automaticSourceIdentity: existing.view.inputEvidence.automaticSourceIdentity as
        | string
        | null
        | undefined
    })
    return { ...existing.view, id: run.id }
  }

  hasSharedBom(facts: BusinessRun['facts'], sharedKey: string): boolean {
    return Boolean(this.sharedBomResults.get(facts)?.has(sharedKey))
  }

  retain(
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
      payloadBytes +=
        relatedRules.length * 64 +
        measure(relatedRules.filter((fact) => !pooledIds.has(fact.identity)))
      candidates = pool.availableCount + pool.opaqueCount
      payloadBytes += candidates * 64
      if (sharedKey) payloadBytes += measure(sharedKey)
    }
    const bytes = rowBytes + payloadBytes
    const usage = this.usage
    if (
      usage.bytes + contextBytes + bytes > this.limits.bytes ||
      usage.candidates + candidates > this.limits.candidates
    )
      throw new Error('business-pool-budget-exceeded')
    usage.bytes += contextBytes + (sharedKey ? rowBytes : bytes)
    if (!sharedKey) usage.candidates += candidates
    this.retained.set(id, {
      bytes: sharedKey ? rowBytes : bytes,
      candidates: sharedKey ? 0 : candidates,
      pool,
      details: { run, rules: relatedRules },
      sharedKey
    })
    if (context) context.refs++
    else
      this.retainedContexts.set(run.facts, {
        bytes: contextBytes,
        refs: 1
      })
    if (result) result.refs++
    return { payloadBytes, candidates, rules: relatedRules }
  }

  setContext(id: string, context: RetainedRunContext): void {
    const item = this.retained.get(id)
    if (!item) throw new Error('pool-not-found')
    item.context = context
  }

  getContext(id: string): RetainedRunContext | undefined {
    return this.retained.get(id)?.context
  }

  getPool(id: string): EvaluatedPool | undefined {
    return this.retained.get(id)?.pool
  }

  /** A retained run owns at most one immutable preference capture and two permission-specific judgments. */
  automaticChoice(
    id: string,
    captured: PreferenceCapture,
    allowDraft: boolean,
    evaluate: () => AutomaticChoice
  ): AutomaticChoice {
    const retained = this.retained.get(id)
    const previous = retained?.automaticChoices
    const sameCapture = previous && equal(previous.capture, captured)
    const key = allowDraft ? 'draft' : 'verified'
    const cached = sameCapture ? previous[key] : undefined
    if (cached) return cached

    const choice = evaluate()
    if (
      !retained ||
      (choice.judgment.state === 'pending' &&
        ['unavailable', 'incomplete', 'cancelled'].includes(choice.judgment.reason))
    )
      return choice

    // Store only a reference to the retained winning decision, not another candidate payload.
    // A different capture replaces both slots; never accumulate snapshots across calls.
    const capture = sameCapture ? previous.capture : freeze(structuredClone(captured))
    const updated = {
      ...(sameCapture ? previous : { capture, bytes: 0 }),
      [key]: freeze(choice)
    }
    const bytes =
      serializedBytes(capture, new WeakMap()) +
      (updated.verified ? serializedBytes(updated.verified.judgment, new WeakMap()) + 64 : 0) +
      (updated.draft ? serializedBytes(updated.draft.judgment, new WeakMap()) + 64 : 0)
    const delta = bytes - (previous?.bytes ?? 0)
    if (this.usage.bytes + delta <= this.limits.bytes) {
      retained.automaticChoices = { ...updated, bytes }
      retained.bytes += delta
      this.usage.bytes += delta
    }
    return choice
  }

  getDetailContext(id: string): DetailContext | undefined {
    return this.retained.get(id)?.details
  }

  publishSharedBom(
    facts: BusinessRun['facts'],
    resultKey: string,
    entry: Omit<SharedBomResult, 'refs' | 'inputs'>
  ): void {
    for (let offset = 0; offset < entry.pool.availableCount; offset += 1000)
      for (const decision of entry.pool.page(offset, 1000)) freeze(decision)
    for (let offset = 0; offset < entry.pool.opaqueCount; offset += 1000)
      for (const fact of entry.pool.opaquePage(offset, 1000)) freeze(fact)
    const results = this.sharedBomResults.get(facts) ?? new Map<string, SharedBomResult>()
    results.set(resultKey, {
      ...entry,
      inputs: this.reuseInputs(this.retained.get(entry.view.id)!.details.run),
      view: freeze(entry.view),
      refs: 1
    })
    this.sharedBomResults.set(facts, results)
    this.usage.bytes += entry.payloadBytes
    this.usage.candidates += entry.candidates
  }

  release(id: string): void {
    const retained = this.retained.get(id)
    if (retained) {
      this.usage.bytes -= retained.bytes
      this.usage.candidates -= retained.candidates
      if (retained.context) this.releaseDecodes(retained.context.parses)
      const context = this.retainedContexts.get(retained.details.run.facts)
      if (context && retained.sharedKey) {
        const results = this.sharedBomResults.get(retained.details.run.facts)
        const result = results?.get(retained.sharedKey)
        if (result && --result.refs === 0) {
          results?.delete(retained.sharedKey)
          this.usage.bytes -= result.payloadBytes
          this.usage.candidates -= result.candidates
        }
      }
      if (context && --context.refs === 0) {
        this.usage.bytes -= context.bytes
        this.retainedContexts.delete(retained.details.run.facts)
      }
    }
    this.retained.delete(id)
    this.displayIndexes.delete(id)
  }

  page(id: string, offset: number, limit: number) {
    const pool = this.retained.get(id)?.pool
    if (!pool) throw new Error('pool-not-found')
    return pool.page(offset, limit)
  }

  opaquePage(id: string, offset: number, limit: number) {
    const pool = this.retained.get(id)?.pool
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
    const pool = this.retained.get(id)?.pool
    if (!pool) throw new Error('pool-not-found')
    const signature = [captured, category]
    let cached = this.displayIndexes.get(id)
    if (cached && !equal(cached.signature, signature))
      throw new Error('display-preference-mismatch')
    if (!cached) {
      cached = { signature, index: buildCandidateDisplayIndex(pool, captured, category) }
      this.displayIndexes.set(id, cached)
    }
    return readCandidateDisplayPage(pool, cached.index, offsets, size)
  }
}
