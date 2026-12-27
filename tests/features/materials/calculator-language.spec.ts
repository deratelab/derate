import { afterEach, describe, expect, it } from 'vitest'
import { setLocale, t } from '@/composables/useLocale'
import { calculatorError } from '@/features/calculator/calculator-error'
import { calculateRipple, ElectricalCalculationError } from '@/domain/electrical'
import { defaultRippleInput, formatRippleResult } from '@/features/calculator/presentation/ripple'
import { converterParts } from '@/features/calculator/converter-parts'

afterEach(() => setLocale('zh-CN'))

describe('calculator display language', () => {
  it('localizes source metadata reactively without altering unknown data', () => {
    setLocale('en-US')
    expect(converterParts.l.label).toMatch(/inductor/i)
    expect(t('calculator.maximum-junction-temperature-tj-max')).toMatch(/junction/i)
    expect(calculatorError(new Error('GR0603F10KT5G00'))).toBe('GR0603F10KT5G00')
    setLocale('zh-CN')
    expect(converterParts.l.label).toBe('电感 L')
  })

  it('translates typed domain errors without rewriting the source error', () => {
    let error: ElectricalCalculationError | undefined
    try {
      calculateRipple({ ...defaultRippleInput(), esr: -1 })
    } catch (caught) {
      if (caught instanceof ElectricalCalculationError) error = caught
    }
    expect(error).toBeInstanceOf(ElectricalCalculationError)
    if (!error) throw new Error('expected domain error')
    setLocale('en-US')
    expect(calculatorError(error)).toBe('ESR must be finite and nonnegative')
    expect(error.message).toBe('ESR 必须为非负有限值')
    expect(calculatorError(new Error(error.message))).toBe(error.message)
    setLocale('zh-CN')
    expect(calculatorError(error)).toBe(error.message)
  })
  it('keeps numerical result and zero ESR acceptance across mounted locales', () => {
    const result = calculateRipple({ ...defaultRippleInput(), esr: 0 })
    setLocale('zh-CN')
    const zh = formatRippleResult(result)
    setLocale('en-US')
    const en = formatRippleResult(result)
    expect(en.flatMap((group) => group.items.map((item) => [item.value, item.unit]))).toEqual(
      zh.flatMap((group) => group.items.map((item) => [item.value, item.unit]))
    )
    expect(en[0].title).not.toBe(zh[0].title)
  })
})
