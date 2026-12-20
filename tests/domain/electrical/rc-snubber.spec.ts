import { describe, expect, it } from 'vitest'
import { calculateSnubber, estimateSnubberParasiticCapacitance, snubberEnergyPower } from '@/domain/electrical'
import { calculateSnubber as calculateFromLegacyEntry, checkSnubberParts, defaultSnubberInput, formatSnubberResult } from '@/features/calculator/presentation/rc-snubber'

describe('RC 吸收电路计算器', () => {
  const result = calculateSnubber(defaultSnubberInput())

  it('Cs 取寄生电容值', () => {
    expect(result.cs).toBe(200e-12)
  })

  it('Rs = 1/(2π × fr × Cp)', () => {
    expect(result.rs).toBeCloseTo(1 / (2 * Math.PI * 50e6 * 200e-12), 10)
  })

  it('ΔV 能量估算保持独立算例且退出额定功率与总损耗输出', () => {
    expect(Math.abs(result.rsPower / 0.02592 - 1)).toBeLessThan(1e-12)
    expect(Object.keys(result)).toEqual(['cs', 'rs', 'rsPower'])
    const labels = formatSnubberResult(result).flatMap(group => group.items.map(item => item.label))
    expect(labels).toContain('ΔV 能量功率估算')
    expect(labels.join('')).not.toMatch(/总吸收损耗|额定功率/)
  })

  it('兼容入口仍使用同一纯计算函数，实选电容只影响独立能量估算', () => {
    const input = defaultSnubberInput()
    expect(calculateFromLegacyEntry).toBe(calculateSnubber)
    expect(snubberEnergyPower(100e-12, 36, 100e3)).toBeCloseTo(0.01296, 12)
    expect(snubberEnergyPower(100e-12, 0, 100e3)).toBe(0)
    expect(checkSnubberParts(input, result, { rs: 0, cs: 100e-12 })[0].items.map(item => item.value))
      .toEqual(['0 Ω', '100.00 pF', '13.0 mW'])
  })

  it('格式化结果非空', () => {
    expect(formatSnubberResult(result).length).toBeGreaterThan(0)
  })
})

describe('由两次同节点振铃测量估算 Cp', () => {
  it('频率减半时，试验电容等于原寄生电容的三倍', () => {
    expect(estimateSnubberParasiticCapacitance(50e6, 25e6, 600e-12) / 1e-12).toBeCloseTo(200, 10)
  })

  it('AN11160 实例约为 807 pF', () => {
    const cp = estimateSnubberParasiticCapacitance(91.74e6, 61.3e6, 1e-9)
    expect(Math.round(cp / 1e-12)).toBe(807)
  })

  it.each([
    [50e6, 50e6, 600e-12],
    [25e6, 50e6, 600e-12],
    [50e6, 0, 600e-12],
    [50e6, 25e6, 0],
    [50e6, 25e6, -1],
    [Infinity, 25e6, 600e-12],
    [50e6, NaN, 600e-12],
    [50e6, 25e6, Infinity],
    [1e200, 1, 600e-12],
    [50e6, 25e6, Number.MIN_VALUE]
  ] as const)('拒绝无法发布的估算 %s / %s / %s', (before, after, added) => {
    expect(() => estimateSnubberParasiticCapacitance(before, after, added)).toThrow()
  })
})


describe('正向母线过冲有效域', () => {
  for (const key of ['fr', 'cp', 'fsw']) it.each([0, -1, NaN, Infinity])('拒绝 '+key+'=%s', value => {
    expect(() => calculateSnubber({ ...defaultSnubberInput(), [key]: value })).toThrow()
  })
  it.each([{ vdc: -1 }, { vdc: Infinity }, { vpeak: NaN }, { vpeak: 23 }, { fr: 1e308 }, { cp: 1e-320, fr: 1e-320 }, { vpeak: 1e200 }, { vdc: 0, vpeak: 1e-200 }])('拒绝非法电压和算术失真 %j', patch => {
    expect(() => calculateSnubber({ ...defaultSnubberInput(), ...patch })).toThrow()
  })
  it('允许零母线和零 ΔV，但零估算不能推断实际总损耗', () => {
    expect(calculateSnubber({ ...defaultSnubberInput(), vdc: 0 }).rsPower).toBeGreaterThan(0)
    const zero = calculateSnubber({ ...defaultSnubberInput(), vpeak: 24 })
    expect(zero.rsPower).toBe(0)
    expect(() => formatSnubberResult(zero)).not.toThrow()
  })
})
