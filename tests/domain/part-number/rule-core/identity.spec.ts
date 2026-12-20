import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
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
  expect(createHash('sha256').update(decoded).digest('hex')).toBe('2ed26213d9febed077fb7d3a357b8e81de9a7a4ee66868219651dbf6849ee542')
})

it('binds CCTC rule identity to source and matrix bytes, excluding the self-referential hash declaration', () => {
  const base = 'src/domain/part-number/rule-core/'
  const shared = ['types.ts', 'semantics.ts', 'budget.ts'].map((p) => base + p)
  const matrix = 'src/domain/part-number/rules/mlcc/cctc-tcc-matrix'
  for (const [rule, files] of [
    [
      cctcRule,
      [
        ...shared,
        base + 'mlcc-cctc.ts',
        matrix + '.ts',
        ...readdirSync(matrix)
          .filter((p) => p.endsWith('.ts'))
          .map((p) => matrix + '/' + p)
      ]
    ]
  ] as const) {
    const hash = createHash('sha256')
    for (const path of [...files].sort()) {
      const text = readFileSync(path, 'utf8')
        .replace(/\r\n/g, '\n')
        .replace(/^export const CCTC_CONTENT_HASH = .*\n/gm, '')
      hash.update(path + '\0' + text + '\0')
    }
    expect(rule.identity.contentHash).toBe(hash.digest('hex'))
  }
})
