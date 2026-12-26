/**
 * 封装配置表 + GR0402 功率推导 + 解析与展示
 */
import { describe, expect, it } from 'vitest'
import {
  getPackageConfig,
  getSpq,
  getReelCount,
  getPower,
  LOW_RESISTANCE_THRESHOLD_OHM
} from '@/domain/part-number/package-config'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import {
  buildEntrySummary,
  buildPackingText,
  buildPartSummary,
  buildResistorParseDescription,
  formatResistanceSummary
} from '@/features/materials/part-number/part-summary'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { formatFractionalPower } from '@/shared/units/component-units'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { generateResistorRule } from '../../part-number/support/material-business'

// ═══════════════════════════════════════════
// 验证规则 1：封装配置表（8 个封装 + 0100）
// ═══════════════════════════════════════════
describe('封装配置表 package-config', () => {
  const cases: Array<{ size: string; spq: string; reelCount: number; power: string }> = [
    { size: '0100', spq: 'B', reelCount: 15000, power: '1/32W' },
    { size: '0105', spq: 'B', reelCount: 15000, power: '1/32W' },
    { size: '0201', spq: 'B', reelCount: 15000, power: '1/20W' },
    { size: '0402', spq: 'A', reelCount: 10000, power: '1/16W' },
    { size: '0603', spq: '5', reelCount: 5000, power: '1/10W' },
    { size: '0805', spq: '5', reelCount: 5000, power: '1/8W' },
    { size: '1206', spq: '5', reelCount: 5000, power: '1/4W' },
    { size: '1210', spq: '5', reelCount: 5000, power: '1/2W' },
    { size: '1812', spq: '4', reelCount: 4000, power: '3/4W' },
    { size: '2010', spq: '4', reelCount: 4000, power: '3/4W' },
    { size: '2512', spq: '4', reelCount: 4000, power: '1W' }
  ]

  it.each(cases)('$size：SPQ=$spq 数量=$reelCount 功率=$power', ({ size, spq, reelCount, power }) => {
    expect(getPackageConfig(size)).toEqual({ spq, reelCount, power })
    expect(getSpq(size)).toBe(spq)
    expect(getReelCount(size)).toBe(reelCount)
    expect(getPower(size)).toBe(power)
  })

  it('未知封装返回空值', () => {
    expect(getPackageConfig('9999')).toBeNull()
    expect(getSpq('9999')).toBe('')
    expect(getReelCount('9999')).toBe(0)
    expect(getPower('9999')).toBe('')
  })

  it('低阻值阈值常量为 0.1Ω', () => {
    expect(LOW_RESISTANCE_THRESHOLD_OHM).toBe(0.1)
  })

  it('0805 按阻值分支：≥0.1Ω→1/8W，<0.1Ω→1/4W', () => {
    expect(getPower('0805', 0.1)).toBe('1/8W')
    expect(getPower('0805', 10)).toBe('1/8W')
    expect(getPower('0805', 10000)).toBe('1/8W')
    expect(getPower('0805', 0.099)).toBe('1/4W')
    expect(getPower('0805', 0.05)).toBe('1/4W')
    expect(getPower('0805', 0.001)).toBe('1/4W')
    expect(getPackageConfig('0805', 0.05)?.power).toBe('1/4W')
    expect(getPackageConfig('0805', 0.05)?.spq).toBe('5')
  })

  it('1206 按阻值分支：≥0.1Ω→1/4W，<0.1Ω→1/3W', () => {
    expect(getPower('1206', 0.1)).toBe('1/4W')
    expect(getPower('1206', 100)).toBe('1/4W')
    expect(getPower('1206', 0.099)).toBe('1/3W')
    expect(getPower('1206', 0.01)).toBe('1/3W')
  })
})

