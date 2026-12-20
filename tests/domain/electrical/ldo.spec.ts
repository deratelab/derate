import { describe, expect, it } from 'vitest'
import { calculateLdo, defaultLdoInput, formatLdoResult } from '@/features/calculator/presentation/ldo'

describe('LDO 功耗、热耗散与固定/可调双模式引擎', () => {
  it('默认可调模式正确计算压差、功耗、结温与 E96 反馈', () => {
    const input = defaultLdoInput()
    const result = calculateLdo(input)
    expect(result.mode).toBe('adjustable')
    expect(result.dropoutOk).toBe(true)
    expect(result.feedback).not.toBeNull()
    expect(result.effectiveVout).toBeCloseTo(0.8 * (1 + 31.6 / 10), 4)
    expect(result.totalPowerW).toBeCloseTo(
      (5 - result.effectiveVout) * result.totalLoadCurrentA + 5 * 50e-6,
      5
    )
    expect(result.tjEstimatedC).toBeCloseTo(25 + result.totalPowerW * 65, 3)
    expect(result.thermalStatus).toBe('safe')
    expect(result.rtPowerTier?.standardPower).toBe('1/32W')
    expect(result.cinRecommendedVoltageV).toBe(10)
    expect(result.coutRecommendedVoltageV).toBe(6.3)
    expect(formatLdoResult(result, input).length).toBe(3)
  })

  it('固定输出模式忽略 FB 电阻，不产生反馈结果组', () => {
    const input = defaultLdoInput()
    input.chip.mode = 'fixed'
    input.conditions.vin = 5
    input.conditions.vout = 3.3
    input.conditions.iout = 0.5
    const result = calculateLdo(input)
    expect(result.feedback).toBeNull()
    expect(result.effectiveVout).toBe(3.3)
    expect(result.totalLoadCurrentA).toBe(0.5)
    expect(formatLdoResult(result, input).length).toBe(2)
  })

  it('压差不足与结温超限正确触发状态告警', () => {
    const input = defaultLdoInput()
    input.chip.mode = 'fixed'
    input.conditions.vin = 3.5
    input.conditions.vout = 3.3
    input.chip.vdropout = 0.35
    const lowDropout = calculateLdo(input)
    expect(lowDropout.dropoutOk).toBe(false)
    expect(lowDropout.dropoutMarginV).toBeCloseTo(-0.15, 5)

    input.conditions.vin = 12
    input.conditions.iout = 0.3
    input.chip.rThetaJa = 65
    input.conditions.ta = 25
    input.chip.tjMax = 125
    const overTemp = calculateLdo(input)
    expect(overTemp.thermalStatus).toBe('over-limit')
    expect(overTemp.tjEstimatedC).toBeGreaterThan(125)
  })

  it('非法物理工况明确抛出异常', () => {
    const bad = defaultLdoInput()
    bad.conditions.vout = 5.5
    expect(() => calculateLdo(bad)).toThrow(/低于输入电压/)

    const badTemp = defaultLdoInput()
    badTemp.conditions.ta = 130
    expect(() => calculateLdo(badTemp)).toThrow(/高于环境温度/)
  })
})
