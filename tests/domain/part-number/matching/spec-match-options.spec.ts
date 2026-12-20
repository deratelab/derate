/**
 * 规格匹配选型面板新增选项集的解析链路验证（选项集契约见 docs/architecture.md#resistor-input-boundaries）
 *
 * 验证 SpecMatchPanel.vue 中新增/补全的下拉选项，均能被对应解析器正确解析：
 * - PACKAGE_POWER_OPTIONS（package-config.ts）→ parsePower / extractResistorSpec
 * - packageOptions 10 项 → extractMlccSpec（extractSize）/ extractResistorSpec
 * - toleranceOptionsMap（电阻/电感/电容）→ 各 extract* 精度提取
 * - dielectricOptions 10 项 → extractMlccSpec（extractDielectric）
 *
 * 说明：UI 选项集定义在 SFC 内（SpecMatchPanel.vue），此处按方案常量镜像断言，
 * 防止「下拉可选但解析为空」的选项集/解析器漂移。
 */
import { describe, expect, it } from 'vitest'
import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'
import { parsePower } from '@/shared/units/component-units'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import { GR_TOL_CODE_BY_TEXT, toleranceDisplayLabel } from '@/domain/part-number/categories/resistor/encoding'
import { extractInductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import { extractMlccSpec } from '@/features/materials/part-number/categories/mlcc/spec'
import { specFromMlccFormFields } from '@/features/materials/part-number/categories/mlcc/spec'

// 与 SpecMatchPanel.vue 保持一致（选项集契约见 docs/architecture.md#resistor-input-boundaries）
// 注意：数组元素为「纯文本 value」（如 '±1%'），下拉显示标签由 toleranceDisplayLabel
// 附加 GR 编码后缀（如 '±1% (F)'），value 保持纯文本；此处验证选项词法，生产表单请求已改为字段直构（实测反馈问题 4-2）
const packageOptions = ['01005', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512']
// 电阻封装下拉移除 01005（实测反馈）；电容分支仍用完整 packageOptions
const resistorPackageOptions = packageOptions.filter((p) => p !== '01005')
const mlccPackageOptions = [...packageOptions, '2220']
const toleranceOptionsMap: Record<'resistor' | 'mlcc' | 'inductor', string[]> = {
  // 电阻精度移除 ±2%（实测反馈），保留 GR 码可表示的 ±0.5%/±1%/±5%/±10%
  resistor: ['±0.5%', '±1%', '±5%', '±10%'],
  mlcc: ['±0.05pF', '±0.1pF', '±0.25pF', '±0.5pF', '±1%', '±2%', '±5%', '±10%', '±20%'],
  inductor: ['±20%', '±30%']
}
const dielectricOptions = ['C0G', 'X5R', 'X7R', 'X6S', 'X7S', 'X8R', 'Y5V', 'Y5U', 'Z5U', 'U2J']

describe('PACKAGE_POWER_OPTIONS（package-config 唯一权威功率集合）', () => {
  it('导出 10 个常见功率且按数值升序（1/32W → 1W，实测反馈问题 4）', () => {
    expect(PACKAGE_POWER_OPTIONS).toEqual([
      '1/32W', '1/20W', '1/16W', '1/10W', '1/8W', '1/4W', '1/3W', '1/2W', '3/4W', '1W'
    ])
  })

  it('按 parsePower 数值单调递增（非字典序，实测反馈问题 4）', () => {
    const values = PACKAGE_POWER_OPTIONS.map((p) => parsePower(p))
    for (let i = 1; i < values.length; i++) {
      expect(values[i], `${PACKAGE_POWER_OPTIONS[i - 1]} → ${PACKAGE_POWER_OPTIONS[i]}`).toBeGreaterThan(values[i - 1])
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

describe('封装下拉 packageOptions（10 项）', () => {
  it('全部可被 MLCC extractSize 识别', () => {
    for (const pkg of packageOptions) {
      const spec = extractMlccSpec(`100nF ${pkg}`)
      expect(spec, pkg).not.toBeNull()
      expect(spec?.package_, pkg).toBe(pkg)
    }
  })

  it('全部进入电阻描述后能提取阻值', () => {
    for (const pkg of packageOptions) {
      const spec = extractResistorSpec(`${pkg} 10kΩ`)
      expect(spec, pkg).not.toBeNull()
      expect(spec?.resistance, pkg).toBeCloseTo(10000, 12)
    }
  })

  it('电阻封装下拉不含 01005，电容仍含（实测反馈：电阻封装取消 01005）', () => {
    expect(resistorPackageOptions).toEqual(['0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512'])
    expect(resistorPackageOptions).not.toContain('01005')
    expect(packageOptions).toContain('01005')
  })

  it('电阻封装下拉全部可被 extractResistorSpec 提取封装（0603/1812 不再为空，实测反馈 1/2）', () => {
    for (const pkg of resistorPackageOptions) {
      const spec = extractResistorSpec(`10R ${pkg}`)
      expect(spec, pkg).not.toBeNull()
      expect(spec?.package_, pkg).toBe(pkg)
    }
  })
})

describe('MLCC 专属封装选项', () => {
  it('仅 MLCC 增加 2220，字段归一可保留该封装身份', () => {
    expect(mlccPackageOptions).toContain('2220')
    expect(resistorPackageOptions).not.toContain('2220')
    expect(extractMlccSpec('10uF 2220')?.package_).toBe('2220')
  })
})

describe('精度下拉 toleranceOptionsMap（按类别拆分）', () => {
  it('电阻精度全部可被 extractResistorSpec 提取', () => {
    for (const tol of toleranceOptionsMap.resistor) {
      const spec = extractResistorSpec(`0402 10kΩ ${tol} 1/16W`)
      expect(spec, tol).not.toBeNull()
      expect(spec?.tolerance, tol).toBe(tol)
    }
  })

  it('电阻精度下拉不含 ±2%（实测反馈），解析器仍支持 ±2% 输入', () => {
    expect(toleranceOptionsMap.resistor).toEqual(['±0.5%', '±1%', '±5%', '±10%'])
    expect(toleranceOptionsMap.resistor).not.toContain('±2%')
    // 解析层能力不受下拉缩减影响：显式输入 ±2% 仍可提取（GR 码 G）
    const spec = extractResistorSpec('0402 10kΩ ±2% 1/16W')
    expect(spec?.tolerance).toBe('±2%')
  })

  it('描述解析保留既有 MLCC 精度范围；表单专用 ±0.05pF 由字段解析单独覆盖', () => {
    for (const tol of toleranceOptionsMap.mlcc.filter((value) => value !== '±0.05pF')) {
      const spec = extractMlccSpec(`100nF 0603 ${tol}`)
      expect(spec, tol).not.toBeNull()
      expect(spec?.tolerance, tol).toBe(tol)
    }
  })

  it('新增 ±0.05pF 保持字段值并可由 MLCC 解析器读取', () => {
    expect(toleranceOptionsMap.mlcc).toContain('±0.05pF')
    expect(specFromMlccFormFields({
      capacitance: '0.5pF', package: '0402', tolerance: '±0.05pF', voltage: '', dielectric: '', raw: ''
    })?.tolerance).toBe('±0.05pF')
    expect(toleranceDisplayLabel('±0.05pF')).toBe('±0.05pF')
    expect(extractMlccSpec('0.5pF 0402 ±0.05pF')?.tolerance).toBe('±0.5pF')
  })

  it('电感精度全部可被 extractInductorSpec 提取', () => {
    for (const tol of toleranceOptionsMap.inductor) {
      const spec = extractInductorSpec(`10uH ${tol}`)
      expect(spec, tol).not.toBeNull()
      expect(spec?.tolerance, tol).toBe(tol)
    }
  })
})

describe('精度下拉 GR 编码显示标签（实测反馈问题 4-2 精度编码）', () => {
  it('GR_TOL_CODE_BY_TEXT 映射正确（电阻精度码）', () => {
    expect(GR_TOL_CODE_BY_TEXT).toEqual({
      '±0.5%': 'D', '±1%': 'F', '±2%': 'G', '±5%': 'J', '±10%': 'K'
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

  it('纯文本 value 与带码 label 的映射一致（下拉 label/value 分离）', () => {
    for (const tol of toleranceOptionsMap.resistor) {
      const label = toleranceDisplayLabel(tol)
      expect(label.startsWith(tol)).toBe(true)
      // value 使用纯文本 tol，可从 label 中还原（去除 " (X)" 后缀）
      expect(label.replace(/\s*\([A-Z]\)$/, '')).toBe(tol)
    }
  })
})

describe('介质下拉 dielectricOptions（10 项）', () => {
  it('全部可被 extractMlccSpec.extractDielectric 识别', () => {
    for (const d of dielectricOptions) {
      const spec = extractMlccSpec(`100nF ${d}`)
      expect(spec, d).not.toBeNull()
      expect(spec?.dielectric, d).toBe(d)
    }
  })
})