// ═══════════════════════════════════════════
// 验证规则 2：GR0402J200KTAG00 → 1/16W（不再 0W）
// ═══════════════════════════════════════════
describe('GR0402J200KTAG00 解析与功率推导', () => {
  it('解析封装 0402 / 阻值 200kΩ / 精度 ±5% / 功率 1/16W', () => {
    const spec = extractResistorSpec('GR0402J200KTAG00')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0402')
    expect(spec?.resistance).toBeCloseTo(200000, 12)
    expect(spec?.tolerance).toBe('±5%')
    // 关键修复：功率由封装配置表推导，不再为 0
    expect(spec?.power).toBeCloseTo(1 / 16, 12)
  })

  it('RuleCore 生成候选的功率字段推导为 1/16W 且不含 0W', () => {
    const spec = extractResistorSpec('GR0402J200KTAG00')
    expect(spec).not.toBeNull()
    const [candidate] = generateResistorRule('GR', {
      package: spec!.package_,
      resistanceOhm: spec!.resistance,
      tolerance: spec!.tolerance
    }).candidates
    expect(candidate.fields.derivedPower).toBe('1/16W')
    expect(candidate.fields.derivedPower).not.toContain('0W')
  })

  it('仅提供封装、阻值和精度时也能推导功率', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 200000,
      tolerance: '±5%'
    }).candidates
    expect(candidate.fields.derivedPower).toBe('1/16W')
    expect(candidate.fields.derivedPower).not.toContain('0W')
  })
})

// ═══════════════════════════════════════════
// 验证规则 3：正式规则解析与四字段描述
// ═══════════════════════════════════════════
function parsedDescription(pn: string) {
  const parsed = parsePartNumber(pn)
  expect(parsed, pn).not.toBeNull()
  return buildResistorParseDescription(parsed!)
}

describe('电阻解析与描述', () => {
  it('Yageo RC 由卷盘语法唯一解析，按 EIA 显示封装', () => {
    const pn = 'RC0100FR-0749R9L'
    const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: pn })
    expect(parsed.status).toBe('matched')
    expect(parsed.matches.map((match) => match.ruleId)).toEqual(['rc-reel-series'])
    expect(parsedDescription(pn)).toBe('01005 49.9Ω ±1% 1/32W')
  })

  it('GR 解析描述保留四字段', () => {
    expect(parsedDescription('GR0402J200KTAG00')).toBe('0402 200kΩ ±5% 1/16W')
  })

  it('AG 解析描述不附加候选摘要中的车规后缀', () => {
    expect(parsedDescription('AG0402J200KTBG00')).toBe('0402 200kΩ ±5% 1/16W')
  })

  it('GR0201 保留 237kΩ 与 1/20W', () => {
    expect(parsedDescription('GR0201F237KTBG00')).toBe('0201 237kΩ ±1% 1/20W')
  })

  it('RC 提取保留原封装码，解析描述显示 EIA 尺寸', () => {
    const pn = 'RC0100FR-0749R9L'
    const spec = extractResistorSpec(pn)
    expect(spec).toMatchObject({ package_: '0100', resistance: 49.9 })
    expect(parsedDescription(pn)).toBe('01005 49.9Ω ±1% 1/32W')
  })

  it('阻值码边界保留 R、K、M 的数值和单位', () => {
    expect(parsedDescription('GR0402F4R7TBG00')).toBe('0402 4.7Ω ±1% 1/16W')
    expect(parsedDescription('GR0402F10KTBG00')).toBe('0402 10kΩ ±1% 1/16W')
    expect(parsedDescription('GR0402F4M7TBG00')).toBe('0402 4.7MΩ ±1% 1/16W')
  })

  it('工程单位展示保留有效位和真实零阻', () => {
    expect(formatResistanceSummary('49.9 Ω')).toBe('49.9Ω')
    expect(formatResistanceSummary('4.7 Ω')).toBe('4.7Ω')
    expect(formatResistanceSummary('10000 Ω')).toBe('10kΩ')
    expect(formatResistanceSummary('200000 Ω')).toBe('200kΩ')
    expect(formatResistanceSummary('4700000 Ω')).toBe('4.7MΩ')
    expect(formatResistanceSummary('0 Ω')).toBe('0Ω')
  })

  it('0100 和 0105 均按 01005 展示，0402 保持原码，空输入无描述', () => {
    expect(parsedDescription('RC0100FR-0749R9L')).toBe('01005 49.9Ω ±1% 1/32W')
    expect(parsePartNumber('GR0100F10KTBG00')).toBeNull()
    expect(parsedDescription('GR0105F10KTBG00')).toBe('01005 10kΩ ±1% 1/32W')
    expect(parsedDescription('GR0402F10KTAG00')).toBe('0402 10kΩ ±1% 1/16W')
    expect(parsePartNumber('')).toBeNull()
  })

  it('电感歧义保留原料号，不误判为电阻', () => {
    const partNumber = 'LQH32PN100MGR0'
    const result = parseBusinessPartNumber({ kind: 'parse', partNumber })
    expect(result.status).toBe('ambiguous')
    expect(result.matches).toHaveLength(2)
    for (const match of result.matches) expect(match).toMatchObject({ category: 'inductor', partNumber })
    expect(parsePartNumber(partNumber)).toBeNull()
  })
})

