import * as evaluation from '@/features/materials/part-number/candidate-evaluation'
import { readInductorParams } from '@/features/materials/part-number/categories/inductor/projection'
import { describe, expect, it, vi } from 'vitest'
import { BusinessEngine } from '@/features/materials/engine'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import {
  prepareBusinessText,
  prepareBusinessBom,
  supplementBusinessInput,
  understandBusinessForm
} from '@/features/materials/part-number/input-understanding'
import { createCatalogContext } from '@/features/materials/part-number/catalog-context'
import {
  createLexicalSpecUnderstandingCore,
  createSpecUnderstandingCore
} from '@/features/materials/part-number/spec-understanding-core'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import { bundledBusinessFacts, parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { factSets } from '../../part-number/support/editable-context'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
const capture = { revision: 0, snapshot: { revision: 0, config: defaultAutoRecommendationConfig() }, namespace: { kind: 'bundled' as const }, bypass: false }
const base = {
  facts: [],
  policy: createAllEnabledPolicySnapshot(),
  preferredManufacturers: [],
  budgetMs: 30000
}
const observed = () => {
  const parse = vi.fn(materialRules.parse!)
  return { parse, registry: { ...materialRules, parse } as RuleRegistry }
}
describe('catalog scope during input preparation', () => {
  it.each(['text', 'full row', 'named fields'] as const)(
    'reads supported facts once per %s preparation and rebuilds on the next call', mode => {
      const fact = catalogFactFixture('resistor').fact
      const support = vi.fn(() => fact.parameterSupport)
      const facts = Object.freeze([{ ...fact, get parameterSupport() { return support() } }])
      const text = '0402 56kΩ ±5% 1/16W'
      const prepare = () => {
        if (mode === 'text') return prepareBusinessText(text, { facts })
        if (mode === 'full row') return prepareBusinessBom({ context: 'FULL_BOM_ROW', text }, { facts })
        return prepareBusinessBom({
          context: 'STRUCTURED_BOM_FIELDS',
          fields: [{ name: '描述', value: text }, { name: '数量', value: '1200' }]
        }, { facts })
      }
      for (const calls of [1, 2]) {
        const result = prepare()
        expect(result.blocked).toBe(false)
        expect(result.request).toMatchObject({
          category: 'resistor', coreValue: 56000, package: '0402',
          capability: { tolerance: '±5%', power: 0.0625 }
        })
        if (mode !== 'text') expect(result.classification?.context).toBe(
          mode === 'full row' ? 'FULL_BOM_ROW' : 'STRUCTURED_BOM_FIELDS'
        )
        expect(support).toHaveBeenCalledTimes(calls)
      }
    }
  )

  it('uses only the current supported series to distinguish a series from a target PN', () => {
    const token = 'ABC12345'
    const [resistor, ic] = catalogFactsFromPairs([
      catalogPairFixture('resistor'),
      catalogPairFixture('mcu')
    ]).facts
    const supported = { ...resistor, entry: { ...resistor.entry, series: token } }
    const opaque = { ...ic, entry: { ...ic.entry, series: token } }
    const known = Object.freeze([opaque, supported])
    const unknown = Object.freeze([opaque])
    for (const facts of [known, unknown, known]) {
      const result = prepareBusinessText(token, { facts })
      if (facts === known) {
        expect(result.intent.targetPartNumber).toBeUndefined()
        expect(result.sourcePns).toEqual([])
      } else {
        expect(result.intent).toMatchObject({ kind: 'IdentityLookupIntent', targetPartNumber: token })
      }
    }
  })

  it('checks input bounds before touching catalog facts', () => {
    const fact = catalogFactFixture('resistor').fact
    const support = vi.fn(() => fact.parameterSupport)
    const facts = [{ ...fact, get parameterSupport() { return support() } }]
    const text = 'x'.repeat(16385)
    expect(() => prepareBusinessText(text, { facts })).toThrow('input-limit')
    expect(() => prepareBusinessBom({ context: 'FULL_BOM_ROW', text }, { facts })).toThrow('input-limit')
    expect(() => prepareBusinessBom({
      context: 'STRUCTURED_BOM_FIELDS', fields: Array(257).fill({ name: '数量', value: '1' })
    }, { facts })).toThrow('input-limit')
    expect(support).not.toHaveBeenCalled()
  })
})

describe('Intent and staged source supplementation', () => {
  it.each([
    ['电阻 阻值:1.2R2', 'INVALID_FIELD'],
    ['电阻 阻值:−220mΩ', 'INVALID_FIELD'],
    ['电阻 220mΩ 330mΩ', 'FIELD_CONFLICT'],
    ['电容 100nF 220nF', 'FIELD_CONFLICT'],
    ['电感 2.2uH 4.7uH', 'FIELD_CONFLICT']
  ])('keeps invalid or contradictory values blocked in both text and full rows: %s', (text, kind) => {
    for (const prepared of [
      prepareBusinessText(text, { facts: [] }),
      prepareBusinessBom({ context: 'FULL_BOM_ROW', text }, { facts: [] })
    ]) {
      expect(prepared.blocked).toBe(true)
      expect(prepared.understanding.diagnostics).toContainEqual(expect.objectContaining({ kind, field: 'value' }))
    }
  })

  it('does not take a cross-category Samsung source as a resistor package or tolerance', () => {
    const result = supplementBusinessInput(
      prepareBusinessText('电阻 10kΩ CL10B104KB8NNNC', { facts: [] }), materialRules
    )
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({
      kind: 'CATEGORY_CONFLICT_SOURCE_PN', description: 'resistor', partNumber: 'mlcc'
    }))
    expect(result.request?.coreValue).toBe(10000)
    expect(result.request?.package).toBeUndefined()
    expect(result.request?.capability.tolerance).toBeUndefined()
  })

  it.each([
    ['resistor', '精度', '±oops%', 'tolerance'],
    ['resistor', '功率', '0W', 'power'],
    ['resistor', '工作温度', 'hot', 'temperature'],
    ['mlcc', '耐压', '0V', 'voltage'],
    ['mlcc', '容值', '0nF', 'value'],
    ['inductor', '感值', '0uH', 'value'],
    ['inductor', 'Isat', '0A', 'saturationCurrent'],
    ['inductor', 'Irms', '0A', 'rmsCurrent'],
    ['inductor', 'Irated', '0A', 'ratedCurrent'],
    ['inductor', '电流', '0A', 'current'],
    ['inductor', 'DCR', 'bad', 'dcr']
  ] as const)('rejects invalid %s %s without decoding a valid source PN', (category, name, value, field) => {
    const source = {
      resistor: 'GR0603F1KT5G00', mlcc: 'CL10B104KB8NNNC', inductor: 'SKFB160808PB2R2M'
    }[category]
    const { registry, parse } = observed()
    const prepared = prepareBusinessBom({
      context: 'STRUCTURED_BOM_FIELDS', category,
      fields: [{ name, value }, { name: 'MPN', value: source }]
    }, { facts: [] })
    expect(prepared.classification?.fieldErrors).toContainEqual({ field, value, code: 'INVALID_VALUE' })
    expect(prepared.blocked).toBe(true)
    expect(supplementBusinessInput(prepared, registry).blocked).toBe(true)
    expect(parse).not.toHaveBeenCalled()
  })

  it('keeps independent current limits, DCR and unrelated columns apart in a supplier BOM', () => {
    const prepared = prepareBusinessBom({
      context: 'STRUCTURED_BOM_FIELDS', category: 'inductor',
      fields: [
        { name: '感值', value: '2.2uH' }, { name: '电流', value: '1A' },
        { name: 'Irated', value: '1.5A' }, { name: 'Isat', value: '2A' },
        { name: 'Irms', value: '1.2A' }, { name: 'DCR', value: '80mΩ' },
        { name: '序号', value: '0402' }, { name: '采购备注码', value: '10kΩ' }
      ]
    }, { facts: [] })
    expect(prepared.blocked).toBe(false)
    expect(prepared.classification?.ignored).toContain('0402')
    expect(prepared.classification?.metadata.unknownColumns).toEqual(['采购备注码'])
    expect(prepared.request).toMatchObject({
      category: 'inductor', coreValue: 2.2e-6,
      capability: { current: { effective: 1, rated: 1.5, saturation: 2, rms: 1.2 }, dcrLimit: 0.08 }
    })
    expect(prepared.request?.package).toBeUndefined()
  })

  it.each([
    ['电阻 0Ω GR0603F1KT5G00', 'resistor', 0],
    ['电容 220nF CL10B104KB8NNNC', 'mlcc', 2.2e-7],
    ['电感 4.7uH SKFB160808PB2R2M', 'inductor', 4.7e-6]
  ] as const)('never fills missing fields from a conflicting source in %s', (raw, category, core) => {
    const result = supplementBusinessInput(prepareBusinessText(raw, { facts: [] }), materialRules)
    expect(result.blocked).toBe(false)
    expect(result.request?.coreValue).toBeCloseTo(core, 14)
    expect(result.understanding.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'value' })
    )
    expect(result.request).toMatchObject({ category, capability: {} })
    expect(result.request?.package).toBeUndefined()
    expect(result.automaticSourceIdentity).toBeNull()
    expect(result.request?.exactPartNumber).toBeUndefined()
    expect(result.understanding.fieldOrigins).toContainEqual(
      expect.objectContaining({ field: 'value', source: 'description' })
    )
    expect(result.understanding.fieldOrigins.some((origin) => origin.source === 'pn-fallback')).toBe(false)
  })

  it.each(['GR0603F1KT5G00 AG0603F1KT5G00', 'AG0603F1KT5G00 GR0603F1KT5G00'])(
    'retains both contributors when two series agree on a missing value: %s', sources => {
      const result = supplementBusinessInput(prepareBusinessText('电阻 0603 ' + sources, { facts: [] }), materialRules)
      expect(result.blocked).toBe(false)
      expect(result.request?.coreValue).toBe(1000)
      expect(result.understanding.fieldOrigins
        .filter(o => o.field === 'value' && o.source === 'pn-fallback')
        .map(o => o.partNumber).sort()).toEqual(['AG0603F1KT5G00', 'GR0603F1KT5G00'])
    }
  )

  it.each([
    ['220mΩ 1206', 'resistor', 0.22],
    ['0.1µF 0603 X7R', 'mlcc', 1e-7],
    ['4700nH', 'inductor', 4.7e-6]
  ] as const)('preserves SI magnitude and ignores BOM metadata for %s', (text, category, si) => {
    const inputs = [
      prepareBusinessText(text, { facts: [] }),
      prepareBusinessBom({
        context: 'STRUCTURED_BOM_FIELDS',
        fields: [
          { name: 'quantity', value: '10000' },
          { name: 'referenceDesignator', value: 'R0603' },
          { name: 'description', value: text }
        ]
      }, { facts: [] })
    ]
    expect(inputs[1].classification?.ignored).toEqual(expect.arrayContaining(['10000', 'R0603']))
    for (const value of inputs) {
      expect(value.blocked).toBe(false)
      expect(value.request?.category).toBe(category)
      expect(value.request?.coreValue).toBeCloseTo(si, 14)
      expect(value.request?.exactPartNumber).toBeUndefined()
    }
  })

  it.each([
    ['贴片电阻-1.1K/±1%/0201/1/20W', 1100, 0.05],
    ['电阻,29.4Kohm,1%,0201,50mW,25V,RCO201FR-0729K4L', 29400, 0.05],
    ['厚膜电阻_RC0201FR-073K24L_3.24KΩ_±1%_1/20W_-55-125°C_0201_消费_RoHS+HF_M00044', 3240, 0.05]
  ])('runs the unchanged Owner input through smart/text/BOM: %s', async (text, core, power) => {
    for (const kind of ['smart', 'text', 'bom'] as const) {
      const { registry, parse } = observed()
      const engine = new BusinessEngine(registry)
      const view = await engine.run(
        {
          ...base,
          id: kind,
          input:
            kind === 'bom' ? { kind, input: { context: 'FULL_BOM_ROW', text } } : { kind, text }
        },
        { aborted: false }
      )
      expect(view.blocked).toBe(false)
      expect(view.request).toMatchObject({
        category: 'resistor',
        coreValue: core,
        package: '0201',
        capability: { tolerance: '±1%', power }
      })
      expect(view.availableCount).toBeGreaterThan(0)
      expect(
        engine.page(view.id, 0, 100).map((decision) => decision.fact.entry.partNumber)
      ).toContain(core === 1100 ? 'GR0201F1K1TBG00' : core === 3240 ? 'GR0201F3K24TBG00' : 'GR0201F29K4TBG00')
      expect(parse).not.toHaveBeenCalled()
      if (text.startsWith('贴片'))
        expect(view.inputEvidence.symbolRoles).toEqual([
          { role: 'label-separator', start: 4, end: 5, category: 'resistor' }
        ])
      else
        expect(
          (view.inputEvidence.inputIntent as { sourcePartNumbers: string[] }).sourcePartNumbers
        ).toEqual([core === 3240 ? 'RC0201FR-073K24L' : 'RCO201FR-0729K4L'])
    }
  })
  it.each([
    '29.4Kohm',
    '29.4KOHM',
    '29.4kohm',
    '29.4kΩ',
    '29.4KR',
    '29K4',
    '29.4K',
    '29400Ω',
    '29400ohm'
  ])('consumes the whole resistance unit family: %s', (atom) => {
    expect(prepareBusinessText('电阻 ' + atom, { facts: [] }).request?.coreValue).toBe(29400)
  })
  it.each(['1Mohm', '1MOHM', '1MΩ', '1M'])('keeps mega-ohm prefixes: %s', (atom) => {
    expect(prepareBusinessText('电阻 ' + atom, { facts: [] }).request?.coreValue).toBe(1000000)
  })
  it.each([
    '贴片电阻 -1.1K',
    '贴片电阻- 1.1K',
    '电阻--1K',
    '电阻-1Kfoo',
    '未知电阻-1K',
    '电阻-1K-2K',
    '-1.1K',
    '阻值:-1.1K',
    '电阻−1K',
    '电阻–1K',
    '电阻—1K',
    'resistor 1K resistor-1Kfoo'
  ])('blocks invalid symbol/role evidence: %s', (text) => {
    const value = prepareBusinessText(text, { facts: [] })
    expect(value.blocked, JSON.stringify(value)).toBe(true)
    expect(value.request?.coreValue).toBeUndefined()
  })
  it.each([
    ['电容-100nF', 'mlcc', 1e-7],
    ['电感-10uH', 'inductor', 1e-5],
    ['RESISTOR-0R', 'resistor', 0]
  ] as const)('uses the registered adjacent label form %s', (text, category, coreValue) => {
    const value = prepareBusinessText(text, { facts: [] })
    expect(value.blocked).toBe(false)
    expect(value.request?.category).toBe(category)
    expect(value.request?.coreValue).toBeCloseTo(coreValue, 12)
  })
  it.each(['电容 0nF', '电容 -1nF', '电感 0uH', '电感 -10uH'])(
    'does not rescue illegal non-resistor core: %s',
    (text) => {
      const { registry, parse } = observed()
      const value = supplementBusinessInput(
        prepareBusinessText(text + ' CL10B104KB8NNNC', { facts: [] }),
        registry
      )
      expect(value.blocked).toBe(true)
      expect(value.request?.coreValue).toBeUndefined()
      expect(parse).not.toHaveBeenCalled()
    }
  )
  it('retains unrelated hyphenated remarks as residual evidence', () => {
    const value = prepareBusinessText('电阻 1K 备注：供货-感知科技', { facts: [] })
    expect(value.blocked).toBe(false)
    expect(value.request?.coreValue).toBe(1000)
  })
  it('keeps the complete former source case raw and skips all decodes', () => {
    const text = 'UNIOHM/SMD 1206W4J0681T5E 1206 680Ω ±5% 1/4W LF'
    const { registry, parse } = observed()
    const value = supplementBusinessInput(prepareBusinessText(text, { facts: [] }), registry)
    expect(value.intent.raw).toBe(text)
    expect(value.sourcePns).toContain('1206W4J0681T5E')
    expect(value.request).toMatchObject({
      coreValue: 680,
      package: '1206',
      capability: { tolerance: '±5%', power: 0.25 }
    })
    expect(parse).not.toHaveBeenCalled()
  })
  it('does not decode an invalid core to discover a source category', () => {
    const { registry, parse } = observed()
    const value = supplementBusinessInput(
      prepareBusinessText('TCC0603X7R104K500CT -10k 0603', { facts: [] }),
      registry
    )
    expect(value.blocked).toBe(true)
    expect(value.understanding.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'INVALID_FIELD', field: 'value' })
    )
    expect(value.sourcePns).toEqual(['TCC0603X7R104K500CT'])
    expect(parse).not.toHaveBeenCalled()
  })
  it.each([
    ['10kΩ GR0603F10KT5G00', { coreValue: 10000, package: '0603', capability: { tolerance: '±1%' } }],
    [
      '100nF CL10B104KB8NNNC',
      {
        coreValue: 1e-7,
        package: '0603',
        dielectric: 'X7R',
        capability: { voltage: 50, tolerance: '±10%' }
      }
    ],
    [
      '2.2uH SKFB160808PB2R2M',
      { coreValue: 2.2e-6, package: '1.6×0.8mm', capability: { tolerance: '±20%' } }
    ]
  ])('supplements only allowed missing same-category fields: %s', (text, request) => {
    const { registry, parse } = observed()
    const first = prepareBusinessText(text, { facts: [] })
    expect(parse).not.toHaveBeenCalled()
    const next = supplementBusinessInput(first, registry)
    expect(next.request).toMatchObject(request)
    expect(next.requestVersion).toBe(2)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(next.intent).toBe(first.intent)
    expect(next.understanding.fieldOrigins.some((origin) => origin.source === 'pn-fallback')).toBe(
      true
    )
  })
  it('keeps conflicting source contributions and never chooses the first', () => {
    const { registry } = observed()
    const result = supplementBusinessInput(
      prepareBusinessText('电阻 0603 GR0603F1KT5G00 GR0603F10KT5G00', { facts: [] }),
      registry
    )
    expect(result.blocked).toBe(true)
    expect(result.request?.coreValue).toBeUndefined()
    expect(result.understanding.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'PN_FALLBACK_CONFLICT', field: 'value' })
    )
  })
  it('keeps unresolved footprint available for review without guessing or auto-applying', () => {
    const { registry, parse } = observed()
    const first = prepareBusinessBom(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: '封装', value: '1205' },
          { name: 'MPN', value: 'GR0603F1KT5G00' }
        ]
      },
      { facts: [] }
    )
    const next = supplementBusinessInput(first, registry)
    expect(next.footprintUnresolved).toBe(true)
    expect(next.request?.package).toBeUndefined()
    expect(next.automaticSourceIdentity).toBeNull()
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('BOM missing-core is one forward stage and target verification reuses the same PN decode', async () => {
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...base,
        id: 'source-only',
        input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: 'RC0603FR-0710KL' } }
      },
      { aborted: false }
    )
    expect(view.blocked).toBe(false)
    expect(view.inputEvidence.supplementation).toMatchObject({
      stage: 'supplemented',
      trigger: 'missing-core',
      requestVersion: 2
    })
    engine.verifyTarget(view.id, 'RC0603FR-0710KL')
    engine.verifyTarget(view.id, 'RC0603FR-0710KL')
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('BOM pre-generation supplement retains explicit core and captured Intent', async () => {
    const { registry, parse } = observed()
    const reference = parsedBusinessFact(
      materialRules.parse!({ kind: 'parse', partNumber: 'GR0603F2KT5G00' }).matches[0]
    )
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...base,
        facts: [reference],
        id: 'low-score',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'resistor',
            fields: [
              { name: 'value', value: '2kΩ' },
              { name: 'MPN', value: 'GR0603F1KT5G00' }
            ]
          }
        }
      },
      { aborted: false }
    )
    expect(view.request).toMatchObject({ coreValue: 2000 })
    expect(view.request?.package).toBeUndefined()
    expect(view.inputEvidence.automaticSourceIdentity).toBeNull()
    expect(view.inputEvidence.supplementation).toMatchObject({
      stage: 'supplemented',
      trigger: 'missing-fields'
    })
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'value' })
    )
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('BOM source decoding is independent of an empty pool', async () => {
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      {
        ...base,
        id: 'no-first',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            fields: [
              { name: '描述', value: '2.2uH 0603' },
              { name: 'MPN', value: 'LQH32PN100MGR0' }
            ]
          }
        }
      },
      { aborted: false }
    )
    expect(view.blocked).toBe(false)
    expect(view.availableCount).toBe(0)
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('pure PN is decoded once after an IdentityLookupIntent', async () => {
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    const view = await engine.run(
      { ...base, id: 'pn', input: { kind: 'smart', text: 'GR0603F10KT5G00' } },
      { aborted: false }
    )
    expect(view.inputEvidence.inputIntent).toMatchObject({
      kind: 'IdentityLookupIntent',
      targetPartNumber: 'GR0603F10KT5G00'
    })
    engine.verifyTarget(view.id, 'GR0603F10KT5G00')
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('form preserves explicit zero without a text roundtrip', () => {
    const result = understandBusinessForm({
      category: 'resistor',
      fields: {
        resistance: '0',
        package: '0603',
        tolerance: '±1%',
        power: '0.1W',
        voltage: '',
        raw: ''
      }
    })
    expect(result.request?.coreValue).toBe(0)
    expect(result.requestErrors).toEqual([])
  })
  it.each(['resistor', 'mlcc', 'inductor'] as const)(
    'rejects non-finite %s core before a CandidateRequest reaches generation',
    async (category) => {
      const unit = category === 'resistor' ? 'Ω' : category === 'mlcc' ? 'F' : 'H'
      const label = category === 'resistor' ? '电阻' : category === 'mlcc' ? '电容' : '电感'
      for (const atom of ['9'.repeat(400) + unit, 'Infinity' + unit, 'NaN' + unit]) {
        const { registry, parse } = observed()
        const engine = new BusinessEngine(registry)
        for (const kind of ['smart', 'text', 'bom'] as const) {
          const text = label + ' ' + atom + ' 0603'
          const view = await engine.run(
            {
              ...base,
              id: category + kind + atom,
              input:
                kind === 'bom'
                  ? { kind, input: { context: 'FULL_BOM_ROW', text, category } }
                  : { kind, text, category }
            },
            { aborted: false }
          )
          expect(view.blocked).toBe(true)
          expect(view.request?.coreValue).toBeUndefined()
          expect(view.diagnostics).toContainEqual(
            expect.objectContaining({ kind: 'INVALID_FIELD', field: 'value' })
          )
        }
        expect(parse).not.toHaveBeenCalled()
      }
    }
  )

  it.each(['0', '0R', '0Ω', '0K', '0kΩ', '0Mohm', 'R000', '0K0'])(
    'preserves the explicit zero core atom %s in text and named form',
    (atom) => {
      expect(prepareBusinessText('电阻 ' + atom + ' 0603', { facts: [] }).request?.coreValue).toBe(
        0
      )
      expect(
        understandBusinessForm({
          category: 'resistor',
          fields: {
            resistance: atom,
            package: '0603',
            tolerance: '±1%',
            power: '0.1W',
            voltage: '',
            raw: ''
          }
        }).request?.coreValue
      ).toBe(0)
    }
  )
})


