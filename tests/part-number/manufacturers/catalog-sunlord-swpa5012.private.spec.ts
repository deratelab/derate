/**
 * Sunlord SWPA5012 样本：尺寸、电流字段与查询验证。
 *
 * 范围（本轮上限 2 条，均为 inductor）：
 * - `SWPA5012S100MT`
 * - `SWPA5012S150MT`
 *
 * 原厂来源与核对（深圳顺络电子《绕线贴片功率电感—SWPA 系列 / Wire Wound SMD Power
 * Inductor – SWPA Series》官方资料，**Revised 2026/6/23**，核对日期 2026-09-29）：
 * - 第 1 页「产品型号 Product Identification」第 2 项
 *   「外形尺寸 (L×W×H) [mm] / External Dimensions (L×W×H) [mm]」：
 *   `5012 → 5.0×5.0×1.2`；`5040 → 5.0×5.0×4.0`（对既有 `5040` 映射的独立复核）。
 * - 第 2 页「外观尺寸 Shape and Dimensions」表：
 *   `SWPA5012S  Fig.3  A 5.0±0.2  B 5.0±0.2  C Max. 1.2`。
 *   `SWPA5040S  Fig.3  A 5.0±0.2  B 5.0±0.2  C Max. 4.0`。
 * - 第 9 页「规格特性 Specifications」`SWPA5012S Series` 表：
 *   | Part Number      | L        | DCR Max. | DCR Typ. | Isat Max. | Isat Typ. | Irms Max. | Irms Typ. |
 *   | SWPA5012S100MT   | 10±20% μH| 0.413 Ω  | 0.344 Ω  | 1.40 A    | 1.50 A    | 0.85 A    | 1.00 A    |
 *   | SWPA5012S150MT   | 15±20% μH| 0.523 Ω  | 0.436 Ω  | 1.20 A    | 1.30 A    | 0.80 A    | 0.92 A    |
 *
 * 尺寸语义（同 `5040` 的既有冻结规则，窄范围登记，不外推）：
 * - `5012` 是 **type code**，不是 L×W；名义 L×W = `5.0×5.0mm`；
 * - 高度 `1.2mm Max.` 只作独立说明，**不进入 `specs.size`**；
 * - 未在原厂资料中核对的 type code 必须 **fail-closed**（不得按 type code 猜尺寸）。
 *
 * 字段口径（遵从冻结规则的「同义才填」原则，与 catalog-yageo-sunlord-swpa5040.spec.ts 一致）：
 * - `dcr` 取资料明确标注的 **DCR Max.**（`413mΩ` / `523mΩ`）——「最大」口径无歧义。
 * - `ratedCurrent` **留空**：原厂分列 **饱和电流 Isat** 与 **温升电流 Irms**，
 *   未证明与仓库四维能力模型中 `ratedCurrent`（rated）同义 →
 *   **Isat / Irms 均不得映射成 `ratedCurrent`**（本轮显式禁止项）。
 *
 * 单位约定（沿用仓库既有书写）：`0.413 Ω` → `413mΩ`；`10 μH` → `10μH`；`±20%` 原样。
 */
import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import type { CandidateRequest } from '@/domain/part-number/request'
import {
  evaluateMaterialLibraryBom,
  evaluateMaterialLibraryRequest,
  evaluateMaterialLibrarySpec,
  evaluateMaterialLibraryText,
  type MaterialLibraryEvaluation
} from '../support/historical-material-business'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { normalizeSize } from '@/shared/units/component-units'

/** 原厂核对的 SWPA5012S 名义尺寸口径（Revised 2026/6/23） */
const SWPA5012_OFFICIAL = {
  seriesCode: '5012',
  nominalLxW: '5.0×5.0mm',
  heightMax: '1.2mm Max.',
  /** 与 `5040` 同 footprint，仅高度不同；旧实现按 code 拆位会推得 `5.0×1.2mm` */
  naiveCodeSplit: '5.0×1.2mm'
}

/** 两条候选的原厂 exact-PN 期望（来源见文件头第 9 页表） */
const CANDIDATES = [
  {
    pn: 'SWPA5012S100MT',
    inductance: '10μH',
    dcrMax: '413mΩ',
    dcrTyp: '0.344 Ω',
    isatMax: '1.40',
    isatTyp: '1.50',
    irmsMax: '0.85',
    irmsTyp: '1.00'
  },
  {
    pn: 'SWPA5012S150MT',
    inductance: '15μH',
    dcrMax: '523mΩ',
    dcrTyp: '0.436 Ω',
    isatMax: '1.20',
    isatTyp: '1.30',
    irmsMax: '0.80',
    irmsTyp: '0.92'
  }
] as const

/** 归一：去空格 + 去小数尾零（5.0 → 5），单位与量级保持严格一致 */
const norm = (s: string) =>
  s
    .replace(/\s+/g, '')
    .replace(/(\d+\.\d*?)0+(?=\D|$)/, '$1')
    .replace(/\.(?=\D|$)/, '')

/** parser 中某条目的某个参数值 */
function parsedParam(pn: string, name: string): string | undefined {
  return parsePartNumber(pn)?.params.find((p) => p.name === name)?.value
}

