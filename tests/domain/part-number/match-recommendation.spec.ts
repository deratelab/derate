/**
 * `PART_NUMBER_MATCH_RECOMMENDATION_IMPLEMENTATION` —— MR Acceptance Matrix 回归（fail-first）。
 *
 * 长期契约：docs/architecture.md#candidate-contract（状态模型、D-3/D-4、capability、排序与厂商策略）
 * - Test Matrix：MR-01～MR-20、MR-C01～MR-C06、MR-T01～MR-T05、MR-R01～MR-R06
 *
 * 说明：
 * - 候选侧 capability 数据（Isat / Irms / operating range / TCR）在随包库中不存在，且**禁止补造**；
 *   本文件用注入的受控夹具（`entries` 参数）验证 candidate evaluator 的判定，不修改 catalog。
 * - 断言面向公开入口（`evaluateSearch` / `evaluateContext` / `evaluateSpec` / `evaluateText`）与
 *   既有入口（`fuzzySearch` / `matchBomInput` / `matchSpec` / `matchAny`）的可观测结果。
 */
import { describe, expect, it } from 'vitest'
import type { ResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import type { InductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import type { MlccSpec } from '@/features/materials/part-number/categories/mlcc/spec'
import type { PartCategory, PartDatabaseEntry } from '@/domain/part-number/types'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryBom, evaluateMaterialLibraryRequest, runMaterialBusiness } from '../../part-number/support/material-business'
import { factSets, poolCases } from '../../part-number/support/editable-fixtures'


type MaterialDecision = ReturnType<typeof evaluateMaterialLibraryText>['decisions'][number]

interface MatchResult {
  entry: PartDatabaseEntry
  source: 'library' | 'generated'
  disposition: 'compatible' | 'reference'
  compatible: boolean
  automaticApplication: boolean
  relevance: 'strong' | 'partial'
  referenceReasons?: readonly { field: string; text: string; actual?: string; required?: string; code?: string }[]
  score: number
}

interface EvaluationOutcome {
  request: any
  candidates: MatchResult[]
  requestErrors: readonly { code: string }[]
  missingCoreParameter: boolean
  displayPool?: MatchResult[]
  blocked?: boolean
  understanding?: any
  [key: string]: any
}

function candidateView(decision: MaterialDecision): MatchResult {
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
  entries: readonly PartDatabaseEntry[] = library,
  _policy?: unknown,
  _allowGenerated?: boolean
): EvaluationOutcome {
  const out = evaluateMaterialLibraryText(text, category, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, candidates, missingCoreParameter: out.missingCore }
}

function evaluateContext(input: any, limit = 100, _policy?: unknown, entries: readonly PartDatabaseEntry[] = library): EvaluationOutcome {
  if (input?.context === 'FREE_TEXT_SEARCH') return evaluateSearch(input.category, input.text, limit, undefined, entries)
  const out = evaluateMaterialLibraryBom(input, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, candidates, missingCoreParameter: out.missingCore }
}

/** 显式构造系列 hard 约束的池单元；不经过 text 入口身份重写。 */
function seriesPool(series: string, entries: readonly PartDatabaseEntry[]) {
  const pool = evaluateMaterialLibraryRequest(
    {
      category: 'resistor',
      coreValue: 10000,
      package: '0603',
      capability: { tolerance: '±1%' },
      series,
      textTokens: []
    },
    entries,
    'spec'
  )
  return pool.page(0, 100).map(candidateView)
}

function evaluateSpec(category: PartCategory, spec: object, limit = 100, entries: readonly PartDatabaseEntry[] = library, _policy?: unknown): EvaluationOutcome {
  const out = evaluateMaterialLibrarySpec(category, spec, entries)
  const candidates = out.decisions.slice(0, limit).map(candidateView)
  return { ...out, request: out.request, candidates, missingCoreParameter: out.missingCore }
}

function entry(
  partNumber: string,
  manufacturer: string,
  category: PartCategory,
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

/**
 * 受控未验证参考库夹具（`editable/context/fact-sets.json#factSets.matchRecommendation`）：
 * - 电阻：鼎声 10k/0603/±1%/1/10W；非鼎声 10k/0603/±5%/1/2W（R-5 可见性）；缺功率数据条目；0805 缺功率条目（MR-18）；
 *   文本相关度对（A compatible partial / B reference strong）；
 * - 电感：Isat+Irms+rated+operating range+TCR；仅 rated；仅 Isat；仅 Irms；单值温度；TCR 等级码；4.7µH 冲突条目；
 * - MLCC：16V 耐压不足条目；C0G 介质冲突条目。
 */
const library: PartDatabaseEntry[] = factSets.matchRecommendation as unknown as PartDatabaseEntry[]

/** 取候选（按料号） */
function pick(results: readonly MatchResult[], pn: string): MatchResult | undefined {
  return results.find((r) => r.entry.partNumber === pn)
}

/** 仅比较 MR-16 要求的「归一化约束」子集（context 专属 metadata 允许不同） */
function normalizedRequest(outcome: { request: unknown }): string {
  const request = outcome.request as {
    category: string
    coreValue?: number
    coreValueBranches?: number[]
    package?: string
    series?: string
    dielectric?: string
    capability: Record<string, unknown>
    textTokens: string[]
  }
  return JSON.stringify({
    category: request.category,
    coreValue: request.coreValue,
    coreValueBranches: request.coreValueBranches,
    package: request.package,
    series: request.series,
    dielectric: request.dielectric,
    capability: request.capability,
    textTokens: request.textTokens
  })
}

describe('MR-01..MR-03：候选资格（filtered / 缺少核心参数）', () => {
  it('MR-01 候选核心参数与请求冲突 → filtered，不进入结果', () => {
    const outcome = evaluateSearch('inductor', '4.7uH 4x4', 10, undefined, library)
    expect(outcome.candidates.length).toBeGreaterThan(0)
    // 10µH 条目核心感值冲突 → filtered（不返回）
    expect(outcome.candidates.every((c) => c.entry.specs.inductance === '4.7μH')).toBe(true)
  })

  it('MR-02 类别 / 封装 / 系列 / MLCC 介质冲突 → filtered', () => {
    // 封装冲突：请求 0402，库内 0603 条目不得出现
    const pkg = evaluateSearch('resistor', '10k 0402', 10, undefined, library)
    expect(pick(pkg.candidates, 'GR0603F10KT5G00')).toBeUndefined()
    // MLCC 介质冲突：请求 X7R，C0G 条目不得出现
    const die = evaluateSearch('mlcc', '100nF 0603 X7R 50V', 10, undefined, library)
    expect(pick(die.candidates, 'CAP-C0G-50V')).toBeUndefined()
    expect(pick(die.candidates, 'CAP-16V')).toBeDefined()
    // 显式系列冲突：显式请求 AG，GR 条目不得出现
    const agEntry = entry(
      'AG0603F10KT5G00',
      'GaintOhm (鼎声)',
      'resistor',
      {
        resistance: '10kΩ',
        tolerance: '±1%',
        size: '0603',
        power: '1/10W'
      },
      { series: 'AG' }
    )
    const ag = seriesPool('AG', [...library, agEntry])
    expect(ag.some((c) => c.entry.partNumber === 'AG0603F10KT5G00')).toBe(true)
    expect(ag.every((c) => !c.entry.partNumber.startsWith('GR'))).toBe(true)
  })

  it('MR-03 缺少类别核心参数 → 不执行候选匹配并明确报告', () => {
    const resistor: ResistorSpec = {
      package_: '0603',
      resistance: 0,
      tolerance: '±1%',
      power: 0,
      raw: '0603 ±1%',
      resistanceSpecified: false
    }
    const inductor: InductorSpec = { inductance: 0, package_: '4x4', raw: '4x4' }
    const mlcc: MlccSpec = {
      capacitance: 0,
      voltage: 0,
      package_: '0603',
      dielectric: 'X7R',
      tolerance: '±10%',
      raw: '0603 X7R'
    }
    for (const [category, spec] of [
      ['resistor', resistor],
      ['inductor', inductor],
      ['mlcc', mlcc]
    ] as const) {
      const outcome = evaluateSpec(category, spec, 8, library)
      expect(outcome.missingCoreParameter, `${category} 应报告缺少核心参数`).toBe(true)
      expect(outcome.candidates).toEqual([])
    }
  })
})

describe('MR-04..MR-06 / MR-15：capability 判定（satisfied / insufficient / unknown / 未输入）', () => {
  it('MR-04 hard 命中但 capability 不满足 → reference，原因含字段/actual/required/方向', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, library)
    const weak = pick(outcome.candidates, 'GR0603F10KT5G00')
    expect(weak?.disposition).toBe('reference')
    expect(weak?.compatible).toBe(false)
    expect(weak?.automaticApplication).toBe(false)
    const reason = weak?.referenceReasons?.find((r) => r.field === 'power')
    expect(reason).toBeDefined()
    expect(reason?.text).toBe('power < required')
    expect(reason?.actual).toBe('1/10W')
    expect(reason?.required).toBe('1/2W')
  })

  it('MR-05 hard 与全部已输入 capability 满足 → compatible（推荐结论按来源规则）', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 1% 1/10W', 10, undefined, library)
    const ok = pick(outcome.candidates, 'GR0603F10KT5G00')
    expect(ok?.compatible).toBe(true)
    expect(ok?.disposition).toBe('compatible')
  })

  it('MR-06 capability 输入但候选数据缺失 → reference / actual=unknown（不得视为满足）', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 1% 1/2W', 10, undefined, library)
    const missing = pick(outcome.candidates, 'RS-10K-0603-1-NOPOWER')
    expect(missing?.disposition).toBe('reference')
    expect(missing?.compatible).toBe(false)
    expect(missing?.automaticApplication).toBe(false)
    const reason = missing?.referenceReasons?.find((r) => r.field === 'power')
    expect(reason?.actual).toBe('unknown')
  })

  it('MR-15 未输入 capability → 该字段不参与过滤、reference、扣分或推荐', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 1%', 10, undefined, library)
    const noPowerData = pick(outcome.candidates, 'RS-10K-0603-1-NOPOWER')
    expect(noPowerData?.compatible).toBe(true)
    expect(noPowerData?.referenceReasons ?? []).toEqual([])
    expect(noPowerData?.automaticApplication).toBe(false)
  })
})

