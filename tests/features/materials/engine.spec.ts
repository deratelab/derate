import { autoRecommendationIdentityForEntry, defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import { describe, it, expect, vi } from 'vitest'
import { BusinessEngine, BUSINESS_POOL_BUDGET, type BusinessRun } from '@/features/materials/engine'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
const registry = createRuleRegistry([cctcRule, createGrAgRule('GR'), createGrAgRule('AG')])
const defaults = {
  facts: [],
  policy: createAllEnabledPolicySnapshot(),
  preferredManufacturers: [],
  budgetMs: 10_000
}
describe('one application engine full business expectations', () => {
  it.each(['mcu','dcdc','ldo','charger'] as const)('keeps %s identity queries readable without inventing parameter decisions', async category => {
    const { fact, pair } = catalogFactFixture(category)
    const facts = [fact]
    const engine = new BusinessEngine(registry)
    const view = await engine.run({ ...defaults, id: 'readonly-' + category, facts, input: { kind: 'parse', partNumber: pair.item.record.mpn } }, { aborted: false })
    expect(view.blocked).toBe(false)
    expect(view.request?.category).toBe(category)
    expect(engine.page(view.id, 0, 20)).toEqual([])
    expect(engine.opaquePage(view.id, 0, 20)).toMatchObject([{ parameterSupport: 'opaque', evidence: { localCatalogItem: { partKey: pair.item.partKey, record: { schemaKey: category } } } }])
    expect(engine.catalogDetails(view.id, facts[0].identity, 0, 10).items[0].localCatalogItem.record.evidence).toEqual(pair.item.record.evidence)
  })
  it('Smart keyword search covers all three existing categories and preserves the complete pool beyond the UI page', async () => {
    const base = catalogFactsFromPairs([catalogPairFixture('resistor'), catalogPairFixture('mlcc')]).facts
    const facts = Array.from({ length: 41 }, (_, index) => {
      const original = base[index % 2]
      const pn = `KEYWORD-${index}`
      return {
        ...original,
        identity: `independent-${index}`,
        entry: {
          ...original.entry,
          partNumber: pn,
          description: 'independentkeyword',
          localCatalog: original.entry.localCatalog
            ? { ...original.entry.localCatalog, partKey: `${original.entry.localCatalog.manufacturerSlug}:${pn}` }
            : undefined
        }
      }
    })
    const inductor = catalogFactFixture('inductor').fact
    facts.push({
      ...inductor,
      identity: 'independent-inductor',
      entry: {
        ...inductor.entry,
        partNumber: 'KEYWORD-L',
        description: 'independentkeyword',
        localCatalog: inductor.entry.localCatalog
          ? { ...inductor.entry.localCatalog, partKey: 'scientic:KEYWORD-L' }
          : undefined
      }
    })
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      { ...defaults, facts, id: 'smart-all', input: { kind: 'smart', text: 'independentkeyword' } },
      { aborted: false }
    )
    expect(view).toMatchObject({
      blocked: false,
      complete: true,
      totalCount: 42,
      evaluatedCount: 42,
      request: null,
      inputEvidence: { scope: 'existing-three-categories' }
    })
    expect(engine.page(view.id, 0, 20)).toHaveLength(20)
    expect(engine.page(view.id, 20, 100)).toHaveLength(22)
    expect(
      new Set(engine.page(view.id, 0, 100).map((decision) => decision.fact.entry.category))
    ).toEqual(new Set(['resistor', 'mlcc', 'inductor']))
  })
  it('enumerates GR/AG package and tolerance defaults with explicit assumption provenance', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      { ...defaults, id: 'resistors', input: { kind: 'text', text: '1kΩ' } },
      { aborted: false }
    )
    expect(view.blocked).toBe(false)
    expect(view.complete).toBe(true)
    expect(view.totalCount).toBe(12)
    const candidates = engine.page(view.id, 0, 100)
    expect(candidates.map((d) => d.fact.entry.partNumber)).toContain('GR0402F1KTAG00')
    expect(candidates.some((d) => d.fact.entry.series === 'AG')).toBe(true)
    expect(
      candidates.every((d) => d.fact.source === 'rule-generated' && !d.eligibleForVerifiedSelection)
    ).toBe(true)
    expect(candidates[0].fact.evidence.candidate).toMatchObject({
      fieldSources: { package: 'default', tolerance: 'default', series: 'default' }
    })
  })
  it('keeps literal CCTC 50 V and 16 V candidates across the complete pool, independently of page size', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      { ...defaults, id: 'mlcc', input: { kind: 'text', text: '100nF 0603 X7R 25V' } },
      { aborted: false }
    )
    expect(view.complete).toBe(true)
    expect(view.totalCount).toBeGreaterThan(5)
    const all = engine.page(view.id, 0, 1000)
    expect(all.map((d) => d.fact.entry.partNumber)).toContain('TCC0603X7R104K500CT')
    expect(all.some((d) => d.fact.entry.specs.voltage === '16V' && !d.compatible)).toBe(true)
    expect(engine.page(view.id, 0, 1)[0]).toBe(all[0])
  })
  it('uses source PN only for missing BOM fields and never overrides the explicit value', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'bom',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'resistor',
            fields: [
              { name: 'manufacturerPartNumber', value: 'GR0603F1KT5G00' },
              { name: 'value', value: '2kΩ' }
            ]
          }
        }
      },
      { aborted: false }
    )
    expect(view.request).toMatchObject({ coreValue: 2000 })
    expect(view.request?.exactPartNumber).toBeUndefined()
    expect(
      engine.page(view.id, 0, 100).every((d) => d.fact.entry.specs.resistance === '2000 Ω')
    ).toBe(true)
  })
  // Complete PN uses the same finite identity route in Smart and Parse.
  it('resolves PN_ONLY text by identity without generating substitutes', async () => {
    const engine = new BusinessEngine(registry)
    const textView = await engine.run(
      { ...defaults, id: 'pn-text', input: { kind: 'text', text: 'GR0603F10KT5G00' } },
      { aborted: false }
    )
    expect(textView.blocked).toBe(false)
    expect(textView.request?.exactPartNumber).toBe('GR0603F10KT5G00')
    expect(engine.page(textView.id, 0, 100).map((value) => value.fact.entry.partNumber)).toEqual([
      'GR0603F10KT5G00'
    ])
    expect(textView.ruleEvidence[0]?.status).toBe('matched')
    expect(textView.ruleEvidence[0]?.matches[0]?.ruleId).toBe('dingsheng-gr')
    const parseView = await engine.run(
      {
        ...defaults,
        id: 'pn-parse',
        input: { kind: 'parse', partNumber: 'GR0603F10KT5G00', category: 'resistor' }
      },
      { aborted: false }
    )
    expect(parseView.blocked).toBe(false)
    expect(parseView.ruleEvidence[0]?.status).toBe('matched')
  })
  it('retains ambiguous parses, unknowns and cancellation as explicit results', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      { ...defaults, id: 'parse', input: { kind: 'parse', partNumber: 'LQH32PN4R7MGR0' } },
      { aborted: false }
    )
    expect(view.blocked).toBe(true)
    expect(view.request).toBeNull()
    expect(view.availableCount).toBe(0)
    expect(view.inputEvidence).toMatchObject({
      kind: 'parse',
      partNumber: 'LQH32PN4R7MGR0'
    })
    expect(view.ruleEvidence[0].status).toBe('ambiguous')
    expect(view.ruleEvidence[0].matches.map((m) => m.ruleId)).toEqual([
      'murata-lqh',
      'murata-general-inductor'
    ])
    await expect(
      engine.run(
        { ...defaults, id: 'cancel', input: { kind: 'text', text: '1kΩ' } },
        { aborted: true }
      )
    ).rejects.toThrow('cancelled')
    engine.release('parse')
    expect(() => engine.page('parse', 0, 1)).toThrow('pool-not-found')
  })
  it('does not silently resolve a Murata ambiguity on the smart identity path', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run({
      ...defaults, id: 'ambiguous-smart', input: { kind: 'smart', text: 'LQH32PN4R7MGR0' }
    }, { aborted: false })
    expect(view.ruleEvidence[0]).toMatchObject({
      status: 'ambiguous',
      matches: [
        { ruleId: 'murata-lqh', partNumber: 'LQH32PN4R7MGR0' },
        { ruleId: 'murata-general-inductor', partNumber: 'LQH32PN4R7MGR0' }
      ]
    })
    expect(view.blocked).toBe(true)
    expect(view.availableCount).toBe(0)
  })

  it('exposes a 100 ohm rule versus a contradictory 101 ohm native record without overwriting either', async () => {
    const engine = new BusinessEngine(registry)
    const base = catalogPairFixture('resistor')
    const baseSpecs = (base.detail.record.specs ?? {}) as Record<string, unknown>
    const { fact, pair } = catalogFactFixture('resistor', 0, {
      overrides: { specs: { ...baseSpecs, resistanceOhm: 101 } }
    })
    const facts = [fact]
    const view = await engine.run(
      {
        ...defaults,
        facts,
        id: 'conflict',
        input: { kind: 'parse', category: 'resistor', partNumber: 'GR0603F1000T5G00' }
      },
      { aborted: false }
    )
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'RULE_CATALOG_CONFLICT' })
    )
    expect(facts[0].entry.catalogResistorFacts?.resistanceOhm).toBe('101')
    expect(
      engine.page(view.id, 0, 100).every((decision) => !decision.eligibleForVerifiedSelection)
    ).toBe(true)
    expect(
      engine
        .page(view.id, 0, 100)
        .some((decision) => decision.fact.source === 'rule-parsed' && decision.fact.entry.partNumber === pair.item.record.mpn)
    ).toBe(false)
  })
  it('allows exact supported Catalog 1.0 verified identity without inventing a manufacturer parser', async () => {
    const engine = new BusinessEngine(registry)
    const facts = [catalogFactFixture('resistor', 0, { overrides: { mpn: 'CUSTOM-100R' } }).fact]
    const view = await engine.run(
      {
        ...defaults,
        facts,
        id: 'catalog-only',
        input: { kind: 'parse', category: 'resistor', partNumber: 'CUSTOM-100R' }
      },
      { aborted: false }
    )
    expect(view.ruleEvidence[0].status).toBe('unknown')
    expect(view.blocked).toBe(false)
    expect(engine.page(view.id, 0, 100)).toHaveLength(1)
    expect(engine.page(view.id, 0, 1)[0].fact.source).toBe('catalog-local')
  })
  it('blocks parse catalog-only fallback when multiple Catalog 1.0 records share the same PN', async () => {
    const engine = new BusinessEngine(registry)
    const facts = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mfr: 'giantohm', manufacturerName: 'GiantOhm', mpn: 'DUP-100R' }),
      catalogPairFixture('resistor', 0, { mfr: 'yageo', manufacturerName: 'Yageo', mpn: 'DUP-100R' })
    ]).facts
    const view = await engine.run(
      {
        ...defaults,
        facts,
        id: 'catalog-only-ambiguous',
        input: { kind: 'parse', category: 'resistor', partNumber: 'DUP-100R' }
      },
      { aborted: false }
    )
    expect(view.ruleEvidence[0].status).toBe('unknown')
    expect(view.blocked).toBe(true)
    expect(view.diagnostics).toContainEqual({
      kind: 'CATALOG_MANUFACTURER_AMBIGUOUS', partNumber: 'DUP-100R', manufacturers: ['giantohm', 'yageo']
    })
  })
  it('keeps a manually entered unknown PN explicitly unverified and outside automatic confirmation', async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'manual',
        input: {
          kind: 'manual',
          category: 'resistor',
          partNumber: 'USER-UNKNOWN',
          manufacturer: 'GiantOhm (鼎声)'
        }
      },
      { aborted: false }
    )
    const decisions = engine.page(view.id, 0, 10)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      eligibleForVerifiedSelection: false,
      fact: { source: 'manual-unverified', entry: { partNumber: 'USER-UNKNOWN', specs: {} } }
    })
  })
})

