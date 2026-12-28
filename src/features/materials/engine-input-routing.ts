/** Input routing, per-run decode projection, and bounded source supplementation for BusinessEngine. */
import {
  understandBusinessForm,
  prepareBusinessText,
  prepareBusinessBom,
  supplementBusinessInput,
  hasSupplementOpportunity,
  submittedSpecFields,
  type PreparedBusinessInput
} from './part-number/input-understanding'
import { parsedBusinessCandidate, parsedBusinessFact } from './part-number/candidate-sources'
import { compareSubmittedSource, type BusinessFact } from './part-number/candidate-evaluation'
import {
  sameInterpretation,
  type BusinessParseMatch,
  type BusinessParseResult
} from '@/domain/part-number/rule-core'
import {
  resolveManufacturerId,
  isManufacturerEnabled,
  type ManufacturerPolicySnapshot,
  isComparisonCompatible,
  type CandidateRequest,
  type PartCategory,
  type RuleRegistry,
  type SpecScoreField
} from '@/domain/part-number'
import { projectResistorParams } from './part-number/categories/resistor/projection'
import { projectMlccParams } from './part-number/categories/mlcc/projection'
import { projectInductorParams } from './part-number/categories/inductor/projection'
import { buildCandidateRequest } from './part-number/field-semantics'
import type { SpecUnderstanding } from './part-number/spec-understanding-core'
import type { BusinessRun } from './engine'
import type { CatalogFactIndex } from './engine-pool-store'
import { findCatalogTombstonesForMpn } from './engine-candidate-assembly'
import { lifecycleAllowsAutoRecommendation } from '@/features/catalog-records/record-facts'
import { localCatalogPartKey, trimCatalogMpn } from '@/features/catalog-records/local-catalog'
import {
  localCatalogRuleConflict,
  mayAuthorizeLocalCatalog,
  type LocalCatalogRules
} from '@/features/catalog-records/local-catalog-projection'

export const understandingEvidence = (value: SpecUnderstanding) => ({
  intent: value.intent,
  categoryEvidence: value.categoryEvidence,
  fieldOrigins: value.fieldOrigins,
  sourcePartNumbers: value.sourcePartNumbers,
  sourceManufacturer: value.sourceManufacturer,
  attributes: value.attributes,
  residualTokens: value.residualTokens
})

