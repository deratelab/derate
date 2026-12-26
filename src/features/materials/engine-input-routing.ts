/** Input routing, per-run decode projection, and bounded BOM supplementation for BusinessEngine. */
import {
  understandBusinessForm,
  prepareBusinessText,
  prepareBusinessBom,
  supplementBusinessInput,
  hasSupplementOpportunity,
  submittedSpecFields,
  type PreparedBusinessInput
} from './part-number/input-understanding'
import { parsedBusinessFact } from './part-number/candidate-sources'
import type { BusinessFact } from './part-number/candidate-evaluation'
import type { BusinessParseMatch, BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import type { PartCategory, SpecScoreField } from '@/domain/part-number/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import { projectResistorParams } from './part-number/categories/resistor/projection'
import { projectMlccParams } from './part-number/categories/mlcc/projection'
import { projectInductorParams } from './part-number/categories/inductor/projection'
import { buildCandidateRequest } from './part-number/field-semantics'
import { readBomDecisionScore } from './part-number/bom-decision'
import type { SpecUnderstanding } from './part-number/spec-understanding-core'
import type { BusinessRun } from './engine'
import type { CatalogFactIndex, EvaluatedPool } from './engine-pool-store'
import { findCatalogTombstonesForMpn } from './engine-candidate-assembly'
import { trimCatalogMpn } from '@/features/catalog-records/local-catalog'
import type { LocalCatalogRules } from '@/features/catalog-records/local-catalog-projection'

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

export function parsedFactWithSeries(registry: RuleRegistry, match: BusinessParseMatch): BusinessFact {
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
  const interpretations = new Set(
    matches.map((match) =>
      JSON.stringify([
        match.ruleId,
        match.category,
        match.parameters
          .map((parameter) => [parameter.name, parameter.value])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      ])
    )
  )
  return {
    ...result,
    matches,
    status: interpretations.size > 1 ? 'ambiguous' : matches.length ? 'matched' : 'rejected',
    conflictingCategories: [
      ...new Set(result.matches.filter((match) => match.category !== category).map((match) => match.category))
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
  const partNumber = options.partNumber.length <= 512 ? trimCatalogMpn(options.partNumber) : options.partNumber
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
    const matchingTombstones = findCatalogTombstonesForMpn(
      options.catalogRules,
      partNumber
    )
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
        kind: 'CATALOG_MANUFACTURER_AMBIGUOUS', partNumber, manufacturers: [...catalogManufacturers].sort()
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

export function routeBusinessInput(
  run: BusinessRun,
  registry: RuleRegistry,
  hasBaseParser: boolean,
  factIndex: CatalogFactIndex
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
    diagnostics = [
      { kind: 'MANUAL_UNVERIFIED', message: '人工记录不证明规则、SKU 或当前可信资格' }
    ]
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

export function canSupplementMissingCoreBom(prepared: PreparedBusinessInput | undefined): boolean {
  return Boolean(
    prepared &&
      prepared.understanding.diagnostics.some((d) => d.kind === 'MISSING_CORE_PARAMETER') &&
      hasSupplementOpportunity(prepared)
  )
}

export function needsBomSecondPassSupplement(
  pool: EvaluatedPool,
  blocked: boolean,
  diagnostics: readonly unknown[]
): boolean {
  const first = pool.page(0, 1)[0]
  const score = first?.comparison.specMatch
  const decisionScore = score
    ? readBomDecisionScore({ category: first.fact.entry.category, ...score })
    : null
  return (
    (blocked &&
      diagnostics.some(
        (d) =>
          typeof d === 'object' &&
          d !== null &&
          'kind' in d &&
          d.kind === 'MISSING_CORE_PARAMETER'
      )) ||
    Boolean(
      pool.complete &&
        !blocked &&
        decisionScore?.score !== null &&
        decisionScore?.score !== undefined &&
        decisionScore.score < 0.9
    )
  )
}

export function supplementBomInputOnce(
  prepared: PreparedBusinessInput,
  registry: RuleRegistry
): PreparedBusinessInput {
  return supplementBusinessInput(prepared, registry)
}

export { hasSupplementOpportunity }
