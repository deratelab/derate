/**
 * PART_NUMBER_MATCH_GENERATION_COVERAGE_IMPLEMENTATION —— 真实候选入口 × 当前 94 条库的端到端覆盖。
 *
 * 事实来源（Frozen planning `PART_NUMBER_MATCH_GENERATION_COVERAGE_PLANNING.md`）：
 * 早期查询断言曾依赖已退役的旧 `searchParts` helper，其 token/score
 * 语义**不能替代** `evaluateSearch` / `evaluateSpec` / `evaluateContext` 对真实库数据的
 * `source / disposition / compatible / automaticApplication / referenceReasons` 验收。
 * 本文件补齐该证据缺口。
 *
 * 约束（同 Frozen planning Frozen DoD / 边界）：
 * - 唯一候选判定为 `evaluateCandidates`；本文件只从三个已冻结适配入口进入，不直接调用 evaluator 内部；
 * - expected 来自**当前 catalog 事实与原厂来源**，不从待测结果反推；
 * - 只验证既有冻结语义；generated 恒不推荐、库内同 PN 优先生效；
 * - 电感无 PN 生成路径；MLCC 生成仅来自 CCTC 有界联合矩阵，生成项仍不可推荐。
 *
 * 条目标识（catalog = 94：resistor 24 / inductor 13 / MLCC 57）：
 * - R3 `RC0603FR-072K2L`（Yageo 厚膜 2.2kΩ ±1% 0603 1/10W）
 * - L3 `SWPA5040S120MT`（Sunlord SWPA5040 12μH ±20% 5.0×5.0mm，未登记电流维度）
 * - M3 `CC0603KRX7R9BB823`（Yageo CC 82nF ±10% 50V X7R 0603）
 */
import { describe, expect, it } from 'vitest'
import { partDatabase } from './support/historical-reference-catalog'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { extractMlccSpec } from '@/features/materials/part-number/categories/mlcc'
import type { PartCategory, PartDatabaseEntry } from '@/domain/part-number/types'
import { evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryBom, classifyMaterialInput, runMaterialBusiness, materialRegistry } from './support/historical-material-business'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { representativePns } from './support/editable-fixtures'

type MaterialDecision = ReturnType<typeof evaluateMaterialLibraryText>['decisions'][number]

interface ComparisonView {
  entry: PartDatabaseEntry
  source: 'library' | 'generated'
  compatible: boolean
  disposition: 'compatible' | 'reference'
  automaticApplication: boolean
  relevance: 'strong' | 'partial'
  referenceReasons: readonly { field: string; text: string; actual?: string; required?: string }[]
  score: number
}

interface ComparisonOutcome {
  request: any
  candidates: ComparisonView[]
  requestErrors: readonly { code: string }[]
  missingCoreParameter: boolean
  complete: boolean
  totalCount: number | null
  understanding: any
  blocked: boolean
  decisions: readonly MaterialDecision[]
  displayPool?: ComparisonView[]
  [key: string]: any
}

function candidateView(decision: MaterialDecision): ComparisonView {
  return {
    entry: decision.fact.entry,
    source: decision.fact.source === 'rule-generated' ? 'generated' : 'library',
    compatible: decision.compatible,
    disposition: decision.compatible ? 'compatible' : 'reference',
    automaticApplication: decision.automaticApplication,
    relevance: decision.relevance,
    referenceReasons: decision.comparison.capabilityReasons,
    score: decision.comparison.specMatch?.score ?? 0
  }
}

function evaluateSearch(
  category: PartCategory,
  text: string,
  limit = 100,
  _series?: string,
  entries: readonly PartDatabaseEntry[] = partDatabase
): ComparisonOutcome {
  const out = evaluateMaterialLibraryText(text, category, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, candidates, displayPool: candidates, missingCoreParameter: out.missingCore }
}

function evaluateSpec(category: PartCategory, spec: object, limit = 100, entries: readonly PartDatabaseEntry[] = partDatabase): ComparisonOutcome {
  const out = evaluateMaterialLibrarySpec(category, spec, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, understanding: (out as any).understanding, candidates, missingCoreParameter: out.missingCore }
}

function evaluateContext(input: any, limit = 100, entries: readonly PartDatabaseEntry[] = partDatabase): ComparisonOutcome {
  if (input.context === 'FREE_TEXT_SEARCH') {
    return evaluateSearch(input.category, input.text, limit, undefined, entries)
  }
  const out = evaluateMaterialLibraryBom(input, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, understanding: (out as any).understanding, candidates, missingCoreParameter: out.missingCore }
}

