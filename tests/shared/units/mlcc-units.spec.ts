import { describe, expect, it } from 'vitest'
import {
  parseCapacitance,
  formatCapacitance,
  parseVoltage,
  parseVoltageValue,
  fmtMlccSize,
  normalizeSize
} from '@/shared/units/component-units'

describe('容值解析 parseCapacitance', () => {
  it('支持 pF/nF/μF/µF/uF 换算为 F', () => {
    expect(parseCapacitance('100nF')).toBeCloseTo(1e-7, 12)
    expect(parseCapacitance('4.7μF')).toBeCloseTo(4.7e-6, 12)
    expect(parseCapacitance('10pF')).toBeCloseTo(1e-11, 12)
    expect(parseCapacitance('0.1uF')).toBeCloseTo(1e-7, 12)
    expect(parseCapacitance('')).toBe(0)
  })

  it('10uF 等换算值不产生浮点尾差（权威 Decimal 精确比对前提）', () => {
    expect(String(parseCapacitance('10uF'))).toBe('0.00001')
    expect(parseCapacitance('4.7uF')).toBe(0.0000047)
    expect(parseCapacitance('100nF')).toBe(1e-7)
    expect(String(parseCapacitance('10uF'))).not.toContain('999999')
  })

  it('单位换算不截断原始输入的有效数字', () => {
    expect(parseCapacitance('1.000000000001F')).toBe(1.000000000001)
    expect(parseCapacitance('1.000000000001pF')).toBe(1.000000000001e-12)
    expect(parseCapacitance('10.00000000001uF')).toBe(1.000000000001e-5)
  })
})

describe('容值格式化 formatCapacitance', () => {
  it('按量级选择单位', () => {
    expect(formatCapacitance(1e-7)).toBe('100nF')
    expect(formatCapacitance(4.7e-6)).toBe('4.7μF')
    expect(formatCapacitance(1e-11)).toBe('10pF')
    expect(formatCapacitance(0)).toBe('0F')
  })
})

describe('耐压解析 parseVoltage', () => {
  it('支持 V 与 kV', () => {
    expect(parseVoltage('50V')).toBe(50)
    expect(parseVoltage('6.3V')).toBeCloseTo(6.3, 12)
    expect(parseVoltage('1kV')).toBe(1000)
    expect(parseVoltage('')).toBe(0)
  })
})

describe('independent voltage values vs description extraction', () => {
  it('converts complete positive V/kV/DC values without widening legacy description extraction', () => {
    for (const [input, expected] of [
      ['0.5V', 0.5], ['6.3 V', 6.3], ['50VDC', 50],
      ['  0.5 kVdc  ', 500], ['1kV', 1000], ['５０Ｖ', 50]
    ] as const) {
      expect(parseVoltageValue(input), input).toBe(expected)
    }
    expect(parseVoltage('100nF X7R 50V')).toBe(50)
    expect(parseVoltage('6.3V / 50V')).toBe(6.3)
    // Description extractor deliberately retains its old first-substring grammar;
    // callers with independent field identity must use parseVoltageValue instead.
    expect(parseVoltage('.5V')).toBe(5)
    expect(parseVoltage('6,3V')).toBe(3)
    expect(parseVoltage('1e2V')).toBe(2)
  })

  it('rejects absent, signed, multi-value, malformed and nonrepresentable independent values', () => {
    for (const input of ['', '  ', '.5V', '  .5 kVdc  ', '-50V', '6.3V / 50V', '0V', '50Vfoo', '50VAC',
      '500mV', '6,3V', '1e2V', '5.V', '1e3V', 'V', '9'.repeat(400) + 'V',
      '9'.repeat(308) + 'kV', '0.' + '0'.repeat(400) + '1V']) {
      expect(parseVoltageValue(input), input).toBe(0)
    }
  })
})

describe('MLCC 封装码 fmtMlccSize', () => {
  it('metric/短码 → EIA', () => {
    expect(fmtMlccSize('1608')).toBe('0603')
    expect(fmtMlccSize('18')).toBe('0603')
    expect(fmtMlccSize('0603')).toBe('0603')
  })
})

describe('尺寸归一化 normalizeSize', () => {
  it('兼容 EIA / metric / mm 尺寸写法', () => {
    expect(normalizeSize('0603')).toBe('0603')
    expect(normalizeSize('3225 (1210)')).toBe('1210')
    expect(normalizeSize('2.5×2.0mm')).toBe('2520')
  })

  it('mm 尺寸与 metric 码归一为同一 token（同一物理尺寸不因写法不同而失配）', () => {
    // metric 码 → EIA
    expect(normalizeSize('3225')).toBe('1210')
    expect(normalizeSize('1608')).toBe('0603')
    // mm 尺寸 → 与 metric 码同口径（含 0.5 / 0.8 这类需补零的维度）
    expect(normalizeSize('3.2×2.5mm')).toBe(normalizeSize('3225'))
    expect(normalizeSize('1.6×0.8mm')).toBe(normalizeSize('1608'))
    expect(normalizeSize('1.0×0.5mm')).toBe(normalizeSize('1005'))
  })
})
