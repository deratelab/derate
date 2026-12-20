import { describe, it, expect } from 'vitest'
import schemas from '../../../src-tauri/catalog/parameters.json'
import { catalogPairFixture } from '../../features/catalog/record-fixture'
import {
  syntheticCatalogPair,
  syntheticCatalogSnapshot,
  syntheticSevenCategoryPairs
} from '../../features/catalog/native-fixture'
import { decimalKey } from '@/features/catalog-records/verification'
import { hasLocalCatalogEvidence, type LocalCatalogDetail } from '@/features/catalog-records/local-catalog'
import {
  hasVerifiedLocalCatalogFact,
  mayAuthorizeLocalCatalog,
  projectLocalCatalog,
  verifyLocalCatalogFact
} from '@/features/catalog-records/local-catalog-projection'
import {
  candidatePartKey,
  canonicalManufacturerName,
  resolveManufacturerId
} from '@/domain/part-number/manufacturer-policy'

const rule = {
  partNumber: 'GR0603F1000T5G00',
  manufacturerId: 'giantohm',
  categoryId: 'resistor',
  seriesCode: 'GR',
  fields: { resistanceOhm: '100', package: '0603', tolerance: '±1%', derivedPower: '0.1W' },
  assumptions: [],
  evidence: null
}

describe('Catalog 1.0 provenance and independent rule comparison', () => {
  it('compares canonical numeric fields and never rewrites the rule or stored item', () => {
    const { item } = catalogPairFixture('resistor')
    const before = JSON.stringify(item)
    const checked = verifyLocalCatalogFact(rule, item)
    expect(checked.state).toBe('matched')
    expect(checked.automaticApplication).toBe(false)
    expect(JSON.stringify(item)).toBe(before)
    expect(rule.fields.resistanceOhm).toBe('100')
  })

  it.each(['resistance', 'package', 'manufacturer', 'pn', 'category'] as const)(
    'retains %s conflicts without laundering rule values',
    (field) => {
      const { item } = catalogPairFixture('resistor')
      const changed =
        field === 'resistance'
          ? { ...rule, fields: { ...rule.fields, resistanceOhm: '101' } }
          : field === 'package'
            ? { ...rule, fields: { ...rule.fields, package: '0805' } }
            : field === 'manufacturer'
              ? { ...rule, manufacturerId: 'cctc' }
              : field === 'pn'
                ? { ...rule, partNumber: rule.partNumber.toLowerCase() }
                : { ...rule, categoryId: 'mlcc' }
      expect(verifyLocalCatalogFact(changed, item).state).toBe('conflict')
    }
  )

  it('keeps unmapped manufacturer relationships unknown rather than comparing null identities', () => {
    const { item } = catalogPairFixture('resistor', 0, { mfr: 'unmapped-maker', manufacturerName: 'Unmapped maker' })
    expect(verifyLocalCatalogFact(rule, item).state).toBe('unknown')
    expect(verifyLocalCatalogFact(rule, null).state).toBe('unknown')
  })

  it.each([
    ['0', '0e8'],
    ['0.0000001', '1e-7'],
    ['100.0', '1e2'],
    ['-25', '-2.5e1']
  ])('canonicalizes %s and %s without unit text', (a, b) =>
    expect(decimalKey(a)).toBe(decimalKey(b))
  )

  it.each(['NaN', 'Infinity', '10 Ω', '1e1001', '0x10'])(
    'rejects noncanonical decimal %s',
    (value) => expect(decimalKey(value)).toBeNull()
  )

  it('requires verified status, exact projection identity, hydrated detail and no rule conflict', () => {
    const pair = catalogPairFixture('resistor')
    const { snapshot } = syntheticCatalogSnapshot([pair])
    const base = projectLocalCatalog(snapshot).facts[0]
    const good = { ...base, evidence: { ...base.evidence, catalogDetail: pair.detail } }
    expect(hasVerifiedLocalCatalogFact(good)).toBe(true)
    for (const bad of [
      base,
      { ...good, source: 'rule-generated' as const },
      { ...good, identity: 'spoofed' },
      { ...good, entry: { ...good.entry, partNumber: 'other' } },
      { ...good, entry: { ...good.entry, manufacturer: 'Vishay' } },
      { ...good, entry: { ...good.entry, catalogPreferenceId: 'vishay' as const } },
      { ...good, entry: { ...good.entry, localCatalog: { ...good.entry.localCatalog!, manufacturerSlug: 'vishay' } } },
      { ...good, evidence: { ...good.evidence, ruleConflict: { state: 'conflict' } } },
      {
        ...good,
        evidence: {
          ...good.evidence,
          catalogDetail: { ...pair.detail, documents: [] }
        }
      },
      {
        ...good,
        evidence: {
          ...good.evidence,
          catalogDetail: {
            ...pair.detail,
            record: {
              ...pair.detail.record,
              evidence: [{ ...(pair.detail.record.evidence as Array<Record<string, unknown>>)[0], needsRecheck: true }]
            }
          }
        }
      }
    ]) {
      expect(hasVerifiedLocalCatalogFact(bad)).toBe(false)
    }
  })
})

