import { describe, expect, it } from 'vitest'
import { formatQuantity, parseFarad, parseOhm, shiftDecimal } from '@/domain/part-number/rule-core/semantics'

describe('CategorySemantics quantities', () => {
  it('keeps decimal strings and converts units exactly', () => {
    expect(parseOhm('4.7kΩ')).toEqual({ value: '4700', unit: 'ohm' })
    expect(parseOhm('100R')).toEqual({ value: '100', unit: 'ohm' })
    expect(parseOhm('1M')).toEqual({ value: '1000000', unit: 'ohm' })
    expect(parseFarad('100nF')).toEqual({ value: '0.0000001', unit: 'farad' })
    expect(parseFarad('4.7μF')).toEqual({ value: '0.0000047', unit: 'farad' })
    expect(shiftDecimal('100', -9)).toBe('0.0000001')
    expect(parseOhm('4.7 furlong')).toBeNull()
    expect(parseFarad('oops')).toBeNull()
  })

  it('keeps SI prefix case semantics for ohms', () => {
    expect(parseOhm('1mΩ')).toEqual({ value: '0.001', unit: 'ohm' })
    expect(parseOhm('1mohm')).toEqual({ value: '0.001', unit: 'ohm' })
    expect(parseOhm('1MΩ')).toEqual({ value: '1000000', unit: 'ohm' })
    expect(parseOhm('1Mohm')).toEqual({ value: '1000000', unit: 'ohm' })
    expect(parseOhm('1M')).toEqual({ value: '1000000', unit: 'ohm' })
    expect(parseOhm('1kΩ')).toEqual({ value: '1000', unit: 'ohm' })
    expect(parseOhm('1K')).toEqual({ value: '1000', unit: 'ohm' })
    expect(parseOhm('1R')).toEqual({ value: '1', unit: 'ohm' })
  })

  it('formats only for display without feeding back into matching', () => {
    expect(formatQuantity({ value: '4700', unit: 'ohm' })).toBe('4.7kΩ')
    expect(formatQuantity({ value: '0.0000001', unit: 'farad' })).toBe('100nF')
  })
})
