import { describe, expect, it } from 'vitest'
import { catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
import {
  prepareBusinessBom,
  understandBusinessForm
} from '@/features/materials/part-number/input-understanding'
import { parseSearchQuery } from '@/features/materials/part-number/search-query'
import { parseImport } from '@/features/materials/files/parser'
import { prepareEdaBomRow } from '@/features/materials/files/eda-bom'

describe('physical MLCC package constraints', () => {
  it.each(['0603', '1808', '2220', '01005'])(
    'keeps %s from form, search, CSV and structured columns',
    async (pkg) => {
      const form = understandBusinessForm({
        category: 'mlcc',
        fields: {
          capacitance: '100nF',
          package: pkg,
          dielectric: 'X7R',
          raw: '',
          tolerance: '',
          voltage: ''
        }
      })
      expect(form.request?.package).toBe(pkg)
      expect(form.requestErrors).toEqual([])
      const fuzzy = parseSearchQuery('mlcc', `100nF ${pkg} X7R`, [])
      expect(fuzzy.package).toBe(pkg)
      expect(fuzzy.textTokens).not.toContain(pkg)
      const sheet = await parseImport(
        new TextEncoder().encode(`Reference,Qty,Value,Footprint\nC1,1,100nF,${pkg}`),
        'csv'
      )
      const adapted = prepareEdaBomRow(sheet.rows[0], 'kicad')
      expect(adapted.issues).toEqual([])
      expect(adapted.fields).toContainEqual({ name: 'package', value: pkg })
      for (const fields of [
        adapted.fields,
        [
          { name: 'Value', value: '100nF' },
          { name: 'Footprint', value: pkg }
        ]
      ]) {
        const result = prepareBusinessBom(
          { context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields },
          { facts: [] }
        )
        expect(result.request?.package).toBe(pkg)
        expect(result.blocked).toBe(false)
      }
    }
  )
  it.each([
    ['C_2220_5750Metric', '2220'],
    ['C_1808_4520Metric', '1808'],
    ['C_1808_1005Metric', undefined],
    ['UnknownFootprint', undefined]
  ] as const)('validates the whole footprint %s', async (footprint, pkg) => {
    const sheet = await parseImport(
      new TextEncoder().encode(`Reference,Qty,Value,Footprint\nC1,1,100nF,${footprint}`),
      'csv'
    )
    const adapted = prepareEdaBomRow(sheet.rows[0], 'kicad')
    expect(adapted.issues.includes('footprint-unresolved')).toBe(pkg === undefined)
    expect(sheet.rows[0].cells[3].display).toBe(footprint)
    const result = prepareBusinessBom(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc',
        fields: [
          { name: 'Value', value: '100nF' },
          { name: 'Footprint', value: footprint }
        ]
      },
      { facts: [] }
    )
    expect(result.request?.package).toBe(pkg)
    expect(result.blocked).toBe(false)
    if (!pkg) expect(result.automaticSourceIdentity).toBeNull()
  })
  it.each(['1808', '2220', '01005'])(
    'does not read %s in quantity or embedded MPN as an MLCC package',
    (pkg) => {
      for (const field of [
        { name: 'Quantity', value: pkg },
        { name: 'MPN', value: `ABC-${pkg}-TEST` }
      ]) {
        const result = prepareBusinessBom(
          {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'mlcc',
            fields: [{ name: 'Value', value: '100nF' }, field]
          },
          { facts: [] }
        )
        expect(result.request?.package).toBeUndefined()
      }
    }
  )
})

it.each([
  ['resistor', '10kΩ', 'C_1808_4520Metric'],
  ['resistor', '10kΩ', 'C_2220_5750Metric'],
  ['inductor', '10uH', 'C_1808_4520Metric'],
  ['inductor', '10uH', 'C_2220_5750Metric'],
  ['mlcc', '100nF', 'R_1808_4520Metric'],
  ['mlcc', '100nF', 'R_2220_5750Metric']
] as const)(
  'does not adopt another category’s paired footprint (%s %s %s)',
  (category, value, footprint) => {
    const result = prepareBusinessBom(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category,
        fields: [
          { name: 'Value', value },
          { name: 'Footprint', value: footprint }
        ]
      },
      { facts: [] }
    )
    expect(result.request?.package).toBeUndefined()
    expect(result.automaticSourceIdentity).toBeNull()
  }
)
it('retains resistor EIA and inductor dimension semantics without interpreting arbitrary quantity and model digits', () => {
  const resistor = parseSearchQuery('resistor', '10kΩ 0402', [])
  expect(resistor.package).toBe('0402')
  const inductor = prepareBusinessBom(
    {
      context: 'STRUCTURED_BOM_FIELDS',
      category: 'inductor',
      fields: [
        { name: 'Value', value: '10uH' },
        { name: 'Footprint', value: '4x4mm' }
      ]
    },
    { facts: [] }
  )
  expect(inductor.request?.package).toBe('4x4mm')
  expect(inductor.blocked).toBe(false)
  for (const category of ['resistor', 'inductor'] as const) {
    for (const pkg of ['1808', '2220', '01005']) {
      for (const field of [
        { name: 'Quantity', value: pkg },
        { name: 'MPN', value: `ABC-${pkg}-TEST` }
      ]) {
        const result = prepareBusinessBom(
          {
            context: 'STRUCTURED_BOM_FIELDS',
            category,
            fields: [{ name: 'Value', value: category === 'resistor' ? '10kΩ' : '10uH' }, field]
          },
          { facts: [] }
        )
        expect(result.request?.package).toBeUndefined()
      }
    }
  }
})

