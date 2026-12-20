/**
 * Yageo RC/CC 样本：独立规格、解析与查询验证。
 *
 * 现行扩展边界：`docs/architecture.md#extension-contract`。
 *
 * 本文件验证 Yageo RC 电阻与 CC 电容的独立 exact-PN 样本：
 * - 每条给出经原厂 specsheet 核对的独立 expected（核心值 + size + tolerance + power）；
 * - 真实运行 `parsePartNumber`（不目测 regex），断言核心字段；
 * - 断言 catalog 落库字段与解析字段一致；
 * - 断言代表查询（料号精确 / 规格关键词）能检出目标且不引入重复行。
 *
 * 来源（Yageo 原厂 specsheet，核对日期 2026-09-28）：
 * - RC0603FR-071KL   → 1 kOhms   / 1% / 0603 / 1608 / 0.1 W (70C)
 * - RC0603FR-074K7L  → 4.7 kOhms / 1% / 0603 / 1608 / 0.1 W (70C)
 * - RC0805FR-07100KL → 100 kOhms / 1% / 0805 / 2012 / 0.125 W (70C)
 *
 * 单位约定：原厂写 `0.1 W (70C)` / `0.125 W (70C)`，仓库既有 RC 条目
 * （如 RC0603FR-0710KL，同为 0.1 W）统一采用分数写法 `1/10W` / `1/8W`；
 * 本文件沿用既有约定，并在 expected 中显式记录该折算关系。
 *
 * 本文件不断言 parser 行为变更：R1 三条均由既有 `yageo-rc` / `rc-reel-series`
 * 规则解析，未修改 parser。
 */
import { describe, expect, it } from 'vitest'
import { expectExactQueryFirst, expectUniqueCatalogEntries } from '../../support/catalog-assertions'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryText, evaluateMaterialLibraryRequest } from '../support/historical-material-business'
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

interface ResistorCase {
  partNumber: string
  /** 原厂 specsheet 核对日期 */
  verifiedAt: string
  /** 原厂规格（原文口径） */
  source: { resistance: string; tolerance: string; caseCode: string; power: string }
  /** parser 输出核心值 expected（parser 数值化写法，含单位前空格） */
  parsed: {
    resistance: string
    tolerance: string
    size: string
    power: string
  }
  /** catalog 落库 expected（仓库 catalog 既有书写约定：数值与单位间不留空格） */
  catalog: {
    resistance: string
    tolerance: string
    size: string
    power: string
  }
}

const RESISTOR_CASES: ResistorCase[] = [
  {
    partNumber: 'RC0603FR-071KL',
    verifiedAt: '2026-09-28',
    source: { resistance: '1 kOhms', tolerance: '1%', caseCode: '0603 / 1608', power: '0.1 W (70C)' },
    parsed: { resistance: '1 kΩ', tolerance: '±1%', size: '0603', power: '1/10W' },
    catalog: { resistance: '1kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
  },
  {
    partNumber: 'RC0603FR-074K7L',
    verifiedAt: '2026-09-28',
    source: { resistance: '4.7 kOhms', tolerance: '1%', caseCode: '0603 / 1608', power: '0.1 W (70C)' },
    parsed: { resistance: '4.70 kΩ', tolerance: '±1%', size: '0603', power: '1/10W' },
    catalog: { resistance: '4.7kΩ', tolerance: '±1%', size: '0603', power: '1/10W' }
  },
  {
    partNumber: 'RC0805FR-07100KL',
    verifiedAt: '2026-09-28',
    source: { resistance: '100 kOhms', tolerance: '1%', caseCode: '0805 / 2012', power: '0.125 W (70C)' },
    parsed: { resistance: '100 kΩ', tolerance: '±1%', size: '0805', power: '1/8W' },
    catalog: { resistance: '100kΩ', tolerance: '±1%', size: '0805', power: '1/8W' }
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
    expect(entry?.specs.resistance).toBe(expected.resistance)
    expect(entry?.specs.tolerance).toBe(expected.tolerance)
    expect(entry?.specs.size).toBe(expected.size)
    expect(entry?.specs.power).toBe(expected.power)
    // 核对日期随条目注释保留；此处仅断言 expected 自带的核对日期非空（防止漏填）
    expect(verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each(RESISTOR_CASES)('$partNumber catalog 与 parser 的数值语义等价（仅书写空格/尾零差异）', ({ partNumber, catalog: c, parsed: p }) => {
    // 归一：去空格 + 去小数尾零（4.70 → 4.7），单位与量级保持严格一致
    const norm = (s: string) =>
      s
        .replace(/\s+/g, '')
        .replace(/(\d+\.\d*?)0+(?=\D|$)/, '$1')
        .replace(/\.(?=\D|$)/, '')
    expect(norm(c.resistance), `${partNumber} 阻值`).toBe(norm(p.resistance))
    expect(norm(c.tolerance), `${partNumber} 精度`).toBe(norm(p.tolerance))
    expect(norm(c.size), `${partNumber} 封装`).toBe(norm(p.size))
    expect(norm(c.power), `${partNumber} 功率`).toBe(norm(p.power))
  })

  it('三条均无重复料号（大小写与首尾空白归一后仍唯一）', () => {
    expectUniqueCatalogEntries(partDatabase, RESISTOR_CASES)
  })
})

describe('Yageo RC 扩容：代表查询验收', () => {
  it.each(RESISTOR_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('resistor', partNumber), partNumber)
  })

  it('新阻值关键词查询可检出目标条目', () => {
    expect(queryPn('resistor', '1kΩ 0603 1%')).toContain('RC0603FR-071KL')
    expect(queryPn('resistor', '100kΩ 0805 1%')).toContain('RC0805FR-07100KL')
  })

  it('同值不同 PN 可并存（不按规格去重），且不引入同 PN 重复行', () => {
    // 1kΩ 在 catalog 中同时存在 RC0603FR-071KL 与既有 RS-03K102JT 等，属不同 PN 并存
    const oneKEntries = partDatabase.filter((e) => e.specs.resistance === '1kΩ')
    expect(oneKEntries.length).toBeGreaterThan(1)
    const pns = oneKEntries.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })
})