describe('percent-suffixed source and target identity boundaries', () => {
  const partNumber = 'LABTR1206-1/2W-220mR-1%'

  it('keeps a composed synthetic row through smart, text and BOM without source decoding', async () => {
    const row = { raw: '测试样品\t电阻 1206 ±1% 1/2W 220mΩ ' + partNumber + ' 独立构造' }
    for (const kind of ['smart', 'text', 'bom'] as const) {
      const {registry, parse} = observed()
      const engine = new BusinessEngine(registry)
      const view = await engine.run({...base, id:kind, input:kind === 'bom'
        ? {kind, input:{context:'FULL_BOM_ROW', text:row.raw}} : {kind, text:row.raw}}, {aborted:false})
      expect(view.blocked, kind).toBe(false)
      expect(view.request).toMatchObject({category:'resistor', coreValue:0.22, package:'1206', capability:{tolerance:'±1%', power:0.5}})
      expect(view.inputEvidence.inputIntent).toMatchObject({kind:'SpecificationIntent', raw:row.raw, sourcePartNumbers:[partNumber]})
      expect(view.availableCount, kind).toBeGreaterThan(0)
      expect(parse).not.toHaveBeenCalled()
    }
  })

  it('queries the complete unknown target once without deriving specifications from its segments', async () => {
    const {registry, parse} = observed()
    const prepared = prepareBusinessText(partNumber, {facts:[]})
    expect(prepared.intent).toMatchObject({kind:'IdentityLookupIntent', targetPartNumber:partNumber, raw:partNumber})
    expect(prepared.request).toBeNull()
    expect(prepared.understanding.sourceIdentity).toBeNull()
    const engine = new BusinessEngine(registry)
    const view = await engine.run({...base, id:'unknown-percent-target', input:{kind:'smart', text:partNumber}}, {aborted:false})
    expect(view.request).toBeNull()
    expect(view.availableCount).toBe(0)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(parse).toHaveBeenCalledWith({kind:'parse', partNumber})
  })
})

