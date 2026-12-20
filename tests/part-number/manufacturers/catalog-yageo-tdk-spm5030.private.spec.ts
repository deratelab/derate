/**
 * Yageo RC/CC 与 TDK SPM5030 样本：独立规格、解析与查询验证。
 *
 * 现行扩展边界：`docs/architecture.md#extension-contract`
 * （历史批次包含 5 条 = 2 resistor + 2 inductor + 1 mlcc）。
 *
 * 每条给出经原厂 exact-PN 资料核对的独立 expected，真实运行 `parsePartNumber`，
 * 并断言 catalog 落库字段、去重与代表查询；负例覆盖 hard conflict / 能力不足。
 *
 * 来源与核对日期（2026-09-28 / 2026-09-29）：
 * - R2 Yageo RC0603FR-07100RL → 100 Ohms / 1% / 0603-1608 / 0.1 W (70C)
 * - R2 Yageo RC0603FR-0747KL  → 47 kOhms / 1% / 0603-1608 / 0.1 W (70C)
 * - L2 TDK SPM5030T-1R5M      → 1.5μH ±20% / L5.20±0.30 W5.00±0.30 H3.00 Max. / DCR 16.8mΩ typ
 * - L2 TDK SPM5030T-3R3M      → 3.3μH ±20% / L5.20±0.30 W5.00±0.30 H3.00 Max. / DCR 26.8mΩ typ
 * - M2 Yageo CC0603KRX7R9BB224 → 0.22 uF / 10% / 50 VDC / X7R / 0603-1608
 *
 * 单位约定（沿用仓库既有书写）：
 * - 原厂 `0.1 W (70C)` → `1/10W`；
 * - 原厂 `0.22 uF` → `220nF`、`10%` → `±10%`；
 * - TDK `5030` 是 type code，名义 L×W footprint 为 `5.2×5.0mm`（H 3.0mm max 不入 size 槽）。
 *
 * 电流字段：TDK 原厂只给 L Change / Temperature Rise 两个测试条件电流，
 * 与仓库 `ratedCurrent`（能力四维模型中的 rated）语义未冻结映射，故 L2 两条
 * `specs.ratedCurrent` 留空，仅在测试中断言其「未填写」，不造值。
 *
 * 本文件不断言 parser 行为变更：R2 / L2 / M2 五条均由既有规则解析，未修改 parser。
 */
import { describe, expect, it } from 'vitest'
import { expectExactQueryFirst, expectUniqueCatalogEntries } from '../../support/catalog-assertions'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryRequest, evaluateMaterialLibraryText } from '../support/historical-material-business'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'

/** 代表查询走正式查询入口（硬约束口径不变） */
/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
const exactQueryPn = (category: PartCategory, partNumber: string) =>
  evaluateMaterialLibraryRequest(
    { category, exactPartNumber: partNumber, textTokens: [], capability: {} },
    partDatabase,
    'identity'
  ).page(0, 100).map((decision) => decision.fact.entry.partNumber)

const queryPn = (category: PartCategory, text: string) =>
  evaluateMaterialLibraryText(text, category).decisions.map((decision) => decision.fact.entry.partNumber)

// ═══════════════════════════════════════════════════════════════
// R2 — resistor / Yageo / RC（2 条）
// ═══════════════════════════════════════════════════════════════

interface ResistorCase {
  partNumber: string
  verifiedAt: string
  source: { resistance: string; tolerance: string; caseCode: string; power: string }
  parsed: { resistance: string; tolerance: string; size: string; power: string }
  catalog: { resistance: string; tolerance: string; size: string; power: string }
}

