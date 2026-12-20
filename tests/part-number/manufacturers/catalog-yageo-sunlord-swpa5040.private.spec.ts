/**
 * Yageo RC/CC 与 Sunlord SWPA5040 样本：尺寸、规格与查询验证。
 *
 * 现行扩展边界：`docs/architecture.md#extension-contract`
 * （历史批次包含 4 条 = 1 resistor + 2 inductor + 1 mlcc）。
 *
 * 本文件覆盖两部分：
 * 1) **Sunlord `SWPA5040` 尺寸语义窄范围修复**（先做，fail-first）：
 *    原厂 `SWPA5040S` 名义 L=5.0±0.2 / W=5.0±0.2 / H=4.0 Max.，`5040` 是 type code 而非 L×W。
 *    修复前 parser 由 code 推得 `5×4mm`、catalog 写 `5.0×4.0mm`，导致正确尺寸
 *    `5.0×5.0mm` 被 hard constraint 误滤、错误尺寸 `5.0×4.0mm` 被误接受。
 * 2) 4 条 exact-PN 候选的独立 expected、真实 parser、去重与查询正反例。
 *
 * 来源（原厂 exact-PN / 原厂系列资料；核对日期 2026-09-29）：
 * - R3 `RC0603FR-072K2L`        → 2.2 kOhms / 1% / 0603-1608 / 0.1 W (70C)   [Yageo specsheet]
 * - L3 `SWPA5040S120MT`         → 12μH ±20% / Irms 2A / Isat 2.2A / DCR Max 100mΩ / 5.0×5.0mm H4.0 Max. / SRF 14MHz
 * - L3 `SWPA5040S220MT`         → 22μH ±20% / Irms 1.5A / Isat 1.9A / DCR Max 168mΩ / 5.0×5.0mm H4.0 Max. / SRF 11MHz
 * - M3 `CC0603KRX7R9BB823`      → 0.082 uF / 10% / 50 VDC / X7R / 0603-1608    [Yageo specsheet]
 *   原厂系列资料：
 *   - Sunlord SWPA 系列规格书「SHAPE AND DIMENSIONS」表：SWPA5040S → A(L) 5.0±0.2 / B(W) 5.0±0.2 / C 4.0 Max.
 *   - 前述两条 L3 的电流/DCR 原始列取自原厂 SWPA Series Datasheet 的 SWPA5040S 表。
 *
 * 字段口径（遵循冻结规则的「同义才填」原则）：
 * - `dcr` 取资料明确标注的 **DCR Max.**（100mΩ / 168mΩ）——「最大」口径无歧义。
 * - `ratedCurrent` **留空**：原厂分列 Heat Rating Current (Irms) 与 Saturation Current (Isat)，
 *   未能证明与仓库 `ratedCurrent`（能力四维模型中的 rated）同义，故不填、不猜测。
 * - 既有 `SWPA5040S100MT` 的 `dcr=85mΩ` 保留；其旧 `ratedCurrent=2.2A` 已在
 *   `PART_NUMBER_INDUCTOR_CURRENT_DATA_ALIGNMENT_IMPLEMENTATION` 中按映射契约 §9
 *   （`SOURCE_PENDING`）清除，不填 replacement、不 MOVE 到其它维度。
 * - 高度 `4.0mm Max.` 只作独立说明，不进入 `specs.size`。
 *
 * 单位约定（沿用仓库既有书写）：`0.1 W (70C)`→`1/10W`；`0.082 uF`→`82nF`；`10%`→`±10%`。
 */
import { describe, expect, it } from 'vitest'
import { expectExactQueryFirst, expectUniqueCatalogEntries } from '../../support/catalog-assertions'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryRequest, evaluateMaterialLibraryText } from '../support/historical-material-business'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import { normalizeSize } from '@/shared/units/component-units'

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

/** 原厂核对的 SWPA5040S 名义尺寸口径 */
const SWPA5040_OFFICIAL = {
  seriesCode: '5040',
  nominalLxW: '5.0×5.0mm',
  heightMax: '4.0mm Max.',
  legacyWrongSize: '5.0×4.0mm'
}

