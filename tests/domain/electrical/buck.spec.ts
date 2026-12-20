import { describe, expect, it } from 'vitest'
import { calculateBuck, defaultBucketInput, formatBuckResult } from '@/features/calculator/presentation/buck'

describe('BUCK 降压计算器', () => {
  const input = defaultBucketInput()
  const result = calculateBuck(input)

  it('占空比 = Vout/Vin', () => {
    expect(result.dutyCycle).toBeCloseTo(3.3 / 12, 12)
  })

  it('电感电流纹波 ΔIL = Iout × 纹波比率', () => {
    expect(result.deltaIL).toBeCloseTo(0.6, 12)
  })

  it('电感值 L = (Vin-Vout) × D / (ΔIL × fsw)', () => {
    expect(result.inductance).toBeCloseTo(7.975e-6, 12)
  })

  it('峰值电流 = Iout + ΔIL/2', () => {
    expect(result.iLPeak).toBeCloseTo(2.3, 12)
  })

  it('RMS 电流按公式估算', () => {
    expect(result.iLrms).toBeCloseTo(Math.sqrt(4 + 0.36 / 12), 12)
  })

  it('输入/输出电容按公式计算', () => {
    expect(result.cin).toBeCloseTo(1.3291667e-5, 8)
    expect(result.cout).toBeCloseTo(4.5454545e-6, 8)
  })

  it('反馈电阻：Rfbt = Rfbb × (Vout/Vref - 1)，Rfbb=10k', () => {
    expect(result.rfbb).toBe(10000)
    expect(result.rfbt).toBeCloseTo(45000, 8)
  })

  it('功耗按 85% 效率估算', () => {
    expect(result.powerDissipation).toBeCloseTo(6.6 * 0.15 / 0.85, 8)
  })

  it('格式化结果包含 4 个分组', () => {
    expect(formatBuckResult(result)).toHaveLength(4)
  })
})


describe('数值与物理有效域', () => {
  const base = defaultBucketInput()
  for (const key of ["vin","vout","iout","fsw","deltaIl","deltaVout","deltaVin","vref"]) {
    it.each([0, -1, NaN, Infinity, -Infinity])('拒绝 ' + key + '=%s', value => {
      expect(() => calculateBuck({ ...base, [key]: value })).toThrow()
    })
  }
})


describe('计算与格式化发布保护', () => {
  it.each([{ iout: 1e200 }, { iout: 1e-180 }, { fsw: 1e308, deltaVout: 1e308 }, { fsw: 1e-320 }, { vout: 12 }, { vref: 4 }, { deltaIl: 2 }])('拒绝中间量失真与物理非法 %j', patch => {
    expect(() => calculateBuck({ ...defaultBucketInput(), ...patch })).toThrow()
  })
  it('显示派生余量溢出及正量归零不能发布，精确反馈零仍保留', () => {
    const result = calculateBuck(defaultBucketInput())
    expect(() => formatBuckResult({ ...result, iLPeak: Number.MAX_VALUE })).toThrow()
    expect(() => formatBuckResult({ ...result, inductance: 1e-30 })).toThrow()
    expect(() => formatBuckResult(calculateBuck({ ...defaultBucketInput(), vref: 3.3 }))).not.toThrow()
  })
})
