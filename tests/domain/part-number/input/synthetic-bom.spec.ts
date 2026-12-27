import { describe, expect, it } from 'vitest'
import { understandBusinessBom } from '@/features/materials/part-number/input-understanding'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'

const gr = createGrAgRule('GR')
const registry = createRuleRegistry([gr, createGrAgRule('AG'), cctcRule])
const fullRow = (text: string) => understandBusinessBom({ context: 'FULL_BOM_ROW', text }, {
  registry, facts: [], pnFallback: true
})

/** Independently authored BOM strings; no supplier or customer source rows. */
describe('synthetic BOM interpretation', () => {
  it.each([
    ['测试片 NTC 热敏电阻 0805 4.7kΩ ±5% 1/8W', 'thermistor'],
    ['样品 PTC 热敏电阻 0603 220Ω ±5%', 'thermistor'],
    ['验证用 MOV 压敏电阻 1206 27V', 'varistor']
  ])('keeps nonordinary devices outside resistor requests: %s', (raw, device) => {
    const result = fullRow(raw)
    expect(result.intent.raw).toBe(raw)
    expect(result.blocked).toBe(true)
    expect(result.request).toBeNull()
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({ kind:'UNSUPPORTED_DEVICE_TYPE', device }))
  })

  it.each([
    ['测试行;电阻 6.8kΩ 0603 ±1％ 1/10W LABX0805-A99', 6800,'0603','±1%',0.1],
    ['样机用 电阻,680mΩ,1206,±1%,1/4W,±30PPM', 0.68,'1206','±1%',0.25],
    ['样机用 电阻 0Ω 0402 ±5% 1/16W', 0,'0402','±5%',1/16],
    ['验证用 合金电阻 30mΩ 1206 ±1% 1/3W', 0.03,'1206','±1%',1/3],
    ['样品 电阻 68kΩ 0805 ±0.5% 1/8W QAX0805-500', 68000,'0805','±0.5%',1/8]
  ] as const)('preserves explicit unit, tolerance, package and power: %s', (raw,value,pkg,tol,power) => {
    const result = fullRow(raw)
    expect(result.intent.raw).toBe(raw)
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({ category:'resistor', package:pkg, capability:{ tolerance:tol, power } })
    expect(result.request?.coreValue).toBeCloseTo(value, 12)
    if (raw.includes('PPM')) {
      expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({ kind:'TCR_NOT_APPLIED' }))
    }
  })

  it.each(['样品 电阻 68Ω 0603 ±5% 1/', '试验 电阻 68Ω 0603 ±5%'])('does not invent missing power: %s', raw => {
    const result = fullRow(raw)
    expect(result.request).toMatchObject({ category:'resistor', coreValue:68, package:'0603', capability:{ tolerance:'±5%' } })
    expect(result.request?.capability.power).toBeUndefined()
  })

  it('retains user-entered precision even though it has no GR encoding', () => {
    const result = fullRow('样品 电阻 56Ω 0805 ±0.1% 1/8W ±25PPM')
    expect(result.request?.capability.tolerance).toBe('±0.1%')
    expect(result.request?.capability.tcr).toEqual(expect.objectContaining({ kind:'unsupported' }))
    expect(gr.generate({ resistanceOhm:56, package:'0805', tolerance:'±0.1%' }, { limit:16 }).candidates).toEqual([])
  })

  it('keeps independent model identity and description in structured BOM fields', () => {
    const model = 'AG0603F6K8T5G00'
    const input = { context:'STRUCTURED_BOM_FIELDS' as const, fields:[
      { name:'制造商料号', value:model }, { name:'描述', value:'样品 0603 6.8kΩ ±1% 1/10W' }
    ]}
    const result = understandBusinessBom(input, { registry, facts:[], pnFallback:true })
    expect(result.source).toEqual(input)
    expect(result.sourcePns).toContain(model)
    expect(result.blocked).toBe(false)
    expect(result.request).toMatchObject({
      category:'resistor', coreValue:6800, package:'0603', capability:{ tolerance:'±1%', power:0.1 }
    })
  })
})

describe('BOM request and field audit', () => {
  it('retains independent current dimensions across repeated values', () => {
    const result = fullRow('电感 10μH rated current 2A Isat 2A Irms 800mA')
    const current = { rated: 2, saturation: 2, rms: 0.8 }
    expect(result.classification?.capability.current).toEqual(current)
    expect(result.request?.capability.current).toEqual(current)
  })

  it('keeps a missing TCR distinct from a following zero-ohm value', () => {
    const result = fullRow('电阻 TCR 0Ω 0402 ±5% 1/16W')
    expect(result.classification?.structural.value).toBe(0)
    expect(result.request?.coreValue).toBe(0)
    expect(result.request?.capability.tcr?.kind).toBe('unsupported')
  })
})
