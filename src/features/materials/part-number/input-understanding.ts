import { equal } from '@/shared/immutable'
import { normalizeSize, normalizeToleranceKey } from '@/shared/units'
/** Raw evidence -> Intent -> controlled decode -> one staged request owner. */
import {
  createLexicalSpecUnderstandingCore,
  type SpecUnderstanding,
  type SpecUnderstandingOptions,
  type SpecFieldName,
  type SpecDiagnostic
} from './spec-understanding-core'
import { trimCatalogMpn } from '@/features/catalog-records/local-catalog'
import { createCatalogContext } from './catalog-context'
import {
  CATEGORY_SYNONYMS,
  normalizeQueryTokenSpans,
  normalizeDielectricKey,
  resolveManufacturerId,
  specFromInductorFormFields,
  specFromMlccFormFields,
  specFromResistorFormFields,
  type CandidateRequest,
  type InductorFormFields,
  type MlccFormFields,
  type PartCategory,
  type ResistorFormFields,
  type RuleRegistry,
  type SpecScoreField,
  type ReferenceReason,
  matchesCoreValue
} from '@/domain/part-number'
import type { BusinessParseResult } from '@/domain/part-number/rule-core'
import { compareSubmittedSource, type BusinessFact } from './candidate-evaluation'
import { parsedBusinessFact } from './candidate-sources'
import { projectResistorParams, projectResistorRequest } from './categories/resistor/projection'
import { projectInductorParams, projectInductorRequest } from './categories/inductor/projection'
import { projectMlccParams, projectMlccRequest } from './categories/mlcc/projection'
import { buildCandidateRequest, projectClassificationRequest } from './field-semantics'
import {
  classifyInputWithResolver,
  type PartInput,
  type InputClassification
} from './input-context-core'
import { collectCategorySignalsWithParser } from './category-signals'
import { createBomInputAssembler } from './bom-input'
import { resolveBomFieldRole } from './bom-field-roles'
import { sizedFootprint } from './bom-footprint'
import { assemblyColumnRole, assessPlacement } from './bom-placement'
import { declaredSourcePartNumbers, maskVoltageFields } from './spec-source'
import { createRowTokens, categoryDelimitedValue, isPotentialSourcePnAtom } from './search-query'
const core = createLexicalSpecUnderstandingCore()
const bomAssembler = createBomInputAssembler(core.isKnownSourceWord, core.recognizeAttribute)

const SCORE_FIELDS: readonly SpecScoreField[] = [
  'value',
  'package',
  'tolerance',
  'power',
  'voltage',
  'dielectric',
  'dcr',
  'current'
]
export function submittedSpecFields(
  origins: readonly { field: string; source: string }[]
): ReadonlySet<SpecScoreField> {
  return new Set(
    SCORE_FIELDS.filter((field) =>
      origins.some((origin) => origin.field === field && origin.source === 'description')
    )
  )
}
export type BusinessFormInput =
  | { readonly category: 'resistor'; readonly fields: ResistorFormFields }
  | { readonly category: 'mlcc'; readonly fields: MlccFormFields }
  | { readonly category: 'inductor'; readonly fields: InductorFormFields }
export type BusinessBomInput =
  | {
      readonly context: 'STRUCTURED_BOM_FIELDS'
      readonly fields: Extract<PartInput, { context: 'STRUCTURED_BOM_FIELDS' }>['fields']
      readonly category?: PartCategory
    }
  | { readonly context: 'FULL_BOM_ROW'; readonly text: string; readonly category?: PartCategory }