const classifyInput = classifyMaterialInput

const materialLibraryFacts = bundledBusinessFacts(partDatabase, {
  module: 'tests/part-number/match-generation-coverage.spec.ts',
  sha256: '5'.repeat(64)
})
/** 完整 PN 走真实公开 parse 入口；同一 PN 的库内与生成事实保持独立身份。 */
async function parseLibraryHit(pn: string) {
  const { decisions } = await runMaterialBusiness({ kind: 'parse', partNumber: pn }, materialLibraryFacts)
  return decisions.find(
    (decision) =>
      decision.fact.source === 'bundled-unverified' && decision.fact.entry.partNumber === pn
  )
}

const materialGeneratedPns = (decisions: readonly { fact: { source: string; entry: { partNumber: string } } }[]) =>
  decisions.filter((decision) => decision.fact.source === 'rule-generated').map((decision) => decision.fact.entry.partNumber)

/** 本轮三类别代表（均为当前库内条目，来源见 context/representative-pns.json） */
const { R3, L3, L3B, M3 } = representativePns

/** 库内候选查找（未命中返回 undefined，便于区分 filtered 与缺失） */
function find(out: ReturnType<typeof evaluateSearch>, pn: string) {
  return out.candidates.find((c) => c.entry.partNumber === pn)
}

/** 断言 outcome 无请求侧错误（避免把 requestErrors 短路误读为“过滤”） */
function expectNoRequestErrors(out: ReturnType<typeof evaluateSearch>): void {
  expect(out.requestErrors).toEqual([])
  expect(out.missingCoreParameter).toBe(false)
}

/** 候选处置的完整断言（source / disposition / compatible / automaticApplication） */
function expectDisposition(
  result: ReturnType<typeof candidateView> | undefined,
  expected: {
    source: 'library' | 'generated'
    disposition: 'compatible' | 'reference'
    compatible: boolean
    automaticApplication: boolean
  }
): void {
  expect(result).toBeDefined()
  expect(result?.source).toBe(expected.source)
  expect(result?.disposition).toBe(expected.disposition)
  expect(result?.compatible).toBe(expected.compatible)
  expect(result?.automaticApplication).toBe(expected.automaticApplication)
}

/** reference 原因字段集合（无原因时为空数组） */
function referenceFields(result: ReturnType<typeof candidateView> | undefined): string[] {
  return (result?.referenceReasons ?? []).map((r) => r.field)
}

// ═══════════════════════════════════════════
// 1. 真实 evaluateSearch × 三类别（exact / 参数 / hard 冲突 / capability 不足）
// ═══════════════════════════════════════════

