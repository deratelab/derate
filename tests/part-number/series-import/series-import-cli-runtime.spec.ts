import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  MembershipRecordInput,
  SupplementalSource
} from '../../../tools/part-number-series-import/field-defaults-override'

interface CliRuntime {
  loadSupplement: (root: string, relativePath: string) => SupplementalSource
  assertSupplementVerified: (supplement: SupplementalSource, root: string) => void
  resolvePartFields: (
    record: MembershipRecordInput,
    supplement: SupplementalSource,
    options: {
      frontendRoot: string
      sourceBindings: readonly { sourceId: string; sha256: string }[]
    }
  ) => {
    inScope: boolean
    resolutions: Array<{
      specField: string | null
      status: string
      specString: string | null
      selected: { factId: string; origin: string } | null
    }>
  }
}

interface CatalogProposalReport {
  applied: boolean
  resolutionFingerprint: string
  packageDefaults?: {
    supplementIds: string[]
    pilot: Array<{
      partNumber: string
      fieldStatus: Record<string, string>
      effectiveSpecs: Record<string, string>
      fieldResolutions: Array<{ key: string; status: string; specString: string | null }>
    }>
  }
}

const root = path.resolve(__dirname, '../../..')
const requireCjs = createRequire(import.meta.url)
const { loadToolModule } = requireCjs('../../../tools/shared/cli-bundle.cjs') as {
  loadToolModule: (root: string, entry: string) => unknown
}

const partNumber = 'FICTIONAL-RUNTIME-1'
const sourceBytes = 'Authored fictional fixture source, not a manufacturer document.\n'
const sourceSha256 = createHash('sha256').update(sourceBytes).digest('hex').toUpperCase()
const record: MembershipRecordInput = {
  partNumber,
  normalizedPartNumber: partNumber,
  seriesKey: 'FICTIONAL-SERIES',
  membershipStatus: 'CONFIRMED',
  sourceEvidence: [],
  fields: []
}

