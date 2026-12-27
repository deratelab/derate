import { describe, expect, it } from 'vitest'
import { BusinessEngine } from '@/features/materials/engine'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { catalogAssociationKey } from '@/features/materials/catalog-association'
import {
  syntheticCatalogPair,
  syntheticCatalogSnapshot,
  syntheticVerifiedResistorCohort
} from '../catalog/native-fixture'
import { projectLocalCatalog, verifyLocalCatalogFact } from '@/features/catalog-records/local-catalog-projection'
import type { RuleCandidate } from '@/domain/part-number/rule-core/types'

const input = {
  kind: 'form' as const,
  input: {
    category: 'resistor' as const,
    fields: {
      resistance: '100Ω',
      package: '0603',
      tolerance: '1%',
      power: '0.1W',
      voltage: '',
      raw: ''
    }
  }
}

describe('Catalog 1.0 run-bound relationships, folding and conflict gates', () => {
  const localRun = (
    id: string,
    pairs: readonly ReturnType<typeof syntheticCatalogPair>[],
    generation = 1
  ) => {
    const projected = projectLocalCatalog(syntheticCatalogSnapshot(pairs, { generation }).snapshot)
    return {
      id,
      input,
      facts: projected.facts,
      catalogRules: projected.rules,
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      budgetMs: 10_000
    }
  }

  it('folds GR0603F100RT5G00 over rule duplicates, keeps field explanations and isolates old run details', async () => {
    const cohort = syntheticVerifiedResistorCohort()
    const matchPair = cohort.find((pair) => pair.item.record.mpn === 'GR0603F100RT5G00')!
    const catalogOnlyPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm（鼎声微电）',
      mpn: 'CATALOG-ONLY-100R',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: 'EIA-0603',
      specsSummary: 'Catalog-only documentation',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const pairs = [...cohort, catalogOnlyPair]
    const before = JSON.stringify(pairs)

    const engine = new BusinessEngine(materialRules)
    const view = await engine.run(localRun('local-A', pairs, 1), { aborted: false })
    const pool = engine.page(view.id, 0, 100)
    const matches = pool.filter((d) => d.fact.entry.partNumber === 'GR0603F100RT5G00')
    expect(matches).toHaveLength(1)
    expect(matches[0].fact.source).toBe('catalog-local')
    expect(matches[0].eligibleForVerifiedSelection).toBe(true)

    const detailPage = engine.catalogDetails(view.id, matches[0].fact.identity)
    expect(detailPage.items).toHaveLength(1)
    const detail = detailPage.items[0]
    expect(detail).toMatchObject({
      runId: 'local-A',
      candidateIdentity: matches[0].fact.identity,
      catalogIdentity: matches[0].fact.identity,
      state: 'matched',
      localCatalogItem: matchPair.item
    })
    expect(detail.fields.find((f) => f.field === 'package')).toMatchObject({
      rule: '0603',
      fact: 'EIA-0603',
      state: 'matched'
    })
    expect(detail.rule?.evidence.rule).toMatchObject({
      ruleId: expect.any(String),
      ruleVersion: expect.any(String),
      contentHash: expect.any(String)
    })
    expect(
      verifyLocalCatalogFact(detail.rule!.evidence.candidate as RuleCandidate, detail.localCatalogItem!).state
    ).toBe('matched')

    const catalogOnly = pool.find((d) => d.fact.entry.partNumber === 'CATALOG-ONLY-100R')!
    expect(catalogOnly.eligibleForVerifiedSelection).toBe(true)
    expect(engine.catalogDetails(view.id, catalogOnly.fact.identity).items[0]).toMatchObject({
      rule: null,
      state: 'unknown',
      fields: []
    })

    // Conflict when tolerance changes to 0.5%: still folded to 1 item, ineligible for selection
    const conflictedPairs = cohort.map((pair) =>
      pair.item.record.mpn === 'GR0603F100RT5G00'
        ? syntheticCatalogPair({
            mfr: 'giantohm',
            manufacturerName: 'GiantOhm(鼎声微电)',
            mpn: 'GR0603F100RT5G00',
            schemaKey: 'resistor',
            status: 'verified',
            packageCode: 'EIA-0603',
            specs: { resistanceOhm: 100, tolerancePercent: 0.5, ratedPowerW: 0.1 }
          })
        : pair
    )
    const conflictView = await engine.run(localRun('local-conflict', conflictedPairs, 2), { aborted: false })
    const folded = engine.page(conflictView.id, 0, 100).filter((d) => d.fact.entry.partNumber === 'GR0603F100RT5G00')
    expect(folded).toHaveLength(1)
    expect(folded[0].eligibleForVerifiedSelection).toBe(false)
    expect(folded[0].fact.evidence.ruleConflict).toBeTruthy()
    const conflictDetail = engine.catalogDetails(conflictView.id, folded[0].fact.identity).items[0]
    expect(conflictDetail.state).toBe('conflict')
    expect(conflictDetail.fields.find((f) => f.field === 'tolerancePercent')).toMatchObject({
      state: 'conflict',
      rule: '1',
      fact: 0.5
    })
    expect(conflictDetail.fields.find((f) => f.field === 'ratedPowerW')?.state).toBe('matched')

    // Old run details remain intact after newer generation runs and fail after release
    expect(engine.catalogDetails(view.id, matches[0].fact.identity).items[0]).toEqual(detail)
    expect(JSON.stringify(pairs)).toBe(before)
    expect(() => engine.catalogDetails(view.id, 'forged')).toThrow('candidate-unavailable')
    engine.release(view.id)
    expect(() => engine.catalogDetails(view.id, matches[0].fact.identity)).toThrow('pool-not-found')
  })

  it('retains opaque IC details and missing package unknown state in 1.0 catalogDetails', async () => {
    const engine = new BusinessEngine(materialRules)
    const opaquePair = syntheticCatalogPair({
      mfr: 'synthetic-ic',
      manufacturerName: 'Synthetic Semi',
      mpn: 'CATALOG-MCU-10',
      schemaKey: 'mcu',
      status: 'verified',
      packageCode: 'LQFP48',
      specsSummary: 'LQFP48 Cortex-M4F 256KB',
      specs: { flashBytes: 262144 }
    })
    const opaqueView = await engine.run(
      { ...localRun('local-opaque', [opaquePair], 3), input: { kind: 'parse', partNumber: 'CATALOG-MCU-10' } },
      { aborted: false }
    )
    const opaqueFact = engine.opaquePage(opaqueView.id, 0, 10)[0]
    expect(engine.catalogDetails(opaqueView.id, opaqueFact.identity).items[0]).toMatchObject({
      state: 'opaque',
      localCatalogItem: opaquePair.item
    })

    const missingPkgPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn: 'GR0603F100RT5G00',
      schemaKey: 'resistor',
      status: 'verified',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const missingView = await engine.run(
      {
        ...localRun('local-missing-pkg', [missingPkgPair], 4),
        input: { ...input, input: { ...input.input, fields: { ...input.input.fields, package: '' } } }
      },
      { aborted: false }
    )
    const missingFact = engine.page(missingView.id, 0, 100).find(
      (d) => d.fact.source === 'catalog-local' && d.fact.entry.partNumber === 'GR0603F100RT5G00'
    )!
    expect(
      engine.catalogDetails(missingView.id, missingFact.fact.identity).items[0].fields.find((f) => f.field === 'package')
    ).toMatchObject({ state: 'unknown', fact: null })
  })

  it('rejects invalid page limits and never matches suffix, case or unmapped manufacturer keys', async () => {
    const basePair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn: 'GR0603F100RT5G00',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: '0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const suffixPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn: 'GR0603F100RT5G00-suffix',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: '0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const lowerPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn: 'gr0603f100rt5g00',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: '0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const unknownVendorPair = syntheticCatalogPair({
      mfr: 'unknown-vendor',
      manufacturerName: 'unknown-vendor',
      mpn: 'GR0603F100RT5G00',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: '0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const pairs = [basePair, suffixPair, lowerPair, unknownVendorPair]
    const projected = projectLocalCatalog(syntheticCatalogSnapshot(pairs, { generation: 5 }).snapshot)
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run(localRun('bounds', pairs, 5), { aborted: false })
    const exact = engine.page(view.id, 0, 100).find(
      (d) => d.fact.source === 'catalog-local' && d.fact.entry.partNumber === 'GR0603F100RT5G00'
    )!
    expect(engine.catalogDetails(view.id, exact.fact.identity, 0, 10).totalCount).toBe(1)
    expect(() => engine.catalogDetails(view.id, exact.fact.identity, 0, 21)).toThrow('page-invalid')
    const unknownFact = projected.facts.find((f) => f.entry.localCatalog?.manufacturerSlug === 'unknown-vendor')!
    expect(catalogAssociationKey(unknownFact)).toBeNull()
    expect(
      catalogAssociationKey({ ...exact.fact, entry: { ...exact.fact.entry, category: 'mlcc' } })
    ).not.toBe(catalogAssociationKey(exact.fact))
  })
})
