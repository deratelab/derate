import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import { calculatorError, calculatorText } from '@/features/calculator/calculator-language'

afterEach(() => setLocale('zh-CN'))

describe('calculator display language', () => {
  it('localizes result and passive input labels without altering unknown data', () => {
    setLocale('en-US')
    expect(calculatorText('参考电感值')).toBe('Reference inductance')
    expect(calculatorText('最大结温 Tj(max)')).toMatch(/junction/i)
    expect(calculatorText('GR0603F10KT5G00')).toBe('GR0603F10KT5G00')
    setLocale('zh-CN')
    expect(calculatorText('参考电感值')).toBe('参考电感值')
  })

  it('translates recognized domain errors without rewriting the source error', () => {
    const error = new Error('ESR 必须为非负有限值')
    setLocale('en-US')
    expect(calculatorError(error)).toBe('ESR must be finite and nonnegative')
    expect(error.message).toBe('ESR 必须为非负有限值')
    setLocale('zh-CN')
    expect(calculatorError(error)).toBe(error.message)
  })
})
