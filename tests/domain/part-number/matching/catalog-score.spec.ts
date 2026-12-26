import { describe, expect, it } from 'vitest'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { SpecScoreField } from '@/domain/part-number/types'
import {
  evaluateBusinessPool,
  type BusinessFact
} from '@/features/materials/part-number/candidate-evaluation'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { automaticAssessment, explicitFit } from '@/features/materials/part-number/candidate-ranking'
import { readBomDecisionScore } from '@/features/materials/part-number/bom-decision'
import { parseBareDcrValue, parseDcrValue } from '@/shared/units/component-units'
import { catalogFactFixture } from '../../../features/catalog/record-fixture'

const resistor = catalogFactFixture('resistor').fact
const capacitor = (ratedVoltageV: number) =>
  catalogFactFixture('mlcc', 1, {
    overrides: {
      lifecycleStatus: 'active',
      mpn: 'CAP-' + ratedVoltageV,
      specs: { capacitanceF: 1e-7, tolerancePercent: 10, dielectric: 'X7R', ratedVoltageV }
    }
  }).fact
const coil = catalogFactFixture('inductor', 0, {
  overrides: { specs: { inductanceH: 1e-6, tolerancePercent: 20, dcrOhm: 0.1, ratedCurrentA: 1.5 } }
}).fact
const withDcr = (dcr: string): BusinessFact => ({
  identity: 'text-coil',
  source: 'bundled-unverified',
  parameterSupport: 'supported',
  evidence: {},
  entry: {
    category: 'inductor',
    manufacturer: 'Scientic',
    partNumber: 'TEXT-COIL',
    series: '',
    keywords: [],
    description: '',
    specs: { inductance: '1μH', size: '0603', tolerance: '±20%', ratedCurrent: '1.5A', dcr }
  }
})

const coilRequest: CandidateRequest = {
  category: 'inductor',
  coreValue: 1e-6,
  textTokens: [],
  capability: { dcrLimit: 0.1 }
}

function pool(request: CandidateRequest, facts: BusinessFact[], fields: SpecScoreField[]) {
  return evaluateBusinessPool({
    request,
    mode: 'spec',
    facts,
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    enumerationComplete: true,
    explicitlySubmittedFields: new Set(fields)
  })
}

const matrices = [
  {
    category: 'resistor',
    coreValue: 100,
    fact: resistor,
    tolerance: '±1%',
    fields: ['package', 'tolerance', 'power'],
    denominator: 90
  },
  {
    category: 'mlcc',
    coreValue: 1e-7,
    fact: capacitor(16),
    tolerance: '±10%',
    fields: ['package', 'tolerance', 'voltage', 'dielectric'],
    denominator: 100
  },
  {
    category: 'inductor',
    coreValue: 1e-6,
    fact: coil,
    tolerance: '±20%',
    fields: ['package', 'tolerance', 'dcr', 'current'],
    denominator: null
  }
] as const

