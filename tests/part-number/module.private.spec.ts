import { describe, expect, it } from 'vitest'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import type { PartCategory } from '@/domain/part-number/types'
import type { ResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { partDatabase } from './support/historical-reference-catalog'
import { evaluateMaterialLibraryText, generateResistorRule, runMaterialBusiness } from './support/historical-material-business'


/** 电阻结果厂商白名单判定（GaintOhm/DINGSHENG/鼎声，与 usePartMatch 实现一致） */
function isGaintOhmManufacturer(manufacturer: string): boolean {
  const m = manufacturer.toUpperCase()
  return m.includes('GAINTOHM') || m.includes('DINGSHENG') || m.includes('鼎声')
}

describe('三品类标签', () => {
  it('电阻/电感/电容标签唯一来源', () => {
    expect(PART_CATEGORY_LABELS.resistor).toBe('电阻')
    expect(PART_CATEGORY_LABELS.inductor).toBe('电感')
    expect(PART_CATEGORY_LABELS.mlcc).toBe('电容')
  })
})

describe('detectCategory 自动识别（30 条固定样本，≥90%）', () => {
  const resistorSamples: string[] = [
    'RC0805FR-0710KL', 'RC0100FR-0749R9L', 'GR0603F1002TBG00', '10kΩ 0805 ±1% 1/8W',
    '100R 0603', '4.7kΩ', '4R7', 'R10', 'CRCW060310K0FKEA', '电阻 100kΩ',
    '1MΩ 1206', 'WR08X1002FTL', '47k 5%', 'AG0402J200KTBG00', 'AG0603F10KT5G00'
  ]
  const inductorSamples: string[] = [
    'LQH32PN100MGR0', 'VLS252010HBX-100M', '10μH 3225', 'SPM5030T-4R7M',
    'SWPA5040S100MT', '10uH 0805 3A', '4.7mH', '100nH', '电感 10μH', '744042100'
  ]
  const mlccSamples: string[] = [
    'GRM188R71H104KA01', 'CL10B104KB8NNNC', 'C1608X7R1H104K080AA', 'CC0603KRX7R9BB104',
    '100nF 0603 X7R 50V ±10%', '10uF 0805', '4.7μF 25V', '100pF 0402 C0G',
    '电容 1μF', 'X7R 100nF'
  ]

  it.each(resistorSamples)('识别电阻：%s', (s) => {
      expect(evaluateMaterialLibraryText(s).understanding.category).toBe('resistor')
  })
  it.each(inductorSamples)('识别电感：%s', (s) => {
      expect(evaluateMaterialLibraryText(s).understanding.category).toBe('inductor')
  })
  it.each(mlccSamples)('识别电容：%s', (s) => {
      expect(evaluateMaterialLibraryText(s).understanding.category).toBe('mlcc')
  })

  it('无法识别返回 null', () => {
    expect(evaluateMaterialLibraryText('').understanding.category).toBeNull()
    expect(evaluateMaterialLibraryText('XYZ-UNKNOWN').understanding.category).toBeNull()
  })
})

describe('matchAny 统一入口', () => {
  it('自动识别类别并返回完整、不可自动应用的候选判定', () => {
    const result = evaluateMaterialLibraryText('100nF 0603 X7R 50V ±10%')
    expect(result.understanding.category).toBe('mlcc')
    expect(result.complete).toBe(true)
    expect(result.totalCount).toBe(result.decisions.length)
    expect(result.decisions.length).toBeGreaterThan(0)
    expect(result.decisions.every((decision) => decision.fact.entry.category === 'mlcc')).toBe(true)
    expect(result.decisions.every((decision) => !decision.automaticApplication)).toBe(true)
  })

  it('识别失败返回空数组', () => {
    const result = evaluateMaterialLibraryText('XYZ-NOT-A-PART')
    expect(result.understanding.category).toBeNull()
    expect(result.decisions).toEqual([])
  })

  it('返回类别符合 PartCategory', () => {
    const cat = evaluateMaterialLibraryText('10kΩ 0805').understanding.category as PartCategory
    expect(['resistor', 'inductor', 'mlcc']).toContain(cat)
  })
})

describe('V2 完整文本候选检索', () => {
  it('空查询返回空数组', () => {
    expect(evaluateMaterialLibraryText('', 'resistor').decisions).toEqual([])
    expect(evaluateMaterialLibraryText('   ', 'mlcc').decisions).toEqual([])
  })

  it('在指定类别内按关键词匹配', () => {
    const result = evaluateMaterialLibraryText('10kΩ', 'resistor')
    expect(result.complete).toBe(true)
    expect(result.totalCount).toBe(result.decisions.length)
    expect(result.decisions.length).toBeGreaterThan(0)
    expect(result.decisions.every((decision) => decision.fact.entry.category === 'resistor')).toBe(true)
  })

  it('按描述子串/规格模糊匹配', () => {
    const result = evaluateMaterialLibraryText('C0G 10nF 0603', 'mlcc')
    expect(result.complete).toBe(true)
    expect(result.totalCount).toBe(result.decisions.length)
    expect(result.decisions.length).toBeGreaterThan(0)
    expect(result.decisions.every((decision) => decision.fact.entry.category === 'mlcc')).toBe(true)
    expect(result.decisions.some((decision) => decision.fact.entry.partNumber === 'GRM1885C1H103JA01')).toBe(true)
  })

  it('类别过滤：电容关键词不会返回电阻/电感条目', () => {
    const result = evaluateMaterialLibraryText('10uH', 'inductor')
    expect(result.complete).toBe(true)
    expect(result.totalCount).toBe(result.decisions.length)
    expect(result.decisions.length).toBeGreaterThan(0)
    expect(result.decisions.every((decision) => decision.fact.entry.category === 'inductor')).toBe(true)
  })

  it('不完整规格不会伪造完整候选池', () => {
    const result = evaluateMaterialLibraryText('0805 1%', 'resistor')
    expect(result.complete).toBe(false)
    expect(result.missingCore).toBe(true)
    expect(result.totalCount).toBeNull()
    expect(result.decisions).toEqual([])
  })
})

// ═══════════════════════════════════════════
// 以下为 GR/AG 维度展开/0Ω/功率/系列的真实 V2 BusinessEngine 覆盖。
// 旧 evaluateSearch/evaluateSpec 生成断言已按冻结 V2 契约迁到 RuleCore/BusinessEngine；
// 每个能力/反例的旧块映射见 .agents/package-b-retirement/implementation.md。
// ═══════════════════════════════════════════

const libraryFacts = bundledBusinessFacts(partDatabase, {
  module: 'tests/part-number/module.spec.ts',
  sha256: '4'.repeat(64)
})

const resistorForm = (fields: Record<string, string>) => ({
  kind: 'form' as const,
  input: {
    category: 'resistor' as const,
    fields: {
      resistance: '',
      package: '',
      tolerance: '',
      power: '',
      voltage: '',
      raw: '',
      ...fields
    }
  }
})

const generatedPns = (decisions: readonly { fact: { source: string; entry: { partNumber: string } } }[]) =>
  decisions.filter((decision) => decision.fact.source === 'rule-generated').map((decision) => decision.fact.entry.partNumber)

describe('V2 电阻生成候选（GR/AG、厂家与来源）', () => {
  it('200kΩ 0402 5% 生成 GR/AG 同编码候选，来源为 rule-generated 且不可自动应用', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '200kΩ 0402 5%' })
    const pns = generatedPns(decisions)
    expect(pns).toContain('GR0402J200KTAG00')
    expect(pns).toContain('AG0402J200KTAG00')
    expect(pns.indexOf('GR0402J200KTAG00')).toBeLessThan(pns.indexOf('AG0402J200KTAG00'))
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.every((decision) => !decision.automaticApplication)).toBe(true)
    expect(generated.every((decision) => decision.fact.entry.catalogPreferenceId === 'giantohm')).toBe(true)
  })

  it('12k 生成 GR/AG × F/J 组合，且表达为规则生成而非库事实', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '12k' })
    const pns = generatedPns(decisions)
    expect(pns).toContain('GR0402F12KTAG00')
    expect(pns).toContain('GR0402J12KTAG00')
    expect(pns).toContain('AG0402F12KTAG00')
    expect(pns).toContain('AG0402J12KTAG00')
    expect(decisions.every((decision) => decision.fact.source === 'rule-generated')).toBe(true)
  })

  it('参考库事实与非鼎声条目仍可见，规则生成不升级其来源', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '10kΩ' }, libraryFacts)
    expect(
      decisions.some(
        (decision) =>
          decision.fact.source === 'bundled-unverified' &&
          !isGaintOhmManufacturer(decision.fact.entry.manufacturer)
      )
    ).toBe(true)
    expect(
      decisions
        .filter((decision) => decision.fact.source === 'bundled-unverified')
        .every((decision) => !decision.eligibleForVerifiedSelection && !decision.automaticApplication)
    ).toBe(true)
    expect(generatedPns(decisions).every((pn) => /^(?:GR|AG)\d{4}/.test(pn))).toBe(true)
  })
})