it('verifies an explicit valid packaging variant outside the generated pool under the original request', async () => {
  const engine = new BusinessEngine(registry)
  const view = await engine.run(
    {
      ...defaults,
      id: 'out-of-pool',
      input: { kind: 'text', text: '1kΩ 0603 ±1%', category: 'resistor' }
    },
    { aborted: false }
  )
  expect(
    engine.page(view.id, 0, 1000).some((item) => item.fact.entry.partNumber === 'GR0603F1KTBG00')
  ).toBe(false)
  const target = engine.verifyTarget(view.id, 'GR0603F1KTBG00')
  expect(target.fact.entry.partNumber).toBe('GR0603F1KTBG00')
  expect(target.comparison.hardMatched).toBe(true)
  expect(target.eligibleForVerifiedSelection).toBe(false)
  expect(() => engine.verifyTarget(view.id, 'GR0603F10KTBG00')).toThrow('target-request-mismatch')
})

for (const [category, partNumber] of [
  ['mlcc', 'CL10B104KB8NNNC'],
  ['resistor', 'RC0603FR-0710KL']
] as const) {
  it('verifies a rules-only BOM source PN as an explicit target: ' + partNumber, async () => {
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'bom-pn-' + category,
        input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: partNumber } }
      },
      { aborted: false }
    )
    expect(view.blocked).toBe(false)
    expect(view.complete).toBe(true)
    expect(view.request?.exactPartNumber).toBeUndefined()
    expect(view.request?.coreValue).toBe(category === 'mlcc' ? 1e-7 : 10000)
    const target = engine.verifyTarget(view.id, partNumber)
    expect(target.fact.source).toBe('rule-parsed')
    expect(target.fact.entry.partNumber).toBe(partNumber)
    expect(target.comparison.hardMatched).toBe(true)
    expect(target.eligibleForVerifiedSelection).toBe(false)
  })
}

it('rejects distinct BOM source identities even when their nominal fields agree', async () => {
  const engine = new BusinessEngine(registry)
  const view = await engine.run(
    {
      ...defaults,
      id: 'bom-pn-ambiguous',
      input: {
        kind: 'bom',
        input: {
          context: 'STRUCTURED_BOM_FIELDS',
          category: 'resistor',
          fields: [
            { name: 'description', value: 'RC0603FR-0710KL' },
            { name: 'manufacturerPartNumber', value: 'GR0603F10KT5G00' }
          ]
        }
      }
    },
    { aborted: false }
  )
  expect(view.blocked).toBe(true)
  expect(view.evaluatedCount).toBe(0)
  expect(view.availableCount).toBe(0)
  expect(() => engine.verifyTarget(view.id, 'RC0603FR-0710KL')).toThrow('target-context-unavailable')
})

it('allows an independent equivalent target without binding it to the source PN', async () => {
  const engine = new BusinessEngine(registry)
  const view = await engine.run(
    {
      ...defaults,
      id: 'bom-pn-equivalent',
      input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: 'RC0603FR-0710KL' } }
    },
    { aborted: false }
  )
  expect(engine.verifyTarget(view.id, 'GR0603F10KT5G00').fact.entry.partNumber).toBe(
    'GR0603F10KT5G00'
  )
  expect(() => engine.verifyTarget(view.id, 'GR0603F1KT5G00')).toThrow('target-request-mismatch')
})

it('verifies the literal TCC target supported by two equivalent patterns and retains both evidence sources', async () => {
  const partNumber = 'TCC0603X7R104K500CT'
  const engine = new BusinessEngine(registry)
  const parsed = registry.parse!({ kind: 'parse', partNumber, category: 'mlcc' })
  expect(parsed.status).toBe('matched')
  expect(parsed.matches.map((match) => match.patternIndex)).toEqual([0, 4])
  const view = await engine.run(
    {
      ...defaults,
      id: 'equivalent-tcc',
      input: { kind: 'text', category: 'mlcc', text: '100nF 0603' }
    },
    { aborted: false }
  )
  expect(
    engine.page(view.id, 0, 1000).some((item) => item.fact.entry.partNumber === partNumber)
  ).toBe(true)
  const target = engine.verifyTarget(view.id, partNumber)
  expect(target.fact.entry.partNumber).toBe(partNumber)
  expect(target.fact.source).toBe('rule-parsed')
  expect(target.fact.evidence.match).toEqual(parsed.matches[0])
  expect(target.fact.evidence.matches).toEqual(parsed.matches)
  expect(target.eligibleForVerifiedSelection).toBe(false)
})
const distinctTargetInterpretations: ReadonlyArray<
  readonly [
    string,
    (
      match: import('@/domain/part-number/rule-core/business-parser').BusinessParseMatch
    ) => import('@/domain/part-number/rule-core/business-parser').BusinessParseMatch
  ]
