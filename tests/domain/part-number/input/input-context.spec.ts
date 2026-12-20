/**
 * `PART_NUMBER_INPUT_CONTEXT_IMPLEMENTATION` —— Input Context Acceptance Matrix 回归。
 *
 * 唯一行为规格：`docs/architecture.md#input-contract`
 * （本文件保留 IC-1..IC-10 输入身份与冲突反例）。
 *
 * 覆盖：
 * - IC-1..IC-10 逐条；字段角色映射、非法字段报错、占位符与未知列；
 * - context 枚举与语料 schema（`tests/part-number/corpus/case-schema.ts`）一致；
 * - 「metadata / ignore 不进入候选约束与文本评分」在搜索入口可观测。
 *
 * 本文件只断言输入上下文分类与搜索消费结果，不涉及推荐语义或数据扩展。
 */
import { describe, expect, it } from 'vitest'
import { isPlaceholderCell, structuredCategoryDetectionText, type PartInput, type PartInputContext } from '@/features/materials/part-number/input-context-core'
import { resolveBomFieldRole } from '@/features/materials/part-number/bom-field-roles'
import { parseSearchQuery } from '@/features/materials/part-number/search-query'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import type { InputContext } from '../../../part-number/corpus/case-schema'
import { classifyMaterialInput, evaluateMaterialLibraryBom, evaluateMaterialLibraryText, runMaterialBusiness } from '../../../part-number/support/material-business'


/** 上报长行的结构化等价字段（BOM 入口的生成消费；分类仍由完整长行覆盖） */
const REPORTED_FIELDS = [
  { name: 'value', value: '4K7' },
  { name: 'package', value: '0402' },
  { name: 'tolerance', value: '±5%' },
  { name: 'power', value: '1/16W' }
]

const generatedPns = (decisions: readonly { fact: { source: string; entry: { partNumber: string } } }[]) =>
  decisions.filter((decision) => decision.fact.source === 'rule-generated').map((decision) => decision.fact.entry.partNumber)


/** 受控夹具：分类断言不依赖随包库规模（搜索级断言显式传入） */
function entry(
  partNumber: string,
  manufacturer: string,
  category: import('@/domain/part-number/types').RuleCategory,
  specs: Record<string, string>,
  extra: { series?: string; description?: string; keywords?: string[] } = {}
): PartDatabaseEntry {
  return {
    partNumber,
    manufacturer,
    category,
    series: extra.series ?? '',
    description: extra.description ?? `${partNumber} ${Object.values(specs).join(' ')}`,
    keywords: extra.keywords ?? [],
    specs
  }
}

const db: PartDatabaseEntry[] = [
  entry(
    'GR0402F10KTAG00',
    'GaintOhm (鼎声)',
    'resistor',
    { resistance: '10kΩ', tolerance: '±1%', size: '0402', power: '1/16W' },
    { series: 'GR 厚膜' }
  ),
  entry('RC0402FR-0710KL', 'Yageo (国巨)', 'resistor', {
    resistance: '10kΩ',
    tolerance: '±1%',
    size: '0402',
    power: '1/16W'
  }),
  entry(
    'GR0603F10KT5G00',
    'GaintOhm (鼎声)',
    'resistor',
    { resistance: '10kΩ', tolerance: '±1%', size: '0603', power: '1/10W' },
    { series: 'GR 厚膜' }
  ),
  entry(
    'GRM155R71C104KE14',
    'Murata (村田)',
    'mlcc',
    { capacitance: '100nF', voltage: '16V', size: '0603', dielectric: 'X7R', tolerance: '±10%' },
    { series: 'GRM' }
  ),
  entry(
    'LQH32PN100MGR0',
    'Murata',
    'inductor',
    { inductance: '10μH', tolerance: '±20%', size: '3225 (1210)', ratedCurrent: '0.85A' },
    { series: 'LQH32P' }
  )
]

/** 上报的完整 BOM 长行（原「无法匹配」输入，逐字保留） */
const REPORTED_ROW = 'Resistor,贴片电阻,0402,4K7,±5%,1/16W,±100ppm/℃,-5~155℃,50V,-,YAGEO,-,ROSH'