describe('MR-07..MR-10 / MR-14：来源与推荐公式', () => {
  it('MR-07 generated 满足全部要求、未命中未验证参考库 → rule-generated / compatible / 不可自动应用', async () => {
    const facts = bundledBusinessFacts(library, { module: 'match-recommendation', sha256: '7'.repeat(64) })
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '4.7k 0402 5%' }, facts)
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    expect(generated.every((decision) => decision.compatible === true && !decision.automaticApplication)).toBe(true)
  })

  it('MR-08 generated capability 不满足 → 可行候选 + power 原因', async () => {
    const facts = bundledBusinessFacts(library, { module: 'match-recommendation', sha256: '7'.repeat(64) })
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '4.7k 0402 5% 1/2W' }, facts)
    const weak = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(weak.length).toBeGreaterThan(0)
    expect(weak.every((decision) => decision.compatible === false && !decision.automaticApplication)).toBe(true)
    expect(
      weak.some((decision) => decision.comparison.capabilityReasons.some((reason) => reason.text === 'power < required'))
    ).toBe(true)
  })

  it('MR-09 未验证参考库候选满足全部要求 → source=library / compatible / automaticApplication=false', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 1%', 10, undefined, library)
    const hit = pick(outcome.candidates, 'GR0603F10KT5G00')
    expect(hit?.source).toBe('library')
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)
  })

  it('MR-10 非鼎声未验证参考库候选满足全部要求 → 可见且 automaticApplication=false', () => {
    const outcome = evaluateSearch('resistor', '10k 0603 5% 1/2W', 10, undefined, library)
    const yageo = pick(outcome.candidates, 'RS-10K-0603-5-2W')
    expect(yageo).toBeDefined()
    expect(yageo?.compatible).toBe(true)
    expect(yageo?.automaticApplication).toBe(false)
  })

  it('MR-14 parse success 但未命中未验证参考库 → 保留解析结果，生成候选不可自动应用', async () => {
    const facts = bundledBusinessFacts(library, { module: 'match-recommendation', sha256: '7'.repeat(64) })
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '4.7k' }, facts)
    expect(decisions.length).toBeGreaterThan(0)
    expect(decisions.every((decision) => !decision.automaticApplication)).toBe(true)
  })
})