/** 真实 evaluator 结果的库内候选查找（未命中返回 undefined，便于区分 filtered 与缺失） */
/** 显式 exact 请求 + 池单元：完整 PN 不走 text 入口的身份重写。 */
function evaluateExact(category: 'resistor' | 'mlcc' | 'inductor', pn: string, entries = partDatabase) {
  const request = { category, exactPartNumber: pn, textTokens: [], capability: {} }
  const pool = evaluateMaterialLibraryRequest(request, entries, 'identity')
  return {
    request,
    blocked: false,
    pool,
    requestErrors: pool.requestErrors,
    missingCore: pool.missingCore,
    complete: pool.complete,
    totalCount: pool.totalCount,
    decisions: pool.page(0, 100)
  }
}

function find(out: MaterialLibraryEvaluation, pn: string): BusinessDecision | undefined {
  return out.decisions.find((decision) => decision.fact.entry.partNumber === pn)
}

/** Assert the shared V2 request and complete-pool evaluation did not short-circuit. */
function expectNoRequestErrors(out: MaterialLibraryEvaluation): void {
  expect(out.requestErrors).toEqual([])
  expect(out.missingCore).toBe(false)
}

/** 完整候选池用例必须已构造请求；null 说明用例本身不成立。 */
function requestOf(out: MaterialLibraryEvaluation): CandidateRequest {
  expect(out.request).not.toBeNull()
  return out.request as CandidateRequest
}

/** Full V2 fact qualification and decision assertions. */
function expectDisposition(
  result: BusinessDecision | undefined,
  expected: {
    source?: 'bundled-unverified' | 'rule-generated'
    compatible: boolean
    eligibleForVerifiedSelection: boolean
  }
): void {
  expect(result).toBeDefined()
  if (expected.source) expect(result?.fact.source).toBe(expected.source)
  expect(result?.compatible).toBe(expected.compatible)
  expect(result?.eligibleForVerifiedSelection).toBe(expected.eligibleForVerifiedSelection)
  expect(result?.automaticApplication).toBe(false)
}

/** Explicit V2 capability gaps retained on a decision. */
function referenceFields(result: BusinessDecision | undefined): string[] {
  return (result?.comparison.capabilityReasons ?? []).map((reason) => reason.field)
}

function materialCandidatePassesConstraints(request: CandidateRequest, entry: (typeof partDatabase)[number]): boolean {
  return evaluateMaterialLibraryRequest(request, [entry], 'identity').totalCount === 1
}

const CLEARED_CURRENT_CASES = [
  { pn: 'LQH32PN100MGR0', inductance: '10μH' },
  { pn: 'LQH32PN4R7MGR0', inductance: '4.7μH' },
  { pn: 'VLS252010HBX-100M', inductance: '10μH' },
  { pn: 'VLS252010HBX-4R7M', inductance: '4.7μH' },
  { pn: 'SPM5030T-4R7M', inductance: '4.7μH' },
  { pn: '744042100', inductance: '10μH' },
  { pn: 'SWPA5040S100MT', inductance: '10μH' }
] as const

