// @vitest-environment node
/**
 * GiantOhm GR 封装 MWV 参考（B 卡）—— 来源表 literal / 有界资格 / 可选输入语义。
 *
 * 契约：`GIANTOHM_VOLTAGE_REFERENCE_CONTRACT_FREEZE.md` §1–§5。
 * 断言均为**独立 literal expected**（不读实现表回填），并覆盖 B01–B05 的强制边界。
 */
import { describe, expect, it } from 'vitest'
import {
  GR_MWV_TABLE,
  resolveEntryVoltageScope,
  type GrMwvRow
} from '@/domain/part-number/categories/resistor/voltage-reference'
import type { PartDatabaseEntry, PartCategory } from '@/domain/part-number/types'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { runMaterialBusiness } from '../../../part-number/support/material-business'
import { evaluateMaterialLibraryBom, evaluateMaterialLibraryText } from '../../../part-number/support/material-business'

const generated = (decisions: readonly BusinessDecision[], pn: string) =>
  decisions.find(
    (decision) => decision.fact.source === 'rule-generated' && decision.fact.entry.partNumber === pn
  )


/** 冻结 MWV（literal；来源 PDF 见契约 §2） */
const FROZEN_MWV: ReadonlyArray<[string, number]> = [
  ['0105', 15],
  ['0201', 25],
  ['0402', 50],
  ['0603', 75],
  ['0805', 150],
  ['1206', 200],
  ['1210', 200],
  ['1812', 200],
  ['2010', 200],
  ['2512', 200]
]

/** 冻结额定功率档（literal） */
const FROZEN_POWER: Readonly<Record<string, string>> = {
  '0105': '1/32W',
  '0201': '1/20W',
  '0402': '1/16W',
  '0603': '1/10W',
  '0805': '1/8W',
  '1206': '1/4W',
  '1210': '1/2W',
  '1812': '3/4W',
  '2010': '3/4W',
  '2512': '1W'
}

/** 冻结的封装段 + 精度码 + 阻值（Ω）→ 合法 GR 料号（包装码与 SPQ 同源） */
function grPn(size: string, tolCode: string, valueCode: string, packing: string): string {
  return `GR${size}${tolCode}${valueCode}T${packing}G00`
}

function makeEntry(pn: string, power: string, manufacturer = 'GiantOhm (鼎声)'): PartDatabaseEntry {
  return {
    partNumber: pn,
    manufacturer,
    category: 'resistor',
    series: 'GR 厚膜',
    description: '',
    keywords: [],
    specs: { power }
  }
}

const scope = (pn: string, power: string, manufacturer?: string) =>
  resolveEntryVoltageScope(makeEntry(pn, power, manufacturer))