describe('MR-11..MR-13：exact part number 不得绕过约束', () => {
  it('MR-11 exact PN 与显式 hard structural constraint 冲突 → exact 候选 filtered，不返回', () => {
    // 规则 §3 边界：精确料号与附加 hard structural constraint 冲突时必须 filtered。
    // 其余来源（由显式约束生成的候选）不受 exact 身份影响，仍须满足显式封装。
    const outcome = evaluateSearch('resistor', 'GR0603F10KT5G00 0402', 10, undefined, library)
    expect(outcome.candidates.some((c) => c.entry.partNumber === 'GR0603F10KT5G00')).toBe(false)
    expect(outcome.candidates.every((c) => c.entry.specs.size === '0402')).toBe(true)
  })

  it('MR-12 exact PN hard 命中但 capability 不满足 → reference + 原因', () => {
    const outcome = evaluateSearch('resistor', 'GR0603F10KT5G00 1/2W', 10, undefined, library)
    const hit = pick(outcome.candidates, 'GR0603F10KT5G00')
    expect(hit?.disposition).toBe('reference')
    expect(hit?.compatible).toBe(false)
    expect(hit?.automaticApplication).toBe(false)
    expect((hit?.referenceReasons ?? []).some((r) => r.text === 'power < required')).toBe(true)
  })

  it('MR-13 exact PN 命中未验证参考库且全部满足 → exact strong / compatible / automaticApplication=false', async () => {
    const { decisions } = await runMaterialBusiness(
      { kind: 'parse', partNumber: 'GR0603F10KT5G00' },
      bundledBusinessFacts(library, { module: 'match-recommendation/parse', sha256: '5'.repeat(64) })
    )
    const hit = decisions.find(
      (decision) =>
        decision.fact.source === 'bundled-unverified' &&
        decision.fact.entry.partNumber === 'GR0603F10KT5G00'
    )
    expect(hit?.relevance).toBe('strong')
    expect(hit?.compatible).toBe(true)
    expect(hit?.automaticApplication).toBe(false)
  })
})