describe('输入上下文模型（上下文枚举与语料 schema 一致）', () => {
  it('三个 context 与语料 schema 的保留枚举逐字一致', () => {
    const contexts: PartInputContext[] = ['FREE_TEXT_SEARCH', 'FULL_BOM_ROW', 'STRUCTURED_BOM_FIELDS']
    const corpus: InputContext[] = ['FREE_TEXT_SEARCH', 'FULL_BOM_ROW', 'STRUCTURED_BOM_FIELDS']
    expect(contexts).toEqual(corpus)
  })

  it('调用方类别与文本检测类别冲突时显式报告（declared 优先，不静默改写）', () => {
    const result = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'mlcc', text: '0402 10k' }, db)
    expect(result.category).toBe('mlcc')
    expect(result.categoryConflict).toEqual({ declared: 'mlcc', detected: 'resistor' })
  })
})

describe('IC-1 FREE_TEXT_SEARCH：裸数字不得成为封装（保持既有自由搜索行为）', () => {
  for (const text of ['1000', '1205', '2015']) {
    it(`${text}：不成为 package，保持既有裸值/文本降级`, () => {
      const c = classifyMaterialInput({ context: 'FREE_TEXT_SEARCH', category: 'resistor', text }, db)
      const q = parseSearchQuery('resistor', text, db)
      expect(c.structural.package, `${text} 不得成为封装`).toBeUndefined()
      expect(q.package, `${text} 解析器侧同样不得成为封装`).toBeUndefined()
      // 既有自由搜索行为保持不变（裸数字 → 多单位裸值候选）
      expect(c.structural.unitlessValue).toBe(q.unitlessValue)
      expect(c.textTokens).toEqual(q.textTokens)
    })
  }
})

describe('IC-2 FULL_BOM_ROW：前导数量/行号数字不成为规格', () => {
  const text = '1,1000,RES,0402,4K7,±5%,1/16W'
  const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text }, db)

  it('1 与 1000 不成为任何规格/文本 token（降级 metadata）', () => {
    expect(c.metadata.ambiguous).toEqual(expect.arrayContaining(['1', '1000']))
    expect(c.structural.package).toBe('0402')
    expect(c.structural.value).toBe(4700)
    expect(c.textTokens).toEqual([])
    expect(c.items.some((i) => i.raw === '1' && i.kind !== 'IGNORE')).toBe(false)
    expect(c.items.some((i) => i.raw === '1000' && i.kind !== 'IGNORE')).toBe(false)
  })

  it('0402 / 4K7 / ±5% / 1/16W 从可确认片段解析；RES 识别为类别', () => {
    expect(c.category).toBe('resistor')
    expect(c.capability.tolerance).toBe('±5%')
    expect(c.capability.power).toBeCloseTo(1 / 16, 12)
    expect(c.tokens).toEqual(expect.arrayContaining(['0402', '4K7', '±5%', '1/16W']))
    expect(c.items).toContainEqual({ kind: 'STRUCTURAL', field: 'category', raw: 'RES' })
  })
})

describe('IC-3 STRUCTURED_BOM_FIELDS：字段身份优先于正则猜测', () => {
  const c = classifyMaterialInput(
    {
      context: 'STRUCTURED_BOM_FIELDS',
      category: 'resistor',
      fields: [
        { name: 'quantity', value: '1000' },
        { name: 'itemNumber', value: '2015' },
        { name: 'package', value: '0402' },
        { name: 'value', value: '4K7' }
      ]
    },
    db
  )

  it('quantity/itemNumber 不贡献规格；package/value 分别形成封装与阻值', () => {
    expect(c.structural.package).toBe('0402')
    expect(c.structural.value).toBe(4700)
    expect(c.ignored).toContain('1000')
    expect(c.metadata.itemNumber).toBe('2015')
    expect(c.metadata.ambiguous).toEqual([])
    expect(c.fieldErrors).toEqual([])
    expect(c.textTokens).toEqual([])
  })
})