// ═══════════════════════════════════════════════════════════════
// M1 — MLCC / Yageo / CC（3 条）
//
// 来源（Yageo 原厂 specsheet，核对日期 2026-09-28）：
// - CC0603KRX7R9BB472 → 4,700 pF / 10% / 50 VDC / X7R / 0603 / 1608
// - CC0603KRX7R9BB223 → 0.022 uF / 10% / 50 VDC / X7R / 0603 / 1608
// - CC0603KRX7R9BB473 → 0.047 uF / 10% / 50 VDC / X7R / 0603 / 1608
//
// 单位约定：原厂写 pF / uF，仓库既有 CC 条目统一归一为 nF / μF；
// 原厂 `10%` 归一为 `±10%`（与既有 CC 条目一致）。
// 三条均只填写原厂页确证字段，未补造 ESR/温度特性等未核对维度。
// ═══════════════════════════════════════════════════════════════

interface MlccCase {
  partNumber: string
  verifiedAt: string
  source: { capacitance: string; tolerance: string; voltage: string; dielectric: string; caseCode: string }
  parsed: { capacitance: string; voltage: string; dielectric: string; tolerance: string }
  catalog: { capacitance: string; voltage: string; size: string; dielectric: string; tolerance: string }
}

const MLCC_CASES: MlccCase[] = [
  {
    partNumber: 'CC0603KRX7R9BB472',
    verifiedAt: '2026-09-28',
    source: { capacitance: '4,700 pF', tolerance: '10%', voltage: '50 VDC', dielectric: 'X7R', caseCode: '0603 / 1608' },
    parsed: { capacitance: '4.7nF', voltage: '50V', dielectric: 'X7R', tolerance: '±10%' },
    catalog: { capacitance: '4.7nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' }
  },
  {
    partNumber: 'CC0603KRX7R9BB223',
    verifiedAt: '2026-09-28',
    source: { capacitance: '0.022 uF', tolerance: '10%', voltage: '50 VDC', dielectric: 'X7R', caseCode: '0603 / 1608' },
    parsed: { capacitance: '22nF', voltage: '50V', dielectric: 'X7R', tolerance: '±10%' },
    catalog: { capacitance: '22nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' }
  },
  {
    partNumber: 'CC0603KRX7R9BB473',
    verifiedAt: '2026-09-28',
    source: { capacitance: '0.047 uF', tolerance: '10%', voltage: '50 VDC', dielectric: 'X7R', caseCode: '0603 / 1608' },
    parsed: { capacitance: '47nF', voltage: '50V', dielectric: 'X7R', tolerance: '±10%' },
    catalog: { capacitance: '47nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' }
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

  it('三条均无重复料号（大小写与首尾空白归一后仍唯一）', () => {
    expectUniqueCatalogEntries(partDatabase, MLCC_CASES)
  })
})

describe('Yageo CC 扩容：代表查询验收', () => {
  it.each(MLCC_CASES)('$partNumber 料号精确查询命中且排首位', ({ partNumber }) => {
    expectExactQueryFirst(exactQueryPn('mlcc', partNumber), partNumber)
  })

  it('新容值关键词查询可检出目标条目', () => {
    expect(queryPn('mlcc', '4.7nF 0603 50V X7R')).toContain('CC0603KRX7R9BB472')
    expect(queryPn('mlcc', '22nF 0603 50V X7R')).toContain('CC0603KRX7R9BB223')
    expect(queryPn('mlcc', '47nF 0603 50V X7R')).toContain('CC0603KRX7R9BB473')
  })

  it('新容值与既有 100nF 条目同系列并存，不互相覆盖', () => {
    const cc0603 = partDatabase.filter((e) => e.series === 'CC' && e.specs.size === '0603')
    const caps = cc0603.map((e) => e.specs.capacitance)
    for (const cap of ['4.7nF', '22nF', '47nF', '100nF']) {
      expect(caps, `0603 CC 系列应含 ${cap}`).toContain(cap)
    }
    const pns = cc0603.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
  })
})