> = [
  ['rule id', (match) => ({ ...match, ruleId: 'another-rule' })],
  ['rule version', (match) => ({ ...match, ruleVersion: 'another-version' })],
  ['content hash', (match) => ({ ...match, contentHash: 'f'.repeat(64) })],
  ['source module', (match) => ({ ...match, sourceModule: 'another-source.ts' })],
  ['manufacturer', (match) => ({ ...match, manufacturer: 'Another manufacturer' })],
  ['series', (match) => ({ ...match, series: 'Another series' })],
  ['category', (match) => ({ ...match, category: 'resistor' })],
  ['part number', (match) => ({ ...match, partNumber: 'ANOTHER-PART' })],
  [
    'parameter value',
    (match) => ({
      ...match,
      parameters: match.parameters.map((parameter) =>
        parameter.name === '容值' ? { ...parameter, value: '200nF' } : parameter
      )
    })
  ]
]
it.each(distinctTargetInterpretations)(
  'rejects local target interpretations with a different %s',
  async (_label, change) => {
    const partNumber = 'TCC0603X7R104K500CT'
    const altered: import('@/domain/part-number/rule-core/types').RuleRegistry = {
      ...registry,
      parse(input) {
        const parsed = registry.parse!(input)
        return input.partNumber === partNumber
          ? {
              ...parsed,
              status: 'matched',
              matches: [parsed.matches[0], change(parsed.matches[1])]
            }
          : parsed
      }
    }
    const engine = new BusinessEngine(altered)
    const view = await engine.run(
      {
        ...defaults,
        id: 'different-interpretation',
        input: { kind: 'text', category: 'mlcc', text: '100nF 0603' }
      },
      { aborted: false }
    )
    expect(() => engine.verifyTarget(view.id, partNumber)).toThrow('target-identity-ambiguous')
  }
)

it('keeps identical Catalog 1.0 records from two distinct manufacturer identities ambiguous', async () => {
  const first = catalogPairFixture('mlcc')
  const second = catalogPairFixture('mlcc', 0, {
    mfr: 'samsung',
    manufacturerName: 'Samsung',
    mpn: first.item.record.mpn
  })
  const facts = catalogFactsFromPairs([first, second]).facts
  expect(facts).toHaveLength(2)
  const engine = new BusinessEngine(registry)
  const view = await engine.run(
    {
      ...defaults,
      facts,
      id: 'two-catalog-identities',
      input: { kind: 'text', category: 'mlcc', text: '100nF 0603' }
    },
    { aborted: false }
  )
  expect(() => engine.verifyTarget(view.id, first.item.record.mpn)).toThrow(
    'target-identity-ambiguous'
  )
})

