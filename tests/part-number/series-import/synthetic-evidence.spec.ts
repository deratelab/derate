/**
 * Original fictional fixture: no vendor values, reproduction, transcriptions or network.
 * The expected oracle is authored separately from the source manifest and never reads
 * prepare/parser results to construct expected membership or fields.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareSeriesImport } from '../../../tools/part-number-series-import/prepare'
import type { DirectSkuEvidence, SeriesImportManifest } from '../../../tools/part-number-series-import/types'
import { parseOracleCorpus, runOracleVerification } from '../../../tools/part-number-series-import/workflow/oracle'

const seriesKey = 'fictional-demo'
const source = 'Derate synthetic specimen, not a real component\nR1: FICTIONAL-F42, rating 42 V\nR2: FICTIONAL-G57, rating 57 V\n'
const sourceRef = { sourceId: 'authored-fixture', locator: 'fictional record table' }
const sha256 = createHash('sha256').update(source).digest('hex')
let root: string

function reportInput(): SeriesImportManifest {
  const documented = [
    { partNumber: 'FICTIONAL-F42', observed: '42 V', rating: '42' },
    { partNumber: 'FICTIONAL-G57', observed: '57 V', rating: '57' }
  ]
  return {
    schemaVersion: 1,
    seriesKey,
    manufacturer: 'Fictional Fixture Workshop',
    category: 'mlcc',
    series: 'Fictional F',
    scope: 'Original schematic examples created solely for tests',
    skuCoverageClaim: { kind: 'OBSERVED_SUBSET' },
    sources: [{
      sourceId: sourceRef.sourceId, path: 'authored.txt', sha256,
      title: 'Derate synthetic data; no vendor copyright', revision: 'fixture-A', scope: 'fictional table',
      origin: 'USER_PROVIDED_OFFICIAL'
    }],
    parserBinding: {
      mode: 'EXACT_ONLY', adapterPath: 'authored-adapter.ts', grammarEvidenceIds: ['sample-grammar']
    },
    grammarEvidence: [{
      evidenceId: 'sample-grammar', sourceRef, extractionMethod: 'MANUAL_TRANSCRIPTION',
      applicability: 'synthetic family',
      segments: [{ position: 1, label: 'family', meaning: 'fictional seed only', observedCodes: ['F', 'G'] }],
      constraints: ['Naming examples are not membership'],
      namingExamples: [{ rawText: 'FICTIONAL-EXAMPLE', sourceRef }]
    }],
    skuEvidence: documented.map((row, i) => ({
      evidenceId: 'invented-row-' + i, kind: 'PRODUCT_ROW', extractionMethod: 'MANUAL_TRANSCRIPTION',
      partNumber: row.partNumber, partNumberRef: sourceRef,
      fields: [{ field: 'voltage', rawValue: row.observed, normalizedValue: row.rating, unit: 'V', sourceRef }]
    }))
  }
}

function authorsOracle() {
  return {
    schemaVersion: 1, oracleId: 'independent-fictional-register', seriesKey,
    provenance: { method: 'IN_MEMORY_SYNTHETIC', reviewer: 'fixture author', note: 'No manufacturer source' },
    expectations: [
      { caseId: 'R1', partNumber: 'FICTIONAL-F42', expectMembership: 'CONFIRMED', fields: { voltage: '42' }, locator: 'authored row R1' },
      { caseId: 'R2', partNumber: 'FICTIONAL-G57', expectMembership: 'CONFIRMED', fields: { voltage: '57' }, locator: 'authored row R2' }
    ]
  }
}

function prepare(manifest = reportInput()) {
  return prepareSeriesImport(manifest, root).report
}

function measuredCases() {
  return prepare().confirmedSkuEvidence.records.map(row => ({
    partNumber: row.normalizedPartNumber,
    membership: 'CONFIRMED' as const,
    fields: Object.fromEntries(row.fields.map(field => [field.field, field.facts[0].normalizedValue])),
    evidenceIds: row.evidenceIds
  }))
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'derate-synthetic-evidence-'))
  writeFileSync(path.join(root, 'authored.txt'), source)
  writeFileSync(path.join(root, 'authored-adapter.ts'), '// Inert, synthetic binding fixture\n')
})
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('public fictional source and independent oracle', () => {
  it('binds bytes without learning expected fields from the parser; normalization is deterministic', () => {
    const first = prepare()
    expect(first.normalizedSourceMetadata.sources).toEqual([
      expect.objectContaining({ status: 'READY', sha256: sha256.toUpperCase(), byteLength: Buffer.byteLength(source) })
    ])
    expect(JSON.stringify(prepare())).toBe(JSON.stringify(first))
    expect(runOracleVerification(parseOracleCorpus(authorsOracle()), measuredCases(), seriesKey)).toMatchObject({
      passed: true, counts: { MATCH: 2, MISMATCH: 0, MISSING: 0, UNEXPECTED: 0 }
    })
  })

  it('quarantines a full-looking naming example and leaves observed membership partial', () => {
    const input = reportInput()
    input.skuEvidence.push({ evidenceId: 'name', kind: 'NAMING_EXAMPLE', extractionMethod: 'MANUAL_TRANSCRIPTION', rawText: 'FICTIONAL-EXAMPLE', sourceRef })
    const report = prepare(input)
    expect(report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(report.confirmedSkuEvidence.exclusions).toContainEqual({
      evidenceId: 'name', reasonCode: 'NAMING_EXAMPLE_NOT_SKU_MEMBERSHIP_EVIDENCE'
    })
    expect(report.corpusCases.find(row => row.rawValue === 'FICTIONAL-EXAMPLE')?.membership).toBe('UNCONFIRMED')
    expect(report.importResult.confirmedPartNumbers).toEqual(['FICTIONAL-F42', 'FICTIONAL-G57'])
  })

  it('stops confirming membership when actual source bytes are changed', () => {
    writeFileSync(path.join(root, 'authored.txt'), source + 'mutation\n')
    const report = prepare()
    expect(report.normalizedSourceMetadata.sources[0]).toMatchObject({ status: 'BLOCKED', reasonCode: 'SOURCE_HASH_MISMATCH' })
    expect(report.confirmedSkuEvidence.records).toEqual([])
    expect(report.importResult.confirmedPartNumbers).toEqual([])
  })

  it('quarantines conflicting field observations without suppressing an unaffected row', () => {
    const input = reportInput()
    const first = input.skuEvidence[0] as DirectSkuEvidence
    input.skuEvidence.push({ ...first, evidenceId: 'disputed', fields: [{ ...first.fields[0], normalizedValue: '53' }] })
    const report = prepare(input)
    expect(report.confirmedSkuEvidence.conflicts).toEqual([
      expect.objectContaining({ normalizedPartNumber: 'FICTIONAL-F42', fields: ['voltage'] })
    ])
    expect(report.importResult.confirmedPartNumbers).toEqual(['FICTIONAL-G57'])
  })

  it('finds counterexamples for independently wrong fields, missing membership, and unexpected membership', () => {
    const expected = authorsOracle()
    expected.expectations[0].fields.voltage = '900'
    const actual = measuredCases().slice(0, 1)
    actual.push({ partNumber: 'UNSEEN-FICTIONAL', membership: 'CONFIRMED', fields: {}, evidenceIds: [] })
    expect(runOracleVerification(parseOracleCorpus(expected), actual, seriesKey)).toMatchObject({
      passed: false, counts: { MATCH: 0, MISMATCH: 1, MISSING: 1, UNEXPECTED: 1 }
    })
  })

  it('never upgrades a declared completeness claim when extraction is incomplete', () => {
    const input = reportInput()
    input.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE', sourceRef, statement: 'Complete in theory only', completeSkuScopeStatement: 'rows R1-R4',
      declaredSkuListLocator: 'fictional table', extractionComplete: false, extractionBlockers: ['R3 and R4 absent']
    }
    expect(prepare(input).confirmedSkuEvidence).toMatchObject({
      coverage: 'OBSERVED_SUBSET', gaps: expect.arrayContaining([expect.objectContaining({ code: 'SOURCE_COMPLETENESS_UNPROVEN' })])
    })
  })
})

