/**
 * B 卡电阻解析标准描述 formatter（B Frozen §3）与缺失字段提示。
 *
 * Literal expected **全部来自冻结契约 B1–B4 与源码实测的来源侧数值**，不从被测函数回填。
 * 关键实测差异：正式 parser 对 `0201WMF1002TEE` 输出 `"10.00 kΩ"`（带尾零），
 * 而 B1 要求 literal `0201 10kΩ ±1% 1/20W`；本 spec 因此显式覆盖尾零归一与数值保真。
 */
import { describe, expect, it } from 'vitest'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { parseMaterialPartNumber } from '../../../part-number/support/parsed-part'
import {
  buildPartSummary,
  buildResistorParseDescription,
  missingResistorParseFields
} from '@/features/materials/part-number/part-summary'

function parsedOrThrow(pn: string, category?: 'resistor' | 'mlcc' | 'inductor') {
  return parseMaterialPartNumber(pn, category)
}

describe('B1：正式解析后标准描述 literal', () => {
  it('GR0603F10KT5G00 → 由 V2 完整解析结果投影四字段', () => {
    const parsed = parsedOrThrow('GR0603F10KT5G00')
    expect(parsed.manufacturer).toBe('GaintOhm (鼎声)')
    expect(buildResistorParseDescription(parsed)).toBe('0603 10kΩ ±1% 1/10W')
  })

  it('GR0603F0RT5G00 → 0Ω 是 V2 明确解析的零阻，必须保留', () => {
    const parsed = parsedOrThrow('GR0603F0RT5G00')
    expect(buildResistorParseDescription(parsed)).toBe('0603 0Ω ±1% 1/10W')
  })

  it('GR0603F1K234T5G00 → 1234Ω 保真为 1.234kΩ（S1 无损）', () => {
    const parsed = parsedOrThrow('GR0603F1K234T5G00')
    expect(buildResistorParseDescription(parsed)).toBe('0603 1.234kΩ ±1% 1/10W')
  })

  it('GR0603F10KT5G00 → 10kΩ，parser 原参数不变', () => {
    const parsed = parsedOrThrow('GR0603F10KT5G00')
    expect(buildResistorParseDescription(parsed)).toBe('0603 10kΩ ±1% 1/10W')
    // formatter 是纯展示，不回写 parsed.params
    expect(parsed.params.find((p) => p.name === '阻值')?.value).toBe('10 kΩ')
  })
})

describe('B3：S1 代表精度 fixture 保真', () => {
  it('1234000Ω → 1.234MΩ（1M234 编码）', () => {
    const parsed = parsedOrThrow('GR0603F1M234T5G00')
    expect(buildResistorParseDescription(parsed)).toBe('0603 1.234MΩ ±1% 1/10W')
  })

  it('AG 前缀：描述仅四字段，不加车规级后缀', () => {
    const parsed = parsedOrThrow('AG0603F10KT5G00')
    expect(parsed.series).toContain('AG')
    expect(buildResistorParseDescription(parsed)).toBe('0603 10kΩ ±1% 1/10W')
  })
})

describe('V2 结构规则：标准厚声料号由专用语法唯一解析', () => {
  it('0201WMF1002TEE 不依赖规则顺序，按标准料号结构解析', () => {
    const pn = '0201WMF1002TEE'
    expect(parseBusinessPartNumber({ kind: 'parse', partNumber: pn }).status).toBe('matched')
    expect(buildResistorParseDescription(parseMaterialPartNumber(pn))).toBe('0201 10kΩ ±1% 1/20W')
  })
})