describe('V2 电阻系列约束', () => {
  it('series=AG 只生成 AG；series=GR 只生成 GR；缺省两者并列', async () => {
    const ag = await runMaterialBusiness(resistorForm({ resistance: '200k', package: '0402', tolerance: '±5%', series: 'AG' }))
    expect(generatedPns(ag.decisions).length).toBeGreaterThan(0)
    expect(generatedPns(ag.decisions).every((pn) => pn.startsWith('AG'))).toBe(true)

    const gr = await runMaterialBusiness(resistorForm({ resistance: '200k', package: '0402', tolerance: '±5%', series: 'GR' }))
    expect(generatedPns(gr.decisions).every((pn) => pn.startsWith('GR'))).toBe(true)

    const both = await runMaterialBusiness(resistorForm({ resistance: '200k', package: '0402', tolerance: '±5%' }))
    expect(generatedPns(both.decisions)).toEqual(
      expect.arrayContaining(['GR0402J200KTAG00', 'AG0402J200KTAG00'])
    )
  })

  it('GR 料号解析出的系列不混出 AG 变体', async () => {
    const spec = extractResistorSpec('GR0402J200KTAG00') as ResistorSpec
    expect(spec.series).toBe('GR')
    const { decisions } = await runMaterialBusiness(
      resistorForm({ resistance: '200k', package: '0402', tolerance: '±5%', series: 'GR' })
    )
    expect(generatedPns(decisions).every((pn) => pn.startsWith('GR'))).toBe(true)
  })
})

