/** Independent parser contracts; real form option submission belongs to CategorySelectionPanel.spec.ts. */
import { describe, expect, it } from 'vitest'
import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'
import { parsePower } from '@/shared/units/component-units'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import {
  GR_TOL_CODE_BY_TEXT,
  toleranceDisplayLabel
} from '@/domain/part-number/categories/resistor/encoding'
import { extractInductorSpec } from '@/domain/part-number/categories/inductor/spec'
import { extractMlccSpec } from '@/domain/part-number/categories/mlcc/spec'
import { specFromMlccFormFields } from '@/domain/part-number/categories/mlcc/spec'

describe('PACKAGE_POWER_OPTIONS（package-config 唯一权威功率集合）', () => {
  it('导出 10 个常见功率且按数值升序（1/32W → 1W，实测反馈问题 4）', () => {
    expect(PACKAGE_POWER_OPTIONS).toEqual([
      '1/32W',
      '1/20W',
      '1/16W',
      '1/10W',
      '1/8W',
      '1/4W',
      '1/3W',
      '1/2W',
      '3/4W',
      '1W'
    ])
  })

  it('按 parsePower 数值单调递增（非字典序，实测反馈问题 4）', () => {
    const values = PACKAGE_POWER_OPTIONS.map((p) => parsePower(p))
    for (let i = 1; i < values.length; i++) {
      expect(
        values[i],
        `${PACKAGE_POWER_OPTIONS[i - 1]} → ${PACKAGE_POWER_OPTIONS[i]}`
      ).toBeGreaterThan(values[i - 1])
    }
  })

  it('每项均可被 parsePower 解析为 W（>0）', () => {
    for (const p of PACKAGE_POWER_OPTIONS) {
      expect(parsePower(p), p).toBeGreaterThan(0)
    }
  })

  it('每项进入电阻描述后功率均被提取', () => {
    for (const p of PACKAGE_POWER_OPTIONS) {
      const spec = extractResistorSpec(`0402 10kΩ ±1% ${p}`)
      expect(spec, p).not.toBeNull()
      expect(spec?.power, p).toBeCloseTo(parsePower(p), 12)
    }
  })
})

describe('independent description and field behavior', () => {
  it('recognizes EIA MLCC 1808 and 2220 and preserves 01005', () => {
    expect(extractMlccSpec('100nF 1808')?.package_).toBe('1808')
    expect(extractMlccSpec('10uF 2220')?.package_).toBe('2220')
    expect(extractMlccSpec('100nF 01005')?.package_).toBe('01005')
  })
  it('extracts resistor 0603 and 1812 without altering value recognition', () => {
    expect(extractResistorSpec('10R 0603')).toMatchObject({ package_: '0603', resistance: 10 })
    expect(extractResistorSpec('10kΩ 1812')).toMatchObject({ package_: '1812', resistance: 10000 })
  })
  it('retains explicit ±2% resistor tolerance even though the form omits it', () => {
    expect(extractResistorSpec('0402 10kΩ ±2% 1/16W')?.tolerance).toBe('±2%')
  })
  it('keeps distinct form and legacy description behavior for ±0.05pF', () => {
    expect(
      specFromMlccFormFields({
        capacitance: '0.5pF',
        package: '0402',
        tolerance: '±0.05pF',
        voltage: '',
        dielectric: '',
        raw: ''
      })?.tolerance
    ).toBe('±0.05pF')
    expect(toleranceDisplayLabel('±0.05pF')).toBe('±0.05pF')
    expect(extractMlccSpec('0.5pF 0402 ±0.05pF')?.tolerance).toBe('±0.5pF')
  })
  it('recognizes independent description tolerances and dielectric', () => {
    expect(extractMlccSpec('100nF X7R ±10%')).toMatchObject({
      dielectric: 'X7R',
      tolerance: '±10%'
    })
    expect(extractInductorSpec('10uH ±30%')?.tolerance).toBe('±30%')
  })
})