describe('IC-4 RKM 值语义：字段身份优先，RKM 不丢失', () => {
  const cases: Array<[string, number]> = [
    ['4K7', 4700],
    ['4M7', 4.7e6],
    ['10K5', 10500]
  ]

  it('FREE_TEXT_SEARCH 与 description/value 字段解析为既有 RKM 阻值', () => {
    for (const [text, ohm] of cases) {
      expect(
        classifyMaterialInput({ context: 'FREE_TEXT_SEARCH', category: 'resistor', text }, db).structural.value,
        text
      ).toBe(ohm)
      expect(
        classifyMaterialInput(
          { context: 'FULL_BOM_ROW', category: 'resistor', text: `0402,${text},±1%` },
          db
        ).structural.value,
        text
      ).toBe(ohm)
      expect(
        classifyMaterialInput(
          { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields: [{ name: 'value', value: text }] },
          db
        ).structural.value,
        text
      ).toBe(ohm)
      expect(
        classifyMaterialInput(
          {
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'resistor',
            fields: [{ name: 'description', value: text }]
          },
          db
        ).structural.value,
        text
      ).toBe(ohm)
    }
  })

  it('明确编号字段中的 RKM 同形 token 保持 metadata，不覆盖字段身份', () => {
    const c = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [{ name: 'manufacturerPartNumber', value: '4K7' }]
      },
      db
    )
    expect(c.metadata.manufacturerPartNumber).toBe('4K7')
    expect(c.structural.value).toBeUndefined()
  })
})

describe('IC-5 合法封装与数量冲突：数量不抢占，描述封装唯一', () => {
  it('STRUCTURED_BOM_FIELDS：quantity=0402 被忽略，description 的 0603 成为唯一封装', () => {
    const c = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: 'quantity', value: '0402' },
          { name: 'description', value: '0603 10k' }
        ]
      },
      db
    )
    expect(c.structural.package).toBe('0603')
    expect(c.structural.value).toBe(10000)
    expect(c.ignored).toContain('0402')
  })

  it('FULL_BOM_ROW：两个不同合法封装输出 ambiguity，且 package unset', () => {
    const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text: '0402,0603,4K7' }, db)
    expect(c.structural.package).toBeUndefined()
    expect(c.structural.value).toBe(4700)
    expect(c.ambiguities).toContainEqual({
      field: 'package',
      values: ['0402', '0603'],
      reason: 'MULTIPLE_PACKAGES'
    })
  })
})

describe('IC-6 完整 BOM 长行：类别/TCR/温度/耐压/厂商/RoHS 归类且不得整批无结果', () => {
  const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text: REPORTED_ROW }, db)

  it('类别为 structural，规格片段解析正确', () => {
    expect(c.category).toBe('resistor')
    expect(c.categoryConflict).toBeNull()
    expect(c.structural.package).toBe('0402')
    expect(c.structural.value).toBe(4700)
    expect(c.capability.tolerance).toBe('±5%')
    expect(c.capability.power).toBeCloseTo(1 / 16, 12)
  })

  it('TCR / 温度 / 耐压为 capability；厂商 / RoHS 为 metadata；占位符 ignore', () => {
    // TCR / temperature 已归一化为可判定请求（docs/architecture.md#candidate-contract）
    expect(c.capability.tcr).toEqual({ kind: 'value', upper: 100, raw: '±100ppm/℃' })
    expect(c.capability.temperature).toEqual({ kind: 'range', min: -5, max: 155, raw: '-5~155℃' })
    expect(c.capability.voltage).toBe(50)
    expect(c.metadata.manufacturer).toBe('YAGEO')
    expect(c.metadata.compliance).toBe('ROSH')
    expect(c.ignored).toEqual(['-', '-'])
    expect(c.textTokens).toEqual([])
  })

  it('metadata / ignore 不进入候选约束或文本评分（规格文本只含可确认片段）', () => {
    expect(c.specText).not.toContain('YAGEO')
    expect(c.specText).not.toContain('ROSH')
    expect(c.specText).not.toContain('ppm')
    expect(c.tokens).not.toContain('YAGEO')
  })

  it('搜索入口不得整批无结果（可确认片段经 V2 BOM 入口生成 4K7 候选）', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'bom',
      input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields: REPORTED_FIELDS }
    })
    const pns = generatedPns(decisions)
    expect(pns.length).toBeGreaterThan(0)
    expect(pns).toContain('GR0402J4K7TAG00')
  })
})

