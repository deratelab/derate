/** Unified application computation, hosted by the business Worker. Full pools stay here. */
import type { BusinessFormInput, BusinessBomInput } from './part-number/input-understanding'
import {
  evaluateBusinessPoolAsync,
  evaluateBusinessKeywords,
  type BusinessFact,
  type BusinessDecision
} from './part-number/candidate-evaluation'
import type { BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import type { PartCategory } from '@/domain/part-number/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import type {
  ManufacturerPolicySnapshot,
  ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
import {
  assessCandidatePool,
  type PreferenceCapture,
  type CandidateGroupOffsets
} from './candidate-display'
import {
  ruleCatalogKey,
  type LocalCatalogRules
} from '@/features/catalog-records/local-catalog-projection'
import type { CatalogDetailPage } from '@/features/catalog-records/association'
import { BUSINESS_POOL_BUDGET, EnginePoolStore } from './engine-pool-store'
import {
  filterDecodeByCategory,
  parsedFactWithSeries,
  routeBusinessInput
} from './engine-input-routing'
import {
  MAX_ENGINE_FACTS,
  collectCatalogTombstoneDiagnostics,
  createRuleFoldingSession,
  deriveRuleCandidates,
  readCatalogDetailsPage,
  verifyExplicitTarget
} from './engine-candidate-assembly'

export { BUSINESS_POOL_BUDGET }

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

export class BusinessEngine {
  private readonly store: EnginePoolStore

  constructor(
    private readonly registry: RuleRegistry,
    limits = BUSINESS_POOL_BUDGET
  ) {
    this.store = new EnginePoolStore(limits)
  }

  get poolUsage() {
    return this.store.poolUsage
  }

  private decode(
    cache: Map<string, BusinessParseResult>,
    partNumber: string,
    category?: PartCategory
  ): BusinessParseResult | undefined {
    if (!this.registry.parse) return undefined
    const result = this.store.decodeWithBudget(cache, partNumber, this.registry.parse)
    return filterDecodeByCategory(result, category)
  }

  verifyTarget(id: string, partNumber: string): BusinessDecision {
    const context = this.store.getContext(id)
    if (!context) throw new Error('target-context-unavailable')
    return verifyExplicitTarget(
      context,
      partNumber,
      this.store.factIndex(context.run.facts),
      (value) => this.decode(context.parses, value),
      (match) => parsedFactWithSeries(this.registry, match)
    )
  }

  release(id: string): void {
    this.store.release(id)
  }

  page(id: string, offset: number, limit: number) {
    return this.store.page(id, offset, limit)
  }

  opaquePage(id: string, offset: number, limit: number) {
    return this.store.opaquePage(id, offset, limit)
  }

  automaticChoice(id: string, captured: PreferenceCapture, allowDraft: boolean) {
    let winner: BusinessDecision | undefined
    const judgment = this.assessPool(
      id,
      captured,
      allowDraft ? 'bom-default' : 'verified',
      { aborted: false },
      (row) => {
        winner = row
      }
    )
    return { judgment, winner }
  }

  assessPool(
    id: string,
    captured: PreferenceCapture,
    mode: 'verified' | 'bom-default',
    signal: { readonly aborted: boolean },
    select?: (row: BusinessDecision) => void
  ) {
    const context = this.store.getContext(id)
    const pool = this.store.getPool(id)
    if (!context || !pool || context.mode === 'text' || context.blocked)
      return { state: 'pending', reason: 'unavailable' } as const
    return assessCandidatePool(
      pool,
      context.request,
      context.run.preferredManufacturers,
      captured,
      mode === 'bom-default' && context.run.input.kind === 'bom',
      signal,
      select
    )
  }

  displayPage(
    id: string,
    captured: PreferenceCapture,
    category: PartCategory | null,
    offsets: CandidateGroupOffsets,
    size: number
  ) {
    return this.store.displayPage(id, captured, category, offsets, size)
  }

  /** Bounded detail page reads only the accepted run; it never queries current active. */
  catalogDetails(id: string, candidateIdentity: string, offset = 0, limit = 10): CatalogDetailPage {
    const context = this.store.getDetailContext(id)
    const pool = this.store.getPool(id)
    if (!context || !pool) throw new Error('pool-not-found')
    return readCatalogDetailsPage(
      id,
      candidateIdentity,
      offset,
      limit,
      pool,
      context,
      this.store.factIndex(context.run.facts)
    )
  }

  async run(run: BusinessRun, signal: { aborted: boolean }): Promise<BusinessRunView> {
    const parses = this.store.beginRun(run.id)
    try {
      const sharedKey = this.store.bomReuseKey(
        run,
        this.registry.rules.map((rule) => rule.identity)
      )
      if (sharedKey) {
        const reused = this.store.reuseSharedBom(run, sharedKey, parses, signal)
        if (reused) return reused
      }
      return await this.calculate(run, signal, parses, sharedKey)
    } finally {
      this.store.endRun(run.id, parses)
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
      run.facts.length > MAX_ENGINE_FACTS
    )
      throw new Error('business-budget-invalid')
    const deadline = Date.now() + run.budgetMs
    const cancelled = () => {
      if (signal.aborted) throw new Error('cancelled')
    }
    cancelled()
    await turn()
    cancelled()

    const index = this.store.factIndex(run.facts)
    const runRegistry: RuleRegistry = {
      ...this.registry,
      parse: (parseInput) => this.decode(parses, parseInput.partNumber, parseInput.category)!
    }
    const routed = routeBusinessInput(run, runRegistry, Boolean(this.registry.parse), index, () => {
      cancelled()
      return Date.now() < deadline
    })
    cancelled()
    const {
      request,
      blocked,
      ruleEvidence,
      inputEvidence,
      mode,
      identityPartNumber,
      explicitlySubmittedFields
    } = routed
    let { diagnostics, parsedFacts } = routed

    const folding = createRuleFoldingSession(run, index)
    const identityKey =
      mode === 'identity' && parsedFacts.length ? ruleCatalogKey(parsedFacts[0]) : undefined
    parsedFacts = parsedFacts.filter(folding.ruleAvailable)
    const tombstones = collectCatalogTombstoneDiagnostics({
      input: run.input,
      identityPartNumber,
      request,
      ruleEvidence,
      catalogRules: run.catalogRules
    })
    if (tombstones.length) diagnostics = [...diagnostics, ...tombstones]

    const baseFactCount = run.facts.length + parsedFacts.length
    let complete = true
    const generated: BusinessFact[] = []
    const generatedIds = new Set<string>()
    const derive = async (query: CandidateRequest) => {
      const derivedComplete = await deriveRuleCandidates(this.registry, query, {
        baseFactCount,
        deadline,
        signal,
        ruleAvailable: folding.ruleAvailable,
        generated,
        generatedIds
      })
      if (!derivedComplete) complete = false
    }

    if (request && !blocked && mode === 'spec') await derive(request)
    cancelled()
    if (Date.now() >= deadline) complete = false

    const conflicts = new Map<string, unknown>()
    const input = run.input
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
      this.store.retain(run.id, pool, run)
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

    if (!request || (blocked && input.kind === 'bom'))
      return {
        id: run.id,
        request,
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

    const pool = await evaluateBusinessPoolAsync(
      {
        request,
        mode,
        identityKey,
        facts: run.facts,
        policy: run.policy,
        preferredManufacturers: run.preferredManufacturers,
        enumerationComplete: complete && !blocked,
        explicitlySubmittedFields
      },
      { signal, deadline },
      {
        index,
        extras: [...parsedFacts, ...generated],
        project: folding.projectFacts(generated, parsedFacts, conflicts)
      }
    )

    cancelled()
    // Another caller may have completed the key while this run was evaluating.
    // Keep its existing handles and budget intact; charge this already-computed result independently.
    const resultKey =
      !blocked && pool.complete && sharedKey && !this.store.hasSharedBom(run.facts, sharedKey)
        ? sharedKey
        : undefined
    const charge = this.store.retain(
      run.id,
      pool,
      run,
      [...generated, ...parsedFacts, ...folding.foldedRules.values()],
      resultKey
    )
    this.store.setContext(run.id, {
      run,
      request,
      mode,
      blocked,
      explicitlySubmittedFields,
      parses
    })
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
      this.store.publishSharedBom(run.facts, resultKey, {
        pool,
        view,
        mode,
        explicitlySubmittedFields: [...explicitlySubmittedFields],
        ...charge
      })
    }
    return view
  }
}
