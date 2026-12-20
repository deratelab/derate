import { describe, expect, it } from 'vitest'
import {
  E12,
  E24,
  E96,
  formatSpecFormValue,
  quantizeESeries,
  quantizeResistorPowerTier,
  recommendCapacitorVoltageV
} from '@/features/calculator/presentation/e-series'
import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'

describe('E12 / E24 / E96 标准值序列与规格格式化', () => {
  it('标准序列长度与边界值准确', () => {
    expect(E12).toHaveLength(12)
    expect(E24).toHaveLength(24)
    expect(E96).toHaveLength(96)
    expect(quantizeESeries(4700, 'E12')).toMatchObject({ nominal: 4700, exact: true, errorPct: 0 })
    expect(quantizeESeries(999, 'E24').nominal).toBe(1000)
    expect(quantizeESeries(31.4e3, 'E96').nominal).toBe(31600)
    expect(quantizeESeries(31.25e3, 'E96')).toMatchObject({ lower: 30900, upper: 31600 })
    expect(quantizeESeries(7.97476e-6, 'E12').nominal).toBeCloseTo(8.2e-6, 12)
  })

  it('电阻功率向上归档严格落在 PACKAGE_POWER_OPTIONS 封闭档位，超 1W 返回 null', () => {
    expect(() => quantizeResistorPowerTier(0.4, 0.5)).toThrow('≥ 1')
    expect(quantizeResistorPowerTier(0.4, 1)?.ratedW).toBeGreaterThanOrEqual(0.4)
    expect(quantizeResistorPowerTier(0.125 + 1e-13, 1)?.ratedW).toBeGreaterThan(0.125)
    const low = quantizeResistorPowerTier(0.01, 2)
    expect(low?.standardPower).toBe('1/32W')
    expect(PACKAGE_POWER_OPTIONS).toContain(low?.standardPower)

    const mid = quantizeResistorPowerTier(0.06, 2) // 0.12W -> 1/8W (0.125W)
    expect(mid?.standardPower).toBe('1/8W')

    const zero = quantizeResistorPowerTier(0, 2)
    expect(zero?.standardPower).toBe('1/32W')

    const huge = quantizeResistorPowerTier(0.8, 2) // 1.6W > 1W
    expect(huge).toBeNull()
  })

  it('MLCC 耐压推荐按 1.5× 向上对齐标准耐压档，超 1000V 返回 null', () => {
    expect(recommendCapacitorVoltageV(3.3, 1.5)).toBe(6.3)
    expect(recommendCapacitorVoltageV(12, 1.5)).toBe(25)
    expect(recommendCapacitorVoltageV(800, 1.5)).toBeNull()
  })

  it('规格表单格式化支持 0Ω 合法值与各数量级紧凑表达', () => {
    expect(formatSpecFormValue(0, 'resistance')).toBe('0Ω')
    expect(formatSpecFormValue(10e3, 'resistance')).toBe('10kΩ')
    expect(formatSpecFormValue(0.05, 'resistance')).toBe('50mΩ')
    expect(formatSpecFormValue(22e-6, 'capacitance')).toBe('22uF')
    expect(formatSpecFormValue(100e-9, 'capacitance')).toBe('100nF')
    expect(formatSpecFormValue(10e-6, 'inductance')).toBe('10uH')
    expect(formatSpecFormValue(2.35, 'current')).toBe('2.35A')
  })
})