describe('shared spec understanding core source-PN boundaries', () => {
  const resistorSource = {
    partNumber: 'GR0603F10KT5G00',
    manufacturer: 'GiantOhm（鼎声微电）',
    category: 'resistor' as const,
    series: 'GR',
    params: [
      { name: '阻值', value: '10kΩ', description: '' },
      { name: '封装', value: '0603', description: '' },
      { name: '精度', value: '±1%', description: '' }
    ]
  }
  const mlccSource = {
    partNumber: 'CL10B104KB8NNNC',
    manufacturer: 'Samsung（三星）',
    category: 'mlcc' as const,
    series: 'CL',
    params: [
      { name: '容值', value: '100nF', description: '' },
      { name: '封装', value: '0603', description: '' }
    ]
  }
  const core = createSpecUnderstandingCore((partNumber) => {
    if (partNumber === resistorSource.partNumber) return resistorSource
    if (partNumber === mlccSource.partNumber) return mlccSource
    return null
  })
  const emptyCatalog = createCatalogContext([])

  it('isolates lexical source notes from confirmed identities across parser instances', () => {
    const parse = vi.fn(() => resistorSource)
    const lexical = createSpecUnderstandingCore(parse, { lexicalOnly: true })
    const options = { catalog: emptyCatalog }
    const text = '电阻 1kΩ (MPN:GR0603F10KT5G00) （MPN:CL10B104KB8NNNC）'
    const expected = ['GR0603F10KT5G00', 'CL10B104KB8NNNC']
    const readNotes = () => lexical.understandSpecInput(text, options).unverifiedSourcePns.map(note => note.value)

    expect(readNotes()).toEqual(expected)
    expect(core.understandSpecInput(resistorSource.partNumber, options)).toMatchObject({
      intent: 'PN_ONLY',
      sourceIdentity: { partNumber: 'GR0603F10KT5G00', category: 'resistor' }
    })
    expect(core.understandSpecInput(text, options).unverifiedSourcePns).toEqual([])
    expect(readNotes()).toEqual(expected)
    expect(parse).not.toHaveBeenCalled()
  })

  it('does not backfill missing fields inside spec-understanding-core even when lexicalOnly is omitted', () => {
    const missingPackage = core.understandSpecInput('1kΩ GR0603F10KT5G00', { catalog: emptyCatalog })
    expect(missingPackage.blocked).toBe(false)
    expect(missingPackage.request).toMatchObject({ category: 'resistor', coreValue: 1000 })
    expect(missingPackage.request?.package).toBeUndefined()
    expect(missingPackage.request?.capability.tolerance).toBeUndefined()
    expect(missingPackage.fieldOrigins.some((origin) => origin.source === 'pn-fallback')).toBe(false)

    const missingCore = core.understandSpecInput('电阻 0603 GR0603F10KT5G00', { catalog: emptyCatalog })
    expect(missingCore.blocked).toBe(true)
    expect(missingCore.request?.coreValue).toBeUndefined()
    expect(missingCore.diagnostics).toContainEqual(expect.objectContaining({ kind: 'MISSING_CORE_PARAMETER' }))
    expect(missingCore.fieldOrigins.some((origin) => origin.source === 'pn-fallback')).toBe(false)
  })

  it('retains cross-category source PN diagnostics in spec-understanding-core', () => {
    const result = core.understandSpecInput('1kΩ 0603 CL10B104KB8NNNC', { catalog: emptyCatalog })
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({ category: 'resistor', coreValue: 1000, package: '0603' })
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'CATEGORY_CONFLICT_SOURCE_PN',
        description: 'resistor',
        partNumber: 'mlcc'
      })
    )
  })
})