describe('Catalog 1.0 seven-category parameter contract and manufacturer alias gates', () => {
  type ParamSchema = {
    key: string
    required: boolean
    minimum: number
    strictly_positive: boolean
    integer: boolean
    options: string[]
  }
  const parameterRegistry = schemas as Record<string, ParamSchema[]>

  it('covers all 51 registered parameter paths across seven categories, rejects null in physical/specs, and keeps IC opaque', () => {
    const pairs = syntheticSevenCategoryPairs()
    const categoryKeys = Object.keys(parameterRegistry)
    expect(new Set(categoryKeys)).toEqual(new Set(['resistor', 'mlcc', 'inductor', 'mcu', 'dcdc', 'ldo', 'charger']))

    const uniqueRegisteredPaths = new Set<string>()
    const coveredByPairs = new Set<string>()
    const allPairs = []

    for (const key of categoryKeys) {
      const pair = pairs[key as keyof typeof pairs]
      expect(pair.draft.item.record.status).toBe('draft')
      expect(pair.verified.item.record.status).toBe('verified')
      expect(hasLocalCatalogEvidence(pair.draft.detail)).toBe(false)
      expect(hasLocalCatalogEvidence(pair.verified.detail)).toBe(true)
      allPairs.push(pair.draft, pair.verified)

      for (const field of parameterRegistry[key]) {
        uniqueRegisteredPaths.add(field.key)
        const [section, name] = field.key.split('.')
        const sectionObj = (pair.verified.detail.record as Record<string, Record<string, unknown>>)[section]
        const value = sectionObj?.[name]
        if (field.required) expect(value, `${key}:${field.key}`).toBeDefined()
        expect(value, `${key}:${field.key}`).toBeDefined()
        expect(value, `${key}:${field.key}`).not.toBeNull()
        if (field.options.length > 0) {
          expect(field.options, `${key}:${field.key}`).toContain(value)
        } else {
          expect(typeof value, `${key}:${field.key}`).toBe('number')
          const num = value as number
          if (field.strictly_positive) expect(num, `${key}:${field.key}`).toBeGreaterThan(field.minimum)
          else expect(num, `${key}:${field.key}`).toBeGreaterThanOrEqual(field.minimum)
          if (field.integer) expect(Number.isInteger(num), `${key}:${field.key}`).toBe(true)
        }
        coveredByPairs.add(field.key)
      }

      const evidence = (pair.verified.detail.record.evidence as Array<{ coveredFields: string[] }>)[0]
      expect(evidence.coveredFields.length).toBeGreaterThan(0)
    }

    expect(uniqueRegisteredPaths.size).toBe(51)
    expect(coveredByPairs).toEqual(uniqueRegisteredPaths)

    // Dynamic customParams key coverage & missing dynamic key rejection
    const resistorDetail = pairs.resistor.verified.detail
    const resistorEvidence = (resistorDetail.record.evidence as Array<{ coveredFields: string[] }>)[0]
    expect(resistorEvidence.coveredFields).toContain('specs.customParams.pulse_rating_10us')
    const missingCustomCoverage: LocalCatalogDetail = {
      ...resistorDetail,
      record: {
        ...resistorDetail.record,
        evidence: [
          {
            ...resistorEvidence,
            coveredFields: resistorEvidence.coveredFields.filter((f) => f !== 'specs.customParams.pulse_rating_10us')
          }
        ]
      }
    }
    expect(hasLocalCatalogEvidence(missingCustomCoverage)).toBe(false)
    for (const extra of ['specs.customParams.missing', 'specs.customParams.pulse_rating_10us']) {
      const proof = { ...resistorEvidence, coveredFields: [...resistorEvidence.coveredFields, extra] }
      expect(hasLocalCatalogEvidence({
        ...resistorDetail,
        record: { ...resistorDetail.record, evidence: [proof] }
      }), extra).toBe(false)
    }
    for (const field of ['value', 'label', 'unit']) {
      const custom = { key: 'pulse_rating_10us', label: 'Pulse rating', value: '3.5 W', [field]: null }
      expect(hasLocalCatalogEvidence({
        ...resistorDetail,
        record: {
          ...resistorDetail.record,
          specs: { ...resistorDetail.record.specs as object, customParams: [custom] }
        }
      }), field).toBe(false)
    }

    // Explicit null inside physical or specs must be rejected, while omitted optional metadata stays valid
    const nullInSpecs: LocalCatalogDetail = {
      ...resistorDetail,
      record: {
        ...resistorDetail.record,
        specs: { ...(resistorDetail.record.specs as Record<string, unknown>), tolerancePercent: null }
      }
    }
    const nullInPhysical: LocalCatalogDetail = {
      ...resistorDetail,
      record: {
        ...resistorDetail.record,
        physical: { ...(resistorDetail.record.physical as Record<string, unknown>), lengthMm: null }
      }
    }
    expect(hasLocalCatalogEvidence(nullInSpecs)).toBe(false)
    expect(hasLocalCatalogEvidence(nullInPhysical)).toBe(false)

    // Optional metadata omitted vs null in projection, and IC categories remain opaque read-only
    const { snapshot } = syntheticCatalogSnapshot(allPairs, { generation: 5 })
    const facts = projectLocalCatalog(snapshot).facts
    for (const icKey of ['mcu', 'dcdc', 'ldo', 'charger'] as const) {
      const icFact = facts.find((f) => f.entry.category === icKey && f.entry.partNumber.endsWith('-VER'))
      expect(icFact?.parameterSupport, icKey).toBe('opaque')
      expect(mayAuthorizeLocalCatalog(icFact!)).toBe(false)
    }
    const omittedOptional = syntheticCatalogPair({
      mfr: 'giantohm',
      mpn: 'SYN-OMIT-OPT-01',
      schemaKey: 'resistor',
      status: 'verified',
      specs: { resistanceOhm: 100 }
    })
    expect(hasLocalCatalogEvidence(omittedOptional.detail)).toBe(true)
    const omittedFact = projectLocalCatalog(syntheticCatalogSnapshot([omittedOptional]).snapshot).facts[0]
    expect(omittedFact.entry.series).toBe('')
    expect(omittedFact.entry.description).toBe('')
    expect(omittedFact.entry.catalogLifecycle?.status).toBe('unknown')
  })

  it('maps only registered GiantOhm aliases, preserves display/preference IDs, and rejects display-vs-mfr conflicts', () => {
    const aliases = [
      'GiantOhm (鼎声微)',
      'GiantOhm(鼎声微电)',
      'GiantOhm (鼎声微电)',
      '  giantohm   (鼎声微电) ',
      'GiantOhm(鼎声)',
      'GiantOhm (鼎声)',
      'giantohm',
      'GiantOhm（鼎声微电）'
    ]
    for (const alias of aliases) {
      expect(resolveManufacturerId(alias, 'resistor')).toBe('giantohm')
      expect(canonicalManufacturerName(alias, 'resistor')).toBe('GiantOhm（鼎声微电）')
      expect(resolveManufacturerId(alias, 'mlcc')).toBeNull()
    }
    expect(candidatePartKey({ category: 'resistor', manufacturer: '  giantohm   (鼎声微电) ', partNumber: 'GR0603F10KT5G00' }))
      .toBe(candidatePartKey({ category: 'resistor', manufacturer: 'GiantOhm（鼎声微电）', partNumber: 'GR0603F10KT5G00' }))
    expect(resolveManufacturerId('GiantOhm mystery', 'resistor')).toBeNull()

    const matchingPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn: 'GR0603F1000T5G00',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: 'EIA-0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const matchingFact = projectLocalCatalog(syntheticCatalogSnapshot([matchingPair]).snapshot).facts[0]
    expect(matchingFact.entry.manufacturer).toBe('GiantOhm(鼎声微电)')
    expect(matchingFact.entry.catalogPreferenceId).toBe('giantohm')
    expect(mayAuthorizeLocalCatalog(matchingFact)).toBe(true)
    expect(verifyLocalCatalogFact(rule, matchingPair.item).state).toBe('matched')

    // Contradictory display name mapping to another registered resistor manufacturer must never be authorized
    const conflictingPair = syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'Vishay',
      mpn: 'GR0603F1000T5G00',
      schemaKey: 'resistor',
      status: 'verified',
      packageCode: 'EIA-0603',
      specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1 }
    })
    const conflictingFact = projectLocalCatalog(syntheticCatalogSnapshot([conflictingPair]).snapshot).facts[0]
    expect(conflictingFact.entry.localCatalog?.manufacturerConflict).toBe(true)
    expect(conflictingFact.entry.catalogPreferenceId).toBeUndefined()
    expect(mayAuthorizeLocalCatalog(conflictingFact)).toBe(false)
    expect(verifyLocalCatalogFact(rule, conflictingPair.item).state).toBe('unknown')
  })
})