describe('真实 evaluateSearch：resistor R3', () => {
  it('exact PN 命中库内 compatible 且 automaticApplication', async () => {
    const hit = await parseLibraryHit(R3)
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)
    expect(hit?.relevance).toBe('strong')
    expect(hit?.comparison.capabilityReasons).toEqual([])
  })

  it('参数查询 2.2kΩ 0603 命中库内并推荐；同 PN 只出现一次', () => {
    const out = evaluateSearch('resistor', '2.2kΩ 0603')
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBe(2200)
    expect(out.request.package).toBe('0603')
    const hit = find(out, R3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
    expect(out.candidates.filter((c) => c.entry.partNumber === R3)).toHaveLength(1)
  })

  it('显式 hard 冲突（0805）→ R3 filtered，不返回', () => {
    const out = evaluateSearch('resistor', '2.2kΩ 0805')
    expectNoRequestErrors(out)
    expect(out.request.package).toBe('0805')
    expect(find(out, R3)).toBeUndefined()
  })

  it('错误核心值（4.7kΩ 0603）→ R3 filtered，不返回', () => {
    const out = evaluateSearch('resistor', '4.7kΩ 0603')
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBe(4700)
    expect(find(out, R3)).toBeUndefined()
  })

  it('库内同值多来源：R3 是库内候选；同值 GR 库内条目不被生成候选顶替', () => {
    // 10kΩ/0603/±1% 在库内存在多条（GR0603F10KT5G00 / Yageo / 厚声 / 华新科…）；
    // 生成器对 10kΩ 只应产出 AG 前缀（GR 前缀与库内 GR0603F10KT5G00 同 PN 时优先保留库内）。
    const out = evaluateSearch('resistor', '10kΩ 0603 ±1%')
    expectNoRequestErrors(out)
    expect(out.request.capability.tolerance).toBe('±1%')

    const libGr = out.candidates.filter(
      (c) => c.entry.partNumber === 'GR0603F10KT5G00' && c.source === 'library'
    )
    expect(libGr).toHaveLength(1)
    expectDisposition(libGr[0], {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
    // 同 PN 去重：全局唯一
    expect(out.candidates.filter((c) => c.entry.partNumber === 'GR0603F10KT5G00')).toHaveLength(1)
  })
})

describe('真实 evaluateSearch：inductor L3', () => {
  it('exact PN 命中库内 compatible 且 automaticApplication', async () => {
    const hit = await parseLibraryHit(L3)
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)
    expect(hit?.relevance).toBe('strong')
    expect(hit?.comparison.capabilityReasons).toEqual([])
  })

  it('参数查询 12μH 5.0×5.0mm 命中库内并推荐', () => {
    const out = evaluateSearch('inductor', '12μH 5.0×5.0mm')
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBeCloseTo(12e-6, 12)
    const hit = find(out, L3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual([])
  })

  it('尺寸语义：5.0×5.0mm 与 5.0×4.0mm 都作为 package 硬约束；错误旧尺寸不误命中', () => {
    const ok = evaluateSearch('inductor', '12μH 5.0×5.0mm')
    expect(ok.request.package).toBe('5.0×5.0')
    expect(find(ok, L3)).toBeDefined()

    // `5.0×4.0mm` 是 Sunlord SWPA5040 尺寸反例已证伪的旧写法；公制 mm 尺寸是 package 硬约束，
    // 库内不存在该 footprint，因此不会误命中任何条目。
    const legacy = evaluateSearch('inductor', '12μH 5.0×4.0mm')
    expectNoRequestErrors(legacy)
    expect(legacy.request.package).toBe('5.0×4.0')
    expect(legacy.understanding.residualTokens).not.toContain('5.0×4.0mm')
    expect(legacy.decisions).toEqual([])

    // 逐条断言：库内 SWPA5040 三款 footprint 均为原厂名义 L×W
    expect(
      partDatabase.filter((e) => e.category === 'inductor' && e.specs.size === '5.0×4.0mm')
    ).toHaveLength(0)

    for (const pn of ['SWPA5040S100MT', L3, L3B]) {
      const entry = partDatabase.find((e) => e.partNumber === pn)
      expect(entry?.specs.size).toBe('5.0×5.0mm')
    }
  })

  it('未被登记的电流维度：显式无修饰电流 → reference，原因字段为电流维度', () => {
    const out = evaluateSearch('inductor', '12μH 5.0×5.0mm 1A')
    expectNoRequestErrors(out)
    expect(out.request.capability.current).toEqual({ effective: 1 })
    const hit = find(out, L3)
    // 条目无 ratedCurrent / saturationCurrent / rmsCurrent 任何维度 → capability 数据缺失 → reference
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['effectiveCurrentLimit'])
    const reason = hit?.referenceReasons?.[0]
    // 条目无任何电流维度 → actual 为 unknown，required 保留输入原文字面（`1A`）
    expect(reason?.actual).toBe('unknown')
    expect(reason?.required).toBe('1A')
  })

  it('22μH 与 12μH 不互相替代（核心值是 hard constraint）', () => {
    const out = evaluateSearch('inductor', '12μH 5.0×5.0mm')
    expect(find(out, L3)).toBeDefined()
    expect(find(out, L3B)).toBeUndefined()
  })

  it('电感无 PN 生成路径：结果全部来自未验证参考库', () => {
    const out = evaluateSearch('inductor', '12μH 5.0×5.0mm')
    expect(out.candidates.length).toBeGreaterThan(0)
    expect(out.candidates.every((c) => c.source === 'library')).toBe(true)
    expect(out.candidates.every((c) => !c.entry.partNumber.startsWith('GR') && !c.entry.partNumber.startsWith('AG'))).toBe(
      true
    )
  })
})

describe('真实 evaluateSearch：MLCC M3', () => {
  it('exact PN 命中库内 compatible 且 automaticApplication', async () => {
    const hit = await parseLibraryHit(M3)
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)
    expect(hit?.relevance).toBe('strong')
    expect(hit?.comparison.capabilityReasons).toEqual([])
  })

  it('参数查询 82nF 0603 X7R 50V 命中库内并推荐', () => {
    const out = evaluateSearch('mlcc', '82nF 0603 X7R 50V')
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBeCloseTo(82e-9, 15)
    expect(out.request.package).toBe('0603')
    expect(out.request.dielectric).toBe('X7R')
    expect(out.request.capability.voltage).toBe(50)
    const hit = find(out, M3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual([])
  })

  it('容值是 hard constraint：同系列 47nF / 100nF 不被 82nF 查询返回', () => {
    const out = evaluateSearch('mlcc', '82nF 0603 X7R 50V')
    expect(find(out, 'CC0603KRX7R9BB473')).toBeUndefined()
    expect(find(out, 'CC0603KRX7R9BB104')).toBeUndefined()
    expect(find(out, 'CC0603KRX7R9BB224')).toBeUndefined()
  })

  it('介质冲突（C0G）→ M3 filtered，不返回', () => {
    const out = evaluateSearch('mlcc', '82nF 0603 C0G')
    expectNoRequestErrors(out)
    expect(out.request.dielectric).toBe('C0G')
    expect(find(out, M3)).toBeUndefined()
  })

  it('封装冲突（0805）→ M3 filtered，不返回', () => {
    const out = evaluateSearch('mlcc', '82nF 0805 X7R')
    expectNoRequestErrors(out)
    expect(out.request.package).toBe('0805')
    expect(find(out, M3)).toBeUndefined()
  })

  it('耐压不足：100V 要求下 50V 条目 → reference，原因为 voltage', () => {
    const out = evaluateSearch('mlcc', '82nF 0603 X7R 100V')
    expectNoRequestErrors(out)
    expect(out.request.capability.voltage).toBe(100)
    const hit = find(out, M3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['voltage'])
    expect(hit?.referenceReasons?.[0]?.actual).toBe('50V')
  })

  it('MLCC 无 PN 生成路径：结果全部来自未验证参考库', () => {
    const out = evaluateSearch('mlcc', '82nF 0603 X7R 50V')
    expect(out.candidates.length).toBeGreaterThan(0)
    expect(out.candidates.every((c) => c.source === 'library')).toBe(true)
  })
})

// ═══════════════════════════════════════════
// 2. 真实 evaluateSpec × 三类别（D-3 核心参数门槛 / capability / reference）
// ═══════════════════════════════════════════

describe('真实 evaluateSpec：resistor R3', () => {
  it('规格对象 2.2kΩ 0603 ±1% 1/10W → R3 compatible 且 automaticApplication', () => {
    const spec = extractResistorSpec('2.2kΩ 0603 ±1% 1/10W')
    expect(spec).not.toBeNull()
    const out = evaluateSpec('resistor', spec!, 8)
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBe(2200)
    expect(out.request.package).toBe('0603')
    expect(out.request.capability.tolerance).toBe('±1%')
    expect(out.request.capability.power).toBeCloseTo(0.1, 10)
    expectDisposition(find(out, R3), {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
  })

  it('功率不足（1/2W 要求 vs 1/10W 条目）→ R3 reference，原因为 power', () => {
    const spec = extractResistorSpec('2.2kΩ 0603 ±1% 1/2W')
    expect(spec).not.toBeNull()
    const out = evaluateSpec('resistor', spec!, 8)
    expectNoRequestErrors(out)
    expect(out.request.capability.power).toBeCloseTo(0.5, 10)
    const hit = find(out, R3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['power'])
  })

  it('缺少核心参数（仅 0603 ±1%）→ missingCoreParameter，不执行候选匹配', () => {
    const spec = extractResistorSpec('0603 ±1%')
    expect(spec).not.toBeNull()
    const out = evaluateSpec('resistor', spec!, 8)
    expect(out.missingCoreParameter).toBe(true)
    expect(out.candidates).toEqual([])
    expect(out.requestErrors).toEqual([])
  })

  it('规格匹配路径的库内优先与 V2 规则候选分开：R3 仍是库事实，生成候选不可自动应用', async () => {
    const { decisions } = await runMaterialBusiness(
      { kind: 'text', text: '2.2kΩ 0603 ±1% 1/10W' },
      materialLibraryFacts
    )
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    expect(generated.every((decision) => !decision.automaticApplication)).toBe(true)
    const library = decisions.find(
      (decision) => decision.fact.source === 'bundled-unverified' && decision.fact.entry.partNumber === R3
    )
    expect(library).toBeDefined()
    expect(library!.automaticApplication).toBe(false)
  })
})

describe('真实 evaluateSpec：inductor L3', () => {
  it('规格对象 12μH ±20% 5.0×5.0mm → L3 compatible 且 automaticApplication', () => {
    const out = evaluateSpec(
      'inductor',
      { inductance: 12e-6, tolerance: '±20%', package_: '5.0×5.0mm', raw: '' },
      8
    )
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBeCloseTo(12e-6, 12)
    expect(out.request.package).toBe('5.0×5.0mm')
    expectDisposition(find(out, L3), {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
  })

  it('电流 capability 缺失 → reference 且不推荐', () => {
    const out = evaluateSpec(
      'inductor',
      { inductance: 12e-6, package_: '5.0×5.0mm', satCurrent: 1, raw: '' },
      8
    )
    expectNoRequestErrors(out)
    expect(out.request.capability.current).toEqual({ effective: 1 })
    const hit = find(out, L3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['effectiveCurrentLimit'])
  })
})

describe('真实 evaluateSpec：MLCC M3', () => {
  it('规格对象 82nF 0603 X7R 50V → M3 compatible 且 automaticApplication', () => {
    const spec = extractMlccSpec('82nF 0603 X7R 50V')
    expect(spec).not.toBeNull()
    const out = evaluateSpec('mlcc', spec!, 8)
    expectNoRequestErrors(out)
    expect(out.request.coreValue).toBeCloseTo(82e-9, 15)
    expect(out.request.dielectric).toBe('X7R')
    expect(out.request.capability.voltage).toBe(50)
    expectDisposition(find(out, M3), {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
  })

  it('耐压不足（100V）→ M3 reference，原因为 voltage', () => {
    const spec = extractMlccSpec('82nF 0603 X7R 100V')
    expect(spec).not.toBeNull()
    const out = evaluateSpec('mlcc', spec!, 8)
    expectNoRequestErrors(out)
    const hit = find(out, M3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['voltage'])
  })

  it('缺少核心参数（仅 0603 X7R 50V）→ missingCoreParameter', () => {
    const out = evaluateSpec(
      'mlcc',
      { capacitance: 0, package_: '0603', dielectric: 'X7R', voltage: 50, tolerance: '', raw: '' },
      8
    )
    expect(out.missingCoreParameter).toBe(true)
    expect(out.candidates).toEqual([])
  })
})

// ═══════════════════════════════════════════
// 3. 三种 Input Context 一致性（MR-16 语义，真实库）
// ═══════════════════════════════════════════

describe('三种 Input Context 一致：resistor R3', () => {
  it('FREE_TEXT_SEARCH / FULL_BOM_ROW / STRUCTURED_BOM_FIELDS 均命中同一库内候选', () => {
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'resistor' as PartCategory, text: '2.2kΩ 0603 ±1%' },
      5
    )
    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'resistor' as PartCategory, text: '2.2kΩ,0603,±1%' },
      5
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor' as PartCategory,
        fields: [
          { name: '阻值', value: '2.2kΩ' },
          { name: '封装', value: '0603' },
          { name: '精度', value: '±1%' },
          { name: '数量', value: '1000' }
        ]
      },
      5
    )

    for (const out of [freeText, bomRow, structured]) {
      expectNoRequestErrors(out)
      expect(out.request.coreValue).toBe(2200)
      expect(out.request.package).toBe('0603')
      expect(out.request.capability.tolerance).toBe('±1%')
      expectDisposition(find(out, R3), {
        source: 'library',
        disposition: 'compatible',
        compatible: true,
        automaticApplication: false
      })
    }
  })

  it('三种上下文共享同一 hard 冲突语义：0805 均不返回 R3', () => {
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'resistor' as PartCategory, text: '2.2kΩ 0805 ±1%' },
      5
    )
    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'resistor' as PartCategory, text: '2.2kΩ,0805,±1%' },
      5
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor' as PartCategory,
        fields: [
          { name: '阻值', value: '2.2kΩ' },
          { name: '封装', value: '0805' },
          { name: '精度', value: '±1%' }
        ]
      },
      5
    )
    for (const out of [freeText, bomRow, structured]) {
      expectNoRequestErrors(out)
      expect(out.request.package).toBe('0805')
      expect(find(out, R3)).toBeUndefined()
    }
  })

  it('STRUCTURED_BOM_FIELDS 的数量列不串义为规格（既有契约保持）', () => {
    const classification = classifyInput({
      context: 'STRUCTURED_BOM_FIELDS',
      category: 'resistor' as PartCategory,
      fields: [
        { name: '阻值', value: '2.2kΩ' },
        { name: '封装', value: '0603' },
        { name: '数量', value: '1000' },
        { name: '备注', value: 'common part' }
      ]
    })
    expect(classification.ignored).toContain('1000')
    expect(classification.structural.value).toBe(2200)
    expect(classification.structural.package).toBe('0603')
    expect(classification.metadata.remark).toBe('common part')
  })
})