describe('BOM source supplementation before scoring', () => {
  it('decodes the source MPN once and supplements 1/16W into the request before candidate generation', async () => {
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    try {
      const view = await engine.run(
        {
          ...base,
          id: 'pre-generation-supplement',
          input: {
            kind: 'bom',
            input: {
              context: 'STRUCTURED_BOM_FIELDS',
              category: 'resistor',
              fields: [
                { name: 'value', value: '10kΩ' },
                { name: 'package', value: '0402' },
                { name: 'tolerance', value: '±1%' },
                { name: 'MPN', value: 'GR0402F10KTAG00' }
              ]
            }
          }
        },
        { aborted: false }
      )
      expect(parse).toHaveBeenCalledTimes(1)
      expect(view.request?.capability.power).toBe(0.0625)
      expect(view.inputEvidence.supplementation).toMatchObject({
        stage: 'supplemented',
        changed: true,
        requestVersion: 2
      })
      expect(view.availableCount).toBeGreaterThan(0)
    } finally {
      engine.release('pre-generation-supplement')
    }
  })
})

it.each(['no source', 'rule only', 'owned without power'] as const)(
  'tracks explicit fields and source power: %s',
  async (state) => {
    const mpn = 'GR0402F10KTAG00'
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    const { facts, projection } = catalogFactsFromPairs(
      state === 'owned without power'
        ? [
            catalogPairFixture('resistor', 0, {
              mpn,
              packageCode: '0402',
              specs: { resistanceOhm: 10000, tolerancePercent: 1 }
            })
          ]
        : []
    )
    const fields = [
      { name: '料号', value: 'GR0603F1KT5G00' },
      { name: 'value', value: '10kΩ' },
      { name: 'package', value: '0402' },
      { name: 'tolerance', value: '±1%' }
    ]
    if (state !== 'no source')
      fields.push({ name: 'MPN', value: mpn }, { name: '厂商料号', value: mpn })
    const view = await engine.run(
      {
        ...base,
        id: state,
        facts,
        catalogRules: projection.rules,
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'resistor',
            fields
          }
        }
      },
      { aborted: false }
    )
    expect(view.request?.coreValue).toBe(10000)
    expect(parse).toHaveBeenCalledTimes(state === 'no source' ? 0 : 1)
    const [first] = engine.page(view.id, 0, 1)
    if (state !== 'rule only') {
      expect(view.inputEvidence.supplementation).toMatchObject(state === 'no source'
        ? { stage: 'initial' } : { stage: 'supplemented', changed: false, requestVersion: 1 })
      expect(first.comparison.specMatch?.score).toBe(80 / 90)
      expect(view.request?.capability.power).toBeUndefined()
    } else {
      expect(view.inputEvidence.supplementation).toMatchObject({
        stage: 'supplemented',
        trigger: 'missing-fields',
        requestVersion: 2
      })
      expect(view.inputEvidence.fieldOrigins).toContainEqual(
        expect.objectContaining({ field: 'power', source: 'pn-fallback', partNumber: mpn })
      )
      expect(view.request?.capability.power).toBe(0.0625)
      expect(first.comparison.specMatch?.score).toBe(1)
      expect(
        first.comparison.specMatch?.breakdown.find((item) => item.field === 'power')
          ?.explicitlySubmitted
      ).toBeUndefined()
    }
  }
)

describe('DCR field boundaries', () => {
  it.each(['100mΩ', '0.1Ω', 'DCR 0.1Ω', '直流电阻：0.1Ω', '100 mΩ'])(
    'reads one explicit DCR value %s from a BOM column and a rule parameter',
    (value) => {
      const prepared = prepareBusinessBom(
        {
          context: 'STRUCTURED_BOM_FIELDS',
          category: 'inductor',
          fields: [
            { name: '感值', value: '1uH' },
            { name: 'DCR', value }
          ]
        },
        { facts: [] }
      )
      expect(prepared.classification?.fieldErrors).toEqual([])
      expect(prepared.blocked).toBe(false)
      expect(prepared.request?.capability.dcrLimit).toBe(0.1)
      expect(readInductorParams([{ name: 'DCR', value, description: '' }]).dcr).toBe(0.1)
    }
  )

  it.each(['-1mΩ', '100mΩjunk', '1mΩ 2mΩ', '0Ω'])('rejects invalid DCR %s', (value) => {
    const prepared = prepareBusinessBom(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'inductor',
        fields: [
          { name: '感值', value: '1uH' },
          { name: 'DCR', value }
        ]
      },
      { facts: [] }
    )
    expect(prepared.blocked).toBe(true)
    expect(prepared.classification?.fieldErrors).toContainEqual({
      field: 'dcr',
      value,
      code: 'INVALID_VALUE'
    })
    expect(readInductorParams([{ name: 'DCR', value, description: '' }]).dcr).toBeUndefined()
  })

  it('keeps bare ohms as resistance and requires a DCR context for ohms on an inductor', () => {
    const parse = (text: string) => prepareBusinessText(text, { facts: [] }).request
    expect(parse('电阻 0.1Ω')).toMatchObject({ category: 'resistor', coreValue: 0.1 })
    expect(parse('电感 1uH 0.1Ω')?.capability.dcrLimit).toBeUndefined()
    expect(parse('电感 1uH DCR 0.1Ω')?.capability.dcrLimit).toBe(0.1)
    expect(parse('电感 1uH 100mΩ')?.capability.dcrLimit).toBe(0.1)
  })
})

it('compares a structured BOM DCR against the catalog through paging and target verification', async () => {
  const pair = (mpn: string, dcrOhm: number) =>
    catalogPairFixture('inductor', 0, { mpn, specs: { inductanceH: 1e-6, dcrOhm } })
  const { facts, projection } = catalogFactsFromPairs([
    pair('COIL-OVER', 0.10000000000000002),
    pair('COIL-EQUAL', 0.1)
  ])
  const engine = new BusinessEngine(materialRules)
  const view = await engine.run(
    {
      ...base, id: 'coil-limit', facts, catalogRules: projection.rules,
      input: {
        kind: 'bom',
        input: {
          context: 'STRUCTURED_BOM_FIELDS', category: 'inductor',
          fields: [{ name: '感值', value: '1uH' }, { name: 'DCR', value: '100mΩ' }]
        }
      }
    },
    { aborted: false }
  )
  expect(view).toMatchObject({ blocked: false, complete: true, totalCount: 2 })
  for (const [offset, mpn, met] of [[0, 'COIL-EQUAL', true], [1, 'COIL-OVER', false]] as const) {
    const [row] = engine.page(view.id, offset, 1)
    expect(row.fact.entry.partNumber).toBe(mpn)
    for (const result of [row, engine.verifyTarget(view.id, mpn)]) {
      expect(result.compatible).toBe(met)
      expect(result.eligibleForVerifiedSelection).toBe(met)
      expect(result.comparison.specMatch?.score).toBe(met ? 1 : 60 / 70)
    }
  }
  engine.release(view.id)
  expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
})

describe('resistance values matching EIA package digits', () => {
  it.each(['0603', '1206', ''])('rejects ambiguous bare package digits in the resistance field with package "%s"', (size) => {
    const form = understandBusinessForm({
      category: 'resistor',
      fields: { resistance: '1206', package: size, tolerance: '±1%', power: '', voltage: '', raw: '' }
    })
    expect(form.requestErrors).toEqual([{ code: 'INVALID_FORM_FIELD', field: 'resistance', raw: '1206' }])
    expect(form.request?.coreValue).not.toBe(1206)
  })

  it.each([
    ['1206Ω', '1.206kΩ', 1206],
    ['1210Ω', '1.21kΩ', 1210],
    ['1812Ω', '1.812kΩ', 1812],
    ['2010Ω', '2.01kΩ', 2010],
    ['2512Ω', '2.512kΩ', 2512]
  ] as const)(
    'treats %s identically to %s without conflicting with explicit 0603 and 0.1W',
    async (ohmLiteral, kOhmLiteral, expectedOhm) => {
      const engine = new BusinessEngine(materialRules)
      const ohmView = await engine.run(
        {
          ...base,
          id: `ohm-${expectedOhm}`,
          input: {
            kind: 'bom',
            input: { context: 'FULL_BOM_ROW', text: `电阻 ${ohmLiteral} 0603 ±1% 0.1W` }
          }
        },
        { aborted: false }
      )
      const kOhmView = await engine.run(
        {
          ...base,
          id: `kohm-${expectedOhm}`,
          input: {
            kind: 'bom',
            input: { context: 'FULL_BOM_ROW', text: `电阻 ${kOhmLiteral} 0603 ±1% 0.1W` }
          }
        },
        { aborted: false }
      )
      try {
        expect(ohmView.blocked).toBe(false)
        expect(ohmView.diagnostics).toEqual([])
        expect(ohmView.request).toMatchObject({
          category: 'resistor',
          coreValue: expectedOhm,
          package: '0603',
          capability: { tolerance: '±1%', power: 0.1 }
        })
        expect(ohmView.availableCount).toBe(kOhmView.availableCount)
        expect(ohmView.availableCount).toBe(2)
        expect(engine.page(ohmView.id, 0, 10).map((d) => d.fact.entry.partNumber)).toEqual(
          engine.page(kOhmView.id, 0, 10).map((d) => d.fact.entry.partNumber)
        )
      } finally {
        engine.release(ohmView.id)
        engine.release(kOhmView.id)
      }
    }
  )

  it('keeps package extraction accurate for compound values, forms, and manufacturer PNs', () => {
    expect(extractResistorSpec('1206Ω')).toMatchObject({ package_: '', resistance: 1206, power: 0 })
    expect(extractResistorSpec('1206kΩ')).toMatchObject({ package_: '', resistance: 1206000, power: 0 })
    expect(extractResistorSpec('1206R')).toMatchObject({ package_: '', resistance: 1206, power: 0 })
    expect(extractResistorSpec('1206mΩ')).toMatchObject({ package_: '', resistance: 1.206, power: 0 })
    expect(extractResistorSpec('1206.5Ω')).toMatchObject({ package_: '', resistance: 1206.5, power: 0 })
    expect(extractResistorSpec('0.1206Ω')).toMatchObject({ package_: '', resistance: 0.1206, power: 0 })
    expect(extractResistorSpec('12060Ω')).toMatchObject({ package_: '', resistance: 12060, power: 0 })
    expect(extractResistorSpec('1206Ω 0603')).toMatchObject({ package_: '0603', resistance: 1206 })
    expect(extractResistorSpec('1206 1206Ω')).toMatchObject({ package_: '1206', resistance: 1206 })
    expect(extractResistorSpec('RC0805FR-0710KL')).toMatchObject({ package_: '0805', resistance: 10000 })
    expect(extractResistorSpec('0201WMF200KTEE')).toMatchObject({ package_: '0201', resistance: 200000 })
    expect(extractResistorSpec('CRCW060310K0FKEA')).toMatchObject({ package_: '0603' })

    const form = understandBusinessForm({
      category: 'resistor',
      fields: {
        resistance: '1206Ω',
        package: '0603',
        tolerance: '±1%',
        power: '0.1W',
        voltage: '',
        raw: ''
      }
    })
    expect(form.requestErrors).toEqual([])
    expect(form.request).toMatchObject({
      category: 'resistor',
      coreValue: 1206,
      package: '0603',
      capability: { tolerance: '±1%', power: 0.1 }
    })
  })
})

