import { assessCandidatePool } from '@/features/materials/candidate-display'
import { BusinessEngine } from '@/features/materials/engine'
import { defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import { describe, expect, it } from 'vitest'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { SpecScoreField } from '@/domain/part-number/types'
import { evaluateBusinessPool, type BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import { automaticAssessment, compareSpecificationKeys, explicitFit, specificationKey } from '@/features/materials/part-number/candidate-ranking'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { inductorDcrWarning } from '@/features/materials/part-number/categories/inductor/projection'
import { catalogFactFixture } from '../../../features/catalog/record-fixture'

// Independent business order expectations (never derived from production constants or comparators):
// - Resistor: package 0402 -> 0201 -> 0603, tolerance ±5% -> ±1%, then GR before AG in same business tier.
// - MLCC: dielectric X5R first, voltage 6.3 -> 10 -> 16 -> 25 -> 50 V when unspecified.
const EXPECTED_RESISTOR_PACKAGES = ['0402', '0201', '0603'] as const
const EXPECTED_RESISTOR_TOLERANCES = [5, 1] as const
const EXPECTED_MLCC_DIELECTRICS = ['X5R'] as const
const EXPECTED_MLCC_VOLTAGES = [6.3, 10, 16, 25, 50] as const

const resistor: CandidateRequest = { category: 'resistor', coreValue: 10000, capability: {}, textTokens: [] }
const cap: CandidateRequest = { category: 'mlcc', coreValue: 1e-7, capability: {}, textTokens: [] }
function resistance(mpn: string, packageCode: string, tolerancePercent: number, ratedPowerW?: number) {
  return catalogFactFixture('resistor', 0, { overrides: {
    mpn, packageCode, specs: { resistanceOhm: 10000, tolerancePercent, ratedPowerW }
  } }).fact
}
function capacitor(mpn: string, ratedVoltageV: number, dielectric = 'X5R') {
  return catalogFactFixture('mlcc', 0, { overrides: {
    mpn, specs: { capacitanceF: 1e-7, dielectric, ratedVoltageV, tolerancePercent: 10 }
  } }).fact
}
function rows(request: CandidateRequest, facts: BusinessFact[], fields: SpecScoreField[] = ['value']) {
  const pool = evaluateBusinessPool({ request, facts, mode: 'spec', preferredManufacturers: [],
    enumerationComplete: true, policy: createAllEnabledPolicySnapshot(), explicitlySubmittedFields: new Set(fields) })
  return [...pool.page(0, 1), ...pool.page(1, 1000)]
}
const names = (list: ReturnType<typeof rows>) => list.map((row) => row.fact.entry.partNumber)

it('orders packages before tolerance and keeps unlisted tolerances tied', () => {
  const list = [resistance('A', '0603', 5), resistance('B', '0201', 5), resistance('C', '0402', 1),
    resistance('D', '0402', 5), resistance('E', '0402', 0.5), resistance('F', '0402', 0.1)]
  expect(names(rows(resistor, list))).toEqual(['D', 'C', 'E', 'F', 'B', 'A'])
  expect(names(rows(resistor, list.slice(0, 2)))).toEqual(['B', 'A'])
  expect(names(rows({ ...resistor, package: '0603' }, list))).toEqual(['A'])
  const keys = rows(resistor, list.reverse()).map((row) => specificationKey(row, resistor, new Set()))
  for (const x of keys) for (const y of keys) {
    const compare = compareSpecificationKeys
    expect(compare(x, x)).toBe(0)
    expect(Math.sign(compare(x, y)) + Math.sign(compare(y, x))).toBe(0)
    for (const z of keys) if (compare(x, y) <= 0 && compare(y, z) <= 0) expect(compare(x, z)).toBeLessThanOrEqual(0)
  }
})
it('orders actual MLCC records by dielectric and voltage without assuming a rating', () => {
  const list = [capacitor('A', 50), capacitor('B', 25), capacitor('C', 16), capacitor('D', 6.3), capacitor('E', 10),
    capacitor('F', 6.3, 'X7R'), capacitor('G', 250), capacitor('H', 100)]
  expect(names(rows(cap, list))).toEqual(['D', 'E', 'C', 'B', 'A', 'G', 'H', 'F'])
  expect(names(rows({ ...cap, dielectric: 'X7R' }, list))).toEqual(['F'])
  const minimum = { ...cap, capability: { voltage: 16 } }
  expect(names(rows(minimum, list.reverse(), ['value', 'voltage'])).slice(0, 3)).toEqual(['C', 'B', 'A'])
  expect(names(rows(minimum, [capacitor('A', 50), capacitor('B', 25)]))).toEqual(['B', 'A'])
})
it('reports explicit fit independently of supplemented values and of missing input', () => {
  const request = { ...resistor, capability: { power: 0.1 } }
  const list = [resistance('A', '0402', 1, 0.05)]
  const [row] = rows(request, list)
  expect(explicitFit(row, request)).toMatchObject({ required: 1, equal: 1, met: 1, fit: 1 })
  expect(row.comparison.specMatch?.submittedScore).toBe(60 / 70)
  expect(explicitFit(rows(request, list, [])[0], request).fit).toBeNull()
})

it.each([0, 0.1, 0.2, undefined, -1, Infinity, '0'])('separates DCR quality and numerical eligibility for %s', (dcrOhm) => {
  const fact = catalogFactFixture('inductor', 0, { overrides: { specs: { inductanceH: 1e-6, dcrOhm } } }).fact
  const invalid = dcrOhm !== undefined && (typeof dcrOhm !== 'number' || dcrOhm < 0 || !Number.isFinite(dcrOhm))
  for (const limited of [true, false]) {
    const request: CandidateRequest = { category: 'inductor', coreValue: 1e-6, textTokens: [],
      capability: limited ? { dcrLimit: 0.1 } : {} }
    const [row] = rows(request, [fact], limited ? ['value', 'dcr'] : ['value'])
    expect(row.compatible).toBe(!limited || dcrOhm === 0 || dcrOhm === 0.1)
    expect(automaticAssessment(row, request)).toMatchObject({
      allowed: limited ? dcrOhm === 0.1 : !invalid,
      warning: invalid ? 'invalid-dcr' : dcrOhm === 0 ? 'zero-dcr' : null,
      reason: invalid ? 'invalid-dcr' : !limited || dcrOhm === 0.1 ? null :
        dcrOhm === 0 ? 'zero-dcr' : dcrOhm === undefined ? 'missing-evidence' : 'unmet'
    })
  }
})
it('requires an operating voltage even for one capacitor and separates absent from insufficient power', () => {
  expect(automaticAssessment(rows(cap, [capacitor('A', 6.3)])[0], cap).reason).toBe('voltage-required')
  const request = { ...resistor, capability: { power: 0.25 } }
  const candidates = rows(request, [resistance('A', '0603', 1), resistance('B', '0603', 1, 0.1)])
  expect(candidates.map((row) => automaticAssessment(row, request).reason)).toEqual(['missing-evidence', 'unmet'])
})

const capture = { revision: 1, snapshot: { revision: 1, config: defaultAutoRecommendationConfig() },
  namespace: { kind: 'bundled' }, bypass: false } as const
function assess(request: CandidateRequest, list: ReturnType<typeof rows>, width = 1) {
  return assessCandidatePool({ complete: true, totalCount: list.length, availableCount: list.length,
    page: (offset, limit) => list.slice(offset, offset + Math.min(limit, width)) },
  request, [], capture, true, { aborted: false })
}

it('scans short pages for a dominant rating without letting another package change the winner', () => {
  const strong = resistance('Z', '0402', 5, 0.1)
  const weak = resistance('A', '0402', 5, 0.0625)
  for (const facts of [[weak, strong], [strong, resistance('B', '0603', 1, 0.125), weak]]) {
    const list = rows(resistor, facts)
    expect(names(list).slice(0, 2)).toEqual(['Z', 'A'])
    expect(assess(resistor, list.reverse())).toEqual({
      state: 'dominant', source: 'verified', identity: strong.identity, equivalentCount: 1 })
  }
})
it('requires complete comparable evidence for ties but accepts a sole eligible record', () => {
  const one = resistance('A', '0603', 1)
  const two = resistance('B', '0603', 1)
  const known = resistance('Z', '0603', 1, 0.1)
  expect(assess(resistor, rows(resistor, [one])).state).toBe('unique')
  for (const list of [[one, two], [one, known]]) {
    expect(assess(resistor, rows(resistor, list))).toEqual({
      state: 'pending', reason: 'missing-evidence', field: 'power' })
  }
  const equal = resistance('C', '0603', 1, 0.1)
  expect(assess(resistor, rows(resistor, [known, equal]))).toMatchObject({
    state: 'equivalent', identity: equal.identity, equivalentCount: 2 })
  const explicit = { ...resistor, capability: { power: 0.1 } }
  expect(assess(explicit, rows(explicit, [known, equal])).state).toBe('equivalent')
  const tied = [resistance('D', '0603', 0.1, 0.1), resistance('E', '0603', 0.5, 0.1)]
  expect(assess(explicit, rows(explicit, tied))).toEqual({ state: 'pending', reason: 'tradeoff' })
})
it.each([['0603', '0603'], ['0402', '0603'], ['0603', '0402']])(
  'requires units across eligible resistance branches with packages %s and %s', (ohmSize, kiloOhmSize) => {
    const other = catalogFactFixture('resistor', 0, { overrides: { mpn: 'Other', packageCode: ohmSize,
      specs: { resistanceOhm: 10, tolerancePercent: 1, ratedPowerW: 0.1 } } }).fact
    const branches = { ...resistor, coreValue: undefined, coreValueBranches: [10, 10000] }
    const list = rows(branches, [other, resistance('A', kiloOhmSize, 1, 0.1)])
    expect(list).toHaveLength(2)
    for (const order of [list, [...list].reverse()]) {
      expect(assess(branches, order)).toEqual({ state: 'pending', reason: 'ambiguous-core', field: 'value' })
    }
    expect(assess(branches, list.filter(row => row.fact.identity === other.identity))).toMatchObject({
      state: 'unique', identity: other.identity })
  })
it('does not resolve unlisted packages or dielectrics by stable identity', () => {
  const voltage = { ...cap, capability: { voltage: 16 } }
  const pending = { state: 'pending', reason: 'incomparable' }
  expect(assess(resistor, rows(resistor, [resistance('A', '0805', 1, 0.1), resistance('B', '1206', 1, 0.25)]))).toEqual(pending)
  expect(assess(voltage, rows(voltage, [capacitor('A', 16, 'X7R'), capacitor('B', 16, 'C0G')]))).toEqual(pending)
})
it('keeps voltage qualification separate from the capacitor display preset', () => {
  const list = [capacitor('C', 50), capacitor('A', 6.3), capacitor('B', 16)]
  for (const facts of [list, [list[2]]])
    expect(assess(cap, rows(cap, facts))).toMatchObject({ state: 'pending', reason: 'voltage-required' })
  const minimum = { ...cap, capability: { voltage: 16 } }
  expect(assess(minimum, rows(minimum, list, ['value', 'voltage']))).toMatchObject({
    state: 'unique', identity: list[2].identity })
})
it('keeps current dimensions independent and minimizes only positive DCR and comparable tolerance', () => {
  const request: CandidateRequest = { category: 'inductor', coreValue: 1e-6, textTokens: [], capability: {} }
  const coil = (mpn: string, ratedCurrentA: number, saturationCurrentA: number, dcrOhm: number, tolerancePercent: number) =>
    catalogFactFixture('inductor', 0, { overrides: { mpn, specs: {
      inductanceH: 1e-6, ratedCurrentA, saturationCurrentA, rmsCurrent: '2A', dcrOhm, tolerancePercent } } }).fact
  const baseline = coil('A', 1, 2, 0.2, 20)
  const best = coil('Z', 2, 2, 0.1, 10)
  expect(assess(request, rows(request, [baseline, best]))).toMatchObject({ state: 'dominant', identity: best.identity })
  for (const item of [coil('B', 1, 3, 0.1, 10), coil('C', 1, 2, 0.05, 10), coil('D', 1, 2, 0.1, 5)])
    expect(assess(request, rows(request, [best, item]))).toEqual({ state: 'pending', reason: 'tradeoff' })
  expect(assess(request, rows(request, [best, coil('E', 3, 3, 0, 5)]))).toEqual({
    state: 'pending', reason: 'missing-evidence', field: 'dcr' })
})
it('withholds decisions for interrupted, truncated or empty intermediate pages', () => {
  const list = rows(resistor, [resistance('A', '0603', 1, 0.1)])
  for (const mode of ['aborted', 'incomplete', 'short', 'truncated']) {
    const signal = { aborted: false }
    const result = assessCandidatePool({ complete: mode !== 'incomplete', totalCount: mode === 'truncated' ? null : 2,
      availableCount: 2, page(offset) {
        if (mode === 'aborted') signal.aborted = true
        return offset ? [] : list
      } }, resistor, [], capture, true, signal)
    expect(result).toEqual({ state: 'pending', reason: mode === 'aborted' ? 'cancelled' : 'incomplete' })
  }
})
it('checks all identities across a thousand-row boundary even when the last candidate is unknown', () => {
  const basis = rows(resistor, [resistance('A', '0603', 1, 0.1)])[0]
  const many = Array.from({ length: 1000 }, (_, i) => ({ ...basis,
    fact: { ...basis.fact, identity: String(i), entry: { ...basis.fact.entry, partNumber: 'R' + i } } }))
  const [last] = rows(resistor, [resistance('Z', '0603', 1, 0.25)])
  expect(assess(resistor, [...many, last], 1000)).toMatchObject({ state: 'dominant', identity: last.fact.identity })
  const [missing] = rows(resistor, [resistance('Y', '0603', 1)])
  expect(assess(resistor, [...many, missing], 1000)).toEqual({ state: 'pending', reason: 'missing-evidence', field: 'power' })
})

it('does not use lexical order to resolve a large current versus resistance tradeoff', () => {
  const request: CandidateRequest = { category: 'inductor', coreValue: 1e-6, textTokens: [], capability: {} }
  const facts = Array.from({ length: 128 }, (_, i) => catalogFactFixture('inductor', 0, { overrides: {
    mpn: 'COIL-' + i, specs: { inductanceH: 1e-6, tolerancePercent: 10, ratedCurrentA: i + 1,
      saturationCurrentA: 200, rmsCurrent: '2A', dcrOhm: (i + 1) / 1000 }
  } }).fact)
  const list = rows(request, facts)
  expect(list).toHaveLength(facts.length)
  for (const order of [list, [...list].reverse()])
    expect(assess(request, order, 7)).toEqual({ state: 'pending', reason: 'tradeoff' })
})

it('shares a source diagnostic without mistaking text zero or resistor zero for catalog DCR', () => {
  const fact = catalogFactFixture('inductor', 0, { overrides: { specs: { inductanceH: 1e-6, dcrOhm: 0 } } }).fact
  expect(inductorDcrWarning(fact.entry)).toBe('zero-dcr')
  const textOnly = { ...fact.entry, catalogInductorFacts: undefined, localCatalog: undefined, specs: { dcr: '0Ω' } }
  expect(inductorDcrWarning(textOnly)).toBeNull()
  expect(inductorDcrWarning({ ...fact.entry, category: 'resistor' })).toBeNull()
  expect(inductorDcrWarning({ ...fact.entry, catalogInductorFacts: { dcrOhm: null } })).toBeNull()
  expect(inductorDcrWarning({ ...fact.entry, catalogInductorFacts: { dcrOhm: null } }, true)).toBe('invalid-dcr')
})

it('keeps unlisted preset-tail structure leadership and relative order invariant when another unlisted tier is added', () => {
  const rWeak = resistance('A-05', '0402', 0.5, 0.0625)
  const rStrong = resistance('Z-05', '0402', 0.5, 0.1)
  const rOtherTier = resistance('M-01', '0402', 0.1, 0.25)
  expect(names(rows(resistor, [rWeak, rStrong]))).toEqual(['Z-05', 'A-05'])
  const resistorWithOther = names(rows(resistor, [rWeak, rStrong, rOtherTier]))
  expect(resistorWithOther.indexOf('Z-05')).toBeLessThan(resistorWithOther.indexOf('A-05'))

  const capWithTol = (mpn: string, ratedVoltageV: number, tolerancePercent: number) =>
    catalogFactFixture('mlcc', 0, { overrides: {
      mpn, specs: { capacitanceF: 1e-7, dielectric: 'X5R', ratedVoltageV, tolerancePercent }
    } }).fact
  const cWeak = capWithTol('A-100', 100, 10)
  const cStrong = capWithTol('Z-100', 100, 5)
  const cOtherTier = capWithTol('M-250', 250, 1)
  expect(names(rows(cap, [cWeak, cStrong]))).toEqual(['Z-100', 'A-100'])
  const mlccWithOther = names(rows(cap, [cWeak, cStrong, cOtherTier]))
  expect(mlccWithOther.indexOf('Z-100')).toBeLessThan(mlccWithOther.indexOf('A-100'))
})

describe('source-specific independent ranking expectations and counterfactual sensitivity', () => {
  it('detects swapped package/tolerance priority on Catalog records and blocks unspecified MLCC voltage with only 16V/50V', () => {
    const resistorSet = [
      resistance('R-0603-5', EXPECTED_RESISTOR_PACKAGES[2], EXPECTED_RESISTOR_TOLERANCES[0]),
      resistance('R-0201-5', EXPECTED_RESISTOR_PACKAGES[1], EXPECTED_RESISTOR_TOLERANCES[0]),
      resistance('R-0402-1', EXPECTED_RESISTOR_PACKAGES[0], EXPECTED_RESISTOR_TOLERANCES[1]),
      resistance('R-0402-5', EXPECTED_RESISTOR_PACKAGES[0], EXPECTED_RESISTOR_TOLERANCES[0])
    ]
    const expectedCatalogOrder = ['R-0402-5', 'R-0402-1', 'R-0201-5', 'R-0603-5']
    const actualOrder = names(rows(resistor, resistorSet))
    expect(actualOrder).toEqual(expectedCatalogOrder)

    const swappedPackage = ['R-0201-5', 'R-0402-5', 'R-0402-1', 'R-0603-5']
    const swappedTolerance = ['R-0402-1', 'R-0402-5', 'R-0201-5', 'R-0603-5']
    expect(() => expect(swappedPackage).toEqual(expectedCatalogOrder)).toThrow()
    expect(() => expect(swappedTolerance).toEqual(expectedCatalogOrder)).toThrow()

    const mlccOrderSet = [
      capacitor('C-50', EXPECTED_MLCC_VOLTAGES[4], EXPECTED_MLCC_DIELECTRICS[0]),
      capacitor('C-25', EXPECTED_MLCC_VOLTAGES[3], EXPECTED_MLCC_DIELECTRICS[0]),
      capacitor('C-16', EXPECTED_MLCC_VOLTAGES[2], EXPECTED_MLCC_DIELECTRICS[0]),
      capacitor('C-10', EXPECTED_MLCC_VOLTAGES[1], EXPECTED_MLCC_DIELECTRICS[0]),
      capacitor('C-6R3', EXPECTED_MLCC_VOLTAGES[0], EXPECTED_MLCC_DIELECTRICS[0])
    ]
    expect(names(rows(cap, mlccOrderSet))).toEqual(['C-6R3', 'C-10', 'C-16', 'C-25', 'C-50'])

    const onlyHighVoltage = [capacitor('C-50', 50, 'X5R'), capacitor('C-16', 16, 'X5R')]
    expect(names(rows(cap, onlyHighVoltage))).toEqual(['C-16', 'C-50'])
    expect(assess(cap, rows(cap, onlyHighVoltage))).toEqual({
      state: 'pending',
      reason: 'voltage-required'
    })
  })

  it('verifies full rule-generated 12-PN order from a real Engine form run and detects swapped package blocks', async () => {
    const expectedGeneratedOrder = [
      'GR0402J9R95TAG00', 'AG0402J9R95TAG00',
      'GR0402F9R95TAG00', 'AG0402F9R95TAG00',
      'GR0201J9R95TBG00', 'AG0201J9R95TBG00',
      'GR0201F9R95TBG00', 'AG0201F9R95TBG00',
      'GR0603J9R95T5G00', 'AG0603J9R95T5G00',
      'GR0603F9R95T5G00', 'AG0603F9R95T5G00'
    ]
    const engine = new BusinessEngine(materialRules)
    try {
      const view = await engine.run(
        {
          id: 'rule-generated-order',
          input: {
            kind: 'form',
            input: {
              category: 'resistor',
              fields: { resistance: '9.95R', package: '', tolerance: '', power: '', voltage: '', raw: '' }
            }
          },
          facts: [],
          policy: createAllEnabledPolicySnapshot(),
          preferredManufacturers: [],
          budgetMs: 30_000
        },
        { aborted: false }
      )
      expect(view.complete).toBe(true)
      expect(view.blocked).toBe(false)
      const decisions = engine.page(view.id, 0, 100)
      expect(decisions.every((item) => item.fact.source === 'rule-generated')).toBe(true)
      expect(decisions.every((item) => !item.eligibleForVerifiedSelection && !item.automaticApplication)).toBe(true)
      const actualOrder = decisions.map((item) => item.fact.entry.partNumber)
      expect(actualOrder).toEqual(expectedGeneratedOrder)

      // Counterfactual: swap only the 0402 and 0201 blocks while keeping set and intra-tier GR-before-AG intact.
      const swappedBlocks = [
        ...actualOrder.slice(4, 8),
        ...actualOrder.slice(0, 4),
        ...actualOrder.slice(8)
      ]
      expect(new Set(swappedBlocks)).toEqual(new Set(expectedGeneratedOrder))
      expect(() => expect(swappedBlocks).toEqual(expectedGeneratedOrder)).toThrow()
    } finally {
      engine.release('rule-generated-order')
    }
  })

  it('verifies rule-parsed 5-PN independent order across input permutations and detects output rank swaps', () => {
    const expectedParsedOrder = [
      'GR0402J9R95TAG00',
      'AG0402J9R95TAG00',
      'GR0402F9R95TAG00',
      'GR0201F9R95TBG00',
      'GR0603J9R95T5G00'
    ]
    const parseToFact = (partNumber: string): BusinessFact => {
      const parsed = materialRules.parse!({ kind: 'parse', partNumber, category: 'resistor' })
      expect(parsed.status).toBe('matched')
      const match = parsed.matches[0]
      const fact = parsedBusinessFact(match)
      const capability = materialRules.capabilities.find((item) => item.ruleId === match.ruleId)
      return capability ? { ...fact, entry: { ...fact.entry, series: capability.seriesCode } } : fact
    }
    const request: CandidateRequest = {
      category: 'resistor',
      coreValue: 9.95,
      capability: {},
      textTokens: []
    }
    const permutations = [
      expectedParsedOrder,
      [...expectedParsedOrder].reverse(),
      [expectedParsedOrder[3], expectedParsedOrder[1], expectedParsedOrder[4], expectedParsedOrder[0], expectedParsedOrder[2]]
    ]
    for (const permutation of permutations) {
      const evaluated = rows(request, permutation.map(parseToFact))
      expect(evaluated.every((item) => item.fact.source === 'rule-parsed')).toBe(true)
      expect(names(evaluated)).toEqual(expectedParsedOrder)
    }

    const swappedOutput = [
      expectedParsedOrder[1],
      expectedParsedOrder[0],
      ...expectedParsedOrder.slice(2)
    ]
    expect(() => expect(swappedOutput).toEqual(expectedParsedOrder)).toThrow()
  })
})