describe('MR-16..MR-20：一致性、相关度与排序', () => {
  it('MR-16 三种 Input Context 归一化约束、处置、原因与推荐一致', () => {
    const free = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, library)
    const row = evaluateContext(
      { context: 'FULL_BOM_ROW', category: 'resistor', text: '10k,0603,1/2W' },
      10,
      undefined,
      library
    )
    const structured = evaluateContext(
      {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: '阻值', value: '10k' },
          { name: '封装', value: '0603' },
          { name: '功率', value: '1/2W' }
        ]
      },
      10,
      undefined,
      library
    )
    for (const outcome of [row, structured]) {
      expect(normalizedRequest(outcome)).toBe(normalizedRequest(free))
    }
    const fingerprint = (results: MatchResult[]): string =>
      JSON.stringify(
        results.map((r) => [
          r.entry.partNumber,
          r.source,
          r.disposition,
          r.relevance,
          r.automaticApplication,
          (r.referenceReasons ?? []).map((x) => [x.field, x.actual, x.required, x.text])
        ])
      )
    expect(fingerprint(row.candidates)).toBe(fingerprint(free.candidates))
    expect(fingerprint(structured.candidates)).toBe(fingerprint(free.candidates))
  })

  it('MR-17 仅文本相关度不同 → 只改变 strong/partial，不改变结构/能力结论', () => {
    const pool = evaluateBusinessPool({
      request: {
        category: 'resistor',
        coreValue: 10000,
        package: '0603',
        textTokens: ['low-noise', 'shielded'],
        capability: { power: 0.5 }
      },
      mode: 'spec',
      facts: bundledBusinessFacts(library, { module: 'match-recommendation/mr17', sha256: '8'.repeat(64) }),
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    })
    const partial = pool.page(0, 100).find((decision) => decision.fact.entry.partNumber === 'MR-A-COMPATIBLE')
    const strong = pool.page(0, 100).find((decision) => decision.fact.entry.partNumber === 'MR-B-REFERENCE')
    expect(partial?.relevance).toBe('partial')
    expect(strong?.relevance).toBe('strong')
    expect(partial?.compatible).toBe(true)
    expect(strong?.compatible).toBe(false)
  })

  it('MR-18 generated 与未验证参考库同规范化料号 → 去重为未验证参考库候选，且不得因去重自动推荐', () => {
    const outcome = evaluateSearch('resistor', '10k 0805 1% 1/8W', 10, undefined, library)
    const deduped = outcome.candidates.filter((c) => c.entry.partNumber === 'GR0805F10KT5G00')
    expect(deduped).toHaveLength(1)
    expect(deduped[0].source).toBe('library')
    // 该库内条目缺功率数据 → 去重后仍按 capability 判定为 reference，不因去重变推荐
    expect(deduped[0].compatible).toBe(false)
    expect(deduped[0].automaticApplication).toBe(false)
    expect((deduped[0].referenceReasons ?? []).some((r) => r.field === 'power')).toBe(true)
  })

  it('MR-19 reference strong 与 compatible partial 同时存在 → compatible partial 在前', () => {
    const pool = evaluateBusinessPool({
      request: {
        category: 'resistor',
        coreValue: 10000,
        package: '0603',
        textTokens: ['low-noise', 'shielded'],
        capability: { power: 0.5 }
      },
      mode: 'spec',
      facts: bundledBusinessFacts(library, { module: 'match-recommendation/mr19', sha256: '9'.repeat(64) }),
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    })
    const order = pool.page(0, 100).map((decision) => decision.fact.entry.partNumber)
    const compatiblePartial = order.indexOf('MR-A-COMPATIBLE')
    const referenceStrong = order.indexOf('MR-B-REFERENCE')
    expect(compatiblePartial).toBeGreaterThanOrEqual(0)
    expect(referenceStrong).toBeGreaterThanOrEqual(0)
    expect(compatiblePartial).toBeLessThan(referenceStrong)
  })

  it('MR-20 厂商 / GR-AG 偏好不得跨级覆盖更高排序键', () => {
    // 非鼎声 compatible 必须排在鼎声 reference 之前（厂商偏好不得跨匹配等级/相关度/score）
    const outcome = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, library)
    const order = outcome.candidates.map((c) => c.entry.partNumber)
    expect(order.indexOf('RS-10K-0603-5-2W')).toBeLessThan(order.indexOf('GR0603F10KT5G00'))
    // 显式系列（AG）为 hard structural constraint：只返回指定系列
    const ag = seriesPool('AG', [
      ...library,
      entry(
        'AG0603F10KT5G00',
        'GaintOhm (鼎声)',
        'resistor',
        {
          resistance: '10kΩ',
          tolerance: '±1%',
          size: '0603',
          power: '1/10W'
        },
        { series: 'AG' }
      )
    ])
    expect(ag.some((c) => c.entry.partNumber.startsWith('AG'))).toBe(true)
    expect(ag.every((c) => !c.entry.partNumber.startsWith('GR'))).toBe(true)
    // 未显式指定系列：AG compatible 排在 GR reference 之前（系列偏好不得覆盖匹配等级）
    const mixed = evaluateSearch('resistor', '10k 0603 1% 1/2W', 10, undefined, [
      ...library,
      entry('AG0603F10KT5G00', 'GaintOhm (鼎声)', 'resistor', {
        resistance: '10kΩ',
        tolerance: '±1%',
        size: '0603',
        power: '1/2W'
      })
    ])
    const mixedOrder = mixed.candidates.map((c) => c.entry.partNumber)
    expect(mixedOrder.indexOf('AG0603F10KT5G00')).toBeLessThan(mixedOrder.indexOf('GR0603F10KT5G00'))
  })
})