// ═══════════════════════════════════════════
// 补充：Yageo RC 正则根因验证 + 功率回归
// ═══════════════════════════════════════════
describe('补充回归', () => {
  it('parsePartNumber 可解析 RC0100FR-0749R9L（yageoRC 正则 [D-K] 含 F、R-?0?7 匹配 R-07、49R9 匹配阻值码）', () => {
    const parsed = parsePartNumber('RC0100FR-0749R9L')
    expect(parsed).not.toBeNull()
    expect(parsed?.manufacturer).toContain('Yageo')
    const find = (name: string) => parsed?.params.find((p) => p.name === name)?.value
    expect(find('封装')).toContain('01005')
    expect(find('精度')).toBe('±1%')
    expect(find('功率')).toBe('1/32W')
  })

  it('extractResistorSpec(RC0100FR-0749R9L) 补全精度与功率', () => {
    const spec = extractResistorSpec('RC0100FR-0749R9L')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0100')
    expect(spec?.resistance).toBeCloseTo(49.9, 12)
    expect(spec?.tolerance).toBe('±1%')
    expect(spec?.power).toBeCloseTo(1 / 32, 12)
  })

  it('formatFractionalPower(0.75) 输出 3/4W（1812/2010 回归，不再 1/1W）', () => {
    expect(formatFractionalPower(0.75)).toBe('3/4W')
    expect(formatFractionalPower(1 / 16)).toBe('1/16W')
    expect(formatFractionalPower(1 / 32)).toBe('1/32W')
  })

  it('1812 和 2010 的解析描述均从封装规则取得 3/4W', () => {
    expect(parsedDescription('GR1812F10KT4G00')).toBe('1812 10kΩ ±1% 3/4W')
    expect(parsedDescription('GR2010F10KT4G00')).toBe('2010 10kΩ ±1% 3/4W')
  })
})

// ═══════════════════════════════════════════
// 补充：料号描述 buildPartSummary（ParsePanel 料号描述区）
// ═══════════════════════════════════════════
describe('料号描述 buildPartSummary', () => {
  // 电阻 UI 摘要顺序统一为「封装 阻值 精度 功率」，
  // 与候选摘要／PN 悬停／专业解析／BOM 目标描述一致；电感与 export 历史顺序不变。
  it('AG 料号 → 格式「封装 阻值 精度 功率 车规级」（空格分隔）', () => {
    const parsed = parsePartNumber('AG0402J200KTBG00')
    expect(parsed).not.toBeNull()
    expect(buildPartSummary(parsed!)).toBe('0402 200kΩ ±5% 1/16W 车规级')
  })

  it('GR 料号 → 格式「封装 阻值 精度 功率」，不含车规级', () => {
    const parsed = parsePartNumber('GR0402J200KTAG00')
    expect(parsed).not.toBeNull()
    const summary = buildPartSummary(parsed!)
    expect(summary).toBe('0402 200kΩ ±5% 1/16W')
    expect(summary).not.toContain('车规级')
  })

  it('AG0603F10KT5G00 → 0603 10kΩ ±1% 1/10W 车规级', () => {
    const parsed = parsePartNumber('AG0603F10KT5G00')
    expect(parsed).not.toBeNull()
    expect(buildPartSummary(parsed!)).toBe('0603 10kΩ ±1% 1/10W 车规级')
  })

  it('MLCC 摘要按封装/容值/精度/耐压/介质显示已有字段，不含车规级', () => {
    const parsed = parsePartNumber('GRM188R71H104KA01')
    expect(parsed).not.toBeNull()
    expect(buildPartSummary(parsed!)).toBe('0603 100nF ±10% 50V X7R')
    expect(buildPartSummary(parsed!)).not.toContain('车规级')
  })
})