it.each(['CAPC4520X200N', 'CAPC5750X200N'])(
  'uses explicit metric footprints only for the MLCC category (%s)',
  (footprint) => {
    const pkg = footprint.includes('4520') ? '1808' : '2220'
    for (const category of ['mlcc', 'resistor', 'inductor'] as const) {
      const result = prepareBusinessBom(
        {
          context: 'STRUCTURED_BOM_FIELDS',
          category,
          fields: [
            {
              name: 'Value',
              value: category === 'mlcc' ? '100nF' : category === 'resistor' ? '10kΩ' : '10uH'
            },
            { name: 'Footprint', value: footprint }
          ]
        },
        { facts: [] }
      )
      expect(result.request?.package).toBe(category === 'mlcc' ? pkg : undefined)
      if (category !== 'mlcc') expect(result.automaticSourceIdentity).toBeNull()
    }
    const resistorPrefix = prepareBusinessBom(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc',
        fields: [
          { name: 'Value', value: '100nF' },
          { name: 'Footprint', value: footprint.replace('CAPC', 'RESC') }
        ]
      },
      { facts: [] }
    )
    expect(resistorPrefix.request?.package).toBeUndefined()
  }
)
it('does not guess an unqualified 4520 metric size or split a numeric-leading model at the MLCC prefix', () => {
  const form = understandBusinessForm({
    category: 'mlcc',
    fields: {
      capacitance: '100nF',
      package: '4520',
      dielectric: '',
      raw: '',
      tolerance: '',
      voltage: ''
    }
  })
  expect(form.request?.package).toBeUndefined()
  expect(form.requestErrors).toContainEqual({
    field: 'package',
    raw: '4520',
    code: 'INVALID_FORM_FIELD'
  })
  const fuzzy = parseSearchQuery('mlcc', '100nF 4520', [])
  expect(fuzzy.package).toBeUndefined()
  for (const text of ['电容_1808_ABC_100nF', '电容_ABC_1808_TEST_100nF']) {
    const pn = text.slice('电容_'.length, -'_100nF'.length)
    const { facts } = catalogFactsFromPairs([
      catalogPairFixture('mlcc', 0, {
        mpn: pn,
        packageCode: '0603',
        specs: { capacitanceF: 1e-7, tolerancePercent: 10, ratedVoltageV: 50, dielectric: 'X7R' }
      })
    ])
    const entries = facts.map((f) => f.entry)
    const result = parseSearchQuery('mlcc', text, entries)
    expect(result.package).toBeUndefined()
    expect(result.value).toBeCloseTo(1e-7, 12)
    expect(result.tokens).toContain(pn)
    expect(result.textTokens).toContain(pn)
    expect(result.partNumberTokens).toEqual([])
    expect(parseSearchQuery('mlcc', pn, entries).exactPartNumber).toBe(pn)
  }
  expect(parseSearchQuery('mlcc', '电容_1808_100nF', []).package).toBe('1808')
})

it('marks cross-category MLCC footprints unresolved without hard-blocking in auto BOM mode', async () => {
  for (const [expectedCategory, value] of [
    ['resistor', '10kΩ'],
    ['inductor', '10uH']
  ] as const) {
    for (const footprint of [
      'C_1808_4520Metric',
      'C_2220_5750Metric',
      'CAPC4520X200N',
      'CAPC5750X200N',
      '1808',
      '2220'
    ]) {
      const prepared = prepareBusinessBom(
        {
          context: 'STRUCTURED_BOM_FIELDS',
          fields: [
            { name: 'Value', value },
            { name: 'Footprint', value: footprint }
          ]
        },
        { facts: [] }
      )
      expect(prepared.blocked).toBe(false)
      expect(prepared.request?.category).toBe(expectedCategory)
      expect(prepared.request?.package).toBeUndefined()
      expect(prepared.footprintUnresolved).toBe(true)
      expect(prepared.automaticSourceIdentity).toBeNull()
    }
  }
  const mlccAuto = prepareBusinessBom(
    {
      context: 'STRUCTURED_BOM_FIELDS',
      fields: [
        { name: 'Value', value: '100nF X7R' },
        { name: 'Footprint', value: 'C_1808_4520Metric' }
      ]
    },
    { facts: [] }
  )
  expect(mlccAuto.blocked).toBe(false)
  expect(mlccAuto.request?.category).toBe('mlcc')
  expect(mlccAuto.request?.package).toBe('1808')
  expect(mlccAuto.footprintUnresolved).toBeUndefined()
  const sheet = await parseImport(
    new TextEncoder().encode('Reference,Value,Footprint\nR1,10kΩ,C_1808_4520Metric\nR2,10kΩ,C_2220_5750Metric'),
    'csv'
  )
  for (const row of sheet.rows) {
    const adapted = prepareEdaBomRow(row, undefined, undefined, undefined, 'resistor')
    expect(adapted.issues).toContain('footprint-unresolved')
    expect(adapted.fields.some((field) => field.name === 'package')).toBe(false)
  }
})