describe('equivalent BOM pool ownership', () => {
  const runFor = (id: string, overrides: Partial<BusinessRun> = {}): BusinessRun => ({
    ...defaults, id, reuseScope: 'batch', input: {
      kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '1kΩ 0603 1%', category: 'resistor' }
    },
    ...overrides
  })
  it('keeps exact output parity and charges the shared payload until its final independent handle is released', async () => {
    const engine = new BusinessEngine(registry)
    const uncached = new BusinessEngine(registry)
    const fresh = await uncached.run(runFor('b', { reuseScope: undefined }), { aborted: false })
    const first = await engine.run(runFor('a'), { aborted: false })
    expect(first).toMatchObject({ complete: true, blocked: false })
    const firstCharge = engine.poolUsage
    expect(firstCharge.candidates).toBeGreaterThan(0)
    const second = await engine.run(runFor('b'), { aborted: false })
    expect(second).toEqual(fresh)
    expect(engine.page('b', 0, 100)).toEqual(uncached.page('b', 0, 100))
    expect(engine.page('b', 0, 1)[0]).toBe(engine.page('a', 0, 1)[0])
    expect(Object.isFrozen(engine.page('b', 0, 1)[0])).toBe(true)
    expect(engine.poolUsage.candidates).toBe(firstCharge.candidates)
    expect(engine.poolUsage.bytes).toBeGreaterThan(firstCharge.bytes)
    engine.release('a')
    engine.release('a')
    expect(() => engine.page('a', 0, 1)).toThrow('pool-not-found')
    expect(engine.page('b', 0, 1)).toEqual(uncached.page('b', 0, 1))
    expect(engine.poolUsage.candidates).toBe(firstCharge.candidates)
    engine.release('b')
    expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
  it('does not cross job, fact snapshot, Catalog generation or original row text boundaries', async () => {
    const engine = new BusinessEngine(registry)
    const variants: BusinessRun[] = [
      runFor('snapshot', { facts: [] }),
      runFor('another-job', { reuseScope: 'other' }),
      runFor('changed-catalog', {
        catalogRules: { key: 'the-next-generation', generation: 2, tombstones: [], ownedKeys: [] }
      }),
      runFor('explicit-zero', {
        input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '0Ω 0603 1%', category: 'resistor' } }
      })
    ]
    await engine.run(runFor('original'), { aborted: false })
    const original = engine.page('original', 0, 1)[0]
    for (const run of variants) {
      const view = await engine.run(run, { aborted: false })
      if (view.availableCount) expect(engine.page(run.id, 0, 1)[0]).not.toBe(original)
      expect(view.id).toBe(run.id)
      engine.release(run.id)
    }
    engine.release('original')
    expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
  it('rejects an aborted reuse and does not replace a retained result under concurrent publication', async () => {
    const engine = new BusinessEngine(registry)
    const [first, second] = await Promise.all([
      engine.run(runFor('first'), { aborted: false }), engine.run(runFor('second'), { aborted: false })
    ])
    expect({ ...first, id: second.id }).toEqual(second)
    const before = engine.poolUsage
    await expect(engine.run(runFor('cancelled'), { aborted: true })).rejects.toThrow('cancelled')
    expect(engine.poolUsage).toEqual(before)
    engine.release('first')
    expect(engine.page('second', 0, 1).length).toBe(1)
    engine.release('second')
    expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
})

describe('catalog ownership during specification matching', () => {
  const mpn = 'GR0402F10KTAG00'
  const specs = { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
  const request = '10kΩ 0402 ±1% 1/16W'
  async function match(overrides: Parameters<typeof catalogPairFixture>[2], text = request) {
    const { facts, projection } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mpn, packageCode: '0402', specs, ...overrides })
    ])
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'owned',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'text', text }
      },
      { aborted: false }
    )
    expect(view.complete).toBe(true)
    const rows = engine.page(view.id, 0, 10).filter((row) => row.fact.entry.partNumber === mpn)
    return { engine, view, rows }
  }

  it('folds a matching GR rule into the catalog detail without a second score', async () => {
    const { engine, view, rows } = await match({})
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      fact: { source: 'catalog-local' },
      comparison: { specMatch: { score: 1 } },
      eligibleForVerifiedSelection: true
    })
    expect(engine.catalogDetails(view.id, rows[0].fact.identity)).toMatchObject({
      catalogIdentityCount: 1,
      totalCount: 1,
      items: [{ state: 'matched', rule: { source: 'rule-generated' } }]
    })
    expect(engine.verifyTarget(view.id, mpn).fact.identity).toBe(rows[0].fact.identity)
  })

  it.each([
    { status: 'draft' },
    { usage: 'reference' },
    { origin: 'embedded', usage: 'reference' },
    { manufacturerName: 'Vishay' }
  ] as const)(
    'respects the effective winner %j even when the same rule could generate a draft',
    async (overrides) => {
      const { engine, view, rows } = await match(overrides)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        fact: { source: 'catalog-local' },
        eligibleForVerifiedSelection: false
      })
      expect(engine.verifyTarget(view.id, mpn).eligibleForVerifiedSelection).toBe(false)
    }
  )

  it('keeps a different unmapped manufacturer separate without borrowing its evidence', async () => {
    const { engine, view, rows } = await match({ mfr: 'unmapped', manufacturerName: 'Unmapped' })
    expect(rows.map((row) => row.fact.source).sort()).toEqual(['catalog-local', 'rule-generated'])
    expect(rows.map((row) => row.eligibleForVerifiedSelection)).toEqual([false, false])
    const rule = rows.find((row) => row.fact.source === 'rule-generated')!
    expect(engine.catalogDetails(view.id, rule.fact.identity).totalCount).toBe(0)
    const manual = engine.verifyTarget(view.id, mpn)
    expect(manual.fact.evidence.ruleConflict).toBeUndefined()
    expect(manual).toMatchObject({
      fact: { source: 'catalog-local' },
      eligibleForVerifiedSelection: false
    })
  })

  it('retains exact case and suffix variants as separate catalog candidates', async () => {
    const variants = [mpn, mpn.toLowerCase(), mpn + 'T']
    const { facts, projection } = catalogFactsFromPairs(
      variants.map((value) =>
        catalogPairFixture('resistor', 0, { mpn: value, packageCode: '0402', specs })
      )
    )
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'variants',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'text', text: request }
      },
      { aborted: false }
    )
    const rows = engine.page(view.id, 0, 10).filter((row) => row.fact.source === 'catalog-local')
    expect(rows.map((row) => row.fact.entry.partNumber).sort()).toEqual([...variants].sort())
    for (const value of variants) {
      expect(engine.verifyTarget(view.id, value).fact.entry.localCatalog?.partKey).toBe(
        'giantohm:' + value
      )
    }
  })

  it('does not restore a rule after the owned resistance fails the hard filter', async () => {
    const { engine, view, rows } = await match({ specs: { ...specs, resistanceOhm: 11000 } })
    expect(rows).toHaveLength(0)
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'RULE_CATALOG_CONFLICT' })
    )
    expect(() => engine.verifyTarget(view.id, mpn)).toThrow('target-request-mismatch')
  })

  it('distinguishes missing tolerance from insufficient power even on the same row', async () => {
    const { engine, view, rows } = await match({
      specs: { resistanceOhm: 10000, ratedPowerW: 0.05 }
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].comparison.specMatch?.breakdown.map((item) => item.status)).toEqual([
      'met',
      'met',
      'unknown',
      'unmet'
    ])
    expect(rows[0].eligibleForVerifiedSelection).toBe(false)
    expect(engine.catalogDetails(view.id, rows[0].fact.identity).items[0].state).toBe('conflict')
    expect(engine.verifyTarget(view.id, mpn).eligibleForVerifiedSelection).toBe(false)
  })

  it('leaves omitted power out of the capability errors', async () => {
    const { rows } = await match(
      { specs: { resistanceOhm: 10000, tolerancePercent: 1 } },
      '10kΩ 0402 ±1%'
    )
    expect(rows[0].comparison.capabilityReasons).toEqual([])
    expect(
      rows[0].comparison.specMatch?.breakdown.find((item) => item.field === 'power')
    ).toMatchObject({ requested: false, status: 'unknown' })
  })

  it.each(['unique', 'equivalent', 'different', 'unknown', 'last page'])(
    'keeps power evidence across order and paging: %s',
    async (scenario) => {
      const count = scenario === 'unique' ? 1 : scenario === 'last page' ? 101 : 2
      const pairs = Array.from({ length: count }, (_, index) => {
        const last = index === count - 1
        const power =
          last && scenario === 'unknown'
            ? {}
            : { ratedPowerW: last && ['different', 'last page'].includes(scenario) ? 0.125 : 0.1 }
        return catalogPairFixture('resistor', 0, {
          mpn: 'R' + String(index).padStart(3, '0'),
          ...(scenario === 'equivalent' && last
            ? { mfr: 'vishay', manufacturerName: 'Vishay', mpn: 'R000' }
            : {}),
          specs: { resistanceOhm: 10000, tolerancePercent: 1, ...power }
        })
      })
      const engine = new BusinessEngine(createRuleRegistry([]))
      const snapshots = []
      for (const [id, ordered, size] of [
        ['forward', pairs, 100],
        ['reverse', [...pairs].reverse(), 7]
      ] as const) {
        const { facts, projection } = catalogFactsFromPairs(ordered)
        const view = await engine.run(
          {
            ...defaults,
            id,
            facts,
            catalogRules: projection.rules,
            input: { kind: 'text', text: '10kΩ 0603 ±1%' }
          },
          { aborted: false }
        )
        expect(view.totalCount).toBe(count)
        const rows = Array.from({ length: Math.ceil(count / size) }, (_, i) =>
          engine.page(id, i * size, size)
        ).flat()
        expect(rows).toHaveLength(count)
        for (const row of rows)
          expect(row).toMatchObject({
            compatible: true,
            eligibleForVerifiedSelection: true,
            comparison: { specMatch: { score: 80 / 90, submittedScore: 1, coverage: 80 / 90 } }
          })
        expect(new Set(rows.map((row) => row.fact.entry.localCatalog?.partKey)).size).toBe(count)
        const powers = rows.map((row) => row.fact.entry.catalogResistorFacts?.ratedPowerW)
        const others = Array(count - 1).fill('0.1')
        expect(powers).toEqual(['different', 'last page'].includes(scenario)
          ? ['0.125', ...others] : [...others, scenario === 'unknown' ? null : '0.1'])
        snapshots.push(
          rows.map((row) => [row.fact.entry.localCatalog?.partKey, row.fact.entry.specs.power])
        )
        engine.release(id)
      }
      expect(snapshots[0]).toEqual(snapshots[1])
    }
  )
})

it('keeps ambiguous inductor identities out of BOM confirmation and manual verification', async () => {
  const engine = new BusinessEngine(registry)
  const partNumber = 'LQH32PN4R7MGR0'
  const view = await engine.run(
    {
      ...defaults,
      id: 'ambiguous-source',
      input: {
        kind: 'bom',
        input: {
          context: 'STRUCTURED_BOM_FIELDS',
          category: 'inductor',
          fields: [{ name: 'MPN', value: partNumber }]
        }
      }
    },
    { aborted: false }
  )
  expect(view.blocked).toBe(true)
  expect(view.request?.coreValue).toBeUndefined()
  await engine.run(
    { ...defaults, id: 'manual', input: { kind: 'text', category: 'inductor', text: '4.7uH' } },
    { aborted: false }
  )
  expect(() => engine.verifyTarget('manual', partNumber)).toThrow('target-identity-ambiguous')
})