describe('MR-C01..MR-C06：current 四维映射与 effective limit', () => {
  it('MR-C01 无修饰 current / 1A → effectiveCurrentLimit（不得自动改成 ratedCurrent）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 1A', 10, undefined, library)
    const current = outcome.request.capability.current
    if (!current) throw new Error('无修饰 current 应形成 current 请求')
    expect(current.effective).toBeCloseTo(1, 12)
    expect(current.rated).toBeUndefined()
    expect(current.saturation).toBeUndefined()
    expect(current.rms).toBeUndefined()
    // 候选 Isat=1.4 / Irms=0.9 → effective=0.9 < 1 → reference
    const full = pick(outcome.candidates, 'IND-FULL')
    expect(full?.disposition).toBe('reference')
    expect(
      (full?.referenceReasons ?? []).some((x) => x.field === 'effectiveCurrentLimit' && x.text === 'current < required')
    ).toBe(true)
  })

  it('MR-C02 Irated / Isat / Irms 及中文别名分别只形成对应维度请求', () => {
    const cases: Array<[string, 'rated' | 'saturation' | 'rms']> = [
      ['Irated 1A', 'rated'],
      ['rated current 1A', 'rated'],
      ['额定电流 1A', 'rated'],
      ['Isat 1A', 'saturation'],
      ['saturation current 1A', 'saturation'],
      ['饱和电流 1A', 'saturation'],
      ['Irms 1A', 'rms'],
      ['温升电流 1A', 'rms']
    ]
    for (const [text, dim] of cases) {
      const outcome = evaluateSearch('inductor', `10uH 4x4 ${text}`, 10, undefined, library)
      const current = outcome.request.capability.current
      if (!current) throw new Error(`${text} 应形成 current 请求`)
      expect(current[dim], `${text} → ${dim}`).toBeCloseTo(1, 12)
      const others = (['effective', 'rated', 'saturation', 'rms'] as const).filter((d) => d !== dim)
      for (const other of others) {
        expect(current[other], `${text} 不得写入 ${other}`).toBeUndefined()
      }
    }
    // 请求 Irms 1A：候选 Isat=2A / Irms=1.1A → 只按 rms 比较
    const rmsOk = evaluateSearch('inductor', '10uH 4x4 Irms 1A', 10, undefined, library)
    expect(pick(rmsOk.candidates, 'IND-SATRMS')?.compatible).toBe(true)
    // 请求 Isat 1A：候选 Isat=2A（rms=1.1A 不参与）→ 满足
    const satOk = evaluateSearch('inductor', '10uH 4x4 Isat 1A', 10, undefined, library)
    expect(pick(satOk.candidates, 'IND-SATRMS')?.compatible).toBe(true)
  })

  it('MR-C03 候选 Isat=1.4 / Irms=0.9，请求 effective 1A → effective=0.9、reference，且不写回 ratedCurrent', () => {
    const target = library.find((e) => e.partNumber === 'IND-FULL')
    const outcome = evaluateSearch('inductor', '10uH 4x4 1A', 10, undefined, library)
    const full = pick(outcome.candidates, 'IND-FULL')
    expect(full?.disposition).toBe('reference')
    // 派生值不得写回任何来源字段
    expect(target?.specs.ratedCurrent).toBe('1.2A')
    expect(target?.specs.saturationCurrent).toBe('1.4A')
    expect(target?.specs.rmsCurrent).toBe('0.9A')
  })

  it('MR-C04 候选只有 ratedCurrent，请求 effective 1A → reference / actual=unknown（lone rated 不产生 effective）', () => {
    // `PART_NUMBER_INDUCTOR_CURRENT_MAPPING_RULES` §8.2：
    // lone `ratedCurrent` 不再产出 effective limit —— 「可信」需角色+条件+原厂独立列，
    // 当前 schema 无法在运行期判定，故默认不信任；只有 Isat 与 Irms 同时存在才取 min。
    const target = library.find((e) => e.partNumber === 'IND-RATED')
    const outcome = evaluateSearch('inductor', '10uH 4x4 1A', 10, undefined, library)
    const candidate = pick(outcome.candidates, 'IND-RATED')
    expect(candidate?.disposition, 'IND-RATED 应为 reference').toBe('reference')
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.automaticApplication).toBe(false)
    const reason = candidate?.referenceReasons?.find((r) => r.field === 'effectiveCurrentLimit')
    expect(reason?.actual, 'lone rated 不得成为可信 effective → unknown').toBe('unknown')
    // 原字段不变，且派生值不写回
    expect(target?.specs.ratedCurrent).toBe('1.2A')
  })

  it('MR-C04b 显式 Irated 请求仍按 rated 维度比较（lone rated 只影响 effective，不影响显式维度）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 Irated 1A', 10, undefined, library)
    const current = outcome.request.capability.current
    if (!current) throw new Error('Irated 应形成 current 请求')
    expect(current.rated, 'Irated 请求应落 rated 维度').toBeCloseTo(1, 12)
    expect(current.effective).toBeUndefined()
    const candidate = pick(outcome.candidates, 'IND-RATED')
    expect(candidate?.compatible, 'IND-RATED rated=1.2A ≥ 1A → 显式 rated 维度应满足').toBe(true)
  })

  it('MR-C05 候选只有 Isat 或只有 Irms，请求 effective → reference / actual=unknown', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 1A', 10, undefined, library)
    for (const pn of ['IND-ISAT', 'IND-RMSONLY']) {
      const candidate = pick(outcome.candidates, pn)
      expect(candidate?.disposition, `${pn} 应为 reference`).toBe('reference')
      const reason = candidate?.referenceReasons?.find((r) => r.field === 'effectiveCurrentLimit')
      expect(reason?.actual, `${pn} actual 应为 unknown`).toBe('unknown')
    }
  })

  it('MR-C06 请求 Isat 1A，候选只有 ratedCurrent / Irms → reference / actual=unknown', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 Isat 1A', 10, undefined, library)
    for (const pn of ['IND-RATED', 'IND-RMSONLY']) {
      const candidate = pick(outcome.candidates, pn)
      expect(candidate?.disposition, `${pn} 应为 reference`).toBe('reference')
      const reason = candidate?.referenceReasons?.find((r) => r.field === 'saturationCurrent')
      expect(reason?.actual, `${pn} actual 应为 unknown`).toBe('unknown')
    }
  })

  it('同一 current 维度出现互相冲突的多个要求 → 停止判定并报告（不任取其一）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 Isat 1A Isat 2A', 10, undefined, library)
    expect(outcome.requestErrors.some((e) => e.code === 'CURRENT_DIMENSION_CONFLICT')).toBe(true)
    expect(outcome.candidates).toEqual([])
  })
})