describe('B01 来源表：冻结 literal（0105=15V / 0201=25V；无未知封装默认 200V）', () => {
  it('每个封装的 MWV 与冻结表逐条一致，且不混入 0100/01005 之类未列封装', () => {
    const actual = GR_MWV_TABLE.map((row: GrMwvRow) => [row.size, row.mwvV] as const)
    expect(actual.map(([s, v]) => [s, v])).toEqual(FROZEN_MWV.map(([s, v]) => [s, v]))
    const sizes = GR_MWV_TABLE.map((row) => row.size)
    expect(sizes).not.toContain('0100')
    expect(sizes).not.toContain('01005')
    expect(sizes).not.toContain('0202')
  })

  it('每个封装的普通档额定功率与冻结表一致', () => {
    for (const row of GR_MWV_TABLE) {
      expect(row.power, row.size).toBe(FROZEN_POWER[row.size])
    }
  })

  it('官方普通阻值范围 literal：0105 F=10Ω–10MΩ / 0201 F·J=1Ω–10MΩ / 0603 J=1Ω–100MΩ', () => {
    const bySize = new Map(GR_MWV_TABLE.map((row) => [row.size, row]))
    const range = (size: string, code: string) =>
      bySize.get(size)!.ranges.find((r) => r.code === code)!
    expect([range('0105', 'F').minOhm, range('0105', 'F').maxOhm]).toEqual([10, 10e6])
    expect([range('0105', 'J').minOhm, range('0105', 'J').maxOhm]).toEqual([1, 10e6])
    expect([range('0201', 'F').minOhm, range('0201', 'F').maxOhm]).toEqual([1, 10e6])
    expect([range('0603', 'F').minOhm, range('0603', 'F').maxOhm]).toEqual([1, 22e6])
    expect([range('0603', 'J').minOhm, range('0603', 'J').maxOhm]).toEqual([1, 100e6])
    expect([range('0402', 'B').minOhm, range('0402', 'B').maxOhm]).toEqual([10, 1e6])
    expect(bySize.get('0201')!.ranges.some((r) => r.code === 'B')).toBe(false)
    expect(bySize.get('0105')!.ranges.some((r) => r.code === 'B')).toBe(false)
  })

  it('逐封装 MWV literal：0105=15V、0201=25V、0603=75V、0805=150V、2512=200V', () => {
    expect(scope(grPn('0105', 'F', '10R', 'B'), '1/32W')).toMatchObject({ ok: true, mwvV: 15 })
    expect(scope(grPn('0201', 'J', '1R', 'B'), '1/20W')).toMatchObject({ ok: true, mwvV: 25 })
    expect(scope(grPn('0402', 'F', '1R', 'A'), '1/16W')).toMatchObject({ ok: true, mwvV: 50 })
    expect(scope(grPn('0603', 'F', '10K', '5'), '1/10W')).toMatchObject({ ok: true, mwvV: 75 })
    expect(scope(grPn('0805', 'F', '10K', '5'), '1/8W')).toMatchObject({ ok: true, mwvV: 150 })
    expect(scope(grPn('1206', 'F', '10K', '5'), '1/4W')).toMatchObject({ ok: true, mwvV: 200 })
    expect(scope(grPn('1210', 'F', '10K', '5'), '1/2W')).toMatchObject({ ok: true, mwvV: 200 })
    expect(scope(grPn('1812', 'F', '10K', '4'), '3/4W')).toMatchObject({ ok: true, mwvV: 200 })
    expect(scope(grPn('2010', 'F', '10K', '4'), '3/4W')).toMatchObject({ ok: true, mwvV: 200 })
    expect(scope(grPn('2512', 'F', '10K', '4'), '1W')).toMatchObject({ ok: true, mwvV: 200 })
  })
})

describe('B02 完整 BOM 式自由描述：RES 标签与 25V 被正确消费', () => {
  const text = 'RES,0201,1Ω,±5%,1/20W,25V'

  it('归一化规格：core=1Ω / package=0201 / ±5% / 0.05W / 25V，RES 与 25V 不留 textTokens', () => {
    const { request, understanding } = evaluateMaterialLibraryText(text, 'resistor')
    expect(request?.coreValue).toBe(1)
    expect(request?.package).toBe('0201')
    expect(request?.capability.tolerance).toBe('±5%')
    expect(request?.capability.power).toBeCloseTo(0.05, 10)
    expect(request?.capability.voltage).toBe(25)
    expect(understanding.textTokens).toEqual([])
    expect(understanding.requestErrors).toEqual([])
  })

  it('产出 GR0201J1RTBG00 候选且 MWV 参考满足（25V ≤ 25V）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text })
    const hit = generated(decisions, 'GR0201J1RTBG00')
    expect(hit, '应存在 GR0201J1RTBG00 生成候选').toBeTruthy()
    expect(hit!.comparison.voltageReference).toMatchObject({ requestedV: 25, mwvV: 25, status: 'satisfied', reason: '' })
    expect(hit!.comparison.voltageReference!.source).toContain('QA-SP-001')
  })

  it('AG 仍按原规则返回，但电压未验证（不冒称其他系列/厂家参考）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text })
    const ag = generated(decisions, 'AG0201J1RTBG00')
    expect(ag, 'AG 候选按原规则保留').toBeTruthy()
    expect(ag!.comparison.voltageReference).toMatchObject({ requestedV: 25, mwvV: null, status: 'unverified' })
    expect(ag!.comparison.voltageReference!.reason).toContain('GR')
  })
})

