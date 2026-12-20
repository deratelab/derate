import { bench, describe } from 'vitest'
import {
  BusinessFactIndex,
  evaluateBusinessKeywords,
  evaluateBusinessPoolAsync,
  type BusinessFact
} from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'

// Reject partial, empty or truncated runs before treating their timings as comparable.
function checkPool(result: { complete: boolean; totalCount: number | null }, expected: number) {
  if (!result.complete || result.totalCount !== expected)
    throw new Error(`Expected ${expected} matches, got ${result.totalCount} (complete=${result.complete})`)
}

const policy = createAllEnabledPolicySnapshot()
const controls = () => ({ signal: { aborted: false }, deadline: Date.now() + 30_000 })

function makeFacts(count: number): BusinessFact[] {
  return Array.from({ length: count }, (_, i) => ({
    identity: String(i),
    source: 'bundled-unverified',
    parameterSupport: 'supported',
    evidence: {},
    entry: {
      partNumber: 'BENCH' + String(i).padStart(6, '0'),
      manufacturer: 'GaintOhm (鼎声)',
      category: 'resistor',
      series: 'GR',
      description: i % 30 === 0 ? 'precision bench sample' : 'bench sample',
      keywords: [],
      specs: { resistance: `${i % 100 + 900} Ω`, size: '0603', tolerance: '±1%', power: '1/10W' }
    }
  }))
}

for (const count of [10_000, 50_000]) {
  describe(`Material search with ${count} facts`, () => {
    const facts = makeFacts(count)
    const context = { facts, policy, preferredManufacturers: [], enumerationComplete: true } as const
    const prepared = { index: new BusinessFactIndex(facts), extras: [] }
    bench('cold context index', () => { new BusinessFactIndex(facts) }, { iterations: 10 })
    const spec = (value: number) => evaluateBusinessPoolAsync({
      ...context, mode: 'spec',
      request: { category: 'resistor', coreValue: value, package: '0603', textTokens: [], capability: {} }
    }, controls(), prepared)

    bench('specification', async () => { checkPool(await spec(930), count / 100) })
    bench('identity', async () => {
      checkPool(await evaluateBusinessPoolAsync({
        ...context, mode: 'identity',
        request: { category: 'resistor', exactPartNumber: 'BENCH000030', textTokens: [], capability: {} }
      }, controls(), prepared), 1)
    })
    bench('keywords', async () => {
      checkPool(await evaluateBusinessKeywords({ ...context, textTokens: ['precision'] }, controls(), prepared), Math.ceil(count / 30))
    })
    if (count === 10_000) {
      bench('200 sequential BOM evaluations', async () => {
        for (let row = 0; row < 200; row++) checkPool(await spec(900 + row % 100), count / 100)
      }, { iterations: 1, warmupIterations: 0, warmupTime: 0, time: 1 })
    }
  })
}
