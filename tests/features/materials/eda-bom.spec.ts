import { describe, expect, it } from 'vitest'
import { previewBomColumns, validateBomOverrides } from '@/features/materials/files/bom-columns'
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
    expect(mismatch.adapted.fields.some(field => field.value.includes('1005Metric'))).toBe(false)
    expect(mismatch.row.cells[2].display).toBe('R_0603_1005Metric')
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


describe('placement evidence is independent of preset and column order', () => {
  it.each([undefined, 'kicad', 'altium', 'easyeda'] as const)('keeps qualified headers out of assembly controls (%s)', async preset => {
    const sheet = await parseImport(new TextEncoder().encode(
      'Reference,Value,非DNP,DNP原因,DNP(原因),Do_Not-Populate\nR1,10k,yes,缺货,缺货,no\nR2,1k,no,,,yes'
    ), 'csv')
    expect(previewBomColumns(sheet, preset).slice(2).map(column => column.role))
      .toEqual(['unknown', 'unknown', 'unknown', 'assemblyExclude'])
    expect(prepareEdaBomRow(sheet.rows[0], preset)).toMatchObject({ excluded: false, issues: [], allowAutomatic: true })
    expect(prepareEdaBomRow(sheet.rows[1], preset).excluded).toBe(true)
  })

  it.each(['Comment', 'Comment:', 'Comment (备注)', 'COMMENT（备注）'])('confirms the visible remark mapping once for %s', async header => {
    const sheet = await parseImport(new TextEncoder().encode(`Reference,Value,${header},Notes\nR1,10k,OK,extra`), 'csv')
    for (const preset of [undefined, 'altium'] as const) {
      const columns = previewBomColumns(sheet, preset)
      expect(columns[2]).toMatchObject({ role: 'remark', requiresConfirmation: true })
      expect(columns[3].requiresConfirmation).toBe(false)
      expect(prepareEdaBomRow(sheet.rows[0], preset).issues).toEqual(['comment-role-ambiguous'])
      const confirmed = validateBomOverrides(sheet, {}, preset)
      const row = prepareEdaBomRow(sheet.rows[0], preset, confirmed)
      expect(row.issues).toEqual([])
      expect(row.fields.filter(field => field.name === 'remark').map(field => field.value)).toEqual(['OK', 'extra'])
    }
  })

  it.each([undefined, 'kicad', 'altium', 'easyeda'] as const)('rejects contradictory controls and does not treat DNP as fitted (%s)', async preset => {
    const sheet = await parseImport(new TextEncoder().encode('Reference,Value,Fitted,DNP\nR1,10k,DNP,yes\nR2,1k,Fitted,yes\nR3,2k,unknown,no\nR4,3k,,\nR5,4k,yes,no'), 'csv')
    const result = sheet.rows.map(row => prepareEdaBomRow(row, preset))
    expect(result.map(item => [item.excluded, item.issues, item.allowAutomatic])).toEqual([
      [true, [], false], [false, ['placement-state-ambiguous'], false], [false, ['placement-state-ambiguous'], false], [false, [], true], [false, [], true]
    ])
  })
  it('explicitly ignoring a placement column removes its authority; confirming Comment keeps original notes', async () => {
    const sheet = await parseImport(new TextEncoder().encode('Reference,Value,Comment,Fitted\nR1,10k,OK,DNP'), 'csv')
    expect(prepareEdaBomRow(sheet.rows[0], 'kicad').excluded).toBe(true)
    const result = prepareEdaBomRow(sheet.rows[0], 'kicad', { 2: 'remark', 3: 'unknown' })
    expect(result).toMatchObject({ excluded: false, issues: [], allowAutomatic: true })
    expect(result.fields).toContainEqual({name:'remark',value:'OK'})
  })
})


it('applies explicit placement words before column-polarity booleans and preserves review notes/physical cells', async () => {
  for (const header of ['Fitted','Populate','DNP','DNF','Do Not Populate']) {
    for (const value of ['DNP','DNF','Do Not Populate','Do Not Fit','Not Fitted','Not Populated']) {
      const {adapted} = await prepare(`Reference,Value,${header}\nR1,10k,${value}`, 'kicad')
      expect(adapted.excluded, `${header}:${value}`).toBe(true)
    }
    for (const value of ['Fitted','Populated','true','false','yes','no','1','0','y','n']) {
      const {adapted} = await prepare(`Reference,Value,${header}\nR1,10k,${value}`, 'kicad')
      const excludeRole = !['Fitted','Populate'].includes(header)
      const excluded = ['Fitted','Populated'].includes(value) ? false : excludeRole === ['true','yes','1','y'].includes(value)
      expect(adapted.excluded, `${header}:${value}`).toBe(excluded)
      expect(adapted.issues).toEqual([])
    }
  }
  const sheet = await parseImport(new TextEncoder().encode('MPN,Notes,Remark,Fitted,DNP\nM123,first,second,yes,yes'), 'csv')
  const adapted = prepareEdaBomRow(sheet.rows[0], undefined)
  const matrix = edaReviewTable([{rowNumber:2,artifactId:'fixture',cells:sheet.rows[0].cells,selectedPartNumber:'',...adapted}])
  expect(matrix.rows[0][matrix.headers.indexOf('Notes')]).toBe('first\nsecond')
  expect(matrix.rows[0][matrix.headers.indexOf('DNP')]).toBe('review')
  expect(JSON.parse(matrix.rows[0][matrix.headers.indexOf('Source Cells')])).toEqual(sheet.rows[0].cells)
})