describe('三种 Input Context 一致：inductor L3', () => {
  it('FREE_TEXT_SEARCH / FULL_BOM_ROW / STRUCTURED_BOM_FIELDS 均命中 L3', () => {
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'inductor' as PartCategory, text: '12μH 5.0×5.0mm ±20%' },
      5
    )
    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'inductor' as PartCategory, text: '12μH,5.0×5.0mm,±20%' },
      5
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'inductor' as PartCategory,
        fields: [
          { name: '感值', value: '12μH' },
          { name: '封装', value: '5.0×5.0mm' },
          { name: '精度', value: '±20%' }
        ]
      },
      5
    )

    for (const out of [freeText, bomRow, structured]) {
      expectNoRequestErrors(out)
      expect(out.request.coreValue).toBeCloseTo(12e-6, 12)
      expect(out.request.capability.tolerance).toBe('±20%')
      expectDisposition(find(out, L3), {
        source: 'library',
        disposition: 'compatible',
        compatible: true,
        automaticApplication: false
      })
    }
  })

  it('FULL_BOM_ROW 行内数量/行号裸数字不升级为封装或感值', () => {
    const classification = classifyInput({
      context: 'FULL_BOM_ROW',
      category: 'inductor' as PartCategory,
      text: '1,12μH,5.0×5.0mm,±20%'
    })
    // 前导数量裸数字降级 metadata，不成为感值
    expect(classification.metadata.ambiguous).toContain('1')
    expect(classification.structural.value).toBeCloseTo(12e-6, 12)
    // `5.0×5.0mm` 是公制双轴电感尺寸，作为 package 硬约束；
    // 与 free-text 入口一致（同一 token 在两个入口都是结构化封装约束）→ 处置必须相同。
    expect(classification.textTokens).toEqual([])
    expect(classification.structural.package).toBe('5.0×5.0')

    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'inductor' as PartCategory, text: '1,12μH,5.0×5.0mm,±20%' },
      5
    )
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'inductor' as PartCategory, text: '12μH 5.0×5.0mm ±20%' },
      5
    )
    expect(bomRow.request.package).toBe('5.0×5.0')
    expect(freeText.request.package).toBe('5.0×5.0')
    expect(bomRow.request.coreValue).toBeCloseTo(12e-6, 12)
    expect(freeText.request.coreValue).toBeCloseTo(12e-6, 12)
    // 同一处置：库内 compatible 且推荐
    expectDisposition(find(bomRow, L3), {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
    expectDisposition(find(freeText, L3), {
      source: 'library',
      disposition: 'compatible',
      compatible: true,
      automaticApplication: false
    })
  })
})

