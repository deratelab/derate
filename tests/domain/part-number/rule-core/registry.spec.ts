import { describe, expect, it } from 'vitest'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule, CCTC_RULE_ID } from '@/domain/part-number/rule-core/mlcc-cctc'
const gr = createGrAgRule('GR')
const ag = createGrAgRule('AG')
const registry = createRuleRegistry([gr, ag, cctcRule])
describe('current RuleRegistry', () => {
  it('registers current identities and freezes the registry without the retired fallback', () => {
    expect(registry.rules).toHaveLength(3)
    expect(Object.isFrozen(registry)).toBe(true)
    expect(Object.isFrozen(registry.rules)).toBe(true)
    expect(registry.get('giantohm.gr', '2')).toBe(gr)
    expect(registry.get('giantohm.ag', '2')).toBe(ag)
    expect(registry.get(CCTC_RULE_ID, '1')).toBe(cctcRule)
    expect(registry.get('giantohm.gr', '1')).toBeNull()
    expect(registry.get('giantohm.gr.0603.f', '1')).toBeNull()
  })
  it('finds rules by exact manufacturer, series and category', () => {
    expect(registry.find({ manufacturerId: 'giantohm' })).toEqual([gr, ag])
    expect(registry.find({ seriesCode: 'GR', categoryId: 'resistor' })).toEqual([gr])
    expect(registry.find({ seriesCode: 'TCC', categoryId: 'mlcc' })).toEqual([cctcRule])
    expect(registry.find({ manufacturerId: 'giantohm', categoryId: 'mlcc' })).toEqual([])
  })
  it('rejects duplicate rule id@version', () => {
    expect(() => createRuleRegistry([gr, gr])).toThrow(/重复注册/)
  })
})

it('declares parser-only and typed Catalog capabilities per category without inventing encoders', () => {
  expect(registry.capabilities).toHaveLength(30)
  expect(
    registry.capabilities
      .filter((item) => item.encode === 'supported')
      .map((item) => item.ruleId)
      .sort()
  ).toEqual(['cctc-mlcc', 'dingsheng-ag', 'dingsheng-gr'])
  expect(
    registry.capabilities
      .filter((item) => item.category === 'inductor')
      .every((item) => item.catalogVerification === 'opaque-only' && item.encode === 'unsupported')
  ).toBe(true)
  expect(registry.capabilities.find((item) => item.ruleId === 'scientic-skfb')).toMatchObject({
    seriesCode: 'SKFB',
    bomMatch: 'decoded-fields-only'
  })
})
