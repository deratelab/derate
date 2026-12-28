import { afterEach, describe, expect, it } from 'vitest'
import { setLocale, t } from '@/composables/useLocale'
import { calculatorError } from '@/features/calculator/calculator-error'
import {
  calculateRipple,
  ElectricalCalculationError,
  referenceClassDParts
} from '@/domain/electrical'
import { defaultRippleInput, formatRippleResult } from '@/features/calculator/presentation/ripple'
import { FiniteNumberError } from '@/shared/numbers'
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
  it('blocks underflow at the numeric boundary and presents the same failure in either locale', () => {
    const evaluate = () => referenceClassDParts('differential', Number.MIN_VALUE, 1000, 1)
    expect(evaluate).toThrow(FiniteNumberError)
    let caught: unknown
    try {
      evaluate()
    } catch (reason) {
      caught = reason
    }
    expect(caught).toBeInstanceOf(FiniteNumberError)
    expect((caught as Error).message).toContain('等效设计负载')
    setLocale('en-US')
    expect(calculatorError(caught)).toBe(
      'The calculation requires finite values within the valid range. The result cannot be represented. Adjust the parameters and try again.'
    )
    setLocale('zh-CN')
    expect(calculatorError(caught)).toBe('计算需要有限且符合有效范围的数值，当前结果不可表示，请调整参数后重试。')
    expect((caught as Error).message).toContain('等效设计负载')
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