export type BusinessInputIntent = Readonly<{
  kind: 'SpecificationIntent' | 'IdentityLookupIntent' | 'KeywordSearchIntent'
  raw: string
  category: PartCategory | null
  targetPartNumber?: string
  sourcePartNumbers: readonly string[]
  fields: Readonly<
    Partial<Record<SpecFieldName, 'missing' | 'valid' | 'invalid' | 'conflict' | 'unresolved'>>
  >
  tokens: ReturnType<typeof normalizeQueryTokenSpans>
}>
export interface PreparedBusinessInput {
  readonly source: { readonly context?: string }
  readonly intent: BusinessInputIntent
  readonly understanding: SpecUnderstanding
  readonly classification: InputClassification | null
  readonly request: CandidateRequest | null
  readonly sourcePns: readonly string[]
  readonly explicitSourcePns: readonly string[]
  readonly footprintUnresolved?: boolean
  readonly placement?: ReturnType<typeof assessPlacement>
  readonly catalogSourcePns?: readonly string[]
  /** Undefined: specification-only; null: source needs review; string: exact trusted fact. */
  readonly automaticSourceIdentity?: string | null
  readonly ruleEvidence: readonly BusinessParseResult[]
  readonly blocked: boolean
  readonly identityAmbiguous?: boolean
  readonly requestVersion: 1 | 2
  readonly symbolRoles: readonly {
    role: 'label-separator'
    start: number
    end: number
    category: PartCategory
  }[]
}
const whitelist: Record<PartCategory, readonly SpecFieldName[]> = {
  mcu: [],
  dcdc: [],
  ldo: [],
  charger: [],
  resistor: ['value', 'package', 'tolerance', 'power'],
  mlcc: ['value', 'package', 'tolerance', 'voltage', 'dielectric'],
  inductor: ['value', 'package', 'tolerance']
}
const fieldValue = (request: CandidateRequest | null, field: SpecFieldName): unknown =>
  field === 'value'
    ? (request?.coreValue ?? request?.coreValueBranches)
    : ['package', 'dielectric', 'series'].includes(field)
      ? request?.[field as 'package' | 'dielectric' | 'series']
      : request?.capability[field as keyof CandidateRequest['capability']]