for (const { category, coreValue, fact, tolerance, fields, denominator } of matrices) {
  describe(category + ' submitted specifications', () => {
    it.each(Array.from({ length: 2 ** fields.length }, (_, mask) => mask))(
      'compares optional field mask %i',
      (mask) => {
        const submitted: SpecScoreField[] = [
          'value',
          ...fields.filter((_, index) => mask & (1 << index))
        ]
        const has = (field: SpecScoreField) => submitted.includes(field)
        const request: CandidateRequest = {
          category,
          coreValue,
          textTokens: [],
          package: has('package') ? '0603' : undefined,
          dielectric: has('dielectric') ? 'X7R' : undefined,
          capability: {
            tolerance: has('tolerance') ? tolerance : undefined,
            power: has('power') ? 0.1 : undefined,
            voltage: has('voltage') ? 16 : undefined,
            dcrLimit: has('dcr') ? 0.1 : undefined,
            current: has('current') ? { rated: 1.5 } : undefined
          }
        }
        const weight = 60 + 10 * (submitted.length - 1)
        // Equivalent text has the same electrical score but no catalog authorization.
        for (const candidate of category === 'inductor' ? [fact, withDcr('100mΩ')] : [fact]) {
          const [row] = pool(request, [candidate], submitted).page(0, 1)
          const catalog = candidate === fact
          const score = row.comparison.specMatch!
          const expected = weight / (denominator ?? weight)
          expect(score.score).toBe(expected)
          expect(explicitFit(row, request)).toMatchObject({
            required: submitted.length, met: submitted.length, equal: submitted.length, fit: 1,
            coverage: denominator ? weight / denominator : null
          })
          expect(score.breakdown.map((item) => item.field)).toEqual(
            denominator ? ['value', ...fields] : submitted
          )
          expect(
            score.breakdown.filter((item) => item.explicitlySubmitted).map((item) => item.field)
          ).toEqual(submitted)
          for (const item of score.breakdown) {
            expect(item.requested).toBe(has(item.field))
            expect(item.status).toBe(has(item.field) ? 'met' : 'unknown')
          }
          expect(score.coverage).toBe(denominator ? weight / denominator : undefined)
          expect(score.submittedScore).toBe(denominator ? 1 : undefined)
          expect(row.comparison.capabilityReasons.map((reason) => reason.field)).toEqual([])
          expect(row.compatible).toBe(true)
          expect(row.eligibleForVerifiedSelection).toBe(catalog)
          const pendingVoltage = category === 'mlcc' && !has('voltage')
          expect(automaticAssessment(row, request)).toMatchObject({
            allowed: catalog && !pendingVoltage,
            reason: pendingVoltage ? 'voltage-required' : catalog ? null : 'reference'
          })
          const decision = readBomDecisionScore({ category, ...score }).score!
          expect(decision).toBe(category === 'mlcc' ? 1 : expected)
          expect(row.eligibleForVerifiedSelection && decision >= 0.9).toBe(
            catalog && (category !== 'resistor' || mask === 7)
          )
          expect(row.automaticApplication).toBe(false)
        }
      }
    )
  })
}

describe('winding resistance limits', () => {
  it.each([
    ['99.999mΩ', 'met'],
    ['100mΩ', 'met'],
    ['DCR 0.1Ω', 'met'],
    ['100.001mΩ', 'unmet'],
    ['0.1Ω', 'met'],
    ['直流电阻：0.1Ω', 'met'],
    ['-20mΩ', 'unknown'],
    ['100mΩjunk', 'unknown'],
    ['DCR 0.1Ω 1mΩ', 'unknown'],
    ['', 'unknown'],
    ['invalid', 'unknown'],
    ['0mΩ', 'unknown']
  ] as const)('compares "%s" against 100 milliohms', (text, status) => {
    const request: CandidateRequest = {
      category: 'inductor',
      coreValue: 1e-6,
      textTokens: [],
      capability: { dcrLimit: 0.1 }
    }
    const [row] = pool(request, [withDcr(text)], ['value', 'dcr']).page(0, 1)
    expect(row.comparison.specMatch?.breakdown.find((item) => item.field === 'dcr')?.status).toBe(
      status
    )
    expect(row.compatible).toBe(status === 'met')
    expect(row.eligibleForVerifiedSelection).toBe(false)
  })
  it('distinguishes a known DCR field from free resistance text', () => {
    expect(coil.entry.specs.dcr).toBe('0.1Ω')
    expect(parseDcrValue('0.1Ω')).toBe(0.1)
    expect(parseBareDcrValue('0.1Ω')).toBe(0)
    expect(parseBareDcrValue('100mΩ')).toBe(0.1)
  })
})