describe('IC-7 空值 / 占位符：不产生 token、约束或文本相关度', () => {
  it('占位符与重复空白被忽略，合法规格内部符号（1/2W）保持原义', () => {
    const text = 'RES,,0402,-,--,N/A,NA,NULL,/,   ,4K7,  1/2W  '
    const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text }, db)
    expect(c.ignored).toEqual(expect.arrayContaining(['-', '--', 'N/A', 'NA', 'NULL', '/']))
    expect(c.tokens.every((t) => t.length > 0)).toBe(true)
    expect(c.structural.value).toBe(4700)
    expect(c.structural.package).toBe('0402')
    expect(c.capability.power).toBeCloseTo(0.5, 12)
    expect(c.textTokens).toEqual([])
    expect(c.metadata.ambiguous).toEqual([])
  })

  it('占位符判定覆盖空串/空白/短横线/N-A/NULL 与整字段斜杠', () => {
    for (const v of ['', '   ', '-', '--', '/', 'N/A', 'n/a', 'NA', 'NULL', 'null']) {
      expect(isPlaceholderCell(v), JSON.stringify(v)).toBe(true)
    }
    for (const v of ['1/2W', '0', '3.3V']) {
      expect(isPlaceholderCell(v), JSON.stringify(v)).toBe(false)
    }
  })
})

describe('IC-8 厂商 token：free text 为 text relevance，BOM 厂商字段为 metadata', () => {
  it('同一 YAGEO 10k 0603 在 free text 与 BOM 字段中归类不同且候选不消失', () => {
    const free = classifyMaterialInput({ context: 'FREE_TEXT_SEARCH', category: 'resistor', text: 'YAGEO 10k 0603' }, db)
    expect(free.textTokens).toContain('YAGEO')
    expect(free.metadata.manufacturer).toBeUndefined()

    const structuredInput: PartInput = {
      context: 'STRUCTURED_BOM_FIELDS',
      category: 'resistor',
      fields: [
        { name: 'manufacturer', value: 'YAGEO' },
        { name: 'value', value: '10k' },
        { name: 'package', value: '0603' }
      ]
    }
    const structured = classifyMaterialInput(structuredInput, db)
    expect(structured.metadata.manufacturer).toBe('YAGEO')
    expect(structured.textTokens).toEqual([])
    expect(sameEntry(structured, 'YAGEO')).toBe(false)
    const outcome = evaluateMaterialLibraryBom(structuredInput, db)
    expect(outcome.complete).toBe(true)
    expect(outcome.decisions.length).toBeGreaterThan(0)
  })

  it('FULL_BOM_ROW 中的厂商 token 同样为 metadata，且不进入文本评分', () => {
    const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text: '10k 0603 YAGEO' }, db)
    expect(c.metadata.manufacturer).toBe('YAGEO')
    expect(c.textTokens).toEqual([])
    expect(
      evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'resistor', text: '10k 0603 YAGEO' }, db).decisions.length
    ).toBeGreaterThan(0)
  })
})

describe('IC-9 耐压：description 与 voltage 字段均可确认时输出 capability，未填写不产生约束', () => {
  it('description 与 voltage 字段均输出 capability', () => {
    const desc = classifyMaterialInput(
      { context: 'FULL_BOM_ROW', category: 'mlcc', text: '100nF 0603 X7R 25V ±10%' },
      db
    )
    expect(desc.capability.voltage).toBe(25)
    const field = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc',
        fields: [
          { name: 'value', value: '100nF' },
          { name: 'voltage', value: '25V' }
        ]
      },
      db
    )
    expect(field.capability.voltage).toBe(25)
  })

  it('未填写电压不产生约束；已输入耐压时按 capability 判定（16V 条目 → reference）', () => {
    const none = classifyMaterialInput(
      { context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields: [{ name: 'value', value: '100nF' }] },
      db
    )
    expect(none.capability.voltage).toBeUndefined()

    // docs/architecture.md#candidate-contract：耐压是 MLCC capability；16V < 需求 25V → reference 并记录 voltage < required
    // 低耐压项位于 reference 桶；验证完整候选池，避免候选页截断影响契约断言。
    const outcome = evaluateMaterialLibraryBom(
      { context: 'FULL_BOM_ROW', category: 'mlcc', text: '100nF 0603 X7R 25V ±10%' },
      db
    )
    expect(outcome.complete).toBe(true)
    expect(outcome.totalCount).not.toBeNull()
    expect(outcome.decisions).toHaveLength(outcome.totalCount!)
    const rated16 = outcome.decisions.find((decision) => decision.fact.entry.specs.voltage === '16V')
    expect(rated16).toBeTruthy()
    expect(rated16?.compatible).toBe(false)
    expect(rated16?.eligibleForVerifiedSelection).toBe(false)
    expect(
      rated16?.comparison.capabilityReasons.some((reason) => reason.field === 'voltage' && reason.text === 'voltage < required')
    ).toBe(true)
  })
})

