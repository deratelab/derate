import { describe, expect, it } from 'vitest'
import {
  checkedGroups,
  parseValue,
  formatValue,
  formatFreq,
  formatPercent,
  formatVoltage,
  formatCurrent,
  formatPower,
  formatResistance,
  formatCapacitance,
  formatInductance
} from '@/features/calculator/presentation/common'

describe('单位换算 parseValue', () => {
  it('kΩ 换算为 Ω', () => {
    expect(parseValue(1, 'kΩ', 'Ω')).toBe(1000)
  })

  it('uH 换算为 H', () => {
    expect(parseValue(4.7, 'uH', 'H')).toBeCloseTo(4.7e-6, 12)
  })

  it('mΩ 换算为 Ω', () => {
    expect(parseValue(2, 'mΩ', 'Ω')).toBeCloseTo(0.002, 12)
  })

  it('无前缀时按基准值返回', () => {
    expect(parseValue(10, 'H', 'H')).toBe(10)
  })
})

describe('数值格式化 formatValue/formatFreq', () => {
  it('formatValue 选择合适前缀', () => {
    expect(formatValue(1500, 'Ω', 2)).toBe('1.50 kΩ')
    expect(formatValue(2e-6, 'F', 2)).toBe('2.00 uF')
    expect(formatValue(0, 'H')).toBe('0 H')
  })

  it('formatFreq 整数倍优先输出简洁单位', () => {
    expect(formatFreq(500e3)).toBe('500 kHz')
    expect(formatFreq(1000)).toBe('1 kHz')
    expect(formatFreq(60)).toBe('60.0 Hz')
  })

  it('formatFreq 非整数倍保留两位小数', () => {
    expect(formatFreq(2.4e6)).toBe('2.40 MHz')
  })
})

describe('业务格式化函数', () => {
  it('formatPercent/formatVoltage/formatCurrent/formatPower', () => {
    expect(formatPercent(0.275)).toBe('27.5%')
    expect(formatVoltage(3.3)).toBe('3.300 V')
    expect(formatCurrent(2)).toBe('2.000 A')
    expect(formatCurrent(0.5)).toBe('500.0 mA')
    expect(formatCurrent(33.241e-6)).toBe('33.24 µA')
    expect(formatCurrent(3.324e-9)).toBe('3.32 nA')
    expect(formatPower(1.2)).toBe('1.200 W')
    expect(formatPower(0.025)).toBe('25.0 mW')
    expect(formatPower(398.89e-6)).toBe('398.89 µW')
    expect(formatPower(398.89e-9)).toBe('398.89 nW')
  })

  it('formatResistance/formatCapacitance/formatInductance', () => {
    expect(formatResistance(1500)).toBe('1.50 kΩ')
    expect(formatCapacitance(4.54545e-6)).toBe('4.55 uF')
    expect(formatInductance(7.975e-6)).toBe('7.98 uH')
  })
})

it('checks zero policy independent of matching localized labels', () => {
  const allowed = { label: 'Same', value: '0', unit: 'V', numericPolicy: 'nonnegative' as const }
  expect(checkedGroups([{ title: 'test', items: [allowed] }])).toHaveLength(1)
  expect(() =>
    checkedGroups([{ title: 'test', items: [allowed, { label: 'Same', value: '0', unit: 'V' }] }])
  ).toThrow()
})