it.each(['tolerance', 'voltage'] as const)(
  'retains different voltage risks at equal MLCC coverage with %s',
  (field) => {
    const request: CandidateRequest = {
      category: 'mlcc',
      coreValue: 1e-7,
      package: '0603',
      dielectric: 'X7R',
      textTokens: [],
      capability: field === 'voltage' ? { voltage: 16 } : { tolerance: '±10%' }
    }
    const rows = pool(request, [50, 6.3, 16].map(capacitor), [
      'value',
      'package',
      'dielectric',
      field
    ]).page(0, 3)
    expect(rows.map((row) => row.fact.entry.partNumber).sort()).toEqual([
      'CAP-16',
      'CAP-50',
      'CAP-6.3'
    ])
    for (const row of rows) {
      const unmet = field === 'voltage' && row.fact.entry.partNumber === 'CAP-6.3'
      expect(row.comparison.specMatch).toMatchObject({
        score: unmet ? 0.8 : 0.9,
        coverage: 0.9,
        submittedScore: unmet ? 80 / 90 : 1
      })
      expect(row.eligibleForVerifiedSelection).toBe(!unmet)
      expect(row.comparison.capabilityReasons.map((reason) => reason.field)).toEqual(
        unmet ? ['voltage'] : []
      )
      expect(
        row.comparison.specMatch?.breakdown.find((item) => item.field === field)?.relation
      ).toBe(
        unmet
          ? 'not-satisfied'
          : field === 'voltage' && row.fact.entry.partNumber === 'CAP-50'
            ? 'satisfied-different'
            : 'equal'
      )
    }
  }
)

it.each([undefined, null, Number.NaN, Infinity, -Infinity])(
  'never substitutes composite score for invalid MLCC hit rate %s',
  (submittedScore) => {
    expect(
      readBomDecisionScore({
        category: 'mlcc',
        basis: 'mlcc-fixed-100-v1',
        score: 1,
        submittedScore
      })
    ).toMatchObject({ score: null, diagnostic: expect.stringContaining('MLCC') })
  }
)

it('rejects MLCC scoring metadata on a resistor', () => {
  expect(
    readBomDecisionScore({
      category: 'resistor',
      basis: 'mlcc-fixed-100-v1',
      score: 1,
      submittedScore: 1
    })
  ).toMatchObject({ score: null, diagnostic: expect.stringContaining('不一致') })
})

it.each([
  [{ category: 'mlcc', basis: 'mlcc-fixed-100-v1', score: 0.7, submittedScore: 1 }, 1],
  [
    { category: 'resistor', basis: 'resistor-fixed-90-v1', score: 80 / 90, submittedScore: 1 },
    80 / 90
  ],
  [{ category: 'inductor', score: 60 / 70 }, 60 / 70],
  [{ category: 'mlcc', score: 0.7, submittedScore: 1 }, 0.7],
  [{ category: 'resistor', score: 0 }, 0],
  [{ category: 'inductor', score: null }, null],
  [{ category: 'mlcc' }, null],
  [{ category: 'resistor', score: NaN }, null]
] as const)('reads the historical decision metric for %j', (input, score) => {
  expect(readBomDecisionScore(input).score).toBe(score)
})

it.each([false, true])(
  'keeps missing catalog voltage independent of the matching TCC code (requested: %s)',
  (required) => {
    const fact = catalogFactFixture('mlcc', 1, {
      overrides: {
        lifecycleStatus: 'active',
        specs: { capacitanceF: 1e-7, tolerancePercent: 10, dielectric: 'X7R' }
      }
    }).fact
    const request: CandidateRequest = {
      category: 'mlcc',
      coreValue: 1e-7,
      package: '0603',
      dielectric: 'X7R',
      textTokens: [],
      capability: required ? { voltage: 16 } : {}
    }
    const [row] = pool(
      request,
      [fact],
      required ? ['value', 'package', 'dielectric', 'voltage'] : ['value', 'package', 'dielectric']
    ).page(0, 1)
    expect(
      row.comparison.specMatch?.breakdown.find((item) => item.field === 'voltage')
    ).toMatchObject({ requested: required, status: 'unknown' })
    expect(row.compatible).toBe(!required)
    expect(row.eligibleForVerifiedSelection).toBe(!required)
  }
)

