import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { CCTC_RULE_ID, CCTC_RULE_VERSION, cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { cctcMatrixBlocks } from '@/domain/part-number/rules/mlcc/cctc-tcc-matrix'
import { materialRuleCapabilities } from '@/domain/part-number/rule-core/capabilities'
import { existingRuleInventory } from '@/domain/part-number/rule-core/business-parser'
import { materialRules } from '@/domain/part-number/rule-core/defaults'

it('keeps lightweight settings metadata aligned with the executable rules', () => {
  expect(
    materialRuleCapabilities.map(({ ruleId, category, manufacturerLabel, seriesCode }) => ({
      ruleId,
      category,
      manufacturer: manufacturerLabel,
      seriesCode
    }))
  ).toEqual(
    existingRuleInventory.map(({ ruleId, category, manufacturer, series }) => ({
      ruleId,
      category,
      manufacturer,
      seriesCode:
        ({ 'dingsheng-gr': 'GR', 'dingsheng-ag': 'AG' } as Record<string, string>)[ruleId] ?? series
    }))
  )
  expect(
    existingRuleInventory
      .filter((rule) => rule.patternCount !== 1)
      .map((rule) => [rule.ruleId, rule.patternCount])
  ).toEqual([
    ['scientic-skfb', 4],
    ['fenghua', 2],
    ['cctc-mlcc', 5]
  ])
  expect(materialRuleCapabilities).toEqual(materialRules.capabilities)
})

it('preserves every original decoded CCTC matrix cell and its order', () => {
  const blocks = ['0105', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2220'].flatMap(
    cctcMatrixBlocks
  )
  expect(cctcRule.preferenceDielectrics).toEqual([
    ...new Set(blocks.map((block) => block.dielectric))
  ])
  const decoded = JSON.stringify(blocks)
  expect(createHash('sha256').update(decoded).digest('hex')).toBe(
    '2ed26213d9febed077fb7d3a357b8e81de9a7a4ee66868219651dbf6849ee542'
  )
})

it('binds CCTC rule identity to explicit ruleId and ruleVersion without raw-source byte locks', () => {
  const expected = createHash('sha256')
    .update(`derate.rule/v1:${CCTC_RULE_ID}@${CCTC_RULE_VERSION}`, 'utf8')
    .digest('hex')
  expect(cctcRule.identity.ruleId).toBe(CCTC_RULE_ID)
  expect(cctcRule.identity.ruleVersion).toBe(CCTC_RULE_VERSION)
  expect(cctcRule.identity.contentHash).toBe(expected)
})
