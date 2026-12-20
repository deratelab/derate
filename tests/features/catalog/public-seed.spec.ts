import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import type { LocalCatalogDetail, LocalCatalogItem, LocalCatalogRecord } from '@/features/catalog-records/local-catalog'
import { hasLocalCatalogEvidence, localCatalogPartKey } from '@/features/catalog-records/local-catalog'
import { projectLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import type { PartCategory } from '@/domain/part-number/types'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { extractReversePassiveData } from '@/features/materials/calculator-linkage'
import { recommendationState } from '@/features/materials/candidate-display'
import { calculateDivider } from '@/features/calculator/presentation/resistor-network'
import { syntheticCatalogPair, syntheticCatalogSnapshot } from './native-fixture'

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const bundledBytes = readFileSync('src-tauri/resources/catalog/seed.zip')
const bundledZip = unzipSync(bundledBytes)
const bundledManifest = JSON.parse(Buffer.from(bundledZip['manifest.json']).toString('utf8'))
const bundledDocs = Buffer.from(bundledZip['documents.jsonl'])
  .toString('utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown>)
const bundledRecords = Buffer.from(bundledZip['parts.jsonl'])
  .toString('utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as LocalCatalogRecord)

function projectSeedRecords() {
  const archiveSha256 = sha256(bundledBytes)
  const pairs = bundledRecords.map((record) => {
    const { evidence, verification, ...slimRecord } = record as Record<string, unknown>
    void evidence
    void verification
    const item: LocalCatalogItem = {
      partKey: localCatalogPartKey(record.mfr, record.mpn),
      packageId: bundledManifest.packageId,
      version: bundledManifest.version,
      archiveSha256,
      usage: 'reference',
      origin: 'embedded',
      record: slimRecord as LocalCatalogRecord
    }
    const detail: LocalCatalogDetail = {
      ...item,
      record,
      documents: bundledDocs
    }
    return { item, detail }
  })
  return { pairs, ...syntheticCatalogSnapshot(pairs, { generation: 1 }) }
}

function searchSeed(category: PartCategory, coreValue: number) {
  const { snapshot } = projectSeedRecords()
  const { facts } = projectLocalCatalog(snapshot)
  return evaluateBusinessPool({
    request: {
      category,
      coreValue,
      capability: category === 'resistor' ? { tolerance: '±1%', power: 1 / 32 } : {},
      textTokens: []
    },
    facts,
    mode: 'spec',
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    enumerationComplete: true
  }).page(0, 5)
}

describe('Catalog 1.0 default public reference Seed', () => {
  it('matches the authored source document, 3-file ZIP integrity and all 15 reference parts', () => {
    expect(Object.keys(bundledZip).sort()).toEqual(['documents.jsonl', 'manifest.json', 'parts.jsonl'])
    expect(bundledManifest).toMatchObject({
      protocolVersion: 'derate.catalog/1.0',
      packageId: 'deratereference-seed',
      version: 'derate-reference-catalog-2',
      generatedAt: '2026-12-19T00:00:00Z'
    })
    for (const name of ['parts.jsonl', 'documents.jsonl']) {
      const payload = Buffer.from(bundledZip[name])
      expect(bundledManifest.files[name]).toEqual({ byteLength: payload.length, sha256: sha256(payload) })
    }

    const seedSource = JSON.parse(readFileSync('src-tauri/resources/catalog/seed-source.json', 'utf8')) as {
      packageId: string
      version: string
      generatedAt: string
      documents: Record<string, unknown>[]
      parts: LocalCatalogRecord[]
    }
    expect(seedSource.packageId).toBe(bundledManifest.packageId)
    expect(seedSource.version).toBe(bundledManifest.version)
    expect(seedSource.generatedAt).toBe(bundledManifest.generatedAt)
    expect(seedSource.parts).toEqual(bundledRecords)

    const evidence = readFileSync('docs/catalog-reference-seed.md')
    expect(evidence.includes(13)).toBe(false)
    const tableRows = evidence
      .toString('utf8')
      .split('\n')
      .filter((line) => line.startsWith('| DERATE-DEMO-'))
      .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))

    expect(bundledDocs).toHaveLength(1)
    expect(bundledDocs[0]).toMatchObject({
      id: 'reference-1000',
      docNo: 'DERATE-REFERENCE-1',
      revision: '2',
      docType: 'other',
      fileSha256: sha256(evidence)
    })
    expect(bundledRecords).toHaveLength(15)
    expect(bundledRecords.map((part) => part.mpn)).toEqual(tableRows.map((row) => row[0]))
    expect(
      bundledRecords.reduce<Record<string, number>>((counts, part) => {
        counts[part.schemaKey] = (counts[part.schemaKey] ?? 0) + 1
        return counts
      }, {})
    ).toEqual({ resistor: 8, mlcc: 4, inductor: 3 })

    const { pairs } = projectSeedRecords()
    for (const [index, part] of bundledRecords.entries()) {
      const [, packageCode, ...values] = tableRows[index]
      expect(part.packageCode).toBe(packageCode)
      const physical =
        packageCode === '0603'
          ? { lengthMm: 1.6, widthMm: 0.8 }
          : packageCode === '0805'
            ? { lengthMm: 2, widthMm: 1.25 }
            : { lengthMm: 5, widthMm: 5, heightMm: 3 }
      expect(part.physical).toEqual(physical)
      if (part.schemaKey === 'resistor') {
        const [resistanceOhm, tolerancePercent, ratedPowerW] = values.map(Number)
        expect(part.specs).toEqual({ resistanceOhm, tolerancePercent, ratedPowerW })
      } else if (part.schemaKey === 'mlcc') {
        const [capacitanceF, ratedVoltageV, tolerancePercent] = values.map(Number)
        expect(part.specs).toEqual({
          capacitanceF,
          ratedVoltageV,
          tolerancePercent,
          dielectric: values[3]
        })
      } else {
        expect(part.schemaKey).toBe('inductor')
        const [inductanceH, dcrOhm, ratedCurrentA, saturationCurrentA] = values.map(Number)
        expect(part.specs).toEqual({ inductanceH, dcrOhm, ratedCurrentA, saturationCurrentA })
      }
      expect(part.mfr).toBe('derate')
      expect(part.status).toBe('verified')
      expect(hasLocalCatalogEvidence(pairs[index].detail)).toBe(true)
    }
  })

  it.each([
    ['resistor', 10_000, 'DERATE-DEMO-R0603-10K'],
    ['mlcc', 1e-7, 'DERATE-DEMO-C0603-100N'],
    ['inductor', 10e-6, 'DERATE-DEMO-L5030-10U']
  ] as const)('finds the documented %s reference by canonical value while keeping embedded Seed read-only reference', (category, value, pn) => {
    const result = searchSeed(category, value)
    expect(result).toHaveLength(1)
    expect(result[0].fact.entry.partNumber).toBe(pn)
    expect(result[0].eligibleForVerifiedSelection).toBe(false)
    expect(recommendationState(result[0], true)).toBe('ineligible')
  })

  it('returns canonical R2 from an external selection 1.0 part and recalculates an independent divider result', () => {
    const pair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm（鼎声微电）',
      mpn: 'SYN-R0603-10K',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: '0603',
      specs: { resistanceOhm: 10_000, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const { snapshot } = syntheticCatalogSnapshot([pair])
    const baseFact = projectLocalCatalog(snapshot).facts[0]
    const hydratedFact = { ...baseFact, evidence: { ...baseFact.evidence, catalogDetail: pair.detail } }
    const [decision] = evaluateBusinessPool({
      request: {
        category: 'resistor',
        coreValue: 10_000,
        capability: { tolerance: '±1%', power: 1 / 32 },
        textTokens: []
      },
      facts: [hydratedFact],
      mode: 'spec',
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    }).page(0, 5)

    expect(recommendationState(decision, true)).toBe('recommended')
    expect(decision.automaticApplication).toBe(false)
    const { patch, binding } = extractReversePassiveData(decision, ['resistance', 'tolerance', 'power'])
    expect(binding).toMatchObject({ partNumber: 'SYN-R0603-10K', trust: 'catalog-verified' })
    expect(patch).toEqual({
      category: 'resistor',
      resistanceOhm: 10_000,
      tolerance: '±1%',
      ratedPowerW: 0.1
    })
    const actual = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: 26_100, r2: patch.resistanceOhm! }
    )
    expect(actual.voutActual).toBeCloseTo(3.32409972299, 9)
    expect(actual.r2PowerW).toBeCloseTo(0.001104963895, 9)
  })
})