it.each([0.099999, 0.1, 0.100001])(
  'compares projected and labelled DCR equally at %s ohms',
  (dcrOhm) => {
    const fact = catalogFactFixture('inductor', 0, {
      overrides: { specs: { inductanceH: 1e-6, dcrOhm } }
    }).fact
    const request: CandidateRequest = {
      category: 'inductor',
      coreValue: 1e-6,
      textTokens: [],
      capability: { dcrLimit: 0.1 }
    }
    const compare = (candidate: BusinessFact) =>
      pool(request, [candidate], ['value', 'dcr'])
        .page(0, 1)[0]
        .comparison.specMatch?.breakdown.find((item) => item.field === 'dcr')?.status
    expect(compare(fact)).toBe(dcrOhm > 0.1 ? 'unmet' : 'met')
    expect(compare(withDcr('DCR ' + dcrOhm + 'Ω'))).toBe(dcrOhm > 0.1 ? 'unmet' : 'met')
  }
)

it.each([0, 1e-12, 0.09999999999999999, 0.1, 0.10000000000000002])(
  'uses the catalog DCR %s even when the display value disagrees',
  (dcrOhm) => {
    const { fact } = catalogFactFixture('inductor', 0, {
      overrides: { specs: { inductanceH: 1e-6, dcrOhm } }
    })
    const copy = structuredClone(fact)
    copy.entry.specs.dcr = dcrOhm > 0.1 ? '1mΩ' : '900mΩ'
    const [row] = pool(coilRequest, [copy], ['value', 'dcr']).page(0, 1)
    const met = dcrOhm <= 0.1
    expect(row.comparison.specMatch?.breakdown.find((item) => item.field === 'dcr')).toMatchObject({
      actual: String(dcrOhm) + 'Ω',
      status: met ? 'met' : 'unmet'
    })
    expect(row.comparison.specMatch?.score).toBe(met ? 1 : 60 / 70)
    expect(row.eligibleForVerifiedSelection).toBe(met)
    expect(row.comparison.capabilityReasons.map((reason) => reason.field)).toEqual(
      met ? [] : ['dcr']
    )
  }
)

it.each([undefined, null, -1, NaN, Infinity, '0.1'])(
  'keeps absent or invalid catalog DCR %s unknown without using display text',
  (dcrOhm) => {
    const { fact } = catalogFactFixture('inductor', 0, {
      overrides: { specs: { inductanceH: 1e-6, ...(dcrOhm === undefined ? {} : { dcrOhm }) } }
    })
    const copy = structuredClone(fact)
    copy.entry.specs.dcr = '1mΩ'
    const [row] = pool(coilRequest, [copy], ['value', 'dcr']).page(0, 1)
    expect(row.comparison.specMatch?.score).toBe(60 / 70)
    expect(row.comparison.capabilityReasons).toMatchObject([{ field: 'dcr', actual: 'unknown' }])
    expect(row.eligibleForVerifiedSelection).toBe(false)
  }
)

it('preserves decoded DCR below the decimal display range without granting rule trust', () => {
  const candidate = parsedBusinessFact({
    category: 'inductor',
    manufacturer: 'Scientic',
    series: 'TEST',
    partNumber: 'TEXT-COIL',
    ruleId: 'test-coil',
    ruleVersion: '1',
    contentHash: '0'.repeat(64),
    sourceModule: 'test-coil',
    patternIndex: 0,
    provenance: 'rule-parsed',
    skuVerified: false,
    parameters: [
      { name: '感值', value: '1μH', description: '' },
      { name: 'DCR', value: '0.00000001Ω', description: '' }
    ]
  })
  expect(candidate.entry.catalogInductorFacts).toBeUndefined()
  expect(candidate.entry.specs.dcr).toBe('0.00000001Ω')
  const [row] = pool(coilRequest, [candidate], ['value', 'dcr']).page(0, 1)
  expect(row.comparison.specMatch?.score).toBe(1)
  expect(row.eligibleForVerifiedSelection).toBe(false)
})

