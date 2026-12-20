import { describe, expect, it } from 'vitest'
import { calculateLc, calculateLcResponse, defaultLcInput, formatLcResult, lcGainDb } from '@/features/calculator/presentation/lc-filter'

describe('LC 滤波器计算器', () => {
  const base = defaultLcInput()

  it('calc-fc：由 L/C 计算特征频率', () => {
    const r = calculateLc({ ...base, mode: 'calc-fc', l: 10e-6, c: 100e-9 })
    expect(r.fc).toBeCloseTo(1 / (2 * Math.PI * 1e-6), 10)
    expect(r.z0).toBeCloseTo(10, 10)
  })

  it('calc-l：由 fc/C 计算电感', () => {
    const r = calculateLc({ ...base, mode: 'calc-l', fc: 100e3, c: 100e-9 })
    expect(r.l).toBeCloseTo(1 / (4 * Math.PI * Math.PI * 1e10 * 1e-7), 10)
  })

  it('calc-c：由 fc/L 计算电容', () => {
    const r = calculateLc({ ...base, mode: 'calc-c', fc: 100e3, l: 10e-6 })
    expect(r.c).toBeCloseTo(1 / (4 * Math.PI * Math.PI * 1e10 * 1e-5), 10)
  })
})

describe('单端 LC 的纯阻负载响应', () => {
  const result = calculateLc(defaultLcInput())

  it('10 Ω 负载的特征频率、截止频率、20 kHz 增益及通带峰化可分别验证', () => {
    const response = calculateLcResponse(result, 10)
    expect(response.naturalFrequency).toBeCloseTo(159154.943091895, 6)
    expect(response.cutoffFrequency).toBeCloseTo(202448.214930184, 6)
    expect(response.gainAt20kHz).toBeCloseTo(0.0680280736423, 10)
    const gain = (frequency: number) => lcGainDb(response.naturalFrequency, response.dampingTerm, frequency)
    expect(gain(response.cutoffFrequency)).toBeCloseTo(-3.01029995664, 9)
    expect(gain(100e3)).toBeGreaterThan(0)
    expect(gain(10e6) - gain(1e6)).toBeCloseTo(-40, 0)
  })

  it('Butterworth 负载下 −3 dB 点与 f₀ 一致，另一纯阻负载可将它移到 f₀ 以下', () => {
    const butterworth = calculateLcResponse(result, 7.0710678118654755)
    expect(butterworth.cutoffFrequency).toBeCloseTo(159154.943091895, 6)
    const damped = calculateLcResponse(result, 1)
    expect(damped.cutoffFrequency).toBeCloseTo(16076.2402276963, 6)
    expect(lcGainDb(damped.naturalFrequency, damped.dampingTerm, damped.cutoffFrequency)).toBeCloseTo(-3.01029995664, 9)
  })

  it.each([0, -5, NaN, Infinity, Number.MIN_VALUE])('拒绝非法或不可表示的负载 %s', resistance => {
    expect(() => calculateLcResponse(result, resistance)).toThrow()
  })

  it('保留 20 kHz 处远小于显示分辨率的非零通带衰减', () => {
    expect(lcGainDb(1e9, Math.SQRT2, 20e3) / -6.94871171045203e-19).toBeCloseTo(1, 10)
  })
})


describe('活动字段与可表示边界', () => {
  it.each([
    ['calc-fc', { l: 10e-6, c: 100e-9, fc: NaN }, 'fc', 159154.943091895],
    ['calc-l', { fc: 100e3, c: 100e-9, l: 0 }, 'l', 25.3302959105844e-6],
    ['calc-c', { fc: 100e3, l: 10e-6, c: -1 }, 'c', 253.302959105844e-9]
  ] as const)('%s 仅校验活动字段并符合独立量级预期', (mode, patch, key, expected) => {
    const result = calculateLc({ ...defaultLcInput(), ...patch, mode })
    expect(Math.abs(result[key] / expected - 1)).toBeLessThan(1e-12)
    expect(formatLcResult(result)[0].items[0].label).toBe('LC 特征频率 f₀')
  })
  for (const [mode, keys] of [['calc-fc', ['l', 'c']], ['calc-l', ['fc', 'c']], ['calc-c', ['fc', 'l']]] as const) {
    for (const key of keys) it.each([0, -1, NaN, Infinity])('拒绝 '+ mode + ' 的 '+ key + '=%s', value => {
      expect(() => calculateLc({ ...defaultLcInput(), mode, [key]: value })).toThrow()
    })
  }
  it.each([{ mode: 'oops' }, { l: 1e308, c: 1e308 }, { l: 1e-300, c: 1e-300 }, { l: 1e300, c: 1e-300 }, { mode: 'calc-l', fc: 1e200 }])('拒绝枚举及中间量失真 %j', patch => {
    expect(() => calculateLc({ ...defaultLcInput(), ...patch } as never)).toThrow()
  })
  it('周期和角频率派生量在发布前受保护', () => {
    expect(() => formatLcResult({ fc: 1e308, l: 1, c: 1, z0: 1, fcLow: 0 })).toThrow()
    expect(() => formatLcResult({ fc: 1e-308, l: 1, c: 1, z0: 1, fcLow: 0 })).toThrow()
  })
})
