import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { understandBusinessBom } from '@/features/materials/part-number/input-understanding'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { readEvidenceFile } from '../../../tools/part-number-series-import/evidence-paths'

const historicalBom = JSON.parse(readEvidenceFile(
  'tests/fixtures/part-number/workbench-anomalies-20261020.json'
).toString('utf8')) as { cases: Array<{ caseId: string; raw: string; rawSha256: string; sourceLine: string }> }
const agEvidence = JSON.parse(readEvidenceFile(
  'tests/fixtures/part-number/ag_codes.json'
).toString('utf8')) as Array<{ rownum: number; pn: string; desc: string }>
const currentGrRule = createGrAgRule('GR')
const registry = createRuleRegistry([currentGrRule, cctcRule])

// 原件只读：用 caseId 定位完整原文，并核对原有 rawSha256；不采纳历史分类、目标 PN 或评分为 oracle。
function historicalBomCase(caseId: string) {
  const rows = historicalBom.cases.filter(row => row.caseId === caseId)
  expect(rows, caseId + ' must resolve exactly one original row').toHaveLength(1)
  const row = rows[0]
  expect(createHash('sha256').update(row.raw, 'utf8').digest('hex'), caseId + ' original raw digest').toBe(row.rawSha256)
  return row
}

describe('historical BOM evidence through current input contracts', () => {
  it.each([
    ['tm-bom-20261020-L1244', 'thermistor'],
    ['tm-bom-20261020-L1333', 'thermistor'],
    ['tm-bom-20261020-L1598', 'varistor'],
    ['tm-bom-20261020-L1647', 'thermistor']
  ])('%s keeps special devices outside ordinary resistor requests', (caseId, device) => {
    const row = historicalBomCase(caseId)
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.intent.raw).toBe(row.raw)
    expect(result.blocked).toBe(true)
    expect(result.request).toBeNull()
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'UNSUPPORTED_DEVICE_TYPE', device}))
  })

  // 独立预期只按原文显式 SI 数值/单位转写；不从生产解析器或来源 PN 反算。
  it.each([
    {caseId:'tm-bom-20261020-L1636', core:3.3, package:'0805', tolerance:'±5%', power:1/8},
    {caseId:'tm-bom-20261020-L747', core:2, package:'1206', tolerance:'±1%', power:1/2},
    {caseId:'tm-bom-20261020-L1121', core:0.05, package:'1206', tolerance:'±1%', power:1/3},
    {caseId:'tm-bom-20261020-L1257', core:5100, package:'0402', tolerance:'±1%', power:1/16},
    {caseId:'tm-bom-20261020-L1408', core:0.018, package:'1206', tolerance:'±1%', power:1/4},
    {caseId:'tm-bom-20261020-L790', core:180000, package:'0402', tolerance:'±0.5%', power:1/16}
  ])('$caseId preserves explicit specifications despite source-model digits and mixed typography', expected => {
    const row = historicalBomCase(expected.caseId)
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.intent.raw).toBe(row.raw)
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({category:'resistor', package:expected.package, capability:{tolerance:expected.tolerance, power:expected.power}})
    expect(result.request?.coreValue).toBeCloseTo(expected.core, 12)
    if (expected.caseId === 'tm-bom-20261020-L1408' || expected.caseId === 'tm-bom-20261020-L790') {
      // 只锁定现行电阻 TCR 诊断，不从历史 M2 标签推导新推荐/评分政策。
      expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'TCR_NOT_APPLIED'}))
    }
  })

  it.each([
    {caseId:'tm-bom-20261020-L326', core:220, package:'0603'},
    {caseId:'tm-bom-20261020-L1766', core:82, package:'0402'}
  ])('$caseId does not invent a power from an incomplete fraction', expected => {
    const row = historicalBomCase(expected.caseId)
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.intent.raw).toBe(row.raw)
    expect(result.request).toMatchObject({category:'resistor', coreValue:expected.core, package:expected.package, capability:{tolerance:'±5%'}})
    expect(result.request?.capability.power).toBeUndefined()
    // 此例仅保证不擅自补成 1/10W 或 1/16W，不冻结整行是否阻断或提示如何展示。
  })

  it('ag_codes.json#22 preserves the corrected 18.7kΩ description and source PN', () => {
    const rows = agEvidence.filter(row => row.rownum === 22)
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row.pn).toBe('AG0201F18K7TBG00')
    expect(row.desc).toBe('贴片电阻 0201 18.7kΩ ±1% 1/20W 车规级')
    const input = {context:'STRUCTURED_BOM_FIELDS' as const, fields:[{name:'制造商料号', value:row.pn}, {name:'描述', value:row.desc}]}
    const result = understandBusinessBom(input, {registry:createRuleRegistry([createGrAgRule('AG')]), facts:[], pnFallback:true})
    expect(result.source).toEqual(input)
    expect(result.sourcePns).toContain(row.pn)
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({category:'resistor', coreValue:18700, package:'0201', capability:{tolerance:'±1%', power:0.05}})
    // 此结构化 BOM 用例保留原厂料号与描述的来源关系，不授予 PN 信任或事实资格。
  })

  it.each([
    {caseId:'tm-bom-20261020-L1418', core:0, package:'0402', tolerance:'±1%', power:1/16},
    {caseId:'tm-bom-20261020-L1557', core:390000, package:'0402', tolerance:'±1%'},
    {caseId:'tm-bom-20261020-L69', core:10, package:'1206', tolerance:'±0.1%', power:1/4}
  ])('$caseId preserves explicit fields, including legitimate missing power and unsupported TCR', expected => {
    const row = historicalBomCase(expected.caseId)
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.intent.raw).toBe(row.raw)
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({
      category:'resistor', coreValue:expected.core, package:expected.package,
      capability:{tolerance:expected.tolerance, ...(expected.power === undefined ? {} : {power:expected.power})}
    })
    expect(result.request?.coreValue).toBeCloseTo(expected.core, 12)
    if (expected.power === undefined) expect(result.request?.capability.power).toBeUndefined()
    if (expected.caseId === 'tm-bom-20261020-L69') {
      // 支持输入精度与 GR 编码集合可否生成属于两个独立判断；TCR 本轮仍不参与排序/评分。
      expect(result.request?.capability.tcr).toEqual(expect.objectContaining({kind:'unsupported', raw:'±25PPM'}))
      expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'TCR_NOT_APPLIED', raw:'±25PPM'}))
      expect(currentGrRule.generate({
        resistanceOhm:expected.core, package:expected.package, tolerance:expected.tolerance
      }, {limit:16}).candidates).toEqual([])
    }
  })

  it('tm-bom-20261020-L806 keeps explicit alloy-resistor fields in the existing resistor category', () => {
    const row = historicalBomCase('tm-bom-20261020-L806')
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({category:'resistor', coreValue:0.02, package:'0402', capability:{tolerance:'±1%', power:1/3}})
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({
      kind:'UNVERIFIED_RESIDUAL', tokens:expect.arrayContaining(['合金电阻'])
    }))
  })
})

describe('percent-suffixed original source model', () => {
  const partNumber = 'HOLRT1206-1/2W-220mR-1%'
  it('tm-bom-20261020-L1433 retains the complete source model and explicit fields', () => {
    const row = historicalBomCase('tm-bom-20261020-L1433')
    expect(row.sourceLine).toBe('1433')
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:row.raw}, {registry, facts:[], pnFallback:true})
    expect(result.intent.raw).toBe(row.raw)
    expect(result.intent.sourcePartNumbers).toEqual([partNumber])
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({category:'resistor', coreValue:0.22, package:'1206', capability:{tolerance:'±1%', power:0.5}})
    expect(result.understanding.sourceIdentity).toBeNull()
    expect(result.understanding.fieldOrigins.every(origin => origin.source === 'description')).toBe(true)
    expect(result.ruleEvidence).toEqual([])
    const span = result.intent.tokens.find(token => token.text === partNumber)!
    expect(row.raw.slice(span.start, span.end)).toBe(partNumber)
  })
})
