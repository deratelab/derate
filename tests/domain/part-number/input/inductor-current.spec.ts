import { describe, expect, it } from 'vitest'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import type { CurrentRequest } from '@/domain/part-number'
import { parseSearchQuery } from '@/features/materials/part-number/search-query'
import {
  understandBusinessBom,
  understandBusinessForm,
  understandBusinessText
} from '@/features/materials/part-number/input-understanding'

const registry = createRuleRegistry([createGrAgRule('GR'), createGrAgRule('AG'), cctcRule])
const options = { registry, facts: [] }
type Case = [string, CurrentRequest | undefined, number]
const cases: Case[] = [
  ['Isat:2A Irms:500mA', { saturation: 2, rms: 0.5 }, 0],
  ['Isat:0mA Irms:500mA', { rms: 0.5 }, 1],
  ['Isat Irms:3A', { rms: 3 }, 1],
  ['rated current:500mA', { rated: 0.5 }, 0],
  ['saturation current:500mA', { saturation: 0.5 }, 0],
  ['heat rating current:1.5A Isat 2A', { rms: 1.5, saturation: 2 }, 0],
  ['Isat:Irms:1A', undefined, 1],
  ['Isat', undefined, 1],
  ['Isat: 2A Irms 0mA', { saturation: 2 }, 1],
  ['0.8A Irated:1A Isat:2A Irms:0.5A', { effective: 0.8, rated: 1, saturation: 2, rms: 0.5 }, 0],
  ['Isat:2A Isat:3A', { saturation: 2 }, 1],
  ['额定电流:500mA 饱和电流:2A 温升电流:1A', { rated: 0.5, saturation: 2, rms: 1 }, 0]
]

describe('inductor current dimensions through independent input entrances', () => {
  it.each(cases)(
    'keeps labels and invalid values isolated: %s',
    (current, expected, errorCount) => {
      const form = understandBusinessForm({
        category: 'inductor',
        fields: {
          inductance: '10uH',
          package: '',
          dcr: '',
          tolerance: '',
          current,
          raw: current
        }
      })
      const search = parseSearchQuery('inductor', '10uH ' + current, [])
      const text = understandBusinessText('10uH ' + current, {
        ...options,
        fixedCategory: 'inductor'
      })
      const bom = understandBusinessBom(
        { context: 'FULL_BOM_ROW', category: 'inductor', text: '电感 10uH ' + current },
        options
      )
      for (const [entry, dimensions, errors] of [
        ['form', form.request?.capability.current, form.requestErrors],
        ['search', search.current, search.requestErrors],
        ['business text', text.request?.capability.current, text.understanding.requestErrors],
        ['BOM description', bom.request?.capability.current, bom.understanding.requestErrors]
      ] as const) {
        expect(dimensions, entry).toEqual(expected)
        expect(errors, entry).toHaveLength(errorCount)
      }
      expect(form.request?.coreValue).toBeCloseTo(0.00001, 12)
      expect(search.value).toBeCloseTo(0.00001, 12)
      expect(text.request?.coreValue).toBeCloseTo(0.00001, 12)
      expect(bom.request?.coreValue).toBeCloseTo(0.00001, 12)
      expect(text.blocked).toBe(errorCount > 0)
      expect(bom.blocked).toBe(errorCount > 0)
    }
  )
})
