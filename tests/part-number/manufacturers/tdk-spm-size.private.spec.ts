/**
 * `PART_NUMBER_TDK_SPM_SIZE_SEMANTICS_IMPLEMENTATION` —— TDK SPM5030 尺寸语义验收。
 *
 * 现行品类边界：`docs/architecture.md#category-boundaries`。
 *
 * 独立 expected 来源（TDK 原厂，核对日期 2026-09-28）：
 * - SPM5030 type datasheet：Part Number Construction 将整段 `5030` 映射为 L×W×H `5.2×5.0×3.0 mm`；
 * - `SPM5030T-4R7M` 产品页：Length(L) `5.20mm ±0.30mm`、Width(W) `5.00mm ±0.30mm`、
 *   Thickness/Height `3.00mm Max.`，Inductance `4.7μH ±20% at 100kHz`，DCR Typ `45mΩ`。
 *
 * 冻结口径：
 * - `series` / `5030` 是 **type code**，不是尺寸公式；
 * - `specs.size` 与 parser `尺寸` 统一为**名义 L×W footprint `5.2×5.0mm`**，说明 `L×W mm`；
 * - 高度 `3.0mm max` 只作独立说明，**不得**进入 `size` 的 W 槽；
 * - 旧 `5.0×3.0mm` 不再作为该 type 的等价 L×W；显式要求它时按 hard conflict `filtered`（含 exact PN）；
 * - 不为旧值建 alias；裸 `5030` 不得自动成为 `5.2×5.0mm` 的尺寸别名。
 *
 * 本文件不断言通用 `normalizeSize` / evaluator 契约变更。
 */
import { describe, expect, it } from 'vitest'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { projectInductorParams } from '@/features/materials/part-number/categories/inductor/projection'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import { normalizeSize } from '@/shared/units/component-units'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { ParsedParam } from '@/domain/part-number/types'

import { evaluateMaterialLibraryRequest } from '../support/historical-material-business'

/** 原厂核对的独立 expected（不取自 parser 或既有 catalog） */
const OFFICIAL = {
  partNumber: 'SPM5030T-4R7M',
  verifiedAt: '2026-09-28',
  series: 'SPM5030',
  /** 名义 L×W footprint（tdk datasheet: 5.2×5.0；产品页 L 5.20±0.30 / W 5.00±0.30） */
  nominalLxW: '5.2×5.0mm',
  /** 高度独立说明，不得进入 size 槽 */
  heightNote: '3.0mm max',
  inductance: '4.7μH',
  tolerance: '±20%',
  /** 旧错误 L×T 写法，仅用于反例 */
  legacyWrongSize: '5.0×3.0mm'
} as const

function paramOf(params: ParsedParam[], name: string): string | undefined {
  return params.find((p) => p.name === name)?.value
}

function descOf(params: ParsedParam[], name: string): string | undefined {
  return params.find((p) => p.name === name)?.description
}

const spmEntry = partDatabase.find((e) => e.partNumber === OFFICIAL.partNumber)

/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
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

describe('TDK SPM5030：parser 尺寸口径', () => {
  it('parser 对 SPM5030T-4R7M 输出名义 L×W 5.2×5.0mm（而非旧 5×3mm）', () => {
    const parsed = parsePartNumber(OFFICIAL.partNumber)
    expect(parsed).not.toBeNull()
    expect(paramOf(parsed!.params, '尺寸')).toBe(OFFICIAL.nominalLxW)
  })

  it('parser 尺寸说明为 L×W mm，且核心感值/精度不变', () => {
    const parsed = parsePartNumber(OFFICIAL.partNumber)
    expect(descOf(parsed!.params, '尺寸')).toContain('L×W mm')
    expect(paramOf(parsed!.params, '电感量')).toBe('4.7 μH')
    expect(paramOf(parsed!.params, '精度')).toBe(OFFICIAL.tolerance)
  })

  it('parser 不再把系列码 5030 输出为 5×3mm 尺寸', () => {
    const parsed = parsePartNumber(OFFICIAL.partNumber)
    const size = paramOf(parsed!.params, '尺寸') ?? ''
    expect(size).not.toBe('5×3mm')
    expect(size).not.toBe(OFFICIAL.legacyWrongSize)
  })

  it('series code 仍是 SPM5030（尺寸迁移不改系列语义）', () => {
    expect(spmEntry?.series).toBe(OFFICIAL.series)
    const parsed = parsePartNumber(OFFICIAL.partNumber)
    // parser 系列参数保持 SPM/SPM5030 家族语义，不得被尺寸取代
    expect(paramOf(parsed!.params, '系列')).toMatch(/SPM/)
  })
})

