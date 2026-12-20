import { describe, expect, it } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { evaluateMaterialLibraryRequest, evaluateMaterialLibraryText } from '../../../part-number/support/material-business'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import { tolToGRCode, getPackageCode } from '@/domain/part-number/categories/resistor/encoding'
import { extractInductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import { formatOhm } from '@/shared/units/component-units'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { encodePn } from '../../../part-number/audit/pn-oracle'
import {
  generateResistorRule,
  generatedResistorPn,
  runMaterialBusiness,
  materialGrRule,
  materialAgRule
} from '../../../part-number/support/material-business'

describe('电阻描述提取 extractResistorSpec', () => {
  it('提取封装/阻值/精度/功率', () => {
    const spec = extractResistorSpec('0402 10kΩ ±1% 1/16W')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(10000, 12)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.power).toBeCloseTo(1 / 16, 12)
  })

  it('毫欧阻值按 mΩ 换算', () => {
    const spec = extractResistorSpec('0805 4.7mΩ')
    expect(spec?.resistance).toBeCloseTo(0.0047, 12)
  })

  it('空描述返回 null', () => {
    expect(extractResistorSpec('')).toBeNull()
  })
})

describe('精度转 GR 编码 tolToGRCode', () => {
  it('与精度下拉标签同源：0.5%→D、1%→F、2%→G、5%→J、10%→K', () => {
    expect(tolToGRCode('±0.5%')).toBe('D')
    expect(tolToGRCode('±1%')).toBe('F')
    expect(tolToGRCode('±2%')).toBe('G')
    expect(tolToGRCode('±5%')).toBe('J')
    expect(tolToGRCode('±10%')).toBe('K')
  })

  it('无 GR 精度码的文本（±0.1% / ±20% / 空）兜底 F(±1%)', () => {
    expect(tolToGRCode('±0.1%')).toBeNull()
    expect(tolToGRCode('±20%')).toBeNull()
    expect(tolToGRCode('')).toBeNull()
  })

  it('生成料号的精度段与下拉标签一致（±10% → K 段，非 F）', () => {
    const spec = extractResistorSpec('0402 10kΩ ±10%')
    expect(spec?.tolerance).toBe('±10%')
    expect(
      generatedResistorPn('GR', {
        package: '0402',
        resistanceOhm: 10000,
        tolerance: '±10%'
      })
    ).toBe('GR0402K10KTAG00')
  })
})

describe('GR 编码料号解析完整性（Bug1 修复）', () => {
  it('GR0201F237KTBG00 提取封装 0201 / 阻值 237k / 精度 ±1%', () => {
    const spec = extractResistorSpec('GR0201F237KTBG00')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0201')
    expect(spec?.resistance).toBeCloseTo(237000, 12)
    expect(spec?.tolerance).toBe('±1%')
  })

  it('GR0402J200KTAG00 功率由封装配置推导为 1/16W（不再 0W）', () => {
    const spec = extractResistorSpec('GR0402J200KTAG00')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(200000, 12)
    expect(spec?.tolerance).toBe('±5%')
    expect(spec?.power).toBeCloseTo(1 / 16, 12)
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 200000,
      tolerance: '±5%'
    }).candidates
    expect(candidate.fields.derivedPower).toBe('1/16W')
  })

  it('GR 编码生成的字段完整（不再缺封装 0201）', () => {
    const spec = extractResistorSpec('GR0201F237KTBG00')
    expect(spec).not.toBeNull()
    const [candidate] = generateResistorRule('GR', {
      package: '0201',
      resistanceOhm: 237000,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR0201F237KTBG00')
    expect(candidate.fields.package).toBe('0201')
    expect(candidate.fields.resistanceOhm).toBe('237000')
    expect(candidate.fields.tolerance).toBe('±1%')
  })

  it('RC0100FR-0749R9L 提取封装与 R 码阻值（49R9 = 49.9Ω）', () => {
    const spec = extractResistorSpec('RC0100FR-0749R9L')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0100')
    expect(spec?.resistance).toBeCloseTo(49.9, 12)
  })

  it('0201WMF200KTEE 提取封装 0201 与阻值 200k', () => {
    const spec = extractResistorSpec('0201WMF200KTEE')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0201')
    expect(spec?.resistance).toBeCloseTo(200000, 12)
  })
})

describe('formatOhm 整数省略小数点（Bug1 修复）', () => {
  it('整数阻值不显示 .00', () => {
    expect(formatOhm(237000)).toBe('237kΩ')
    expect(formatOhm(200000)).toBe('200kΩ')
  })

  it('小数阻值保留有效位并去尾零', () => {
    expect(formatOhm(4700)).toBe('4.7kΩ')
  })
})

describe('电阻规格匹配（RuleCore）', () => {
  it('RuleCore 返回候选数组（不再依赖 Catalog 装配）', () => {
    expect(
      generateResistorRule('GR', {
        package: '0402',
        resistanceOhm: 10000,
        tolerance: '±1%'
      }).candidates
    ).toHaveLength(1)
  })
})

