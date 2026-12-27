/** Pool retention, shared BOM ref-counting, byte accounting, and decode-charge lifecycle for BusinessEngine. */
import {
  BusinessFactIndex,
  evaluateBusinessPool,
  type BusinessFact
} from './part-number/candidate-evaluation'
import type { BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import type { RuleIdentity } from '@/domain/part-number/rule-core/types'
import type { PartCategory, SpecScoreField } from '@/domain/part-number/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import {
  buildCandidateDisplayIndex,
  readCandidateDisplayPage,
  type PreferenceCapture,
  type CandidateGroupOffsets,
  type CandidateGroupKey
} from './candidate-display'
import { catalogAssociationKey } from '@/features/catalog-records/association'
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
  readonly parses: Map<string, BusinessParseResult>
}

export interface DetailContext {
  readonly run: BusinessRun
  readonly rules: readonly BusinessFact[]
}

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

/** Account for JSON bytes without allocating serialized pool strings or UTF-8 buffers. */
export function serializedBytes(value: unknown, memo: WeakMap<object, number>): number {
  if (typeof value === 'string') {
    let bytes = 2
    for (let i = 0; i < value.length; i++) {
      const char = value.charCodeAt(i)
      if (
        char === 34 ||
        char === 92 ||
        char === 8 ||
        char === 9 ||
        char === 10 ||
        char === 12 ||
        char === 13
      )
        bytes += 2
      else if (char < 32) bytes += 6
      else if (char < 128) bytes++
      else if (char < 2048) bytes += 2
      else if (
        char >= 0xd800 &&
        char <= 0xdbff &&
        value.charCodeAt(i + 1) >= 0xdc00 &&
        value.charCodeAt(i + 1) <= 0xdfff
      ) {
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

export function freezeResult<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freezeResult(child)
  }
  return value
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
    { signature: string; index: ReadonlyMap<CandidateGroupKey, readonly number[]> }
  >()
  private readonly pools = new Map<string, EvaluatedPool>()
  private readonly decodeCharges = new Map<Map<string, BusinessParseResult>, number>()
  private readonly decodeErrors = new WeakMap<
    Map<string, BusinessParseResult>,
    Map<string, Error>
  >()
  private readonly factIndexes = new WeakMap<BusinessRun['facts'], CatalogFactIndex>()
  private readonly retainedContexts = new Map<
    BusinessRun['facts'],
    { bytes: number; refs: number; sharedBytes: number; sharedCandidates: number }
  >()
  private readonly retained = new Map<
    string,
    { bytes: number; candidates: number; facts: BusinessRun['facts']; sharedKey?: string }
  >()
  private readonly detailContexts = new Map<string, DetailContext>()
  private readonly active = new Set<string>()
  private readonly contexts = new Map<string, RetainedRunContext>()

  constructor(private readonly limits: typeof BUSINESS_POOL_BUDGET = BUSINESS_POOL_BUDGET) {}

  factIndex(facts: BusinessRun['facts']): CatalogFactIndex {
    let index = this.factIndexes.get(facts)
    if (!index) {
      index = new CatalogFactIndex(facts)
      this.factIndexes.set(facts, index)
    }
    return index
  }

  get poolUsage(): { bytes: number; candidates: number } {
    return [...this.retained.values()].reduce(
      (sum, item) => ({
        bytes: sum.bytes + item.bytes,
        candidates: sum.candidates + item.candidates
      }),
      {
        bytes:
          [...this.retainedContexts.values()].reduce(
            (sum, context) => sum + context.bytes + context.sharedBytes,
            0
          ) + [...this.decodeCharges.values()].reduce((sum, bytes) => sum + bytes, 0),
        candidates: [...this.retainedContexts.values()].reduce(
          (sum, context) => sum + context.sharedCandidates,
          0
        )
      }
    )
  }

  beginRun(id: string): Map<string, BusinessParseResult> {
    if (!id || this.pools.has(id) || this.active.has(id)) throw new Error('pool-identity-conflict')
    if (this.active.size >= this.limits.active) throw new Error('business-active-limit')
    this.active.add(id)
    const parses = new Map<string, BusinessParseResult>()
    this.decodeCharges.set(parses, 0)
    return parses
  }

  endRun(id: string, parses: Map<string, BusinessParseResult>): void {
    this.active.delete(id)
    if (!this.contexts.has(id)) this.decodeCharges.delete(parses)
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
        this.poolUsage.bytes + this.limits.decodeReservation > this.limits.bytes
      )
        throw new Error('business-decode-budget-exceeded')
      result = parseFn({ kind: 'parse', partNumber })
      const charge = new TextEncoder().encode(JSON.stringify([partNumber, result])).length + 64
      if (charge > this.limits.decodeReservation) {
        const errors = this.decodeErrors.get(cache) ?? new Map<string, Error>()
        const sizeError = new Error('business-decode-result-too-large')
        errors.set(partNumber, sizeError)
        this.decodeErrors.set(cache, errors)
        this.decodeCharges.set(cache, bytes + 256)
        throw sizeError
      }
      cache.set(partNumber, result)
      this.decodeCharges.set(cache, bytes + charge)
    }
    return result
  }

  bomReuseKey(run: BusinessRun, ruleIdentities: readonly RuleIdentity[]): string | undefined {
    if (!run.reuseScope || run.input.kind !== 'bom' || run.input.input.context !== 'FULL_BOM_ROW')
      return undefined
    // Share exact text only. Structured source fields and their location evidence are not canonicalized.
    // The containing WeakMap keys by Worker fact-snapshot identity, not content similarity.
    return JSON.stringify([
      run.reuseScope,
      run.input,
      run.budgetMs,
      run.policy,
      run.preferredManufacturers,
      run.catalogRules,
      ruleIdentities
    ])
  }

  reuseSharedBom(
    run: BusinessRun,
    sharedKey: string,
    parses: Map<string, BusinessParseResult>,
    signal: { aborted: boolean }
  ): BusinessRunView | undefined {
    const existing = this.sharedBomResults.get(run.facts)?.get(sharedKey)
    if (!existing || !existing.view.request) return undefined
    if (signal.aborted) throw new Error('cancelled')
    this.retain(run.id, existing.pool, run, [], sharedKey)
    this.contexts.set(run.id, {
      run,
      parses,
      request: existing.view.request,
      mode: existing.mode,
      blocked: false,
      explicitlySubmittedFields: new Set(existing.explicitlySubmittedFields)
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
    const usage = this.poolUsage
    if (
      usage.bytes + contextBytes + bytes > this.limits.bytes ||
      usage.candidates + candidates > this.limits.candidates
    )
      throw new Error('business-pool-budget-exceeded')
    this.retained.set(id, {
      bytes: sharedKey ? rowBytes : bytes,
      candidates: sharedKey ? 0 : candidates,
      facts: run.facts,
      sharedKey
    })
    if (context) context.refs++
    else
      this.retainedContexts.set(run.facts, {
        bytes: contextBytes,
        refs: 1,
        sharedBytes: 0,
        sharedCandidates: 0
      })
    this.pools.set(id, pool)
    this.detailContexts.set(id, { run, rules: relatedRules })
    if (result) result.refs++
    return { payloadBytes, candidates, rules: relatedRules }
  }

  setContext(id: string, context: RetainedRunContext): void {
    this.contexts.set(id, context)
  }

  getContext(id: string): RetainedRunContext | undefined {
    return this.contexts.get(id)
  }

  getPool(id: string): EvaluatedPool | undefined {
    return this.pools.get(id)
  }

  getDetailContext(id: string): DetailContext | undefined {
    return this.detailContexts.get(id)
  }

  publishSharedBom(
    facts: BusinessRun['facts'],
    resultKey: string,
    entry: Omit<SharedBomResult, 'refs'>
  ): void {
    for (let offset = 0; offset < entry.pool.availableCount; offset += 1000)
      for (const decision of entry.pool.page(offset, 1000)) freezeResult(decision)
    for (let offset = 0; offset < entry.pool.opaqueCount; offset += 1000)
      for (const fact of entry.pool.opaquePage(offset, 1000)) freezeResult(fact)
    const results = this.sharedBomResults.get(facts) ?? new Map<string, SharedBomResult>()
    results.set(resultKey, { ...entry, view: freezeResult(entry.view), refs: 1 })
    this.sharedBomResults.set(facts, results)
    const context = this.retainedContexts.get(facts)!
    context.sharedBytes += entry.payloadBytes
    context.sharedCandidates += entry.candidates
  }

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
}