describe('S1 后缀尾零归一：不改数值', () => {
  /** 直接构造 ParsedPart，锁定 formatter 的纯文本行为（不经 parser 副作用） */
  function withResistance(text: string): string {
    return buildResistorParseDescription({
      partNumber: 'X',
      manufacturer: 'M',
      category: 'resistor',
      series: 'S',
      params: [{ name: '阻值', value: text, description: '' }]
    })
  }

  it('去掉小数点后无意义尾零', () => {
    expect(withResistance('10.00 kΩ')).toBe('10kΩ')
    expect(withResistance('1.230 kΩ')).toBe('1.23kΩ')
    expect(withResistance('10.500 kΩ')).toBe('10.5kΩ')
  })

  it('不去掉整数部分尾零（1230Ω 不得退化为 123Ω）', () => {
    expect(withResistance('1230 Ω')).toBe('1230Ω')
    expect(withResistance('1230 kΩ')).toBe('1230kΩ')
  })

  it('末位有效数字不得舍入为零或相邻值', () => {
    expect(withResistance('1.234 kΩ')).toBe('1.234kΩ')
    expect(withResistance('4.7 mΩ')).toBe('4.7mΩ')
    expect(withResistance('0.004 Ω')).toBe('0.004Ω')
  })

  it('已支持单位形式保持数值等价（Ω/kΩ/MΩ/mΩ）', () => {
    expect(withResistance('100 Ω')).toBe('100Ω')
    expect(withResistance('100kΩ')).toBe('100kΩ')
    expect(withResistance('4.7MΩ')).toBe('4.7MΩ')
    expect(withResistance('4.7mΩ')).toBe('4.7mΩ')
  })
})

describe('B4：缺失字段不伪造', () => {
  function withParams(params: { name: string; value: string }[]): string {
    return buildResistorParseDescription({
      partNumber: 'X',
      manufacturer: 'M',
      category: 'resistor',
      series: 'S',
      params: params.map((p) => ({ ...p, description: '' }))
    })
  }

  it('缺功率按顺序跳过，不补 0W', () => {
    expect(
      withParams([
        { name: '封装', value: '0402' },
        { name: '阻值', value: '10kΩ' },
        { name: '精度', value: '±5%' }
      ])
    ).toBe('0402 10kΩ ±5%')
  })

  it('缺精度不补 ±1%', () => {
    expect(
      withParams([
        { name: '封装', value: '0402' },
        { name: '阻值', value: '10kΩ' },
        { name: '功率', value: '1/16W' }
      ])
    ).toBe('0402 10kΩ 1/16W')
  })

  it('`?` 明确未知字段跳过', () => {
    expect(
      withParams([
        { name: '封装', value: '?' },
        { name: '阻值', value: '?' },
        { name: '精度', value: '±1%' }
      ])
    ).toBe('±1%')
  })

  it('四字段全缺返回空串（调用方不显示空复制动作）', () => {
    expect(withParams([{ name: '包装', value: '卷装' }])).toBe('')
    expect(withParams([])).toBe('')
  })

  it('非电阻类别返回空串，不套用本格式', () => {
    const p = parsedOrThrow('TCC0603X7R104K500CT')
    expect(p.category).toBe('mlcc')
    expect(buildResistorParseDescription(p)).toBe('')
    expect(missingResistorParseFields(p)).toEqual([])
  })

  it('missingResistorParseFields 只列未提供字段，并包含四字段全缺', () => {
    expect(
      missingResistorParseFields({
        partNumber: 'X',
        manufacturer: 'M',
        category: 'resistor',
        series: 'S',
        params: [
          { name: '封装', value: '0402', description: '' },
          { name: '阻值', value: '10kΩ', description: '' },
          { name: '精度', value: '±5%', description: '' }
        ]
      })
    ).toEqual(['功率'])
    expect(
      missingResistorParseFields({
        partNumber: 'X',
        manufacturer: 'M',
        category: 'resistor',
        series: 'S',
        params: []
      })
    ).toEqual(['封装', '阻值', '精度', '功率'])
  })

  it('封装无法取出尺寸码时按缺失处理，不硬编码默认封装', () => {
    expect(
      missingResistorParseFields({
        partNumber: 'X',
        manufacturer: 'M',
        category: 'resistor',
        series: 'S',
        params: [
          { name: '封装', value: '未知', description: '' },
          { name: '阻值', value: '10kΩ', description: '' },
          { name: '精度', value: '±5%', description: '' },
          { name: '功率', value: '1/16W', description: '' }
        ]
      })
    ).toEqual(['封装'])
  })
})

describe('与既有公共 summary 函数互不干扰', () => {
  it('buildPartSummary 电阻字段顺序为 封装 阻值 精度 功率（W1 §4 F1.4 演进）', () => {
    const parsed = parsedOrThrow('GR0603F10KT5G00')
    expect(buildPartSummary(parsed)).toBe('0603 10kΩ ±1% 1/10W')
  })
})