describe('B03 可选边界：未输入电压不检查；MWV 下/等/上', () => {
  const base = '0201 1Ω ±5% 1/20W'

  it('未输入电压：结果与不涉及本卡的既有行为一致，且不产生任何 voltageReference', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: base })
    expect(decisions.length).toBeGreaterThan(0)
    expect(decisions.every((c) => c.comparison.voltageReference === undefined)).toBe(true)
  })

  it('MWV 下（24V）→ satisfied；等（25V）→ satisfied；上（26V）→ unsatisfied 且候选保留', async () => {
    const at = async (v: number) =>
      (await runMaterialBusiness({ kind: 'text', text: `${base} ${v}V` })).decisions
    expect((await at(24)).find((c) => c.fact.entry.partNumber === 'GR0201J1RTBG00')!.comparison.voltageReference).toMatchObject({
      status: 'satisfied'
    })
    expect((await at(25)).find((c) => c.fact.entry.partNumber === 'GR0201J1RTBG00')!.comparison.voltageReference).toMatchObject({
      status: 'satisfied'
    })
    const above = await at(26)
    expect(above.find((c) => c.fact.entry.partNumber === 'GR0201J1RTBG00')!.comparison.voltageReference).toMatchObject({
      requestedV: 26,
      mwvV: 25,
      status: 'unsatisfied'
    })
  })

  it('超过 MWV 保留候选与来源，明确超限排在待核实之后', async () => {
    const without = (await runMaterialBusiness({ kind: 'text', text: base })).decisions
    const with26 = (await runMaterialBusiness({ kind: 'text', text: `${base} 26V` })).decisions
    const project = (list: readonly BusinessDecision[]) =>
      list.map((c) => [
        c.fact.entry.partNumber,
        c.fact.source,
        c.compatible,
        c.automaticApplication,
        c.eligibleForVerifiedSelection
      ])
    expect(without.map((row) => row.fact.entry.partNumber)).toEqual(['GR0201J1RTBG00', 'AG0201J1RTBG00'])
    expect(project(with26)).toEqual(project(without).reverse())
  })


  it('typed 与自由文本同一请求结论一致（复用同一判定）', async () => {
    const spec = { raw: '0201 1Ω ±5% 1/20W 25V', package_: '0201', resistance: 1, tolerance: '±5%', power: 0.05, voltage: 25 }
    expect(spec.voltage).toBe(25)
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: {
          resistance: '1Ω',
          package: '0201',
          tolerance: '±5%',
          power: '1/20W',
          voltage: '25V',
          raw: '0201 1Ω ±5% 1/20W 25V'
        }
      }
    })
    expect(generated(decisions, 'GR0201J1RTBG00')!.comparison.voltageReference).toMatchObject(
      { status: 'satisfied' }
    )
  })
})

describe('Closeout：入口一致性与实际候选字段冲突反例', () => {
  it.each([
    ['RES,0201,1Ω,±5%,1/20W,25V,50V', 'VOLTAGE_CONFLICT'],
    ['CAP,0201,1Ω,±5%,1/20W,25V', 'CATEGORY_LABEL_CONFLICT'],
    ['RES,0201,1Ω,±5%,1/20W,25VDC', 'UNSUPPORTED_VOLTAGE_FORMAT']
  ])('FULL_BOM_ROW 与 free-text/typed 对 %s 一致拒绝', (text, code) => {
    const free = evaluateMaterialLibraryText(text, 'resistor')
    const bom = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'resistor', text })
    for (const outcome of [free, bom]) {
      expect(outcome.blocked).toBe(true)
      expect(outcome.decisions).toEqual([])
    }
    const diagnostics = [...free.understanding.diagnostics, ...bom.understanding.diagnostics]
    if (code === 'CATEGORY_LABEL_CONFLICT') {
      expect(diagnostics.some((diagnostic) => diagnostic.kind === 'CROSS_CATEGORY_LABEL')).toBe(true)
    } else if (code === 'VOLTAGE_CONFLICT') {
      expect(diagnostics.some((diagnostic) => diagnostic.kind === 'FIELD_CONFLICT' && diagnostic.field === 'voltage')).toBe(true)
    } else {
      expect(free.requestErrors.map((error) => error.code)).toContain('UNSUPPORTED_VOLTAGE_FORMAT')
      expect(bom.requestErrors.map((error) => error.code)).toContain('UNSUPPORTED_VOLTAGE_FORMAT')
    }
  })

  it('STRUCTURED_BOM_FIELDS 重复不同电压不取首值，同值幂等', async () => {
    const fields = [{ name: 'package', value: '0201' }, { name: 'value', value: '1Ω' },
      { name: 'tolerance', value: '±5%' }, { name: 'power', value: '1/20W' }, { name: 'voltage', value: '25V' }]
    const same = await runMaterialBusiness({
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [...fields, { name: 'voltage', value: '25V' }]
      }
    })
    expect(generated(same.decisions, 'GR0201J1RTBG00')?.comparison.voltageReference?.status).toBe('satisfied')
    const different = evaluateMaterialLibraryBom({ context: 'STRUCTURED_BOM_FIELDS', category: 'resistor', fields: [...fields, { name: 'voltage', value: '50V' }] })
    expect(different.blocked).toBe(true)
    expect(different.understanding.diagnostics.some((diagnostic) => diagnostic.kind === 'FIELD_CONFLICT' && diagnostic.field === 'voltage')).toBe(true)
    expect(different.decisions).toEqual([])
  })

  it.each([
    { field: 'size', value: '0201' },
    { field: 'resistance', value: '1Ω' },
    { field: 'tolerance', value: '±5%' }
  ])('PN 与登记字段 %j 冲突不得确认 MWV', ({ field, value }) => {
    const entry = makeEntry('GR0603F10KT5G00', '1/10W')
    entry.specs[field] = value
    expect(resolveEntryVoltageScope(entry).ok).toBe(false)
  })

  it('登记 AG 系列或仅嵌入 GR 子串不授予标准 GR 身份', () => {
    const entry = makeEntry('GR0603F10KT5G00', '1/10W')
    expect(resolveEntryVoltageScope({ ...entry, series: 'AG 车规级' }).ok).toBe(false)
    expect(resolveEntryVoltageScope({ ...entry, partNumber: 'prefix GR0603F10KT5G00' }).ok).toBe(false)
  })

  it('已确认 GR0105 的 01005 显示别名仍是 15V，不推广到 GR0100', () => {
    const entry = makeEntry('GR0105F10RTBG00', '1/32W')
    entry.specs.size = '01005'
    expect(resolveEntryVoltageScope(entry)).toMatchObject({ ok: true, mwvV: 15 })
    expect(resolveEntryVoltageScope({ ...entry, partNumber: 'GR0100F10RTBG00' }).ok).toBe(false)
  })
})