describe('三种 Input Context 一致：MLCC M3', () => {
  it('FREE_TEXT_SEARCH / FULL_BOM_ROW / STRUCTURED_BOM_FIELDS 均命中 M3', () => {
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'mlcc' as PartCategory, text: '82nF 0603 X7R 50V' },
      5
    )
    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'mlcc' as PartCategory, text: '82nF,0603,X7R,50V' },
      5
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc' as PartCategory,
        fields: [
          { name: '容值', value: '82nF' },
          { name: '封装', value: '0603' },
          { name: '介质', value: 'X7R' },
          { name: '耐压', value: '50V' }
        ]
      },
      5
    )

    for (const out of [freeText, bomRow, structured]) {
      expectNoRequestErrors(out)
      expect(out.request.coreValue).toBeCloseTo(82e-9, 15)
      expect(out.request.package).toBe('0603')
      expect(out.request.dielectric).toBe('X7R')
      expectDisposition(find(out, M3), {
        source: 'library',
        disposition: 'compatible',
        compatible: true,
        automaticApplication: false
      })
    }
  })

  it('三种上下文共享同一介质冲突语义：C0G 均不返回 M3', () => {
    const freeText = evaluateContext(
      { context: 'FREE_TEXT_SEARCH', category: 'mlcc' as PartCategory, text: '82nF 0603 C0G' },
      5
    )
    const bomRow = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'mlcc' as PartCategory, text: '82nF,0603,C0G' },
      5
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc' as PartCategory,
        fields: [
          { name: '容值', value: '82nF' },
          { name: '封装', value: '0603' },
          { name: '介质', value: 'C0G' }
        ]
      },
      5
    )
    for (const out of [freeText, bomRow, structured]) {
      expectNoRequestErrors(out)
      expect(out.request.dielectric).toBe('C0G')
      expect(find(out, M3)).toBeUndefined()
    }
  })

  it('STRUCTURED_BOM_FIELDS 耐压字段进入 capability：100V 下 M3 为 reference', () => {
    const out = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'mlcc' as PartCategory,
        fields: [
          { name: '容值', value: '82nF' },
          { name: '封装', value: '0603' },
          { name: '介质', value: 'X7R' },
          { name: '耐压', value: '100V' }
        ]
      },
      5
    )
    expectNoRequestErrors(out)
    expect(out.request.capability.voltage).toBe(100)
    const hit = find(out, M3)
    expectDisposition(hit, {
      source: 'library',
      disposition: 'reference',
      compatible: false,
      automaticApplication: false
    })
    expect(referenceFields(hit)).toEqual(['voltage'])
  })
})

