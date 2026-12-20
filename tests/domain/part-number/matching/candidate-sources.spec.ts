import { describe, it, expect } from 'vitest'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import type { CatalogSchemaKey } from '@/features/catalog-records/local-catalog'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../../../features/catalog/record-fixture'

describe('canonical Catalog 1.0 record adapters', () => {
  it('adapts all seven categories, preserving part keys, scalar parameters, documents and evidence', () => {
    const categories: CatalogSchemaKey[] = ['resistor', 'mlcc', 'inductor', 'mcu', 'dcdc', 'ldo', 'charger']
    const pairs = categories.map((category) => catalogPairFixture(category))
    const { facts } = catalogFactsFromPairs(pairs)
    expect(facts.map((f) => f.entry.category)).toEqual(categories)
    for (let i = 0; i < pairs.length; i++) {
      expect(facts[i].source).toBe('catalog-local')
      expect(facts[i].evidence.localCatalogItem).toEqual(pairs[i].item)
      expect(facts[i].entry.localCatalog?.partKey).toBe(pairs[i].item.partKey)
      expect(pairs[i].detail.documents).toHaveLength(1)
      expect((pairs[i].detail.record.evidence as Array<{ coveredFields: string[] }>)[0].coveredFields.length).toBeGreaterThan(0)
    }
    expect(facts.slice(0, 3).every((f) => f.parameterSupport === 'supported')).toBe(true)
    expect(facts.slice(3).every((f) => f.parameterSupport === 'opaque')).toBe(true)
  })

  it('preserves zero resistance and converts no parameter from misleading PN text', () => {
    const zero = catalogFactFixture('resistor', 1).fact
    expect(zero.entry.catalogResistorFacts?.resistanceOhm).toBe('0')
    const misleading = catalogFactFixture('resistor', 0, { overrides: { mpn: 'PN-999999' } }).fact
    expect(misleading.entry.catalogResistorFacts?.resistanceOhm).toBe('100')
  })

  it('keeps canonical capacitance, tolerance, voltage and dielectric with no scientific-unit ambiguity', () => {
    const entry = catalogFactFixture('mlcc', 1).fact.entry
    expect(entry.catalogFacts).toMatchObject({
      capacitanceF: '0.0000001',
      tolerancePercent: '10',
      ratedVoltageV: '50',
      dielectric: { code: 'X7R' }
    })
  })

  it('does not reinterpret junction or case temperatures as ambient', () => {
    const base = catalogPairFixture('resistor')
    const physical = { ...(base.detail.record.physical as Record<string, unknown>), operatingTemperatureReference: 'case' }
    const fact = catalogFactFixture('resistor', 0, { overrides: { physical } }).fact
    expect(fact.entry.catalogResistorFacts?.operatingTemperature).toBeNull()
  })

  it('never authorizes draft records and never upgrades bundled reference material', () => {
    const draft = catalogFactFixture('mlcc', 0, { overrides: { status: 'draft' } }).fact
    expect(mayAuthorizeLocalCatalog(draft)).toBe(false)
    const entry = catalogFactFixture('mlcc').fact.entry
    expect(bundledBusinessFacts([entry], { module: 'fixture', sha256: 'a'.repeat(64) })[0].source).toBe(
      'bundled-unverified'
    )
  })
})