describe('lexical core isolation and BOM MPN-only supplementation', () => {
  it('keeps lexical core strictly free of PN_ONLY confirmation and note reinjection', () => {
    const lexical = createLexicalSpecUnderstandingCore()
    const emptyCatalog = createCatalogContext([])
    const standalone = lexical.understandSpecInput('GR0603F10KT5G00', { catalog: emptyCatalog })
    expect(standalone.intent).toBe('KEYWORD_SEARCH')
    expect(standalone.sourceIdentity).toBeNull()
    expect(standalone.sourcePartNumbers).toEqual(['GR0603F10KT5G00'])

    const noted = lexical.understandSpecInput('电阻 1kΩ (MPN:GR0603F10KT5G00)', { catalog: emptyCatalog })
    expect(noted.unverifiedSourcePns.map((note) => note.value)).toEqual(['GR0603F10KT5G00'])
  })

  it('routes MPN-only BOM rows through source supplementation while keeping verifyTarget independent', async () => {
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run(
      {
        ...base,
        id: 'bom-mpn-only',
        input: {
          kind: 'bom',
          input: { context: 'FULL_BOM_ROW', text: 'GR0402F10KTAG00' }
        }
      },
      { aborted: false }
    )
    try {
      expect(view.blocked).toBe(false)
      expect(view.request).toMatchObject({
        category: 'resistor',
        coreValue: 10000,
        package: '0402',
        capability: { tolerance: '±1%', power: 0.0625 }
      })
      expect(view.inputEvidence.supplementation).toMatchObject({
        stage: 'supplemented',
        trigger: 'missing-core'
      })
      const manualTarget = engine.verifyTarget(view.id, 'GR0402F10KTBG00')
      expect(manualTarget.fact.entry.partNumber).toBe('GR0402F10KTBG00')
      expect(manualTarget.compatible).toBe(true)
    } finally {
      engine.release(view.id)
    }
  })
})

describe('BOM execution and cache budgets', () => {
  it.each(['verified', 'tombstone', 'ambiguous', 'complete', 'blocked'] as const)(
    'enforces single-pass supplementation, derivation, and pool evaluation budgets for %s', async (state) => {
      const mpn = 'ZZZ10000'
      const pair = catalogPairFixture('resistor', 0, { mpn, status: state === 'tombstone' ? 'tombstone' : 'verified',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } })
      const { facts, projection } = catalogFactsFromPairs(state === 'ambiguous'
        ? [pair, catalogPairFixture('resistor', 2, { mpn, mfr: 'yageo', manufacturerName: 'Yageo' })] : [pair])
      const fields = [{ name: 'MPN', value: mpn }, { name: 'value', value: '10kΩ' },
        { name: 'package', value: '0603' }, { name: 'tolerance', value: '±1%' }]
      if (state === 'complete') fields.push({ name: 'power', value: '0.1W' })
      if (state === 'blocked') fields.push({ name: 'power', value: '-1W' })
      const { registry, parse } = observed()
      const evaluate = vi.spyOn(evaluation, 'evaluateBusinessPoolAsync')
      const plan = vi.fn(registry.rules.find((rule) => rule.plan)!.plan!)
      const engine = new BusinessEngine({ ...registry, rules: registry.rules.map((rule) =>
        rule === registry.rules.find((item) => item.plan) ? { ...rule, plan } : rule) })
      try {
        const run = { ...base, facts, catalogRules: projection.rules, id: state,
          input: { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields } } } as const
        const view = await engine.run(run, { aborted: false })
        expect(view.blocked).toBe(state === 'blocked')
        expect(view.request?.capability.power).toBe(state === 'verified' ? 0.25 : state === 'complete' ? 0.1 : undefined)
        if (state === 'verified') {
          expect(view.inputEvidence.fieldOrigins).toContainEqual(expect.objectContaining({
            field: 'power', catalogKey: pair.item.partKey, source: 'pn-fallback' }))
          expect(plan.mock.calls[0][0].capability.power).toBe(0.25)
          expect(view.complete).toBe(true)
        }
        expect(parse).toHaveBeenCalledTimes(state === 'blocked' ? 0 : 1)
        expect(plan).toHaveBeenCalledTimes(state === 'blocked' ? 0 : 1)
        expect(evaluate).toHaveBeenCalledTimes(state === 'blocked' ? 0 : 1)
      } finally {
        evaluate.mockRestore()
      }
    }
  )

  it('does not parse, supplement or evaluate again on an exact full-row cache hit', async () => {
    const { registry, parse } = observed()
    const engine = new BusinessEngine(registry)
    const evaluate = vi.spyOn(evaluation, 'evaluateBusinessPoolAsync')
    const run = { ...base, reuseScope: 'same-job', input: { kind: 'bom',
      input: { context: 'FULL_BOM_ROW', text: 'RC0603FR-0710KL' } } } as const
    try {
      const first = await engine.run({ ...run, id: 'first' }, { aborted: false })
      const next = await engine.run({ ...run, id: 'next' }, { aborted: false })
      expect(next.inputEvidence.supplementation).toMatchObject({ stage: 'supplemented', changed: true })
      expect(next.request).toEqual(first.request)
      expect(evaluate).toHaveBeenCalledTimes(1)
      expect(parse).toHaveBeenCalledTimes(1)
    } finally {
      evaluate.mockRestore()
    }
  })
})

describe('explicit BOM identity and independent specification evidence', () => {
  it.each([
    ['10kΩ', true],
    ['10000Ω', true],
    ['1kΩ', false]
  ] as const)('keeps the independently specified target of %s', async (value, valid) => {
    const mpn = 'XYZ10000'
    const { facts, projection } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mpn, specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } }),
      catalogPairFixture('resistor', 2, { mpn: 'XYZ1000', specs: { resistanceOhm: 1000, tolerancePercent: 1, ratedPowerW: 0.25 } })
    ])
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({
      ...base, facts, catalogRules: projection.rules, id: value,
      input: { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor',
        fields: [{ name: 'MPN', value: mpn }, { name: 'Value', value }] } }
    }, { aborted: false })
    expect(view.request?.coreValue).toBe(valid ? 10000 : 1000)
    expect(view.inputEvidence.automaticSourceIdentity).toBe(valid ? facts[0].identity : null)
    const choice = engine.automaticChoice(view.id, capture, true)
    if (valid) expect(choice.judgment).toMatchObject({ source: 'verified', identity: facts[0].identity })
    else expect(choice.judgment).toMatchObject({ state: 'pending', reason: 'source-review-required' })
    if (!valid) {
      expect(view.request?.package).toBeUndefined()
      expect(view.diagnostics).toContainEqual(expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'value' }))
    }
    engine.release(view.id)
  })

  it.each(['LOT2026', 'PCB2026-A'])('does not promote an ordinary remark %s to an explicit target', (remark) => {
    const prepared = prepareBusinessBom({ context: 'FULL_BOM_ROW', text: `电阻 10kΩ 0603 ±1% 0.1W ${remark}` }, { facts: [] })
    const { registry, parse } = observed()
    const result = supplementBusinessInput(prepared, registry)
    expect(result.request?.coreValue).toBe(10000)
    expect(result.automaticSourceIdentity).toBeUndefined()
    expect(parse).not.toHaveBeenCalled()
  })

  it('keeps multiword structured current labels distinct', () => {
    const result = prepareBusinessBom({ context: 'STRUCTURED_BOM_FIELDS', category: 'inductor', fields: [
      { name: 'Value', value: '2.2uH' },
      { name: 'RMS Current', value: '500mA' },
      { name: 'Saturation Current', value: '2A' }
    ] }, { facts: [] })
    expect(result.blocked).toBe(false)
    expect(result.request?.capability.current).toEqual({ rms: 0.5, saturation: 2 })
  })
})