describe('TDK SPM5030：catalog 与 parser 尺寸一致', () => {
  it('catalog SPM5030T-4R7M 的 specs.size 为名义 L×W 5.2×5.0mm', () => {
    expect(spmEntry).toBeDefined()
    expect(spmEntry!.specs.size).toBe(OFFICIAL.nominalLxW)
  })

  it('catalog 尺寸与 parser 尺寸归一后一致（同一 footprint 口径）', () => {
    const parsed = parsePartNumber(OFFICIAL.partNumber)!
    const parserSize = paramOf(parsed.params, '尺寸')!
    expect(normalizeSize(spmEntry!.specs.size!)).toBe(normalizeSize(parserSize))
  })

  it('catalog 描述/关键词不再出现旧 5.0×3.0mm', () => {
    const hay = [spmEntry!.description, ...spmEntry!.keywords, ...Object.values(spmEntry!.specs)].join(' ')
    expect(hay).not.toContain('5.0×3.0')
    expect(hay).not.toContain('5×3')
  })

  it('高度 3.0mm max 只作独立说明，不进入 specs.size', () => {
    expect(spmEntry!.specs.size).not.toContain('3.0')
    expect(spmEntry!.specs.size).toBe('5.2×5.0mm')
  })
})

describe('TDK SPM5030：exact PN + 显式 footprint hard constraint', () => {
  it('exact PN + 正确尺寸 5.2×5.0mm → 通过', () => {
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: OFFICIAL.partNumber,
      package: '5.2×5.0mm',
      textTokens: [],
      capability: {}
    }
    const result = evaluateMaterialLibraryRequest(request, partDatabase, 'identity')
    expect(result.complete).toBe(true)
    expect(result.page(0, 20).some((decision) => decision.fact.entry.partNumber === OFFICIAL.partNumber)).toBe(true)
  })

  it('exact PN + 冲突尺寸 5.0×3.0mm → 被 hard constraint 过滤', () => {
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: OFFICIAL.partNumber,
      package: OFFICIAL.legacyWrongSize,
      textTokens: [],
      capability: {}
    }
    const result = evaluateMaterialLibraryRequest(request, partDatabase, 'identity')
    expect(result.complete).toBe(true)
    expect(result.page(0, 20)).toEqual([])
  })

  it('exact PN + 冲突尺寸经统一 evaluator → 不返回该候选（filtered）', () => {
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: OFFICIAL.partNumber,
      package: OFFICIAL.legacyWrongSize,
      textTokens: [],
      capability: {}
    }
    const outcome = evaluateMaterialLibraryRequest(request, partDatabase, 'identity')
    expect(outcome.complete).toBe(true)
    expect(outcome.page(0, 20).some((decision) => decision.fact.entry.partNumber === OFFICIAL.partNumber)).toBe(false)
  })

  it('exact PN + 正确尺寸经统一 evaluator → 命中该候选', () => {
    const request: CandidateRequest = {
      category: 'inductor',
      exactPartNumber: OFFICIAL.partNumber,
      package: OFFICIAL.nominalLxW,
      textTokens: [],
      capability: {}
    }
    const outcome = evaluateMaterialLibraryRequest(request, partDatabase, 'identity')
    const hit = outcome.page(0, 20).find((decision) => decision.fact.entry.partNumber === OFFICIAL.partNumber)
    expect(hit).toBeDefined()
  })
})

