import { expect, it } from 'vitest'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { SpecScoreField } from '@/domain/part-number/types'
import { evaluateBusinessPool, type BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import { compareSpecificationKeys, explicitFit, specificationKey } from '@/features/materials/part-number/candidate-ranking'
import { catalogFactFixture } from '../../../features/catalog/record-fixture'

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
