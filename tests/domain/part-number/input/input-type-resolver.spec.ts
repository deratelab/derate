/**
 * V2 input classification regression: explicit rule parsing, conservative ambiguity,
 * declared-category conflicts, and structured field identity.
 * Expected categories are literal policy values, not outputs copied from the retired resolver.
 */
import { describe, expect, it } from 'vitest'
import { structuredCategoryDetectionText } from '@/features/materials/part-number/input-context-core'
import { evaluateMaterialLibraryText, collectMaterialCategorySignals } from '../../../part-number/support/material-business'

const cases: readonly [string, 'resistor' | 'inductor' | 'mlcc' | null][] = [
  ['10kΩ 0603', 'resistor'], ['2.2uH', 'inductor'], ['100nF 0603 X7R', 'mlcc'],
  ['GR0603F10KT5G00', 'resistor'], ['LQH32PN100MGR0', 'inductor'], ['0603', null],
  ['10kΩ 2.2uH', 'inductor'], ['电阻 10k', 'resistor'], ['', null], ['R10', 'resistor'],
  ['4R7', 'resistor'], ['电阻 2.2uH', 'inductor'], ['电感 100nF', 'mlcc']
]

describe('V2 category evidence', () => {
  it('finite V2 parser and unit signals preserve the literal primary category evidence', () => {
    for (const [text, expected] of cases) {
      expect(collectMaterialCategorySignals(text)[0]?.category ?? null, text).toBe(expected)
    }
  })

  it('multiple core categories block spec matching regardless of token order', () => {
    for (const text of ['10kΩ 2.2uH', '2.2uH 10kΩ']) {
      const result = evaluateMaterialLibraryText(text)
      expect(result.understanding.category).toBeNull()
      expect(result.understanding.diagnostics.some((item) => item.kind === 'AMBIGUOUS_CATEGORY')).toBe(true)
      expect(result.pool).toBeNull()
    }
  })

  it('package alone remains UNKNOWN and does not create a category request', () => {
    const result = evaluateMaterialLibraryText('0603')
    expect(result.understanding.category).toBeNull()
    expect(result.request).toBeNull()
    expect(result.pool).toBeNull()
  })

  it('declared category conflict is explicit and does not switch to detected category', () => {
    const result = evaluateMaterialLibraryText('2.2uH', 'resistor')
    expect(result.understanding.blocked).toBe(true)
    expect(result.understanding.diagnostics.some((item) => item.kind === 'FIXED_CATEGORY_CONFLICT')).toBe(true)
    expect(result.pool).toBeNull()
  })

  it('quantity, row number, item number, and unknown columns do not provide category evidence', () => {
    const text = structuredCategoryDetectionText([
      { name: 'unknownColumn', value: '10k' },
      { name: 'quantity', value: '1000' },
      { name: 'rowNumber', value: '4K7' },
      { name: 'itemNumber', value: 'GR0402F10KTAG00' }
    ])
    expect(text).toBe('')
    expect(collectMaterialCategorySignals(text)).toEqual([])
  })
})