// ═══════════════════════════════════════════════════════════════
// 1. 先决：SWPA parser 的 5012 尺寸窄映射（fail-first）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 先决：SWPA parser 5012 尺寸窄映射', () => {
  it('parser 对 SWPA5012 输出名义 L×W 5.0×5.0mm', () => {
    for (const { pn } of CANDIDATES) {
      expect(parsedParam(pn, '尺寸'), `${pn} parser 尺寸`).toBe(SWPA5012_OFFICIAL.nominalLxW)
    }
  })

  it('parser 不按 type code 拆位推出 5.0×1.2mm（旧算法会得到该错误值）', () => {
    for (const { pn } of CANDIDATES) {
      const size = parsedParam(pn, '尺寸') ?? ''
      expect(size, `${pn} 不应为 code 拆位推导值`).not.toBe(SWPA5012_OFFICIAL.naiveCodeSplit)
      expect(normalizeSize(size), `${pn} 归一尺寸`).toBe('5050')
    }
  })

  it('parser 的「尺寸」不含高度 1.2，高度不进入 size 槽', () => {
    for (const { pn } of CANDIDATES) {
      const size = parsedParam(pn, '尺寸') ?? ''
      expect(size, `${pn} 尺寸不应含 1.2`).not.toContain('1.2')
      expect(size, `${pn} 尺寸不应含高度标记`).not.toContain('Max')
    }
  })

  it('尺寸描述标注为原厂名义尺寸，而非「未核对」回退', () => {
    for (const { pn } of CANDIDATES) {
      const desc = parsePartNumber(pn)?.params.find((p) => p.name === '尺寸')?.description ?? ''
      expect(desc, `${pn} 尺寸 description`).toBe('L×W mm（原厂名义尺寸）')
    }
  })

  it('未登记的 type code 仍 fail-closed：不猜尺寸，回退为系列码展示', () => {
    // 原厂资料已核对 5012 / 5040；其余 code 必须保持原有 fail-closed 行为。
    // 用 8040 / 4030（原厂确有该 type，但本轮未登记映射）作为未核对样本。
    for (const pn of ['SWPA8040S100MT', 'SWPA4030S100MT']) {
      const size = parsedParam(pn, '尺寸') ?? ''
      expect(size, `${pn} 应回退为系列码展示`).toContain(pn.slice(4, 8))
      expect(size, `${pn} 应标注未核对`).toContain('未核对')
      expect(size, `${pn} 不应被臆测为 L×W`).not.toMatch(/^\d+\.\d+×\d+\.\d+mm$/)
      const desc = parsePartNumber(pn)?.params.find((p) => p.name === '尺寸')?.description ?? ''
      expect(desc, `${pn} description 应标注未核对`).toContain('未核对')
    }
  })

  it('5012 映射为窄范围新增，不改变既有 5040 映射结果', () => {
    for (const pn of ['SWPA5040S100MT', 'SWPA5040S120MT', 'SWPA5040S220MT']) {
      expect(parsedParam(pn, '尺寸'), `${pn} 既有 5040 尺寸`).toBe('5.0×5.0mm')
    }
  })

  it('series 仍由 type code 派生：解析结果保持 SWPA 系列语义', () => {
    for (const { pn } of CANDIDATES) {
      expect(parsedParam(pn, '系列'), `${pn} 系列`).toBe('SWPA')
    }
  })

  it('精度按精度码解析为 ±20%（M）', () => {
    for (const { pn } of CANDIDATES) {
      expect(parsedParam(pn, '精度'), `${pn} 精度`).toBe('±20%')
    }
  })

  it('电感量按 RKM/整数码解析，与 catalog inductance 一致', () => {
    for (const { pn, inductance } of CANDIDATES) {
      expect(parsedParam(pn, '电感量'), `${pn} 电感量`).toBe(`${inductance.replace('μH', '')}.0 μH`)
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 2. catalog 字段核对（原厂 expected，不反推）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 catalog 字段核对', () => {
  it('两条候选均已入库且分类正确', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)
      expect(entry, `${pn} 应已入库`).toBeDefined()
      expect(entry?.category, `${pn} category`).toBe('inductor')
      expect(entry?.manufacturer, `${pn} manufacturer`).toBe('Sunlord')
      expect(entry?.series, `${pn} series`).toBe('SWPA5012')
    }
  })

  it('specs.inductance / tolerance / size 与原厂一致', () => {
    for (const { pn, inductance } of CANDIDATES) {
      const specs = partDatabase.find((e) => e.partNumber === pn)?.specs ?? {}
      expect(specs.inductance, `${pn} inductance`).toBe(inductance)
      expect(specs.tolerance, `${pn} tolerance`).toBe('±20%')
      expect(specs.size, `${pn} size`).toBe(SWPA5012_OFFICIAL.nominalLxW)
    }
  })

  it('dcr 取原厂明确的 DCR Max.，量级与数值一致', () => {
    for (const { pn, dcrMax } of CANDIDATES) {
      const dcr = partDatabase.find((e) => e.partNumber === pn)?.specs.dcr ?? ''
      expect(dcr, `${pn} dcr`).toBe(dcrMax)
    }
  })

  it('Isat / Irms 不映射成 ratedCurrent：ratedCurrent 留空', () => {
    for (const { pn } of CANDIDATES) {
      const specs = partDatabase.find((e) => e.partNumber === pn)?.specs ?? {}
      expect(specs.ratedCurrent, `${pn} ratedCurrent 必须留空`).toBeUndefined()
    }
  })

  it('未验证的电流维度一律不填（Isat/Irms 不进 catalog 槽）', () => {
    for (const { pn } of CANDIDATES) {
      const specs = partDatabase.find((e) => e.partNumber === pn)?.specs ?? {}
      expect(specs.saturationCurrent, `${pn} saturationCurrent`).toBeUndefined()
      expect(specs.rmsCurrent, `${pn} rmsCurrent`).toBeUndefined()
    }
  })

  it('高度不入 size 槽，也不出现在 description 的尺寸段', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(entry.specs.size).not.toContain('1.2')
      expect(entry.description).toContain(SWPA5012_OFFICIAL.nominalLxW)
      expect(entry.description).not.toContain('1.2mm')
    }
  })

  it('keywords 含感值与系列码，便于关键词检索', () => {
    for (const { pn, inductance } of CANDIDATES) {
      const keywords = partDatabase.find((e) => e.partNumber === pn)?.keywords ?? []
      expect(keywords, `${pn} keywords`).toContain(inductance)
      expect(keywords, `${pn} keywords`).toContain('5012')
      expect(keywords, `${pn} keywords`).toContain('Sunlord')
    }
  })

  it('catalog 与 parser 的核心字段一致（电感量 / 精度 / 名义尺寸）', () => {
    for (const { pn, inductance } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(norm(entry.specs.inductance), `${pn} inductance 一致性`).toBe(
        norm(`${inductance}`)
      )
      expect(entry.specs.tolerance, `${pn} tolerance 一致性`).toBe(parsedParam(pn, '精度'))
      expect(normalizeSize(entry.specs.size), `${pn} size 一致性`).toBe(
        normalizeSize(parsedParam(pn, '尺寸') ?? '')
      )
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 3. 去重与冲突检查（不得与既有条目或彼此冲突）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 去重与冲突检查', () => {
  it('两条候选料号各自唯一，且大小写不敏感唯一', () => {
    for (const { pn } of CANDIDATES) {
      const hits = partDatabase.filter((e) => e.partNumber.toLowerCase() === pn.toLowerCase())
      expect(hits, `${pn} 应唯一条目`).toHaveLength(1)
    }
  })

  it('两条候选不重复（料号不同、感值不同）', () => {
    const a = partDatabase.find((e) => e.partNumber === CANDIDATES[0].pn)
    const b = partDatabase.find((e) => e.partNumber === CANDIDATES[1].pn)
    expect(a?.partNumber).not.toBe(b?.partNumber)
    expect(a?.specs.inductance).not.toBe(b?.specs.inductance)
  })

  it('与既有 SWPA5040 同感值条目不冲突（感值相同但系列/料号不同）', () => {
    // 5012S100MT (10μH) 与 5040S100MT (10μH) 是不同 series 的独立条目
    const list = partDatabase.filter((e) => e.series === 'SWPA5012')
    expect(list).toHaveLength(CANDIDATES.length)
    const s5040 = partDatabase.filter((e) => e.series === 'SWPA5040')
    expect(s5040.length).toBeGreaterThan(0)
    // 料号集合不相交
    const set5012 = new Set(list.map((e) => e.partNumber))
    for (const e of s5040) expect(set5012.has(e.partNumber)).toBe(false)
  })

  it('全库料号无重复（新增不引入重号）', () => {
    const seen = new Map<string, number>()
    for (const e of partDatabase) {
      const key = e.partNumber.toLowerCase()
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    const dupes = [...seen.entries()].filter(([, n]) => n > 1)
    expect(dupes, '不应存在重复料号').toEqual([])
  })
})

// ═══════════════════════════════════════════════════════════════
// 4. 真实查询正反例（hard constraint 语义）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 hard constraint 正反例', () => {
  const request = (over: Partial<CandidateRequest>): CandidateRequest => ({
    category: 'inductor',
    textTokens: [],
    capability: {},
    ...over
  })

  it('exact PN + 正确尺寸 5.0×5.0mm → hard 命中', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(
        materialCandidatePassesConstraints(request({ exactPartNumber: pn, package: '5.0×5.0mm' }), entry),
        `${pn} 正确尺寸应命中`
      ).toBe(true)
    }
  })

  it('exact PN + 错误 code 拆位尺寸 5.0×1.2mm → hard 过滤', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(
        materialCandidatePassesConstraints(request({ exactPartNumber: pn, package: SWPA5012_OFFICIAL.naiveCodeSplit }), entry),
        `${pn} code 拆位尺寸应被过滤`
      ).toBe(false)
    }
  })

  it('coreValue 10μH + 正确尺寸 → 100MT 命中；22μH → 两条均不命中', () => {
    const e100 = partDatabase.find((e) => e.partNumber === 'SWPA5012S100MT')!
    const e150 = partDatabase.find((e) => e.partNumber === 'SWPA5012S150MT')!
    expect(materialCandidatePassesConstraints(request({ coreValue: 10e-6, package: '5.0×5.0mm' }), e100)).toBe(true)
    expect(materialCandidatePassesConstraints(request({ coreValue: 15e-6, package: '5.0×5.0mm' }), e150)).toBe(true)
    // 交叉负例：感值是 hard constraint
    expect(materialCandidatePassesConstraints(request({ coreValue: 15e-6, package: '5.0×5.0mm' }), e100)).toBe(false)
    expect(materialCandidatePassesConstraints(request({ coreValue: 10e-6, package: '5.0×5.0mm' }), e150)).toBe(false)
  })

  it('错误封装 4.0×4.0mm → 两条均被过滤', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(materialCandidatePassesConstraints(request({ package: '4.0×4.0mm' }), entry), `${pn} 4.0×4.0mm`).toBe(false)
    }
  })

  it('series 为 hard constraint：SWPA5012 请求命中，SWPA5040 请求过滤', () => {
    for (const { pn } of CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === pn)!
      expect(materialCandidatePassesConstraints(request({ series: 'SWPA5012' }), entry)).toBe(true)
      expect(materialCandidatePassesConstraints(request({ series: 'SWPA5040' }), entry)).toBe(false)
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 5. 真实检索（走正式查询入口）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 检索', () => {
  it('按料号检索可找到对应条目', () => {
    for (const { pn } of CANDIDATES) {
      const hits = evaluateExact('inductor', pn).decisions.map((decision) => decision.fact.entry.partNumber)
      expect(hits, `${pn} 按料号检索`).toContain(pn)
    }
  })

  // 「10μH 5012」式感值+系列码、厂商名关键词检索与旧 OR token 行为不同：
  // 正式入口不按厂商名/裸系列码做 OR 召回（系列由料号规则与 series 约束表达），
  // 不为保留旧 OR 结果放宽硬约束，故这两条断言随旧扫描器退役；
  // 对应 catalog 落库与 series 断言保留在本文件上方各 describe。
})