describe('IC-10 无列头长行：非法四位数字不成为封装，只接受可确认封装', () => {
  it('1205 降级 metadata/ambiguity，0402 成为唯一封装', () => {
    const c = classifyMaterialInput({ context: 'FULL_BOM_ROW', category: 'resistor', text: '1205,4K7,±1%,0402' }, db)
    expect(c.structural.package).toBe('0402')
    expect(c.metadata.ambiguous).toContain('1205')
    expect(c.ambiguities).toContainEqual({
      field: 'package',
      values: ['1205'],
      reason: 'UNREGISTERED_PACKAGE_FORM'
    })
    expect(c.items.some((i) => i.raw === '1205' && i.kind === 'STRUCTURAL')).toBe(false)
  })
})

describe('字段角色映射与非法字段值报错（STRUCTURED_BOM_FIELDS）', () => {
  it('列名 → 字段角色：已知列名大小写/中英文/空格不敏感', () => {
    expect(resolveBomFieldRole('quantity')).toBe('quantity')
    expect(resolveBomFieldRole('数量')).toBe('quantity')
    expect(resolveBomFieldRole(' 数 量 (pcs) ')).toBe('quantity')
    expect(resolveBomFieldRole('Line Number')).toBe('lineNumber')
    expect(resolveBomFieldRole('位号')).toBe('referenceDesignator')
    expect(resolveBomFieldRole('物料编号')).toBe('itemNumber')
    expect(resolveBomFieldRole('厂商料号')).toBe('manufacturerPartNumber')
    expect(resolveBomFieldRole('封装')).toBe('package')
    expect(resolveBomFieldRole('阻值')).toBe('value')
    expect(resolveBomFieldRole('描述')).toBe('description')
    expect(resolveBomFieldRole('备注')).toBe('remark')
    expect(resolveBomFieldRole('厂商')).toBe('manufacturer')
    expect(resolveBomFieldRole('耐压')).toBe('voltage')
    expect(resolveBomFieldRole('TCR')).toBe('tcr')
    expect(resolveBomFieldRole('温度范围')).toBe('temperature')
    expect(resolveBomFieldRole('ROHS')).toBe('compliance')
    expect(resolveBomFieldRole('奇怪列名')).toBe('unknown')
  })

  it('非法 package 字段值报告字段错误，不回退到其它语义', () => {
    const c = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: 'package', value: '1205' },
          { name: 'value', value: '4K7' }
        ]
      },
      db
    )
    expect(c.fieldErrors).toEqual([{ field: 'package', value: '1205', code: 'INVALID_PACKAGE' }])
    expect(c.structural.package).toBeUndefined()
    expect(c.structural.value).toBe(4700)
  })

  it('非法 value 字段值报告字段错误，不回退到封装/文本语义', () => {
    const c = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [{ name: '阻值', value: 'ABC-XYZ' }]
      },
      db
    )
    expect(c.fieldErrors).toEqual([{ field: 'value', value: 'ABC-XYZ', code: 'INVALID_VALUE' }])
    expect(c.structural.value).toBeUndefined()
    expect(c.structural.package).toBeUndefined()
    expect(c.textTokens).toEqual([])
  })

  it('重复列按角色保留首个厂商与末个料号，未知列和占位符不补规格', () => {
    const c = classifyMaterialInput({
      context: 'STRUCTURED_BOM_FIELDS',
      category: 'resistor',
      fields: [
        { name: '厂商', value: 'Alpha' },
        { name: 'manufacturer', value: 'Beta' },
        { name: '厂商料号', value: 'PN-A' },
        { name: 'mpn', value: 'PN-B' },
        { name: 'mpn', value: 'N/A' },
        { name: '自定义编号', value: '0402' },
        { name: '数量', value: '0603' },
        { name: 'value', value: '10k' }
      ]
    }, db)
    expect(c.metadata).toMatchObject({
      manufacturer: 'Alpha',
      manufacturerPartNumber: 'PN-B',
      unknownColumns: ['自定义编号']
    })
    expect(c.items.filter(item => item.kind === 'METADATA').map(item => item.raw))
      .toEqual(['Alpha', 'Beta', 'PN-A', 'PN-B', '0402'])
    expect(c.ignored).toEqual(['N/A', '0603'])
    expect(c.structural.package).toBeUndefined()
    expect(c.specText).toBe('10k')
  })

  it('未知列归入 metadata，不进入 parser、文本相关度或候选约束', () => {
    const c = classifyMaterialInput(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: '奇怪列名', value: '0603' },
          { name: 'value', value: '10k' }
        ]
      },
      db
    )
    expect(c.structural.package).toBeUndefined()
    expect(c.structural.value).toBe(10000)
    expect(c.metadata.unknownColumns).toEqual(['奇怪列名'])
    expect(c.textTokens).not.toContain('0603')
    expect(c.tokens).not.toContain('0603')
    expect(c.items).toContainEqual({ kind: 'METADATA', field: '奇怪列名', raw: '0603' })
    expect(c.items.some((item) => item.raw === '0603' && item.kind === 'TEXT_RELEVANCE')).toBe(false)
  })

  it('未知列、数量与编号字段不贡献类别检测证据', () => {
    const text = structuredCategoryDetectionText([
      { name: '奇怪列名', value: '10k' },
      { name: 'quantity', value: '1000' },
      { name: 'itemNumber', value: 'GR0402F10KTAG00' },
      { name: 'category', value: 'MLCC' },
      { name: 'description', value: '100nF 0603 X7R' }
    ])
    expect(text).toBe('MLCC 100nF 0603 X7R')
    expect(evaluateMaterialLibraryText(text).understanding.category).toBe('mlcc')
  })
})