describe('source disambiguation and placement at the shared engine entry', () => {
  it.each([undefined, 'Yageo', 'giantohm'])('does not guess a manufacturer for shared MPN (%s)', async (maker) => {
    const mpn = 'XYZ-SHARED-10000'
    const { facts, projection } = catalogFactsFromPairs([
      catalogPairFixture('resistor', 0, { mpn, specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } }),
      catalogPairFixture('resistor', 2, { mpn, mfr: 'yageo', manufacturerName: 'Yageo', specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } })
    ])
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({ ...base, facts, catalogRules: projection.rules, id: maker ?? 'unknown',
      input: { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor',
        fields: [{ name: 'MPN', value: mpn }, { name: 'Value', value: '10kΩ' },
          ...(maker ? [{ name: 'Manufacturer', value: maker }] : [])] } }
    }, { aborted: false })
    const choice = engine.automaticChoice(view.id, capture, true)
    if (!maker) expect(choice.judgment).toMatchObject({ state: 'pending', reason: 'source-review-required' })
    else expect(choice.winner?.fact.entry.localCatalog?.manufacturerSlug).toBe(maker.toLowerCase())
    engine.release(view.id)
  })
  it.each([['DNP',''],['yes','yes'],['maybe','']] as const)('does not match an excluded or disputed structured row (%s/%s)', async (fitted,dnp) => {
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({ ...base, id: fitted, input: { kind: 'bom', input: {context:'STRUCTURED_BOM_FIELDS', category:'resistor',
      fields: [{name:'Value',value:'10kΩ'}, {name:'Package',value:'0603'}, {name:'Fitted',value:fitted},{name:'DNP',value:dnp}] } } }, {aborted:false})
    expect(view.blocked).toBe(true)
    expect(view.availableCount).toBe(0)
    expect(view.diagnostics).toContainEqual({ kind: fitted === 'DNP' ? 'PLACEMENT_EXCLUDED' : 'PLACEMENT_STATE_AMBIGUOUS' })
    engine.release(view.id)
  })

  it.each([['0402','0402'],['R_0603_1608Metric','0603'],['R_0603_1005Metric',undefined],['MysteryFootprint',undefined]] as const)(
    'uses only independently known footprint evidence (%s)', (footprint,pkg) => {
      const prepared = prepareBusinessBom({context:'STRUCTURED_BOM_FIELDS',category:'resistor',fields:[{name:'Value',value:'10kΩ'},{name:'Footprint',value:footprint}]},{facts:[]})
      expect(prepared.blocked).toBe(false)
      expect(prepared.request?.package).toBe(pkg)
      if (!pkg) expect(prepared.automaticSourceIdentity).toBeNull()
    }
  )

  it('requires independent verification of explicit free-text MPN even with all specification fields', async () => {
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({ ...base, id:'label', input:{kind:'bom', input:{context:'FULL_BOM_ROW',text:'电阻 10kΩ 0603 ±1% 0.1W MPN:UNKNOWN1234'}} },{aborted:false})
    expect(view.request?.coreValue).toBe(10000)
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
    engine.release(view.id)
  })
})

it('verifies a trusted zero-ohm MPN-only row instead of treating zero as missing', async () => {
  const mpn = 'XYZ-ZERO'
  const { facts, projection } = catalogFactsFromPairs([catalogPairFixture('resistor',1,{mpn,specs:{resistanceOhm:0,tolerancePercent:1,ratedPowerW:0.1}})])
  const engine = new BusinessEngine(materialRules)
  const view = await engine.run({...base,id:'zero',facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'STRUCTURED_BOM_FIELDS',fields:[{name:'MPN',value:mpn}]}}},{aborted:false})
  expect(view.request?.coreValue).toBe(0)
  expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({source:'verified',identity:facts[0].identity})
  engine.release(view.id)
})

it.each(['MPN:XYZ10000,XYZ20000','MPN:XYZ10000；XYZ20000','厂商型号:UNKNOWN1234','制造商料号:UNKNOWN1234','manufacturer part number:UNKNOWN1234'])(
  'never narrows a declared list or alias to an assumed identity: %s', async label => {
    const { facts, projection } = catalogFactsFromPairs([
      catalogPairFixture('resistor',0,{mpn:'XYZ10000',specs:{resistanceOhm:10000,tolerancePercent:1,ratedPowerW:0.25}}),
      catalogPairFixture('resistor',2,{mpn:'XYZ20000',specs:{resistanceOhm:10000,tolerancePercent:1,ratedPowerW:0.25}})
    ])
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({...base,id:label,facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'FULL_BOM_ROW',text:`电阻 10kΩ 0603 ±1% 0.1W ${label}`}}},{aborted:false})
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
    engine.release(view.id)
  }
)

it.each([undefined,'Yageo','giantohm'])('does not silently substitute the decoded vendor for an independently occupied MPN (%s)',async maker=>{
  const mpn='GR0603F10KT5G00'
  const {facts,projection}=catalogFactsFromPairs([catalogPairFixture('resistor',0,{mpn,mfr:'yageo',manufacturerName:'Yageo',specs:{resistanceOhm:1000,tolerancePercent:1,ratedPowerW:0.1}})])
  const engine=new BusinessEngine(materialRules)
  const view=await engine.run({...base,id:maker??'no-maker',facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'STRUCTURED_BOM_FIELDS',category:'resistor',fields:[{name:'MPN',value:mpn},{name:'Value',value:maker==='Yageo'?'1kΩ':'10kΩ'},...(maker?[{name:'Manufacturer',value:maker}]:[])]}}},{aborted:false})
  if (!maker) {
    expect(view.request?.package).toBeUndefined()
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
  } else if (maker==='Yageo') expect(engine.automaticChoice(view.id,capture,true).winner?.fact.entry.localCatalog?.manufacturerSlug).toBe('yageo')
  else {
    expect(view.request?.package).toBe('0603')
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
  }
  engine.release(view.id)
})

it.each(['LOT2026','MPN:LOT2026'])('treats only an explicitly declared note as source identity (%s)',async note=>{
  const {facts,projection}=catalogFactsFromPairs([
    catalogPairFixture('resistor',0,{mpn:'LOT2026',specs:{resistanceOhm:1000,tolerancePercent:1,ratedPowerW:0.25}}),
    catalogPairFixture('resistor',2,{mpn:'RIGHT10000',specs:{resistanceOhm:10000,tolerancePercent:1,ratedPowerW:0.25}})
  ])
  const engine=new BusinessEngine(materialRules)
  const view=await engine.run({...base,id:note,facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'STRUCTURED_BOM_FIELDS',category:'resistor',fields:[{name:'Value',value:'10kΩ'},{name:'Package',value:'0603'},{name:'Tolerance',value:'±1%'},{name:'Notes',value:note}]}}},{aborted:false})
  if(note.startsWith('MPN:')) expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
  else {
    expect(view.request?.capability.power).toBeUndefined()
    expect(engine.automaticChoice(view.id,capture,true).winner?.fact.entry.partNumber).toBe('RIGHT10000')
    expect(view.diagnostics).not.toContainEqual(expect.objectContaining({kind:'FIELD_SOURCE_DIFF'}))
  }
  engine.release(view.id)
})

it.each(['C0G','NP0','NPO','X7R'])('normalizes explicit MLCC dielectric against its trusted source (%s)',async dielectric=>{
  const mpn='XYZ-CAP-10000'
  const {facts,projection}=catalogFactsFromPairs([catalogPairFixture('mlcc',0,{mpn,packageCode:'0603',specs:{capacitanceF:1e-8,dielectric:'NP0',ratedVoltageV:50,tolerancePercent:5}})])
  const engine=new BusinessEngine(materialRules)
  const view=await engine.run({...base,id:dielectric,facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'STRUCTURED_BOM_FIELDS',category:'mlcc',fields:[{name:'MPN',value:mpn},{name:'Value',value:'10nF'},{name:'Dielectric',value:dielectric},{name:'Voltage',value:'25V'}]}}},{aborted:false})
  if(dielectric==='X7R') {
    expect(view.request?.package).toBeUndefined()
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
  } else {
    expect(view.request?.package).toBe('0603')
    expect(engine.automaticChoice(view.id,capture,true).winner?.fact.identity).toBe(facts[0].identity)
  }
  engine.release(view.id)
})

it.each([['10V',true],['1000V',false]] as const)('does not supplement from a source exceeding its known MWV (%s)', async (voltage,valid)=>{
  const mpn='GR0603F10KT5G00'
  const {facts,projection}=catalogFactsFromPairs([catalogPairFixture('resistor',0,{mpn,packageCode:'0603',specs:{resistanceOhm:10000,tolerancePercent:1,ratedPowerW:0.1}})])
  const engine=new BusinessEngine(materialRules)
  const view=await engine.run({...base,id:voltage,facts,catalogRules:projection.rules,input:{kind:'bom',input:{context:'STRUCTURED_BOM_FIELDS',category:'resistor',fields:[{name:'MPN',value:mpn},{name:'Value',value:'10kΩ'},{name:'Voltage',value:voltage}]}}},{aborted:false})
  if(valid) {
    expect(view.request?.package).toBe('0603')
    expect(engine.automaticChoice(view.id,capture,true).winner?.fact.identity).toBe(facts[0].identity)
  } else {
    expect(view.request?.package).toBeUndefined()
    expect(view.request?.capability.power).toBeUndefined()
    expect(view.diagnostics).toContainEqual(expect.objectContaining({kind:'FIELD_SOURCE_DIFF',field:'voltage'}))
    expect(engine.automaticChoice(view.id,capture,true).judgment).toMatchObject({state:'pending',reason:'source-review-required'})
  }
  engine.release(view.id)
})