describe('MR-T01..MR-T05：temperature 单点 / 范围', () => {
  it('MR-T01 请求单点 85℃，候选 range -40~125℃ → satisfied（含端点）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 85℃', 10, undefined, library)
    expect(outcome.request.capability.temperature).toEqual({ kind: 'point', value: 85, raw: '85℃' })
    expect(pick(outcome.candidates, 'IND-FULL')?.compatible).toBe(true)
  })

  it('MR-T02 请求单点 135℃，候选 range -40~125℃ → reference 并记录点位不在范围内', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 135℃', 10, undefined, library)
    const full = pick(outcome.candidates, 'IND-FULL')
    expect(full?.disposition).toBe('reference')
    const reason = full?.referenceReasons?.find((r) => r.field === 'temperature')
    expect(reason?.text).toBe('temperature point outside range')
    expect(reason?.actual).toBe('-40~125℃')
    expect(reason?.required).toBe('135℃')
  })

  it('MR-T03 请求 range -40~125℃，候选 range -55~150℃ → satisfied', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 -40~125℃', 10, undefined, library)
    expect(outcome.request.capability.temperature).toEqual({ kind: 'range', min: -40, max: 125, raw: '-40~125℃' })
    expect(pick(outcome.candidates, 'IND-ISAT')?.compatible).toBe(true)
  })

  it('MR-T04 请求 range，候选范围不足或缺 range → reference（不足记实际范围，缺失记 unknown）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 -60~140℃', 10, undefined, library)
    const insufficient = pick(outcome.candidates, 'IND-FULL')
    expect(insufficient?.disposition).toBe('reference')
    const reason = insufficient?.referenceReasons?.find((r) => r.field === 'temperature')
    expect(reason?.text).toBe('temperature range not covered')
    expect(reason?.actual).toBe('-40~125℃')
    const missing = pick(outcome.candidates, 'IND-RATED')
    const missingReason = missing?.referenceReasons?.find((r) => r.field === 'temperature')
    expect(missing?.disposition).toBe('reference')
    expect(missingReason?.actual).toBe('unknown')
  })

  it('MR-T05 请求单值温度，候选只有单值/quasi 温度字段 → 不得改义，reference / actual=unknown', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 85℃', 10, undefined, library)
    const candidate = pick(outcome.candidates, 'IND-TESTEMP')
    expect(candidate?.disposition).toBe('reference')
    const reason = candidate?.referenceReasons?.find((r) => r.field === 'temperature')
    expect(reason?.actual).toBe('unknown')
  })
})

describe('MR-R01..MR-R06：TCR 归一化、unsupported 与 unknown', () => {
  it('MR-R01 请求 ±100 ppm/℃，候选 ±80 ppm/℃ → satisfied（80 <= 100）', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 ±100 ppm/℃', 10, undefined, library)
    expect(outcome.request.capability.tcr).toEqual({ kind: 'value', upper: 100, raw: '±100 ppm/℃' })
    expect(pick(outcome.candidates, 'IND-FULL')?.compatible).toBe(true)
  })

  it('MR-R02 请求 ±100 ppm/℃，候选 -50~120 ppm/℃ → 归一化 120 → reference', () => {
    const withRange = [
      ...library,
      entry('IND-TCR-RANGE', 'TDK', 'inductor', {
        inductance: '10μH',
        size: '4x4',
        ratedCurrent: '1.2A',
        tcr: '-50~120 ppm/℃'
      })
    ]
    const outcome = evaluateSearch('inductor', '10uH 4x4 ±100 ppm/℃', 10, undefined, withRange)
    const candidate = pick(outcome.candidates, 'IND-TCR-RANGE')
    expect(candidate?.disposition).toBe('reference')
    const reason = candidate?.referenceReasons?.find((r) => r.field === 'tcr')
    expect(reason?.text).toBe('tcr > required')
    expect(reason?.actual).toBe('-50~120 ppm/℃')
  })

  it('MR-R03 请求为可解析非对称范围 → 请求归一化上限为 max(abs(lower), abs(upper))', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 -50~100 ppm/℃', 10, undefined, library)
    expect(outcome.request.capability.tcr).toEqual({ kind: 'value', upper: 100, raw: '-50~100 ppm/℃' })
    expect(pick(outcome.candidates, 'IND-FULL')?.compatible).toBe(true)
  })

  it('MR-R04 请求为厂商等级码 / 无法数值化形式 → 明确阻断，终止候选判定', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 TCR M', 10, undefined, library)
    expect(outcome.blocked).toBe(true)
    expect(outcome.understanding.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'INVALID_FIELD', field: 'tcr' })])
    )
    expect(outcome.candidates).toEqual([])
  })

  it('MR-R05 可解析 TCR 请求、候选缺数据 → reference / actual=unknown', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 ±100 ppm/℃', 10, undefined, library)
    const candidate = pick(outcome.candidates, 'IND-RATED')
    expect(candidate?.disposition).toBe('reference')
    expect(candidate?.automaticApplication).toBe(false)
    const reason = candidate?.referenceReasons?.find((r) => r.field === 'tcr')
    expect(reason?.actual).toBe('unknown')
  })

  it('MR-R06 可解析 TCR 请求、候选为等级码 → reference + code=UNSUPPORTED_TCR_FORMAT + 保留原始值', () => {
    const outcome = evaluateSearch('inductor', '10uH 4x4 ±100 ppm/℃', 10, undefined, library)
    const candidate = pick(outcome.candidates, 'IND-TCR-CODE')
    expect(candidate?.disposition).toBe('reference')
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.automaticApplication).toBe(false)
    const reason = candidate?.referenceReasons?.find((r) => r.field === 'tcr')
    expect(reason?.code).toBe('UNSUPPORTED_TCR_FORMAT')
    expect(reason?.actual).toBe('M')
  })
})