// ═══════════════════════════════════════════
// 补充：编带数量编码 buildPackingText（需求 1：解析界面显示 SPQ 编码 + 编带数量）
// ═══════════════════════════════════════════
describe('编带数量编码 buildPackingText', () => {
  it("buildPackingText('0402') 含 SPQ 编码 A 与编带数量 10000，完整为 A（10000 只/卷）", () => {
    const text = buildPackingText('0402')
    expect(text).toContain('A')
    expect(text).toContain('10000')
    expect(text).toBe('A（10000 只/卷）')
  })

  it('EIA 标准写法 01005 归一为配置表收录键（0100/0105 配置相同）→ B（15000 只/卷）', () => {
    expect(buildPackingText('01005')).toBe('B（15000 只/卷）')
    expect(buildPackingText('0100')).toBe('B（15000 只/卷）')
    expect(buildPackingText('0105')).toBe('B（15000 只/卷）')
  })

  it('未收录封装 / 空输入 / 非尺寸文本 → 返回空串', () => {
    expect(buildPackingText('9999')).toBe('')
    expect(buildPackingText('')).toBe('')
    expect(buildPackingText('ABC')).toBe('')
  })
})

// ═══════════════════════════════════════════
// 补充：匹配条目料号描述 buildEntrySummary（需求 2：匹配推荐描述区格式 + 一键复制）
// ═══════════════════════════════════════════
describe('匹配条目料号描述 buildEntrySummary', () => {
  const baseEntry: PartDatabaseEntry = {
    partNumber: 'GR0402J200KTAG00',
    manufacturer: 'GaintOhm (鼎声)',
    category: 'resistor',
    series: 'GR 厚膜',
    description: 'GR描述: 0402 200kΩ ±5% 1/16W',
    keywords: ['GR0402J200KTAG00'],
    specs: { size: '0402', power: '1/16W', tolerance: '±5%', resistance: '200kΩ' }
  }

  it('specs 齐全 → 封装 阻值 精度 功率 空格分隔（0402 200kΩ ±5% 1/16W）', () => {
    expect(buildEntrySummary(baseEntry)).toBe('0402 200kΩ ±5% 1/16W')
    expect(buildEntrySummary(baseEntry)).not.toContain('GR描述')
  })

  it('AG 料号 → 末尾追加「车规级」', () => {
    const agEntry: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'AG0402J200KTAG00',
      series: 'AG 车规级厚膜电阻',
      description: 'AG描述: 0402 200kΩ ±5% 1/16W 车规级'
    }
    expect(buildEntrySummary(agEntry)).toBe('0402 200kΩ ±5% 1/16W 车规级')
  })

  it('缺失字段跳过（无功率/精度 → 封装 阻值）', () => {
    const partial: PartDatabaseEntry = {
      ...baseEntry,
      specs: { size: '0402', resistance: '200kΩ' }
    }
    expect(buildEntrySummary(partial)).toBe('0402 200kΩ')
  })

  it('specs 四字段全缺 → 回退 entry.description（库内旧条目）', () => {
    const legacy: PartDatabaseEntry = {
      ...baseEntry,
      specs: {}
    }
    expect(buildEntrySummary(legacy)).toBe('GR描述: 0402 200kΩ ±5% 1/16W')
  })

  it('非鼎声 AG 前缀、含 AG 子串的非 AG 系列、未知厂商与仅展示名含 AG 的仓记录均不追加车规级', () => {
    const otherMfrAg: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'AG0402J200K',
      manufacturer: 'Vishay',
      series: 'AG'
    }
    const magSeries: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'AG0402J200K',
      manufacturer: 'GaintOhm (鼎声)',
      series: 'MAG'
    }
    const unknownMfr: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'AG0402J200K',
      manufacturer: 'UnknownMaker',
      series: 'AG'
    }
    const catalogDisplayOnly: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'AG0402J200K',
      manufacturer: 'GaintOhm (鼎声)',
      series: 'AG 车规级展示名',
      localCatalog: {
        partKey: 'giantohm:AG0402J200K',
        manufacturerSlug: 'giantohm',
        sourceId: 'src-1',
        series: 'gr',
        seriesName: 'AG 车规级展示名',
        manufacturerConflict: false
      }
    }
    const catalogCanonicalAg: PartDatabaseEntry = {
      ...baseEntry,
      partNumber: 'CUSTOM-AUTO-1',
      manufacturer: 'GaintOhm (鼎声)',
      series: 'Automotive',
      localCatalog: {
        partKey: 'giantohm:CUSTOM-AUTO-1',
        manufacturerSlug: 'giantohm',
        sourceId: 'src-1',
        series: 'ag',
        seriesName: 'Automotive',
        manufacturerConflict: false
      }
    }
    expect(buildEntrySummary(otherMfrAg)).toBe('0402 200kΩ ±5% 1/16W')
    expect(buildEntrySummary(magSeries)).toBe('0402 200kΩ ±5% 1/16W')
    expect(buildEntrySummary(unknownMfr)).toBe('0402 200kΩ ±5% 1/16W')
    expect(buildEntrySummary(catalogDisplayOnly)).toBe('0402 200kΩ ±5% 1/16W')
    expect(buildEntrySummary(catalogCanonicalAg)).toBe('0402 200kΩ ±5% 1/16W 车规级')

    expect(
      buildPartSummary({
        partNumber: 'AG0402J200K',
        manufacturer: 'Vishay',
        category: 'resistor',
        series: 'MAG',
        params: [
          { name: '封装', value: '0402', description: '' },
          { name: '阻值', value: '200kΩ', description: '' },
          { name: '精度', value: '±5%', description: '' },
          { name: '功率', value: '1/16W', description: '' }
        ]
      })
    ).toBe('0402 200kΩ ±5% 1/16W')
  })
})


describe('BOM feedback engineering-unit summary is exact and display-only', () => {
  it.each([
    ['29400 Ω', '29.4kΩ'], ['2940 Ω', '2.94kΩ'], ['1234.5 Ω', '1.2345kΩ'],
    ['1234000 Ω', '1.234MΩ'], ['0.0047 Ω', '4.7mΩ'], ['0 Ω', '0Ω'],
    ['999.999 Ω', '999.999Ω'], ['1000 Ω', '1kΩ'],
    ['12345678901234567890.123 Ω', '12345678901234.567890123MΩ'],
    ['0.0000000000000000001 Ω', '0.0000000000000001mΩ']
  ])('formats %s as %s without changing source/export text', (raw, expected) => {
    const entry: PartDatabaseEntry = { partNumber: 'GR', manufacturer: 'GaintOhm', category: 'resistor', series: 'GR', description: '', keywords: [], specs: { resistance: raw } }
    expect(buildEntrySummary(entry)).toBe(expected)
    expect(entry.specs.resistance).toBe(raw)
    expect(buildEntrySummary(entry, 'export')).toBe(raw.replace(/\s/g, ''))
  })
})
