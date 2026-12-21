import { describe, it, expect } from 'vitest'
import { BusinessEngine, type BusinessRun } from '@/features/materials/engine'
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
  expect(() => engine.verifyTarget(view.id, 'RC0603FR-0710KL')).toThrow('target-context-blocked')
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
