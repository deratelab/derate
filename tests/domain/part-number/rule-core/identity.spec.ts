import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { CCTC_RULE_ID, CCTC_RULE_VERSION, cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { CCTC_TCC_MATRIX_BLOCKS } from '@/domain/part-number/rules/mlcc/cctc-tcc-matrix'
import { ruleInventory, materialRuleCapabilities } from '@/domain/part-number/rule-core/capabilities'
import { existingRuleInventory } from '@/domain/part-number/rule-core/business-parser'
import { materialRules } from '@/domain/part-number/rule-core/defaults'

it('keeps lightweight settings metadata aligned with the executable rules', () => {
  expect(ruleInventory).toEqual(existingRuleInventory)
  expect(materialRuleCapabilities).toEqual(materialRules.capabilities)
})

it('preserves every original decoded CCTC matrix cell and its order', () => {
  const decoded = JSON.stringify(CCTC_TCC_MATRIX_BLOCKS)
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