describe('TDK SPM5030：检索不再复现错误尺寸', () => {
  it('正式查询命中条目不再把 specs.size 呈现为 5.0×3.0mm', () => {
    const hits = evaluateExact('inductor', OFFICIAL.partNumber).decisions
    const hit = hits.find((decision) => decision.fact.entry.partNumber === OFFICIAL.partNumber)
    expect(hit).toBeDefined()
    expect(hit!.fact.entry.specs.size).toBe(OFFICIAL.nominalLxW)
    expect(hit!.fact.entry.specs.size).not.toBe(OFFICIAL.legacyWrongSize)
  })

  it('系列 token 查询 SPM5030 不把裸 5030 当尺寸别名', () => {
    // 裸 5030 不是合法 footprint；在 catalog size=5.2×5.0mm 下不得命中 SPM5030T-4R7M 的尺寸约束
    expect(normalizeSize('5030')).not.toBe(normalizeSize(OFFICIAL.nominalLxW))
    const request: CandidateRequest = {
      category: 'inductor',
      package: '5030',
      textTokens: [],
      capability: {}
    }
    expect(evaluateMaterialLibraryRequest(request).page(0, 20)).toEqual([])
  })
})

// ═══════════════════════════════════════════════════════
// L1 候选（4R7 迁移完成后入库）验收
// 来源（TDK 原厂，核对日期 2026-09-28）：
// - SPM5030T-1R0M → 1μH ±20% at 100kHz，L 5.20±0.30 / W 5.00±0.30 / H 3.00 Max.，
//   L Change 8.5A (20% Down)，Temp Rise 10.1A (40°C Rise)，DCR Typ 10.4mΩ / Max 11.5mΩ
// - SPM5030T-2R2M → 2.2μH ±20% at 100kHz，同尺寸，
//   L Change 4.9A (20% Down)，Temp Rise 6.1A (40°C Rise)，DCR Typ 19.3mΩ / Max 21.3mΩ
// ═══════════════════════════════════════════════════════

interface L1Case {
  partNumber: string
  verifiedAt: string
  source: {
    inductance: string
    tolerance: string
    sizeLxW: string
    dcrTyp: string
    /** 原厂区分 L Change / Temperature Rise；本批不将其映射到 ratedCurrent */
    currentSemantics: string
  }
  /** parser 输出核心值 expected */
  parsed: { inductance: string; size: string }
  /** catalog 落库 expected */
  catalog: { inductance: string; tolerance: string; size: string; dcr: string }
}

const L1_CASES: L1Case[] = [
  {
    partNumber: 'SPM5030T-1R0M',
    verifiedAt: '2026-09-28',
    source: {
      inductance: '1μH ±20% at 100kHz',
      tolerance: '±20%',
      sizeLxW: '5.20mm ±0.30mm × 5.00mm ±0.30mm（H 3.00mm Max.）',
      dcrTyp: '10.4mΩ',
      currentSemantics: 'L Change 8.5A (20% Down) / Temp Rise 10.1A (40°C Rise)'
    },
    parsed: { inductance: '1.0 μH', size: '5.2×5.0mm' },
    catalog: { inductance: '1μH', tolerance: '±20%', size: '5.2×5.0mm', dcr: '10.4mΩ' }
  },
  {
    partNumber: 'SPM5030T-2R2M',
    verifiedAt: '2026-09-28',
    source: {
      inductance: '2.2μH ±20% at 100kHz',
      tolerance: '±20%',
      sizeLxW: '5.20mm ±0.30mm × 5.00mm ±0.30mm（H 3.00mm Max.）',
      dcrTyp: '19.3mΩ',
      currentSemantics: 'L Change 4.9A (20% Down) / Temp Rise 6.1A (40°C Rise)'
    },
    parsed: { inductance: '2.2 μH', size: '5.2×5.0mm' },
    catalog: { inductance: '2.2μH', tolerance: '±20%', size: '5.2×5.0mm', dcr: '19.3mΩ' }
  }
]

