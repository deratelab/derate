import { describe, expect, it } from 'vitest'
import { calculateBoost, defaultBoostInput, formatBoostResult } from '@/features/calculator/presentation/boost'

describe('BOOST 升压计算器', () => {
  const input = defaultBoostInput()
  const result = calculateBoost(input)

  it('占空比 D = 1 - Vin/Vout', () => {
    expect(result.dutyCycleMax).toBeCloseTo(1 - 3.3 / 12, 12)
    expect(result.dutyCycleMin).toBeCloseTo(1 - 5 / 12, 12)
  })

  it('电感值 L = VinMin × D / (ΔIL × fsw)', () => {
    const iinAvg = 12 / (3.3 * 0.85)
    const deltaIlAbs = iinAvg * 0.3
    expect(result.inductance).toBeCloseTo(3.3 * 0.725 / (deltaIlAbs * 500e3), 10)
  })

  it('峰值电流按最坏情况估算', () => {
    const iinAvg = 12 / (3.3 * 0.85)
    const deltaIlAbs = iinAvg * 0.3
    expect(result.iLPeak).toBeCloseTo(iinAvg + deltaIlAbs / 2, 10)
  })

  it('输出/输入电容按公式计算', () => {
    expect(result.cout).toBeCloseTo(0.725 / (500e3 * 0.12), 10)
    expect(result.cin).toBeCloseTo(2 * 0.725 / (500e3 * 0.12), 10)
  })

  it('反馈电阻与功耗', () => {
    expect(result.rfbt).toBeCloseTo(190000, 8)
    expect(result.powerDissipation).toBeCloseTo(12 * 0.15 / 0.85, 8)
  })
})


describe('数值与物理有效域', () => {
  const base = defaultBoostInput()
  for (const key of ["vinMin","vinMax","vout","iout","fsw","deltaIl","deltaVout","vref"]) {
    it.each([0, -1, NaN, Infinity, -Infinity])('拒绝 ' + key + '=%s', value => {
      expect(() => calculateBoost({ ...base, [key]: value })).toThrow()
    })
  }
})


describe('跨输入范围 CCM 与反馈边界', () => {
  it('默认值符合独立字面量基线', () => {
    const r = calculateBoost(defaultBoostInput())
    for (const [actual, expected] of [[r.inductance, 3.7283125e-6], [r.cout, 12.083333333333e-6], [r.cin, 24.166666666667e-6]]) {
      expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-12)
    }
  })
  it('拒绝 VinMin 合法但区间高端离开 CCM 的独立反例', () => {
    expect(() => calculateBoost({ ...defaultBoostInput(), vinMin: 1, vinMax: 8 })).toThrow(/整个输入电压范围.*CCM/)
  })
  it('检查落在区间内的 2Vout/3 极值，而非只有两个端点', () => {
    // 12V 输出；2V输入的比率 .32，8V峰值比率 2.048；11.9V端点已再次下降。
    expect(() => calculateBoost({ ...defaultBoostInput(), vinMin: 2, vinMax: 11.9, deltaIl: 0.32 })).toThrow(/CCM/)
  })
  it('允许单点输入与精确 0Ω 直接反馈', () => {
    const r = calculateBoost({ ...defaultBoostInput(), vinMax: 3.3, vref: 12 })
    expect(r.rfbt).toBe(0)
    expect(r.dutyCycleMax).toBe(r.dutyCycleMin)
  })
  it.each([{ vinMin: 6, vinMax: 5 }, { vinMax: 12 }, { vref: 13 }, { deltaIl: 2 }, { iout: 1e200 }, { fsw: 1e-320 }])('拒绝拓扑或不可表示量 %j', patch => {
    expect(() => calculateBoost({ ...defaultBoostInput(), ...patch })).toThrow()
  })
})


it('Boost 显示派生余量和归零受保护，直接反馈真零可发布', () => {
  const r = calculateBoost(defaultBoostInput())
  expect(() => formatBoostResult({ ...r, iLPeak: Number.MAX_VALUE })).toThrow()
  expect(() => formatBoostResult({ ...r, inductance: 1e-30 })).toThrow()
  expect(() => formatBoostResult(calculateBoost({ ...defaultBoostInput(), vref: 12 }))).not.toThrow()
})