// ═══════════════════════════════════════════════════════════════
// 6. 无回归：既有 SWPA5040 与新条目互不影响
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 无回归', () => {
  it('既有 SWPA5040S100MT 的 dcr 未被本轮改写；无证 ratedCurrent 已按映射契约清除', () => {
    const entry = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')!
    expect(entry.specs.dcr).toBe('85mΩ')
    // 见 `PART_NUMBER_INDUCTOR_CURRENT_MAPPING_RULES` §9：SOURCE_PENDING 值在数据切片阶段清除，
    // 不填 replacement、不 MOVE 到 saturationCurrent/rmsCurrent。
    expect(entry.specs.ratedCurrent).toBeUndefined()
    expect(entry.specs.saturationCurrent).toBeUndefined()
    expect(entry.specs.rmsCurrent).toBeUndefined()
  })

  it('既有 SWPA5040 扩展条目电流字段仍留空', () => {
    for (const pn of ['SWPA5040S120MT', 'SWPA5040S220MT']) {
      const specs = partDatabase.find((e) => e.partNumber === pn)?.specs ?? {}
      expect(specs.ratedCurrent, `${pn}`).toBeUndefined()
      expect(specs.saturationCurrent, `${pn}`).toBeUndefined()
      expect(specs.rmsCurrent, `${pn}`).toBeUndefined()
    }
  })

  it('catalog 总数为 101（94 → +2 Slice04 → +3 Scientic/SKFB → +2 CCTC MLCC）', () => {
    expect(partDatabase).toHaveLength(101)
  })

  it('其它类别条目数量未受本轮影响（resistor 24）；inductor 18、mlcc 59 为授权扩展后的结果', () => {
    const byCat = (c: string) => partDatabase.filter((e) => e.category === c).length
    expect(byCat('resistor')).toBe(24)
    // Slice04 期间为 15（SWPA 系列）；新增 3 条 Scientic/SKFB 后为 18。
    // 该数字随 catalog 授权扩展同步更新，不代表 SWPA 既有条目被改写。
    expect(byCat('inductor')).toBe(18)
    // 本切片期间为 57；新增 2 条 CCTC/三环 MLCC 后为 59。
    // 同样属随授权扩展同步更新的计数，不代表既有 MLCC 条目被改写。
    expect(byCat('mlcc')).toBe(59)
  })
})