describe('随包可信库端到端（不得整批无结果 / 跨类别不返回）', () => {
  it('上报 BOM 长行的结构化等价字段经 V2 BOM 入口返回 4K7 候选（metadata 不阻断）', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'bom',
      input: { context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields: REPORTED_FIELDS }
    })
    expect(generatedPns(decisions).some((pn) => /^GR0402J4K7/.test(pn))).toBe(true)
  })

  it('整行其它类别料号保留为来源身份，不因类别标注变成候选', () => {
    const asResistor = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'resistor', text: 'LQH32PN100MGR0' })
    const asInductor = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'inductor', text: 'LQH32PN100MGR0' })
    expect(asResistor.decisions).toEqual([])
    expect(asInductor.sourcePns).toContain('LQH32PN100MGR0')
    expect(asInductor.decisions).toEqual([]) // 源料号保留为来源身份，不伪装成有核心规格的目标候选
  })
})

describe('精确料号与描述冲突：只记录 conflict，不决定权威来源', () => {
  it('整行精确料号 + 描述冲突时保留来源和 conflict，不将来源提升为候选', () => {
    const c = classifyMaterialInput(
      { context: 'FULL_BOM_ROW', category: 'resistor', text: 'GR0402F10KTAG00,0603' },
      db
    )
    expect(c.partNumberTokens).toContain('GR0402F10KTAG00')
    const conflict = c.conflicts.find((x) => x.kind === 'partNumberVsDescription')
    expect(conflict).toBeDefined()
    expect(conflict?.detail).toBe('同时检测到料号和描述中的规格，请核对两者是否一致')
    // 源身份保留为来源；冲突和缺失核心规格不会被转成候选事实。
    const matches = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'resistor', text: 'GR0402F10KTAG00,0603' }, db)
    expect(matches.sourcePns).toContain('GR0402F10KTAG00')
    expect(matches.classification?.conflicts.some((conflict) => conflict.kind === 'partNumberVsDescription')).toBe(true)
    expect(matches.decisions).toEqual([])
  })
})

/** 条目集合中是否存在 raw 文本对应的分类项（用于断言 metadata 不进入 TEXT_RELEVANCE） */
function sameEntry(
  c: ReturnType<typeof classifyMaterialInput>,
  raw: string
): boolean {
  return c.items.some((i) => i.raw === raw && (i.kind === 'TEXT_RELEVANCE' || i.kind === 'STRUCTURAL'))
}