describe('精度下拉 GR 编码显示标签（实测反馈问题 4-2 精度编码）', () => {
  it('GR_TOL_CODE_BY_TEXT 映射正确（电阻精度码）', () => {
    expect(GR_TOL_CODE_BY_TEXT).toEqual({
      '±0.5%': 'D',
      '±1%': 'F',
      '±2%': 'G',
      '±5%': 'J',
      '±10%': 'K'
    })
  })

  it('toleranceDisplayLabel 电阻精度带编码后缀，value 仍为纯文本', () => {
    expect(toleranceDisplayLabel('±0.5%')).toBe('±0.5% (D)')
    expect(toleranceDisplayLabel('±1%')).toBe('±1% (F)')
    expect(toleranceDisplayLabel('±2%')).toBe('±2% (G)')
    expect(toleranceDisplayLabel('±5%')).toBe('±5% (J)')
    expect(toleranceDisplayLabel('±10%')).toBe('±10% (K)')
  })

  it('无 GR 码的精度原样返回（MLCC pF 类 / ±20% / 电感 ±20%、±30%）', () => {
    expect(toleranceDisplayLabel('±0.1pF')).toBe('±0.1pF')
    expect(toleranceDisplayLabel('±0.25pF')).toBe('±0.25pF')
    expect(toleranceDisplayLabel('±20%')).toBe('±20%')
    expect(toleranceDisplayLabel('±30%')).toBe('±30%')
  })
})

// Representative independent description strings retain pre-existing grammar;
// these are not the source of the UI option list.
it('retains existing resistor size/value and tolerance description grammar', () => {
  for (const [text, size, value] of [
    ['0201 10kΩ', '0201', 10000],
    ['0402 10kΩ', '0402', 10000],
    ['0603 10kΩ', '0603', 10000],
    ['0805 10kΩ', '0805', 10000],
    ['1206 10kΩ', '1206', 10000],
    ['1210 10kΩ', '1210', 10000],
    ['1812 10kΩ', '1812', 10000],
    ['2010 10kΩ', '2010', 10000],
    ['2512 10kΩ', '2512', 10000]
  ] as const)
    expect(extractResistorSpec(text)).toMatchObject({ package_: size, resistance: value })
  expect(extractResistorSpec('01005 10kΩ')?.resistance).toBe(10000)
  for (const [text, tolerance] of [
    ['0402 10kΩ ±0.5% 1/16W', '±0.5%'],
    ['0402 10kΩ ±1% 1/16W', '±1%'],
    ['0402 10kΩ ±5% 1/16W', '±5%'],
    ['0402 10kΩ ±10% 1/16W', '±10%']
  ])
    expect(extractResistorSpec(text)?.tolerance).toBe(tolerance)
})
it('retains existing MLCC dielectric and tolerance description grammar', () => {
  for (const [text, dielectric] of [
    ['100nF C0G', 'C0G'],
    ['100nF X5R', 'X5R'],
    ['100nF X7R', 'X7R'],
    ['100nF X6S', 'X6S'],
    ['100nF X7S', 'X7S'],
    ['100nF X8R', 'X8R'],
    ['100nF Y5V', 'Y5V'],
    ['100nF Y5U', 'Y5U'],
    ['100nF Z5U', 'Z5U'],
    ['100nF U2J', 'U2J']
  ])
    expect(extractMlccSpec(text)?.dielectric).toBe(dielectric)
  for (const [text, tolerance] of [
    ['100nF 0603 ±0.1pF', '±0.1pF'],
    ['100nF 0603 ±0.25pF', '±0.25pF'],
    ['100nF 0603 ±0.5pF', '±0.5pF'],
    ['100nF 0603 ±1%', '±1%'],
    ['100nF 0603 ±2%', '±2%'],
    ['100nF 0603 ±5%', '±5%'],
    ['100nF 0603 ±10%', '±10%'],
    ['100nF 0603 ±20%', '±20%']
  ])
    expect(extractMlccSpec(text)?.tolerance).toBe(tolerance)
  expect(extractInductorSpec('10uH ±20%')?.tolerance).toBe('±20%')
})
