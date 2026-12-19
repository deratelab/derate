import { createHash } from 'node:crypto'
import { readEvidenceFile, readReplayFile } from '../evidence-paths'
import path from 'node:path'
import type { SourceBatchAdapter, SourceBatchOutput } from '../source-batch'
import { prepareSeriesImport } from '../prepare'
import type { DirectSkuEvidence, SeriesImportManifest } from '../types'
import { scienticSkfbAdapter } from './scientic-skfb'

type JsonRecord = Record<string, unknown>
type MembershipStatus = 'CONFIRMED' | 'DEFERRED' | 'BLOCKED'
type FieldStatus = 'AVAILABLE' | 'UNKNOWN' | 'REVIEW_REQUIRED' | 'BLOCKED' | 'CONFLICT'

export interface SourceFieldFactInput {
  role: string
  normalizedValue: string | null
  unit: string | null
  conditions: string
  reviewState: string
  usableForDownstream: boolean
}

interface Sc1Locator extends JsonRecord {
  physicalPage: number
  printedPage: string
  tableTitle: string
  rowIndexWithinTable: number
}

interface Sc1FieldFact extends JsonRecord {
  field: string
  role: string
  rawValue: string
  normalizedValue: string | null
  unit: string | null
  unitStatus: string
  conditions: string
  reviewState: string
  usableForDownstream: boolean
  blockedReasons: string[]
}

interface Sc1Row extends JsonRecord {
  rowId: string
  sourceId: string
  seriesKey: string
  sectionSeriesRaw: string
  typeContext: string
  typeContextSource: string
  definitionId: string
  locator: Sc1Locator
  rawPartNumber: string
  rawPartNumberAsPrinted: string | null
  normalizedPartNumber: string
  classification: string
  rawLine: string
  rawValues: JsonRecord
  fieldFacts: Sc1FieldFact[]
  extractionMethod: string
  reviewLevel: string
  reviewMethod: string
  reviewStatus: string
}

interface Sc1Candidate extends JsonRecord {
  partNumber: string
  normalizedPartNumber: string
  classification: string
  seriesKeys: string[]
  typeContexts: string[]
  physicalPages: number[]
  evidenceRowIds: string[]
  locatorStatus: string
  confirmedSku: boolean
  conflictFlags?: string[]
  exclusionReason?: string
}

interface Sc1Definition extends JsonRecord {
  definitionId: string
  sourceId: string
  series: string
  sectionSeriesRaw: string
  typeContext: string
  typeContextSource: string
  tableTitle: string
  locator: JsonRecord
  columns: JsonRecord[]
  unknowns: string[]
  pageBannerSeriesNames?: string[]
}

export interface ScienticSourceBundle {
  sourceIndex: JsonRecord
  seriesCoverage: JsonRecord
  rows: Sc1Row[]
  candidates: Sc1Candidate[]
  templates: Sc1Candidate[]
  definitions: Sc1Definition[]
  reviewFindings: JsonRecord[]
  reviewRecords: JsonRecord[]
  divergences: JsonRecord[]
}

const SOURCE_DIRECTORY = 'docs/maintenance/evidence/part-number/scientic-all-series-source'
const SCIENTIC_SKFB_MANIFEST = 'docs/maintenance/evidence/part-number/series-import/scientic-skfb.source-manifest.v1.json'
const BROCHURE_SOURCE_ID = 'scientic-brochure-2025-v1.01'
const SKFB_SOURCE_IDS = new Set(['SKFB160808PB2R2M', 'SKFB201210PL1R0MH01', 'SKFB252010PL2R2M', 'SKFB322512-2R2M'])
const ALL_SERIES = [
  'SCCB', 'SCCH', 'SCCT', 'SCHH', 'SCHT', 'SDHC', 'SDHJ', 'SDHK', 'SHCB', 'SHCI', 'SHDB', 'SHFI', 'SHIP',
  'SKFB', 'SKNR', 'SWAI', 'SWAI-B', 'SWCM', 'SWFI', 'SWPC', 'SZCC', 'SZFC'
] as const
const INDUCTOR_SOURCE_SERIES = new Set([
  'SCCB', 'SCCH', 'SCCT', 'SCHH', 'SCHT', 'SDHC', 'SDHJ', 'SDHK', 'SHFI', 'SHIP', 'SKFB', 'SKNR', 'SWAI', 'SWAI-B', 'SWFI'
])
const UNSUPPORTED_MODEL_SERIES: Record<string, string> = {
  SHCB: 'Ferrite bead category and impedance hard-matcher are not supported by the current PartCategory model.',
  SHDB: 'Ferrite bead category and impedance hard-matcher are not supported by the current PartCategory model.',
  SWCM: 'Common-mode choke category and impedance/frequency hard-matcher are not supported by the current PartCategory model.',
  SWPC: 'Common-mode choke category and impedance/frequency hard-matcher are not supported by the current PartCategory model.'
}
const TEMPLATE_ONLY_SERIES = new Set(['SHCI', 'SZCC', 'SZFC'])

const PINNED_SC1_INPUTS: Readonly<Record<string, string>> = {
  'source-index.json': '7C86F699D8439A5EF1C84D079F7563A948CC203C91A827365A1F23380D95E65D',
  'series-coverage.json': '4E72C98441E5085CA6F3AF6C99FA32AE2065C090C04C8C46EFC9BB8291D6ABD2',
  'evidence-rows.jsonl': '5674998D62AD52A9B79BCDDC39117227B4F6A12DE105C36C8195D42A5102D1B1',
  'confirmed-candidates.jsonl': '29E42174BB429AA81894D54CAB6B865B7E27F3A8D5D152FC83BAEBF00C5A075A',
  'excluded-template-candidates.jsonl': '4B7F48BD2A10228464545F1E22F5CE668B4E153853B8BF4C07A4A4206A2BAA99',
  'definitions.jsonl': '4E8B261128C9D2317B2D98AA6DCE5B3F481F064471583425BAA4BFD05C3121FC',
  'review-findings.jsonl': '593939B5275BC57570EA3A8FF3DB5B047876DB53938E36127D78A99DDAFC3F81',
  'review-records.jsonl': 'CDBD62C384892D7E0FD6D20509AF11677EA71B97C25F8CE15E6139132C47C779',
  'divergence-register.jsonl': 'F481B408F62E554BAD9889FDA1609C9A6EE04F89F04BF3229FF39178AA3CF560'
}
const PINNED_SKFB_MANIFEST_SHA256 = '98886771995FDFDD728274400697DDFC81429B5009A64258F09F845CC8B172C4'

export class ScienticSourceBatchInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScienticSourceBatchInputError'
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new ScienticSourceBatchInputError(label + ' must be an object')
  return value
}

function records(value: unknown, label: string): JsonRecord[] {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) {
    throw new ScienticSourceBatchInputError(label + ' must be an array of objects')
  }
  return value as JsonRecord[]
}

function string(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) {
    throw new ScienticSourceBatchInputError(label + ' must be a string')
  }
  return value
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ScienticSourceBatchInputError(label + ' must be a string array')
  }
  return value as string[]
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ScienticSourceBatchInputError(label + ' must be an integer')
  }
  return value
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex').toUpperCase()
}