const RESISTOR_CASES: ResistorCase[] = [
  {
    partNumber: 'RC0603FR-07100RL',
    verifiedAt: '2026-09-29',
    source: { resistance: '100 Ohms', tolerance: '1%', caseCode: '0603 / 1608', power: '0.1 W (70C)' },
    parsed: { resistance: '100 Ω', tolerance: '±1%', size: '0603', power: '1/10W' },
    catalog: { resistance: '100Ω', tolerance: '±1%', size: '0603', power: '1/10W' }
  },
  {
    partNumber: 'RC0603FR-0747KL',
    verifiedAt: '2026-09-29',
    source: { resistance: '47 kOhms', tolerance: '1%', caseCode: '0603 / 1608', power: '0.1 W (70C)' },
    parsed: { resistance: '47 kΩ', tolerance: '±1%', size: '0603', power: '1/10W' },
    catalog: { resistance: '47kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
  }
]

/** 归一：去空格 + 去小数尾零（4.70 → 4.7），单位与量级保持严格一致 */
const norm = (s: string) =>
  s
    .replace(/\s+/g, '')
    .replace(/(\d+\.\d*?)0+(?=\D|$)/, '$1')
    .replace(/\.(?=\D|$)/, '')

describe('Yageo RC 扩容：真实 parser 核心值验收', () => {
  it.each(RESISTOR_CASES)('$partNumber 解析出已验证核心值（非空且正确）', ({ partNumber, parsed: expected }) => {
    const parsed = parsePartNumber(partNumber)
    expect(parsed, `${partNumber} 未被任何规则解析`).not.toBeNull()
    expect(parsed?.category).toBe('resistor')
    expect(parsed?.manufacturer).toBe('Yageo (国巨)')

    const param = (name: string) => parsed?.params.find((p) => p.name === name)?.value
    expect(param('阻值'), `${partNumber} 阻值`).toBe(expected.resistance)
    expect(param('精度'), `${partNumber} 精度`).toBe(expected.tolerance)
    expect(param('封装'), `${partNumber} 封装`).toContain(expected.size)
    expect(param('功率'), `${partNumber} 功率`).toBe(expected.power)
  })

  it.each(RESISTOR_CASES)('$partNumber catalog 字段与解析结果一致且来源已核对', ({ partNumber, catalog: expected, verifiedAt }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)
    expect(entry, `${partNumber} 未入库`).toBeDefined()
    expect(entry?.category).toBe('resistor')
    expect(entry?.manufacturer).toBe('Yageo (国巨)')
    expect(entry?.series).toBe('RC0603')
    expect(entry?.specs.resistance).toBe(expected.resistance)
    expect(entry?.specs.tolerance).toBe(expected.tolerance)
    expect(entry?.specs.size).toBe(expected.size)
    expect(entry?.specs.power).toBe(expected.power)
    expect(verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each(RESISTOR_CASES)('$partNumber catalog 与 parser 的数值语义等价（仅书写空格/尾零差异）', ({ partNumber, catalog: c, parsed: p }) => {
    expect(norm(c.resistance), `${partNumber} 阻值`).toBe(norm(p.resistance))
    expect(norm(c.tolerance), `${partNumber} 精度`).toBe(norm(p.tolerance))
    expect(norm(c.size), `${partNumber} 封装`).toBe(norm(p.size))
    expect(norm(c.power), `${partNumber} 功率`).toBe(norm(p.power))
  })

  it('两条均无重复料号（大小写与首尾空白归一后仍唯一）', () => {
    expectUniqueCatalogEntries(partDatabase, RESISTOR_CASES)
  })
})

describe('Yageo RC 扩容：代表查询与负例验收', () => {
  it.each(RESISTOR_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('resistor', partNumber), partNumber)
  })

  it('新阻值关键词查询可检出目标条目', () => {
    expect(queryPn('resistor', '100Ω 0603 1%')).toContain('RC0603FR-07100RL')
    expect(queryPn('resistor', '47kΩ 0603 1%')).toContain('RC0603FR-0747KL')
  })

  it('同值不同 PN 可并存（不按规格去重），且不引入同 PN 重复行', () => {
    const hundredR = partDatabase.filter((e) => e.specs.resistance === '100Ω')
    const pns = hundredR.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })

  it('100Ω 与 47kΩ 是两个不同阻值，不混淆', () => {
    const hundred = partDatabase.find((e) => e.partNumber === 'RC0603FR-07100RL')
    const fortySevenK = partDatabase.find((e) => e.partNumber === 'RC0603FR-0747KL')
    expect(hundred?.specs.resistance).toBe('100Ω')
    expect(fortySevenK?.specs.resistance).toBe('47kΩ')
    expect(norm(hundred!.specs.resistance!)).not.toBe(norm(fortySevenK!.specs.resistance!))
  })

  it('显式封装冲突的 hard constraint 过滤目标（0603 请求不命中 0805 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'RC0603FR-07100RL')!
    const request: CandidateRequest = {
      category: 'resistor',
      package: '0805',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('正确封装的 hard constraint 通过目标', () => {
    const target = partDatabase.find((e) => e.partNumber === 'RC0603FR-07100RL')!
    const request: CandidateRequest = {
      category: 'resistor',
      coreValue: 100,
      package: '0603',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════════════
// L2 — inductor / TDK / SPM5030（2 条）
//
// 尺寸语义沿用 TDK_SPM_SIZE_SEMANTICS 冻结口径：`系列` 保留 SPM，
// `尺寸` 统一名义 L×W `5.2×5.0mm`；H 3.0mm Max. 仅作独立说明。
// ═══════════════════════════════════════════════════════════════

interface InductorCase {
  partNumber: string
  verifiedAt: string
  source: { inductance: string; tolerance: string; lxw: string; height: string; dcrTyp: string; dcrMax: string }
  parsed: { inductance: string; tolerance: string; size: string; series: string }
  catalog: { inductance: string; tolerance: string; size: string; series: string; dcr: string }
  keywords: string[]
}

const INDUCTOR_CASES: InductorCase[] = [
  {
    partNumber: 'SPM5030T-1R5M',
    verifiedAt: '2026-09-29',
    source: {
      inductance: '1.5μH ±20% at 100kHz',
      tolerance: '±20%',
      lxw: 'L 5.20mm ±0.30mm / W 5.00mm ±0.30mm',
      height: '3.00mm Max.',
      dcrTyp: '16.8mΩ',
      dcrMax: '18.5mΩ'
    },
    parsed: { inductance: '1.5 μH', tolerance: '±20%', size: '5.2×5.0mm', series: 'SPM' },
    catalog: { inductance: '1.5μH', tolerance: '±20%', size: '5.2×5.0mm', series: 'SPM5030', dcr: '16.8mΩ' },
    keywords: ['1.5μH', '1.5uH', '1R5', '5030', '大电流', 'SPM', 'TDK']
  },
  {
    partNumber: 'SPM5030T-3R3M',
    verifiedAt: '2026-09-29',
    source: {
      inductance: '3.3μH ±20% at 100kHz',
      tolerance: '±20%',
      lxw: 'L 5.20mm ±0.30mm / W 5.00mm ±0.30mm',
      height: '3.00mm Max.',
      dcrTyp: '26.8mΩ',
      dcrMax: '29.5mΩ'
    },
    parsed: { inductance: '3.3 μH', tolerance: '±20%', size: '5.2×5.0mm', series: 'SPM' },
    catalog: { inductance: '3.3μH', tolerance: '±20%', size: '5.2×5.0mm', series: 'SPM5030', dcr: '26.8mΩ' },
    keywords: ['3.3μH', '3.3uH', '3R3', '5030', '大电流', 'SPM', 'TDK']
  }
]

describe('TDK SPM5030 扩容：真实 parser 核心值验收', () => {
  it.each(INDUCTOR_CASES)('$partNumber 解析出已验证核心值（非空且正确）', ({ partNumber, parsed: expected }) => {
    const parsed = parsePartNumber(partNumber)
    expect(parsed, `${partNumber} 未被任何规则解析`).not.toBeNull()
    expect(parsed?.category).toBe('inductor')
    expect(parsed?.manufacturer).toBe('TDK')

    const param = (name: string) => parsed?.params.find((p) => p.name === name)?.value
    expect(param('电感量'), `${partNumber} 电感量`).toBe(expected.inductance)
    expect(param('精度'), `${partNumber} 精度`).toBe(expected.tolerance)
    // 尺寸统一为名义 L×W footprint，不含高度
    expect(param('尺寸'), `${partNumber} 尺寸`).toBe(expected.size)
  })

  it.each(INDUCTOR_CASES)('$partNumber parser 的「尺寸」不含高度 3.0mm', ({ partNumber }) => {
    const size = parsePartNumber(partNumber)?.params.find((p) => p.name === '尺寸')?.value ?? ''
    expect(size).not.toContain('3.0')
    expect(size).not.toContain('5.0×3.0')
  })

  it.each(INDUCTOR_CASES)('$partNumber catalog 字段与解析结果一致且来源已核对', ({ partNumber, catalog: expected, verifiedAt }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)
    expect(entry, `${partNumber} 未入库`).toBeDefined()
    expect(entry?.category).toBe('inductor')
    expect(entry?.manufacturer).toBe('TDK')
    expect(entry?.series).toBe(expected.series)
    expect(entry?.specs.inductance).toBe(expected.inductance)
    expect(entry?.specs.tolerance).toBe(expected.tolerance)
    expect(entry?.specs.size).toBe(expected.size)
    expect(entry?.specs.dcr).toBe(expected.dcr)
    expect(verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each(INDUCTOR_CASES)('$partNumber catalog 与 parser 的数值语义等价（仅书写空格差异）', ({ partNumber, catalog: c, parsed: p }) => {
    expect(norm(c.inductance), `${partNumber} 电感量`).toBe(norm(p.inductance))
    expect(norm(c.tolerance), `${partNumber} 精度`).toBe(norm(p.tolerance))
    expect(norm(c.size), `${partNumber} 尺寸`).toBe(norm(p.size))
  })

  it.each(INDUCTOR_CASES)('$partNumber 电流字段保持未知（原厂无 ratedCurrent 语义证据）', ({ partNumber }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)!
    expect(entry.specs.ratedCurrent, `${partNumber} 不应填未证实的 ratedCurrent`).toBeUndefined()
    expect(entry.specs.saturationCurrent, `${partNumber} 不应填未证实的 saturationCurrent`).toBeUndefined()
    expect(entry.specs.rmsCurrent, `${partNumber} 不应填未证实的 rmsCurrent`).toBeUndefined()
  })

  it.each(INDUCTOR_CASES)('$partNumber keywords 与已验证感值/系列一致', ({ partNumber, keywords }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)!
    for (const kw of keywords) {
      expect(entry.keywords, `${partNumber} keywords 应含 ${kw}`).toContain(kw)
    }
  })

  it('两条均无重复料号，且与既有 SPM5030 三条并存', () => {
    expectUniqueCatalogEntries(partDatabase, INDUCTOR_CASES)
    const spm = partDatabase.filter((e) => e.series === 'SPM5030').map((e) => e.partNumber)
    expect(new Set(spm).size).toBe(spm.length)
    for (const pn of ['SPM5030T-4R7M', 'SPM5030T-1R0M', 'SPM5030T-2R2M', 'SPM5030T-1R5M', 'SPM5030T-3R3M']) {
      expect(spm, `SPM5030 系列应含 ${pn}`).toContain(pn)
    }
  })

  it('SPM5030 五条尺寸口径一致（同一 type，全为 5.2×5.0mm）', () => {
    const spm = partDatabase.filter((e) => e.series === 'SPM5030')
    expect(spm).toHaveLength(5)
    for (const e of spm) {
      expect(e.specs.size, `${e.partNumber} 尺寸应与 SPM5030 type 名义 L×W 一致`).toBe('5.2×5.0mm')
    }
  })
})

describe('TDK SPM5030 扩容：代表查询与尺寸 hard constraint 负例', () => {
  it.each(INDUCTOR_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('inductor', partNumber), partNumber)
  })

  // 「1.5μH 5030」式感值+系列码关键词检索与旧 OR token 行为不同：
  // 正式入口对裸 5030 按硬约束拒绝（见下方「不把裸 5030 当尺寸别名」负例与 tdk-spm-size.spec.ts），
  // 不为保留旧 OR 结果放宽硬约束，故该断言随旧扫描器退役。

  it.each(INDUCTOR_CASES)('$partNumber exact PN + 正确名义尺寸通过 hard constraint', ({ partNumber }) => {
    const target = partDatabase.find((e) => e.partNumber === partNumber)!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: partNumber,
      package: '5.2×5.0mm',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target], 'identity').totalCount === 1).toBe(true)
  })

  it.each(INDUCTOR_CASES)('$partNumber exact PN + 冲突尺寸被 hard constraint 过滤', ({ partNumber }) => {
    const target = partDatabase.find((e) => e.partNumber === partNumber)!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: partNumber,
      package: '5.0×3.0mm',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════════════
// M2 — mlcc / Yageo / CC（1 条）
// ═══════════════════════════════════════════════════════════════

interface MlccCase {
  partNumber: string
  verifiedAt: string
  source: { capacitance: string; tolerance: string; voltage: string; dielectric: string; caseCode: string }
  parsed: { capacitance: string; voltage: string; dielectric: string; tolerance: string; size: string }
  catalog: { capacitance: string; voltage: string; size: string; dielectric: string; tolerance: string }
}

const MLCC_CASES: MlccCase[] = [
  {
    partNumber: 'CC0603KRX7R9BB224',
    verifiedAt: '2026-09-29',
    source: { capacitance: '0.22 uF', tolerance: '10%', voltage: '50 VDC', dielectric: 'X7R', caseCode: '0603 / 1608' },
    parsed: { capacitance: '220nF', voltage: '50V', dielectric: 'X7R', tolerance: '±10%', size: '0603' },
    catalog: { capacitance: '220nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' }
  }
]

describe('Yageo CC 扩容：真实 parser 核心值验收', () => {
  it.each(MLCC_CASES)('$partNumber 解析出已验证核心值（非空且正确）', ({ partNumber, parsed: expected }) => {
    const parsed = parsePartNumber(partNumber)
    expect(parsed, `${partNumber} 未被任何规则解析`).not.toBeNull()
    expect(parsed?.category).toBe('mlcc')
    expect(parsed?.manufacturer).toBe('Yageo (国巨)')

    const param = (name: string) => parsed?.params.find((p) => p.name === name)?.value
    expect(param('容值'), `${partNumber} 容值`).toBe(expected.capacitance)
    expect(param('耐压'), `${partNumber} 耐压`).toBe(expected.voltage)
    expect(param('介质'), `${partNumber} 介质`).toContain(expected.dielectric)
    expect(param('精度'), `${partNumber} 精度`).toBe(expected.tolerance)
    expect(param('封装'), `${partNumber} 封装`).toContain(expected.size)
  })

  it.each(MLCC_CASES)('$partNumber catalog 字段与解析结果一致且来源已核对', ({ partNumber, catalog: expected, verifiedAt }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)
    expect(entry, `${partNumber} 未入库`).toBeDefined()
    expect(entry?.category).toBe('mlcc')
    expect(entry?.manufacturer).toBe('Yageo (国巨)')
    expect(entry?.series).toBe('CC')
    expect(entry?.specs.capacitance).toBe(expected.capacitance)
    expect(entry?.specs.voltage).toBe(expected.voltage)
    expect(entry?.specs.size).toBe(expected.size)
    expect(entry?.specs.dielectric).toBe(expected.dielectric)
    expect(entry?.specs.tolerance).toBe(expected.tolerance)
    expect(verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each(MLCC_CASES)('$partNumber catalog 与 parser 的数值语义等价', ({ partNumber, catalog: c, parsed: p }) => {
    expect(norm(c.capacitance), `${partNumber} 容值`).toBe(norm(p.capacitance))
    expect(norm(c.voltage), `${partNumber} 耐压`).toBe(norm(p.voltage))
    expect(norm(c.size), `${partNumber} 封装`).toBe(norm(p.size))
    expect(norm(c.dielectric), `${partNumber} 介质`).toBe(norm(p.dielectric))
    expect(norm(c.tolerance), `${partNumber} 精度`).toBe(norm(p.tolerance))
  })

  it('无重复料号（大小写与首尾空白归一后仍唯一）', () => {
    expectUniqueCatalogEntries(partDatabase, MLCC_CASES)
  })
})

describe('Yageo CC 扩容：代表查询与负例验收', () => {
  it.each(MLCC_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('mlcc', partNumber), partNumber)
  })

  it('新容值关键词查询可检出目标条目', () => {
    expect(queryPn('mlcc', '220nF 0603 50V X7R')).toContain('CC0603KRX7R9BB224')
  })

  it('新容值与既有 CC0603 同族容值并存，不互相覆盖', () => {
    const cc0603 = partDatabase.filter((e) => e.series === 'CC' && e.specs.size === '0603')
    const caps = cc0603.map((e) => e.specs.capacitance)
    for (const cap of ['4.7nF', '22nF', '47nF', '100nF', '220nF']) {
      expect(caps, `0603 CC 系列应含 ${cap}`).toContain(cap)
    }
    const pns = cc0603.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })

  it('显式尺寸冲突的 hard constraint 过滤目标（0805 请求不命中 0603 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB224')!
    const request: CandidateRequest = {
      category: 'mlcc',
      package: '0805',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('显式介质冲突的 hard constraint 过滤目标（C0G 请求不命中 X7R 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB224')!
    const request: CandidateRequest = {
      category: 'mlcc',
      package: '0603',
      dielectric: 'C0G',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('正确尺寸 + 介质的 hard constraint 通过目标', () => {
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB224')!
    const request: CandidateRequest = {
      category: 'mlcc',
      coreValue: 2.2e-7,
      package: '0603',
      dielectric: 'X7R',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════════════
// 跨品类：既有条目无回归
// ═══════════════════════════════════════════════════════════════

describe('样本 跨品类无回归', () => {
  it('既有 SPM5030T-4R7M 尺寸语义未回退', () => {
    const entry = partDatabase.find((e) => e.partNumber === 'SPM5030T-4R7M')!
    expect(entry.specs.size).toBe('5.2×5.0mm')
    expect(parsePartNumber('SPM5030T-4R7M')?.params.find((p) => p.name === '尺寸')?.value).toBe('5.2×5.0mm')
  })

  it('SLICE_01 已入库条目仍可解析与检索', () => {
    for (const [pn, category] of [
      ['RC0603FR-071KL', 'resistor'],
      ['RC0603FR-074K7L', 'resistor'],
      ['RC0805FR-07100KL', 'resistor'],
      ['CC0603KRX7R9BB472', 'mlcc'],
      ['CC0603KRX7R9BB223', 'mlcc'],
      ['CC0603KRX7R9BB473', 'mlcc']
    ] as const) {
      expect(partDatabase.find((e) => e.partNumber === pn), `${pn} 应仍在 catalog`).toBeDefined()
      expect(parsePartNumber(pn), `${pn} 应仍可解析`).not.toBeNull()
      expect(exactQueryPn(category, pn)[0], `${pn} 精确检索应排首位`).toBe(pn)
    }
  })

  it('catalog 总量与三品类分布自洽（无重复行）', () => {
    const pns = partDatabase.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)

    const byCat = (c: string) => partDatabase.filter((e) => e.category === c).length
    expect(byCat('resistor') + byCat('inductor') + byCat('mlcc')).toBe(partDatabase.length)
  })
})
