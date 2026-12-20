import { describe, expect, it } from 'vitest'
import { calculateRipple, defaultRippleInput, formatRippleResult } from '@/features/calculator/presentation/ripple'

describe('纹波估算', () => {
  const result = calculateRipple(defaultRippleInput())

  it('占空比与电感纹波电流', () => {
    expect(result.dutyCycle).toBeCloseTo(3.3 / 12, 12)
    expect(result.deltaIl).toBeCloseTo((12 - 3.3) * (3.3 / 12) / (10e-6 * 500e3), 12)
  })

  it('容值与 ESR 贡献叠加为总纹波', () => {
    expect(result.rippleCap).toBeCloseTo(0.4785 / (8 * 500e3 * 22e-6), 12)
    expect(result.rippleEsr).toBeCloseTo(0.4785 * 0.01, 12)
    expect(result.rippleTotal).toBeCloseTo(result.rippleCap + result.rippleEsr, 12)
  })

  it('纹波占比为百分比', () => {
    expect(result.rippleTotalPct).toBeCloseTo(result.rippleTotal / 3.3 * 100, 12)
  })
})


describe('数值与物理有效域', () => {
  const base = defaultRippleInput()
  for (const key of ["vin","vout","iout","fsw","l","cout","numCaps"]) {
    it.each([0, -1, NaN, Infinity, -Infinity])('拒绝 ' + key + '=%s', value => {
      expect(() => calculateRipple({ ...base, [key]: value })).toThrow()
    })
  }
})


describe('CCM 拓扑与零 ESR', () => {
  const boost = { topology: 'boost' as const, vin: 5, vout: 10, iout: 1, fsw: 100000, l: 100e-6, cout: 100e-6, esr: 0.01, numCaps: 1 }
  it.each([[1, 0.05, 0.02125, 0.07125], [2, 0.1, 0.04125, 0.14125]])('Boost Iout=%s 的电荷放电与峰值 ESR 独立算例', (iout, cap, esr, total) => {
    const r = calculateRipple({ ...boost, iout })
    expect(r.dutyCycle).toBe(0.5)
    expect(Math.abs(r.deltaIl / 0.25 - 1)).toBeLessThan(1e-12)
    for (const [actual, expected] of [[r.rippleCap, cap], [r.rippleEsr, esr], [r.rippleTotal, total]]) expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-12)
    expect(formatRippleResult(r).flatMap(group => group.items).find(item => item.label === '容值贡献')?.description).toContain('Iout·D')
  })
  it('Buck 独立毫伏基线、并联及合法 ESR=0', () => {
    const r = calculateRipple(defaultRippleInput())
    for (const [actual, expected] of [[r.rippleCap, 0.0054375], [r.rippleEsr, 0.004785], [r.rippleTotal, 0.0102225]]) expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-12)
    const parallel = calculateRipple({ ...defaultRippleInput(), numCaps: 2 })
    expect(Math.abs(parallel.rippleTotal / 0.00511125 - 1)).toBeLessThan(1e-12)
    const zero = calculateRipple({ ...defaultRippleInput(), esr: 0 })
    expect(zero.rippleEsr).toBe(0)
    expect(() => formatRippleResult(zero)).not.toThrow()
  })
  it.each([{ topology: 'oops' }, { vin: 3 }, { esr: -1 }, { numCaps: 1.5 }, { numCaps: Number.MAX_SAFE_INTEGER + 1 }, { iout: 0.1 }, { l: 1e-320 }, { cout: 1e308, numCaps: 2 }])('拒绝 Buck 非法域或不可表示量 %j', patch => {
    expect(() => calculateRipple({ ...defaultRippleInput(), ...patch } as never)).toThrow()
  })
  it('Boost CCM 使用电感平均输入电流，允许纹波大于两倍负载而谷值仍为正', () => {
    expect(() => calculateRipple({ ...boost, l: 10e-6 })).not.toThrow()
    expect(() => calculateRipple({ ...boost, l: 5e-6 })).toThrow(/CCM/)
  })
})