/** 归一：去空格 + 去小数尾零（5.0 → 5），单位与量级保持严格一致 */
const norm = (s: string) =>
  s
    .replace(/\s+/g, '')
    .replace(/(\d+\.\d*?)0+(?=\D|$)/, '$1')
    .replace(/\.(?=\D|$)/, '')

// ═══════════════════════════════════════════════════════════════
// 先决：Sunlord SWPA5040 尺寸语义窄范围修复
// ═══════════════════════════════════════════════════════════════

describe('先决：Sunlord SWPA5040 尺寸语义窄范围修复', () => {
  it('parser 对 SWPA5040 输出名义 L×W 5.0×5.0mm（不再由 code 推得 5×4mm）', () => {
    for (const pn of ['SWPA5040S100MT', 'SWPA5040S120MT', 'SWPA5040S220MT']) {
      const size = parsePartNumber(pn)?.params.find((p) => p.name === '尺寸')?.value
      expect(size, `${pn} parser 尺寸`).toBe(SWPA5040_OFFICIAL.nominalLxW)
    }
  })

  it('parser 的「尺寸」不含高度 4.0mm，也不出现旧值 5×4mm / 5.0×4.0mm', () => {
    for (const pn of ['SWPA5040S100MT', 'SWPA5040S120MT', 'SWPA5040S220MT']) {
      const size = parsePartNumber(pn)?.params.find((p) => p.name === '尺寸')?.value ?? ''
      expect(size, `${pn} 尺寸不应含 4.0`).not.toContain('4.0')
      expect(size, `${pn} 尺寸不应为旧值`).not.toBe(SWPA5040_OFFICIAL.legacyWrongSize)
      expect(normalizeSize(size), `${pn} 归一尺寸`).toBe('5050')
    }
  })

  it('既有 SWPA5040S100MT catalog 的 size/description 与新口径一致', () => {
    const entry = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    expect(entry, 'S100MT 应仍在 catalog').toBeDefined()
    expect(entry.specs.size).toBe(SWPA5040_OFFICIAL.nominalLxW)
    expect(entry.description).toContain(SWPA5040_OFFICIAL.nominalLxW)
  })

  it('series 仍为 SWPA5040，未被尺寸修复波及', () => {
    for (const pn of ['SWPA5040S100MT', 'SWPA5040S120MT', 'SWPA5040S220MT']) {
      expect(partDatabase.find((e) => e.partNumber === pn)?.series, `${pn} series`).toBe('SWPA5040')
    }
  })

  it('series code 不被当作尺寸别名（裸 5040 不命中 SWPA5040 条目的尺寸约束）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    const request: CandidateRequest = { category: 'inductor', package: '5040', textTokens: [], capability: {} }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('exact PN + 正确尺寸 5.0×5.0mm 通过 hard constraint（既有 S100MT）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: 'SWPA5040S100MT',
      package: SWPA5040_OFFICIAL.nominalLxW,
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target], 'identity').totalCount === 1).toBe(true)
  })

  it('exact PN + 旧错误尺寸 5.0×4.0mm 被 hard constraint 过滤（既有 S100MT）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: 'SWPA5040S100MT',
      package: SWPA5040_OFFICIAL.legacyWrongSize,
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('旧值 5.0×4.0mm 不再出现在任何 SWPA5040 条目（specs / description / keywords）', () => {
    const entries = partDatabase.filter((e) => e.series === 'SWPA5040')
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      expect(e.specs.size, `${e.partNumber} specs.size`).not.toBe(SWPA5040_OFFICIAL.legacyWrongSize)
      expect(e.description, `${e.partNumber} description`).not.toContain('5.0×4.0')
    }
  })

  it('SWPA5040 全部条目尺寸口径一致（同一 type，全为 5.0×5.0mm）', () => {
    const entries = partDatabase.filter((e) => e.series === 'SWPA5040')
    for (const e of entries) {
      expect(e.specs.size, `${e.partNumber} 尺寸应与 SWPA5040 type 名义 L×W 一致`).toBe(SWPA5040_OFFICIAL.nominalLxW)
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// R3 — resistor / Yageo / RC（1 条）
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
    partNumber: 'RC0603FR-072K2L',
    verifiedAt: '2026-09-29',
    source: { resistance: '2.2 kOhms', tolerance: '1%', caseCode: '0603 / 1608', power: '0.1 W (70C)' },
    parsed: { resistance: '2.20 kΩ', tolerance: '±1%', size: '0603', power: '1/10W' },
    catalog: { resistance: '2.2kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
  }
]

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

  it('无重复料号（大小写与首尾空白归一后仍唯一）', () => {
    expectUniqueCatalogEntries(partDatabase, RESISTOR_CASES)
  })
})