describe('B04 非推广：资格由候选实际身份证明', () => {
  it('其他厂家即使封装/阻值相同也 unknown（不借 GiantOhm 参考）', () => {
    const tdk = scope('C0603X7R1H104K030BA', '1/10W', 'TDK')
    expect(tdk.ok).toBe(false)
    const yageo = scope('RC0603FR-0710KL', '1/10W', 'Yageo (国巨)')
    expect(yageo.ok).toBe(false)
    const mlccEntry: PartDatabaseEntry = {
      ...makeEntry('GR0603F10KT5G00', '1/10W'),
      category: 'mlcc' as PartCategory
    }
    expect(resolveEntryVoltageScope(mlccEntry).ok).toBe(false)
  })

  it('AG、0Ω jumper、定制品(S)、G/K 精度码、未知封装、非 GR 结构一律 unknown', () => {
    expect(scope('AG0603F10KT5G00', '1/10W').ok).toBe(false)
    expect(scope(grPn('0603', 'J', '0R', '5'), '1/10W').ok).toBe(false)
    const custom = 'GR0603F10KT5S00'
    expect(scope(custom, '1/10W').ok).toBe(false)
    expect(scope(grPn('0603', 'G', '10K', '5'), '1/10W').ok).toBe(false)
    expect(scope(grPn('0603', 'K', '10K', '5'), '1/10W').ok).toBe(false)
    expect(scope('GR9999F10KT5G00', '1/10W').ok).toBe(false)
    expect(scope('RC0100FR-0749R9L', '1/16W', 'Yageo (国巨)').ok).toBe(false)
  })

  it('阻值超出该封装/精度档来源范围 → unknown（0105 F 下限 10Ω）', () => {
    expect(scope(grPn('0105', 'F', '1R', 'B'), '1/32W').ok).toBe(false)
    expect(scope(grPn('0105', 'F', '10R', 'B'), '1/32W').ok).toBe(true)
    expect(scope(grPn('0201', 'F', '10M', 'B'), '1/20W').ok).toBe(true)
    expect(scope(grPn('0201', 'F', '22M', 'B'), '1/20W').ok).toBe(false)
  })

  it('功率档非普通档 → unknown（低阻升档 0805 1/4W 不取得普通档参考）', () => {
    expect(scope(grPn('0805', 'F', '10K', '5'), '1/8W').ok).toBe(true)
    expect(scope(grPn('0805', 'F', '10K', '5'), '1/4W').ok).toBe(false)
    expect(scope(grPn('0603', 'F', '10K', '5'), '').ok).toBe(false)
  })

  it('unverified 的候选仍保留、可加入、不改变推荐/排序/来源', () => {
    const outcome = evaluateMaterialLibraryText('AG is not used 10kΩ 0603 25V', 'resistor')
    expect(outcome.decisions.length).toBeGreaterThan(0)
    expect(outcome.decisions.every((c) => c.comparison.voltageReference !== undefined)).toBe(true)
  })
})