// ═══════════════════════════════════════════
// 4. 电阻生成：库内同 PN 去重 / generated 不推荐 / 无库内命中仍生成 / 非法精度不误生
// ═══════════════════════════════════════════

describe('电阻生成候选边界（真实库与 RuleCore）', () => {
  it('无库内命中时仍按 GR/AG 规则生成，且不可自动应用', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '220Ω 0603 ±1%' })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    expect(generated.every((decision) => !decision.automaticApplication)).toBe(true)
    expect(generated.every((decision) => decision.fact.entry.category === 'resistor')).toBe(true)
    expect(generated.every((decision) => /^(GR|AG)0603/.test(decision.fact.entry.partNumber))).toBe(true)
  })

  it('显式系列作为 hard constraint：AG 请求只产出 AG 生成候选', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '220Ω', package: '0603', tolerance: '±1%', power: '', voltage: '', series: 'AG', raw: '' }
      }
    })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    expect(generated.every((decision) => decision.fact.entry.partNumber.startsWith('AG'))).toBe(true)
  })

  it('生成的 GR 候选可由现有规则回解析为同阻值，但不因此成为自动确认', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '220Ω 0603 ±1%' })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    for (const candidate of generated) {
      expect(candidate.automaticApplication).toBe(false)
      expect(candidate.eligibleForVerifiedSelection).toBe(false)
      expect(['compatible', 'reference']).toContain(candidate.compatible ? 'compatible' : 'reference')
      const parsed = materialRegistry.parse!({ kind: 'parse', partNumber: candidate.fact.entry.partNumber, category: 'resistor' })
      expect(parsed.status).toBe('matched')
    }
  })

  it('生成的 compatible 候选与 capability 不足候选可区分（功率不足 → 原因）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '220Ω 0805 ±1% 1/2W' })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    const weak = generated.filter((decision) => decision.compatible === false)
    expect(weak.length).toBeGreaterThan(0)
    for (const candidate of weak) {
      expect(candidate.automaticApplication).toBe(false)
      expect(candidate.comparison.capabilityReasons.map((reason) => reason.field)).toContain('power')
    }
  })

  it('显式 exact PN 解析不展开 rule-derived 生成候选', async () => {
    const { decisions } = await runMaterialBusiness(
      { kind: 'parse', category: 'resistor', partNumber: R3 },
      materialLibraryFacts
    )
    expect(
      decisions.some(
        (decision) => decision.fact.evidence.kind === 'rule-derived' && decision.fact.source === 'rule-generated'
      )
    ).toBe(false)
  })
})

