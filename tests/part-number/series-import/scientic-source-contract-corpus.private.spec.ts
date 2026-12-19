import { readEvidenceFile, readReplayFile } from '../../../tools/part-number-series-import/evidence-paths'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertPinnedSha256,
  isUsableFieldFact,
  resolveSourceFieldAuthority,
  scienticAllSeriesSourceAdapter,
  validateScienticSourceBundle,
  type ScienticSourceBundle
} from '../../../tools/part-number-series-import/adapters/scientic-all-series-source'

const frontendRoot = path.resolve(__dirname, '../../..')
const sourceDirectory = 'docs/maintenance/evidence/part-number/scientic-all-series-source'
const cliPath = path.join(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')
const temporaryDirectories: string[] = []

interface JsonRecord {
  [key: string]: unknown
}

interface MembershipCase extends JsonRecord {
  candidateString: string
  partNumber: string | null
  membershipStatus: 'CONFIRMED' | 'DEFERRED' | 'BLOCKED'
  seriesKey: string | null
  provenanceKind: string
  sourceEvidence: JsonRecord[]
  candidateIndexSeriesDisagrees?: boolean
}

interface SourceContract extends JsonRecord {
  series: Array<JsonRecord & {
    seriesKey: string
    sourceContextCandidateCount: number
    templateCount: number
    runtimeFieldGaps: Array<{ field: string; status: string }>
  }>
  crossSeriesConflicts: MembershipCase[]
  sourceDisagreements: JsonRecord[]
  grammarEvidence: { records: unknown[] }
}

interface SourceCorpus extends JsonRecord {
  membershipCases: MembershipCase[]
  excludedTemplateCases: Array<JsonRecord & { membershipStatus: string; partNumber: string }>
  generatedCases: unknown[]
  expectedCounts: JsonRecord
}

function readJson(fileName: string): JsonRecord {
  return JSON.parse(readReplayFile(sourceDirectory + '/' + fileName, process.env, frontendRoot).toString('utf8')) as JsonRecord
}

function readJsonLines(fileName: string): JsonRecord[] {
  return readEvidenceFile('docs/maintenance/evidence/part-number/scientic-all-series-source/' + fileName).toString('utf8')
    .split(/\r?\n/).filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as JsonRecord)
}

function bundle(): ScienticSourceBundle {
  return {
    sourceIndex: readJson('source-index.json'),
    seriesCoverage: readJson('series-coverage.json'),
    rows: readJsonLines('evidence-rows.jsonl') as unknown as ScienticSourceBundle['rows'],
    candidates: readJsonLines('confirmed-candidates.jsonl') as unknown as ScienticSourceBundle['candidates'],
    templates: readJsonLines('excluded-template-candidates.jsonl') as unknown as ScienticSourceBundle['templates'],
    definitions: readJsonLines('definitions.jsonl') as unknown as ScienticSourceBundle['definitions'],
    reviewFindings: readJsonLines('review-findings.jsonl'),
    reviewRecords: readJsonLines('review-records.jsonl'),
    divergences: readJsonLines('divergence-register.jsonl')
  }
}

function object(value: unknown): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object')
  return value as JsonRecord
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error('expected string array')
  return value as string[]
}

function independentlyResolveSeries(row: JsonRecord, definitions: Map<string, JsonRecord>): string {
  const definitionId = String(row.definitionId)
  const definition = definitions.get(definitionId)
  if (!definition) throw new Error('source row has no definition')
  const section = String(row.sectionSeriesRaw)
  const typeContext = String(row.typeContext)
  const banners = stringArray(definition.pageBannerSeriesNames ?? [])
  if (section === 'SWAI' && typeContext.endsWith('-B') && banners.includes('SWAI-B')) return 'SWAI-B'
  return section
}

function expectedDisposition(rows: JsonRecord[], definitions: Map<string, JsonRecord>): { membershipStatus: string; seriesKey: string | null } {
  const contexts = [...new Set(rows.map((row) => independentlyResolveSeries(row, definitions)))].sort()
  if (contexts.length > 1) return { membershipStatus: 'BLOCKED', seriesKey: null }
  if (rows.some((row) => row.rawPartNumberAsPrinted !== null && row.rawPartNumberAsPrinted !== row.rawPartNumber)) {
    return { membershipStatus: 'DEFERRED', seriesKey: contexts[0] ?? null }
  }
  return { membershipStatus: 'CONFIRMED', seriesKey: contexts[0] ?? null }
}

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'scientic-source-batch-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

// 正向核对只读同一来源批次。反例直接从各自的 bundle() 构造，CLI 仍独立回放两次。
const output = scienticAllSeriesSourceAdapter.prepare(frontendRoot)