describe('explicit voltage value boundaries', () => {
  const form = (category: 'resistor' | 'mlcc', voltage: string, resistance = '10kΩ') =>
    understandBusinessForm(category === 'resistor'
      ? { category, fields: { resistance, package: '0603', tolerance: '', power: '', voltage, raw: 'original form' } }
      : { category, fields: { capacitance: '100nF', package: '0603', tolerance: '', dielectric: 'X7R', voltage, raw: 'original form' } })
  const fieldsFor = (category: 'resistor' | 'mlcc', voltage: string, name = 'Rated Voltage') => [
    { name: 'value', value: category === 'resistor' ? '10kΩ' : '100nF' },
    { name: 'package', value: '0603' },
    ...(category === 'mlcc' ? [{ name: 'dielectric', value: 'X7R' }] : []),
    { name, value: voltage }
  ]
  const bom = (category: 'resistor' | 'mlcc', voltage: string, name = 'Rated Voltage') => {
    const input = { context: 'STRUCTURED_BOM_FIELDS' as const, category, fields: fieldsFor(category, voltage, name) }
    const prepared = prepareBusinessBom(input, { facts: [] })
    expect(prepared.source).toEqual(input)
    return prepared
  }

  for (const category of ['resistor', 'mlcc'] as const) {
    it.each([
      ['0.5V', 0.5], ['6.3 V', 6.3], ['50VDC', 50],
      ['1kV', 1000], ['1 kVdc', 1000], ['  0.5 KvDc  ', 500], ['５０Ｖ', 50], ['  ', undefined]
    ] as const)(category + ' accepts one explicit voltage %s consistently from form and both BOM paths', (voltage, expected) => {
      const submitted = form(category, voltage)
      expect(submitted.source.fields).toHaveProperty('voltage', voltage)
      expect(submitted.requestErrors).toEqual([])
      expect(submitted.request?.capability.voltage).toBe(expected)
      const prepared = bom(category, voltage)
      expect(prepared.understanding.request?.capability.voltage).toBe(expected)
      expect(prepared.classification?.capability.voltage).toBe(expected)
      expect(prepared.request?.capability.voltage).toBe(expected)
      expect(prepared.understanding.diagnostics).not.toContainEqual(expect.objectContaining({ kind: 'INVALID_FIELD', field: 'voltage' }))
      expect(prepared.classification?.fieldErrors).toEqual([])
      expect(prepared.classification?.requestErrors).toEqual([])
      expect(prepared.blocked).toBe(false)
      expect(prepared.understanding.fieldOrigins.filter(origin => origin.field === 'voltage')).toEqual(
        expected === undefined ? [] : [{ field: 'voltage', source: 'description', display: 'Rated Voltage:' + voltage.trim() }]
      )
    })

    it.each([
      '.5V', '.5 kVdc', '-50V', '6.3V / 50V', '0V', '50Vfoo', '500mV', '6,3V', '1e2V', '9'.repeat(400) + 'V',
      '9'.repeat(308) + 'kV', '0.' + '0'.repeat(400) + '1V', '1e3V', '5.V',
      '50V 100nF', '50V (GR0603F10KT5G00)', '50V (MPN: GR0603F10KT5G00)', '50V /', 'V', '-', '/', 'N/A'
    ])(category + ' rejects incomplete, ambiguous or invalid explicit voltage %s without extracting a fragment', (voltage) => {
      const submitted = form(category, voltage)
      expect(submitted.source.fields).toHaveProperty('voltage', voltage)
      expect(submitted.request?.capability.voltage).toBeUndefined()
      expect(submitted.requestErrors).toContainEqual({ code: 'INVALID_FORM_FIELD', field: 'voltage', raw: voltage })
      const prepared = bom(category, voltage)
      expect(prepared.blocked).toBe(true)
      expect(prepared.understanding.request?.capability.voltage).toBeUndefined()
      expect(prepared.classification?.capability.voltage).toBeUndefined()
      expect(prepared.request?.capability.voltage).toBeUndefined()
      expect(prepared.understanding.fieldOrigins.filter(origin => origin.field === 'voltage')).toEqual([])
      expect(prepared.understanding.textTokens).toEqual([])
      expect(prepared.understanding.residualTokens).toEqual([])
      expect(prepared.understanding.diagnostics).toContainEqual(expect.objectContaining({
        kind: 'INVALID_FIELD', field: 'voltage', detail: expect.stringContaining(voltage)
      }))
      if (category === 'resistor') expect(prepared.classification?.requestErrors).toContainEqual({
        code: 'UNSUPPORTED_VOLTAGE_FORMAT', field: 'voltage', raw: voltage
      })
      else expect(prepared.classification?.fieldErrors).toContainEqual({ field: 'voltage', value: voltage, code: 'INVALID_VALUE' })
      expect(prepared.explicitSourcePns).toEqual([])
      expect(prepared.sourcePns).not.toContain('GR0603F10KT5G00')
    })

    it(category + ' treats repeated equivalent voltage columns as one condition but conflicting columns as blocked', () => {
      const fields = fieldsFor(category, '50V', '额定电压')
      const same = prepareBusinessBom({ context: 'STRUCTURED_BOM_FIELDS', category, fields: [...fields, { name: 'voltage', value: '0.05kVDC' }] }, { facts: [] })
      expect(same.blocked).toBe(false)
      expect(same.request?.capability.voltage).toBe(50)
      expect(same.classification?.capability.voltage).toBe(50)
      const conflict = prepareBusinessBom({ context: 'STRUCTURED_BOM_FIELDS', category, fields: [...fields, { name: 'voltage', value: '25VDC' }] }, { facts: [] })
      expect(conflict.blocked).toBe(true)
      expect(conflict.understanding.diagnostics).toContainEqual(expect.objectContaining({ kind: 'FIELD_CONFLICT', field: 'voltage' }))
    })
  }

  it.each([true, false])('checks explicit MLCC voltage against description in both column orders (description first=%s)', (descriptionFirst) => {
    for (const [description, blocked] of [['100nF X7R 25V', false], ['100nF X7R 50V', true]] as const) {
      const voltage = { name: 'Rated Voltage', value: '25VDC' }
      const desc = { name: 'description', value: description }
      const fields = [
        { name: 'value', value: '100nF' }, { name: 'package', value: '0603' },
        ...(descriptionFirst ? [desc, voltage] : [voltage, desc])
      ]
      const prepared = prepareBusinessBom({ context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields }, { facts: [] })
      expect(prepared.blocked).toBe(blocked)
      expect(prepared.request?.capability.voltage).toBe(25)
      expect(prepared.classification?.requestErrors.some(error => error.code === 'VOLTAGE_CONFLICT' && error.field === 'voltage')).toBe(blocked)
      expect(prepared.understanding.diagnostics.some(diagnostic => diagnostic.kind === 'FIELD_CONFLICT' && diagnostic.field === 'voltage')).toBe(blocked)
    }
  })

  it.each(['resistor', 'mlcc'] as const)('does not supplement an invalid %s voltage column from an explicit source MPN', (category) => {
    const mpn = category === 'resistor' ? 'GR0603F10KT5G00' : 'CL10B104KB8NNNC'
    const { registry, parse } = observed()
    const prepared = prepareBusinessBom({
      context: 'STRUCTURED_BOM_FIELDS', category,
      fields: [...fieldsFor(category, '6.3V / 50V'), { name: 'MPN', value: mpn }]
    }, { facts: [] })
    expect(prepared.explicitSourcePns).toEqual([mpn])
    const supplemented = supplementBusinessInput(prepared, registry)
    expect(supplemented.blocked).toBe(true)
    expect(supplemented.request?.capability.voltage).toBeUndefined()
    expect(supplemented.understanding.fieldOrigins.some(origin => origin.source === 'pn-fallback')).toBe(false)
    expect(parse).not.toHaveBeenCalled()
  })

  it.each([undefined, 'inductor'] as const)('preserves the prior inductor voltage-column behavior for category %s', (category) => {
    for (const [voltage, classification] of [['50V', 50], ['50VDC', 50], ['.5V', 5], ['-50V', 50], ['6.3V / 50V', 6.3], ['', undefined]] as const) {
      const value = prepareBusinessBom({
        context: 'STRUCTURED_BOM_FIELDS', category,
        fields: [{ name: 'value', value: '2.2uH' }, { name: 'voltage', value: voltage }]
      }, { facts: [] })
      expect(value.understanding.category).toBe('inductor')
      expect(value.blocked).toBe(Boolean(voltage))
      expect(value.request).toMatchObject({ category: 'inductor', coreValue: 2.2e-6, capability: {} })
      expect(value.request?.capability.voltage).toBeUndefined()
      expect(value.classification?.capability.voltage).toBe(classification)
      expect(value.understanding.fieldOrigins.some(origin => origin.field === 'voltage')).toBe(false)
      if (voltage) expect(value.understanding.diagnostics).toContainEqual(expect.objectContaining({ kind: 'INVALID_FIELD', field: 'voltage' }))
    }
  })

  it.each([['25VDC', 25, 'satisfied'], ['26VDC', 26, 'unsatisfied']] as const)(
    'retains resistor working-voltage reference semantics for explicit %s in engine form and BOM',
    async (voltage, requestedV, status) => {
      const fields = { resistance: '1Ω', package: '0201', tolerance: '±5%', power: '1/20W', voltage, raw: '' }
      for (const input of [
        { kind: 'form', input: { category: 'resistor', fields } },
        { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields: [
          { name: 'value', value: fields.resistance }, { name: 'package', value: fields.package },
          { name: 'tolerance', value: fields.tolerance }, { name: 'power', value: fields.power }, { name: 'voltage', value: voltage }
        ] } }
      ] as const) {
        const engine = new BusinessEngine(materialRules)
        const view = await engine.run({ ...base, id: voltage + input.kind, input: input.kind === 'bom'
          ? { ...input, input: { ...input.input, fields: [...input.input.fields] } } : input }, { aborted: false })
        expect(view.blocked).toBe(false)
        expect(view.request?.capability.voltage).toBe(requestedV)
        const gr = engine.page(view.id, 0, view.availableCount).find(decision => decision.fact.entry.partNumber === 'GR0201J1RTBG00')
        expect(gr?.comparison.voltageReference).toMatchObject({ requestedV, mwvV: 25, status })
        expect(gr?.eligibleForVerifiedSelection).toBe(false)
      }
    }
  )

  it('keeps explicit 0 ohm distinct from absent or invalid voltage, and does not widen free text', () => {
    const zero = form('resistor', '0V', '0Ω')
    expect(zero.request?.coreValue).toBe(0)
    expect(zero.request?.capability.voltage).toBeUndefined()
    expect(zero.requestErrors).toContainEqual({ code: 'INVALID_FORM_FIELD', field: 'voltage', raw: '0V' })
    expect(form('resistor', '', '0Ω').requestErrors).toEqual([])
    expect(form('resistor', '', '0Ω').request?.coreValue).toBe(0)
    expect(prepareBusinessText('100nF X7R 50V', { facts: [] }).request?.capability.voltage).toBe(50)
    for (const result of [
      prepareBusinessText('10kΩ 0603 25VDC', { facts: [], fixedCategory: 'resistor' }),
      prepareBusinessBom({ context: 'FULL_BOM_ROW', category: 'resistor', text: '10kΩ 0603 25VDC' }, { facts: [] })
    ]) {
      expect(result.blocked).toBe(true)
      expect(result.understanding.requestErrors).toContainEqual(expect.objectContaining({
        code: 'UNSUPPORTED_VOLTAGE_FORMAT', field: 'voltage'
      }))
    }
  })

  it.each(['25V', '25VDC'])('engine keeps inadequate 16V as reference and sufficient 50V unverified for an explicit %s column', async (voltage) => {
    const facts = bundledBusinessFacts(factSets.searchMlcc, { module: 'public-search-mlcc-fixture', sha256: 'a'.repeat(64) })
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({ ...base, facts, id: voltage, input: { kind: 'bom', input: {
      context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields: fieldsFor('mlcc', voltage)
    } } }, { aborted: false })
    expect(view.blocked).toBe(false)
    expect(view.request?.capability.voltage).toBe(25)
    const decisions = engine.page(view.id, 0, view.availableCount)
    const low = decisions.find(decision => decision.fact.entry.partNumber === 'CAP-100N-0603-X7R-16V')
    const high = decisions.find(decision => decision.fact.entry.partNumber === 'CAP-100N-0603-X7R-50V')
    expect(low).toMatchObject({ compatible: false, automaticApplication: false, eligibleForVerifiedSelection: false })
    expect(low?.comparison.capabilityReasons).toContainEqual(expect.objectContaining({ field: 'voltage', actual: '16V', required: '25V', text: 'voltage < required' }))
    expect(high).toMatchObject({ compatible: true, automaticApplication: false, eligibleForVerifiedSelection: false })
    expect(view.inputEvidence.fieldOrigins).toContainEqual({
      field: 'voltage', source: 'description', display: 'Rated Voltage:' + voltage
    })
    const display = engine.displayPage(view.id, { ...capture, bypass: true }, 'mlcc', {}, 20)
    expect(display.groups.find(group => group.key === 'reference')?.decisions).toContainEqual(low)
    expect(display.groups.find(group => group.key === 'compatible')?.decisions).toContainEqual(high)
  })
  it('engine blocks multi-value voltage before a candidate can be classified compatible', async () => {
    const facts = bundledBusinessFacts(factSets.searchMlcc, { module: 'public-search-mlcc-fixture', sha256: 'a'.repeat(64) })
    const engine = new BusinessEngine(materialRules)
    for (const [id, fields] of [
      ['ambiguous-voltage', fieldsFor('mlcc', '6.3V / 50V')],
      ['conflicting-voltage-columns', [...fieldsFor('mlcc', '25V'), { name: 'voltage', value: '50VDC' }]]
    ] as const) {
      const view = await engine.run({ ...base, facts, id, input: { kind: 'bom', input: {
        context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields: [...fields]
      } } }, { aborted: false })
      expect(view.blocked).toBe(true)
      if (id === 'ambiguous-voltage') expect(view.request?.capability.voltage).toBeUndefined()
      else expect(view.diagnostics).toContainEqual(expect.objectContaining({ kind: 'FIELD_CONFLICT', field: 'voltage' }))
      expect(view.availableCount).toBe(0)
    }
  })

  it.each(['.5V', '500mV', '6,3V', '1e2V'] as const)(
    'does not fall back to free text when explicit voltage %s is invalid across form, BOM and engine',
    async (voltage) => {
      const facts = bundledBusinessFacts(factSets.searchMlcc, { module: 'public-search-mlcc-fixture', sha256: 'a'.repeat(64) })
      const engine = new BusinessEngine(materialRules)

      for (const category of ['resistor', 'mlcc'] as const) {
        const raw = category === 'resistor' ? '10kΩ 0603 50V' : '100nF 0603 X7R 50V'
        const formInput = category === 'resistor'
          ? { category, fields: { resistance: '10kΩ', package: '0603', tolerance: '', power: '', voltage, raw } }
          : { category, fields: { capacitance: '100nF', package: '0603', tolerance: '', dielectric: 'X7R', voltage, raw } }
        const submitted = understandBusinessForm(formInput)
        expect(submitted.request?.capability.voltage).toBeUndefined()
        expect(submitted.requestErrors).toContainEqual({ code: 'INVALID_FORM_FIELD', field: 'voltage', raw: voltage })

        const formView = await engine.run(
          { ...base, ...(category === 'mlcc' ? { facts } : {}), id: `form-${category}-${voltage}`, input: { kind: 'form', input: formInput } },
          { aborted: false }
        )
        expect(formView.blocked).toBe(true)
        expect(formView.complete).toBe(false)
        expect(formView.request?.capability.voltage).toBeUndefined()
        expect(formView.diagnostics).toContainEqual({ code: 'INVALID_FORM_FIELD', field: 'voltage', raw: voltage })
        expect(engine.automaticChoice(formView.id, capture, true).judgment).toEqual({
          state: 'pending',
          reason: 'unavailable'
        })
        if (formView.availableCount > 0) {
          expect(
            engine
              .page(formView.id, 0, formView.availableCount)
              .every((decision) => !decision.automaticApplication)
          ).toBe(true)
        }
        engine.release(formView.id)

        const desc = { name: 'description', value: raw }
        const remark = { name: 'remark', value: '50V' }
        const voltageField = { name: 'Rated Voltage', value: voltage }
        const baseFields = [
          { name: 'value', value: category === 'resistor' ? '10kΩ' : '100nF' },
          { name: 'package', value: '0603' },
          ...(category === 'mlcc' ? [{ name: 'dielectric', value: 'X7R' }] : [])
        ]
        for (const descriptionFirst of [true, false]) {
          const fields = [
            ...baseFields,
            ...(descriptionFirst ? [desc, voltageField, remark] : [voltageField, desc, remark])
          ]
          const prepared = prepareBusinessBom(
            { context: 'STRUCTURED_BOM_FIELDS', category, fields },
            { facts: category === 'mlcc' ? facts : [] }
          )
          expect(prepared.blocked).toBe(true)
          expect(prepared.understanding.request?.capability.voltage).toBeUndefined()
          expect(prepared.classification?.capability.voltage).toBeUndefined()
          expect(prepared.request?.capability.voltage).toBeUndefined()
          expect(prepared.understanding.fieldOrigins.filter((origin) => origin.field === 'voltage')).toEqual([])
          expect(prepared.understanding.textTokens).not.toContain(voltage)
          expect(prepared.understanding.residualTokens).not.toContain(voltage)

          const bomView = await engine.run(
            {
              ...base,
              ...(category === 'mlcc' ? { facts } : {}),
              id: `bom-${category}-${voltage}-${String(descriptionFirst)}`,
              input: { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', category, fields } }
            },
            { aborted: false }
          )
          expect(bomView.blocked).toBe(true)
          expect(bomView.request?.capability.voltage).toBeUndefined()
          expect(bomView.availableCount).toBe(0)
        }

        for (const validFirst of [true, false]) {
          const validVoltage = { name: 'voltage', value: '50V' }
          const mixed = prepareBusinessBom(
            {
              context: 'STRUCTURED_BOM_FIELDS',
              category,
              fields: [...baseFields, ...(validFirst ? [validVoltage, voltageField] : [voltageField, validVoltage])]
            },
            { facts: category === 'mlcc' ? facts : [] }
          )
          expect(mixed.blocked).toBe(true)
          expect(mixed.understanding.request?.capability.voltage).toBeUndefined()
          expect(mixed.classification?.capability.voltage).toBeUndefined()
          expect(mixed.request?.capability.voltage).toBeUndefined()
          expect(mixed.understanding.fieldOrigins.filter((origin) => origin.field === 'voltage')).toEqual([])
        }
      }
    }
  )
})