describe('V2 电阻维度展开', () => {
  it('12k 缺省展开 0201/0402/0603 × ±1%/±5%', async () => {
    const pns = generatedPns((await runMaterialBusiness({ kind: 'text', text: '12k' })).decisions)
    expect(pns.some((p) => p.startsWith('GR0402F12K'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR0402J12K'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR0201F12K'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR0603J12K'))).toBe(true)
    expect(new Set(pns).size).toBe(pns.length)
  })

  it('指定 0402 时只出 0402，且保留 F/J 两种精度', async () => {
    const pns = generatedPns((await runMaterialBusiness({ kind: 'text', text: '12k 0402' })).decisions)
    expect(pns).toContain('GR0402F12KTAG00')
    expect(pns).toContain('GR0402J12KTAG00')
    expect(pns.every((pn) => /^(?:GR|AG)0402/.test(pn))).toBe(true)
  })

  it('指定 5% 时展开多封装但只出 J 码', async () => {
    const pns = generatedPns((await runMaterialBusiness({ kind: 'text', text: '12k 5%' })).decisions)
    expect(pns.some((p) => p.startsWith('GR0402J12K'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR0201J12K'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR0603J12K'))).toBe(true)
    expect(pns.every((p) => !/(?:GR|AG)\d{4}F/.test(p))).toBe(true)
  })

  it("无单位 '10' 展开 Ω/kΩ/MΩ 三档；带单位 '10k' 不展开", async () => {
    const unitless = generatedPns((await runMaterialBusiness(resistorForm({ resistance: '10' }))).decisions)
    expect(unitless.some((p) => p.startsWith('GR0402F10R'))).toBe(true)
    expect(unitless.some((p) => p.startsWith('GR0402F10K'))).toBe(true)
    expect(unitless.some((p) => p.startsWith('GR0402F10M'))).toBe(true)

    const explicit = generatedPns((await runMaterialBusiness({ kind: 'text', text: '10k' })).decisions)
    expect(explicit.some((p) => p.startsWith('GR0402F10K'))).toBe(true)
    expect(explicit.some((p) => /(?:GR|AG)\d{4}[FJ]10R/.test(p))).toBe(false)
    expect(explicit.some((p) => /(?:GR|AG)\d{4}[FJ]10M/.test(p))).toBe(false)
  })

  it('±0.1% 无冻结生成码：不产出规则生成候选，库内事实保留原来源', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '10 0.1%' }, libraryFacts)
    expect(generatedPns(decisions)).toEqual([])
    expect(decisions.every((decision) => decision.fact.source !== 'rule-generated')).toBe(true)
  })

  it("显式 '10R' / '10R 0402' / '10R 0402 1%' 的展开边界", async () => {
    const wide = generatedPns((await runMaterialBusiness({ kind: 'text', text: '10R' })).decisions)
    expect(wide).toEqual(expect.arrayContaining([
      'GR0402F10RTAG00', 'GR0402J10RTAG00', 'GR0201F10RTBG00', 'GR0201J10RTBG00'
    ]))
    expect(wide.some((p) => p.startsWith('GR0603'))).toBe(true)

    const pinned = generatedPns(
      (await runMaterialBusiness(resistorForm({ resistance: '10R', package: '0402', tolerance: '±1%' }))).decisions
    )
    expect(pinned).toEqual(expect.arrayContaining(['GR0402F10RTAG00', 'AG0402F10RTAG00']))

    const packageOnly = generatedPns(
      (await runMaterialBusiness(resistorForm({ resistance: '10R', package: '0402' }))).decisions
    )
    expect(packageOnly).toEqual(expect.arrayContaining(['GR0402F10RTAG00', 'GR0402J10RTAG00']))
    expect(packageOnly.every((pn) => /^(?:GR|AG)0402/.test(pn))).toBe(true)
  })

  it("'10 0603' 与 '10R 0603' 只出 0603；显式精度全部生效", async () => {
    const unitless = generatedPns(
      (await runMaterialBusiness(resistorForm({ resistance: '10', package: '0603' }))).decisions
    )
    expect(unitless.some((p) => p.startsWith('GR0603F10R'))).toBe(true)
    expect(unitless.some((p) => p.startsWith('GR0603J10R'))).toBe(true)
    expect(unitless.some((p) => /(?:GR|AG)(?:0402|0201)/.test(p))).toBe(false)

    const explicit = generatedPns((await runMaterialBusiness({ kind: 'text', text: '10R 0603 1%' })).decisions)
    expect(explicit).toContain('GR0603F10RT5G00')
    expect(explicit.every((pn) => /^(?:GR|AG)0603F/.test(pn))).toBe(true)
    expect(explicit.some((pn) => /(?:GR|AG)\d{4}J/.test(pn))).toBe(false)
  })
})