export function projectParsedParams(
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

export function parsedFactWithSeries(
  registry: RuleRegistry,
  match: BusinessParseMatch
): BusinessFact {
  const fact = parsedBusinessFact(match)
  const capability = registry.capabilities.find((item) => item.ruleId === match.ruleId)
  return capability ? { ...fact, entry: { ...fact.entry, series: capability.seriesCode } } : fact
}

export function filterDecodeByCategory(
  result: BusinessParseResult,
  category?: PartCategory
): BusinessParseResult {
  if (!category) return result
  const matches = result.matches.filter((match) => match.category === category)
  if (matches.length === result.matches.length) return result
  return {
    ...result,
    matches,
    status: matches.some((match) => !sameInterpretation(matches[0], match))
      ? 'ambiguous'
      : matches.length
        ? 'matched'
        : 'rejected',
    conflictingCategories: [
      ...new Set(
        result.matches.filter((match) => match.category !== category).map((match) => match.category)
      )
    ],
    diagnostics: ['category-conflict']
  }
}

export interface RoutedBusinessInput {
  request: CandidateRequest | null
  blocked: boolean
  mode: 'identity' | 'spec' | 'text'
  identityPartNumber?: string
  ruleEvidence: BusinessParseResult[]
  diagnostics: readonly unknown[]
  parsedFacts: BusinessFact[]
  explicitlySubmittedFields: ReadonlySet<SpecScoreField>
  inputEvidence: Readonly<Record<string, unknown>>
  prepared?: PreparedBusinessInput
}

function resolveIdentityLookup(
  registry: RuleRegistry,
  factIndex: CatalogFactIndex,
  options: {
    partNumber: string
    category?: PartCategory
    catalogRules?: LocalCatalogRules
    fallbackRequestWhenBlocked: boolean
  }
): {
  ruleEvidence: BusinessParseResult[]
  blocked: boolean
  diagnostics: readonly unknown[]
  request: CandidateRequest | null
  parsedFacts: BusinessFact[]
} {
  const partNumber =
    options.partNumber.length <= 512 ? trimCatalogMpn(options.partNumber) : options.partNumber
  const parsed = registry.parse!({
    kind: 'parse',
    partNumber,
    category: options.category
  })
  const diagnostics: unknown[] = [...parsed.diagnostics]
  let blocked = parsed.status !== 'matched'
  let request: CandidateRequest | null = null
  let parsedFacts: BusinessFact[] = []

  if (parsed.status === 'matched') {
    const match = parsed.matches[0]
    const projection = projectParsedParams(match.category, match.parameters, partNumber)
    request = buildCandidateRequest(match.category, projection, [])
    parsedFacts = parsed.matches.map((item) => parsedFactWithSeries(registry, item))
  } else if (parsed.status === 'unknown') {
    const signed = (factIndex.catalogParts.get(partNumber) ?? []).map(({ fact }) => fact)
    const matchingTombstones = findCatalogTombstonesForMpn(options.catalogRules, partNumber)
    const catalogManufacturers = new Set<string>()
    for (const fact of signed) {
      const slug = fact.entry.localCatalog?.manufacturerSlug
      if (slug) catalogManufacturers.add(slug)
    }
    for (const match of matchingTombstones) {
      catalogManufacturers.add(match.manufacturerSlug)
    }
    const hasCatalogManufacturerAmbiguity = catalogManufacturers.size > 1
    if (hasCatalogManufacturerAmbiguity) {
      diagnostics.push({
        kind: 'CATALOG_MANUFACTURER_AMBIGUOUS',
        partNumber,
        manufacturers: [...catalogManufacturers].sort()
      })
    }
    if (
      !hasCatalogManufacturerAmbiguity &&
      signed.length === 1 &&
      (!options.category || signed[0].entry.category === options.category)
    ) {
      request = {
        category: signed[0].entry.category,
        exactPartNumber: partNumber,
        textTokens: [],
        capability: {}
      }
      blocked = false
    } else if (
      options.fallbackRequestWhenBlocked &&
      options.category &&
      !hasCatalogManufacturerAmbiguity
    ) {
      request = {
        category: options.category,
        exactPartNumber: partNumber,
        textTokens: [],
        capability: {}
      }
    }
  } else if (parsed.status === 'rejected') {
    if (options.fallbackRequestWhenBlocked && options.category) {
      request = {
        category: options.category,
        exactPartNumber: partNumber,
        textTokens: [],
        capability: {}
      }
    }
  }

  return {
    ruleEvidence: [parsed],
    blocked,
    diagnostics,
    request,
    parsedFacts
  }
}

function resolveSource(
  index: CatalogFactIndex,
  rules: LocalCatalogRules | undefined,
  explicit: SpecUnderstanding['sourceManufacturer'],
  pn: string,
  result: BusinessParseResult,
  submitted: CandidateRequest | null,
  policy: ManufacturerPolicySnapshot
) {
  const exact = trimCatalogMpn(pn)
  const candidates = index.catalogParts.get(exact) ?? []
  const tombstones = findCatalogTombstonesForMpn(rules, exact)
  // An explicit spelling may identify a catalog vendor beyond the bundled rule providers.
  const namedMakers =
    explicit && !explicit.id
      ? [
          ...new Set(
            candidates
              .filter(
                ({ fact }) =>
                  fact.entry.manufacturer.toLowerCase() === explicit.raw.toLowerCase() ||
                  fact.entry.localCatalog?.manufacturerSlug.toLowerCase() ===
                    explicit.raw.toLowerCase()
              )
              .map(({ fact }) => fact.entry.localCatalog?.manufacturerSlug)
          )
        ]
      : []
  const inferredCategory = submitted?.category ?? result.matches[0]?.category
  const explicitMaker =
    explicit?.id ??
    (explicit && inferredCategory ? resolveManufacturerId(explicit.raw, inferredCategory) : null) ??
    (namedMakers.length === 1 ? namedMakers[0] : undefined)
  if (explicit && !explicitMaker) return null
  if (
    !explicitMaker &&
    new Set([
      ...candidates.map(({ fact }) => fact.entry.localCatalog?.manufacturerSlug),
      ...tombstones.map((item) => item.manufacturerSlug)
    ]).size > 1
  )
    return null
  const matches = explicitMaker
    ? result.matches.filter(
        (item) => resolveManufacturerId(item.manufacturer, item.category) === explicitMaker
      )
    : result.matches
  if (matches.some((item) => !sameInterpretation(matches[0], item))) return null
  if (!explicitMaker && result.status !== 'matched' && result.status !== 'unknown') return null
  const match = matches[0]
  const decoded = match && resolveManufacturerId(match.manufacturer, match.category)
  if (match && !decoded) return null
  // A same-spelling record owned by another vendor must not be silently replaced by a
  // decoded rule when the user did not identify the manufacturer.
  if (
    !explicitMaker &&
    decoded &&
    (candidates.some(({ fact }) => fact.entry.localCatalog?.manufacturerSlug !== decoded) ||
      tombstones.some((item) => item.manufacturerSlug !== decoded))
  )
    return null
  const maker = explicitMaker ?? decoded
  const rows = candidates.filter(
    ({ fact }) => !maker || fact.entry.localCatalog?.manufacturerSlug === maker
  )
  if (tombstones.some((item) => !maker || item.manufacturerSlug === maker)) return null
  if (!rows.length) {
    if (
      !maker ||
      !match ||
      result.status !== 'matched' ||
      rules?.ownedKeys.includes(localCatalogPartKey(maker, exact))
    )
      return null
    if (explicitMaker && decoded !== explicitMaker) return null
    return undefined
  }
  const { fact } = rows[0]
  if (
    rows.length !== 1 ||
    fact.parameterSupport !== 'supported' ||
    !mayAuthorizeLocalCatalog(fact) ||
    (match &&
      (match.category !== fact.entry.category ||
        localCatalogRuleConflict(fact, parsedBusinessCandidate(match))))
  )
    return null
  const { category, specs, localCatalog } = fact.entry
  const positive = (key: string) =>
    Number(specs[key]) > 0 && Number.isFinite(Number(specs[key])) ? Number(specs[key]) : undefined
  const request: CandidateRequest = {
    category,
    textTokens: [],
    package: specs.size,
    coreValue:
      category === 'resistor' && specs.resistanceOhm === '0'
        ? 0
        : positive(
            category === 'resistor'
              ? 'resistanceOhm'
              : category === 'mlcc'
                ? 'capacitanceF'
                : 'inductanceH'
          ),
    dielectric: category === 'mlcc' ? specs.dielectric : undefined,
    capability: {
      tolerance: specs.tolerance,
      power: category === 'resistor' ? positive('ratedPowerW') : undefined,
      voltage: category === 'mlcc' ? positive('ratedVoltageV') : undefined
    }
  }
  const { comparison, conflicts } = compareSubmittedSource(submitted, fact)
  const owner = fact.entry.catalogPreferenceId
  const compatible =
    (!owner || isManufacturerEnabled(policy, category, owner)) &&
    lifecycleAllowsAutoRecommendation(fact.entry) &&
    (!submitted ||
      Boolean(
        comparison &&
          isComparisonCompatible(comparison) &&
          (!comparison.voltageReference || comparison.voltageReference.status === 'satisfied')
      ))
  return {
    request,
    catalogKey: localCatalog!.partKey,
    ...(compatible ? { identity: fact.identity } : {}),
    conflicts
  }
}

export function routeBusinessInput(
  run: BusinessRun,
  registry: RuleRegistry,
  hasBaseParser: boolean,
  factIndex: CatalogFactIndex,
  withinBudget: () => boolean = () => true
): RoutedBusinessInput {
  let request: CandidateRequest | null = null
  let blocked = false
  let mode: 'identity' | 'spec' | 'text' = 'spec'
  let identityPartNumber: string | undefined
  let ruleEvidence: BusinessParseResult[] = []
  let diagnostics: readonly unknown[] = []
  let parsedFacts: BusinessFact[] = []
  let explicitlySubmittedFields: ReadonlySet<SpecScoreField> = new Set()
  let prepared: PreparedBusinessInput | undefined
  const input = run.input
  function supplement(initial: PreparedBusinessInput) {
    if (!hasBaseParser || !hasSupplementOpportunity(initial)) return initial
    return supplementBusinessInput(
      initial,
      registry,
      (pn, result) =>
        resolveSource(
          factIndex,
          run.catalogRules,
          initial.understanding.sourceManufacturer,
          pn,
          result,
          initial.request,
          run.policy
        ),
      withinBudget
    )
  }
  let inputEvidence: Readonly<Record<string, unknown>> = { kind: input.kind }

  if (input.kind === 'manual') {
    const partNumber = trimCatalogMpn(input.partNumber)
    if (
      !partNumber ||
      input.partNumber.length > 512 ||
      !input.manufacturer.trim() ||
      input.manufacturer.length > 256 ||
      !['resistor', 'mlcc', 'inductor'].includes(input.category)
    )
      throw new Error('manual-input-invalid')
    request = {
      category: input.category,
      exactPartNumber: partNumber,
      textTokens: [],
      capability: {}
    }
    mode = 'identity'
    identityPartNumber = input.partNumber
    parsedFacts = [
      {
        identity: `manual:${run.id}`,
        source: 'manual-unverified',
        parameterSupport: 'supported',
        entry: {
          partNumber,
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
    diagnostics = [{ kind: 'MANUAL_UNVERIFIED', message: '人工记录不证明规则、SKU 或当前可信资格' }]
  } else if (input.kind === 'parse') {
    if (!hasBaseParser) throw new Error('parse-unsupported')
    mode = 'identity'
    identityPartNumber = input.partNumber
    inputEvidence = {
      kind: 'parse',
      partNumber: input.partNumber,
      ...(input.category !== undefined ? { category: input.category } : {})
    }
    const resolved = resolveIdentityLookup(registry, factIndex, {
      partNumber: input.partNumber,
      category: input.category,
      catalogRules: run.catalogRules,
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
    const initial = prepareBusinessBom(input.input, { facts: run.facts })
    prepared = supplement(initial)
    const supplementation =
      prepared === initial
        ? { stage: 'initial', requestVersion: 1 }
        : {
            stage: 'supplemented',
            trigger: initial.understanding.diagnostics.some(
              (item) => item.kind === 'MISSING_CORE_PARAMETER'
            )
              ? 'missing-core'
              : 'missing-fields',
            beforeRequest: initial.request,
            changed: prepared.requestVersion === 2,
            requestVersion: prepared.requestVersion
          }
    request = prepared.request
    explicitlySubmittedFields = submittedSpecFields(prepared.understanding.fieldOrigins)
    blocked = prepared.blocked
    diagnostics = [
      ...prepared.understanding.diagnostics,
      ...(prepared.placement?.ambiguous
        ? [{ kind: 'PLACEMENT_STATE_AMBIGUOUS' }]
        : prepared.placement?.excluded
          ? [{ kind: 'PLACEMENT_EXCLUDED' }]
          : [])
    ]
    ruleEvidence = [...prepared.ruleEvidence]
    inputEvidence = {
      ...understandingEvidence(prepared.understanding),
      supplementation,
      explicitSourcePartNumbers: prepared.explicitSourcePns,
      ...(prepared.footprintUnresolved ? { footprintUnresolved: true } : {}),
      inputIntent: prepared.intent,
      classification: prepared.classification,
      symbolRoles: prepared.symbolRoles,
      requestVersion: prepared.requestVersion,
      ...(prepared.automaticSourceIdentity !== undefined
        ? { automaticSourceIdentity: prepared.automaticSourceIdentity }
        : {})
    }
  } else if (input.kind === 'text' || input.kind === 'smart') {
    prepared = prepareBusinessText(input.text, { facts: run.facts, fixedCategory: input.category })
    if (prepared.intent.kind === 'IdentityLookupIntent') {
      mode = 'identity'
      const target = prepared.intent.targetPartNumber!
      identityPartNumber = target
      const resolved = resolveIdentityLookup(registry, factIndex, {
        partNumber: target,
        category: input.category,
        catalogRules: run.catalogRules,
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
      prepared = supplement(prepared)
      request = prepared.request
      explicitlySubmittedFields = submittedSpecFields(prepared.understanding.fieldOrigins)
      blocked = prepared.blocked
      diagnostics = prepared.understanding.diagnostics
      ruleEvidence = [...prepared.ruleEvidence]
      inputEvidence = {
        ...understandingEvidence(prepared.understanding),
        inputIntent: prepared.intent,
        explicitSourcePartNumbers: prepared.explicitSourcePns,
        classification: prepared.classification,
        symbolRoles: prepared.symbolRoles,
        requestVersion: prepared.requestVersion,
        ...(prepared.automaticSourceIdentity !== undefined
          ? { automaticSourceIdentity: prepared.automaticSourceIdentity }
          : {})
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

  return {
    request,
    blocked,
    mode,
    identityPartNumber,
    ruleEvidence,
    diagnostics,
    parsedFacts,
    explicitlySubmittedFields,
    inputEvidence,
    prepared
  }
}