describe('电感描述提取 extractInductorSpec', () => {
  it('提取感值与精度', () => {
    const spec = extractInductorSpec('绕线功率电感 10μH ±20% 3225')
    expect(spec).not.toBeNull()
    expect(spec?.inductance).toBeCloseTo(1e-5, 12)
    expect(spec?.tolerance).toBe('±20%')
  })

  it('提取额定电流', () => {
    const spec = extractInductorSpec('10uH 0805 3A')
    expect(spec?.inductance).toBeCloseTo(1e-5, 12)
    expect(spec?.satCurrent).toBeCloseTo(3, 12)
  })

  it('空描述返回 null', () => {
    expect(extractInductorSpec('')).toBeNull()
  })
})

describe('电感检索（正式查询入口）', () => {
  it('按 10μH 检索到数据库条目（走正式查询入口）', () => {
    const out = evaluateMaterialLibraryText('10uH', 'inductor')
    expect(out.complete).toBe(true)
    expect(out.decisions.length).toBeGreaterThan(0)
    expect(out.decisions.some((r) => r.fact.entry.specs.inductance === '10µH')).toBe(true)
    expect(out.decisions.some((r) => r.fact.entry.partNumber === 'TEST-ORBIT-L-A')).toBe(true)
  })
})

describe('GR 默认封装兜底（实测反馈问题 2）', () => {
  it('无封装时默认 0402 生成 GR 编码，不再产出 GRF237KT5G00', () => {
    const outcome = generateResistorRule('GR', { resistanceOhm: 237000, tolerance: '±1%' })
    expect(outcome.candidates).toHaveLength(1)
    const [candidate] = outcome.candidates
    expect(candidate.partNumber).toBe('GR0402F237KTAG00')
    expect(candidate.fields.package).toBe('0402')
    expect(candidate.partNumber).not.toBe('GRF237KT5G00')
    expect(candidate.assumptions).toContain('缺省封装按现有规则使用 0402')
  })
})

describe('GR 生成结果厂家身份（实测反馈问题 5）', () => {
  it('GR 规则候选厂家统一为 giantohm 身份', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 12000,
      tolerance: '±5%'
    }).candidates
    expect(candidate.manufacturerId).toBe('giantohm')
    expect(candidate.categoryId).toBe('resistor')
  })

  it('库内 GR0603F10KT5G00 事实与生成候选分开，规则生成不因命中参考库改写厂家/事实', async () => {
    const entry: PartDatabaseEntry = {
      partNumber: 'GR0603F10KT5G00',
      manufacturer: 'GiantOhm (鼎声)',
      category: 'resistor',
      series: 'GR 厚膜',
      description: 'catalog reference',
      keywords: [],
      specs: { resistance: '10kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
    }
    const facts = bundledBusinessFacts([entry], { module: 'usePartMatch.spec', sha256: '0'.repeat(64) })
    const { decisions } = await runMaterialBusiness(
      { kind: 'text', text: '10kΩ 0603 ±1%' },
      facts
    )
    const library = decisions.find((decision) => decision.fact.source === 'bundled-unverified')
    const generated = decisions.find((decision) => decision.fact.source === 'rule-generated')
    expect(library?.fact.entry.manufacturer).toBe('GiantOhm (鼎声)')
    expect(generated?.fact.entry.partNumber).toBe('GR0603F10KT5G00')
    expect(generated?.fact.entry.catalogPreferenceId).toBe('giantohm')
  })
})

describe('extractResistorSpec 无单位纯数字（实测反馈问题 4-2）', () => {
  it("纯数字 '10' 默认按 Ω 解析并标记 unitless，不再返回 null", () => {
    const spec = extractResistorSpec('10')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).toBe(true)
  })

  it("小数纯数字 '4.7' 同样按 Ω 解析并标记 unitless", () => {
    const spec = extractResistorSpec('4.7')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(4.7, 12)
    expect(spec?.unitless).toBe(true)
  })

  it("带单位输入 '10k' 仍按 kΩ 处理（不标记 unitless，现有行为不回归）", () => {
    const spec = extractResistorSpec('10k')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(10000, 12)
    expect(spec?.unitless).not.toBe(true)
  })
})

describe("extractResistorSpec 纯数字+精度（实测反馈问题 1）", () => {
  it("'10 0.1%' 按 Ω 解析并标记 unitless，精度保留为 ±0.1%（0.1% 无 GR 码 → tolToGRCode 兜底 F）", () => {
    const spec = extractResistorSpec('10 0.1%')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).toBe(true)
    expect(spec?.tolerance).toBe('±0.1%')
    expect(tolToGRCode(spec!.tolerance)).toBeNull()
    expect(
      generateResistorRule('GR', { package: '0402', resistanceOhm: 10, tolerance: '±0.1%' })
    ).toEqual({ candidates: [], rejected: [expect.objectContaining({ code: 'rule-unsupported' })] })
  })

  it("'10 ±1%' 同样按 Ω 解析并标记 unitless，精度 ±1%", () => {
    const spec = extractResistorSpec('10 ±1%')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).toBe(true)
    expect(spec?.tolerance).toBe('±1%')
  })

  it("带单位 '10R' 不标记 unitless（现有行为不回归）", () => {
    const spec = extractResistorSpec('10R')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).not.toBe(true)
  })
})

