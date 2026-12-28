import { describe, expect, it } from 'vitest'
import { edaReviewTable, prepareEdaBomRow, type EdaBomPreset } from '@/features/materials/files/eda-bom'
import { exportTable, parseImport } from '@/features/materials/files/parser'

async function prepare(source: string, preset: EdaBomPreset, overrides?: Parameters<typeof prepareEdaBomRow>[2]) {
  const sheet = await parseImport(new TextEncoder().encode(source), 'csv')
  return { row: sheet.rows[0], adapted: prepareEdaBomRow(sheet.rows[0], preset, overrides) }
}

describe('EDA BOM preset inputs retain provenance and fail closed', () => {
  it('maps KiCad dimensions only when the imperial and metric evidence match', async () => {
    const { row, adapted } = await prepare('Reference,Value,Footprint,Qty,DNP\n"R1,R2",0Ω,R_0603_1608Metric,2,no', 'kicad')
    expect(row.cells[2].rawValue).toBe('R_0603_1608Metric')
    expect(adapted).toMatchObject({ issues: [], allowAutomatic: true })
    expect(adapted.fields).toContainEqual({ name: 'package', value: '0603' })
    const mismatch = await prepare('Reference,Value,Footprint,Qty\nR1,0Ω,R_0603_1005Metric,1', 'kicad')
    expect(mismatch.adapted.issues).toContain('footprint-unresolved')
    expect(mismatch.adapted.allowAutomatic).toBe(false)
  })
  it('preserves Altium Comment ambiguity, accepts explicit mapping, and blocks unverified MPN/value pairs', async () => {
    const source = 'Designator,Comment,Footprint,Manufacturer,Manufacturer Part Number,Fitted\nC1,100nF,CAPC1005X55N,Example,M123,no'
    const { adapted } = await prepare(source, 'altium')
    expect(adapted).toMatchObject({ excluded: true, allowAutomatic: false })
    expect(adapted.fields).toContainEqual({ name: 'remark', value: '100nF' })
    expect(adapted.fields).toContainEqual({ name: 'package', value: '0402' })
    const chosen = await prepare(source.replace(',no', ',yes'), 'altium', { 1: 'value' })
    expect(chosen.adapted.issues).toEqual(['manufacturer-value-review-required'])
    expect(chosen.adapted.fields).toContainEqual({ name: 'manufacturerPartNumber', value: 'M123' })
  })
  it('keeps EasyEDA dimensional units and reports conflicts without normalizing away quantities', async () => {
    const { row, adapted } = await prepare('Designator,Value,Package,Quantity,Manufacturer Part,DNP\n"L1,L2",10uH,4x4mm,3,ABC,false', 'easyeda')
    expect(row.cells[3].rawValue).toBe('3')
    expect(adapted.fields).toContainEqual({ name: 'package', value: '4x4mm' })
    expect(adapted.fields).toContainEqual({ name: 'quantity', value: '3' })
    expect(adapted.issues).toEqual(['quantity-reference-conflict', 'manufacturer-value-review-required'])
    expect(adapted.allowAutomatic).toBe(false)
  })
  it('exports excluded and reviewed rows with immutable original coordinates and roundtrips the review CSV', async () => {
    const input = 'Designator,Value,Footprint,Qty,DNP,Notes\nR1,0Ω,R_0603_1608Metric,1,yes,first\n"R2,R3",2kΩ,R_0603_1608Metric,2,no,second'
    const imported = await parseImport(new TextEncoder().encode(input), 'csv')
    const model = imported.rows.map(row => ({
      rowNumber: row.rowNumber, cells: row.cells, artifactId: 'synthetic-board-01',
      preset: 'kicad' as const, excluded: prepareEdaBomRow(row, 'kicad').excluded,
      issues: [], selectedPartNumber: ''
    }))
    const matrix = edaReviewTable(model)
    const csv = await exportTable(matrix.headers, matrix.rows, 'csv')
    const reimported = await parseImport(csv.bytes, 'csv')
    const rows = reimported.rows.map(row => prepareEdaBomRow(row, 'kicad'))
    expect(rows.map(row => row.excluded)).toEqual([true, false])
    expect(rows.map(row => row.fields.find(field => field.name === 'quantity')?.value)).toEqual(['1', '2'])
    expect(rows.map(row => row.fields.find(field => field.name === 'remark')?.value)).toEqual(['first', 'second'])
    expect(reimported.rows.map(row => [row.cells[9].display, row.cells[10].display])).toEqual([
      ['2', 'synthetic-board-01'], ['3', 'synthetic-board-01']
    ])
    expect(JSON.parse(reimported.rows[1].cells[13].display)).toEqual(imported.rows[1].cells)
  })

  it('accepts standard EIA footprints (0402, R0603, C0805) while rejecting mismatched or unknown footprints', async () => {
    for (const [preset, footprint, expected] of [
      ['easyeda', '0402', '0402'],
      ['altium', '0603', '0603'],
      ['easyeda', 'R0402', '0402'],
      ['kicad', 'Resistor_SMD:R_0805', '0805'],
      ['altium', 'C0201', '0201'],
      ['easyeda', '01005', '01005']
    ] as const) {
      const { adapted } = await prepare(`Designator,Value,Footprint,Qty\nR1,10k,${footprint},1`, preset)
      expect(adapted, footprint).toMatchObject({ issues: [], allowAutomatic: true })
      expect(adapted.fields, footprint).toContainEqual({ name: 'package', value: expected })
    }
    const metricOnly = await prepare('Designator,Value,Footprint,Qty\nR1,10k,1005Metric,1', 'kicad')
    expect(metricOnly.adapted.issues).toContain('footprint-unresolved')
    expect(metricOnly.adapted.allowAutomatic).toBe(false)
    const unknown = await prepare('Designator,Value,Footprint,Qty\nU1,LDO,SOT-23-5,1', 'altium')
    expect(unknown.adapted.issues).toContain('footprint-unresolved')
  })

})