it('never promotes display text to a catalog DCR when the projection is absent', () => {
  const legacy = structuredClone(coil)
  delete legacy.entry.catalogInductorFacts
  legacy.entry.specs.dcr = '1mΩ'
  const [row] = pool(coilRequest, [legacy], ['value', 'dcr']).page(0, 1)
  expect(row.comparison.capabilityReasons).toMatchObject([{ field: 'dcr', actual: 'unknown' }])
  expect(row.eligibleForVerifiedSelection).toBe(false)
})

it('separates catalogInductorFacts from rule and text sources and preserves legacy snapshots', () => {
  const catalogFact = catalogFactFixture('inductor', 0, {
    overrides: { mpn: 'COIL-SAME-KEY', specs: { inductanceH: 1e-6, dcrOhm: 0.1 } }
  }).fact
  const ruleFact = parsedBusinessFact({
    category: 'inductor',
    manufacturer: 'Scientic',
    series: 'SKFB',
    partNumber: 'COIL-RULE-ONLY',
    ruleId: 'scientic-skfb',
    ruleVersion: '1',
    contentHash: '0'.repeat(64),
    sourceModule: 'test-coil',
    patternIndex: 0,
    provenance: 'rule-parsed',
    skuVerified: false,
    parameters: [
      { name: '感值', value: '1μH', description: '' },
      { name: 'DCR', value: '100mΩ', description: '' }
    ]
  })
  const legacyTextFact = withDcr('100mΩ')

  expect(catalogFact.entry.catalogInductorFacts).toEqual({ dcrOhm: 0.1 })
  expect(ruleFact.entry.catalogInductorFacts).toBeUndefined()
  expect(ruleFact.entry.specs.dcr).toBe('0.1Ω')
  expect(legacyTextFact.entry.catalogInductorFacts).toBeUndefined()

  const [catRow] = pool(coilRequest, [catalogFact], ['value', 'dcr']).page(0, 1)
  const [ruleRow] = pool(coilRequest, [ruleFact], ['value', 'dcr']).page(0, 1)
  const [legacyRow] = pool(coilRequest, [legacyTextFact], ['value', 'dcr']).page(0, 1)
  expect(catRow.comparison.specMatch?.score).toBe(1)
  expect(ruleRow.comparison.specMatch?.score).toBe(1)
  expect(legacyRow.comparison.specMatch?.score).toBe(1)
  expect(catRow.eligibleForVerifiedSelection).toBe(true)
  expect(ruleRow.eligibleForVerifiedSelection).toBe(false)
  expect(legacyRow.eligibleForVerifiedSelection).toBe(false)

  // Same-key catalog missing DCR stays unknown even when a rule with DCR exists for the same key
  const missingCatalog = catalogFactFixture('inductor', 0, {
    overrides: { mpn: 'COIL-SAME-KEY', specs: { inductanceH: 1e-6 } }
  }).fact
  missingCatalog.entry.specs.dcr = '1mΩ'
  const sameKeyRule = {
    ...ruleFact,
    identity: 'rule:same-key',
    entry: { ...ruleFact.entry, partNumber: 'COIL-SAME-KEY' }
  }
  expect(missingCatalog.entry.catalogInductorFacts).toEqual({ dcrOhm: null })
  const [ownedRow] = pool(coilRequest, [missingCatalog, sameKeyRule], ['value', 'dcr']).page(0, 10)
  expect(ownedRow.fact.source).toBe('catalog-local')
  expect(ownedRow.comparison.specMatch?.score).toBe(60 / 70)
  expect(ownedRow.comparison.capabilityReasons).toMatchObject([{ field: 'dcr', actual: 'unknown' }])
  expect(ownedRow.eligibleForVerifiedSelection).toBe(false)
})