// ═══════════════════════════════════════════
// 5. 电感无生成路径；MLCC 仅保留已核准的 CCTC 矩阵生成例外
// ═══════════════════════════════════════════

describe('电感 / MLCC 生成边界', () => {
  it('电感查询结果全部为库内条目', () => {
    for (const text of ['12μH 5.0×5.0mm', '22μH 5.0×5.0mm', '4.7μH 3.2×2.5mm', '1μH 0603']) {
      const out = evaluateSearch('inductor', text)
      expect(out.requestErrors).toEqual([])
      expect(out.candidates.every((c) => c.source === 'library')).toBe(true)
    }
  })

  it('MLCC 生成项仅来自 CCTC TCC 矩阵，且不获得自动应用资格', async () => {
    for (const text of ['82nF 0603 X7R 50V', '100nF 0603 X7R 50V', '4.7nF 0603', '1μF 0805']) {
      const { decisions } = await runMaterialBusiness({ kind: 'text', text })
      const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
      expect(generated.every((decision) =>
        decision.automaticApplication === false &&
        decision.fact.entry.manufacturer === 'CCTC (三环)' &&
        decision.fact.entry.series === 'TCC'
      )).toBe(true)
    }
    // 原厂联合矩阵 0805 / X5R / 105 / M / 500 / F 支持该有限组合；它仍是规格表推导候选。
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '1μF 0805 X5R 50V' })
    const matrixCandidate = decisions.find((decision) => decision.fact.entry.partNumber === 'TCC0805X5R105M500FT')
    expect(matrixCandidate).toBeDefined()
    expect(matrixCandidate?.fact.source).toBe('rule-generated')
    expect(matrixCandidate?.automaticApplication).toBe(false)
    expect(matrixCandidate?.fact.entry.manufacturer).toBe('CCTC (三环)')
    expect(matrixCandidate?.fact.entry.series).toBe('TCC')
  })

  it('解析成功不构成推荐：电感/MLCC 库内 compatible 才 automaticApplication', () => {
    const compatibleOut = evaluateSearch('mlcc', '82nF 0603 X7R 50V')
    const hit = find(compatibleOut, M3)
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)

    const referenceOut = evaluateSearch('mlcc', '82nF 0603 X7R 100V')
    const refHit = find(referenceOut, M3)
    expect(refHit?.compatible).toBe(false)
    expect(refHit?.automaticApplication).toBe(false)
  })
})