describe('ambiguous parse request isolation and equivalent multi-pattern retention', () => {
  it('keeps ambiguous parse blocked with null request while retaining raw part number, specified category, and all interpretations', async () => {
    const engine = new BusinessEngine(registry)
    const partNumber = 'LQH32PN4R7MGR0'

    const withoutCategory = await engine.run(
      { ...defaults, id: 'ambiguous-parse-auto', input: { kind: 'parse', partNumber } },
      { aborted: false }
    )
    expect(withoutCategory.blocked).toBe(true)
    expect(withoutCategory.request).toBeNull()
    expect(withoutCategory.availableCount).toBe(0)
    expect(withoutCategory.inputEvidence).toEqual({ kind: 'parse', partNumber })
    expect(withoutCategory.ruleEvidence[0]).toMatchObject({
      status: 'ambiguous',
      matches: [
        { ruleId: 'murata-lqh', partNumber },
        { ruleId: 'murata-general-inductor', partNumber }
      ]
    })
    expect(() => engine.page(withoutCategory.id, 0, 10)).toThrow('pool-not-found')

    const withCategory = await engine.run(
      {
        ...defaults,
        id: 'ambiguous-parse-inductor',
        input: { kind: 'parse', partNumber, category: 'inductor' }
      },
      { aborted: false }
    )
    expect(withCategory.blocked).toBe(true)
    expect(withCategory.request).toBeNull()
    expect(withCategory.availableCount).toBe(0)
    expect(withCategory.inputEvidence).toEqual({
      kind: 'parse',
      partNumber,
      category: 'inductor'
    })
    expect(withCategory.ruleEvidence[0]).toMatchObject({
      status: 'ambiguous',
      matches: [
        { ruleId: 'murata-lqh', partNumber },
        { ruleId: 'murata-general-inductor', partNumber }
      ]
    })
    expect(() => engine.page(withCategory.id, 0, 10)).toThrow('pool-not-found')
  })

  it('preserves user-supplied specifications without overwrite across smart and BOM when paired with an ambiguous source PN', async () => {
    const engine = new BusinessEngine(registry)
    const partNumber = 'LQH32PN4R7MGR0'

    const smartStandalone = await engine.run(
      { ...defaults, id: 'ambiguous-smart-only', input: { kind: 'smart', text: partNumber } },
      { aborted: false }
    )
    expect(smartStandalone.blocked).toBe(true)
    expect(smartStandalone.request).toBeNull()
    expect(smartStandalone.availableCount).toBe(0)
    expect(smartStandalone.ruleEvidence[0]?.matches.map((m) => m.ruleId)).toEqual([
      'murata-lqh',
      'murata-general-inductor'
    ])

    const smartWithSpec = await engine.run(
      {
        ...defaults,
        id: 'ambiguous-smart-with-spec',
        input: { kind: 'smart', text: `电感 10uH ${partNumber}` }
      },
      { aborted: false }
    )
    expect(smartWithSpec.blocked).toBe(false)
    expect(smartWithSpec.request?.category).toBe('inductor')
    expect(smartWithSpec.request?.coreValue).toBeCloseTo(10e-6, 12)
    expect(() => engine.verifyTarget(smartWithSpec.id, partNumber)).toThrow(
      'target-identity-ambiguous'
    )

    const bomWithSpec = await engine.run(
      {
        ...defaults,
        id: 'ambiguous-bom-with-spec',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'inductor',
            fields: [
              { name: '描述', value: '10uH' },
              { name: 'MPN', value: partNumber }
            ]
          }
        }
      },
      { aborted: false }
    )
    expect(bomWithSpec.blocked).toBe(false)
    expect(bomWithSpec.request?.category).toBe('inductor')
    expect(bomWithSpec.request?.coreValue).toBeCloseTo(10e-6, 12)
    expect(() => engine.verifyTarget(bomWithSpec.id, partNumber)).toThrow(
      'target-identity-ambiguous'
    )
  })

  it('parses equivalent multi-pattern part numbers normally and retains all pattern evidences across parse and smart', async () => {
    const engine = new BusinessEngine(registry)
    const partNumber = 'TCC0603X7R104K500CT'

    for (const [id, input] of [
      ['tcc-parse-auto', { kind: 'parse' as const, partNumber }],
      ['tcc-parse-mlcc', { kind: 'parse' as const, partNumber, category: 'mlcc' as const }],
      ['tcc-smart', { kind: 'smart' as const, text: partNumber }]
    ] as const) {
      const view = await engine.run({ ...defaults, id, input }, { aborted: false })
      expect(view.blocked).toBe(false)
      expect(view.request?.category).toBe('mlcc')
      expect(view.request?.exactPartNumber).toBe(partNumber)
      expect(view.availableCount).toBeGreaterThan(0)
      expect(view.ruleEvidence[0]?.status).toBe('matched')
      expect(view.ruleEvidence[0]?.matches.map((match) => match.patternIndex)).toEqual([0, 4])
      const verified = engine.verifyTarget(view.id, partNumber)
      expect(verified.fact.entry.partNumber).toBe(partNumber)
      expect(
        (verified.fact.evidence.matches as readonly { patternIndex: number }[]).map(
          (match) => match.patternIndex
        )
      ).toEqual([0, 4])
    }
  })
})

it('isolates a same-spelling tombstone from another manufacturer on a resolved rule lookup', async () => {
  const mpn = 'GR0402F10KTAG00'
  const { projection, facts } = catalogFactsFromPairs([
    catalogPairFixture('resistor', 0, {
      mpn,
      mfr: 'vishay',
      manufacturerName: 'Vishay',
      status: 'tombstone'
    })
  ])
  const engine = new BusinessEngine(registry)
  const view = await engine.run(
    {
      ...defaults,
      id: 'other-maker',
      facts,
      catalogRules: projection.rules,
      input: { kind: 'parse', partNumber: mpn }
    },
    { aborted: false }
  )
  expect(
    view.diagnostics.some(
      (entry) =>
        typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'CATALOG_TOMBSTONE'
    )
  ).toBe(false)
  expect(engine.page(view.id, 0, 10).map((row) => row.fact.source)).toEqual(['rule-parsed'])
  expect(engine.verifyTarget(view.id, mpn).fact.source).toBe('rule-parsed')
})