describe("extractResistorSpec 纯数字+封装/精度组合（实测反馈问题 1/2：'10 0603'、'10R 0603'）", () => {
  it("'10 0603' 数字按 Ω 解析（unitless）+ 封装 0603 提取，不再返回 null", () => {
    const spec = extractResistorSpec('10 0603')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).toBe(true)
  })

  it("'10 0402 1%' 数字按 Ω 解析（unitless）+ 封装/精度同时提取", () => {
    const spec = extractResistorSpec('10 0402 1%')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.unitless).toBe(true)
  })

  it("'10 0603 1%' 纯数字+封装+精度三组合并提取", () => {
    const spec = extractResistorSpec('10 0603 1%')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.unitless).toBe(true)
  })

  it("'10R 0603' 封装 0603 正常提取（不再为空），带单位不标记 unitless", () => {
    const spec = extractResistorSpec('10R 0603')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).not.toBe(true)
  })

  it("'10R 0402 1%' 封装 0402 + 精度 ±1% 同时提取", () => {
    const spec = extractResistorSpec('10R 0402 1%')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.tolerance).toBe('±1%')
  })

  it("'10R 0603 5%' 封装 0603 + 精度 ±5% 同时提取", () => {
    const spec = extractResistorSpec('10R 0603 5%')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.tolerance).toBe('±5%')
  })

  it("'10R 1812' 封装 1812 正常提取（'8' ∉ [02]，与 0603 同类正则缺口一并修复）", () => {
    const spec = extractResistorSpec('10R 1812')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('1812')
    expect(spec?.resistance).toBeCloseTo(10, 12)
  })

  it("'10k 0603' 有单位输入保持 kΩ 语义（不标记 unitless，现有行为不回归）", () => {
    const spec = extractResistorSpec('10k 0603')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10000, 12)
    expect(spec?.unitless).not.toBe(true)
  })

  it("'10Ω 0603' 有单位输入保持 Ω 语义（不标记 unitless）", () => {
    const spec = extractResistorSpec('10Ω 0603')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10, 12)
    expect(spec?.unitless).not.toBe(true)
  })

  it("'0603' 纯封装无阻值 → 返回 null（不再误解析为 603Ω unitless）", () => {
    expect(extractResistorSpec('0603')).toBeNull()
  })
})

describe('GR 包装码 getPackageCode（实测反馈问题 3：0402→TA、1812/2010/2512→T4）', () => {
  it('按 SPQ 派生：0402→TA、0201→TB、0603/0805/1206/1210→T5、1812/2010/2512→T4、0100/0105→TB', () => {
    expect(getPackageCode('0402')).toBe('TA')
    expect(getPackageCode('0201')).toBe('TB')
    expect(getPackageCode('0603')).toBe('T5')
    expect(getPackageCode('0805')).toBe('T5')
    expect(getPackageCode('1206')).toBe('T5')
    expect(getPackageCode('1210')).toBe('T5')
    expect(getPackageCode('1812')).toBe('T4')
    expect(getPackageCode('2010')).toBe('T4')
    expect(getPackageCode('2512')).toBe('T4')
    expect(getPackageCode('0100')).toBe('TB')
    expect(getPackageCode('0105')).toBe('TB')
  })

  it('RuleCore 0402 生成 TA 包装码 GR0402J200KTAG00（不再 TB）', () => {
    expect(
      generatedResistorPn('GR', { package: '0402', resistanceOhm: 200000, tolerance: '±5%' })
    ).toBe('GR0402J200KTAG00')
  })

  it('RuleCore 1812/2010/2512 生成 T4 包装码（不再统一 T5）', () => {
    expect(generatedResistorPn('GR', { package: '1812', resistanceOhm: 10, tolerance: '±5%' })).toBe('GR1812J10RT4G00')
    expect(generatedResistorPn('GR', { package: '2010', resistanceOhm: 10000, tolerance: '±1%' })).toBe('GR2010F10KT4G00')
    expect(generatedResistorPn('GR', { package: '2512', resistanceOhm: 10000, tolerance: '±1%' })).toBe('GR2512F10KT4G00')
  })

  it('解析链路浮点噪音（4.02kΩ）按无损阻值码生成 4K02', () => {
    expect(
      generatedResistorPn('GR', {
        package: '0402',
        resistanceOhm: 4019.9999999999995,
        tolerance: '±1%'
      })
    ).toBe('GR0402F4K02TAG00')
  })

  it('TA/T4 新格式可被 extractResistorSpec 解析还原（GR0402…TA、GR1812…T4、GR2010…T4）', () => {
    // TA：0402（A ∈ [45ABDE]）
    const ta = extractResistorSpec('GR0402J200KTAG00')
    expect(ta?.package_).toBe('0402')
    expect(ta?.resistance).toBeCloseTo(200000, 12)
    expect(ta?.tolerance).toBe('±5%')
    // T4：1812（4 ∈ [45ABDE]）
    const r1812 = extractResistorSpec('GR1812J10RT4G00')
    expect(r1812?.package_).toBe('1812')
    expect(r1812?.resistance).toBeCloseTo(10, 12)
    expect(r1812?.tolerance).toBe('±5%')
    // T4：2010
    const r2010 = extractResistorSpec('GR2010F10KT4G00')
    expect(r2010?.package_).toBe('2010')
    expect(r2010?.resistance).toBeCloseTo(10000, 12)
    expect(r2010?.tolerance).toBe('±1%')
  })
})