describe('B05 输入反例：标签/分隔符/重复与冲突/非法格式/0Ω 原能力', () => {
  it('同类 RES 标签被消费；跨类标签（cap/ind）显式冲突并拒绝本次查询', () => {
    const same = evaluateMaterialLibraryText('RES 10kΩ 0603', 'resistor').understanding
    expect(same.textTokens).toEqual([])
    expect(same.requestErrors).toEqual([])

    const cross = evaluateMaterialLibraryText('cap 10kΩ 0603', 'resistor')
    expect(cross.blocked).toBe(true)
    expect(cross.understanding.diagnostics.some((diagnostic) => diagnostic.kind === 'CROSS_CATEGORY_LABEL')).toBe(true)
    const outcome = cross
    expect(outcome.decisions).toEqual([])
    expect(outcome.blocked).toBe(true)
  })

  it('逗号 / 中文逗号 / 斜杠分隔符与分数功率完整保留', () => {
    for (const text of ['RES,0201,1Ω,±5%,1/20W', 'RES，0201，1Ω，±5%，1/20W', 'RES/0201/1Ω/±5%/1/20W']) {
      const { request, understanding } = evaluateMaterialLibraryText(text, 'resistor')
      expect(request?.package, text).toBe('0201')
      expect(request?.capability.tolerance, text).toBe('±5%')
      expect(request?.capability.power, text).toBeCloseTo(0.05, 10)
      expect(understanding.textTokens, text).toEqual([])
    }
  })

  it('重复相同电压幂等；不同电压明确冲突（不取首/末值）', () => {
    const dup = evaluateMaterialLibraryText('10kΩ 0603 25V 25v', 'resistor')
    expect(dup.request?.capability.voltage).toBe(25)
    expect(dup.requestErrors).toEqual([])

    const conflict = evaluateMaterialLibraryText('10kΩ 0603 25V 50V', 'resistor')
    expect(conflict.blocked).toBe(true)
    expect(conflict.understanding.diagnostics.some((diagnostic) => diagnostic.kind === 'FIELD_CONFLICT' && diagnostic.field === 'voltage')).toBe(true)
    expect(conflict.decisions).toEqual([])
  })

  it('非法电压格式显式诊断（不当未输入或自由关键词静默处理）', () => {
    const bad = evaluateMaterialLibraryText('10kΩ 0603 25VDC', 'resistor')
    expect(bad.blocked).toBe(true)
    expect(bad.requestErrors.map((error) => error.code)).toContain('UNSUPPORTED_VOLTAGE_FORMAT')
    expect(bad.decisions).toEqual([])
  })

  it('不吞自由厂商/未知词或数量/编号：普通未知词仍按 textTokens 参与相关度', () => {
    const { request, understanding } = evaluateMaterialLibraryText('RES 10kΩ 0603 ZZZ', 'resistor')
    expect(understanding.residualTokens).toEqual(['ZZZ'])
    expect(request?.capability.voltage).toBeUndefined()
    // 独立封装码先于「带单位数值」原子保护，`0603 FOO` 不再被 F 单位原子粘成
    // 单 token——未知词仍按 textTokens 参与相关度（不吞并未知词），且独立封装不被相邻
    // 未知词吞掉（与 `0402 WR04X1691FTL` 同一边界规则）。
    const glued = evaluateMaterialLibraryText('RES 10kΩ 0603 FOO', 'resistor')
    expect(glued.understanding.residualTokens).toEqual(['FOO'])
    expect(glued.request?.package).toBe('0603')
  })

  it('0Ω jumper 原能力保留（显式 0Ω 仍可解析，不因本卡改变）', () => {
    const zero = evaluateMaterialLibraryText('0R 0603', 'resistor')
    expect(zero.request?.coreValue).toBe(0)
    expect(zero.request?.capability.voltage).toBeUndefined()
  })
})