describe('V2 电阻阻值码与功率边界', () => {
  it("'5R' 与无单位 '5' 的 Ω 档均为 5R，不出现 5R0", () => {
    expect(
      generateResistorRule('GR', { package: '0603', resistanceOhm: 5, tolerance: '±1%' }).candidates[0]?.partNumber
    ).toBe('GR0603F5RT5G00')
    expect(
      generateResistorRule('GR', { package: '0603', resistanceOhm: 5, tolerance: '±5%' }).candidates[0]?.partNumber
    ).toBe('GR0603J5RT5G00')
  })

  it('功率需求选择额定足够的封装，并把不足候选保留为 capability 不足', async () => {
    const enough = await runMaterialBusiness({ kind: 'text', text: '10k 1/2W' })
    const enoughPns = generatedPns(enough.decisions)
    expect(enoughPns.some((p) => p.startsWith('GR1210'))).toBe(true)
    expect(enoughPns.some((p) => p.startsWith('GR1812'))).toBe(true)
    expect(enoughPns.some((p) => p.startsWith('GR2010'))).toBe(true)
    expect(enoughPns.some((p) => p.startsWith('GR2512'))).toBe(true)
    expect(enoughPns.some((p) => /(?:GR|AG)(?:0402|0201|0603|0805|1206)/.test(p))).toBe(false)

    const weak = await runMaterialBusiness({ kind: 'text', text: '10k 0603 1% 1/2W' })
    const weakGenerated = weak.decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(weakGenerated.length).toBeGreaterThan(0)
    expect(weakGenerated.every((decision) => decision.compatible === false)).toBe(true)
    expect(
      weakGenerated.some((decision) =>
        decision.comparison.capabilityReasons.some((reason) => reason.text === 'power < required')
      )
    ).toBe(true)
  })

  it("'9.95R 1/3W' 生成 9R95 且只展开额定 ≥1/3W 的封装", async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '9.95R 1/3W' })
    const pns = generatedPns(decisions)
    expect(pns.some((p) => /^GR\d{4}[FJ]9R95/.test(p))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR1210'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR1812'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR2010'))).toBe(true)
    expect(pns.some((p) => p.startsWith('GR2512'))).toBe(true)
    expect(pns.some((p) => /(?:GR|AG)(?:1206|0402|0201|0603|0805)/.test(p))).toBe(false)
  })

  it('功率展示使用配置额定功率，不使用用户输入功率', async () => {
    const { decisions } = await runMaterialBusiness(resistorForm({ resistance: '10k', package: '0603', tolerance: '±1%', power: '1/10W' }), libraryFacts)
    const hit = decisions.find(
      (decision) => decision.fact.source === 'bundled-unverified' && decision.fact.entry.partNumber === 'GR0603F10KT5G00'
    )
    expect(hit?.comparison.matchedItems.join(' ')).toContain('功率:1/10W')
  })
})