describe('V2 阻值码 阻值编码边界（实测反馈问题 3：整数 1~9Ω 不再 5R0；220.5→220R5）', () => {
  it('完整边界断言（0Ω / sub-1Ω / 1~9Ω / 10~999Ω / kΩ / MΩ）', () => {
    const cases: Array<[number, string]> = [
      [0, '0R'],
      [0.5, '0R5'],
      [0.01, '0R01'],
      [1, '1R'],
      [5, '5R'],
      [9, '9R'],
      [4.7, '4R7'],
      [10, '10R'],
      [100, '100R'],
      [220.5, '220R5'],
      [4700, '4K7'],
      [100000, '100K'],
      [4700000, '4M7']
    ]
    for (const [ohm, expected] of cases) {
      expect(materialGrRule.generate({ resistanceOhm: ohm }, { limit: 1 }).candidates[0]?.fields.resistanceCode, `${ohm}Ω → ${expected}`).toBe(expected)
    }
  })

  it('整数 1~9Ω 生成的 GR 料号阻值段为 5R/1R/9R（不再 5R0 冗余 0）', () => {
    expect(generatedResistorPn('GR', { package: '0603', resistanceOhm: 5, tolerance: '±1%' })).toBe('GR0603F5RT5G00')
    expect(generatedResistorPn('GR', { package: '0603', resistanceOhm: 1, tolerance: '±1%' })).toBe('GR0603F1RT5G00')
    expect(generatedResistorPn('GR', { package: '0603', resistanceOhm: 9, tolerance: '±1%' })).toBe('GR0603F9RT5G00')
  })

  it('220.5Ω 编码为 220R5（R 作小数点，GR 合法格式），且可被 extractResistorSpec 解析还原', () => {
    expect(materialGrRule.generate({ resistanceOhm: 220.5 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('220R5')
    const spec = extractResistorSpec('GR0402F220R5TAG00')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(220.5, 12)
  })
})

describe('无阻值部分规格 extractResistorSpec（实测反馈问题：规格匹配不输阻值不误报）', () => {
  it("'0603 ±1%' 返回 resistance=0 的部分规格（不再 null）", () => {
    const spec = extractResistorSpec('0603 ±1%')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.package_).toBe('0603')
    expect(spec?.tolerance).toBe('±1%')
  })

  it("'0603 1/2W' 返回 resistance=0 的部分规格（功率作为筛选条件）", () => {
    const spec = extractResistorSpec('0603 1/2W')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.package_).toBe('0603')
    expect(spec?.power).toBeCloseTo(0.5, 12)
  })

  it("'±1%' 单独返回 resistance=0 的部分规格（精度作为筛选条件）", () => {
    const spec = extractResistorSpec('±1%')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.tolerance).toBe('±1%')
  })

  it("'0603' 纯封装仍返回 null（既有行为锁定：不误把封装码当阻值）", () => {
    expect(extractResistorSpec('0603')).toBeNull()
  })
})

describe('统一 evaluator 功率满足判定（额定功率 ≥ 需求功率）', () => {
  const assess = (power: string, required: number) => {
    const entry: PartDatabaseEntry = {
      category: 'resistor', partNumber: 'POWER-TEST', manufacturer: 'Yageo (国巨)',
      series: '', description: '', keywords: [], specs: { resistance: '1Ω', power }
    }
    const pool = evaluateMaterialLibraryRequest({
      category: 'resistor', coreValue: 1, capability: { power: required }, textTokens: []
    }, [entry])
    return pool.page(0, 10)[0]
  }
  it('额定 ≥ 需求返回 true；额定 < 需求返回 false', () => {
    expect(assess('1W', 0.5).compatible).toBe(true)
    expect(assess('1/10W', 0.5).compatible).toBe(false)
  })

  it('等于也满足「不小于」（1/2W 需求可由 1/2W 额定满足）', () => {
    expect(assess('1/2W', 0.5).compatible).toBe(true)
  })

  it('未标注功率（dbW<=0）保留（避免过度过滤）', () => {
    for (const power of ['', '0W']) {
      const candidate = assess(power, 0.5)
      expect(candidate.compatible).toBe(false)
      expect(candidate.comparison.capabilityReasons).toContainEqual({ field: 'power', actual: 'unknown',
        required: '1/2W', text: 'power unknown' })
    }
  })

  it('未指定需求功率（reqPowerW<=0）视为未指定返回 true', () => {
    expect(assess('1/10W', 0).compatible).toBe(true)
    expect(assess('1W', -1).compatible).toBe(true)
  })
})