export function assertPinnedSha256(actual: string, expected: string, label: string): void {
  if (!/^[A-F\d]{64}$/i.test(expected) || actual !== expected.toUpperCase()) {
    throw new ScienticSourceBatchInputError(label + ' SHA-256 drift')
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function fingerprint(value: unknown): string {
  return sha256(JSON.stringify(value))
}

function parseJson(bytes: Buffer, label: string): JsonRecord {
  return record(JSON.parse(bytes.toString('utf8')) as unknown, label)
}

function parseJsonLines(bytes: Buffer, label: string): JsonRecord[] {
  const lines = bytes.toString('utf8').split(/\r?\n/).filter((line) => line.length > 0)
  return lines.map((line, index) => record(JSON.parse(line) as unknown, label + ':' + (index + 1)))
}

function loadPinnedInputs(frontendRoot: string): { bundle: ScienticSourceBundle; hashes: Record<string, string> } {
  const hashes: Record<string, string> = {}
  const verified = new Map<string, Buffer>()
  for (const [name, expected] of Object.entries(PINNED_SC1_INPUTS)) {
    const relative = SOURCE_DIRECTORY + '/' + name
    const bytes = name.endsWith('.jsonl')
      ? readEvidenceFile(relative, process.env, frontendRoot)
      : readReplayFile(relative, process.env, frontendRoot)
    const actual = sha256(bytes)
    assertPinnedSha256(actual, expected, 'SC-1 input ' + name)
    hashes[name] = actual
    verified.set(name, bytes)
  }
  const verifiedBytes = (name: string): Buffer => {
    const bytes = verified.get(name)
    if (!bytes) throw new ScienticSourceBatchInputError('SC-1 input is not pinned: ' + name)
    return bytes
  }
  const lines = (name: string): JsonRecord[] => parseJsonLines(verifiedBytes(name), name)
  const manifestBytes = readReplayFile(SCIENTIC_SKFB_MANIFEST, process.env, frontendRoot)
  const manifestSha = sha256(manifestBytes)
  assertPinnedSha256(manifestSha, PINNED_SKFB_MANIFEST_SHA256, 'Closed SI-1 SKFB manifest')
  hashes[SCIENTIC_SKFB_MANIFEST] = manifestSha

  const bundle: ScienticSourceBundle = {
    sourceIndex: parseJson(verifiedBytes('source-index.json'), 'source-index.json'),
    seriesCoverage: parseJson(verifiedBytes('series-coverage.json'), 'series-coverage.json'),
    rows: lines('evidence-rows.jsonl') as unknown as Sc1Row[],
    candidates: lines('confirmed-candidates.jsonl') as unknown as Sc1Candidate[],
    templates: lines('excluded-template-candidates.jsonl') as unknown as Sc1Candidate[],
    definitions: lines('definitions.jsonl') as unknown as Sc1Definition[],
    reviewFindings: lines('review-findings.jsonl'),
    reviewRecords: lines('review-records.jsonl'),
    divergences: lines('divergence-register.jsonl')
  }
  return { bundle, hashes }
}

function sourceFileEvidence(frontendRoot: string, sourceIndex: JsonRecord): JsonRecord {
  const sourceList = records(sourceIndex.sources, 'source-index.sources')
  const source = sourceList.find((item) => item.sourceId === BROCHURE_SOURCE_ID)
  if (!source) throw new ScienticSourceBatchInputError('Official brochure source entry is missing')
  const sourcePath = string(source.path, 'brochure.path')
  const expectedSha = string(source.sha256, 'brochure.sha256').toUpperCase()
  const candidatePath = path.resolve(frontendRoot, sourcePath)
  const relative = path.relative(path.resolve(frontendRoot), candidatePath)
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new ScienticSourceBatchInputError('Official brochure path escapes frontend-tauri')
  }
  const bytes = readEvidenceFile(sourcePath, process.env, frontendRoot)
  const actualSha = sha256(bytes)
  assertPinnedSha256(actualSha, expectedSha, 'Official brochure metadata')
  assertPinnedSha256(actualSha, 'B3990F96FC392B767A112B62EE2E73089F255484FE0393E3F20CAC9311C768B9', 'Official brochure pinned source')
  const byteLength = bytes.byteLength
  if (byteLength !== source.bytes || byteLength !== 5906793) {
    throw new ScienticSourceBatchInputError('Official brochure byte length drift')
  }
  return {
    sourceId: BROCHURE_SOURCE_ID,
    kind: 'PRIMARY_MANUFACTURER_CATALOG',
    path: sourcePath,
    title: string(source.title, 'brochure.title'),
    revision: string(source.revision, 'brochure.revision'),
    scope: string(source.scope, 'brochure.scope'),
    origin: string(source.origin, 'brochure.origin'),
    sha256: actualSha,
    byteLength,
    physicalPages: source.pages,
    status: 'VERIFIED'
  }
}

function effectiveSeries(row: Sc1Row, definitions: Map<string, Sc1Definition>): { seriesKey: string; bannerEvidenceId: string | null } {
  const section = string(row.sectionSeriesRaw, row.rowId + '.sectionSeriesRaw')
  const definition = definitions.get(row.definitionId)
  if (!definition) throw new ScienticSourceBatchInputError('Unknown table definition for ' + row.rowId)
  const bannerNames = definition.pageBannerSeriesNames ?? []
  if (section === 'SWAI' && row.typeContext.endsWith('-B') && bannerNames.includes('SWAI-B')) {
    return { seriesKey: 'SWAI-B', bannerEvidenceId: definition.definitionId }
  }
  return { seriesKey: section, bannerEvidenceId: null }
}

function makeRowEvidence(
  row: Sc1Row,
  resolvedSeries: string,
  sourceSha256: string,
  definition: Sc1Definition,
  indexSeriesKeys: string[],
  usableFields: Set<string>
): JsonRecord {
  return {
    evidenceId: row.rowId,
    sourceId: row.sourceId,
    sourceSha256,
    locator: {
      physicalPage: row.locator.physicalPage,
      printedPage: row.locator.printedPage,
      tableTitle: row.locator.tableTitle,
      rowIndexWithinTable: row.locator.rowIndexWithinTable,
      definitionId: row.definitionId
    },
    partNumberObservation: {
      raw: row.rawPartNumber,
      asPrinted: row.rawPartNumberAsPrinted,
      normalizedBySc1: row.normalizedPartNumber
    },
    seriesContext: {
      sectionSeriesRaw: row.sectionSeriesRaw,
      typeContext: row.typeContext,
      typeContextSource: row.typeContextSource,
      sourceContextSeries: resolvedSeries,
      sc1DerivedSeriesKey: row.seriesKey,
      sc1RowSeriesDisagrees: row.seriesKey !== resolvedSeries,
      candidateIndexSeriesKeys: indexSeriesKeys,
      indexSeriesDisagrees: indexSeriesKeys.length > 0 && !indexSeriesKeys.includes(resolvedSeries),
      seriesResolutionBasis: 'PRINTED_SECTION_AND_TYPE_CONTEXT',
      bannerEvidenceDefinitionId: effectiveSeries(row, new Map([[definition.definitionId, definition]])).bannerEvidenceId
    },
    extraction: {
      method: row.extractionMethod,
      rawLine: row.rawLine,
      reviewLevel: row.reviewLevel,
      reviewMethod: row.reviewMethod,
      reviewStatus: row.reviewStatus,
      humanVerified: false
    },
    fieldEvidence: row.fieldFacts.map((fact) => ({
      field: fact.field,
      role: fact.role,
      rawValue: fact.rawValue,
      normalizedValue: usableFields.has(fact.field) && isUsableFieldFact(fact) ? fact.normalizedValue : null,
      unit: fact.unit,
      unitStatus: fact.unitStatus,
      conditions: fact.conditions,
      reviewState: fact.reviewState,
      sourceUsableForDownstream: fact.usableForDownstream,
      blockedReasons: fact.blockedReasons
    }))
  }
}

export function isUsableFieldFact(fact: SourceFieldFactInput): boolean {
  return fact.reviewState === 'OK' && fact.usableForDownstream === true && fact.normalizedValue !== null
}

export function resolveSourceFieldAuthority(
  facts: readonly SourceFieldFactInput[],
  membershipConfirmed: boolean
): { status: FieldStatus; usableValue: string | null } {
  if (facts.some((fact) => fact.reviewState === 'BLOCKED')) return { status: 'BLOCKED', usableValue: null }
  if (facts.some((fact) => fact.reviewState === 'REVIEW_REQUIRED')) return { status: 'REVIEW_REQUIRED', usableValue: null }
  const usable = facts.filter(isUsableFieldFact)
  const values = [...new Set(usable.map((fact) => JSON.stringify([fact.normalizedValue, fact.unit, fact.role, fact.conditions])))].sort()
  if (values.length > 1) return { status: 'CONFLICT', usableValue: null }
  if (values.length === 1) {
    return { status: 'AVAILABLE', usableValue: membershipConfirmed ? usable[0].normalizedValue : null }
  }
  return { status: 'UNKNOWN', usableValue: null }
}

function makeFieldEvidence(rows: Sc1Row[], membershipStatus: MembershipStatus): JsonRecord[] {
  const factsByField = new Map<string, Array<{ rowId: string; fact: Sc1FieldFact }>>()
  for (const row of rows) {
    for (const fact of row.fieldFacts) {
      const facts = factsByField.get(fact.field) ?? []
      facts.push({ rowId: row.rowId, fact })
      factsByField.set(fact.field, facts)
    }
  }
  return [...factsByField.entries()].sort(([left], [right]) => compareText(left, right)).map(([field, sourceFacts]) => {
    const facts = sourceFacts.map((item) => item.fact)
    const result = resolveSourceFieldAuthority(facts, membershipStatus === 'CONFIRMED')
    return {
      field,
      status: result.status,
      usableValue: result.usableValue,
      evidenceIds: sourceFacts.map((item) => item.rowId).sort(compareText)
    }
  })
}

function makeMembershipRecord(
  candidate: Sc1Candidate,
  candidateRows: Sc1Row[],
  definitions: Map<string, Sc1Definition>,
  sourceSha256: string
): JsonRecord {
  const contexts = candidateRows.map((row) => effectiveSeries(row, definitions))
  const contextSeries = [...new Set(contexts.map((context) => context.seriesKey))].sort()
  const printedVariants = candidateRows
    .filter((row) => row.rawPartNumberAsPrinted !== null && row.rawPartNumberAsPrinted !== row.rawPartNumber)
    .map((row) => row.rawPartNumberAsPrinted as string)
  let status: MembershipStatus = 'CONFIRMED'
  let reasonCode = 'DIRECT_EXACT_PRODUCT_ROW'
  if (contextSeries.some((seriesKey) => !(ALL_SERIES as readonly string[]).includes(seriesKey))) {
    status = 'BLOCKED'
    reasonCode = 'SOURCE_SERIES_CONTEXT_UNSUPPORTED'
  } else if (contextSeries.length > 1) {
    status = 'BLOCKED'
    reasonCode = 'CROSS_SERIES_CONTEXT_CONFLICT'
  } else if (printedVariants.length > 0) {
    status = 'DEFERRED'
    reasonCode = 'SOURCE_PRINTED_PART_NUMBER_VARIANCE'
  }
  const seriesKey = contextSeries.length === 1 ? contextSeries[0] : null
  const indexSeriesKeys = [...new Set(candidate.seriesKeys)].sort()
  const factsByField = new Map<string, Sc1FieldFact[]>()
  for (const row of candidateRows) {
    for (const fact of row.fieldFacts) {
      const facts = factsByField.get(fact.field) ?? []
      facts.push(fact)
      factsByField.set(fact.field, facts)
    }
  }
  const usableFields = new Set<string>()
  if (status === 'CONFIRMED') {
    for (const [field, facts] of factsByField) {
      if (resolveSourceFieldAuthority(facts, true).status === 'AVAILABLE') usableFields.add(field)
    }
  }
  const refs = candidateRows.map((row) => {
    const definition = definitions.get(row.definitionId)
    if (!definition) throw new ScienticSourceBatchInputError('Missing definition for row ' + row.rowId)
    const context = effectiveSeries(row, definitions)
    return makeRowEvidence(row, context.seriesKey, sourceSha256, definition, indexSeriesKeys, usableFields)
  }).sort((left, right) => {
    const leftLocator = left.locator as JsonRecord
    const rightLocator = right.locator as JsonRecord
    return Number(leftLocator.physicalPage) - Number(rightLocator.physicalPage) ||
      Number(leftLocator.rowIndexWithinTable) - Number(rightLocator.rowIndexWithinTable)
  })
  return {
    caseId: 'scientic-brochure:' + candidate.partNumber,
    provenanceKind: 'OFFICIAL_BROCHURE_PRODUCT_ROW',
    candidateString: candidate.partNumber,
    partNumber: status === 'CONFIRMED' ? candidate.partNumber : null,
    normalizedPartNumber: status === 'CONFIRMED' ? candidate.partNumber : null,
    observedPrintedVariants: [...new Set(printedVariants)].sort(),
    membershipStatus: status,
    reasonCode,
    seriesKey,
    sourceContextSeries: contextSeries,
    sc1CandidateSeriesKeys: indexSeriesKeys,
    candidateIndexSeriesDisagrees: contextSeries.some((key) => !indexSeriesKeys.includes(key)) || indexSeriesKeys.some((key) => !contextSeries.includes(key)),
    sourceEvidence: refs,
    fields: makeFieldEvidence(candidateRows, status)
  }
}

function makeTemplateRecord(
  candidate: Sc1Candidate,
  candidateRows: Sc1Row[],
  definitions: Map<string, Sc1Definition>,
  sourceSha256: string
): JsonRecord {
  const contexts = candidateRows.map((row) => effectiveSeries(row, definitions))
  const contextSeries = [...new Set(contexts.map((context) => context.seriesKey))].sort()
  const indexSeriesKeys = [...new Set(candidate.seriesKeys)].sort()
  const refs = candidateRows.map((row) => {
    const definition = definitions.get(row.definitionId)
    if (!definition) throw new ScienticSourceBatchInputError('Missing template definition for row ' + row.rowId)
    const context = effectiveSeries(row, definitions)
    return makeRowEvidence(row, context.seriesKey, sourceSha256, definition, indexSeriesKeys, new Set())
  }).sort((left, right) => {
    const leftLocator = left.locator as JsonRecord
    const rightLocator = right.locator as JsonRecord
    return Number(leftLocator.physicalPage) - Number(rightLocator.physicalPage) ||
      Number(leftLocator.rowIndexWithinTable) - Number(rightLocator.rowIndexWithinTable)
  })
  return {
    caseId: 'scientic-template:' + candidate.partNumber,
    partNumber: candidate.partNumber,
    normalizedPartNumber: null,
    membershipStatus: 'EXCLUDED_TEMPLATE',
    reasonCode: 'NAMING_TEMPLATE_NOT_EXACT_PN',
    seriesKey: contextSeries.length === 1 ? contextSeries[0] : null,
    sourceContextSeries: contextSeries,
    sc1CandidateSeriesKeys: indexSeriesKeys,
    sourceEvidence: refs
  }
}

function assertSourceBundle(bundle: ScienticSourceBundle): {
  definitionsById: Map<string, Sc1Definition>
  rowsById: Map<string, Sc1Row>
  coverageBySeries: Map<string, JsonRecord>
  rowsByCandidatePn: Map<string, Sc1Row[]>
  rowsByTemplatePn: Map<string, Sc1Row[]>
} {
  const sourceIndex = record(bundle.sourceIndex, 'sourceIndex')
  const stage = string(sourceIndex.stage, 'sourceIndex.stage')
  if (stage !== 'SC-1') throw new ScienticSourceBatchInputError('Source index is not SC-1')
  const seriesScope = stringArray(sourceIndex.seriesScope, 'sourceIndex.seriesScope')
  if (JSON.stringify([...seriesScope].sort()) !== JSON.stringify([...ALL_SERIES].sort())) {
    throw new ScienticSourceBatchInputError('SC-1 series scope changed')
  }
  if (bundle.rows.length !== 2419 || bundle.candidates.length !== 1956 || bundle.templates.length !== 452) {
    throw new ScienticSourceBatchInputError('SC-1 source row/candidate/template coverage drift')
  }
  const definitionsById = new Map<string, Sc1Definition>()
  for (const definition of bundle.definitions) {
    if (definitionsById.has(definition.definitionId)) throw new ScienticSourceBatchInputError('Duplicate table definition: ' + definition.definitionId)
    definitionsById.set(definition.definitionId, definition)
  }
  const rowsById = new Map<string, Sc1Row>()
  const rowsByCandidatePn = new Map<string, Sc1Row[]>()
  const rowsByTemplatePn = new Map<string, Sc1Row[]>()
  for (const row of bundle.rows) {
    if (rowsById.has(row.rowId)) throw new ScienticSourceBatchInputError('Duplicate source row id: ' + row.rowId)
    if (row.sourceId !== BROCHURE_SOURCE_ID) throw new ScienticSourceBatchInputError('Unexpected source id on row ' + row.rowId)
    if (!definitionsById.has(row.definitionId)) throw new ScienticSourceBatchInputError('Missing source definition for row ' + row.rowId)
    if (!Array.isArray(row.fieldFacts)) throw new ScienticSourceBatchInputError('Missing field facts for row ' + row.rowId)
    rowsById.set(row.rowId, row)
    const destination = row.classification === 'PRODUCT_ROW' ? rowsByCandidatePn : rowsByTemplatePn
    const group = destination.get(row.rawPartNumber) ?? []
    group.push(row)
    destination.set(row.rawPartNumber, group)
  }
  const coverage = record(bundle.seriesCoverage, 'seriesCoverage')
  const seriesRaw = record(coverage.series, 'seriesCoverage.series')
  const coverageBySeries = new Map<string, JsonRecord>()
  for (const seriesKey of ALL_SERIES) {
    const entry = record(seriesRaw[seriesKey], 'seriesCoverage.series.' + seriesKey)
    if (entry.seriesKey !== seriesKey || entry.sourceStatus !== 'PARTIAL' || entry.coverageClaim !== 'OBSERVED_SUBSET') {
      throw new ScienticSourceBatchInputError('Unexpected coverage claim for ' + seriesKey)
    }
    coverageBySeries.set(seriesKey, entry)
  }
  const indexedCandidateCount = [...coverageBySeries.values()].reduce((total, entry) => {
    const pdf = record(entry.pdf, 'seriesCoverage.pdf')
    return total + numberValue(pdf.exactCandidateUniqueStrings, 'seriesCoverage.exactCandidateUniqueStrings')
  }, 0)
  const indexedTemplateCount = [...coverageBySeries.values()].reduce((total, entry) => {
    const pdf = record(entry.pdf, 'seriesCoverage.pdf')
    return total + numberValue(pdf.templateUniqueStrings, 'seriesCoverage.templateUniqueStrings')
  }, 0)
  if (indexedCandidateCount !== bundle.candidates.length || indexedTemplateCount !== bundle.templates.length) {
    throw new ScienticSourceBatchInputError('Per-series SC-1 coverage does not reconcile with candidate inventories')
  }
  const seenRows = new Set<string>()
  const seenPns = new Set<string>()
  for (const candidate of bundle.candidates) {
    if (candidate.confirmedSku !== false) throw new ScienticSourceBatchInputError('SC-1 candidate promotion must not be inherited')
    if (candidate.classification !== 'PRODUCT_ROW' || candidate.locatorStatus !== 'LOCATED_IN_PRINTED_PRODUCT_ROW') {
      throw new ScienticSourceBatchInputError('Candidate does not point to a direct product row')
    }
    if (candidate.partNumber !== candidate.normalizedPartNumber || seenPns.has(candidate.partNumber)) {
      throw new ScienticSourceBatchInputError('Candidate PN identity drift or duplicate: ' + candidate.partNumber)
    }
    seenPns.add(candidate.partNumber)
    const ids = stringArray(candidate.evidenceRowIds, 'candidate.evidenceRowIds')
    if (ids.length === 0 || new Set(ids).size !== ids.length) throw new ScienticSourceBatchInputError('Candidate lacks unique source row references')
    const expectedRows = rowsByCandidatePn.get(candidate.partNumber) ?? []
    if (JSON.stringify([...ids].sort(compareText)) !== JSON.stringify(expectedRows.map((row) => row.rowId).sort(compareText))) {
      throw new ScienticSourceBatchInputError('Candidate evidence row locator mismatch: ' + candidate.partNumber)
    }
    const expectedPages = [...new Set(expectedRows.map((row) => row.locator.physicalPage))].sort((left, right) => left - right)
    const declaredPages = candidate.physicalPages.map((page) => numberValue(page, 'candidate.physicalPages')).sort((left, right) => left - right)
    const expectedTypes = [...new Set(expectedRows.map((row) => row.typeContext))].sort(compareText)
    const declaredTypes = [...candidate.typeContexts].sort(compareText)
    if (JSON.stringify(declaredPages) !== JSON.stringify(expectedPages) || JSON.stringify(declaredTypes) !== JSON.stringify(expectedTypes)) {
      throw new ScienticSourceBatchInputError('Candidate page/type locator summary mismatch: ' + candidate.partNumber)
    }
    for (const id of ids) {
      const row = rowsById.get(id)
      if (!row || seenRows.has(id)) throw new ScienticSourceBatchInputError('Missing or multiply assigned candidate evidence row: ' + id)
      const definition = definitionsById.get(row.definitionId)
      if (!definition || definition.sourceId !== row.sourceId ||
        numberValue(definition.locator.physicalPage, 'definition.locator.physicalPage') !== row.locator.physicalPage ||
        definition.tableTitle !== row.locator.tableTitle) {
        throw new ScienticSourceBatchInputError('Source page/table binding mismatch for ' + id)
      }
      seenRows.add(id)
    }
  }
  const exactRowIds = bundle.rows.filter((row) => row.classification === 'PRODUCT_ROW').map((row) => row.rowId)
  if (seenRows.size !== exactRowIds.length || exactRowIds.some((id) => !seenRows.has(id))) {
    throw new ScienticSourceBatchInputError('Candidate inventory does not cover every direct product row')
  }
  const seenTemplateRows = new Set<string>()
  const seenTemplates = new Set<string>()
  for (const candidate of bundle.templates) {
    if (candidate.confirmedSku !== false || candidate.classification !== 'NAMING_TEMPLATE' ||
      candidate.exclusionReason !== 'NAMING_TEMPLATE_PLACEHOLDER_NOT_EXACT_PN') {
      throw new ScienticSourceBatchInputError('Template candidate cannot be promoted')
    }
    if (seenTemplates.has(candidate.partNumber) || seenPns.has(candidate.partNumber)) {
      throw new ScienticSourceBatchInputError('Duplicate or overlapping template identity: ' + candidate.partNumber)
    }
    seenTemplates.add(candidate.partNumber)
    const ids = stringArray(candidate.evidenceRowIds, 'template.evidenceRowIds')
    const expectedRows = rowsByTemplatePn.get(candidate.partNumber) ?? []
    if (ids.length === 0 || JSON.stringify([...ids].sort(compareText)) !== JSON.stringify(expectedRows.map((row) => row.rowId).sort(compareText))) {
      throw new ScienticSourceBatchInputError('Template evidence row locator mismatch: ' + candidate.partNumber)
    }
    const expectedPages = [...new Set(expectedRows.map((row) => row.locator.physicalPage))].sort((left, right) => left - right)
    const declaredPages = candidate.physicalPages.map((page) => numberValue(page, 'template.physicalPages')).sort((left, right) => left - right)
    const expectedTypes = [...new Set(expectedRows.map((row) => row.typeContext))].sort(compareText)
    const declaredTypes = [...candidate.typeContexts].sort(compareText)
    if (JSON.stringify(declaredPages) !== JSON.stringify(expectedPages) || JSON.stringify(declaredTypes) !== JSON.stringify(expectedTypes)) {
      throw new ScienticSourceBatchInputError('Template page/type locator summary mismatch: ' + candidate.partNumber)
    }
    for (const id of ids) {
      const row = rowsById.get(id)
      if (!row || seenTemplateRows.has(id)) throw new ScienticSourceBatchInputError('Missing or duplicate template row: ' + id)
      const definition = definitionsById.get(row.definitionId)
      if (!definition || definition.sourceId !== row.sourceId ||
        numberValue(definition.locator.physicalPage, 'template.definition.locator.physicalPage') !== row.locator.physicalPage ||
        definition.tableTitle !== row.locator.tableTitle) {
        throw new ScienticSourceBatchInputError('Template source page/table binding mismatch for ' + id)
      }
      seenTemplateRows.add(id)
    }
  }
  const templateRowIds = bundle.rows.filter((row) => row.classification === 'NAMING_TEMPLATE').map((row) => row.rowId)
  if (seenTemplateRows.size !== templateRowIds.length || templateRowIds.some((id) => !seenTemplateRows.has(id))) {
    throw new ScienticSourceBatchInputError('Template inventory does not cover every placeholder row')
  }
  if (bundle.rows.some((row) => row.classification !== 'PRODUCT_ROW' && row.classification !== 'NAMING_TEMPLATE')) {
    throw new ScienticSourceBatchInputError('Unexpected source row classification')
  }
  return { definitionsById, rowsById, coverageBySeries, rowsByCandidatePn, rowsByTemplatePn }
}

export function validateScienticSourceBundle(bundle: ScienticSourceBundle): void {
  assertSourceBundle(bundle)
}

function buildFieldAvailability(rows: Sc1Row[], definitions: Sc1Definition[]): JsonRecord[] {
  const factsByName = new Map<string, Sc1FieldFact[]>()
  const definitionsByName = new Map<string, Sc1Definition[]>()
  for (const definition of definitions) {
    for (const column of definition.columns) {
      if (column.name === 'Part No.') continue
      const name = string(column.name, 'definition.column.name')
      const matches = definitionsByName.get(name) ?? []
      matches.push(definition)
      definitionsByName.set(name, matches)
    }
  }
  for (const row of rows) {
    for (const fact of row.fieldFacts) {
      const facts = factsByName.get(fact.field) ?? []
      facts.push(fact)
      factsByName.set(fact.field, facts)
    }
  }
  const names = [...new Set([...definitionsByName.keys(), ...factsByName.keys()])].sort()
  return names.map((field) => {
    const facts = factsByName.get(field) ?? []
    return {
      field,
      roles: [...new Set((definitionsByName.get(field) ?? []).flatMap((definition) =>
        definition.columns.filter((column) => column.name === field).map((column) => string(column.role, 'column.role', true))))].sort(),
      units: [...new Set((definitionsByName.get(field) ?? []).flatMap((definition) =>
        definition.columns.filter((column) => column.name === field).map((column) => column.unit === null ? null : string(column.unit, 'column.unit')))
        .filter((unit): unit is string => unit !== null))].sort(),
      declaredInTableCount: new Set((definitionsByName.get(field) ?? []).map((definition) => definition.definitionId)).size,
      sourceFactCount: facts.length,
      usableFactCount: facts.filter(isUsableFieldFact).length,
      reviewRequiredFactCount: facts.filter((fact) => fact.reviewState === 'REVIEW_REQUIRED').length,
      blockedFactCount: facts.filter((fact) => fact.reviewState === 'BLOCKED').length,
      unknownFactCount: facts.filter((fact) => fact.reviewState === 'OK' && (!fact.usableForDownstream || fact.normalizedValue === null)).length
    }
  })
}

function makeTableDefinitionEvidence(definitions: Sc1Definition[], sourceSha256: string): JsonRecord[] {
  return definitions.map((definition) => ({
    evidenceId: definition.definitionId,
    sourceId: definition.sourceId,
    sourceSha256,
    kind: definition.kind,
    series: definition.series,
    sectionSeriesRaw: definition.sectionSeriesRaw,
    typeContext: definition.typeContext,
    typeContextSource: definition.typeContextSource,
    locator: definition.locator,
    tableTitle: definition.tableTitle,
    extractionMethod: definition.extractionMethod,
    columns: definition.columns,
    pageBannerSeriesNames: definition.pageBannerSeriesNames ?? [],
    unknowns: definition.unknowns
  })).sort((left, right) => compareText(String(left.evidenceId), String(right.evidenceId)))
}

function prepareClosedSkfbEvidence(frontendRoot: string): { sources: JsonRecord[]; memberships: JsonRecord[] } {
  const manifest = JSON.parse(readReplayFile(SCIENTIC_SKFB_MANIFEST, process.env, frontendRoot).toString('utf8')) as SeriesImportManifest
  const prepared = prepareSeriesImport(manifest, frontendRoot)
  if (prepared.report.status === 'BLOCKED' || prepared.report.confirmedSkuEvidence.records.length !== 4 ||
    prepared.report.importResult.confirmedPartNumbers.length !== 4) {
    throw new ScienticSourceBatchInputError('Closed SI-1 SKFB exact evidence is no longer fully source-verified')
  }
  const exactEvidence = manifest.skuEvidence.filter((item): item is DirectSkuEvidence => item.kind !== 'NAMING_EXAMPLE')
  const exactPns = exactEvidence.map((item) => item.partNumber).sort()
  if (JSON.stringify(exactPns) !== JSON.stringify([...SKFB_SOURCE_IDS].sort()) ||
    JSON.stringify(prepared.report.importResult.confirmedPartNumbers) !== JSON.stringify([...SKFB_SOURCE_IDS].sort())) {
    throw new ScienticSourceBatchInputError('Closed SI-1 SKFB membership set drift')
  }
  const sourceById = new Map(prepared.report.normalizedSourceMetadata.sources.map((source) => [source.sourceId, source]))
  const sources = prepared.report.normalizedSourceMetadata.sources.map((source) => ({
    sourceId: source.sourceId,
    path: source.path,
    url: source.url,
    title: source.title,
    revision: source.revision,
    scope: source.scope,
    origin: source.origin,
    sha256: source.sha256,
    byteLength: source.byteLength,
    status: source.status,
    lineage: 'CLOSED_SI1_SOURCE_EVIDENCE_REUSED'
  })).sort((left, right) => compareText(String(left.sourceId), String(right.sourceId)))
  const memberships = exactEvidence.map((evidence) => {
    const ref = 'partNumberRef' in evidence ? evidence.partNumberRef : null
    if (!ref) throw new ScienticSourceBatchInputError('Closed SKFB direct evidence is missing a PN locator')
    const source = sourceById.get(ref.sourceId)
    if (!source || source.status !== 'READY' || source.sha256 === null) {
      throw new ScienticSourceBatchInputError('Closed SKFB source evidence is not verified: ' + evidence.evidenceId)
    }
    const record = prepared.report.confirmedSkuEvidence.records.find((item) => item.normalizedPartNumber === evidence.partNumber)
    if (!record) throw new ScienticSourceBatchInputError('Closed SKFB source evidence did not produce confirmed membership')
    return {
      caseId: 'closed-si1:' + evidence.partNumber,
      provenanceKind: 'CLOSED_SI1_DIRECT_SKU_EVIDENCE',
      candidateString: evidence.partNumber,
      partNumber: evidence.partNumber,
      normalizedPartNumber: evidence.partNumber,
      membershipStatus: 'CONFIRMED',
      reasonCode: 'PRESERVED_CLOSED_SI1_EVIDENCE',
      seriesKey: 'SKFB',
      sourceEvidence: [{
        evidenceId: evidence.evidenceId,
        sourceId: source.sourceId,
        sourceSha256: source.sha256,
        locator: ref.locator,
        extractionMethod: evidence.extractionMethod,
        kind: evidence.kind,
        lineage: 'CLOSED_SI1_SOURCE_EVIDENCE_REUSED',
        humanVerifiedBySc2: false
      }],
      fields: record.fields.map((field) => ({
        field: field.field,
        status: 'AVAILABLE',
        usableValue: field.facts[0]?.normalizedValue ?? null,
        evidence: field.facts.map((fact) => ({
          evidenceId: evidence.evidenceId,
          rawValue: fact.rawValue,
          normalizedValue: fact.normalizedValue,
          unit: fact.unit,
          locator: fact.sourceRef.locator,
          lineage: 'CLOSED_SI1_SOURCE_EVIDENCE_REUSED'
        }))
      }))
    }
  }).sort((left, right) => compareText(String(left.partNumber), String(right.partNumber)))
  return { sources, memberships }
}

function prepare(frontendRoot: string): SourceBatchOutput {
  const { bundle, hashes } = loadPinnedInputs(frontendRoot)
  const verifiedSource = sourceFileEvidence(frontendRoot, bundle.sourceIndex)
  const indexes = assertSourceBundle(bundle)
  const definitionsById = indexes.definitionsById
  const candidateRecords = bundle.candidates.map((candidate) => {
    const candidateRows = candidate.evidenceRowIds.map((rowId) => {
      const row = indexes.rowsById.get(rowId)
      if (!row) throw new ScienticSourceBatchInputError('Candidate source evidence was deleted: ' + rowId)
      return row
    })
    return makeMembershipRecord(candidate, candidateRows, definitionsById, String(verifiedSource.sha256))
  }).sort((left, right) => compareText(String(left.partNumber), String(right.partNumber)))
  const templateRecords = bundle.templates.map((candidate) => {
    const candidateRows = candidate.evidenceRowIds.map((rowId) => {
      const row = indexes.rowsById.get(rowId)
      if (!row) throw new ScienticSourceBatchInputError('Template source evidence was deleted: ' + rowId)
      return row
    })
    return makeTemplateRecord(candidate, candidateRows, definitionsById, String(verifiedSource.sha256))
  }).sort((left, right) => compareText(String(left.partNumber), String(right.partNumber)))

  const closedSkfb = prepareClosedSkfbEvidence(frontendRoot)
  const candidateByPn = new Map(candidateRecords.map((candidate) => [
    typeof candidate.candidateString === 'string' ? candidate.candidateString : String(candidate.partNumber),
    candidate
  ]))
  for (const supplemental of closedSkfb.memberships) {
    const pn = String(supplemental.partNumber)
    const existing = candidateByPn.get(pn)
    if (existing && existing.membershipStatus !== 'CONFIRMED') {
      throw new ScienticSourceBatchInputError('Closed SI-1 SKFB evidence overlaps a deferred or blocked brochure candidate: ' + pn)
    }
    if (existing) {
      const evidence = existing.sourceEvidence
      if (!Array.isArray(evidence)) throw new ScienticSourceBatchInputError('Membership source evidence shape is invalid')
      existing.sourceEvidence = [...evidence, ...(supplemental.sourceEvidence as JsonRecord[])].sort((left, right) =>
        compareText(String(left.evidenceId), String(right.evidenceId)))
      existing.supplementalLineage = 'CLOSED_SI1_SOURCE_EVIDENCE_REUSED'
    } else {
      candidateRecords.push(supplemental)
    }
  }
  candidateRecords.sort((left, right) => compareText(
    typeof left.candidateString === 'string' ? left.candidateString : String(left.partNumber),
    typeof right.candidateString === 'string' ? right.candidateString : String(right.partNumber)
  ))

  const sourceContextCounts = new Map<string, number>()
  for (const item of candidateRecords) {
    if (item.provenanceKind !== 'OFFICIAL_BROCHURE_PRODUCT_ROW') continue
    const key = item.seriesKey
    if (typeof key === 'string') sourceContextCounts.set(key, (sourceContextCounts.get(key) ?? 0) + 1)
  }
  const templateCounts = new Map<string, number>()
  for (const item of templateRecords) {
    const key = item.seriesKey
    if (typeof key === 'string') templateCounts.set(key, (templateCounts.get(key) ?? 0) + 1)
  }
  const conflictRecords = candidateRecords.filter((item) => item.membershipStatus === 'BLOCKED')
  const series = ALL_SERIES.map((seriesKey) => {
    const coverage = indexes.coverageBySeries.get(seriesKey)
    if (!coverage) throw new ScienticSourceBatchInputError('Missing series coverage for ' + seriesKey)
    const seriesRows = bundle.rows.filter((row) => effectiveSeries(row, definitionsById).seriesKey === seriesKey)
    const seriesMemberships = candidateRecords.filter((item) => item.seriesKey === seriesKey && item.provenanceKind === 'OFFICIAL_BROCHURE_PRODUCT_ROW')
    const inductorMapped = INDUCTOR_SOURCE_SERIES.has(seriesKey)
    const unsupportedReason = UNSUPPORTED_MODEL_SERIES[seriesKey]
    const templateOnly = TEMPLATE_ONLY_SERIES.has(seriesKey)
    if (!inductorMapped && !unsupportedReason && !templateOnly) {
      throw new ScienticSourceBatchInputError('Series has no frozen runtime mapping disposition: ' + seriesKey)
    }
    const definitions = bundle.definitions.filter((definition) => definition.series === seriesKey || definition.sectionSeriesRaw === seriesKey)
    const categoryDecision = inductorMapped
      ? { runtimeCategory: 'inductor', mappingStatus: 'SOURCE_FAMILY_MAPPED', reason: 'Frozen SC-2 source family mapping.' }
      : { runtimeCategory: null, mappingStatus: unsupportedReason ? 'UNSUPPORTED_RUNTIME_MODEL' : 'TEMPLATE_ONLY_NO_EXACT_SKU', reason: unsupportedReason ?? 'Only placeholder templates are present; no exact SKU is enabled.' }
    const parserCoverage = seriesKey === 'SKFB'
      ? {
          status: 'EXACT_ONLY',
          adapterPath: scienticSkfbAdapter.parserCoverage.adapterPath,
          confirmedScope: [...scienticSkfbAdapter.confirmedPartNumbers].sort(),
          sourceBatchDoesNotExpandParser: true
        }
      : { status: 'NOT_BOUND_BY_SC2', adapterPath: null, confirmedScope: [], sourceBatchDoesNotExpandParser: true }
    const gaps = stringArray(coverage.gaps, 'coverage.gaps')
    return {
      seriesKey,
      sourceFamilyLabel: record(coverage.workbookSeriesIndex, 'coverage.workbookSeriesIndex').productFamily,
      sourceFamilyLabelProvenance: 'DERIVED_TRANSCRIPTION_NAVIGATION_ONLY',
      sc1CandidateCount: record(coverage.pdf, 'coverage.pdf').exactCandidateUniqueStrings,
      sourceContextCandidateCount: sourceContextCounts.get(seriesKey) ?? 0,
      templateCount: templateCounts.get(seriesKey) ?? 0,
      runtimeCategory: categoryDecision.runtimeCategory,
      runtimeMappingStatus: categoryDecision.mappingStatus,
      runtimeMappingReason: categoryDecision.reason,
      sourceStatus: coverage.sourceStatus,
      coverageClaim: coverage.coverageClaim,
      membershipCounts: {
        confirmed: seriesMemberships.filter((item) => item.membershipStatus === 'CONFIRMED').length,
        deferred: seriesMemberships.filter((item) => item.membershipStatus === 'DEFERRED').length,
        blocked: seriesMemberships.filter((item) => item.membershipStatus === 'BLOCKED').length,
        crossSeriesConflicts: conflictRecords.filter((item) => Array.isArray(item.sourceContextSeries) && item.sourceContextSeries.includes(seriesKey)).length,
        preservedSi1Supplemental: seriesKey === 'SKFB' ? closedSkfb.memberships.length : 0
      },
      sourceFields: buildFieldAvailability(seriesRows, definitions),
      runtimeFieldGaps: inductorMapped ? [
        { field: 'size', status: 'UNKNOWN', reason: 'The brochure does not define nominal L×W; type digits are not decoded as size.' },
        { field: 'tolerance', status: 'UNKNOWN', reason: 'The brochure does not provide a series tolerance-code definition.' },
        { field: 'ratedCurrent', status: 'UNKNOWN', reason: 'Isat/Irms values and test conditions are distinct; unknown conditions do not establish rated-current capability.' }
      ] : [],
      grammarEvidence: { status: 'NOT_PRESENT_IN_SC1_SOURCE', records: [] },
      parserCoverage,
      sourceGaps: gaps
    }
  })

  const memberships = candidateRecords.sort((left, right) => compareText(
    typeof left.candidateString === 'string' ? left.candidateString : String(left.partNumber),
    typeof right.candidateString === 'string' ? right.candidateString : String(right.partNumber)
  ))
  const templates = templateRecords
  const divergenceRows = new Map(bundle.rows.map((row) => [row.rowId, row]))
  const sourceDisagreements = bundle.divergences.map((item) => {
    const rowId = string(item.rowId, 'divergence.rowId')
    const row = divergenceRows.get(rowId)
    if (!row) throw new ScienticSourceBatchInputError('Divergence references missing source row: ' + rowId)
    return {
      evidenceId: string(item.rowId, 'divergence.rowId'),
      sourceId: row.sourceId,
      sourceSha256: verifiedSource.sha256,
      locator: item.locator,
      partNumber: item.partNumber,
      series: item.series,
      divergentColumns: item.divergentColumns,
      status: item.status,
      resolvedTo: item.resolvedTo,
      rejectedAlternative: item.rejectedAlternative,
      reviewState: item.reviewState,
      reviewLevel: item.reviewLevel,
      reviewMethod: item.reviewMethod,
      humanVerified: false
    }
  }).sort((left, right) => compareText(String(left.evidenceId), String(right.evidenceId)))
  const readbackCount = sourceDisagreements.filter((item) => item.status === 'RESOLVED_BY_AGENT_READBACK').length
  const unresolvedDivergenceCount = sourceDisagreements.filter((item) => item.status === 'UNRESOLVED').length
  if (readbackCount !== 43 || unresolvedDivergenceCount !== 731) {
    throw new ScienticSourceBatchInputError('SC-1 divergence/readback coverage drift')
  }
  if (sourceDisagreements.some((item) => item.status === 'RESOLVED_BY_AGENT_READBACK' &&
    (item.reviewLevel !== 'AGENT_READBACK' || item.reviewMethod !== 'RENDERED_PAGE_AGENT_READBACK' || item.reviewState !== 'OK'))) {
    throw new ScienticSourceBatchInputError('Agent readback cannot be represented as a higher review authority')
  }
  if (bundle.reviewRecords.some((item) => item.level === 'HUMAN_VERIFIED')) {
    throw new ScienticSourceBatchInputError('SC-1 must not upgrade agent readback to HUMAN_VERIFIED')
  }
  const sourceFindings = bundle.reviewFindings.map((item) => ({
    evidenceId: string(item.findingId, 'finding.findingId'),
    sourceId: BROCHURE_SOURCE_ID,
    sourceSha256: verifiedSource.sha256,
    kind: item.type,
    severity: item.severity,
    physicalPage: item.physicalPage,
    detail: item.detail,
    affectedRowIds: Array.isArray(item.affectedRowIds) ? item.affectedRowIds : [],
    reviewState: item.reviewState,
    reviewLevel: item.reviewLevel,
    reviewMethod: item.reviewMethod,
    humanVerified: false
  })).sort((left, right) => compareText(String(left.evidenceId), String(right.evidenceId)))

  const brochureConfirmed = memberships.filter((item) => item.provenanceKind === 'OFFICIAL_BROCHURE_PRODUCT_ROW' && item.membershipStatus === 'CONFIRMED')
  const deferred = memberships.filter((item) => item.membershipStatus === 'DEFERRED')
  const blocked = memberships.filter((item) => item.membershipStatus === 'BLOCKED')
  const confirmedPartNumbers = [...new Set(memberships
    .filter((item) => item.membershipStatus === 'CONFIRMED')
    .map((item) => String(item.partNumber)))].sort()
  const placeholderPns = new Set(templates.map((item) => String(item.partNumber)))
  if (confirmedPartNumbers.some((pn) => placeholderPns.has(pn))) {
    throw new ScienticSourceBatchInputError('Placeholder leaked into confirmed SKU set')
  }
  const reportCore = {
    reportVersion: 1,
    profileId: 'scientic-all-series-source-v1',
    status: 'PARTIAL',
    coverageClaim: 'OBSERVED_SUBSET',
    inputHashes: Object.fromEntries(Object.entries(hashes).sort(([left], [right]) => compareText(left, right))),
    sourceSha256: verifiedSource.sha256,
    sourceRows: bundle.rows.length,
    seriesCount: series.length,
    candidateMembership: {
      brochureCandidates: bundle.candidates.length,
      brochureConfirmed: brochureConfirmed.length,
      deferred: deferred.length,
      blocked: blocked.length,
      preservedSi1Supplemental: closedSkfb.memberships.length,
      allDirectConfirmedUnique: confirmedPartNumbers.length,
      templateCount: templates.length
    },
    fieldReview: {
      divergenceRecords: sourceDisagreements.length,
      unresolvedFieldDivergences: unresolvedDivergenceCount,
      agentReadbacks: readbackCount,
      humanVerified: 0,
      reviewRequiredFacts: bundle.rows.flatMap((row) => row.fieldFacts).filter((fact) => fact.reviewState === 'REVIEW_REQUIRED').length,
      blockedFacts: bundle.rows.flatMap((row) => row.fieldFacts).filter((fact) => fact.reviewState === 'BLOCKED').length,
      unusableFacts: bundle.rows.flatMap((row) => row.fieldFacts).filter((fact) => !isUsableFieldFact(fact)).length
    },
    grammar: { status: 'NOT_PRESENT_IN_SC1_SOURCE', records: 0, generatedSkuCount: 0 },
    gaps: [
      { code: 'SOURCE_COVERAGE_OBSERVED_SUBSET', detail: 'The brochure is a product-table subset and does not claim a complete orderable series set.' },
      { code: 'SOURCE_GRAMMAR_NOT_PROVIDED', detail: 'SC-1 brochure evidence does not contain naming grammar or a complete code table.' },
      { code: 'FIELD_REVIEW_GAPS_RETAINED', detail: 'REVIEW_REQUIRED, BLOCKED, and UNKNOWN facts remain unavailable to downstream consumers.' },
      ...blocked.map((item) => ({ code: item.reasonCode, partNumber: item.partNumber, evidenceIds: (item.sourceEvidence as JsonRecord[]).map((evidence) => evidence.evidenceId) })),
      ...deferred.map((item) => ({ code: item.reasonCode, partNumber: item.partNumber, evidenceIds: (item.sourceEvidence as JsonRecord[]).map((evidence) => evidence.evidenceId) })),
      ...series.filter((item) => item.runtimeCategory === null).map((item) => ({ code: item.runtimeMappingStatus, seriesKey: item.seriesKey, detail: item.runtimeMappingReason }))
    ],
    importResult: {
      confirmedPartNumbers,
      deferredCandidateStrings: deferred.map((item) => String(item.candidateString)).sort(compareText),
      blockedCandidateStrings: blocked.map((item) => String(item.candidateString)).sort(compareText),
      placeholderCount: templates.length,
      generatedPartNumbers: [],
      catalogProposal: 'NOT_IN_SC2_SCOPE'
    },
    catalogProposal: { status: 'NOT_IN_SC2_SCOPE', entries: [] },
    runtimeChanged: false,
    skuGenerationUsed: false
  }
  const contractCore = {
    contractVersion: 1,
    profileId: 'scientic-all-series-source-v1',
    manufacturer: 'Scientic',
    sourceMetadata: [verifiedSource, ...closedSkfb.sources],
    referenceSourceMetadata: records(bundle.sourceIndex.sources, 'source-index.sources')
      .filter((source) => source.sourceId === 'scientic-2025-all-series-workbook')
      .map((source) => ({
        sourceId: source.sourceId,
        path: source.path,
        sha256: source.sha256,
        role: 'DERIVED_TRANSCRIPTION_NAVIGATION_ONLY',
        authority: false
      })),
    tableDefinitions: makeTableDefinitionEvidence(bundle.definitions, String(verifiedSource.sha256)),
    coverageClaim: 'OBSERVED_SUBSET',
    series,
    grammarEvidence: { status: 'NOT_PRESENT_IN_SC1_SOURCE', records: [] },
    membershipPolicy: {
      directEvidenceOnly: true,
      requiresOfficialProductRowLocator: true,
      sc1ConfirmedSkuFlagInherited: false,
      codeTableCartesianGeneration: false,
      reviewReadbackMeansHumanVerified: false,
      fieldEligibility: ['reviewState === OK', 'usableForDownstream === true', 'normalizedValue !== null'],
      rejectedStates: ['REVIEW_REQUIRED', 'BLOCKED', 'UNKNOWN'],
      exactPrintedPartNumberRequired: true
    },
    crossSeriesConflicts: conflictRecords,
    sourceFindings,
    sourceDisagreements,
    preservedSkfbSupplementalMemberships: closedSkfb.memberships.map((item) => item.partNumber)
  }
  const corpusCore = {
    corpusVersion: 1,
    profileId: 'scientic-all-series-source-v1',
    expectedAuthority: 'OFFICIAL_SOURCE_ROW_EVIDENCE_AND_CLOSED_SI1_DIRECT_EVIDENCE',
    independentOfParserAndGenerator: true,
    membershipCases: memberships,
    excludedTemplateCases: templates,
    sourceDisagreementCases: sourceDisagreements,
    generatedCases: [],
    expectedCounts: {
      brochureCandidateCount: bundle.candidates.length,
      brochureConfirmedCount: brochureConfirmed.length,
      deferredCount: deferred.length,
      blockedCount: blocked.length,
      supplementalClosedSi1Count: closedSkfb.memberships.length,
      confirmedUniqueCount: confirmedPartNumbers.length,
      templateCount: templates.length,
      sourceDisagreementCount: sourceDisagreements.length,
      unresolvedDisagreementCount: unresolvedDivergenceCount,
      agentReadbackCount: readbackCount,
      humanVerifiedCount: 0
    }
  }
  const contract = { ...contractCore, fingerprint: fingerprint(contractCore) }
  const corpus = { ...corpusCore, fingerprint: fingerprint(corpusCore) }
  const report = { ...reportCore, contractFingerprint: contract.fingerprint, corpusFingerprint: corpus.fingerprint }
  const reportFingerprint = fingerprint(report)
  const summary = {
    series: series.length,
    brochureCandidates: bundle.candidates.length,
    confirmed: brochureConfirmed.length,
    deferred: deferred.length,
    blocked: blocked.length,
    templates: templates.length,
    supplementalClosedSi1: closedSkfb.memberships.length,
    allDirectConfirmedUnique: confirmedPartNumbers.length,
    unresolvedDivergences: unresolvedDivergenceCount,
    agentReadbacks: readbackCount
  }
  return {
    contract,
    corpus,
    report: { ...report, fingerprint: reportFingerprint },
    status: 'PARTIAL',
    fingerprint: fingerprint({ contract: contract.fingerprint, corpus: corpus.fingerprint, report: reportFingerprint }),
    summary
  }
}

export const scienticAllSeriesSourceAdapter: SourceBatchAdapter = {
  profileId: 'scientic-all-series',
  prepare(frontendRoot: string): SourceBatchOutput {
    return prepare(frontendRoot)
  }
}

// ────────────────────────── 独立 corpus 核对（供统一入口复用） ──────────────────────────

export interface IndependentCorpusMismatch {
  dimension: string
  expected: string | null
  actual: string | null
}

export interface IndependentCorpusCaseResult {
  caseId: string
  partNumber: string
  verdict: 'MATCH' | 'MISMATCH'
  mismatches: IndependentCorpusMismatch[]
}

export interface IndependentCorpusVerification {
  evidenceDigest: string
  checked: number
  cases: IndependentCorpusCaseResult[]
  counts: { MATCH: number; MISMATCH: number }
  passed: boolean
}

/** 独立重算的 membership 计数（不采用 adapter 产出的 membershipCase）。 */
interface IndependentlyDerivedCounts {
  brochureCandidateCount: number
  brochureConfirmedCount: number
  deferredCount: number
  blockedCount: number
  supplementalClosedSi1Count: number
  confirmedUniqueCount: number
  templateCount: number
  sourceDisagreementCount: number
  unresolvedDisagreementCount: number
  agentReadbackCount: number
  humanVerifiedCount: number
}

/**
 * 以 **SC-1 归档原始行**独立复核 batch 产出的 corpus。
 *
 * 不采用 adapter 生成的 membershipCase，而是按 SC-2 既有裁决规则
 * （来源上下文 / 印刷变体 / 字段可用性）从原始行重新推导 membership、confirmed 身份、
 * seriesKey 与字段阻断，再与产出 corpus 及 expectedCounts 逐项对照。
 *
 * 这是「独立 corpus 核对能力」在统一入口的绑定点：产出 corpus 由 adapter 生成，
 * 本函数只读取同一批已 pin 的 SC-1 原始输入并独立重算，因而能检出 adapter 转换缺陷
 * （例如把 confirmed/deferred/blocked 计数篡改、PN 身份漂移、字段阻断被放宽）。
 */
export function verifyScienticCorpusIndependently(
  frontendRoot: string,
  producedCorpus: unknown
): IndependentCorpusVerification {
  const { bundle, hashes } = loadPinnedInputs(frontendRoot)
  const indexes = assertSourceBundle(bundle)
  const corpus = record(producedCorpus, 'producedCorpus')
  const producedCases = records(corpus.membershipCases, 'producedCorpus.membershipCases')

  const mismatchesByKey = new Map<string, IndependentCorpusMismatch[]>()
  const recordMismatch = (key: string, dimension: string, expected: string | null, actual: string | null): void => {
    const list = mismatchesByKey.get(key) ?? []
    list.push({ dimension, expected, actual })
    mismatchesByKey.set(key, list)
  }

  const producedByPn = new Map<string, JsonRecord>()
  for (const item of producedCases) {
    const pn = String(item.candidateString)
    if (item.provenanceKind === 'CLOSED_SI1_DIRECT_SKU_EVIDENCE') continue
    if (item.provenanceKind !== 'OFFICIAL_BROCHURE_PRODUCT_ROW') {
      recordMismatch('inventory:' + pn, 'provenanceKind', 'REGISTERED_SOURCE', String(item.provenanceKind))
      continue
    }
    if (producedByPn.has(pn)) recordMismatch(pn, 'duplicateMembership', '1', 'MULTIPLE')
    producedByPn.set(pn, item)
  }

  const derivedStatus = new Map<string, MembershipStatus>()
  const derivedSeries = new Map<string, string | null>()
  const derivedFields = new Map<string, Map<string, { status: FieldStatus; usableValue: string | null }>>()

  for (const candidate of bundle.candidates) {
    const pn = candidate.partNumber
    const candidateRows = candidate.evidenceRowIds.map((rowId) => {
      const row = indexes.rowsById.get(rowId)
      if (!row) throw new ScienticSourceBatchInputError('Candidate source evidence was deleted: ' + rowId)
      return row
    })
    const contexts = [...new Set(candidateRows.map((row) => effectiveSeries(row, indexes.definitionsById).seriesKey))].sort(compareText)
    let status: MembershipStatus = 'CONFIRMED'
    if (contexts.some((seriesKey) => !(ALL_SERIES as readonly string[]).includes(seriesKey))) status = 'BLOCKED'
    else if (contexts.length > 1) status = 'BLOCKED'
    else if (candidateRows.some((row) => row.rawPartNumberAsPrinted !== null && row.rawPartNumberAsPrinted !== row.rawPartNumber)) {
      status = 'DEFERRED'
    }
    const seriesKey = contexts.length === 1 ? contexts[0] : null
    derivedStatus.set(pn, status)
    derivedSeries.set(pn, seriesKey)

    {
      const factsByField = new Map<string, Sc1FieldFact[]>()
      for (const row of candidateRows) {
        for (const fact of row.fieldFacts) {
          const list = factsByField.get(fact.field) ?? []
          list.push(fact)
          factsByField.set(fact.field, list)
        }
      }
      const fieldAuthorities = new Map<string, { status: FieldStatus; usableValue: string | null }>()
      for (const [field, facts] of factsByField) {
        const authority = independentlyReadFieldAuthority(facts)
        fieldAuthorities.set(field, { ...authority, usableValue: status === 'CONFIRMED' ? authority.usableValue : null })
      }
      derivedFields.set(pn, fieldAuthorities)
    }

    const produced = producedByPn.get(pn)
    if (!produced) {
      recordMismatch(pn, 'membership', status, null)
      continue
    }
    if (String(produced.membershipStatus) !== status) {
      recordMismatch(pn, 'membership', status, String(produced.membershipStatus))
    }
    const producedSeries = produced.seriesKey === null || produced.seriesKey === undefined ? null : String(produced.seriesKey)
    if (producedSeries !== seriesKey) recordMismatch(pn, 'seriesKey', seriesKey, producedSeries)
    const expectedPn = status === 'CONFIRMED' ? pn : null
    const producedPn = produced.partNumber === null || produced.partNumber === undefined ? null : String(produced.partNumber)
    if (producedPn !== expectedPn) recordMismatch(pn, 'partNumber', expectedPn, producedPn)
    const producedNormalized =
      produced.normalizedPartNumber === null || produced.normalizedPartNumber === undefined
        ? null
        : String(produced.normalizedPartNumber)
    if (producedNormalized !== expectedPn) recordMismatch(pn, 'normalizedPartNumber', expectedPn, producedNormalized)

    {
      const authorities = derivedFields.get(pn) ?? new Map<string, { status: FieldStatus; usableValue: string | null }>()
      const producedFields = Array.isArray(produced.fields) ? (produced.fields as JsonRecord[]) : []
      if (new Set(producedFields.map((entry) => entry.field)).size !== producedFields.length) {
        recordMismatch(pn, 'duplicateField', 'UNIQUE', 'DUPLICATE')
      }
      if (producedFields.length !== authorities.size) {
        recordMismatch(pn, 'fieldCount', String(authorities.size), String(producedFields.length))
      }
      for (const [field, authority] of authorities) {
        const producedField = producedFields.find((entry) => String(entry.field) === field)
        if (!producedField) {
          recordMismatch(pn, field, authority.status, null)
          continue
        }
        if (String(producedField.status) !== authority.status) {
          recordMismatch(pn, `${field}.status`, authority.status, String(producedField.status))
        }
        const producedValue =
          producedField.usableValue === null || producedField.usableValue === undefined
            ? null
            : String(producedField.usableValue)
        if (producedValue !== authority.usableValue) {
          recordMismatch(pn, `${field}.usableValue`, authority.usableValue, producedValue)
        }
      }
    }
  }

  for (const pn of producedByPn.keys()) {
    if (!bundle.candidates.some((candidate) => candidate.partNumber === pn)) {
      recordMismatch(pn, 'membership', null, 'UNEXPECTED')
    }
  }

  // 已关闭 SI-1 事实与手册候选分开对账，不以总数替代逐条证据。
  const closed = prepareClosedSkfbEvidence(frontendRoot).memberships
  const producedClosed = producedCases.filter((item) => item.provenanceKind === 'CLOSED_SI1_DIRECT_SKU_EVIDENCE')
  for (const expected of closed) {
    const pn = String(expected.candidateString)
    const matches = producedClosed.filter((item) => item.candidateString === pn)
    if (matches.length !== 1) recordMismatch('closed-si1:' + pn, 'membershipInventory', '1', String(matches.length))
    const actual = matches[0]
    if (!actual) continue
    for (const key of ['partNumber', 'normalizedPartNumber', 'membershipStatus', 'seriesKey', 'fields', 'sourceEvidence']) {
      if (fingerprint(actual[key]) !== fingerprint(expected[key])) {
        recordMismatch('closed-si1:' + pn, key, fingerprint(expected[key]), fingerprint(actual[key]))
      }
    }
  }
  for (const item of producedClosed) {
    if (!closed.some((expected) => expected.candidateString === item.candidateString)) {
      recordMismatch('closed-si1:' + String(item.candidateString), 'membership', null, 'UNEXPECTED')
    }
  }
  const counts = independentlyDeriveCounts(frontendRoot, bundle, derivedStatus)
  const producedExpected = isRecord(corpus.expectedCounts) ? corpus.expectedCounts : {}
  for (const [key, expected] of Object.entries(counts).sort(([left], [right]) => compareText(left, right))) {
    const actualRaw = producedExpected[key]
    const actual = typeof actualRaw === 'number' ? actualRaw : null
    if (actual !== expected) recordMismatch(`expectedCounts:${key}`, key, String(expected), actual === null ? null : String(actual))
  }

  const cases: IndependentCorpusCaseResult[] = []
  for (const candidate of bundle.candidates) {
    const pn = candidate.partNumber
    const mismatches = mismatchesByKey.get(pn) ?? []
    cases.push({
      caseId: 'scientic-corpus:' + pn,
      partNumber: pn,
      verdict: mismatches.length === 0 ? 'MATCH' : 'MISMATCH',
      mismatches
    })
  }
  for (const [key, mismatches] of [...mismatchesByKey.entries()].sort(([left], [right]) => compareText(left, right))) {
    if (bundle.candidates.some((candidate) => candidate.partNumber === key)) continue
    cases.push({ caseId: key, partNumber: key, verdict: 'MISMATCH', mismatches })
  }

  const verdictCounts = { MATCH: 0, MISMATCH: 0 }
  for (const item of cases) verdictCounts[item.verdict] += 1
  return { evidenceDigest: fingerprint(Object.fromEntries(Object.entries(hashes).sort(([left], [right]) => compareText(left, right)))), checked: bundle.candidates.length, cases, counts: verdictCounts, passed: verdictCounts.MISMATCH === 0 }
}

/** 独立 oracle 读取已归档字段，不调用 actual 的字段裁决生成函数。 */
function independentlyReadFieldAuthority(facts: readonly Sc1FieldFact[]): { status: FieldStatus; usableValue: string | null } {
  for (const status of ['BLOCKED', 'REVIEW_REQUIRED'] as const) {
    if (facts.some((fact) => fact.reviewState === status)) return { status, usableValue: null }
  }
  const qualified = facts.filter((fact) => fact.reviewState === 'OK' && fact.usableForDownstream && fact.normalizedValue !== null)
  const identities = new Set(qualified.map((fact) => JSON.stringify([fact.normalizedValue, fact.unit, fact.role, fact.conditions])))
  if (identities.size > 1) return { status: 'CONFLICT', usableValue: null }
  if (identities.size === 0) return { status: 'UNKNOWN', usableValue: null }
  return { status: 'AVAILABLE', usableValue: qualified[0].normalizedValue }
}

function independentlyDeriveCounts(
  frontendRoot: string,
  bundle: ScienticSourceBundle,
  derivedStatus: ReadonlyMap<string, MembershipStatus>
): IndependentlyDerivedCounts {
  const confirmedBrochure = bundle.candidates.filter((candidate) => derivedStatus.get(candidate.partNumber) === 'CONFIRMED')
  const closedSkfb = prepareClosedSkfbEvidenceCount(frontendRoot)
  const confirmedUnique = new Set<string>()
  for (const candidate of confirmedBrochure) confirmedUnique.add(candidate.partNumber)
  for (const pn of closedSkfb) confirmedUnique.add(pn)
  const sourceDisagreements = bundle.divergences
  return {
    brochureCandidateCount: bundle.candidates.length,
    brochureConfirmedCount: confirmedBrochure.length,
    deferredCount: bundle.candidates.filter((candidate) => derivedStatus.get(candidate.partNumber) === 'DEFERRED').length,
    blockedCount: bundle.candidates.filter((candidate) => derivedStatus.get(candidate.partNumber) === 'BLOCKED').length,
    supplementalClosedSi1Count: closedSkfb.length,
    confirmedUniqueCount: confirmedUnique.size,
    templateCount: bundle.templates.length,
    sourceDisagreementCount: sourceDisagreements.length,
    unresolvedDisagreementCount: sourceDisagreements.filter((item) => item.status === 'UNRESOLVED').length,
    agentReadbackCount: sourceDisagreements.filter((item) => item.status === 'RESOLVED_BY_AGENT_READBACK').length,
    humanVerifiedCount: 0
  }
}

/** 已关闭 SI-1（SKFB）补充来源的 confirmed PN 集合；与 batch 产出无关的独立证据。 */
function prepareClosedSkfbEvidenceCount(frontendRoot: string): string[] {
  const manifest = JSON.parse(readReplayFile(SCIENTIC_SKFB_MANIFEST, process.env, frontendRoot).toString('utf8')) as SeriesImportManifest
  return manifest.skuEvidence
    .filter((item): item is DirectSkuEvidence => item.kind !== 'NAMING_EXAMPLE')
    .map((item) => item.partNumber)
    .sort(compareText)
}

/**
 * 从已关闭 SI-1（SKFB）直证 manifest 读取 confirmed PN 的独立字段 expected。
 * 独立于 parser：字段来自原厂单品规格书直证，不由 parser 输出回填。
 */
export function closedSkfbParserExpectations(
  frontendRoot: string
): Array<{ partNumber: string; fields: Record<string, string | null> }> {
  const { memberships } = prepareClosedSkfbEvidence(frontendRoot)
  return memberships
    .map((item) => {
      const fields: Record<string, string | null> = {}
      const fieldList = Array.isArray(item.fields) ? (item.fields as JsonRecord[]) : []
      for (const field of fieldList) {
        if (String(field.status) !== 'AVAILABLE') continue
        const value = field.usableValue === null || field.usableValue === undefined ? null : String(field.usableValue)
        if (value === null) continue
        const evidence = Array.isArray(field.evidence) ? field.evidence as JsonRecord[] : []
        const unit = typeof evidence[0]?.unit === 'string' ? evidence[0].unit : null
        fields[String(field.field)] = unit !== null && !value.endsWith(unit) ? value + unit : value
      }
      return { partNumber: String(item.partNumber), fields }
    })
    .sort((left, right) => compareText(left.partNumber, right.partNumber))
}