describe('V2 缺失核心参数与 0Ω 语义', () => {
  it('仅封装/精度或无核心阻值时不生成候选', async () => {
    for (const text of ['0603 ±1%', '0603 1/2W', '0603']) {
      const { decisions } = await runMaterialBusiness({ kind: 'text', text })
      expect(generatedPns(decisions), text).toEqual([])
    }
  })

  it("'0R' 走 0Ω 核心值并生成 0R 编码（不被当作未输入）", async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '0R' })
    const pns = generatedPns(decisions)
    expect(pns.some((p) => /^GR\d{4}[FJ]0RT/.test(p))).toBe(true)
    expect(pns).toContain('GR0402F0RTAG00')
  })

  it('0Ω 结构化 BOM 与 0R5 语义分别保留', async () => {
    const zero = await runMaterialBusiness({
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: 'value', value: '0Ω' },
          { name: 'package', value: '0402' },
          { name: 'tolerance', value: '±5%' }
        ]
      }
    })
    expect(generatedPns(zero.decisions).some((p) => /^GR0402J0RT/.test(p))).toBe(true)

    const half = await runMaterialBusiness({ kind: 'text', text: '0R5' })
    const halfPns = generatedPns(half.decisions)
    expect(halfPns.some((p) => p.includes('0R5'))).toBe(true)
    expect(halfPns.some((p) => /[FJ]0R(?!\d)/.test(p))).toBe(false)

    const k33 = await runMaterialBusiness({
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: 'value', value: '3.3KΩ' },
          { name: 'package', value: '0603' },
          { name: 'tolerance', value: '±5%' }
        ]
      }
    })
    expect(generatedPns(k33.decisions).some((p) => /^GR0603J3K3/.test(p))).toBe(true)
  })
})