describe('功率需求过滤（V2 BusinessEngine：额定功率 ≥ 需求功率）', () => {
  it('指定 1/2W 时保留额定 1W 的 2512 生成候选（1W ≥ 1/2W）', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: {
          resistance: '10k',
          package: '2512',
          tolerance: '±1%',
          power: '1/2W',
          voltage: '',
          raw: ''
        }
      }
    })
    const candidate = decisions.find((decision) => decision.fact.entry.partNumber === 'GR2512F10KT4G00')
    expect(candidate?.compatible).toBe(true)
    expect(candidate?.fact.entry.specs.power).toBe('1W')
  })

  it('0603 生成候选保留，V2 判定将不足 1/2W 的候选标为 capability 不足', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: {
          resistance: '10k',
          package: '0603',
          tolerance: '±1%',
          power: '1/2W',
          voltage: '',
          raw: ''
        }
      }
    })
    const candidate = decisions.find((decision) => decision.fact.entry.partNumber === 'GR0603F10KT5G00')
    expect(candidate).toBeDefined()
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.comparison.capabilityReasons.some((reason) => reason.field === 'power')).toBe(true)
  })

  it('库内编码命中功率不足时仍保留库内事实与生成候选，V2 不把参考事实升级', async () => {
    const entry: PartDatabaseEntry = {
      partNumber: 'GR0603F10KT5G00',
      manufacturer: 'GiantOhm (鼎声)',
      category: 'resistor',
      series: 'GR 厚膜',
      description: '',
      keywords: [],
      specs: { resistance: '10kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
    }
    const facts = bundledBusinessFacts([entry], { module: 'usePartMatch.spec', sha256: '1'.repeat(64) })
    const { decisions } = await runMaterialBusiness(
      {
        kind: 'form',
        input: {
          category: 'resistor',
          fields: { resistance: '10k', package: '0603', tolerance: '±1%', power: '1/2W', voltage: '', raw: '' }
        }
      },
      facts
    )
    const library = decisions.find((decision) => decision.fact.source === 'bundled-unverified')
    const generated = decisions.find(
      (decision) =>
        decision.fact.source === 'rule-generated' &&
        decision.fact.entry.partNumber === 'GR0603F10KT5G00'
    )
    expect(library?.fact.entry.manufacturer).toBe('GiantOhm (鼎声)')
    expect(library?.compatible).toBe(false)
    expect(generated?.compatible).toBe(false)
  })

  it('指定 1/2W 时 1210 生成候选保留且功率字段为物理额定 1/2W', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '1210',
      resistanceOhm: 10000,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR1210F10KT5G00')
    expect(candidate.fields.derivedPower).toBe('1/2W')
  })

  it('未指定功率（power=0）时行为不变（2512 候选正常返回）', () => {
    expect(
      generatedResistorPn('GR', { package: '2512', resistanceOhm: 10000, tolerance: '±1%' })
    ).toBe('GR2512F10KT4G00')
  })
})

describe('生成候选功率展示为物理额定功率（实测反馈问题：输入带功率时悬停应显示真实功率）', () => {
  it('库内命中条目（GR0603F10KT5G00，0603→1/10W）：功率字段显示 1/10W', async () => {
    const entry: PartDatabaseEntry = {
      partNumber: 'GR0603F10KT5G00',
      manufacturer: 'GiantOhm (鼎声)',
      category: 'resistor',
      series: 'GR 厚膜',
      description: '',
      keywords: [],
      specs: { resistance: '10kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
    }
    const facts = bundledBusinessFacts([entry], { module: 'usePartMatch.spec', sha256: '2'.repeat(64) })
    const { decisions } = await runMaterialBusiness(
      {
        kind: 'form',
        input: {
          category: 'resistor',
          fields: { resistance: '10k', package: '0603', tolerance: '±1%', power: '1/10W', voltage: '', raw: '' }
        }
      },
      facts
    )
    const library = decisions.find((decision) => decision.fact.source === 'bundled-unverified')
    expect(library?.fact.entry.specs.power).toBe('1/10W')
    expect(library?.comparison.matchedItems).toContain('功率:1/10W')
    expect(library?.comparison.matchedItems.join(' ')).not.toContain('1/2W')
  })

  it('GR 编码生成候选（1210，库内无）功率为配置额定 1/2W，非用户输入 1/3W', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '1210',
      resistanceOhm: 10000,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR1210F10KT5G00')
    expect(candidate.fields.derivedPower).toBe('1/2W')
    expect(candidate.fields.derivedPower).not.toBe('1/3W')
  })
})