// ═══════════════════════════════════════════════════════════════
// 7. V2 full-pool input evaluation (original literal facts retained)
// ═══════════════════════════════════════════════════════════════

/**
 * 真实 V2 complete-pool decision assertions.
 *
 * 公制双轴 mm 尺寸（如 `5.0×5.0mm`）与无单位尺寸、表单及结构化封装列一致，
 * 在 free-text / 整行 BOM / 智能选型中作为 package 硬约束（去掉 mm 后缀）；
 * 错误或未登记的 footprint 不会因丢失 package 约束而误命中其他尺寸条目。
 */
describe('Sunlord SWPA5012 文本判定', () => {
  it('exact PN 命中显式未验证事实；资格保持不可自动确认', () => {
    for (const { pn } of CANDIDATES) {
      const out = evaluateExact('inductor', pn)
      expectNoRequestErrors(out)
      expectDisposition(find(out, pn), {
        source: 'bundled-unverified',
        compatible: true,
        eligibleForVerifiedSelection: false
      })
      expect(find(out, pn)?.relevance).toBe('strong')
      expect(referenceFields(find(out, pn)), `${pn} 不应有 reference 原因`).toEqual([])
      expect(out.decisions, `${pn} exact 查询应唯一命中`).toHaveLength(1)
    }
  })

  it('参数查询 10μH / 15μH + 正确尺寸 5.0×5.0mm 命中库内并推荐', () => {
    const pairs: Array<[string, string]> = [
      ['10μH 5.0×5.0mm', 'SWPA5012S100MT'],
      ['15μH 5.0×5.0mm', 'SWPA5012S150MT']
    ]
    for (const [text, pn] of pairs) {
      const out = evaluateMaterialLibraryText(text, 'inductor')
      expectNoRequestErrors(out)
      expect(requestOf(out).coreValue, `${text} coreValue`).toBeCloseTo(parseFloat(text) * 1e-6, 12)
      const hit = find(out, pn)
      expectDisposition(hit, {
        source: 'bundled-unverified',
        compatible: true,
        eligibleForVerifiedSelection: false
      })
      expect(referenceFields(hit), `${pn} 不应有 reference 原因`).toEqual([])
    }
  })

  it('加上 ±20% 精度条件仍为 compatible 且 recommended', () => {
    for (const text of ['10μH 5.0×5.0mm ±20%', '15μH 5.0×5.0mm ±20%']) {
      const out = evaluateMaterialLibraryText(text, 'inductor')
      expectNoRequestErrors(out)
      expect(requestOf(out).capability.tolerance, `${text} tolerance`).toBe('±20%')
      const pn = text.startsWith('10') ? 'SWPA5012S100MT' : 'SWPA5012S150MT'
      expectDisposition(find(out, pn), {
        source: 'bundled-unverified',
        compatible: true,
        eligibleForVerifiedSelection: false
      })
    }
  })

  it('感值是 hard constraint：10μH 查询不返回 150MT，15μH 查询不返回 100MT', () => {
    const out100 = evaluateMaterialLibraryText('10μH 5.0×5.0mm', 'inductor')
    expect(find(out100, 'SWPA5012S100MT')).toBeDefined()
    expect(find(out100, 'SWPA5012S150MT'), '10μH 不应命中 15μH 条目').toBeUndefined()

    const out150 = evaluateMaterialLibraryText('15μH 5.0×5.0mm', 'inductor')
    expect(find(out150, 'SWPA5012S150MT')).toBeDefined()
    expect(find(out150, 'SWPA5012S100MT'), '15μH 不应命中 10μH 条目').toBeUndefined()
  })

  it('series 作为 hard constraint：SWPA5012 请求只返回本系列条目', () => {
    const out = evaluateMaterialLibraryText('10μH 5.0×5.0mm SWPA5012', 'inductor')
    expectNoRequestErrors(out)
    expect(requestOf(out).series).toBe('SWPA5012')
    expectDisposition(find(out, 'SWPA5012S100MT'), {
      source: 'bundled-unverified',
      compatible: true,
      eligibleForVerifiedSelection: false
    })
    // 同感值同 footprint 的 SWPA5040 条目被 series 约束过滤
    expect(find(out, 'SWPA5040S100MT'), 'SWPA5040 应被 series 约束过滤').toBeUndefined()
  })

  it('公制双轴尺寸 5.0×1.2mm 作为 package 硬约束，不误命中 5.0×5.0mm 条目', () => {
    const out = evaluateMaterialLibraryText('10μH 5.0×1.2mm', 'inductor')
    expectNoRequestErrors(out)
    expect(requestOf(out).textTokens).toEqual([])
    expect(requestOf(out).package).toBe('5.0×1.2')
    expect(out.understanding.residualTokens).toEqual([])
    expect(out.complete).toBe(true)
    expect(out.decisions).toEqual([])
  })

  it('公制双轴尺寸 4.0×4.0mm 作为 package 硬约束，不误命中 5.0×5.0mm 条目', () => {
    const out = evaluateMaterialLibraryText('10μH 4.0×4.0mm', 'inductor')
    expectNoRequestErrors(out)
    expect(requestOf(out).textTokens).toEqual([])
    expect(requestOf(out).package).toBe('4.0×4.0')
    expect(out.understanding.residualTokens).toEqual([])
    expect(out.complete).toBe(true)
    expect(out.decisions).toEqual([])
  })

  it('公制毫米尺寸作为 package 硬约束并按相同 footprint 返回候选', () => {
    const out = evaluateMaterialLibraryText('10μH 5.0×5.0mm', 'inductor')
    const pns = out.decisions.map((decision) => decision.fact.entry.partNumber)
    expect(requestOf(out).package).toBe('5.0×5.0')
    expect(out.complete).toBe(true)
    expect(out.understanding.residualTokens).not.toContain('5.0×5.0mm')
    expect(pns).toContain('SWPA5012S100MT')
    expect(pns).toContain('SWPA5040S100MT')
    for (const pn of ['SWPA5012S100MT', 'SWPA5040S100MT']) {
      const entry = partDatabase.find((candidate) => candidate.partNumber === pn)!
      expect(entry.specs.inductance).toBe('10μH')
      expect(normalizeSize(entry.specs.size)).toBe('5050')
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 8. 真实 evaluateSpec（规格对象入口）
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 规格对象判定', () => {
  it('规格对象 10μH / 15μH ±20% 5.0×5.0mm → compatible，来源保持未验证', () => {
    const cases: Array<[number, string]> = [
      [10e-6, 'SWPA5012S100MT'],
      [15e-6, 'SWPA5012S150MT']
    ]
    for (const [inductance, pn] of cases) {
      const out = evaluateMaterialLibrarySpec('inductor', { inductance, tolerance: '±20%', package_: SWPA5012_OFFICIAL.nominalLxW, raw: '' })
      expectNoRequestErrors(out)
      expect(requestOf(out).coreValue).toBeCloseTo(inductance, 15)
      expect(requestOf(out).package).toBe(SWPA5012_OFFICIAL.nominalLxW)
      expect(requestOf(out).capability.tolerance).toBe('±20%')
      const hit = find(out, pn)
      expectDisposition(hit, {
        source: 'bundled-unverified',
        compatible: true,
        eligibleForVerifiedSelection: false
      })
      expect(referenceFields(hit)).toEqual([])
    }
  })

  it('正确尺寸 5.0×5.0mm 作为 package 硬约束通过', () => {
    const out = evaluateMaterialLibrarySpec('inductor', { inductance: 10e-6, package_: '5.0×5.0mm', raw: '' })
    expectNoRequestErrors(out)
    expect(requestOf(out).package).toBe('5.0×5.0mm')
    expectDisposition(find(out, 'SWPA5012S100MT'), {
      source: 'bundled-unverified',
      compatible: true,
      eligibleForVerifiedSelection: false
    })
  })

  it('冲突尺寸作为 package 硬约束被过滤（5.0×1.2mm / 4.0×4.0mm）', () => {
    for (const pkg of [SWPA5012_OFFICIAL.naiveCodeSplit, '4.0×4.0mm']) {
      const out = evaluateMaterialLibrarySpec('inductor', { inductance: 10e-6, package_: pkg, raw: '' })
      expectNoRequestErrors(out)
      expect(requestOf(out).package, `${pkg} 应成为 package 约束`).toBe(pkg)
      expect(find(out, 'SWPA5012S100MT'), `${pkg} 应过滤 100MT`).toBeUndefined()
      expect(find(out, 'SWPA5012S150MT'), `${pkg} 应过滤 150MT`).toBeUndefined()
    }
  })

  it('缺少核心参数（仅 5.0×5.0mm）→ missingCoreParameter，不执行候选匹配', () => {
    const out = evaluateMaterialLibrarySpec('inductor', { inductance: 0, package_: '5.0×5.0mm', raw: '' })
    expect(out.missingCore).toBe(true)
    expect(out.decisions).toEqual([])
    expect(out.requestErrors).toEqual([])
  })

  it('DCR capability 满足时不产生 reference（0.5Ω > 条目 413mΩ）', () => {
    const out = evaluateMaterialLibrarySpec('inductor', { inductance: 10e-6, package_: '5.0×5.0mm', dcr: 0.5, raw: '' })
    expectNoRequestErrors(out)
    expect(requestOf(out).capability.dcrLimit).toBeCloseTo(0.5, 10)
    expectDisposition(find(out, 'SWPA5012S100MT'), {
      source: 'bundled-unverified',
      compatible: true,
      eligibleForVerifiedSelection: false
    })
  })
})

// ═══════════════════════════════════════════════════════════════
// 9. 电流字段 unknown：不伪造能力，也不伪造数值
// ═══════════════════════════════════════════════════════════════

describe('Sunlord SWPA5012 电流 unknown 语义（不伪造能力或数值）', () => {
  it('前置事实：两条新条目没有任何电流维度可被读取', () => {
    for (const { pn } of CANDIDATES) {
      const specs = partDatabase.find((e) => e.partNumber === pn)?.specs ?? {}
      expect(specs.ratedCurrent, `${pn} ratedCurrent`).toBeUndefined()
      expect(specs.saturationCurrent, `${pn} saturationCurrent`).toBeUndefined()
      expect(specs.rmsCurrent, `${pn} rmsCurrent`).toBeUndefined()
      // 原厂 Isat/Irms 数值不得以任何别名出现在 specs 中
      const serialized = JSON.stringify(specs)
      expect(serialized, `${pn} 不应出现 1.4A/0.85A 等 Isat/Irms 值`).not.toMatch(/1\.4\s*A|0\.85\s*A/)
    }
  })

  it('V2 文本输入电流需求 → 100MT 保留 unknown capability 原因且不可自动确认', () => {
    const out = evaluateMaterialLibraryText('10μH 5.0×5.0mm 1A', 'inductor')
    expectNoRequestErrors(out)
    expect(requestOf(out).capability.current).toEqual({ effective: 1 })
    const hit = find(out, 'SWPA5012S100MT')
    expectDisposition(hit, {
      source: 'bundled-unverified',
      compatible: false,
      eligibleForVerifiedSelection: false
    })
    expect(referenceFields(hit)).toEqual(['effectiveCurrentLimit'])
    const reason = hit?.comparison.capabilityReasons[0]
    // 数据缺失 → actual 为 unknown（不是伪造的数值），required 保留输入原文字面
    expect(reason?.actual).toBe('unknown')
    expect(reason?.required).toBe('1A')
  })

  it('V2 文本输入恰等于原厂 Irms/Isat 数值也不提升为已证能力', () => {
    // 0.85A = 原厂 Irms Max.，1.50A ≈ 原厂 Isat Typ.；条目未登记 → 仍为 reference
    for (const text of ['10μH 5.0×5.0mm 0.85A', '10μH 5.0×5.0mm 1.5A']) {
      const out = evaluateMaterialLibraryText(text, 'inductor')
      expectNoRequestErrors(out)
      const hit = find(out, 'SWPA5012S100MT')
      expectDisposition(hit, {
        source: 'bundled-unverified',
        compatible: false,
        eligibleForVerifiedSelection: false
      })
      expect(hit?.comparison.capabilityReasons[0]?.actual, `${text} actual`).toBe('unknown')
    }
  })

  it('V2 规格对象无修饰电流输入走 effective 维度，同样保留 unknown', () => {
    const out = evaluateMaterialLibrarySpec('inductor', { inductance: 10e-6, package_: '5.0×5.0mm', satCurrent: 1 })
    expectNoRequestErrors(out)
    expect(requestOf(out).capability.current).toEqual({ effective: 1 })
    const hit = find(out, 'SWPA5012S100MT')
    expectDisposition(hit, {
      source: 'bundled-unverified',
      compatible: false,
      eligibleForVerifiedSelection: false
    })
    expect(referenceFields(hit)).toEqual(['effectiveCurrentLimit'])
    expect(hit?.comparison.capabilityReasons[0]?.actual).toBe('unknown')
  })

  it.each(CLEARED_CURRENT_CASES)('$pn：已清除 ratedCurrent，且不回填其它电流维度', ({ pn }) => {
      const entry = partDatabase.find((e) => e.partNumber === pn)
      expect(entry, `${pn} 应仍在真实 catalog 内`).toBeDefined()
      expect(entry?.category, `${pn} 应为 inductor`).toBe('inductor')
      expect(entry?.specs.ratedCurrent, `${pn} ratedCurrent 应已清除`).toBeUndefined()
      expect(entry?.specs.saturationCurrent, `${pn} 不得 MOVE 到 saturationCurrent`).toBeUndefined()
      expect(entry?.specs.rmsCurrent, `${pn} 不得 MOVE 到 rmsCurrent`).toBeUndefined()
  })

  it.each(CLEARED_CURRENT_CASES)(
    '$pn：电流要求必须命中 catalog 并返回 reference / unknown / 不推荐',
    ({ pn, inductance }) => {
      const out = evaluateMaterialLibraryText(`${inductance} ${pn} 1A`, 'inductor')
      expectNoRequestErrors(out)
      expect(requestOf(out).capability.current).toEqual({ effective: 1 })

      const hit = find(out, pn)
      expect(hit, `${pn} 必须作为候选命中真实 catalog`).toBeDefined()
      expectDisposition(hit, {
        source: 'bundled-unverified',
        compatible: false,
        eligibleForVerifiedSelection: false
      })
      const reason = hit?.comparison.capabilityReasons.find((r) => r.field === 'effectiveCurrentLimit')
      expect(reason, `${pn} 必须保留电流 reference 原因`).toBeDefined()
      expect(reason?.actual, `${pn} actual 应为 unknown`).toBe('unknown')
    }
  )

  it('清除后：18 条 inductor 的所有电流字段均为空', () => {
    const inductors = partDatabase.filter((entry) => entry.category === 'inductor')
    const currentFields = [
      'ratedCurrent',
      'saturationCurrent',
      'rmsCurrent',
      'isat',
      'irms',
      'effectiveCurrentLimit'
    ] as const

    expect(inductors).toHaveLength(18)
    for (const entry of inductors) {
      for (const field of currentFields) {
        expect(entry.specs[field], `${entry.partNumber} ${field} 应为空`).toBeUndefined()
      }
    }
  })

  it('V2 catalog facts 覆盖文本、两种 BOM Context 与规格投影（SPM 使用 4.7μH）', () => {
    const pn = 'SPM5030T-4R7M'
    const cases: Array<{ context: string; outcome: MaterialLibraryEvaluation }> = [
      {
        context: 'FREE_TEXT_SEARCH',
        outcome: evaluateMaterialLibraryText(`${pn} 4.7μH 5.2×5.0mm 1A`, 'inductor')
      },
      {
        context: 'FULL_BOM_ROW',
        outcome: evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'inductor', text: `L1, ${pn}, 4.7μH, 5.2×5.0mm, 1A` })
      },
      {
        context: 'STRUCTURED_BOM_FIELDS',
        outcome: evaluateMaterialLibraryBom({
          context: 'STRUCTURED_BOM_FIELDS',
          category: 'inductor',
          fields: [
            { name: 'manufacturerPartNumber', value: pn },
            { name: 'value', value: '4.7μH' },
            { name: 'package', value: '5.2×5.0mm' },
            { name: 'current', value: '1A' }
          ]
        })
      },
      {
        context: 'V2 typed spec',
        outcome: evaluateMaterialLibrarySpec('inductor', { inductance: 4.7e-6, package_: '5.2×5.0mm', satCurrent: 1 })
      }
    ]

    for (const { context, outcome } of cases) {
      expectNoRequestErrors(outcome)
      expect(requestOf(outcome).capability.current, `${context} 电流请求`).toEqual({ effective: 1 })
      const hit = find(outcome, pn)
      expect(hit, `${context} 必须通过真实 catalog 命中 ${pn}`).toBeDefined()
      expectDisposition(hit, {
        source: 'bundled-unverified',
        compatible: false,
        eligibleForVerifiedSelection: false
      })
      const reason = hit?.comparison.capabilityReasons.find((item) => item.field === 'effectiveCurrentLimit')
      expect(reason, `${context} 必须提供 current reference 原因`).toBeDefined()
      expect(reason?.actual, `${context} actual`).toBe('unknown')
    }
  })

  it('744042100 显式 Irms 请求不得变 compatible（清除后无 rms 维度）', () => {
    const out = evaluateMaterialLibraryText('10μH 2.8×2.8mm Irms 1A', 'inductor')
    const hit = find(out, '744042100')
    expect(hit, '744042100 应在候选内').toBeDefined()
    expect(hit?.compatible, 'Irms 请求不得因旧 rated 而 compatible').toBe(false)
    expect(hit?.comparison.capabilityReasons.find((r) => r.field === 'rmsCurrent')?.actual).toBe('unknown')
  })

  it('不伪造能力：未输入电流条件时，两条条目仍为 compatible（unknown 不参与处置）', () => {
    for (const { pn } of CANDIDATES) {
      const out = evaluateExact('inductor', pn)
      const hit = find(out, pn)
      expect(hit?.compatible, `${pn} 无电流输入时不应因未知而 reference`).toBe(true)
      expect(referenceFields(hit), `${pn} 不应产生 reference 原因`).toEqual([])
    }
  })
})