describe('catalog tombstone manufacturer isolation', () => {
  it('isolates a known manufacturer on exact lookup but rejects a bare target with two known makers', async () => {
    const mpn = 'GR0402F10KTAG00'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn, mfr: 'vishay', manufacturerName: 'Vishay', packageCode: '0402',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
      })
    ])
    const engine = new BusinessEngine(registry)
    const run = { ...defaults, facts, catalogRules: projection.rules }
    const view = await engine.run({ ...run, id: 'resolved', input: { kind: 'parse', partNumber: mpn } }, { aborted: false })
    expect(engine.page(view.id, 0, 10).map((row) => row.fact.source)).toEqual(['rule-parsed'])
    const manual = await engine.run({
      ...run, id: 'manual-other',
      input: { kind: 'manual', category: 'resistor', manufacturer: 'GiantOhm', partNumber: mpn }
    }, { aborted: false })
    expect(engine.page(manual.id, 0, 10).map((row) => row.fact.source)).toEqual(['manual-unverified'])
    const spec = await engine.run({ ...run, id: 'bare', input: { kind: 'text', text: '10kΩ 0402' } }, { aborted: false })
    expect(() => engine.verifyTarget(spec.id, mpn)).toThrow('target-identity-ambiguous')
  })

  it('never substitutes a live foreign record for a revoked rule key', async () => {
    const mpn = 'GR0402F10KTAG00'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mpn, mfr: 'giantohm', status: 'tombstone' }),
      catalogPairFixture('resistor', 1, {
        mpn, mfr: 'vishay', manufacturerName: 'Vishay', packageCode: '0402',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
      })
    ])
    const engine = new BusinessEngine(registry)
    const run = { ...defaults, facts, catalogRules: projection.rules }
    const view = await engine.run({ ...run, id: 'foreign', input: { kind: 'parse', partNumber: mpn } }, { aborted: false })
    expect(view.diagnostics).toContainEqual(expect.objectContaining({ partKey: 'giantohm:' + mpn }))
    expect(view.availableCount).toBe(0)
    const spec = await engine.run({ ...run, id: 'spec', input: { kind: 'text', text: '10kΩ 0402' } }, { aborted: false })
    expect(() => engine.verifyTarget(spec.id, mpn)).toThrow('target-identity-ambiguous')
  })

  it('normalizes only Unicode whitespace and keeps colons and U+FEFF in the full target key', async () => {
    const mpn = 'SYN:ABC'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mpn, mfr: 'giantohm' }),
      catalogPairFixture('resistor', 1, { mpn: '\uFEFF' + mpn, mfr: 'giantohm', status: 'tombstone' })
    ])
    const engine = new BusinessEngine(registry)
    const raw = '\u3000' + mpn + '\u2003'
    const view = await engine.run({
      ...defaults, id: 'unicode', facts, catalogRules: projection.rules, input: { kind: 'parse', partNumber: raw }
    }, { aborted: false })
    expect(view.inputEvidence).toMatchObject({ partNumber: raw })
    expect(view.request?.exactPartNumber).toBe(mpn)
    expect(view.availableCount).toBe(1)
    expect(() => engine.verifyTarget(view.id, '\uFEFF' + mpn)).toThrow('target-rule-unsupported')
  })

  it('keeps padded ambiguous parses blocked even with a fixed category', async () => {
    const partNumber = '\u3000LQH32PN4R7MGR0 '
    const view = await new BusinessEngine(registry).run({
      ...defaults, id: 'padded', input: { kind: 'parse', partNumber, category: 'inductor' }
    }, { aborted: false })
    expect(view.inputEvidence).toMatchObject({ partNumber, category: 'inductor' })
    expect(view.ruleEvidence[0].status).toBe('ambiguous')
    expect(view.request).toBeNull()
    expect(view.blocked).toBe(true)
  })

  it('still blocks the rule and reports CATALOG_TOMBSTONE for a true same-key tombstone', async () => {
    const mpn = 'GR0402F10KTAG00'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn,
        mfr: 'giantohm',
        manufacturerName: 'GiantOhm',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'same-maker-tombstone',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'parse', partNumber: mpn }
      },
      { aborted: false }
    )
    expect(view.availableCount).toBe(0)
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'CATALOG_TOMBSTONE',
        partKey: 'giantohm:' + mpn,
        manufacturerSlug: 'giantohm'
      })
    )
    expect(() => engine.verifyTarget(view.id, mpn)).toThrow('target-rule-unsupported')
  })

  it('keeps case and packaging-suffix variants isolated from exact-key tombstones', async () => {
    const mpn = 'GR0402F10KTAG00'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn: mpn.toLowerCase(),
        mfr: 'giantohm',
        manufacturerName: 'GiantOhm',
        status: 'tombstone'
      }),
      catalogPairFixture('resistor', 1, {
        mpn: 'GR0402F10KTBG00',
        mfr: 'giantohm',
        manufacturerName: 'GiantOhm',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'case-and-packaging-isolated',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'parse', partNumber: mpn }
      },
      { aborted: false }
    )
    expect(
      view.diagnostics.some(
        (entry) =>
          typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'CATALOG_TOMBSTONE'
      )
    ).toBe(false)
    expect(engine.page(view.id, 0, 10).map((row) => row.fact.source)).toEqual(['rule-parsed'])
  })

  it('preserves ambiguity and distinguishes manufacturers for bare MPNs with multi-manufacturer tombstones', async () => {
    const mpn = 'BARE-MULTI-TOMB-001'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn,
        mfr: 'vishay',
        manufacturerName: 'Vishay',
        status: 'tombstone'
      }),
      catalogPairFixture('resistor', 1, {
        mpn,
        mfr: 'yageo',
        manufacturerName: 'Yageo',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    for (const [id, input] of [
      ['bare-parse', { kind: 'parse' as const, partNumber: mpn }],
      ['bare-parse-cat', { kind: 'parse' as const, partNumber: mpn, category: 'resistor' as const }],
      ['bare-smart', { kind: 'smart' as const, text: mpn }]
    ] as const) {
      const view = await engine.run(
        { ...defaults, id, facts, catalogRules: projection.rules, input },
        { aborted: false }
      )
      expect(view.blocked).toBe(true)
      expect(view.request).toBeNull()
      expect(view.availableCount).toBe(0)
      expect(view.diagnostics).toContainEqual(
        expect.objectContaining({
          kind: 'CATALOG_MANUFACTURER_AMBIGUOUS',
          partNumber: mpn,
          manufacturers: ['vishay', 'yageo']
        })
      )
      expect(view.diagnostics).toContainEqual(
        expect.objectContaining({
          kind: 'CATALOG_TOMBSTONE',
          partKey: 'vishay:' + mpn,
          manufacturerSlug: 'vishay'
        })
      )
      expect(view.diagnostics).toContainEqual(
        expect.objectContaining({
          kind: 'CATALOG_TOMBSTONE',
          partKey: 'yageo:' + mpn,
          manufacturerSlug: 'yageo'
        })
      )
    }
  })

  it('preserves bare-MPN ambiguity when one manufacturer is active and another is tombstoned', async () => {
    const mpn = 'BARE-MIXED-TOMB-001'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn,
        mfr: 'vishay',
        manufacturerName: 'Vishay',
        status: 'verified'
      }),
      catalogPairFixture('resistor', 1, {
        mpn,
        mfr: 'yageo',
        manufacturerName: 'Yageo',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    const parseView = await engine.run(
      {
        ...defaults,
        id: 'bare-mixed-parse',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'parse', partNumber: mpn, category: 'resistor' }
      },
      { aborted: false }
    )
    expect(parseView.blocked).toBe(true)
    expect(parseView.request).toBeNull()
    expect(parseView.diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'CATALOG_MANUFACTURER_AMBIGUOUS',
        partNumber: mpn,
        manufacturers: ['vishay', 'yageo']
      })
    )
    expect(parseView.diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'CATALOG_TOMBSTONE',
        partKey: 'yageo:' + mpn,
        manufacturerSlug: 'yageo'
      })
    )

    const specView = await engine.run(
      {
        ...defaults,
        id: 'bare-mixed-spec',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'text', category: 'resistor', text: '10k 0402' }
      },
      { aborted: false }
    )
    expect(() => engine.verifyTarget(specView.id, mpn)).toThrow('target-identity-ambiguous')
  })

  it('does not attribute tombstones when a manufacturer cannot be mapped to a canonical identity', async () => {
    const mpn = 'UNMAPPED-MFR-TOMB-001'
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn,
        mfr: 'vishay',
        manufacturerName: 'Vishay',
        status: 'tombstone'
      }),
      catalogPairFixture('resistor', 1, {
        mpn,
        mfr: 'giantohm',
        manufacturerName: 'GiantOhm',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    const unmappedManual = await engine.run(
      {
        ...defaults,
        id: 'unmapped-manual',
        facts,
        catalogRules: projection.rules,
        input: {
          kind: 'manual',
          category: 'resistor',
          manufacturer: 'Unknown Custom Fab',
          partNumber: mpn
        }
      },
      { aborted: false }
    )
    expect(
      unmappedManual.diagnostics.some(
        (entry) =>
          typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'CATALOG_TOMBSTONE'
      )
    ).toBe(false)

    const mappedManual = await engine.run(
      {
        ...defaults,
        id: 'mapped-manual',
        facts,
        catalogRules: projection.rules,
        input: {
          kind: 'manual',
          category: 'resistor',
          manufacturer: 'GiantOhm',
          partNumber: mpn
        }
      },
      { aborted: false }
    )
    const mappedTombstones = mappedManual.diagnostics.filter(
      (entry) =>
        typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'CATALOG_TOMBSTONE'
    )
    expect(mappedTombstones).toEqual([
      expect.objectContaining({
        kind: 'CATALOG_TOMBSTONE',
        partKey: 'giantohm:' + mpn,
        manufacturerSlug: 'giantohm'
      })
    ])

    const templateMatch = registry.parse!({
      kind: 'parse',
      partNumber: 'GR0402F10KTAG00'
    }).matches[0]
    const customRegistry: import('@/domain/part-number/rule-core/types').RuleRegistry = {
      ...registry,
      parse(input) {
        if (input.partNumber !== mpn) return registry.parse!(input)
        return {
          status: 'matched',
          complete: true,
          conflictingCategories: [],
          matches: [
            {
              ...templateMatch,
              ruleId: 'custom-unmapped-rule',
              manufacturer: 'Unknown Custom Fab',
              series: 'CUST',
              partNumber: mpn
            }
          ],
          diagnostics: []
        }
      }
    }
    const customEngine = new BusinessEngine(customRegistry)
    const unmappedRuleView = await customEngine.run(
      {
        ...defaults,
        id: 'unmapped-rule',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'parse', partNumber: mpn }
      },
      { aborted: false }
    )
    expect(
      unmappedRuleView.diagnostics.some(
        (entry) =>
          typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'CATALOG_TOMBSTONE'
      )
    ).toBe(false)
  })
})