describe('候选排序稳定性与统一表单入口', () => {
  it('正序、逆序与打乱输入返回相同的独立预期顺序与兼容判定', () => {
    const expected = [
      { partNumber: 'MR-A-COMPATIBLE', compatible: true, disposition: 'compatible' },
      { partNumber: 'GR0603F10KT5G00', compatible: true, disposition: 'compatible' },
      { partNumber: 'RS-10K-0603-1-NOPOWER', compatible: true, disposition: 'compatible' },
      { partNumber: 'MR-B-REFERENCE', compatible: true, disposition: 'compatible' },
      { partNumber: 'RS-10K-0603-5-2W', compatible: false, disposition: 'reference' }
    ]
    const shuffled = [
      library[4],
      library[1],
      library[5],
      library[0],
      library[2],
      library[3],
      ...library.slice(6)
    ]
    for (const entries of [library, [...library].reverse(), shuffled]) {
      const candidates = evaluateSearch('resistor', '10k 0603 1%', 10, undefined, entries).candidates
      expect(
        candidates.map((item) => ({
          partNumber: item.entry.partNumber,
          compatible: item.compatible,
          disposition: item.disposition
        }))
      ).toEqual(expected)
    }
  })

  it('规格匹配入口走统一判定：生成候选不可自动应用，库内命中受 capability 判定', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '47R', package: '0402', tolerance: '±1%', power: '', voltage: '', raw: '' }
      }
    })
    expect(decisions.length).toBeGreaterThan(0)
    expect(decisions.every((decision) => decision.compatible === true || decision.compatible === false)).toBe(true)
    expect(
      decisions.filter((decision) => decision.fact.source === 'rule-generated').every((decision) => !decision.automaticApplication)
    ).toBe(true)
  })
})

describe('REWORK-1：parse-only 真实路径不得推导自动应用', () => {
  it('parse-only 候选不获得 automaticApplication / native confirmation', async () => {
    const facts = bundledBusinessFacts(library, { module: 'match-recommendation/parse', sha256: '6'.repeat(64) })
    const { decisions } = await runMaterialBusiness({ kind: 'parse', partNumber: 'GR0603F10KT5G00' }, facts)
    expect(decisions.length).toBeGreaterThan(0)
    expect(decisions.every((decision) => decision.automaticApplication === false)).toBe(true)
    expect(decisions.every((decision) => decision.eligibleForVerifiedSelection === false)).toBe(true)
  })
})

describe('REWORK-2：capability 输入别名收敛到长期契约', () => {
  it('Current：仅已批准标签映射对应维度', () => {
    const approved: Array<[string, 'effective' | 'rated' | 'saturation' | 'rms']> = [
      ['1A', 'effective'],
      ['current 1A', 'effective'],
      ['Irated 1A', 'rated'],
      ['rated current 1A', 'rated'],
      ['额定电流 1A', 'rated'],
      ['Isat 1A', 'saturation'],
      ['saturation current 1A', 'saturation'],
      ['饱和电流 1A', 'saturation'],
      ['Irms 1A', 'rms'],
      ['heat rating current 1A', 'rms'],
      ['温升电流 1A', 'rms']
    ]
    for (const [text, dim] of approved) {
      const outcome = evaluateSearch('inductor', `10uH 4x4 ${text}`, 10, undefined, library)
      const current = outcome.request.capability.current
      expect(current?.[dim], `${text} → ${dim}`).toBeCloseTo(1, 12)
      const others = (['effective', 'rated', 'saturation', 'rms'] as const).filter((d) => d !== dim)
      for (const other of others) {
        expect(current?.[other], `${text} 不得写入 ${other}`).toBeUndefined()
      }
    }
  })

  it('Current：未冻结短标签不得解释为对应维度', () => {
    const unfrozen: Array<[string, 'rated' | 'saturation' | 'rms']> = [
      ['rated 1A', 'rated'],
      ['额定 1A', 'rated'],
      ['saturation 1A', 'saturation'],
      ['饱和 1A', 'saturation'],
      ['温升 1A', 'rms'],
      ['rated:1A', 'rated']
    ]
    for (const [text, dim] of unfrozen) {
      const outcome = evaluateSearch('inductor', `10uH 4x4 ${text}`, 10, undefined, library)
      expect(outcome.request.capability.current?.[dim], `${text} 不得产生 ${dim} 请求`).toBeUndefined()
    }
    // 未冻结标签之后的裸电流值仍按冻结规则落 effectiveCurrentLimit（不被标签改写）
    const bare = evaluateSearch('inductor', '10uH 4x4 rated 1A', 10, undefined, library)
    expect(bare.request.capability.current?.effective).toBeCloseTo(1, 12)
  })

  it('TCR：仅接受 ±N ppm/℃ 与可明确解析的非对称数值范围', () => {
    const approved: Array<[string, number]> = [
      ['±100 ppm/℃', 100],
      ['±80ppm/℃', 80],
      ['-50~100 ppm/℃', 100],
      ['-50~120 ppm/℃', 120]
    ]
    for (const [text, upper] of approved) {
      const outcome = evaluateSearch('inductor', `10uH 4x4 ${text}`, 10, undefined, library)
      expect(outcome.requestErrors, text).toEqual([])
      expect(outcome.request.capability.tcr, text).toEqual({ kind: 'value', upper, raw: text })
    }
  })

  it('TCR：未冻结格式明确阻断，不得静默解释为有效 capability', () => {
    for (const text of ['100 ppm/℃', '+100 ppm/℃', '±100 ppm', '100ppm', '±100 ppm/K']) {
      const outcome = evaluateSearch('inductor', `10uH 4x4 ${text}`, 10, undefined, library)
      expect(outcome.blocked, text).toBe(true)
      expect(outcome.understanding.diagnostics, text).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'INVALID_FIELD', field: 'tcr' })])
      )
      expect(outcome.candidates, text).toEqual([])
    }
  })
})