function entriesOf(facts: readonly BusinessFact[]) {
  return createCatalogContext(
    facts.filter((fact) => fact.parameterSupport === 'supported').map((fact) => fact.entry)
  )
}
function prepare(
  raw: string,
  options: SpecUnderstandingOptions,
  declaredSources: readonly string[] = [],
  row = createRowTokens(options.catalog.entries),
  standaloneBomIdentity = false
): PreparedBusinessInput {
  let understanding = core.understandSpecInput(raw, options, row)
  const tokens = normalizeQueryTokenSpans(raw)
  const voltageCategory = options.fixedCategory ?? understanding.category
  const sourceText =
    !voltageCategory || voltageCategory === 'resistor' || voltageCategory === 'mlcc'
      ? maskVoltageFields(raw, options.bomContext?.fieldSpans)
      : raw
  const sourceTokens = sourceText === raw ? tokens : normalizeQueryTokenSpans(sourceText)
  const categoryLedDescription = sourceTokens.some(
    ({ text }) => /[\u3400-\u9fff]/.test(text) && CATEGORY_SYNONYMS.get(text) !== undefined
  )
  const invalidFieldTokens = new Set(
    categoryLedDescription
      ? sourceTokens
          .filter(({ text }) => core.malformedUnderscoreField(text) !== null)
          .map(({ text }) => text)
      : []
  )
  const sourceCandidate = (token: string) =>
    !invalidFieldTokens.has(token) && isPotentialSourcePnAtom(token, options.catalog.entries)
  const explicitlyLabeled = declaredSourcePartNumbers(sourceText)
  const sourcePns = [
    ...new Set([
      ...declaredSources,
      ...explicitlyLabeled,
      ...understanding.allSourcePartNumbers,
      ...sourceTokens.map((token) => token.text).filter(sourceCandidate)
    ])
  ]
  const exact = trimCatalogMpn(raw)
  const explicitSourcePns = [
    ...new Set([
      ...declaredSources,
      ...explicitlyLabeled,
      ...understanding.unverifiedSourcePns
        .filter((note) => note.from === 'labeled-note' && note.label)
        .map((note) => note.value),
      // A standalone number in a BOM row is a target, not a remark embedded in a specification.
      ...(standaloneBomIdentity && sourceCandidate(exact) && understanding.fieldOrigins.length === 0
        ? [exact]
        : [])
    ])
  ]
  const target =
    !options.bomContext &&
    (sourceCandidate(exact) || /^\d{6,}$/.test(exact)) &&
    understanding.fieldOrigins.length === 0
      ? exact
      : undefined
  const category = understanding.category ?? options.fixedCategory ?? null
  const fields: Partial<
    Record<SpecFieldName, 'missing' | 'valid' | 'invalid' | 'conflict' | 'unresolved'>
  > = {}
  for (const field of category ? whitelist[category] : SCORE_FIELDS) {
    const diagnostic = understanding.diagnostics.find(
      (d) =>
        'field' in d &&
        d.field === field &&
        ['INVALID_FIELD', 'FIELD_CONFLICT', 'PN_FALLBACK_CONFLICT'].includes(d.kind)
    )
    fields[field] = diagnostic
      ? diagnostic.kind === 'INVALID_FIELD'
        ? 'invalid'
        : 'conflict'
      : fieldValue(understanding.request, field) !== undefined
        ? field === 'value' && understanding.request?.coreValueBranches
          ? 'unresolved'
          : 'valid'
        : 'missing'
  }
  if (
    options.bomContext &&
    sourcePns.length &&
    understanding.request === null &&
    !understanding.blocked &&
    !understanding.diagnostics.some((d) =>
      ['AMBIGUOUS_CATEGORY', 'INVALID_FIELD', 'FIELD_CONFLICT'].includes(d.kind)
    )
  ) {
    understanding = {
      ...understanding,
      intent: 'DESCRIPTION_SPEC',
      request: category ? { category, capability: {}, textTokens: [] } : null,
      diagnostics: [...understanding.diagnostics, { kind: 'MISSING_CORE_PARAMETER' }],
      blocked: true
    }
  }
  if (understanding.intent === 'DESCRIPTION_SPEC' && !understanding.blocked)
    understanding = {
      ...understanding,
      residualTokens: [
        ...new Set([
          ...understanding.residualTokens,
          ...sourcePns.filter((pn) => tokens.some((token) => token.text === pn))
        ])
      ]
    }
  const intent: BusinessInputIntent = Object.freeze({
    kind: target
      ? 'IdentityLookupIntent'
      : understanding.intent === 'KEYWORD_SEARCH' && !sourcePns.length
        ? 'KeywordSearchIntent'
        : 'SpecificationIntent',
    raw,
    category,
    ...(target ? { targetPartNumber: target } : {}),
    sourcePartNumbers: Object.freeze(sourcePns),
    fields: Object.freeze(fields),
    tokens
  })
  return {
    source: {},
    intent,
    understanding,
    classification: null,
    request: understanding.request,
    sourcePns,
    explicitSourcePns,
    catalogSourcePns: sourcePns.filter((pn) =>
      options.catalog.byPartNumber(pn).some((entry) => entry.localCatalog !== undefined)
    ),
    ...(explicitSourcePns.length ? { automaticSourceIdentity: null } : {}),
    ruleEvidence: [],
    blocked: understanding.blocked,
    requestVersion: 1,
    symbolRoles: tokens.flatMap((token) => {
      const value = categoryDelimitedValue(token.text)
      return value
        ? [
            {
              role: 'label-separator' as const,
              start: token.start + value.separator,
              end: token.start + value.separator + 1,
              category: value.category
            }
          ]
        : []
    })
  }
}
export function prepareBusinessText(
  input: string,
  options: Omit<SpecUnderstandingOptions, 'catalog'> & { readonly facts: readonly BusinessFact[] }
): PreparedBusinessInput {
  if (typeof input !== 'string' || input.length > 16384) throw new Error('input-limit')
  return prepare(input, { ...options, catalog: entriesOf(options.facts) })
}
export function prepareBusinessBom(
  input: BusinessBomInput,
  options: { readonly facts: readonly BusinessFact[] }
): PreparedBusinessInput {
  if (
    input.context === 'STRUCTURED_BOM_FIELDS'
      ? input.fields.length > 256 ||
        input.fields.reduce((size, field) => size + field.name.length + field.value.length, 0) >
          65536
      : input.text.length > 16384
  )
    throw new Error('input-limit')
  const placement =
    input.context === 'STRUCTURED_BOM_FIELDS'
      ? assessPlacement(
          input.fields.flatMap((field) => {
            const role = assemblyColumnRole(field.name)
            return role ? [{ role, value: field.value }] : []
          })
        )
      : undefined
  const normalizeFields = (targetCategory?: PartCategory) => {
    if (input.context !== 'STRUCTURED_BOM_FIELDS') return { normalized: input, unresolved: false }
    let unresolved = false
    const fields = input.fields.flatMap((field) => {
      if (assemblyColumnRole(field.name)) return []
      if (resolveBomFieldRole(field.name) !== 'package' || !field.value.trim()) return [field]
      const size = sizedFootprint(field.value.trim(), targetCategory)
      if (size) return [{ ...field, value: size }]
      unresolved = true
      return []
    })
    return { normalized: { ...input, fields }, unresolved }
  }
  const catalog = entriesOf(options.facts)
  const row = createRowTokens(catalog.entries)
  const prepareNormalized = (current: typeof input) => {
    const assembled = bomAssembler.prepareBomUnderstandingInput(
      current.context === 'STRUCTURED_BOM_FIELDS' ? current.fields : undefined,
      input.context === 'FULL_BOM_ROW' ? input.text : ''
    )
    return prepare(
      assembled.input.text,
      {
        catalog,
        fixedCategory: input.category,
        bomContext: { ...assembled.input, fieldSpans: assembled.fieldSpans }
      },
      assembled.input.sourcePns,
      row,
      input.context === 'FULL_BOM_ROW'
    )
  }
  // Preserve original source fields in the returned intent/source. Only canonical footprint evidence
  // may contribute a package constraint. The unresolved original remains available for review.
  let { normalized, unresolved: footprintUnresolved } = normalizeFields(input.category)
  let preliminary = prepareNormalized(normalized)
  let category = input.category ?? preliminary.intent.category
  if (input.context === 'STRUCTURED_BOM_FIELDS' && !input.category && category) {
    const resolvedCategory = category
    const footprintDiffers = input.fields.some(
      (field) =>
        !assemblyColumnRole(field.name) &&
        resolveBomFieldRole(field.name) === 'package' &&
        field.value.trim() &&
        sizedFootprint(field.value.trim(), undefined) !==
          sizedFootprint(field.value.trim(), resolvedCategory)
    )
    if (footprintDiffers) {
      const resolved = normalizeFields(resolvedCategory)
      normalized = resolved.normalized
      footprintUnresolved = resolved.unresolved
      preliminary = prepareNormalized(normalized)
      category = preliminary.intent.category ?? resolvedCategory
    }
  }
  const noteOnly = new Set<string>()
  if (input.context === 'STRUCTURED_BOM_FIELDS') {
    const tokensOf = (role: 'remark' | 'description') =>
      input.fields
        .filter((field) => resolveBomFieldRole(field.name) === role)
        .flatMap((field) => normalizeQueryTokenSpans(field.value).map((token) => token.text))
    const otherSource = new Set([...tokensOf('description'), ...preliminary.explicitSourcePns])
    for (const token of tokensOf('remark')) if (!otherSource.has(token)) noteOnly.add(token)
  }
  const sourcePns = preliminary.sourcePns.filter((pn) => !noteOnly.has(pn))
  const classification = category
    ? classifyInputWithResolver(
        { ...normalized, category },
        catalog,
        (text, declared) => {
          const detected = collectCategorySignalsWithParser(text, () => null)[0]?.category ?? null
          return {
            category: declared ?? detected,
            declared: declared ?? null,
            detected,
            conflict: Boolean(declared && detected && declared !== detected)
          }
        },
        row
      )
    : null
  // Named value columns retain their existing semantics, independently of free-text bare numbers.
  const request =
    preliminary.request ??
    (category && classification ? projectClassificationRequest(category, classification) : null)
  const manufacturers =
    input.context === 'STRUCTURED_BOM_FIELDS'
      ? [
          ...new Set(
            input.fields
              .filter(
                (field) => resolveBomFieldRole(field.name) === 'manufacturer' && field.value.trim()
              )
              .map((field) => field.value.trim())
          )
        ]
      : []
  return {
    ...preliminary,
    sourcePns,
    catalogSourcePns: preliminary.catalogSourcePns?.filter((pn) => !noteOnly.has(pn)),
    ...(manufacturers.length
      ? {
          understanding: {
            ...preliminary.understanding,
            sourceManufacturer:
              manufacturers.length === 1
                ? {
                    raw: manufacturers[0],
                    id: category ? resolveManufacturerId(manufacturers[0], category) : null
                  }
                : { raw: manufacturers.join('; '), id: null }
          }
        }
      : {}),
    source: input,
    placement,
    ...(footprintUnresolved ? { footprintUnresolved, automaticSourceIdentity: null } : {}),
    classification,
    request,
    identityAmbiguous: sourcePns.length > 1 && preliminary.understanding.fieldOrigins.length === 0,
    blocked:
      Boolean(placement?.excluded || placement?.ambiguous) ||
      !category ||
      (sourcePns.length > 1 && preliminary.understanding.fieldOrigins.length === 0) ||
      preliminary.blocked ||
      Boolean(
        classification &&
          (classification.fieldErrors.length ||
            classification.ambiguities.length ||
            classification.requestErrors.length ||
            classification.categoryConflict)
      )
  }
}
export function hasSupplementOpportunity(value: PreparedBusinessInput): boolean {
  const category = value.intent.category
  return (
    !value.placement?.excluded &&
    !value.placement?.ambiguous &&
    !value.identityAmbiguous &&
    value.understanding.requestErrors.length === 0 &&
    (!value.blocked ||
      value.understanding.diagnostics.some((d) => d.kind === 'MISSING_CORE_PARAMETER')) &&
    !Boolean(
      value.classification &&
        (value.classification.fieldErrors.length ||
          value.classification.ambiguities.length ||
          value.classification.requestErrors.length ||
          value.classification.categoryConflict)
    ) &&
    value.intent.kind === 'SpecificationIntent' &&
    value.sourcePns.length > 0 &&
    (value.explicitSourcePns.length > 0 ||
      Boolean(value.catalogSourcePns?.length) ||
      !category ||
      whitelist[category].some((field) => value.intent.fields[field] === 'missing')) &&
    !value.understanding.diagnostics.some((d) =>
      [
        'INVALID_FIELD',
        'FIELD_CONFLICT',
        'AMBIGUOUS_CATEGORY',
        'CROSS_CATEGORY_LABEL',
        'FIXED_CATEGORY_CONFLICT',
        'UNSUPPORTED_DEVICE_TYPE',
        'SERIES_CONDITION_CONFLICT',
        'PN_FALLBACK_CONFLICT'
      ].includes(d.kind)
    )
  )
}
function requestFromMatch(match: BusinessParseResult['matches'][number]): CandidateRequest {
  const fields =
    match.category === 'resistor'
      ? projectResistorParams(match.parameters, null)
      : match.category === 'mlcc'
        ? projectMlccParams(match.parameters, null)
        : projectInductorParams(match.parameters, null)
  return buildCandidateRequest(match.category, fields, [])
}
/** Sole request assembly owner. Consumes the retained Intent; never re-tokenizes the original. */
export function supplementBusinessInput(
  value: PreparedBusinessInput,
  registry: RuleRegistry,
  resolve?: (
    pn: string,
    result: BusinessParseResult
  ) =>
    | {
        request: CandidateRequest
        catalogKey: string
        identity?: string
        conflicts?: readonly ReferenceReason[]
      }
    | null
    | undefined,
  withinBudget: () => boolean = () => true
): PreparedBusinessInput {
  if (!hasSupplementOpportunity(value)) return value
  const decoded = []
  for (const partNumber of value.explicitSourcePns.length
    ? value.explicitSourcePns
    : value.sourcePns) {
    if (!withinBudget()) return value
    const result = registry.parse!({ kind: 'parse', partNumber })
    const catalog = resolve?.(partNumber, result)
    // Only absence allows rule fallback. Occupied but unavailable keys return null.
    const match =
      catalog === undefined && result.status === 'matched' ? result.matches[0] : undefined
    const source = match ? requestFromMatch(match) : catalog?.request
    decoded.push({
      partNumber,
      result,
      source,
      catalogKey: catalog?.catalogKey,
      identity: catalog?.identity,
      conflicts:
        catalog?.conflicts ??
        (match ? compareSubmittedSource(value.request, parsedBusinessFact(match)).conflicts : [])
    })
  }
  const reliable = new Set(
    decoded.filter(({ source }) => source).map(({ partNumber }) => partNumber)
  )
  const diagnostics: SpecDiagnostic[] = [
    ...value.understanding.diagnostics.filter(
      (d) =>
        d.kind !== 'MISSING_CORE_PARAMETER' &&
        d.kind !== 'UNCONFIRMED_PN' &&
        !(d.kind === 'UNVERIFIED_SOURCE_PN' && reliable.has(d.value))
    )
  ]
  let category = value.intent.category
  if (!category) {
    const categories = [
      ...new Set(decoded.flatMap(({ source }) => (source ? [source.category] : [])))
    ]
    if (categories.length === 1) category = categories[0]
    else if (categories.length > 1)
      diagnostics.push({ kind: 'AMBIGUOUS_CATEGORY', detail: '多个来源 PN 类别不一致，不选择首项' })
  }
  for (const { partNumber, result, source } of decoded) {
    if (!source)
      diagnostics.push({
        kind: 'UNVERIFIED_SOURCE_PN',
        raw: partNumber,
        value: partNumber,
        label: null,
        detail:
          '来源料号不可用于补充：' +
          (result.status === 'matched' ? '身份或仓事实不可用' : result.status)
      })
    if (source && category && source.category !== category)
      diagnostics.push({
        kind: 'CATEGORY_CONFLICT_SOURCE_PN',
        description: category,
        partNumber: source.category,
        detail: '来源 PN 跨类，禁止补充：' + partNumber
      })
  }
  if (!category)
    return {
      ...value,
      understanding: {
        ...value.understanding,
        diagnostics: [...diagnostics, { kind: 'MISSING_CORE_PARAMETER' }]
      },
      ruleEvidence: decoded.map(({ result }) => result),
      blocked: true
    }
  const request: CandidateRequest = {
    ...(value.request ?? { category, textTokens: [] }),
    category,
    capability: { ...value.request?.capability }
  }
  const origins = [...value.understanding.fieldOrigins]
  const mismatch = (field: SpecFieldName, required: unknown, actual: unknown): boolean => {
    if (field === 'package')
      return normalizeSize(String(required)) !== normalizeSize(String(actual))
    if (field === 'tolerance')
      return normalizeToleranceKey(String(required)) !== normalizeToleranceKey(String(actual))
    if (field === 'dielectric')
      return normalizeDielectricKey(String(required)) !== normalizeDielectricKey(String(actual))
    if (field === 'power' || field === 'voltage') return Number(actual) < Number(required)
    if (field === 'value' && typeof actual === 'number') return !matchesCoreValue(request, actual)
    return !equal(actual, required)
  }
  const conflicting = new Set<string>()
  for (const { partNumber, source, conflicts } of decoded) {
    if (!source) continue
    if (source.category !== category) {
      conflicting.add(partNumber)
      continue
    }
    for (const reason of conflicts) {
      const field =
        reason.field === 'ratedCurrent' ||
        reason.field === 'rmsCurrent' ||
        reason.field === 'saturationCurrent' ||
        reason.field === 'current'
          ? 'current'
          : reason.field
      if (
        SCORE_FIELDS.includes(field as SpecScoreField) ||
        field === 'tcr' ||
        field === 'temperature'
      ) {
        conflicting.add(partNumber)
        diagnostics.push({
          kind: 'FIELD_SOURCE_DIFF',
          field: field as SpecFieldName,
          description: String(reason.required),
          partNumber: String(reason.actual)
        })
      }
    }
    for (const field of whitelist[category]) {
      const required = fieldValue(request, field)
      const actual = fieldValue(source, field)
      if (required !== undefined && actual !== undefined && mismatch(field, required, actual)) {
        conflicting.add(partNumber)
        diagnostics.push({
          kind: 'FIELD_SOURCE_DIFF',
          field,
          description: String(required),
          partNumber: String(actual)
        })
      }
    }
  }
  const automaticSourceIdentity = value.footprintUnresolved
    ? null
    : value.explicitSourcePns.length
      ? decoded.length === 1 && !conflicting.size
        ? (decoded[0].identity ?? null)
        : null
      : conflicting.size
        ? null
        : undefined
  for (const field of whitelist[category]) {
    if (field === 'package' && value.footprintUnresolved) continue
    const candidates = decoded
      .flatMap(({ partNumber, result, source, catalogKey }) =>
        source?.category === category && !conflicting.has(partNumber)
          ? [
              {
                partNumber,
                value: fieldValue(source, field),
                catalogKey,
                ruleVersion: result.matches[0]?.ruleVersion
              }
            ]
          : []
      )
      .filter((candidate) => candidate.value !== undefined)
    const existing = fieldValue(request, field)
    if (existing !== undefined) continue
    if (value.intent.fields[field] && value.intent.fields[field] !== 'missing') continue
    if (candidates.some((item) => !equal(item.value, candidates[0].value))) {
      diagnostics.push({
        kind: 'PN_FALLBACK_CONFLICT',
        field,
        values: candidates.map((candidate) => String(candidate.value))
      })
      continue
    }
    if (!candidates.length) continue
    const proposed = candidates[0].value
    if (field === 'value') {
      if (
        typeof proposed !== 'number' ||
        !Number.isFinite(proposed) ||
        (category === 'resistor' ? proposed < 0 : proposed <= 0)
      )
        continue
      request.coreValue = proposed
    } else if (field === 'package') request.package = String(proposed)
    else if (field === 'dielectric') request.dielectric = String(proposed)
    else if (field === 'tolerance') request.capability.tolerance = String(proposed)
    else if (field === 'power' || field === 'voltage') request.capability[field] = Number(proposed)
    for (const candidate of candidates)
      origins.push({
        field,
        source: 'pn-fallback',
        display: String(proposed),
        partNumber: candidate.partNumber,
        ...(candidate.catalogKey
          ? { catalogKey: candidate.catalogKey }
          : { ruleVersion: candidate.ruleVersion }),
        reason: 'missing-allowed-field',
        requestVersion: 2
      })
  }
  const missing = request.coreValue === undefined && !request.coreValueBranches
  if (missing) diagnostics.push({ kind: 'MISSING_CORE_PARAMETER' })
  const blocked =
    missing ||
    diagnostics.some((d) => ['PN_FALLBACK_CONFLICT', 'AMBIGUOUS_CATEGORY'].includes(d.kind)) ||
    (value.blocked &&
      !value.understanding.diagnostics.some((d) => d.kind === 'MISSING_CORE_PARAMETER'))
  const changed = origins.length > value.understanding.fieldOrigins.length
  const understanding = {
    ...value.understanding,
    residualTokens: value.understanding.residualTokens.filter((token) => !reliable.has(token)),
    unverifiedSourcePns: value.understanding.unverifiedSourcePns.filter(
      (note) => !reliable.has(note.value)
    ),
    category,
    intent: 'DESCRIPTION_SPEC' as const,
    request,
    fieldOrigins: origins,
    diagnostics,
    blocked,
    blockReason: blocked ? '来源补充未形成合法唯一请求' : null
  }
  return {
    ...value,
    understanding,
    request,
    ruleEvidence: decoded.map(({ result }) => result),
    automaticSourceIdentity,
    blocked,
    requestVersion: changed ? 2 : 1
  }
}
export function understandBusinessText(
  input: string,
  options: Omit<SpecUnderstandingOptions, 'catalog'> & {
    readonly registry: RuleRegistry
    readonly facts: readonly BusinessFact[]
  }
) {
  const prepared = prepareBusinessText(input, options)
  if (prepared.intent.kind !== 'IdentityLookupIntent')
    return supplementBusinessInput(prepared, options.registry)
  const partNumber = prepared.intent.targetPartNumber!
  const result = options.registry.parse!({ kind: 'parse', partNumber })
  const match =
    result.matches.length &&
    new Set(result.matches.map((candidate) => candidate.category)).size === 1
      ? result.matches[0]
      : undefined
  const understanding: SpecUnderstanding = {
    ...prepared.understanding,
    intent: 'PN_ONLY',
    category: match?.category ?? null,
    categoryEvidence: { from: 'partNumber', detail: '目标 PN 解码' },
    request: null,
    sourcePartNumbers: [partNumber],
    allSourcePartNumbers: [partNumber],
    sourceIdentity:
      result.status === 'matched' && match
        ? {
            partNumber,
            from: 'parser',
            manufacturer: match.manufacturer,
            category: match.category,
            series: match.series,
            params: match.parameters.map((parameter) => ({
              name: parameter.name,
              value: parameter.value
            }))
          }
        : null,
    diagnostics: [],
    blocked: result.status !== 'matched'
  }
  return { ...prepared, understanding, ruleEvidence: [result] }
}
export function understandBusinessBom(
  input: BusinessBomInput,
  options: {
    readonly registry: RuleRegistry
    readonly facts: readonly BusinessFact[]
    readonly pnFallback?: boolean
  }
) {
  const prepared = prepareBusinessBom(input, options)
  return options.pnFallback ? supplementBusinessInput(prepared, options.registry) : prepared
}