describe('decomposed pool retention, reuse isolation, and ownership consistency', () => {
  it('isolates shared BOM pools across reuse scopes and fact-snapshot generations, zeroing usage on final release', async () => {
    const engine = new BusinessEngine(registry)
    const factsA = [catalogFactFixture('resistor', 0, { overrides: { mpn: 'GEN-A-10K' } }).fact]
    const factsB = [...factsA]
    const bomInput: BusinessRun['input'] = {
      kind: 'bom',
      input: { context: 'FULL_BOM_ROW', text: '电阻 10kΩ 0402 ±1% 1/16W' }
    }

    const r1 = await engine.run({ ...defaults, id: 'dup-1', facts: factsA, reuseScope: 'job-1', input: bomInput }, { aborted: false })
    const afterFirst = engine.poolUsage
    const r2 = await engine.run({ ...defaults, id: 'dup-2', facts: factsA, reuseScope: 'job-1', input: bomInput }, { aborted: false })
    const afterReuse = engine.poolUsage
    // Shared BOM reuse does not duplicate candidate counts
    expect(afterReuse.candidates).toBe(afterFirst.candidates)
    expect(engine.page(r2.id, 0, 20)).toEqual(engine.page(r1.id, 0, 20))

    // Distinct reuseScope and distinct fact snapshot array each retain independently
    const r3 = await engine.run({ ...defaults, id: 'scope-2', facts: factsA, reuseScope: 'job-2', input: bomInput }, { aborted: false })
    const r4 = await engine.run({ ...defaults, id: 'gen-2', facts: factsB, reuseScope: 'job-1', input: bomInput }, { aborted: false })
    expect(engine.poolUsage.candidates).toBe(afterFirst.candidates * 3)

    engine.release(r1.id)
    // Shared pool stays alive until r2 also releases
    expect(engine.page(r2.id, 0, 1)).toHaveLength(1)
    engine.release(r2.id)
    engine.release(r3.id)
    engine.release(r4.id)
    expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })

  it('recovers pool and decode charges cleanly after budget exhaustion or cancellation', async () => {
    const tightEngine = new BusinessEngine(registry, { ...BUSINESS_POOL_BUDGET, bytes: 256 })
    await expect(
      tightEngine.run(
        { ...defaults, id: 'over-budget', input: { kind: 'text', text: '1kΩ 0603 ±1%' } },
        { aborted: false }
      )
    ).rejects.toThrow('business-pool-budget-exceeded')
    expect(tightEngine.poolUsage).toEqual({ bytes: 0, candidates: 0 })

    const normalEngine = new BusinessEngine(registry)
    const signal = { aborted: false }
    const pending = normalEngine.run(
      { ...defaults, id: 'cancel-mid', input: { kind: 'text', text: '10kΩ' } },
      signal
    )
    signal.aborted = true
    await expect(pending).rejects.toThrow('cancelled')
    expect(normalEngine.poolUsage).toEqual({ bytes: 0, candidates: 0 })

    // Reusing the same id after failure/cancellation succeeds cleanly
    const recovered = await normalEngine.run(
      { ...defaults, id: 'cancel-mid', input: { kind: 'text', text: '10kΩ 0402 ±1%' } },
      { aborted: false }
    )
    expect(recovered.complete).toBe(true)
    normalEngine.release(recovered.id)
    expect(normalEngine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })

  it('applies identical Catalog ownership rules in candidate assembly and verifyTarget while allowing valid packaging variants', async () => {
    const { projection, facts } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, {
        mpn: 'GR0402F10KTAG00',
        mfr: 'giantohm',
        manufacturerName: 'GaintOhm (鼎声)',
        status: 'tombstone'
      })
    ])
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...defaults,
        id: 'own-check',
        facts,
        catalogRules: projection.rules,
        input: { kind: 'text', text: '10kΩ 0402 ±1%' }
      },
      { aborted: false }
    )
    expect(engine.page(view.id, 0, 20).map((d) => d.fact.entry.partNumber)).not.toContain(
      'GR0402F10KTAG00'
    )
    expect(() => engine.verifyTarget(view.id, 'GR0402F10KTAG00')).toThrow('target-rule-unsupported')
    // Non-owned valid packaging variant outside the default generation pool remains verifiable
    const variant = engine.verifyTarget(view.id, 'GR0402F10KTBG00')
    expect(variant.fact.entry.partNumber).toBe('GR0402F10KTBG00')
    expect(variant.compatible).toBe(true)
    engine.release(view.id)
  })
})

it.each(['smart', 'text', 'bom'] as const)('respects source ownership before supplementing %s specifications', async (kind) => {
  const mpn = 'GR0402F10KTAG00'
  const text = '10kΩ ' + mpn
  const input: BusinessRun['input'] = kind === 'bom' ? { kind, input: { context: 'FULL_BOM_ROW', text } } : { kind, text }
  const engine = new BusinessEngine(registry)
  for (const state of ['tombstone', 'conflict', 'missing', 'other-maker', 'absent'] as const) {
    const { facts, projection } = catalogFactsFromPairs(state === 'absent' ? [] : [
      catalogPairFixture('resistor', 0, {
        mpn, packageCode: '0402', status: state === 'tombstone' || state === 'other-maker' ? 'tombstone' : 'verified',
        ...(state === 'other-maker' ? { mfr: 'yageo', manufacturerName: 'Yageo' } : {}),
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: state === 'conflict' ? 0.25 : undefined }
      })
    ])
    const view = await engine.run({ ...defaults, id: state, input, facts, catalogRules: projection.rules }, { aborted: false })
    expect(view.blocked).toBe(false)
    expect(view.request?.coreValue).toBe(10000)
    expect(view.request?.capability.power, state).toBe(state === 'absent' ? 0.0625 : undefined)
    // An other-maker tombstone does not globally suppress rules, but bare source identity
    // is unresolved; do not supplement from a decoded vendor without explicit evidence.
    if (state === 'tombstone' || state === 'conflict' || state === 'other-maker') {
      expect(view.request?.package).toBeUndefined()
      expect(view.request?.capability.tolerance).toBeUndefined()
      expect(view.diagnostics).toContainEqual(expect.objectContaining({ kind: 'UNVERIFIED_SOURCE_PN' }))
    } else {
      expect(view.request?.package).toBe('0402')
      expect(view.inputEvidence.fieldOrigins).toContainEqual(expect.objectContaining({
        field: 'package', source: 'pn-fallback', ...(state === 'missing' ? { catalogKey: 'giantohm:' + mpn } : {})
      }))
    }
    engine.release(view.id)
  }
})

it.each([false, true])('requires a package for TCC generation with catalog present=%s', async (present) => {
  const facts = present ? [catalogFactFixture('mlcc', 0, { overrides: {
    mpn: 'CAP-100N', specs: { capacitanceF: 1e-7, dielectric: 'X5R', ratedVoltageV: 10 }
  } }).fact] : []
  const engine = new BusinessEngine(registry)
  for (const text of ['100nF', '100nF 0603']) {
    const view = await engine.run({ ...defaults, facts, id: text, input: { kind: 'text', text, category: 'mlcc' } }, { aborted: false })
    const rows = engine.page(view.id, 0, 1000)
    expect(rows.some((row) => row.fact.source === 'rule-generated')).toBe(text.includes('0603'))
    expect(rows.filter((row) => row.fact.source === 'catalog-local')).toHaveLength(Number(present))
    engine.release(view.id)
  }
})

