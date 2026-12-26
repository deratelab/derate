import { describe, expect, it } from 'vitest'
import { businessTool } from '../../tools/mcp-server/business-tools'
import { frameFits, type ToolContext } from '../../tools/mcp-server/protocol'

const pn = 'GR0603F1000T5G00'
const buck = { vin: 12, vout: 5, iout: 1, fsw: 100000, deltaIl: 0.3, deltaVout: 0.05, deltaVin: 0.1, vref: 0.6 }
const context = (modern = false): ToolContext => ({
  id: 'business-test', modern, signal: new AbortController().signal, deadline: performance.now() + 5000
})
const run = (name: string, args: Record<string, unknown>, modern = false) => businessTool(name, args, context(modern))
function structured(result: Record<string, unknown>): Record<string, any> {
  expect(result.isError).toBeUndefined()
  expect(result.structuredContent).toMatchObject({
    schemaVersion: 'derate.mcp/1.0', authority: 'read-only',
    grantsLocalTrust: false, automaticRecommendationAllowed: false
  })
  return result.structuredContent as Record<string, any>
}
function failure(result: Record<string, unknown>, code: string) {
  expect(result).toMatchObject({ isError: true, structuredContent: {
    schemaVersion: 'derate.mcp/1.0', authority: 'read-only',
    grantsLocalTrust: false, automaticRecommendationAllowed: false, error: { code }
  } })
}
describe('MCP business tools', () => {
  it.each([false, true])('returns shared Buck calculation with a bounded frame (modern=%s)', async modern => {
    const result = await run('calculate_circuit', { calculator: 'buck', input: buck }, modern)
    const s = structured(result)
    expect(s.result.dutyCycle).toBeCloseTo(5 / 12)
    expect(JSON.stringify(result.content)).toContain('dutyCycle=0.41666')
    expect(s.result.inductance).toBeCloseTo(7 * 5 / 12 / 30000, 10)
    expect(s.complete).toBe(true)
    expect(frameFits({ jsonrpc: '2.0', id: 'business-test', result: modern ? { ...result, resultType: 'complete' } : result })).toBe(true)
  })
  it('distinguishes the input ripple ratio from Buck peak-to-peak current in text results', async () => {
    const result = await run('calculate_circuit', { calculator: 'buck', input: { ...buck, iout: 2 } })
    expect(JSON.stringify(result.content)).toContain('deltaIl is a dimensionless ripple ratio')
    expect(JSON.stringify(result.content)).toContain('deltaIL=0.6')
    expect(JSON.stringify(result.content)).toContain('peak-to-peak current in amperes')
  })
  it('calculates boost and snubber through the same dispatcher', async () => {
    const boost = structured(await run('calculate_circuit', { calculator: 'boost', input: {
      vinMin: 5, vinMax: 6, vout: 12, iout: 1, fsw: 100000, deltaIl: 0.3, deltaVout: 0.05, vref: 0.6
    } }))
    expect(boost.result.dutyCycleMax).toBeCloseTo(1 - 5 / 12)
    const snubber = structured(await run('calculate_circuit', { calculator: 'snubber', input: {
      fr: 1e6, cp: 1e-10, vpeak: 15, vdc: 12, fsw: 100000
    } }))
    expect(snubber.result.rs).toBeCloseTo(1 / (2 * Math.PI * 1e6 * 1e-10))
  })
  it.each([
    ['calculate_circuit', { calculator: 'buck', input: { ...buck, vout: 12 } }],
    ['calculate_circuit', { calculator: 'buck', input: { ...buck, vin: Infinity } }],
    ['calculate_circuit', { calculator: 'buck', input: { ...buck, path: 'do-not-read' } }],
    ['parse_part_number', { partNumber: pn, partNumbers: [pn] }],
    ['parse_part_number', { category: 'resistor', coreValue: 100, partNumbers: [] }],
    ['parse_part_number', { category: 'mlcc', coreValue: 0, partNumbers: [pn] }],
    ['parse_part_number', { category: 'inductor', coreValue: 0, partNumbers: [pn] }],
    ['parse_part_number', { partNumber: pn, path: 'do-not-read' }]
  ] as const)('rejects invalid business inputs %#', async (name,args) => {
    failure(await run(name,args), 'invalid-input')
  })
  it('retains parsing evidence identifiers without leaking a rule path or granting trust', async () => {
    const result = await run('parse_part_number', { partNumber: pn, category: 'resistor' })
    const s = structured(result)
    expect(s).toMatchObject({ status:'matched', complete:true, inputCount:1, checkedCount:1, returnedCount:1, omittedCount:0, localCatalogCheck:'not-checked' })
    expect(s.matches[0]).toMatchObject({ partNumber:pn, provenance:'rule-parsed', skuVerified:false, eligibleForVerifiedSelection:false, automaticApplication:false })
    expect(s.matches[0]).not.toHaveProperty('sourceModule')
    expect(s.matches[0].parameters).toBeInstanceOf(Array)
    expect(JSON.stringify(result.content)).toContain(pn)
    expect(JSON.stringify(result)).not.toContain('sourceModule')
  })
  it('retains explicit unknown results and distinguishes checked input from returned hits', async () => {
    const s = structured(await run('parse_part_number', { partNumber: 'SYNTH-ABSENT' }))
    expect(s).toMatchObject({ status: 'unknown', inputCount: 1, checkedCount: 1, returnedCount: 0, omittedCount: 0, complete: true, matches: [] })
  })
  it('uses rule-only matching and separates duplicate inputs, unknown exclusions and candidate results', async () => {
    const s = structured(await run('parse_part_number', { category:'resistor',coreValue:100,package:'0603',partNumbers:[pn,pn,'SYNTH-ABSENT'] }))
    expect(s).toMatchObject({ mode:'match', inputCount:3, checkedCount:3, returnedCount:1, omittedCount:0, complete:true,
      excluded:[{partNumber:'SYNTH-ABSENT',status:'unknown'}] })
    expect(s.candidates[0]).toMatchObject({ partNumber:pn, skuVerified:false, eligibleForVerifiedSelection:false, automaticApplication:false })
    expect(s.candidates[0]).not.toHaveProperty('fact')
    expect(structured(await run('parse_part_number',{ category:'resistor',coreValue:0,partNumbers:['GR0603J0000T5G00'] })).complete).toBe(true)
  })
  it('bounds the original input array to 200, prior to deduplication', async () => {
    expect(structured(await run('parse_part_number',{ category:'resistor',coreValue:100,partNumbers:Array(200).fill(pn) })).returnedCount).toBe(1)
    failure(await run('parse_part_number',{ category:'resistor',coreValue:100,partNumbers:Array(201).fill(pn) }),'limit-exceeded')
  })
  it('distinguishes cancellation from deadline expiry', async () => {
    const c = new AbortController(); c.abort()
    failure(await businessTool('parse_part_number',{partNumber:pn},{...context(),signal:c.signal}),'cancelled')
    failure(await businessTool('parse_part_number',{partNumber:pn},{...context(),deadline:0}),'timeout')
  })
  it.each([false,true])('bounds the final frame with escaped unknown identities and explains any cut (modern=%s)', async modern => {
    const partNumbers = Array.from({ length: 200 }, (_,i) => 'S'+i+'\u0001'.repeat(215))
    const args = { category:'resistor',coreValue:100,partNumbers }
    const ctx = { ...context(modern), id: 'x'.repeat(1024) }
    expect(frameFits({ jsonrpc:'2.0',id:ctx.id,method:'tools/call',params:{name:'parse_part_number',arguments:args} })).toBe(true)
    const result = await businessTool('parse_part_number', args, ctx)
    expect(frameFits({ jsonrpc:'2.0',id:ctx.id,result:modern?{...result,resultType:'complete'}:result })).toBe(true)
    const s = structured(result)
    expect(s).toMatchObject({ inputCount:200,checkedCount:200,returnedCount:0,omittedCount:0 })
    expect(s.complete).toBe(false)
    expect(s.omittedExclusionCount).toBe(200-s.excluded.length)
    expect(s.incompleteReasons).toContain('exclusion-details-truncated')
    expect((result.content as Array<{text:string}>)[0].text).toMatch(/^Results are incomplete:/)
  })
  it('orders GiantOhm GR before AG while preserving third-party slot order in MCP match output', async () => {
    const s = structured(await run('parse_part_number', {
      category: 'resistor',
      coreValue: 100,
      package: '0603',
      partNumbers: ['CRCW0603100RFKEA', 'AG0603F1000T5G00', 'RC0603FR-07100RL', 'GR0603F1000T5G00']
    }))
    expect(s.candidates.map((c: { partNumber: string }) => c.partNumber)).toEqual([
      'GR0603F1000T5G00',
      'CRCW0603100RFKEA',
      'AG0603F1000T5G00',
      'RC0603FR-07100RL'
    ])
  })
})