describe('显式候选池数据（editable/matching/pool）', () => {
  for (const item of poolCases.filter((entry) => entry.consumer === 'match-recommendation')) {
    it(`pool ${item.caseId} ${item.note}`, () => {
      const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | request=${JSON.stringify(item.request)} | expected=${JSON.stringify(item.expected)}`
      const entries = factSets[item.factSet] as unknown as PartDatabaseEntry[]
      const facts = bundledBusinessFacts(entries, {
        module: item.sourceFile,
        sha256: 'F'.repeat(64)
      })
      const pool = evaluateBusinessPool({
        request: item.request as unknown as Parameters<typeof evaluateBusinessPool>[0]['request'],
        mode: (item.request as Record<string, unknown>).exactPartNumber ? 'identity' : 'spec',
        facts,
        policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [],
        enumerationComplete: true
      })
      const decisions = pool.page(0, 100)
      if (item.expected.totalCount !== undefined) {
        expect(pool.totalCount, `${label} | field=totalCount`).toBe(item.expected.totalCount)
      }
      if (item.expected.missingCore !== undefined) {
        expect(pool.missingCore, `${label} | field=missingCore`).toBe(item.expected.missingCore)
      }
      if (item.expected.complete !== undefined) {
        expect(pool.complete, `${label} | field=complete`).toBe(item.expected.complete)
      }
      for (const candidate of item.expected.candidates ?? []) {
        const pn = String(candidate.partNumber)
        const expectedManufacturer = candidate.manufacturer === undefined ? undefined : String(candidate.manufacturer)
        const found = decisions.find(
          (decision) =>
            decision.fact.entry.partNumber === pn &&
            (expectedManufacturer === undefined || decision.fact.entry.manufacturer === expectedManufacturer)
        )
        expect(
          found,
          `${label} | missingCandidate=${pn}${expectedManufacturer ? `@${expectedManufacturer}` : ''} | actual=${decisions.map((d) => `${d.fact.entry.partNumber}@${d.fact.entry.manufacturer}`).join(',')}`
        ).toBeDefined()
        if (!found) continue
        if (expectedManufacturer !== undefined) {
          expect(found.fact.entry.manufacturer, `${label} | field=${pn}.manufacturer`).toBe(expectedManufacturer)
        }
        expect(found.fact.source, `${label} | field=${pn}.source`).toBe(
          candidate.source === 'generated' ? 'rule-generated' : 'bundled-unverified'
        )
        expect(found.compatible, `${label} | field=${pn}.compatible`).toBe(candidate.compatible)
        expect(found.compatible ? 'compatible' : 'reference', `${label} | field=${pn}.disposition`).toBe(candidate.disposition)
        expect(found.automaticApplication, `${label} | field=${pn}.automaticApplication`).toBe(candidate.automaticApplication)
        if (candidate.referenceFields !== undefined) {
          expect(
            found.comparison.capabilityReasons.map((reason) => reason.field),
            `${label} | field=${pn}.referenceFields`
          ).toEqual(candidate.referenceFields)
        }
      }
      for (const pn of item.expected.absentPartNumbers ?? []) {
        expect(
          decisions.some((decision) => decision.fact.entry.partNumber === pn),
          `${label} | unexpectedCandidate=${pn}`
        ).toBe(false)
      }
      if (item.expected.allDispositions !== undefined) {
        expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
        expect(
          decisions.every((decision) => (decision.compatible ? 'compatible' : 'reference') === item.expected.allDispositions),
          `${label} | field=allDispositions`
        ).toBe(true)
      }
      if (item.expected.allAutomaticApplication !== undefined) {
        expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
        expect(
          decisions.every((decision) => decision.automaticApplication === item.expected.allAutomaticApplication),
          `${label} | field=allAutomaticApplication`
        ).toBe(true)
      }
    })
  }
})