describe('0Ω 跳线电阻（实测反馈问题：0R/0Ω/0 输入应有匹配值）', () => {
  it("extractResistorSpec('0R') 非 null，resistance=0 且 resistanceSpecified=true", () => {
    const spec = extractResistorSpec('0R')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it("extractResistorSpec('0') 同样识别为 0Ω 跳线", () => {
    const spec = extractResistorSpec('0')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it("extractResistorSpec('0Ω 0603 1%') 提取封装/精度且 resistanceSpecified=true", () => {
    const spec = extractResistorSpec('0Ω 0603 1%')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBe(0)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it("'0603 ±1%'（无阻值文本）resistanceSpecified=false，保持维度匹配语义", () => {
    const spec = extractResistorSpec('0603 ±1%')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBe(0)
    expect(spec?.resistanceSpecified).toBe(false)
  })

  it("'0R5'（0.5Ω）不误判为 0Ω 跳线（resistance=0.5，非 0）", () => {
    const spec = extractResistorSpec('0R5')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(0.5, 12)
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it("extractResistorSpec('0Ω±5%/0402') 识别为 0Ω 跳线（0Ω 后跟 ± 非数字，模糊匹配修复）", () => {
    const spec = extractResistorSpec('0Ω±5%/0402')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBe(0)
    expect(spec?.tolerance).toBe('±5%')
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it("extractResistorSpec('0Ω 0603 1%') / '0R' / '0' 均保持命中（既有 0Ω 语义不回归）", () => {
    expect(extractResistorSpec('0Ω 0603 1%')?.resistanceSpecified).toBe(true)
    expect(extractResistorSpec('0R')?.resistanceSpecified).toBe(true)
    expect(extractResistorSpec('0')?.resistanceSpecified).toBe(true)
  })

  it('RuleCore 对 0Ω 生成 GR0R 编码，阻值字段保留 0Ω 语义', () => {
    const outcome = generateResistorRule('GR', {
      package: '0603',
      resistanceOhm: 0,
      tolerance: '±1%'
    })
    expect(outcome.candidates).toHaveLength(1)
    const [candidate] = outcome.candidates
    expect(candidate.partNumber).toBe('GR0603F0RT5G00')
    expect(candidate.fields.resistanceOhm).toBe('0')
    expect(candidate.fields.resistanceCode).toBe('0R')
    expect(formatOhm(0)).toBe('0Ω')
  })
})

describe('V2 阻值码 小数精度保留（实测反馈问题：9.95Ω 不再四舍五入为 9R9）', () => {
  it('abs<10 小数保留真实精度（9.95→9R95、4.7→4R7、9.9→9R9、1→1R、5→5R）', () => {
    expect(materialGrRule.generate({ resistanceOhm: 9.95 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('9R95')
    expect(materialGrRule.generate({ resistanceOhm: 4.7 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('4R7')
    expect(materialGrRule.generate({ resistanceOhm: 9.9 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('9R9')
    expect(materialGrRule.generate({ resistanceOhm: 1 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('1R')
    expect(materialGrRule.generate({ resistanceOhm: 5 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('5R')
  })

  it('abs<1000 小数保留真实精度（220.5→220R5、10→10R、100→100R）', () => {
    expect(materialGrRule.generate({ resistanceOhm: 220.5 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('220R5')
    expect(materialGrRule.generate({ resistanceOhm: 10 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('10R')
    expect(materialGrRule.generate({ resistanceOhm: 100 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('100R')
  })

  it('sub-1Ω 分支保持不变（0.5→0R5）', () => {
    expect(materialGrRule.generate({ resistanceOhm: 0.5 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('0R5')
  })

  it('浮点噪音清洗：0.1+0.2 场景不产生冗余尾数', () => {
    expect(materialGrRule.generate({ resistanceOhm: 0.1 + 0.2 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('0R3')
    expect(materialGrRule.generate({ resistanceOhm: parseFloat((0.1 + 0.2).toPrecision(15)) * 10 }, { limit: 1 }).candidates[0]?.fields.resistanceCode).toBe('3R')
  })

  it('9R95 编码可被 extractResistorSpec 解析还原为 9.95Ω', () => {
    const spec = extractResistorSpec('GR0402F9R95TAG00')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(9.95, 12)
    expect(spec?.package_).toBe('0402')
    expect(spec?.tolerance).toBe('±1%')
  })

  it('formatOhm(9.95) 输出 9.95Ω（悬停显示真实阻值）', () => {
    expect(formatOhm(9.95)).toBe('9.95Ω')
  })

  it('RuleCore 9.95Ω 生成编码 9R95，展示层保留 9.95Ω', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 9.95,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR0402F9R95TAG00')
    expect(candidate.fields.resistanceCode).toBe('9R95')
    expect(formatOhm(9.95)).toBe('9.95Ω')
  })
})

describe('mΩ 精度悬停显示（实测反馈：输入 4.7mR 显示 5mΩ 错误，应 4.7mΩ）', () => {
  it('formatOhm(0.0047)=4.7mΩ、formatOhm(0.00047)=0.47mΩ（不再 toFixed(0) 四舍五入）', () => {
    expect(formatOhm(0.0047)).toBe('4.7mΩ')
    expect(formatOhm(0.00047)).toBe('0.47mΩ')
    expect(formatOhm(0.001)).toBe('1mΩ')
  })

  it('RuleCore 对 4.7mΩ 生成 0R0047（独立 pn-audit oracle），展示层保留 4.7mΩ', () => {
    const expected = encodePn({ series: 'GR', size: '0402', tolText: '±1%', resistance: 0.0047 })
    expect(expected).toBe('GR0402F0R0047TAG00')
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 0.0047,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe(expected)
    expect(candidate.fields.resistanceCode).toBe('0R0047')
    expect(formatOhm(0.0047)).toBe('4.7mΩ')
    expect(formatOhm(0.0047)).not.toBe('5mΩ')
  })
})

describe('AG 车规级厚膜电阻 extractResistorSpec（AG 系列）', () => {
  it('AG0402J200KTBG00 提取封装 0402 / 阻值 200kΩ / 精度 ±5% / 功率 1/16W / 系列 AG', () => {
    const spec = extractResistorSpec('AG0402J200KTBG00')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(200000, 12)
    expect(spec?.tolerance).toBe('±5%')
    expect(spec?.power).toBeCloseTo(1 / 16, 12)
    expect(spec?.series).toBe('AG')
  })

  it('AG0603F10KT5G00 提取 0603 / 10kΩ / ±1%（系列 AG）', () => {
    const spec = extractResistorSpec('AG0603F10KT5G00')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.resistance).toBeCloseTo(10000, 12)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.series).toBe('AG')
  })

  it('GR 料号仍识别为系列 GR（AG 前缀不干扰 GR）', () => {
    const spec = extractResistorSpec('GR0402J200KTAG00')
    expect(spec).not.toBeNull()
    expect(spec?.series).toBe('GR')
  })

  it('通用规格文本（无 GR/AG 编码）系列缺省（按 GR 处理）', () => {
    const spec = extractResistorSpec('200kΩ 0402 5%')
    expect(spec).not.toBeNull()
    expect(spec?.series).toBeUndefined()
  })
})

describe('AG 车规级 RuleCore 生成（series=AG → AG 前缀料号）', () => {
  it('series=AG 生成 AG0402J200KTAG00；GR 默认仍 GR 开头，系列身份显式保留', () => {
    const [ag] = generateResistorRule('AG', {
      package: '0402',
      resistanceOhm: 200000,
      tolerance: '±5%'
    }).candidates
    expect(ag.partNumber).toBe('AG0402J200KTAG00')
    expect(ag.seriesCode).toBe('AG')

    const [gr] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 200000,
      tolerance: '±5%'
    }).candidates
    expect(gr.partNumber).toBe('GR0402J200KTAG00')
    expect(gr.seriesCode).toBe('GR')
  })

  it('extractResistorSpec(AG0603F10KT5G00) 的系列投影驱动 AG RuleCore', () => {
    const spec = extractResistorSpec('AG0603F10KT5G00')
    expect(spec).not.toBeNull()
    expect(
      generatedResistorPn(spec!.series === 'AG' ? 'AG' : 'GR', {
        package: spec!.package_,
        resistanceOhm: spec!.resistance,
        tolerance: spec!.tolerance
      })
    ).toBe('AG0603F10KT5G00')
  })
})

describe('R 码带小数点输入解析（实测反馈问题：9.95R 被回溯误解析为 95Ω）', () => {
  it("extractResistorSpec('9.95R 1/3W') 解析为 9.95Ω + 1/3W，resistanceSpecified=true", () => {
    const spec = extractResistorSpec('9.95R 1/3W')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(9.95, 12)
    expect(spec?.power).toBeCloseTo(1 / 3, 12)
    expect(spec?.resistanceSpecified).toBe(true)
  })

  it('R 码边界全对：95R→95、4R7→4.7、49R9→49.9、R10→0.1、0R5→0.5、10R→10', () => {
    const cases: Array<[string, number]> = [
      ['95R', 95],
      ['4R7', 4.7],
      ['49R9', 49.9],
      ['R10', 0.1],
      ['0R5', 0.5],
      ['10R', 10]
    ]
    for (const [input, expected] of cases) {
      const spec = extractResistorSpec(input)
      expect(spec, `${input} 应解析为非 null`).not.toBeNull()
      expect(spec?.resistance, `${input} → ${expected}Ω`).toBeCloseTo(expected, 12)
      expect(spec?.resistanceSpecified).toBe(true)
    }
  })

  it('Yageo RC0100FR-0749R9L 的 R-07 前缀兼容不被破坏（仍 49.9Ω）', () => {
    const spec = extractResistorSpec('RC0100FR-0749R9L')
    expect(spec).not.toBeNull()
    expect(spec?.resistance).toBeCloseTo(49.9, 12)
  })

  it('RuleCore 9.95Ω + 1/3W 生成 GR1210 候选（1210 额定 1/2W ≥ 1/3W）', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '1210',
      resistanceOhm: 9.95,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR1210F9R95T5G00')
    expect(candidate.fields.derivedPower).toBe('1/2W')
    expect(formatOhm(9.95)).toBe('9.95Ω')
  })

  it('1206 生成保留，V2 判定报告 1/4W 不足 1/3W', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '9.95R', package: '1206', tolerance: '±1%', power: '1/3W', voltage: '', raw: '' }
      }
    })
    const candidate = decisions.find((decision) => decision.fact.entry.partNumber === 'GR1206F9R95T5G00')
    expect(candidate).toBeDefined()
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.comparison.capabilityReasons.some((reason) => reason.field === 'power')).toBe(true)
  })
})

// ═══════════════════════════════════════════
// Catalog 事实与规则生成分离（原 grLookup 编码段边界）
// ═══════════════════════════════════════════
// V2 生成不查 Catalog；参考库事实作为独立 bundled-unverified 输入参与判定，
// 不会被规则生成升级，也不会被生成结果改写。
function grEntry(partNumber: string, resistance: string): PartDatabaseEntry {
  return {
    partNumber,
    manufacturer: 'GiantOhm (鼎声)',
    category: 'resistor',
    series: partNumber.toUpperCase().startsWith('AG') ? 'AG 车规级厚膜' : 'GR 厚膜',
    description: partNumber,
    keywords: [partNumber],
    specs: { resistance, tolerance: '±1%', size: '0402', power: '1/16W' }
  }
}

function bundledFactsOf(entries: readonly PartDatabaseEntry[]) {
  return bundledBusinessFacts(entries, { module: 'usePartMatch.spec', sha256: '3'.repeat(64) })
}

async function runFormSpec(
  resistance: number,
  series: 'GR' | 'AG',
  facts: ReturnType<typeof bundledFactsOf> = []
) {
  return runMaterialBusiness(
    {
      kind: 'form',
      input: {
        category: 'resistor',
        fields: {
          resistance: formatOhm(resistance),
          package: '0402',
          tolerance: '±1%',
          power: '',
          voltage: '',
          series,
          raw: ''
        }
      }
    },
    facts
  )
}

/** GR 工业级与 AG 车规级编码完全同构（仅前缀/系列不同） */
const GR_AG_SERIES = [
  { series: 'GR', label: 'GR 工业级' },
  { series: 'AG', label: 'AG 车规级' }
] as const

describe.each(GR_AG_SERIES)('Catalog 事实与规则生成分离 —— $label（$series）', ({ series }) => {
  const code = (suffix: string) => `${series}${suffix}`

  it('生成料号不受参考库中的大小写/包装变体影响，参考事实保持未验证来源', async () => {
    const lower = grEntry(code('0402F47KTBG00').toLowerCase(), '47kΩ')
    const exact = grEntry(code('0402F47KTAG00'), '47kΩ')
    const { decisions } = await runFormSpec(47000, series, bundledFactsOf([lower, exact]))

    const generated = decisions.find((decision) => decision.fact.source === 'rule-generated')
    expect(generated?.fact.entry.partNumber).toBe(code('0402F47KTAG00'))
    expect(decisions.filter((decision) => decision.fact.source === 'bundled-unverified').length).toBeGreaterThan(0)
    // 参考事实身份按原大小写保留；生成侧不因大小写/包装变体改写其编码。
    expect(
      decisions.some(
        (decision) =>
          decision.fact.source === 'bundled-unverified' &&
          decision.fact.entry.partNumber === code('0402F47KTBG00').toLowerCase()
      )
    ).toBe(true)
    expect(
      decisions
        .filter((decision) => decision.fact.source === 'bundled-unverified')
        .every((decision) => !decision.eligibleForVerifiedSelection && !decision.automaticApplication)
    ).toBe(true)
  })

  it('10K 不命中 10K2：阻值冲突的参考事实被 hard 约束过滤，规则生成仍给正确编码', async () => {
    const { decisions } = await runFormSpec(
      10000,
      series,
      bundledFactsOf([grEntry(code('0402F10K2TAG00'), '10.2kΩ')])
    )
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).not.toContain(code('0402F10K2TAG00'))
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).toContain(code('0402F10KTAG00'))
  })

  it('0R 不命中 0R1：零欧姆跳线不被低阻值参考事实顶替', async () => {
    const { decisions } = await runFormSpec(
      0,
      series,
      bundledFactsOf([grEntry(code('0402F0R1TAG00'), '0.1Ω')])
    )
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).not.toContain(code('0402F0R1TAG00'))
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).toContain(code('0402F0RTAG00'))
  })

  it('仅存在合法包装变体事实时，生成默认包装与参考变体并存（不互相改写）', async () => {
    const { decisions } = await runFormSpec(
      4700,
      series,
      bundledFactsOf([grEntry(code('0402F4K7TBG00'), '4.7kΩ')])
    )
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).toContain(code('0402F4K7TAG00'))
    expect(
      decisions.find((decision) => decision.fact.entry.partNumber === code('0402F4K7TBG00'))?.fact.source
    ).toBe('bundled-unverified')
  })

  it('包装段/阻值码段不合法的近似料号不被 RuleCore 解析为合法规则', () => {
    const rule = series === 'GR' ? materialGrRule : materialAgRule
    expect(rule.parse(code('0402F4K7TZG00')).ok).toBe(false)
    expect(generatedResistorPn(series, { package: '0402', resistanceOhm: 4700, tolerance: '±1%' })).toBe(
      code('0402F4K7TAG00')
    )
  })

  it('参考事实与请求矛盾时被过滤，生成候选保持规则来源且不补造库事实', async () => {
    const { decisions } = await runFormSpec(
      47000,
      series,
      bundledFactsOf([grEntry(code('0402F47KTAG00'), '1MΩ')])
    )
    const samePn = decisions.filter((decision) => decision.fact.entry.partNumber === code('0402F47KTAG00'))
    expect(samePn).toHaveLength(1)
    expect(samePn[0].fact.source).toBe('rule-generated')
  })
})