describe('TDK SPM5030 L1：入库条目验收', () => {
  for (const c of L1_CASES) {
    it(`${c.partNumber}：真实 parser 核心值与尺寸取自原厂口径`, () => {
      const parsed = parsePartNumber(c.partNumber)
      expect(parsed).not.toBeNull()
      expect(paramOf(parsed!.params, '电感量')).toBe(c.parsed.inductance)
      expect(paramOf(parsed!.params, '尺寸')).toBe(c.parsed.size)
      expect(paramOf(parsed!.params, '精度')).toBe(c.catalog.tolerance)
    })

    it(`${c.partNumber}：catalog 落库字段与原厂一致且无重复`, () => {
      const matches = partDatabase.filter((e) => e.partNumber === c.partNumber)
      expect(matches).toHaveLength(1)
      const entry = matches[0]
      expect(entry.category).toBe('inductor')
      expect(entry.manufacturer).toBe('TDK')
      expect(entry.series).toBe(OFFICIAL.series)
      expect(entry.specs.inductance).toBe(c.catalog.inductance)
      expect(entry.specs.tolerance).toBe(c.catalog.tolerance)
      expect(entry.specs.size).toBe(c.catalog.size)
      expect(entry.specs.dcr).toBe(c.catalog.dcr)
      // 本批未冻结 L Change / Temp Rise 到 ratedCurrent 的字段映射 → 不填
      expect(entry.specs.ratedCurrent).toBeUndefined()
    })

    it(`${c.partNumber}：exact PN + 正确尺寸命中、+ 冲突尺寸 filtered`, () => {
      const okRequest: CandidateRequest = {
        category: 'inductor',
        exactPartNumber: c.partNumber,
        package: OFFICIAL.nominalLxW,
        textTokens: [],
        capability: {}
      }
    expect(evaluateMaterialLibraryRequest(okRequest, partDatabase, 'identity').page(0, 20).some((decision) => decision.fact.entry.partNumber === c.partNumber)).toBe(true)
      const badRequest: CandidateRequest = {
        category: 'inductor',
        exactPartNumber: c.partNumber,
        package: OFFICIAL.legacyWrongSize,
        textTokens: [],
        capability: {}
      }
      expect(evaluateMaterialLibraryRequest(badRequest, partDatabase, 'identity').page(0, 20)).toEqual([])
    })

    it(`${c.partNumber}：代表查询可检出且不引入旧尺寸`, () => {
      const hits = evaluateExact('inductor', c.partNumber).decisions
      const hit = hits.find((decision) => decision.fact.entry.partNumber === c.partNumber)
      expect(hit).toBeDefined()
      expect(hit!.fact.entry.specs.size).toBe(OFFICIAL.nominalLxW)
    })
  }

  it('SPM5030 系列三条并存，尺寸一致且 PN 不重复', () => {
    const series = partDatabase.filter((e) => e.series === OFFICIAL.series)
    const pns = series.map((e) => e.partNumber)
    expect(new Set(pns).size).toBe(pns.length)
    for (const e of series) {
      expect(e.specs.size).toBe(OFFICIAL.nominalLxW)
    }
    expect(pns).toContain(OFFICIAL.partNumber)
    expect(pns).toContain('SPM5030T-1R0M')
    expect(pns).toContain('SPM5030T-2R2M')
  })
})

// 只构造语法合法但未收录尺寸映射的反例，不声明这些 PN 已真实投产。
describe('SPM 未核实尺寸码不生成物理尺寸', () => {
  for (const code of ['4012', '6530', '9999']) {
    it(code + ' 保留代号且不进入请求或候选 footprint', () => {
      const outcome = parseBusinessPartNumber({ kind: 'parse', partNumber: 'SPM' + code + 'T-4R7M' })
      expect(outcome.status).toBe('matched')
      expect(outcome.matches).toHaveLength(1)
      const match = outcome.matches[0]
      expect(match.parameters).toContainEqual(expect.objectContaining({ name: '封装代号', value: code }))
      expect(match.parameters.some(param => param.name === '尺寸')).toBe(false)
      expect(projectInductorParams(match.parameters, null).package).toBeUndefined()
      const fact = parsedBusinessFact(match)
      expect(fact.entry.specs.size).toBeUndefined()
      expect(fact.entry.specs.inductance).toBe('4.7 μH')
      expect(fact.entry.specs.tolerance).toBe('±20%')
    })
  }
})