const fixtureRoots: string[] = []
afterEach(() => {
  for (const fixtureRoot of fixtureRoots.splice(0)) {
    rmSync(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function writeSupplementFixture(fixtureRoot: string): void {
  writeFileSync(path.join(fixtureRoot, 'authored-source.txt'), sourceBytes)
  writeFileSync(
    path.join(fixtureRoot, 'supplement.v1.json'),
    JSON.stringify({
      schemaVersion: 1,
      supplementId: 'fictional-runtime-supplement',
      task: 'public regression fixture',
      manufacturer: 'Fictional Workshop',
      sourceSeriesKey: 'FICTIONAL-SERIES',
      source: {
        sourceId: 'authored-fixture-source',
        path: 'authored-source.txt',
        sha256: sourceSha256,
        byteLength: Buffer.byteLength(sourceBytes),
        title: 'Authored synthetic evidence used only for tests',
        specNo: 'FIXTURE-1',
        revision: 'A',
        effectiveDate: '2026-01-01',
        origin: 'AUTHORED_TEST_FIXTURE',
        extractionMethod: 'MANUAL_TRANSCRIPTION',
        reviewLevel: 'FIXTURE',
        reviewMethod: 'FIXTURE',
        humanVerified: false
      },
      scope: {
        manufacturer: 'Fictional Workshop',
        sourceSeriesKey: 'FICTIONAL-SERIES',
        productCode: 'FICTIONAL',
        dimensionCode: '2520',
        featureType: 'TYPE',
        specialSuffix: null,
        packageNominal: '2520',
        applicablePartNumbers: [partNumber],
        scopeStatement: 'Authored fixture scope',
        scopeLocator: 'invented section 1',
        unprovenDimensions: [],
        crossVersionNote: 'Authored fixture only'
      },
      facts: [
        {
          factId: 'fictional-runtime:size:body-nominal',
          field: 'size',
          role: 'body_dimension_nominal',
          valueKind: 'NOMINAL',
          rawValue: '3.7×2.1',
          normalizedValue: '3.7×2.1',
          unit: 'mm',
          conditions: 'authored fixture condition',
          bounds: null,
          version: 'A',
          locator: 'invented table row 1',
          applicability: 'SERIES_PACKAGE_DEFAULT',
          applicablePartNumbers: [partNumber],
          projectableToCatalog: true,
          reviewState: 'OK',
          usableForDownstream: true,
          reviewLevel: 'FIXTURE',
          reviewMethod: 'FIXTURE',
          evidenceClass: 'AUTHORED_TEST_FIXTURE',
          overrideOf: null,
          notes: ['authored fixture fact']
        }
      ],
      excludedFromProjection: [],
      confirmations: [],
      reviewState: 'OK',
      usableForDownstream: true
    })
  )
}

function writeCliFixture(): string {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'derate-cli-runtime-'))
  fixtureRoots.push(fixtureRoot)
  const tools = 'tools/part-number-series-import'
  cpSync(path.join(root, tools), path.join(fixtureRoot, tools), { recursive: true })
  mkdirSync(path.join(fixtureRoot, 'tools/shared'), { recursive: true })
  cpSync(path.join(root, 'tools/shared/cli-bundle.cjs'), path.join(fixtureRoot, 'tools/shared/cli-bundle.cjs'))
  symlinkSync(path.join(root, 'node_modules'), path.join(fixtureRoot, 'node_modules'), 'junction')
  symlinkSync(path.join(root, 'src'), path.join(fixtureRoot, 'src'), 'junction')
  writeFileSync(
    path.join(fixtureRoot, tools, 'adapters', 'scientic-all-series-source.ts'),
    `const contract = {
  series: [{
    seriesKey: 'FICTIONAL-SERIES',
    runtimeCategory: 'inductor',
    runtimeMappingStatus: 'SOURCE_FAMILY_MAPPED',
    runtimeMappingReason: 'Authored synthetic adapter',
    sourceContextCandidateCount: 1,
    templateCount: 0,
    sc1CandidateCount: 1,
    membershipCounts: { confirmed: 1, deferred: 0, blocked: 0, crossSeriesConflicts: 0 }
  }],
  sourceMetadata: [{ sourceId: 'authored-fixture-source', sha256: '${sourceSha256}' }]
}
const corpus = {
  membershipCases: [{
    caseId: 'synthetic-runtime-1',
    provenanceKind: 'AUTHORED_TEST_FIXTURE',
    candidateString: '${partNumber}',
    partNumber: '${partNumber}',
    normalizedPartNumber: '${partNumber}',
    membershipStatus: 'CONFIRMED',
    reasonCode: 'AUTHORED_TEST_FIXTURE',
    seriesKey: 'FICTIONAL-SERIES',
    sourceContextSeries: ['FICTIONAL-SERIES'],
    sourceEvidence: [],
    fields: []
  }],
  excludedTemplateCases: []
}
export const scienticAllSeriesSourceAdapter = {
  profileId: 'scientic-all-series',
  prepare() {
    return { status: 'PARTIAL', fingerprint: 'AUTHORED-SYNTHETIC-BATCH', summary: {}, contract, corpus, report: { status: 'PARTIAL' } }
  }
}
export function closedSkfbParserExpectations() { return [] }
export function verifyScienticCorpusIndependently() { throw new Error('not used by catalog-batch') }
`
  )
  writeSupplementFixture(fixtureRoot)
  return fixtureRoot
}

describe('series-import CLI 单一模块图', () => {
  it('真实 CLI 子进程经单一模块图消费合法 supplement 并产出完整 packageDefaults 报告', () => {
    const fixtureRoot = writeCliFixture()
    const env = { ...process.env }
    delete env.DERATE_EVIDENCE_DIR
    const result = spawnSync(
      process.execPath,
      [
        path.join(fixtureRoot, 'tools/part-number-series-import/cli/series-import.cjs'),
        'catalog-batch',
        '--profile',
        'scientic-all-series',
        '--supplements',
        'supplement.v1.json',
        '--out',
        'out'
      ],
      { cwd: fixtureRoot, encoding: 'utf8', env }
    )
    expect(result.error).toBeUndefined()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const proposal = JSON.parse(
      readFileSync(path.join(fixtureRoot, 'out', 'catalog-proposal.json'), 'utf8')
    ) as CatalogProposalReport
    expect(proposal.applied).toBe(false)
    expect(proposal.resolutionFingerprint).toMatch(/^[A-F0-9]{64}$/)
    expect(proposal.packageDefaults?.supplementIds).toEqual(['fictional-runtime-supplement'])
    const pilot = proposal.packageDefaults?.pilot.find((item) => item.partNumber === partNumber)
    expect(pilot?.fieldStatus.size).toBe('AVAILABLE')
    expect(pilot?.effectiveSpecs.size).toBe('3.7×2.1mm')
    expect(pilot?.fieldResolutions.find((item) => item.key === 'size')).toMatchObject({
      status: 'AVAILABLE',
      specString: '3.7×2.1mm'
    })
  })

  it('经 CLI 加载链登记的合法 supplement 通过验证器，未登记伪造对象与漂移归档 fail-closed 拒绝', () => {
    const fixtureRoot = writeCliFixture()
    const runtime = loadToolModule(
      fixtureRoot,
      path.join(fixtureRoot, 'tools/part-number-series-import/cli/runtime.ts')
    ) as CliRuntime
    const supplement = runtime.loadSupplement(fixtureRoot, 'supplement.v1.json')
    expect(() => runtime.assertSupplementVerified(supplement, fixtureRoot)).not.toThrow()

    const resolution = runtime.resolvePartFields(record, supplement, {
      frontendRoot: fixtureRoot,
      sourceBindings: [{ sourceId: supplement.source.sourceId, sha256: supplement.source.sha256 }]
    })
    expect(resolution.inScope).toBe(true)
    expect(resolution.resolutions.find((item) => item.specField === 'size')).toMatchObject({
      status: 'AVAILABLE',
      specString: '3.7×2.1mm',
      selected: {
        factId: 'fictional-runtime:size:body-nominal',
        origin: 'SUPPLEMENT_DEFAULT'
      }
    })

    const forged: SupplementalSource = {
      ...supplement,
      facts: supplement.facts.map((fact) => ({ ...fact }))
    }
    expect(() => runtime.assertSupplementVerified(forged, fixtureRoot)).toThrow(/not verified/)
    expect(() =>
      runtime.resolvePartFields(record, forged, {
        frontendRoot: fixtureRoot,
        sourceBindings: [{ sourceId: supplement.source.sourceId, sha256: supplement.source.sha256 }]
      })
    ).toThrow(/not verified/)

    writeFileSync(path.join(fixtureRoot, 'authored-source.txt'), `${sourceBytes}tampered\n`)
    expect(() => runtime.assertSupplementVerified(supplement, fixtureRoot)).toThrow(/SHA-256 drift/)
  })
})