describe('Yageo RC 扩容：代表查询与负例验收', () => {
  it.each(RESISTOR_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('resistor', partNumber), partNumber)
  })

  it('新阻值关键词查询可检出目标条目', () => {
    expect(queryPn('resistor', '2.2kΩ 0603 1%')).toContain('RC0603FR-072K2L')
  })

  it('2.2kΩ 与既有 1kΩ / 4.7kΩ 条目并存，不互相覆盖', () => {
    const rc0603 = partDatabase.filter((e) => e.series === 'RC0603')
    const vals = rc0603.map((e) => e.specs.resistance)
    for (const v of ['1kΩ', '2.2kΩ', '4.7kΩ']) {
      expect(vals, `RC0603 系列应含 ${v}`).toContain(v)
    }
    const pns = rc0603.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })

  it('显式封装冲突的 hard constraint 过滤目标（0805 请求不命中 0603 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'RC0603FR-072K2L')!
    const request: CandidateRequest = { category: 'resistor', package: '0805', textTokens: [], capability: {} }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('正确封装的 hard constraint 通过目标', () => {
    const target = partDatabase.find((e) => e.partNumber === 'RC0603FR-072K2L')!
    const request: CandidateRequest = { category: 'resistor', coreValue: 2200, package: '0603', textTokens: [], capability: {} }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════════════
// L3 — inductor / Sunlord / SWPA5040（2 条）
// ═══════════════════════════════════════════════════════════════

interface InductorCase {
  partNumber: string
  verifiedAt: string
  source: {
    inductance: string
    tolerance: string
    lxw: string
    height: string
    dcrMax: string
    isat: string
    irms: string
    srf: string
  }
  parsed: { inductance: string; tolerance: string; size: string; series: string }
  catalog: { inductance: string; tolerance: string; size: string; series: string; dcr: string }
  keywords: string[]
}

const INDUCTOR_CASES: InductorCase[] = [
  {
    partNumber: 'SWPA5040S120MT',
    verifiedAt: '2026-09-29',
    source: {
      inductance: '12μH ±20%',
      tolerance: '±20%',
      lxw: 'L 5.0±0.2 / W 5.0±0.2',
      height: '4.0mm Max.',
      dcrMax: '100mΩ',
      isat: '2.2A',
      irms: '2A',
      srf: '14MHz'
    },
    parsed: { inductance: '12.0 μH', tolerance: '±20%', size: '5.0×5.0mm', series: 'SWPA' },
    catalog: { inductance: '12μH', tolerance: '±20%', size: '5.0×5.0mm', series: 'SWPA5040', dcr: '100mΩ' },
    keywords: ['12μH', '12uH', '5040', '顺络', 'Sunlord', '功率']
  },
  {
    partNumber: 'SWPA5040S220MT',
    verifiedAt: '2026-09-29',
    source: {
      inductance: '22μH ±20%',
      tolerance: '±20%',
      lxw: 'L 5.0±0.2 / W 5.0±0.2',
      height: '4.0mm Max.',
      dcrMax: '168mΩ',
      isat: '1.9A',
      irms: '1.5A',
      srf: '11MHz'
    },
    parsed: { inductance: '22.0 μH', tolerance: '±20%', size: '5.0×5.0mm', series: 'SWPA' },
    catalog: { inductance: '22μH', tolerance: '±20%', size: '5.0×5.0mm', series: 'SWPA5040', dcr: '168mΩ' },
    keywords: ['22μH', '22uH', '5040', '顺络', 'Sunlord', '功率']
  }
]

describe('Sunlord SWPA5040 扩容：真实 parser 核心值验收', () => {
  it.each(INDUCTOR_CASES)('$partNumber 解析出已验证核心值（非空且正确）', ({ partNumber, parsed: expected }) => {
    const parsed = parsePartNumber(partNumber)
    expect(parsed, `${partNumber} 未被任何规则解析`).not.toBeNull()
    expect(parsed?.category).toBe('inductor')
    expect(parsed?.manufacturer).toBe('Sunlord (顺络)')

    const param = (name: string) => parsed?.params.find((p) => p.name === name)?.value
    expect(param('电感量'), `${partNumber} 电感量`).toBe(expected.inductance)
    expect(param('精度'), `${partNumber} 精度`).toBe(expected.tolerance)
    expect(param('尺寸'), `${partNumber} 尺寸`).toBe(expected.size)
  })

  it.each(INDUCTOR_CASES)('$partNumber catalog 字段与解析结果一致且来源已核对', ({ partNumber, catalog: expected, verifiedAt }) => {
    const entry = partDatabase.find((e) => e.partNumber === partNumber)
    expect(entry, `${partNumber} 未入库`).toBeDefined()
    expect(entry?.category).toBe('inductor')
    expect(entry?.manufacturer).toBe('Sunlord')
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

  it.each(INDUCTOR_CASES)('$partNumber 电流字段保持未知（原厂分列 Irms/Isat，未证明与 ratedCurrent 同义）', ({ partNumber }) => {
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

  it('既有 S100MT 的 dcr 未被改写；无证 ratedCurrent 已按映射契约清除（独立 GAP 收口）', () => {
    const entry = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    expect(entry.specs.dcr, 'S100MT dcr 应保持原值').toBe('85mΩ')
    // `PART_NUMBER_INDUCTOR_CURRENT_MAPPING_RULES` §9：该 2.2A 对应哪种定义/修订未确认，
    // 属 `SOURCE_PENDING`；数据切片阶段按契约清除，不填 replacement、不 MOVE 到其它维度。
    expect(entry.specs.ratedCurrent, 'S100MT 无证 ratedCurrent 应已清除').toBeUndefined()
    expect(entry.specs.saturationCurrent, 'S100MT 不得回填 saturationCurrent').toBeUndefined()
    expect(entry.specs.rmsCurrent, 'S100MT 不得回填 rmsCurrent').toBeUndefined()
  })

  it('三条 SWPA5040 均无重复料号且并存', () => {
    expectUniqueCatalogEntries(partDatabase, INDUCTOR_CASES)
    const swpa = partDatabase.filter((e) => e.series === 'SWPA5040').map((e) => e.partNumber)
    expect(new Set(swpa).size).toBe(swpa.length)
    for (const pn of ['SWPA5040S100MT', 'SWPA5040S120MT', 'SWPA5040S220MT']) {
      expect(swpa, `SWPA5040 系列应含 ${pn}`).toContain(pn)
    }
  })
})

describe('Sunlord SWPA5040 扩容：代表查询与尺寸 hard constraint', () => {
  it.each(INDUCTOR_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('inductor', partNumber), partNumber)
  })

  // 「12μH 5040」式感值+系列码关键词检索与旧 OR token 行为不同：
  // 正式入口按硬约束处理封装（SWPA5040 名义 5.0×5.0mm），不为保留旧 OR 结果放宽约束，
  // 故该断言随旧扫描器退役（catalog 落库断言保留在同文件上方各 describe）。

  it.each(INDUCTOR_CASES)('$partNumber exact PN + 正确尺寸 5.0×5.0mm 通过 hard constraint', ({ partNumber }) => {
    const target = partDatabase.find((e) => e.partNumber === partNumber)!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: partNumber,
      package: SWPA5040_OFFICIAL.nominalLxW,
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target], 'identity').totalCount === 1).toBe(true)
  })

  it.each(INDUCTOR_CASES)('$partNumber exact PN + 旧错误尺寸 5.0×4.0mm 被 hard constraint 过滤', ({ partNumber }) => {
    const target = partDatabase.find((e) => e.partNumber === partNumber)!
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: partNumber,
      package: SWPA5040_OFFICIAL.legacyWrongSize,
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════════════
// M3 — mlcc / Yageo / CC（1 条）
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
    partNumber: 'CC0603KRX7R9BB823',
    verifiedAt: '2026-09-29',
    source: { capacitance: '0.082 uF', tolerance: '10%', voltage: '50 VDC', dielectric: 'X7R', caseCode: '0603 / 1608' },
    parsed: { capacitance: '82nF', voltage: '50V', dielectric: 'X7R', tolerance: '±10%', size: '0603' },
    catalog: { capacitance: '82nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' }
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
    expect(queryPn('mlcc', '82nF 0603 50V X7R')).toContain('CC0603KRX7R9BB823')
  })

  it('82nF 与既有 CC0603 同族容值并存，不互相覆盖', () => {
    const cc0603 = partDatabase.filter((e) => e.series === 'CC' && e.specs.size === '0603')
    const caps = cc0603.map((e) => e.specs.capacitance)
    for (const cap of ['4.7nF', '22nF', '47nF', '82nF', '100nF', '220nF']) {
      expect(caps, `0603 CC 系列应含 ${cap}`).toContain(cap)
    }
    const pns = cc0603.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })

  it('显式尺寸冲突的 hard constraint 过滤目标（0805 请求不命中 0603 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB823')!
    const request: CandidateRequest = { category: 'mlcc', package: '0805', textTokens: [], capability: {} }
    expect(evaluateMaterialLibraryRequest(request, [target]).totalCount === 1).toBe(false)
  })

  it('显式介质冲突的 hard constraint 过滤目标（C0G 请求不命中 X7R 条目）', () => {
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB823')!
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
    const target = partDatabase.find((e) => e.partNumber === 'CC0603KRX7R9BB823')!
    const request: CandidateRequest = {
      category: 'mlcc',
      coreValue: 8.2e-8,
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
  it('Yageo 与 TDK 已有样本仍可解析与检索', () => {
    for (const [pn, category] of [
      ['RC0603FR-07100RL', 'resistor'],
      ['RC0603FR-0747KL', 'resistor'],
      ['SPM5030T-1R5M', 'inductor'],
      ['SPM5030T-3R3M', 'inductor'],
      ['CC0603KRX7R9BB224', 'mlcc']
    ] as const) {
      expect(partDatabase.find((e) => e.partNumber === pn), `${pn} 应仍在 catalog`).toBeDefined()
      expect(parsePartNumber(pn), `${pn} 应仍可解析`).not.toBeNull()
      expect(exactQueryPn(category, pn)[0], `${pn} 精确检索应排首位`).toBe(pn)
    }
  })

  it('TDK SPM5030 尺寸语义未回退', () => {
    const entry = partDatabase.find((e) => e.partNumber === 'SPM5030T-4R7M')!
    expect(entry.specs.size).toBe('5.2×5.0mm')
    expect(parsePartNumber('SPM5030T-4R7M')?.params.find((p) => p.name === '尺寸')?.value).toBe('5.2×5.0mm')
  })

  it('catalog 总量与三品类分布自洽（无重复行）', () => {
    const pns = partDatabase.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)

    const byCat = (c: string) => partDatabase.filter((e) => e.category === c).length
    expect(byCat('resistor') + byCat('inductor') + byCat('mlcc')).toBe(partDatabase.length)
  })
})