it.each([0.25, undefined])('recomputes permitted advantages for shared BOM pools with second rating %s', async (power) => {
  const pair = (mpn: string, series: string, ratedPowerW?: number) => catalogPairFixture('resistor', 0, {
    mpn, series, seriesName: series.toUpperCase(), specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW }
  })
  const { facts, projection } = catalogFactsFromPairs([pair('RA', 'gr', 0.1), pair('RB', 'ag', power)])
  const engine = new BusinessEngine(registry)
  const run = { ...defaults, facts, catalogRules: projection.rules, reuseScope: 'job',
    input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '10kΩ 0603 ±1%' } } } as const
  const signal = { aborted: false }
  const a = await engine.run({ ...run, id: 'all' }, signal)
  const before = engine.page(a.id, 0, 20)
  const usage = engine.poolUsage
  const b = await engine.run({ ...run, id: 'limited' }, signal)
  expect(engine.poolUsage.candidates).toBe(usage.candidates)
  expect(engine.poolUsage.bytes).toBeGreaterThan(usage.bytes)
  expect(engine.page(b.id, 0, 1)[0]).toBe(before[0])
  const capture = { revision: 1, snapshot: { revision: 1, config: defaultAutoRecommendationConfig() },
    namespace: { kind: 'bundled' }, bypass: false } as const
  const first = autoRecommendationIdentityForEntry(facts[0].entry, capture.namespace)
  const config = defaultAutoRecommendationConfig()
  config.resistor[first.manufacturerKey!] = { mode: 'selected', seriesKeys: [first.seriesKey!], seriesDielectricKeys: {} }
  const restricted = { ...capture, revision: 2, snapshot: { revision: 2, config } }
  const expected = power ? { state: 'dominant', identity: facts[1].identity } :
    { state: 'pending', reason: 'missing-evidence', field: 'power' }
  expect(engine.assessPool(a.id, capture, 'bom-default', signal)).toMatchObject(expected)
  expect(engine.assessPool(b.id, restricted, 'bom-default', signal)).toMatchObject({
    state: 'unique', source: 'verified', identity: facts[0].identity })
  expect(engine.assessPool(a.id, capture, 'bom-default', signal)).toMatchObject(expected)
  expect(engine.page(b.id, 0, 20)).toEqual(before)
  expect(before.some((row) => row.fact.identity === facts[1].identity)).toBe(true)
  expect(before.some((row) => row.fact.source === 'rule-generated')).toBe(true)
  engine.release(a.id)
  engine.release(b.id)
  expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
})

it.each([0.25, 0.1])('reuses immutable automatic judgments (including ties) per permission and run at %s W', async power => {
  const pair = (mpn: string, ratedPowerW: number) => catalogPairFixture('resistor', 0, {
    mpn, packageCode: '0603', series: power === 0.1 || mpn === 'CACHE-A' ? 'gr' : 'ag', seriesName: power === 0.1 || mpn === 'CACHE-A' ? 'GR' : 'AG', specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW }
  })
  const { facts, projection } = catalogFactsFromPairs([pair('CACHE-A', 0.1), pair('CACHE-B', power)])
  const engine = new BusinessEngine(registry)
  const request = { ...defaults, facts, catalogRules: projection.rules,
    input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '10kΩ 0603 ±1%' } } } as const
  const capture = { revision: 1, snapshot: { revision: 1, config: defaultAutoRecommendationConfig() },
    namespace: { kind: 'bundled' }, bypass: false } as const
  const signal = { aborted: false }
  const view = await engine.run({ ...request, id: 'cache-run' }, signal)
  const evaluate = vi.spyOn(engine, 'assessPool')
  const verified = engine.automaticChoice(view.id, capture, false)
  if (power === 0.25) expect(verified.judgment).toMatchObject({ identity: facts[1].identity, source: 'verified' })
  else expect(verified.judgment).toMatchObject({ unresolvedTie: true })
  for (let i = 0; i < 10; i++) {
    // The production Worker receives structured-cloned captures on each request.
    expect(engine.automaticChoice(view.id, structuredClone(capture), false)).toEqual(verified)
  }
  expect(evaluate).toHaveBeenCalledTimes(1)
  const draft = engine.automaticChoice(view.id, capture, true)
  expect(engine.automaticChoice(view.id, structuredClone(capture), true)).toEqual(draft)
  expect(evaluate).toHaveBeenCalledTimes(2)
  if (power === 0.25) {
    const first = autoRecommendationIdentityForEntry(facts[0].entry, capture.namespace)
    const config = defaultAutoRecommendationConfig()
    config.resistor[first.manufacturerKey!] = { mode: 'selected', seriesKeys: [first.seriesKey!], seriesDielectricKeys: {} }
    const restricted = { ...capture, snapshot: { ...capture.snapshot, config } }
    expect(engine.automaticChoice(view.id, restricted, false).judgment).toMatchObject({ identity: facts[0].identity, source: 'verified' })
    expect(evaluate).toHaveBeenCalledTimes(3)
  }
  const revised = { ...capture, revision: 2, snapshot: { ...capture.snapshot, revision: 2 } }
  expect(engine.automaticChoice(view.id, revised, false)).toEqual(verified)
  expect(evaluate).toHaveBeenCalledTimes(power === 0.25 ? 4 : 3)
  engine.release(view.id)
  expect(engine.automaticChoice(view.id, revised, false).judgment).toEqual({ state: 'pending', reason: 'unavailable' })
  const rerun = await engine.run({ ...request, id: view.id }, signal)
  const prior = evaluate.mock.calls.length
  expect(engine.automaticChoice(rerun.id, revised, false)).toEqual(verified)
  expect(evaluate).toHaveBeenCalledTimes(prior + 1)
  engine.release(rerun.id)
  expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
})

it('does not retain a failed or cancelled automatic evaluation, but retains a complete no-winner judgment', async () => {
  const engine = new BusinessEngine(createRuleRegistry([]))
  const view = await engine.run({ ...defaults, id: 'empty-cache',
    input: { kind: 'text', text: '10kΩ 0603 ±1%', category: 'resistor' } }, { aborted: false })
  expect(view).toMatchObject({ complete: true, availableCount: 0 })
  const capture = { revision: 0, snapshot: { revision: 0, config: defaultAutoRecommendationConfig() },
    namespace: { kind: 'bundled' }, bypass: false } as const
  const evaluate = vi.spyOn(engine, 'assessPool')
  evaluate.mockImplementationOnce(() => { throw new Error('synthetic-evaluation-error') })
  expect(() => engine.automaticChoice(view.id, capture, false)).toThrow('synthetic-evaluation-error')
  evaluate.mockReturnValueOnce({ state: 'pending', reason: 'cancelled' })
  expect(engine.automaticChoice(view.id, capture, false).judgment).toEqual({ state: 'pending', reason: 'cancelled' })
  const empty = engine.automaticChoice(view.id, capture, false)
  expect(empty.judgment).toMatchObject({ state: 'pending', reason: 'no-candidate' })
  expect(engine.automaticChoice(view.id, structuredClone(capture), false)).toEqual(empty)
  expect(evaluate).toHaveBeenCalledTimes(3)
  engine.release(view.id)
})

it('skips cache admission at the existing pool byte limit without losing the judgment or its refund', async () => {
  const rules = createRuleRegistry([])
  const request = { ...defaults, id: 'tight-cache', input: { kind: 'text', text: '10kΩ 0603 ±1%', category: 'resistor' } } as const
  const signal = { aborted: false }
  const normal = new BusinessEngine(rules)
  const view = await normal.run(request, signal)
  const bytes = normal.poolUsage.bytes
  expect(view.complete).toBe(true)
  expect(bytes).toBeGreaterThan(0)
  const capture = { revision: 0, snapshot: { revision: 0, config: defaultAutoRecommendationConfig() },
    namespace: { kind: 'bundled' }, bypass: false } as const
  const choice = normal.automaticChoice(view.id, capture, false)
  expect(normal.poolUsage.bytes).toBeGreaterThan(bytes)
  normal.release(view.id)
  expect(normal.poolUsage).toEqual({ bytes: 0, candidates: 0 })

  const tight = new BusinessEngine(rules, { ...BUSINESS_POOL_BUDGET, bytes })
  const limited = await tight.run(request, signal)
  const evaluate = vi.spyOn(tight, 'assessPool')
  expect(tight.automaticChoice(limited.id, capture, false)).toEqual(choice)
  expect(tight.automaticChoice(limited.id, capture, false)).toEqual(choice)
  expect(evaluate).toHaveBeenCalledTimes(2)
  expect(tight.poolUsage.bytes).toBe(bytes)
  tight.release(limited.id)
  expect(tight.poolUsage).toEqual({ bytes: 0, candidates: 0 })
})
