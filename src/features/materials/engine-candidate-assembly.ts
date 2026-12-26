/** Candidate assembly, chunked rule derivation, Catalog folding, conflict projection, and target verification. */
import {
  evaluateBusinessPool,
  type BusinessDecision,
  type BusinessFact
} from './part-number/candidate-evaluation'
import {
  generatedBusinessFact,
  parsedBusinessCandidate
} from './part-number/candidate-sources'
import type { BusinessParseMatch, BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import { resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import { localCatalogPartKey } from '@/features/catalog-records/local-catalog'
import {
  localCatalogRuleConflict,
  ruleCatalogKey,
  verifyLocalCatalogFact,
  type LocalCatalogRuleVerification,
  type LocalCatalogRules
} from '@/features/catalog-records/local-catalog-projection'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import {
  catalogAssociationKey,
  associationRuleCandidate,
  type CatalogDetailPage
} from '@/features/catalog-records/association'
import type { BusinessRun } from './engine'
import type {
  CatalogFactIndex,
  DetailContext,
  EvaluatedPool,
  RetainedRunContext
} from './engine-pool-store'

export const MAX_ENGINE_FACTS = 50_000

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Shared ownership check: any Catalog-owned key (including tombstones) blocks rule candidates. */
export function isRuleAvailableAgainstCatalog(
  catalogRules: LocalCatalogRules | undefined,
  fact: BusinessFact,
  ownedSet?: ReadonlySet<string> | null
): boolean {
  if (!catalogRules) return true
  const key = ruleCatalogKey(fact)
  if (!key) return true
  return ownedSet ? !ownedSet.has(key) : !catalogRules.ownedKeys.includes(key)
}

export interface CatalogTombstoneMatch {
  readonly record: LocalCatalogRules['tombstones'][number]
  readonly manufacturerSlug: string
}

export interface CatalogTombstoneDiagnosticContext {
  readonly input: BusinessRun['input']
  readonly identityPartNumber?: string
  readonly request: CandidateRequest | null
  readonly ruleEvidence: readonly BusinessParseResult[]
  readonly catalogRules: LocalCatalogRules | undefined
  readonly factIndex: CatalogFactIndex
}

function splitCatalogPartKey(partKey: string): { manufacturerSlug: string; mpn: string } | null {
  const colon = partKey.indexOf(':')
  if (colon <= 0) return null
  return {
    manufacturerSlug: partKey.slice(0, colon),
    mpn: partKey.slice(colon + 1)
  }
}

export function normalizeCatalogLookupMpn(partNumber: string | null | undefined): string | null {
  if (!partNumber) return null
  const normalized = partNumber.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
  return normalized || null
}

/** Exact case- and suffix-sensitive tombstone lookup by bare MPN spelling. */
export function findCatalogTombstonesForMpn(
  catalogRules: LocalCatalogRules | undefined,
  partNumber: string | null | undefined
): readonly CatalogTombstoneMatch[] {
  const exact = normalizeCatalogLookupMpn(partNumber)
  if (!exact || !catalogRules || !catalogRules.tombstones.length) return []
  const matches: CatalogTombstoneMatch[] = []
  for (const record of catalogRules.tombstones) {
    const split = splitCatalogPartKey(record.partKey)
    if (split && split.mpn === exact) {
      matches.push({ record, manufacturerSlug: split.manufacturerSlug })
    }
  }
  return matches
}

function exactKeyTombstoneDiagnostics(
  catalogRules: LocalCatalogRules,
  manufacturerSlug: string,
  exactMpn: string
): readonly unknown[] {
  let expectedKey: string
  try {
    expectedKey = localCatalogPartKey(manufacturerSlug, exactMpn)
  } catch {
    return []
  }
  return catalogRules.tombstones
    .filter((record) => record.partKey === expectedKey)
    .map((record) => ({
      kind: 'CATALOG_TOMBSTONE',
      ...record,
      manufacturerSlug
    }))
}

export function collectCatalogTombstoneDiagnostics(
  context: CatalogTombstoneDiagnosticContext
): readonly unknown[] {
  const { input, identityPartNumber, request, ruleEvidence, catalogRules, factIndex } = context
  if (!catalogRules || !catalogRules.tombstones.length) return []

  const rawExact = request?.exactPartNumber ?? identityPartNumber
  const exact = normalizeCatalogLookupMpn(rawExact)
  if (!exact) return []

  if (input.kind === 'manual') {
    const manufacturerId = resolveManufacturerId(input.manufacturer, input.category)
    if (!manufacturerId) return []
    return exactKeyTombstoneDiagnostics(catalogRules, manufacturerId, exact)
  }

  if (ruleEvidence.length === 1) {
    const parsed = ruleEvidence[0]
    if (parsed.matches.length > 0) {
      const resolvedIds = parsed.matches.map((match) =>
        resolveManufacturerId(match.manufacturer, match.category)
      )
      if (resolvedIds.some((id) => id === null)) return []
      const uniqueIds = [...new Set(resolvedIds as string[])]
      if (uniqueIds.length !== 1) return []
      return exactKeyTombstoneDiagnostics(catalogRules, uniqueIds[0], exact)
    }
    if (parsed.status === 'rejected') return []
  }

  const matchingTombstones = findCatalogTombstonesForMpn(catalogRules, exact)
  if (!matchingTombstones.length) return []

  const activeFacts = (factIndex.catalogParts.get(exact) ?? []).map(({ fact }) => fact)
  const manufacturerSlugs = new Set<string>()
  for (const fact of activeFacts) {
    const slug = fact.entry.localCatalog?.manufacturerSlug
    if (slug) manufacturerSlugs.add(slug)
  }
  for (const match of matchingTombstones) {
    manufacturerSlugs.add(match.manufacturerSlug)
  }

  const diagnostics: unknown[] = []
  if (manufacturerSlugs.size > 1) {
    diagnostics.push({
      kind: 'CATALOG_MANUFACTURER_AMBIGUOUS',
      partNumber: exact,
      manufacturers: [...manufacturerSlugs].sort()
    })
  }
  for (const { record, manufacturerSlug } of matchingTombstones) {
    diagnostics.push({
      kind: 'CATALOG_TOMBSTONE',
      ...record,
      manufacturerSlug
    })
  }
  return diagnostics
}

export interface RuleFoldingSession {
  ruleAvailable(fact: BusinessFact): boolean
  readonly foldedRules: ReadonlyMap<string, BusinessFact>
  resetDerived(): void
  projectFacts(
    generated: readonly BusinessFact[],
    parsedFacts: readonly BusinessFact[],
    conflicts: Map<string, unknown>
  ): (fact: BusinessFact) => BusinessFact
}

/** Tracks Catalog ownership folding and rule-vs-Catalog conflict projection for a run. */
export function createRuleFoldingSession(
  run: BusinessRun,
  index: CatalogFactIndex
): RuleFoldingSession {
  const owned = run.catalogRules ? new Set(run.catalogRules.ownedKeys) : null
  const localByKey = new Map(
    run.facts
      .filter((entry) => entry.source === 'catalog-local')
      .map((entry) => [entry.entry.localCatalog?.partKey, entry])
  )
  const localConflicts = new Map<string, LocalCatalogRuleVerification[]>()
  const foldedRules = new Map<string, BusinessFact>()

  const ruleAvailable = (fact: BusinessFact): boolean => {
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
    return isRuleAvailableAgainstCatalog(run.catalogRules, fact, owned)
  }

  return {
    ruleAvailable,
    foldedRules,
    resetDerived() {
      localConflicts.clear()
      foldedRules.clear()
    },
    projectFacts(generated, parsedFacts, conflicts) {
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
          const comparisons = rules.map((other) =>
            verifyLocalCatalogFact(associationRuleCandidate(other), item)
          )
          if (!comparisons.some((value) => value.state === 'conflict')) continue
          diagnosticsByIdentity.set(fact.identity, {
            position: index.positions.get(fact) ?? 0,
            value: {
              kind: 'RULE_CATALOG_CONFLICT',
              factIdentity: fact.identity,
              localCatalogItem: item,
              comparisons
            }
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
          value: {
            kind: 'RULE_CATALOG_CONFLICT',
            factIdentity: fact.identity,
            localCatalogItem: item,
            comparisons
          }
        })
      }
      for (const [identity, { value }] of [...diagnosticsByIdentity].sort(
        (a, b) => a[1].position - b[1].position
      ))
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
  }
}

export async function deriveRuleCandidates(
  registry: RuleRegistry,
  query: CandidateRequest,
  options: {
    baseFactCount: number
    deadline: number
    signal: { aborted: boolean }
    ruleAvailable: (fact: BusinessFact) => boolean
    generated: BusinessFact[]
    generatedIds: Set<string>
  }
): Promise<boolean> {
  const { baseFactCount, deadline, signal, ruleAvailable, generated, generatedIds } = options
  const cancelled = () => {
    if (signal.aborted) throw new Error('cancelled')
  }
  let complete = true
  const plans = registry.rules.flatMap((rule) =>
    (rule.plan?.(query) ?? []).map((plan) => ({ ...plan, rule }))
  )
  for (const plan of plans) {
    let count = 0
    let total: number | undefined
    const iterator = plan.rule
      .generateChunked(plan.fields, { limit: MAX_ENGINE_FACTS, deadline, signal })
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
        if (baseFactCount + generated.length >= MAX_ENGINE_FACTS) {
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
  return complete
}

/** Merge evidence patterns only when the complete local rule interpretation is identical. */
function equivalentTargetFacts(
  matches: readonly BusinessParseMatch[],
  toParsedFact: (match: BusinessParseMatch) => BusinessFact
): readonly BusinessFact[] {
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
    const fact = toParsedFact(evidence[0])
    return evidence.length === 1
      ? fact
      : {
          ...fact,
          evidence: { ...fact.evidence, matches: Object.freeze([...evidence]) }
        }
  })
}

/** Verify the explicit target against the captured original request, independently of generation pools. */
export function verifyExplicitTarget(
  context: RetainedRunContext,
  partNumber: string,
  factIndex: CatalogFactIndex,
  decode: (partNumber: string) => BusinessParseResult | undefined,
  toParsedFact: (match: BusinessParseMatch) => BusinessFact
): BusinessDecision {
  if (!partNumber.trim() || partNumber.length > 512)
    throw new Error('target-context-unavailable')
  if (context.blocked) throw new Error('target-context-blocked')
  const target = partNumber.trim()
  const signed = (factIndex.catalogParts.get(target) ?? [])
    .map(({ fact }) => fact)
    .filter((fact) => fact.entry.category === context.request.category)
  if (signed.length > 1) throw new Error('target-identity-ambiguous')
  const parsed = decode(target)
  if (signed.length === 1 && parsed?.status !== 'matched') {
    const signedSlug = signed[0].entry.localCatalog?.manufacturerSlug
    const conflictingTombstones = findCatalogTombstonesForMpn(context.run.catalogRules, target).filter(
      (match) => !signedSlug || match.manufacturerSlug !== signedSlug
    )
    if (conflictingTombstones.length > 0) throw new Error('target-identity-ambiguous')
  }
  if (parsed?.status === 'matched' && new Set(parsed.matches.map((match) => match.category)).size > 1)
    throw new Error('target-identity-ambiguous')
  if (parsed?.status === 'matched' && parsed.matches[0]?.category !== context.request.category)
    throw new Error('target-category-conflict')
  if (parsed?.status === 'ambiguous') throw new Error('target-identity-ambiguous')
  const local =
    parsed?.status === 'matched'
      ? equivalentTargetFacts(parsed.matches, toParsedFact).filter((fact) =>
          isRuleAvailableAgainstCatalog(context.run.catalogRules, fact)
        )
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

/** Bounded detail page reads only the accepted run; it never queries current active. */
export function readCatalogDetailsPage(
  id: string,
  candidateIdentity: string,
  offset: number,
  limit: number,
  pool: EvaluatedPool,
  context: DetailContext,
  factIndex: CatalogFactIndex
): CatalogDetailPage {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 20
  )
    throw new Error('catalog-detail-page-invalid')
  let candidate: BusinessFact | undefined
  const decisions = new Map<string, BusinessDecision>()
  for (let page = 0; page < pool.availableCount; page += 1000)
    for (const decision of pool.page(page, 1000)) {
      decisions.set(decision.fact.identity, decision)
      if (decision.fact.identity === candidateIdentity) candidate = decision.fact
    }
  if (!candidate)
    for (let page = 0; page < pool.opaqueCount; page += 1000)
      candidate ??= pool.opaquePage(page, 1000).find((fact) => fact.identity === candidateIdentity)
  if (!candidate) throw new Error('catalog-detail-candidate-unavailable')
  const key = catalogAssociationKey(candidate)
  const rule = candidate.source === 'rule-generated' || candidate.source === 'rule-parsed'
  const isCatalog = candidate.source === 'catalog-local'
  const catalogs =
    key !== null && (isCatalog || rule)
      ? (factIndex.associations.get(key) ?? [])
      : isCatalog
        ? [candidate]
        : []
  const rules = rule
    ? [candidate]
    : key === null
      ? []
      : context.rules.filter((fact) => catalogAssociationKey(fact) === key)
  const totalCount = catalogs.length * Math.max(1, rules.length)
  const items: CatalogDetailPage['items'][number][] = []
  // Enumerate only this page, including each complete Catalog identity separately.
  for (let index = offset; index < Math.min(totalCount, offset + limit); index++) {
    const fact = catalogs[Math.floor(index / Math.max(1, rules.length))]
    const other = rules[index % Math.max(1, rules.length)]
    const localCatalogItem = fact.evidence.localCatalogItem as LocalCatalogItem
    const check = other ? verifyLocalCatalogFact(associationRuleCandidate(other), localCatalogItem) : null
    items.push({
      runId: id,
      candidateIdentity,
      catalogIdentity: fact.identity,
      localCatalogItem,
      rule: other ? { identity: other.identity, source: other.source, evidence: other.evidence } : null,
      state: fact.parameterSupport === 'opaque' ? 'opaque' : check?.state ?? 'unknown',
      fields: check?.fields ?? [],
      decision: decisions.get(fact.identity) ?? null
    })
  }
  return {
    runId: id,
    candidateIdentity,
    offset,
    totalCount,
    catalogIdentityCount: catalogs.length,
    items
  }
}