describe('Reference designator and quantity evidence', () => {
  it.each([
    ['R1-R3', '3', []],
    ['R1,R2,R3', '3', []],
    ['R1 R2;R3', '3', []],
    ['R1 - R3', '3', []],
    ['R1-R1', '1', []],
    ['R01-R03', '3', []],
    ['R09-R10', '2', []],
    ['R01-R10,R10', '10', ['reference-designator-duplicate']],
    ['R01-R03,R4', '4', ['reference-designator-unresolved']],
    ['; ,', '1', ['reference-designator-unresolved']],
    ['；，', '0', ['reference-designator-unresolved']],
    ['R1,C1', '2', []],
    ['R1,R2,R2,R3', '3', ['reference-designator-duplicate']],
    ['R1-R3,R3', '3', ['reference-designator-duplicate']],
    ['R1-R3,R3', '4', ['reference-designator-duplicate', 'quantity-reference-conflict']],
    ['R1-R3', '2', ['quantity-reference-conflict']],
    ['R3-R1', '3', ['reference-designator-unresolved']],
    ['R1-C3', '3', ['reference-designator-unresolved']],
    ['R01,R1', '2', ['reference-designator-unresolved']],
    ['U1A,U1B', '2', ['reference-designator-unresolved']],
    ['R01,R01,R1', '3', ['reference-designator-duplicate', 'reference-designator-unresolved']],
    ['R1,R1,U1A', '3', ['reference-designator-duplicate', 'reference-designator-unresolved']],
    ['R9007199254740992-R9007199254740993', '2', []],
    ['R9007199254740992-R9007199254740993,R9007199254740993', '2', ['reference-designator-duplicate']],
    ['R1', 'unknown', ['quantity-format-unresolved']],
    ['R1-R3', '', []]
  ] as const)('assesses raw designators %s and quantity %s independently', async (refs, qty, issues) => {
    const { row, adapted } = await prepare(`Reference,Qty,Value,Notes\n"${refs}",${qty},10kΩ,"note; do not parse R9"`, 'kicad')
    expect(row.cells[0].rawValue).toBe(refs)
    expect(adapted.fields).toContainEqual({name:'referenceDesignator',value:refs})
    if (qty) expect(adapted.fields).toContainEqual({name:'quantity',value:qty})
    expect(adapted.fields).toContainEqual({name:'remark',value:'note; do not parse R9'})
    expect(adapted.issues).toEqual(issues)
    expect(adapted.allowAutomatic).toBe(issues.length===0)
    expect(adapted.excluded).toBe(false)
  })

  it('detects repetition without a quantity column and merges enormous ranges without expanding designators', async()=>{
    const input='Reference,Value\n"R1,R1",10kΩ\n"R1-R10000000,R9999999-R10000005",10kΩ\n"R1-R10000000,R10000001-R10000005",10kΩ\n";,",10kΩ'
    const sheet=await parseImport(new TextEncoder().encode(input),'csv')
    expect(sheet.rows.map(row=>prepareEdaBomRow(row).issues)).toEqual([
      ['reference-designator-duplicate'], ['reference-designator-duplicate'], [], ['reference-designator-unresolved']
    ])
    expect(sheet.rows.map(row=>row.cells[0].rawValue)).toEqual(['R1,R1','R1-R10000000,R9999999-R10000005','R1-R10000000,R10000001-R10000005',';,'])
  })

  it.each(['csv','xlsx'] as const)('retains physical row, raw reference and quantity and every review reason through %s codecs', async format=>{
    const source=await exportTable(['Reference','Qty','Value','Comment'],[
      ['R01-R03','3','10kΩ','note; intact'], ['R1-R3,R3','4','10kΩ','review'], ['U1A,U1B','2','10kΩ','review']
    ],format)
    const sheet=await parseImport(source.bytes,format)
    const adapted=sheet.rows.map(row=>prepareEdaBomRow(row,'kicad',{3:'remark'}))
    expect(adapted.map(x=>x.issues)).toEqual([[],['reference-designator-duplicate','quantity-reference-conflict'],['reference-designator-unresolved']])
    const reviewed=edaReviewTable(sheet.rows.map((row,i)=>({rowNumber:row.rowNumber,cells:row.cells,artifactId:'synthetic-review',preset:'kicad',excluded:adapted[i].excluded,issues:adapted[i].issues,selectedPartNumber:''})))
    const result=await exportTable(reviewed.headers,reviewed.rows,format)
    const after=await parseImport(result.bytes,format)
    const cell=(i:number,name:string)=>after.rows[i].cells.find(c=>c.name===name)?.display
    expect([0,1,2].map(i=>cell(i,'Designator'))).toEqual(['R01-R03','R1-R3,R3','U1A,U1B'])
    expect([0,1,2].map(i=>cell(i,'Quantity'))).toEqual(['3','4','2'])
    expect([0,1,2].map(i=>cell(i,'Physical Source Row'))).toEqual(['2','3','4'])
    expect([0,1,2].map(i=>cell(i,'Review Reasons'))).toEqual(['','reference-designator-duplicate; quantity-reference-conflict','reference-designator-unresolved'])
    expect([0,1,2].map(i=>JSON.parse(cell(i,'Source Cells')!))).toEqual(sheet.rows.map(row=>row.cells))
  })
})