export function understandBusinessForm(input: BusinessFormInput) {
  for (const value of Object.values(input.fields))
    if (typeof value !== 'string' || value.length > 16384) throw new Error('field-invalid')
  const source = {
    kind: 'structured-form' as const,
    category: input.category,
    fields: { ...input.fields }
  }
  const result = (
    request: CandidateRequest | null,
    errors: readonly { code: string; field: string; raw: string }[] = []
  ) => {
    const values: Readonly<Record<string, unknown>> = {
      resistance: request?.coreValue ?? request?.coreValueBranches,
      capacitance: request?.coreValue,
      inductance: request?.coreValue,
      package: request?.package,
      series: request?.series,
      dielectric: request?.dielectric,
      tolerance: request?.capability.tolerance,
      power: request?.capability.power,
      voltage: request?.capability.voltage,
      dcr: request?.capability.dcrLimit,
      current: request?.capability.current
    }
    if (
      request?.coreValue !== undefined &&
      (!Number.isFinite(request.coreValue) ||
        (input.category === 'resistor' ? request.coreValue < 0 : request.coreValue <= 0))
    ) {
      errors = [
        ...errors,
        { code: 'INVALID_FORM_CORE', field: 'value', raw: String(request.coreValue) }
      ]
      const validFields: CandidateRequest = { ...request }
      delete (validFields as { coreValue?: number }).coreValue
      request = validFields
    }
    const invalid = Object.entries(input.fields)
      .filter(
        ([key, value]) =>
          key !== 'raw' &&
          typeof value === 'string' &&
          value.trim() &&
          values[key] === undefined &&
          !(
            key === 'current' && errors.some((error) => error.code === 'UNSUPPORTED_CURRENT_FORMAT')
          )
      )
      .map(([field, raw]) => ({ code: 'INVALID_FORM_FIELD', field, raw: String(raw) }))
    const explicitlySubmittedFields = new Set<SpecScoreField>()
    for (const [key, value] of Object.entries(input.fields)) {
      if (!value.trim() || key === 'raw') continue
      const field = ['resistance', 'capacitance', 'inductance'].includes(key) ? 'value' : key
      if (SCORE_FIELDS.includes(field as SpecScoreField))
        explicitlySubmittedFields.add(field as SpecScoreField)
    }
    return { source, request, explicitlySubmittedFields, requestErrors: [...errors, ...invalid] }
  }
  switch (input.category) {
    case 'resistor': {
      const parsed = specFromResistorFormFields(input.fields)
      return result(
        parsed
          ? buildCandidateRequest('resistor', projectResistorRequest(parsed.spec, null), [])
          : null
      )
    }
    case 'mlcc': {
      const parsed = specFromMlccFormFields(input.fields)
      return result(
        parsed ? buildCandidateRequest('mlcc', projectMlccRequest(parsed, null), []) : null
      )
    }
    case 'inductor': {
      const parsed = specFromInductorFormFields(input.fields)
      return result(
        buildCandidateRequest(
          'inductor',
          projectInductorRequest(parsed.spec, { current: parsed.current }),
          []
        ),
        parsed.errors
      )
    }
  }
}