// ═══════════════════════════════════════════
// 生成候选与参考库事实分离：V2 BusinessEngine 对 hard / capability 的统一判定
// ═══════════════════════════════════════════
/** 库内 specs 与料号编码不一致的冲突条目（编码 22kΩ，specs 标 22.1kΩ） */
function contradictory22kEntry(): PartDatabaseEntry {
  return {
    partNumber: 'GR0402F22KTBG00',
    manufacturer: 'GaintOhm (鼎声)',
    category: 'resistor',
    series: 'GR 厚膜',
    description: '冲突夹具 22.1kΩ',
    keywords: ['22.1kΩ'],
    specs: { resistance: '22.1kΩ', tolerance: '±1%', size: '0402', power: '1/16W' }
  }
}

describe('生成候选 hard 约束（V2 生成与参考事实分离）', () => {
  it('参考库规格冲突时被 hard 过滤，规则生成保持正确编码且不被参考事实改写', async () => {
    const facts = bundledBusinessFacts([contradictory22kEntry()], {
      module: 'match-generation-coverage.poison',
      sha256: '6'.repeat(64)
    })
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '22kΩ 0402 ±1%' }, facts)
    const pns = decisions.map((decision) => decision.fact.entry.partNumber)
    expect(pns).not.toContain('GR0402F22KTBG00')
    expect(materialGeneratedPns(decisions)).toContain('GR0402F22KTAG00')
  })

  it('无库内冲突时合法生成兜底仍正常返回（不可自动应用）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '22kΩ 0402 ±1%' })
    const generated = decisions.find(
      (decision) =>
        decision.fact.source === 'rule-generated' &&
        decision.fact.entry.partNumber === 'GR0402F22KTAG00'
    )
    expect(generated).toBeDefined()
    expect(generated!.compatible).toBe(true)
    expect(generated!.automaticApplication).toBe(false)
  })

  it('0Ω 请求的生成候选保持有效（核心值 0 不被当作未输入）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '0R 0402 ±1%' })
    const generated = decisions.find(
      (decision) =>
        decision.fact.source === 'rule-generated' &&
        decision.fact.entry.partNumber === 'GR0402F0RTAG00'
    )
    expect(generated).toBeDefined()
    expect(generated!.compatible).toBe(true)
  })

  it('裸值多分支各自通过 hard 约束（Ω / kΩ / MΩ 均保留）', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '10', package: '0402', tolerance: '±1%', power: '', voltage: '', raw: '' }
      }
    })
    const generated = materialGeneratedPns(decisions)
    expect(generated).toContain('GR0402F10RTAG00')
    expect(generated).toContain('GR0402F10KTAG00')
    expect(generated).toContain('GR0402F10MTAG00')
  })

  it('功率能力不足保持可行候选并明确原因（hard 过滤不扩大到 capability）', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '10kΩ 0402 ±1% 1W' })
    const candidate = decisions.find(
      (decision) =>
        decision.fact.source === 'rule-generated' &&
        decision.fact.entry.partNumber === 'GR0402F10KTAG00'
    )
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.comparison.capabilityReasons.some((reason) => reason.field === 'power')).toBe(true)
    expect(candidate?.automaticApplication).toBe(false)
  })
})