describe('SC-2 Scientic deterministic source contract and independent corpus', () => {
  it('adjudicates every direct candidate from row-level source context and printed PN evidence', () => {
    const contract = output.contract as SourceContract
    const corpus = output.corpus as SourceCorpus
    const rows = readJsonLines('evidence-rows.jsonl')
    const candidateInventory = readJsonLines('confirmed-candidates.jsonl')
    const definitions = new Map(readJsonLines('definitions.jsonl').map((item) => [String(item.definitionId), item]))
    const sourceRowsById = new Map(rows.map((row) => [String(row.rowId), row]))
    const actual = corpus.membershipCases
      .filter((item) => item.provenanceKind === 'OFFICIAL_BROCHURE_PRODUCT_ROW')
      .map((item) => ({ candidateString: item.candidateString, membershipStatus: item.membershipStatus, seriesKey: item.seriesKey }))
      .sort((left, right) => left.candidateString.localeCompare(right.candidateString))
    const independentlyExpected = candidateInventory.map((candidate) => {
      const partNumber = String(candidate.partNumber)
      const rowIds = stringArray(candidate.evidenceRowIds)
      const candidateRows = rowIds.map((rowId) => {
        const row = sourceRowsById.get(rowId)
        if (!row) throw new Error('missing direct source row ' + rowId)
        return row
      })
      return { candidateString: partNumber, ...expectedDisposition(candidateRows, definitions) }
    }).sort((left, right) => left.candidateString.localeCompare(right.candidateString))

    expect(actual).toEqual(independentlyExpected)
    expect(actual).toHaveLength(1956)
    expect(actual.filter((item) => item.membershipStatus === 'CONFIRMED')).toHaveLength(1948)
    expect(actual.filter((item) => item.membershipStatus === 'DEFERRED')).toHaveLength(7)
    expect(actual.filter((item) => item.membershipStatus === 'BLOCKED')).toHaveLength(1)
    expect(contract.series).toHaveLength(22)
    expect(contract.series.reduce((count, item) => count + item.sourceContextCandidateCount, 0)).toBe(1955)
    expect(contract.series.filter((item) => item.runtimeCategory === 'inductor')).toHaveLength(15)
    expect(contract.series.filter((item) => item.runtimeMappingStatus === 'UNSUPPORTED_RUNTIME_MODEL')).toHaveLength(4)
    expect(contract.series.filter((item) => item.runtimeMappingStatus === 'TEMPLATE_ONLY_NO_EXACT_SKU')).toHaveLength(3)
    const sccb = contract.series.find((item) => item.seriesKey === 'SCCB')
    expect(sccb?.runtimeFieldGaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'size', status: 'UNKNOWN' }),
      expect.objectContaining({ field: 'tolerance', status: 'UNKNOWN' }),
      expect.objectContaining({ field: 'ratedCurrent', status: 'UNKNOWN' })
    ]))

    const conflict = corpus.membershipCases.find((item) => item.candidateString === 'SCHT0640-R15M')
    expect(conflict).toMatchObject({ membershipStatus: 'BLOCKED', partNumber: null, normalizedPartNumber: null, seriesKey: null })
    expect(conflict?.sourceEvidence.map((item) => object(item.locator).physicalPage)).toEqual([20, 43])
    const contextCorrected = corpus.membershipCases.find((item) => item.candidateString === 'SCCB0640-R22M')
    expect(contextCorrected).toMatchObject({ membershipStatus: 'CONFIRMED', seriesKey: 'SCCB', candidateIndexSeriesDisagrees: true })
    expect(object(contextCorrected?.sourceEvidence[0].seriesContext)).toMatchObject({ sc1DerivedSeriesKey: 'SCHT', sourceContextSeries: 'SCCB', sc1RowSeriesDisagrees: true })
    const spaced = corpus.membershipCases.find((item) => item.candidateString === 'SCCB0620-1R0M')
    expect(spaced).toMatchObject({ membershipStatus: 'DEFERRED', partNumber: null, normalizedPartNumber: null, seriesKey: 'SCCB' })
    expect(spaced?.sourceEvidence[0].partNumberObservation).toMatchObject({ asPrinted: 'SCCB0620 -1R0M' })
  })

  it('keeps 452 templates outside exact membership and leaves unsupported grammar empty', () => {
    const contract = output.contract as SourceContract
    const corpus = output.corpus as SourceCorpus
    expect(corpus.excludedTemplateCases).toHaveLength(452)
    expect(corpus.excludedTemplateCases.every((item) => item.membershipStatus === 'EXCLUDED_TEMPLATE')).toBe(true)
    expect(corpus.excludedTemplateCases.every((item) => item.normalizedPartNumber === null)).toBe(true)
    expect(new Set(corpus.excludedTemplateCases.map((item) => item.partNumber)).size).toBe(452)
    expect(corpus.membershipCases.some((item) => corpus.excludedTemplateCases.some((entry) => entry.partNumber === item.candidateString))).toBe(false)
    expect(contract.grammarEvidence.records).toEqual([])
    expect(corpus.generatedCases).toEqual([])
    expect(corpus.expectedCounts).toMatchObject({
      brochureCandidateCount: 1956,
      brochureConfirmedCount: 1948,
      deferredCount: 7,
      blockedCount: 1,
      supplementalClosedSi1Count: 4,
      confirmedUniqueCount: 1952,
      templateCount: 452,
      humanVerifiedCount: 0
    })
    expect(corpus.membershipCases.filter((item) => item.provenanceKind === 'CLOSED_SI1_DIRECT_SKU_EVIDENCE')).toHaveLength(4)
  })

  it('preserves field gates and never upgrades 43 agent readbacks to human verification', () => {
    const sourceBundle = bundle()
    const blockedRow = sourceBundle.rows.find((row) => row.rowId === 'SC1-P008-0003')
    if (!blockedRow) throw new Error('expected unresolved source row')
    const blockedFact = blockedRow.fieldFacts.find((fact) => fact.field === 'Isat Max')
    if (!blockedFact) throw new Error('expected blocked Isat field')
    expect(blockedFact.reviewState).toBe('BLOCKED')
    expect(isUsableFieldFact(blockedFact)).toBe(false)
    expect(isUsableFieldFact({ ...blockedFact, normalizedValue: '99', usableForDownstream: true })).toBe(false)
    expect(isUsableFieldFact({ ...blockedFact, reviewState: 'OK', usableForDownstream: false, normalizedValue: '99' })).toBe(false)
    expect(resolveSourceFieldAuthority([
      { role: 'primary_value', normalizedValue: '1.0', unit: 'uH', conditions: 'UNKNOWN', reviewState: 'OK', usableForDownstream: true },
      { role: 'primary_value', normalizedValue: null, unit: 'uH', conditions: 'UNKNOWN', reviewState: 'BLOCKED', usableForDownstream: false }
    ], true)).toEqual({ status: 'BLOCKED', usableValue: null })
    expect(resolveSourceFieldAuthority([
      { role: 'primary_value', normalizedValue: '1.0', unit: 'uH', conditions: 'UNKNOWN', reviewState: 'OK', usableForDownstream: true }
    ], false)).toEqual({ status: 'AVAILABLE', usableValue: null })

    const contract = output.contract as SourceContract
    const corpus = output.corpus as SourceCorpus
    expect(contract.sourceDisagreements).toHaveLength(774)
    expect(contract.sourceDisagreements.filter((item) => item.status === 'RESOLVED_BY_AGENT_READBACK')).toHaveLength(43)
    expect(contract.sourceDisagreements.filter((item) => item.status === 'UNRESOLVED')).toHaveLength(731)
    expect(contract.sourceDisagreements.every((item) => item.humanVerified === false)).toBe(true)
    expect(object(corpus.expectedCounts).humanVerifiedCount).toBe(0)
    const parent = corpus.membershipCases.find((item) => item.candidateString === 'SKFB141208-R24M')
    const sourceRow = parent?.sourceEvidence.find((item) => item.evidenceId === 'SC1-P008-0003')
    const exportedFact = (sourceRow?.fieldEvidence as JsonRecord[] | undefined)?.find((item) => item.field === 'Isat Max')
    expect(exportedFact).toMatchObject({ reviewState: 'BLOCKED', normalizedValue: null, sourceUsableForDownstream: false })
  })

  it('fails closed when source evidence is missing or SC-1 marks a candidate pre-confirmed', () => {
    const missingRowBundle = bundle()
    missingRowBundle.rows.pop()
    expect(() => validateScienticSourceBundle(missingRowBundle)).toThrow(/coverage drift/)

    const promotedBundle = bundle()
    promotedBundle.candidates[0].confirmedSku = true
    expect(() => validateScienticSourceBundle(promotedBundle)).toThrow(/promotion must not be inherited/)
    expect(() => assertPinnedSha256('0'.repeat(64), 'A'.repeat(64), 'test source')).toThrow(/SHA-256 drift/)
  })

  it('same source input yields byte-identical CLI artifacts and bypasses catalog proposal generation', () => {
    const firstDirectory = makeTemporaryDirectory()
    const secondDirectory = makeTemporaryDirectory()
    const command = [cliPath, 'source-batch', '--profile', 'scientic-all-series', '--out']
    const firstSummary = execFileSync(process.execPath, [...command, firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    const secondSummary = execFileSync(process.execPath, [...command, secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    expect(JSON.parse(firstSummary)).toEqual(JSON.parse(secondSummary))
    for (const fileName of ['source-contract.json', 'source-corpus.json', 'import-report.json']) {
      expect(readFileSync(path.join(secondDirectory, fileName)).equals(readFileSync(path.join(firstDirectory, fileName)))).toBe(true)
    }
    expect(() => readFileSync(path.join(firstDirectory, 'catalog-proposal.json'))).toThrow()
    expect(JSON.parse(firstSummary)).toMatchObject({ status: 'PARTIAL', summary: { series: 22, brochureCandidates: 1956, confirmed: 1948, deferred: 7, blocked: 1, templates: 452 } })
  })
})
