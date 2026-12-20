/**
 * S01 搜索语义：normalization / 结构化约束 / 候选处置 / 文本相关度 / 稳定排序
 *
 * 规则来源：docs/architecture.md#candidate-contract
 * 覆盖：Test Matrix 的 S01-R1..R5、S01-I1/I2、S01-C1/C2、S01-M1/M2、S01-N1..N5
 *
 * 说明：为得到确定性夹具，全部用例通过 fuzzySearch 的 entries 参数注入受控库；
 * 夹具即该用例的「未验证参考库」，不依赖随包数据库的具体内容。
 */
import { evaluateMaterialLibraryBom, evaluateMaterialLibraryText, evaluateMaterialLibraryRequest, runMaterialBusiness } from '../../part-number/support/material-business'
import { normalizeSeriesToken, normalizeQueryTokenSpans } from '@/domain/part-number/query-tokens'
import { describe, expect, it } from 'vitest'
import {
  buildSeriesRegistry,
  normalizeQueryTokens,
  parseSearchQuery
} from '@/features/materials/part-number/search-query'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { partDatabase } from '../../part-number/support/reference-catalog'
import { parseInductance, formatOhm } from '@/shared/units/component-units'
import { createAllEnabledPolicySnapshot, resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import type { BusinessParseResult } from '@/domain/part-number/rule-core/business-parser'
import {
  engineCases,
  factSets,
  poolCases
} from '../../part-number/support/editable-fixtures'

/** 受控事实集（`editable/context/fact-sets.json`）；描述缺省等由数据文件显式给出。 */
const factSetEntries = (name: string): PartDatabaseEntry[] =>
  factSets[name] as unknown as PartDatabaseEntry[]



/** 构造库内条目（specs 缺省字段不写入，模拟库内未标注） */
function entry(
  partNumber: string,
  manufacturer: string,
  category: PartDatabaseEntry['category'],
  specs: Record<string, string>,
  extra: { description?: string; keywords?: string[]; series?: string } = {}
): PartDatabaseEntry {
  return {
    partNumber,
    manufacturer,
    category,
    series: extra.series ?? '',
    description: extra.description ?? partNumber,
    keywords: extra.keywords ?? [],
    specs
  }
}

const GAINSHENG = 'GaintOhm (鼎声)'

/** 显式请求 + 池单元：用于精确 PN / 显式系列 / 显式封装，不经过 text helper 重写。 */
const factsOf = (entries: readonly PartDatabaseEntry[]) =>
  bundledBusinessFacts(entries, { module: 'v2-search-semantics', sha256: 'A'.repeat(64) })

function requestPool(
  request: Parameters<typeof evaluateMaterialLibraryRequest>[0],
  entries: readonly PartDatabaseEntry[]
) {
  const pool = evaluateMaterialLibraryRequest(request, entries, request.exactPartNumber ? 'identity' : 'spec')
  return pool.page(0, 100).map((decision) => ({
    entry: decision.fact.entry,
    source: decision.fact.source === 'rule-generated' ? ('generated' as const) : ('library' as const),
    compatible: decision.compatible,
    disposition: decision.compatible ? ('compatible' as const) : ('reference' as const),
    automaticApplication: decision.automaticApplication,
    relevance: decision.relevance,
    referenceReasons: decision.comparison.capabilityReasons
  }))
}

/** 断言视图：字段名沿用旧矩阵，但输入/判定/排序全部来自真实 V2 文本理解与候选池。 */
function evaluateSearch(
  category: 'resistor' | 'inductor' | 'mlcc',
  text: string,
  limit = 10,
  _series?: string,
  entries: readonly PartDatabaseEntry[] = partDatabase,
  _policy?: unknown,
  _allowGenerated?: boolean
) {
  const out = evaluateMaterialLibraryText(text, category, entries)
  const candidates = out.decisions.slice(0, limit).map((decision) => ({
    entry: decision.fact.entry,
    source: decision.fact.source === 'rule-generated' ? ('generated' as const) : ('library' as const),
    compatible: decision.compatible,
    disposition: decision.compatible ? ('compatible' as const) : ('reference' as const),
    automaticApplication: decision.automaticApplication,
    relevance: decision.relevance,
    referenceReasons: decision.comparison.capabilityReasons,
    score: decision.comparison.specMatch?.score ?? 0
  }))
  return {
    ...out,
    candidates,
    displayPool: candidates,
    missingCoreParameter: out.missingCore
  }
}

/** S01-R1/R2/R3/R5/M1/M2 电阻夹具（editable/context/fact-sets.json#searchResistor） */
const resistorDb: PartDatabaseEntry[] = factSetEntries('searchResistor')

/** S01-M2 夹具：鼎声 compatible partial、其他厂商 compatible strong */
const relevanceDb: PartDatabaseEntry[] = factSetEntries('searchRelevance')

/** S01-I1/I2 电感夹具 */
const inductorDb: PartDatabaseEntry[] = factSetEntries('searchInductor')

/** S01-C1/C2 MLCC 夹具 */
const mlccDb: PartDatabaseEntry[] = factSetEntries('searchMlcc')

/** 取指定料号的结果 */
function pick(results: readonly any[], pn: string) {
  return results.find((r) => r.entry.partNumber === pn)
}

/** 结果中的全部料号 */
function pns(results: readonly any[]): string[] {
  return results.map((r) => r.entry.partNumber)
}

describe('S01-R 电阻：未输入精度不构成过滤、功率不足为 reference', () => {
  it('S01-R1：`10k 0603 1/2W` 下 ±1% 与 ±5% 条目均为 compatible', () => {
    const r = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, resistorDb).candidates
    const f1 = pick(r, 'RS-10K-0603-1-2W')
    const f5 = pick(r, 'RS-10K-0603-5-2W')
    expect(f1?.compatible).toBe(true)
    expect(f1?.disposition).toBe('compatible')
    expect(f5?.compatible).toBe(true)
    expect(f5?.disposition).toBe('compatible')
  })

  it('S01-R2：功率不足的同阻值同封装条目作为 reference 返回，并记录 power < required', () => {
    const r = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, resistorDb).candidates
    const weak = pick(r, 'RS-10K-0603-1-10W')
    expect(weak).toBeDefined()
    expect(weak?.disposition).toBe('reference')
    expect(weak?.compatible).toBe(false)
    expect(weak?.automaticApplication).toBe(false)
    expect(weak?.referenceReasons?.map((x: any) => x.text)).toContain('power < required')
  })

  it('S01-R3：hard 命中与 capability 分离，reference 排在 compatible 之后', () => {
    const r = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, resistorDb).candidates
    const ok = pick(r, 'RS-10K-0603-1-2W')
    expect(ok?.compatible).toBe(true)
    const reference = pick(r, 'RS-10K-0603-1-10W')
    expect(reference?.compatible).toBe(false)
    expect(reference?.referenceReasons?.map((x: any) => x.text)).toContain('power < required')

    const order = pns(r)
    const lastCompatible = order.findLastIndex((pn) => pick(r, pn)?.compatible === true)
    const firstReference = order.findIndex((pn) => pick(r, pn)?.compatible === false)
    expect(firstReference).toBeGreaterThan(lastCompatible)
  })

  it('S01-R3：未知 token 保留为 residual，不伪造 hard 条件', () => {
    const out = evaluateSearch('resistor', '10k 0603 1/2W no-such-token', 10, undefined, resistorDb)
    expect(out.understanding.residualTokens).toContain('no-such-token')
    expect(out.candidates.some((item) => item.entry.partNumber === 'RS-10K-0603-1-2W')).toBe(true)
  })

  it('S01-R4：`10 0.1%` 不支持该精度时，主体匹配条目最多为 reference，不得冒充 compatible', () => {
    const r = evaluateSearch('resistor', '10 0.1%', 10, undefined, resistorDb).candidates
    expect(r.length).toBeGreaterThan(0)
    expect(r.every((x) => x.disposition === 'reference')).toBe(true)
    expect(r.every((x) => x.compatible === false)).toBe(true)
    expect(r.every((x) => x.automaticApplication === false)).toBe(true)
    expect(r.some((x) => (x.referenceReasons ?? []).some((y) => y.field === 'tolerance'))).toBe(true)
  })

  it('S01-R4：核心值冲突的条目仍然 filtered（不返回）', () => {
    const byTolerance = evaluateSearch('resistor', '10 0.1%', 10, undefined, resistorDb).candidates
    expect(pick(byTolerance, 'RS-1K-0603-1-10W')).toBeUndefined()
    const byValue = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, resistorDb).candidates
    expect(pick(byValue, 'RS-1K-0603-1-10W')).toBeUndefined()
  })

  it('`0R` 按明确 0Ω 处理，RuleCore 生成 0R 编码', async () => {
    const { decisions } = await runMaterialBusiness({ kind: 'text', text: '0R 0603' })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.length).toBeGreaterThan(0)
    expect(generated.every((decision) => decision.fact.entry.partNumber.includes('0R'))).toBe(true)
    expect(generated.every((decision) => {
      const candidate = decision.fact.evidence.candidate as { fields: { resistanceOhm: string } }
      return formatOhm(Number(candidate.fields.resistanceOhm)) === '0Ω'
    })).toBe(true)
  })
})

describe('S01-I 电感：核心参数冲突 filtered、能力不足 reference', () => {
  it('S01-I1：电流不足条目返回 reference，原因含 current < required，处置不得用 partial 代替', () => {
    const r = evaluateSearch('inductor', '10uH 4x4 1A shielded', 10, undefined, inductorDb).candidates
    const weak = pick(r, 'IND-10UH-4X4-0.8A')
    expect(weak).toBeDefined()
    expect(weak?.disposition).toBe('reference')
    expect(weak?.compatible).toBe(false)
    expect(weak?.automaticApplication).toBe(false)
    expect(weak?.relevance).toBe('strong')
    expect(weak?.referenceReasons?.map((x: any) => x.text)).toContain('current < required')
  })

  it('S01-I2：核心感值冲突条目 filtered（4.7µH 不出现在 10µH 查询中）', () => {
    const r = evaluateSearch('inductor', '10uH 4x4 1A shielded', 10, undefined, inductorDb).candidates
    expect(pick(r, 'IND-4R7UH-4X4-2A')).toBeUndefined()
  })
})

describe('S01-C MLCC：封装/介质冲突 filtered、耐压不足 reference', () => {
  it('S01-C1：16V 条目返回 reference，compatible=false、automaticApplication=false，原因含 voltage < required', () => {
    // CCTC 矩阵会产生更多 compatible 候选；此契约断言观察完整判定池，不依赖 UI 页大小。
    const out = evaluateSearch('mlcc', '100nF 0603 X7R 25V', 10, undefined, mlccDb, undefined, true)
    expect(out.totalCount).not.toBeNull()
    expect(out.displayPool).toHaveLength(out.totalCount!)
    const r = out.displayPool ?? out.candidates
    const low = pick(r, 'CAP-100N-0603-X7R-16V')
    expect(low).toBeDefined()
    expect(low?.disposition).toBe('reference')
    expect(low?.compatible).toBe(false)
    expect(low?.automaticApplication).toBe(false)
    expect(low?.referenceReasons?.map((x: any) => x.text)).toContain('voltage < required')

    const ok = pick(r, 'CAP-100N-0603-X7R-50V')
    expect(ok?.disposition).toBe('compatible')
    expect(ok?.compatible).toBe(true)
  })

  it('S01-C2：介质冲突条目由 dielectric hard constraint filtered（非文本零命中偶然通过）', () => {
    const query = '100nF 0603 X7R 25V'
    const q = parseSearchQuery('mlcc', query, mlccDb)
    // 前置条件：token 全部作为结构化约束解析，不存在剩余文本 token
    // → 排除「文本 token 一个也未命中」这条偶然过滤路径
    expect(q.package).toBe('0603')
    expect(q.dielectric).toBe('X7R')
    expect(q.value).toBeCloseTo(100e-9, 15)
    expect(q.voltage).toBe(25)
    expect(q.textTokens).toEqual([])

    const r = evaluateSearch('mlcc', query, 10, undefined, mlccDb).candidates
    expect(pick(r, 'CAP-100N-0603-C0G-50V')).toBeUndefined()

    // 反证：仅去掉 dielectric 约束（X7R）后，同一条目即为合法候选
    // → 证明其被排除的原因只能是 dielectric hard constraint 冲突
    const withoutDielectric = parseSearchQuery('mlcc', '100nF 0603 25V', mlccDb)
    expect(withoutDielectric.dielectric).toBeUndefined()
    expect(withoutDielectric.textTokens).toEqual([])
    const counterfactual = evaluateSearch('mlcc', '100nF 0603 25V', 10, undefined, mlccDb).candidates
    const c0g = pick(counterfactual, 'CAP-100N-0603-C0G-50V')
    expect(c0g).toBeDefined()
    expect(c0g?.compatible).toBe(true)
    expect(c0g?.disposition).toBe('compatible')
  })
})

describe('S01-M 厂商策略：鼎声仅为同质量排序偏好', () => {
  it('S01-M1：同质量下鼎声优先，非鼎声仍可见（仅排序偏好）', () => {
    const preferred = resolveManufacturerId(GAINSHENG, 'resistor')
    expect(preferred).not.toBeNull()
    const pool = evaluateBusinessPool({
      request: { category: 'resistor', coreValue: 10000, package: '1206', textTokens: [], capability: {} },
      mode: 'spec',
      facts: bundledBusinessFacts(
        resistorDb.filter((item) => item.specs.size === '1206'),
        { module: 'v2-search-semantics/1206', sha256: 'B'.repeat(64) }
      ),
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [preferred!],
      enumerationComplete: true
    })
    const order = pool.page(0, 10).map((decision) => decision.fact.entry.partNumber)
    expect(order).toContain('RS-10K-1206-B-2W')
    expect(order).toContain('RS-10K-1206-A-2W')
    expect(order.indexOf('RS-10K-1206-B-2W')).toBeLessThan(order.indexOf('RS-10K-1206-A-2W'))
  })

  it('S01-M2：compatible strong 排在 compatible partial 之前', () => {
    const pool = evaluateBusinessPool({
      request: {
        category: 'resistor',
        coreValue: 10000,
        package: '0603',
        textTokens: ['low-noise', 'shielded'],
        capability: {}
      },
      mode: 'spec',
      facts: bundledBusinessFacts(relevanceDb, { module: 'v2-search-semantics/relevance', sha256: 'C'.repeat(64) }),
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    })
    const decisions = pool.page(0, 10)
    const strong = decisions.find((decision) => decision.fact.entry.partNumber === 'RS-STRONG-OTHER')
    const partial = decisions.find((decision) => decision.fact.entry.partNumber === 'RS-PARTIAL-GS')
    expect(strong?.relevance).toBe('strong')
    expect(partial?.relevance).toBe('partial')
    expect(decisions.indexOf(strong!)).toBeLessThan(decisions.indexOf(partial!))
  })

  it('S01-M：automaticApplication 只由「未验证参考库命中 + hard 命中 + compatible」决定（§1.3/§5）', () => {
    const r = evaluateSearch('resistor', '10k 0603 1/2W', 10, undefined, resistorDb).candidates
    const actual = pns(r)
    expect(actual, `实际返回：${actual.join(', ')}`).toContain('RS-10K-0603-5-2W')
    const other = pick(r, 'RS-10K-0603-5-2W')
    expect(other?.entry.manufacturer).toContain('Yageo')
    expect(other?.compatible).toBe(true)
    // 非鼎声未验证条目满足全部要求 → 可见且 automaticApplication=false（§5：白名单改为排序偏好）
    expect(other?.automaticApplication).toBe(false)
    // reference 恒 automaticApplication=false（docs/architecture.md#candidate-contract）
    expect(pick(r, 'RS-10K-0603-1-10W')?.automaticApplication).toBe(false)
    // 精确料号命中且全部满足 → automaticApplication=false
    const exact = requestPool({ category: 'resistor', exactPartNumber: 'RS-10K-0603-5-2W', textTokens: [], capability: {} }, resistorDb)
    expect(exact[0].automaticApplication).toBe(false)
  })
})

describe('S01-N normalization 与 tokenization', () => {
  const baseline = '10k 0603 1/2W'

  const variants: Array<[string, string]> = [
    ['英文逗号', '10k,0603,1/2W'],
    ['中文逗号', '10k，0603，1/2W'],
    ['竖线', '10k|0603|1/2W'],
    ['斜杠', '10k/0603/1/2W'],
    ['英文分号', '10k;0603;1/2W'],
    ['中文分号', '10k；0603；1/2W'],
    ['tab', '10k\t0603\t1/2W'],
    ['换行', '10k\n0603\n1/2W']
  ]

  function fingerprint(results: ReturnType<typeof evaluateSearch>['candidates']): string {
    return JSON.stringify(
      results.map((r) => [r.entry.partNumber, r.disposition, r.relevance, r.compatible, r.automaticApplication])
    )
  }

  it('S01-N1/N2：空格、中英文逗号、竖线、斜杠、中英文分号、tab、换行结果完全一致', () => {
    const expected = fingerprint(evaluateSearch('resistor', baseline, 10, undefined, resistorDb).candidates)
    expect(expected).not.toBe('[]')
    for (const [name, input] of variants) {
      const actual = fingerprint(evaluateSearch('resistor', input, 10, undefined, resistorDb).candidates)
      expect(actual, `${name} 应与空格分隔一致`).toBe(expected)
    }
  })

  it('S01-N1：`10k/0603/1/2W` 中 1/2W 保持为一个规格值（不得拆成 1 与 2W）', () => {
    const r = evaluateSearch('resistor', '10k/0603/1/2W', 10, undefined, resistorDb).candidates
    const ok = pick(r, 'RS-10K-0603-1-2W')
    expect(ok?.compatible).toBe(true)
    // 若 1/2W 被拆错，功率约束不会成立，1/2W 条目会退化为 reference
    expect(ok?.disposition).toBe('compatible')
  })

  it('S01-N1：不同分隔符产生等价的 token 与 structured constraints（直接断言，不只看最终结果）', () => {
    const expectedTokens = ['10k', '0603', '1/2W']
    for (const [name, input] of variants) {
      expect(normalizeQueryTokens(input), `${name} token 化`).toEqual(expectedTokens)
      const q = parseSearchQuery('resistor', input, resistorDb)
      expect(q.tokens, `${name} tokens`).toEqual(expectedTokens)
      expect(q.value, `${name} 归一化阻值`).toBe(10000)
      expect(q.package, `${name} 显式封装`).toBe('0603')
      expect(q.power, `${name} 需求功率`).toBeCloseTo(0.5, 10)
      expect(q.textTokens, `${name} 剩余文本 token`).toEqual([])
    }
  })

  it('S01-N3：连续混合分隔符与首尾分隔符不产生空 token，结果与空格分隔一致', () => {
    const expected = fingerprint(evaluateSearch('resistor', baseline, 10, undefined, resistorDb).candidates)
    const messy = ',，|;;；  10k,,|；\t0603///1/2W；|'
    expect(normalizeQueryTokens(messy)).toEqual(['10k', '0603', '1/2W'])
    expect(fingerprint(evaluateSearch('resistor', messy, 10, undefined, resistorDb).candidates)).toBe(expected)
  })

  it('S01-N4：精确料号走真实公开 parse 入口，不按分隔符拆分', async () => {
    const db = [
      entry('GR0603F10KT5G00', GAINSHENG, 'resistor', {
        resistance: '10kΩ',
        tolerance: '±1%',
        size: '0603',
        power: '1/10W'
      })
    ]
    const { decisions } = await runMaterialBusiness(
      { kind: 'parse', partNumber: 'GR0603F10KT5G00', category: 'resistor' },
      factsOf(db)
    )
    const r = decisions.filter(
      (decision) =>
        decision.fact.source === 'bundled-unverified' &&
        decision.fact.entry.partNumber === 'GR0603F10KT5G00'
    )
    expect(r).toHaveLength(1)
    expect(r[0].relevance).toBe('strong')
    expect(r[0].compatible).toBe(true)
  })

  it('S01-N5：合法单位与内部符号保持完整（1/2W、±1%、10µH、4×4、小数、料号内部 - _ /）', () => {
    const r = evaluateSearch('inductor', '10µH 4×4', 10, undefined, [
      entry('LQH-10UH-4X4', 'Murata', 'inductor', {
        inductance: '10μH',
        tolerance: '±20%',
        size: '4x4',
        ratedCurrent: '1.2A'
      })
    ]).candidates
    expect(r.length).toBe(1)
    expect(r[0].disposition).toBe('compatible')
    expect(r[0].compatible).toBe(true)

    const r2 = evaluateSearch('resistor', '10.5R ±1% 0603', 10, undefined, [
      entry('RC-0603-10R5', 'Yageo (国巨)', 'resistor', {
        resistance: '10.5Ω',
        tolerance: '±1%',
        size: '0603',
        power: '1/10W'
      })
    ]).candidates
    // 小数（10.5R）与 ±1% 均被完整识别：库内 10.5Ω/0603/±1% 条目为 compatible
    // （同查询还会产出 GR/AG 生成候选，故只断言库内条目本身）
    expect(pick(r2, 'RC-0603-10R5')?.disposition).toBe('compatible')
    expect(pick(r2, 'RC-0603-10R5')?.compatible).toBe(true)
  })

  it('S01-N5：料号内部 - _ / 与数值/单位符号保持完整，不产生错误 token', () => {
    // (1) token 化：`-` / `_` 保留在 token 内，仅字段分隔符 `/` 拆分，且不产生空 token
    expect(normalizeQueryTokens('AB/CD-1234_XY')).toEqual(['AB', 'CD-1234_XY'])
    // (3) 数值与单位内部符号完整（含三种微符号写法与 × 尺寸表达式）
    expect(normalizeQueryTokens('1/2W ±1% 10\u00b5H 10\u03bcH 4×4 10.5R')).toEqual([
      '1/2W',
      '±1%',
      '10\u00b5H',
      '10\u03bcH',
      '4×4',
      '10.5R'
    ])
  })

  it('U2：全角规格原子用原串等长 shadow 找边界，token.text/span 仍取自原串', () => {
    const input = '１０ ｋΩ ０６０３ ±１％'
    const spans = normalizeQueryTokenSpans(input)
    expect(spans.map((span) => span.text)).toEqual(['１０ ｋΩ', '０６０３', '±１％'])
    for (const span of spans) {
      expect(input.slice(span.start, span.end), `span=${JSON.stringify(span)}`).toBe(span.text)
    }
    expect(normalizeQueryTokens(input)).toEqual(['１０ ｋΩ', '０６０３', '±１％'])

    // 同一单一词法：ASCII 空格单位与全角等价，span 同样取原串
    const ascii = '10 kΩ 0603'
    const asciiSpans = normalizeQueryTokenSpans(ascii)
    expect(asciiSpans.map((span) => span.text)).toEqual(['10 kΩ', '0603'])
    for (const span of asciiSpans) {
      expect(ascii.slice(span.start, span.end), `span=${JSON.stringify(span)}`).toBe(span.text)
    }
    expect(normalizeQueryTokens(ascii)).toEqual(['10 kΩ', '0603'])
  })

  it('S01-N6：尺寸 atom 不吞并介质码（X 不被当作乘号，0603 X7R 不粘连）', () => {
    // 缺陷回归：/i 下 [×x*] 会匹配大写 X，'0603 X7R' 曾被粘连为一个 token
    expect(normalizeQueryTokens('100nF 0603 X7R GRM')).toEqual(['100nF', '0603', 'X7R', 'GRM'])
    expect(normalizeQueryTokens('100nF 0603 X5R')).toEqual(['100nF', '0603', 'X5R'])
    expect(normalizeQueryTokens('100nF 0603 X7R 25V')).toEqual(['100nF', '0603', 'X7R', '25V'])
    // 合法尺寸写法保持完整：4x4 / 4X4 / 4×4 / 含 mm 的三维表达式
    expect(normalizeQueryTokens('4x4 4X4 4×4 2.5×2.0×1.0mm')).toEqual([
      '4x4',
      '4X4',
      '4×4',
      '2.5×2.0×1.0mm'
    ])
    expect(normalizeQueryTokens('0402 4x4 1/2W ±1%')).toEqual(['0402', '4x4', '1/2W', '±1%'])
    expect(normalizeQueryTokens('4x4mm 4X4mm')).toEqual(['4x4mm', '4X4mm'])
  })

  it('S01-N6：介质前缀词序等价（100nF 0603 X7R GRM ≡ 100nF X7R 0603 GRM）', () => {
    const db = [
      entry(
        'GRM188R71H104KA93',
        'Murata (村田)',
        'mlcc',
        { capacitance: '100nF', voltage: '50V', size: '0603', dielectric: 'X7R', tolerance: '±10%' },
        { series: 'GRM' }
      )
    ]
    const a = parseSearchQuery('mlcc', '100nF 0603 X7R GRM', db)
    const b = parseSearchQuery('mlcc', '100nF X7R 0603 GRM', db)

    // 两个 token 都作为结构化约束解析（hard constraint），且完全等价
    expect(a.value).toBeCloseTo(100e-9, 15)
    expect(a.package).toBe('0603')
    expect(a.dielectric).toBe('X7R')
    expect(a.series).toBe('GRM')
    expect(a.textTokens).toEqual([])

    expect(b.value).toBeCloseTo(a.value as number, 15)
    expect(b.package).toBe(a.package)
    expect(b.dielectric).toBe(a.dielectric)
    expect(b.series).toBe(a.series)
    expect(b.textTokens).toEqual(a.textTokens)

    const fingerprint = (text: string): string =>
      JSON.stringify(
        evaluateSearch('mlcc', text, 10, undefined, db).candidates.map((x) => [
          x.entry.partNumber,
          x.disposition,
          x.relevance,
          x.compatible
        ])
      )
    expect(fingerprint('100nF 0603 X7R GRM')).toBe(fingerprint('100nF X7R 0603 GRM'))
  })

  it('S01-N7：词序等价回归（resistor / inductor / mlcc 各一代表查询）', () => {
    const fingerprint = (
      category: 'resistor' | 'inductor' | 'mlcc',
      text: string,
      db: PartDatabaseEntry[]
    ): string =>
      JSON.stringify(
        evaluateSearch(category, text, 10, undefined, db).candidates.map((x) => [
          x.entry.partNumber,
          x.disposition,
          x.relevance,
          x.compatible
        ])
      )

    // resistor：阻值 / 封装 / 功率
    const resistor = fingerprint('resistor', '10k 0603 1/2W', resistorDb)
    expect(resistor).not.toBe('[]')
    expect(fingerprint('resistor', '1/2W 0603 10k', resistorDb)).toBe(resistor)
    expect(fingerprint('resistor', '0603 1/2W 10k', resistorDb)).toBe(resistor)

    // inductor：感值 / 封装 / 电流 / 文本
    const inductor = fingerprint('inductor', '10uH 4x4 1A shielded', inductorDb)
    expect(inductor).not.toBe('[]')
    expect(fingerprint('inductor', 'shielded 1A 4x4 10uH', inductorDb)).toBe(inductor)

    // mlcc：容值 / 封装 / 介质 / 耐压
    const mlcc = fingerprint('mlcc', '100nF 0603 X7R 25V', mlccDb)
    expect(mlcc).not.toBe('[]')
    expect(fingerprint('mlcc', '25V X7R 0603 100nF', mlccDb)).toBe(mlcc)
    expect(fingerprint('mlcc', 'X7R 100nF 0603 25V', mlccDb)).toBe(mlcc)
  })
})

describe('S01-N 微符号等价（u / µ / μ）：parser、tokenizer、constraint、结果', () => {
  const variants = ['10uH', '10\u00b5H', '10\u03bcH']

  it('parser：parseInductance 对三种写法解析等价', () => {
    for (const s of variants) {
      expect(parseInductance(s), s).toBeCloseTo(1e-5, 12)
    }
  })

  it('tokenizer：三种写法均作为单一 token 保留', () => {
    for (const s of variants) {
      expect(normalizeQueryTokens(`f ${s} 4x4`), s).toEqual(['f', s, '4x4'])
    }
  })

  it('constraint：三种写法解析出相同的结构化约束', () => {
    for (const s of variants) {
      const q = parseSearchQuery('inductor', `${s} 4x4 1A`, [])
      expect(q.value, s).toBeCloseTo(1e-5, 12)
      expect(q.package, s).toBe('4x4')
      // 无修饰电流值 → effectiveCurrentLimit（四维模型，§4.1）
      expect(q.current?.effective, s).toBeCloseTo(1, 12)
      expect(q.textTokens, s).toEqual([])
    }
  })

  it('结果：三种写法的候选与排序完全一致', () => {
    const fingerprint = (text: string): string =>
      JSON.stringify(
        evaluateSearch('inductor', text, 10, undefined, inductorDb).candidates.map((x) => [
          x.entry.partNumber,
          x.disposition,
          x.relevance,
          x.compatible
        ])
      )
    const expected = fingerprint('10uH 4x4 1A shielded')
    expect(expected).not.toBe('[]')
    for (const s of variants.slice(1)) {
      expect(fingerprint(`${s} 4x4 1A shielded`), s).toBe(expected)
    }
  })
})

describe('S01-N4 精确料号：类别与显式 hard structural constraint 校验', () => {
  const mixedDb: PartDatabaseEntry[] = factSetEntries('searchMixed')

  it('整串精确命中：返回该条目且为 strong + compatible', () => {
    const r = requestPool(
      { category: 'resistor', exactPartNumber: 'GR0603F10KT5G00', textTokens: [], capability: {} },
      mixedDb
    )
    expect(r).toHaveLength(1)
    expect(r[0].entry.partNumber).toBe('GR0603F10KT5G00')
    expect(r[0].relevance).toBe('strong')
    expect(r[0].compatible).toBe(true)
  })

  it('跨类别精确料号不得返回（类别为 hard structural constraint）', () => {
    const asResistor = requestPool(
      { category: 'resistor', exactPartNumber: 'LQH32PN100MGR0', textTokens: [], capability: {} },
      mixedDb
    )
    expect(asResistor.some((x) => x.entry.partNumber === 'LQH32PN100MGR0')).toBe(false)
    // 正向对照：同类别查询正常返回
    const asInductor = requestPool(
      { category: 'inductor', exactPartNumber: 'LQH32PN100MGR0', textTokens: [], capability: {} },
      mixedDb
    )
    expect(asInductor[0]?.entry.partNumber).toBe('LQH32PN100MGR0')
  })

  it('精确料号 + 显式封装冲突：显式约束优先，冲突条目 filtered 不返回', () => {
    // 库内该料号为 0603；`0402` 为用户显式 hard structural constraint
    const r = evaluateSearch('resistor', 'GR0603F10KT5G00 0402', 10, undefined, mixedDb).candidates
    expect(r.some((x) => x.entry.partNumber === 'GR0603F10KT5G00')).toBe(false)
  })

  it('精确料号 + 面板显式系列冲突：不得绕过并直接 strong 返回', () => {
    const conflict = requestPool(
      { category: 'resistor', exactPartNumber: 'GR0603F10KT5G00', series: 'AG', textTokens: [], capability: {} },
      mixedDb
    )
    expect(conflict).toEqual([])
    const ok = requestPool(
      { category: 'resistor', exactPartNumber: 'GR0603F10KT5G00', series: 'GR', textTokens: [], capability: {} },
      mixedDb
    )
    expect(ok[0]?.entry.partNumber).toBe('GR0603F10KT5G00')
    expect(ok[0]?.relevance).toBe('strong')
  })
})

describe('S01-S 系列支持（SERIES_SUPPORT）：inductor / mlcc 已登记系列', () => {
  /** 系列取值取自随包料号库已登记系列（电感 LQH32P / VLS252010，MLCC GRM / CL），不发明系列 */
  const seriesInductorDb: PartDatabaseEntry[] = factSetEntries('searchSeriesInductor')

  const seriesMlccDb: PartDatabaseEntry[] = factSetEntries('searchSeriesMlcc')

  it('S01-S1：已登记 inductor series 正向命中，解析为 structured series 并作为 hard constraint', () => {
    const q = parseSearchQuery('inductor', '10uH LQH32P', seriesInductorDb)
    expect(q.series).toBe('LQH32P')
    expect(q.value).toBeCloseTo(1e-5, 12)
    expect(q.textTokens).toEqual([])

    const r = evaluateSearch('inductor', '10uH LQH32P', 10, undefined, seriesInductorDb).candidates
    expect(pns(r)).toEqual(['LQH32PN100MGR0'])
    expect(pick(r, 'LQH32PN100MGR0')?.disposition).toBe('compatible')

    // 正向对照：另一已登记系列
    const vls = evaluateSearch('inductor', '10uH VLS252010', 10, undefined, seriesInductorDb).candidates
    expect(pns(vls)).toEqual(['VLS252010HBX-100M'])
  })

  it('S01-S2：系列冲突候选 filtered（LQH32P 查询下 VLS 条目不返回）', () => {
    const r = evaluateSearch('inductor', '10uH LQH32P', 10, undefined, seriesInductorDb).candidates
    expect(pick(r, 'VLS252010HBX-100M')).toBeUndefined()
  })

  it('S01-S3：已登记 mlcc series 正向命中与冲突', () => {
    const query = '100nF X7R 0603 GRM'
    const q = parseSearchQuery('mlcc', query, seriesMlccDb)
    expect(q.series).toBe('GRM')
    expect(q.package).toBe('0603')
    expect(q.dielectric).toBe('X7R')
    expect(q.value).toBeCloseTo(100e-9, 15)
    expect(q.textTokens).toEqual([])

    const r = evaluateSearch('mlcc', query, 10, undefined, seriesMlccDb).candidates
    expect(pns(r)).toEqual(['GRM188R71H104KA93'])
    expect(pick(r, 'CL10B104KB8NNNC')).toBeUndefined()

    // 正向对照：另一已登记系列
    const cl = evaluateSearch('mlcc', '100nF X7R 0603 CL', 10, undefined, seriesMlccDb).candidates
    expect(pns(cl)).toEqual(['CL10B104KB8NNNC'])
  })

  it('S01-S4：未登记 series-like token 不猜测为 series', () => {
    const q = parseSearchQuery('inductor', '10uH LQH99X', seriesInductorDb)
    expect(q.series).toBeUndefined()
    expect(q.textTokens).toEqual(['LQH99X'])

    // V2 将未知 token 保留为 residual，不伪造 series，也不静默取首条。
    const out = evaluateSearch('inductor', '10uH LQH99X', 10, undefined, seriesInductorDb)
    expect(out.understanding.residualTokens).toContain('LQH99X')
    expect(out.candidates.map((item) => item.entry.partNumber).sort()).toEqual([
      'LQH32PN100MGR0',
      'VLS252010HBX-100M'
    ])
  })

  it('S01-S5：exact part number + 系列 token 被明确阻断，不绕过', () => {
    const conflict = requestPool(
      { category: 'inductor', exactPartNumber: 'LQH32PN100MGR0', series: 'VLS252010', textTokens: [], capability: {} },
      seriesInductorDb
    )
    expect(conflict).toEqual([])
    const match = requestPool(
      { category: 'inductor', exactPartNumber: 'LQH32PN100MGR0', series: 'LQH32P', textTokens: [], capability: {} },
      seriesInductorDb
    )
    expect(match.map((item) => item.entry.partNumber)).toEqual(['LQH32PN100MGR0'])
    const mlcc = requestPool(
      { category: 'mlcc', exactPartNumber: 'GRM188R71H104KA93', series: 'CL', textTokens: [], capability: {} },
      seriesMlccDb
    )
    expect(mlcc).toEqual([])
    const mlccMatch = requestPool(
      { category: 'mlcc', exactPartNumber: 'GRM188R71H104KA93', series: 'GRM', textTokens: [], capability: {} },
      seriesMlccDb
    )
    expect(mlccMatch.map((item) => item.entry.partNumber)).toEqual(['GRM188R71H104KA93'])
  })

  it('S01-S6：series 与其它结构化条件组合（封装 / 感值 / 介质 / 耐压）', () => {
    // 系列 + 封装（LQH 3225 → metric 1210）+ 感值：一致 → compatible
    expect(pns(evaluateSearch('inductor', '10uH LQH32P 3225', 10, undefined, seriesInductorDb).candidates)).toEqual([
      'LQH32PN100MGR0'
    ])
    // 系列 + 封装冲突（VLS252010 为 2520 → metric 1008，与 3225 冲突）→ filtered
    expect(evaluateSearch('inductor', '10uH VLS252010 3225', 10, undefined, seriesInductorDb).candidates).toEqual([])
    // MLCC：系列 + 容值 + 介质 + 封装 + 耐压 组合（各项均为 hard structural / capability constraint）
    const mlcc = parseSearchQuery('mlcc', '100nF X7R 0603 50V GRM', seriesMlccDb)
    expect(mlcc.series).toBe('GRM')
    expect(mlcc.package).toBe('0603')
    expect(mlcc.dielectric).toBe('X7R')
    expect(mlcc.voltage).toBe(50)
    expect(pns(evaluateSearch('mlcc', '100nF X7R 0603 50V GRM', 10, undefined, seriesMlccDb).candidates)).toEqual([
      'GRM188R71H104KA93'
    ])
    // 系列 + 耐压：系列命中不改变 capability 语义（50V ≥ 25V → compatible），非该系列仍 filtered
    const lowV = evaluateSearch('mlcc', '100nF X7R 0603 25V GRM', 10, undefined, seriesMlccDb).candidates
    expect(pns(lowV)).toEqual(['GRM188R71H104KA93'])
    expect(pick(lowV, 'GRM188R71H104KA93')?.compatible).toBe(true)
  })

  it('S01-S7：series 识别不与 package / manufacturer / exact part number 混淆', () => {
    // 封装 token 优先按封装解释，不进入 series
    const byPkg = parseSearchQuery('mlcc', '100nF 0603', seriesMlccDb)
    expect(byPkg.package).toBe('0603')
    expect(byPkg.series).toBeUndefined()

    // 厂商名不识别为 series（进入 excluded），保持 text token
    const byMfg = parseSearchQuery('mlcc', '100nF Murata', seriesMlccDb)
    expect(byMfg.series).toBeUndefined()
    expect(byMfg.textTokens).toContain('Murata')

    // 完整料号不识别为 series；整串料号走 exact 路径
    const byPn = parseSearchQuery('inductor', 'LQH32PN100MGR0', seriesInductorDb)
    expect(byPn.exactPartNumber).toBe('LQH32PN100MGR0')
    expect(byPn.series).toBeUndefined()

    // 单字母已登记系列（TDK mlcc 'C'）可识别；同厂商名 TDK 不可
    const tdkDb = [
      entry(
        'C1608X7R1H104K080AA',
        'TDK',
        'mlcc',
        { capacitance: '100nF', voltage: '50V', size: '0603', dielectric: 'X7R' },
        { series: 'C' }
      )
    ]
    expect(parseSearchQuery('mlcc', '100nF C', tdkDb).series).toBe('C')
    expect(parseSearchQuery('mlcc', '100nF TDK', tdkDb).series).toBeUndefined()
  })

  it('注册表仅来自合成参考库已登记 series', () => {
    const inductorRegistry = buildSeriesRegistry('inductor', partDatabase)
    for (const series of ['SIM-L']) {
      expect(inductorRegistry.byToken.get(normalizeSeriesToken(series)), series).toBe(series)
    }
    const mlccRegistry = buildSeriesRegistry('mlcc', partDatabase)
    for (const series of ['SIM-C']) {
      expect(mlccRegistry.byToken.get(normalizeSeriesToken(series)), series).toBe(series)
    }
    // 未登记字符串不得进入注册表（不发明系列）
    expect(inductorRegistry.byToken.has(normalizeSeriesToken('LQH99X'))).toBe(false)
    // resistor 解析路径不查注册表：电阻登记 series（如 SIM-R）不会成为查询侧系列约束
    const resistorQuery = parseSearchQuery('resistor', '10k SIM-R', partDatabase)
    expect(resistorQuery.series).toBeUndefined()
    expect(resistorQuery.textTokens).toContain('SIM-R')
  })
})

// ═══════════════════════════════════════════════════════════
// Owner 可编辑候选数据：显式 pool 与 Engine 输入分开消费
// ═══════════════════════════════════════════════════════════

describe('候选池纯数据（editable/matching/pool）', () => {
  const cases = poolCases.filter((item) => item.consumer === 'search-semantics')
  for (const item of cases) {
    it(`pool ${item.caseId} ${item.note}`, () => {
      const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | request=${JSON.stringify(item.request)} | expected=${JSON.stringify(item.expected)}`
      const entries = factSetEntries(item.factSet)
      const facts = bundledBusinessFacts(entries, {
        module: item.sourceFile,
        sha256: 'E'.repeat(64)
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
      const expected = item.expected

      if (expected.missingCore !== undefined) {
        expect(pool.missingCore, `${label} | field=missingCore`).toBe(expected.missingCore)
      }
      if (expected.complete !== undefined) {
        expect(pool.complete, `${label} | field=complete`).toBe(expected.complete)
      }
      if (expected.totalCount !== undefined) {
        expect(pool.totalCount, `${label} | field=totalCount`).toBe(expected.totalCount)
      }
      for (const candidate of expected.candidates ?? []) {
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
      for (const pn of expected.absentPartNumbers ?? []) {
        expect(
          decisions.some((decision) => decision.fact.entry.partNumber === pn),
          `${label} | unexpectedCandidate=${pn}`
        ).toBe(false)
      }
      if (expected.allDispositions !== undefined) {
        expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
        expect(
          decisions.every((decision) => (decision.compatible ? 'compatible' : 'reference') === expected.allDispositions),
          `${label} | field=allDispositions`
        ).toBe(true)
      }
      if (expected.allAutomaticApplication !== undefined) {
        expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
        expect(
          decisions.every((decision) => decision.automaticApplication === expected.allAutomaticApplication),
          `${label} | field=allAutomaticApplication`
        ).toBe(true)
      }
    })
  }
})

describe('Engine 应用输入（editable/matching/engine）', () => {
  const cases = engineCases.filter((item) => item.consumer === 'search-semantics')

  /** 固定投影：只读取 BusinessParseResult / match 的已公开字段。 */
  function matchesRuleEvidence(
    rule: BusinessParseResult,
    expected: NonNullable<(typeof cases)[number]['expected']['ruleEvidenceContaining']>[number]
  ): boolean {
    if (expected.status !== undefined && rule.status !== expected.status) return false
    if (expected.complete !== undefined && rule.complete !== expected.complete) return false
    const needsMatch =
      expected.ruleId !== undefined ||
      expected.patternIndex !== undefined ||
      expected.skuVerified !== undefined ||
      expected.parametersContaining !== undefined
    if (!needsMatch) return true
    return rule.matches.some((match) => {
      if (expected.ruleId !== undefined && match.ruleId !== expected.ruleId) return false
      if (expected.patternIndex !== undefined && match.patternIndex !== expected.patternIndex) return false
      if (expected.skuVerified !== undefined && match.skuVerified !== expected.skuVerified) return false
      for (const parameter of expected.parametersContaining ?? []) {
        if (!match.parameters.some((item) => item.name === parameter.name && item.value === parameter.value)) {
          return false
        }
      }
      return true
    })
  }

  for (const item of cases) {
    it(`engine ${item.caseId} ${item.note}`, async () => {
      const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const facts = item.factSet === 'none'
        ? []
        : bundledBusinessFacts(factSetEntries(item.factSet), {
            module: item.sourceFile,
            sha256: 'F'.repeat(64)
          })
      if (item.expected.expectedError !== undefined) {
        // 只有真实 SUT 抛错才通过；loader 拒绝不能冒充业务拒绝。
        await expect(runMaterialBusiness(item.input as unknown as Parameters<typeof runMaterialBusiness>[0], facts)).rejects.toThrow(
          item.expected.expectedError
        )
        return
      }
      const { view, decisions } = await runMaterialBusiness(
        item.input as unknown as Parameters<typeof runMaterialBusiness>[0],
        facts
      )
      const expected = item.expected
      if (expected.normalizedTokens !== undefined) {
        // 观测生产 tokenizer；不参与任何输入预处理。
        expect(normalizeQueryTokens(String((item.input as Record<string, unknown>).text)), `${label} | field=normalizedTokens`).toEqual(
          expected.normalizedTokens
        )
      }
      if (expected.view !== undefined) {
        const viewExpected = expected.view
        if (viewExpected.request !== undefined) {
          if (viewExpected.request === null) {
            expect(view.request, `${label} | field=view.request | expected=null`).toBeNull()
          } else {
            expect(view.request, `${label} | field=view.request | actual=${JSON.stringify(view.request)}`).toMatchObject(viewExpected.request)
          }
        }
        for (const key of ['blocked', 'complete'] as const) {
          if (viewExpected[key] !== undefined) {
            expect(view[key], `${label} | field=view.${key}`).toBe(viewExpected[key])
          }
        }
        for (const key of ['totalCount', 'availableCount', 'opaqueCount', 'evaluatedCount'] as const) {
          if (!(key in viewExpected)) continue
          expect(view[key], `${label} | field=view.${key}`).toBe(viewExpected[key])
        }
        if (viewExpected.diagnostics !== undefined) {
          expect(view.diagnostics, `${label} | field=view.diagnostics`).toEqual(viewExpected.diagnostics)
        }
        if (viewExpected.inputEvidence !== undefined) {
          expect(view.inputEvidence, `${label} | field=view.inputEvidence`).toMatchObject(viewExpected.inputEvidence)
        }
      }
      if (expected.blocked !== undefined) {
        expect(view.blocked, `${label} | field=blocked`).toBe(expected.blocked)
      }
      if (expected.requestCoreValue !== undefined) {
        expect(view.request, `${label} | field=view.request | required for requestCoreValue`).not.toBeNull()
        expect(
          (view.request as unknown as { coreValue: number }).coreValue,
          `${label} | field=view.request.coreValue | approximation=${JSON.stringify(expected.requestCoreValue)}`
        ).toBeCloseTo(expected.requestCoreValue.value, expected.requestCoreValue.precision)
      }
      for (const diagnostic of expected.diagnosticsContaining ?? []) {
        expect(view.diagnostics, `${label} | field=diagnostics`).toEqual(
          expect.arrayContaining([expect.objectContaining(diagnostic)])
        )
      }
      for (const rule of expected.ruleEvidenceContaining ?? []) {
        expect(
          view.ruleEvidence.some((entry) => matchesRuleEvidence(entry, rule)),
          `${label} | field=ruleEvidence | unmatched=${JSON.stringify(rule)} | actual=${JSON.stringify(view.ruleEvidence.map((entry) => ({ status: entry.status, matches: entry.matches.map((match) => match.ruleId) })))}`
        ).toBe(true)
      }
      for (const candidate of expected.decisions ?? []) {
        const pn = String(candidate.partNumber)
        const expectedManufacturer = candidate.manufacturer === undefined ? undefined : String(candidate.manufacturer)
        const found = decisions.find(
          (decision) =>
            decision.fact.entry.partNumber === pn &&
            (expectedManufacturer === undefined || decision.fact.entry.manufacturer === expectedManufacturer)
        )
        expect(
          found,
          `${label} | missingDecision=${pn}${expectedManufacturer ? `@${expectedManufacturer}` : ''} | actual=${decisions.map((d) => `${d.fact.entry.partNumber}@${d.fact.entry.manufacturer}`).join(',')}`
        ).toBeDefined()
        if (!found) continue
        if (expectedManufacturer !== undefined) {
          expect(found.fact.entry.manufacturer, `${label} | field=${pn}.manufacturer`).toBe(expectedManufacturer)
        }
        expect(found.fact.source, `${label} | field=${pn}.source`).toBe(candidate.source)
        expect(found.compatible, `${label} | field=${pn}.compatible`).toBe(candidate.compatible)
        expect(found.compatible ? 'compatible' : 'reference', `${label} | field=${pn}.disposition`).toBe(candidate.disposition)
        expect(found.automaticApplication, `${label} | field=${pn}.automaticApplication`).toBe(candidate.automaticApplication)
        if (candidate.relevance !== undefined) {
          expect(found.relevance, `${label} | field=${pn}.relevance`).toBe(candidate.relevance)
        }
        if (candidate.category !== undefined) {
          expect(found.fact.entry.category, `${label} | field=${pn}.category`).toBe(candidate.category)
        }
        if (candidate.eligibleForVerifiedSelection !== undefined) {
          expect(found.eligibleForVerifiedSelection, `${label} | field=${pn}.eligibleForVerifiedSelection`).toBe(
            candidate.eligibleForVerifiedSelection
          )
        }
        if (candidate.entrySpecs !== undefined) {
          expect(found.fact.entry.specs, `${label} | field=${pn}.entrySpecs`).toMatchObject(candidate.entrySpecs)
        }
        if (candidate.capabilityReasons !== undefined) {
          const reasons = found.comparison.capabilityReasons
          expect(reasons.length, `${label} | field=${pn}.capabilityReasons.length | actual=${JSON.stringify(reasons)}`).toBe(
            candidate.capabilityReasons.length
          )
          candidate.capabilityReasons.forEach((reason, reasonIndex) => {
            expect(reasons[reasonIndex], `${label} | field=${pn}.capabilityReasons[${reasonIndex}]`).toMatchObject(reason)
          })
        }
        if (candidate.fieldSources !== undefined) {
          const evidence = found.fact.evidence.candidate as { fieldSources?: Record<string, string> } | undefined
          expect(evidence?.fieldSources, `${label} | field=${pn}.fieldSources`).toMatchObject(candidate.fieldSources)
        }
        if (candidate.assumptions !== undefined) {
          const evidence = found.fact.evidence.candidate as { assumptions?: readonly string[] } | undefined
          expect(evidence?.assumptions, `${label} | field=${pn}.assumptions`).toEqual(
            expect.arrayContaining(candidate.assumptions)
          )
        }
      }
      const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
      if (expected.generatedPartNumbersContaining !== undefined) {
        const pns = generated.map((decision) => decision.fact.entry.partNumber)
        for (const pn of expected.generatedPartNumbersContaining) {
          expect(pns, `${label} | missingGenerated=${pn} | actual=${pns.join(',')}`).toContain(pn)
        }
      }
      if (expected.generatedAllAutomaticApplication !== undefined) {
        expect(generated.length, `${label} | generated 为空`).toBeGreaterThan(0)
        expect(
          generated.every((decision) => decision.automaticApplication === expected.generatedAllAutomaticApplication),
          `${label} | field=generatedAllAutomaticApplication`
        ).toBe(true)
      }
      if (expected.order !== undefined) {
        const ordered = expected.order.map((selector, index) => {
          const matched = decisions.filter((decision) => {
            const entry = decision.fact.entry
            if (entry.partNumber !== selector.partNumber) return false
            if (selector.manufacturer !== undefined && entry.manufacturer !== selector.manufacturer) return false
            if (selector.source !== undefined && decision.fact.source !== selector.source) return false
            if (selector.category !== undefined && entry.category !== selector.category) return false
            if (selector.identity !== undefined && decision.fact.identity !== selector.identity) return false
            return true
          })
          expect(
            matched.length,
            `${label} | field=order[${index}] | selector 必须唯一命中 | actual=${decisions.map((d) => `${d.fact.entry.partNumber}@${d.fact.entry.manufacturer}`).join(',')}`
          ).toBe(1)
          return matched[0]
        })
        expect(ordered.length, `${label} | field=order.length | actual=${decisions.map((d) => d.fact.entry.partNumber).join(',')}`).toBe(
          decisions.length
        )
        expect(decisions.map((decision) => decision.fact.identity), `${label} | field=order`).toEqual(
          ordered.map((decision) => decision.fact.identity)
        )
      }
      for (const pn of expected.absentPartNumbers ?? []) {
        expect(
          decisions.some((decision) => decision.fact.entry.partNumber === pn),
          `${label} | unexpectedDecision=${pn}`
        ).toBe(false)
      }
    })
  }
})

describe('电感公制尺寸 token：mm 后缀、变体与边界', () => {
  const metricEntries: PartDatabaseEntry[] = [
    entry(
      'SKFB252010PL2R2M',
      'Scientic',
      'inductor',
      { inductance: '2.2μH', tolerance: '±20%', size: '2.5×2.0mm', dcr: '109mΩ' },
      { series: 'SKFB' }
    ),
    entry(
      'SKFB322512-2R2M',
      'Scientic',
      'inductor',
      { inductance: '2.2μH', tolerance: '±20%', size: '3.2×2.5mm', dcr: '50mΩ' },
      { series: 'SKFB' }
    )
  ]
  const metricFacts = bundledBusinessFacts(metricEntries, {
    module: 'v2-search-semantics/metric-size',
    sha256: 'D'.repeat(64)
  })
  const decisionPns = (decisions: readonly { fact: { entry: { partNumber: string } } }[]) =>
    decisions.map((decision) => decision.fact.entry.partNumber)

  it.each(['3.2×2.5mm', '3.2×2.5MM', '3.2×2.5 mm', '3.2 × 2.5 mm'])('识别公制电感尺寸 %s 为 package 约束', (token) => {
    const q = parseSearchQuery('inductor', `2.2μH ${token}`, [])
    expect(q.value).toBeCloseTo(2.2e-6, 12)
    expect(q.package).toBe('3.2×2.5')
    expect(q.textTokens).toEqual([])
  })

  it.each(['3.2×2.5mΩ', '3.2×2.5mH', '3.2×2.5mA'])('不以 %s 误判为公制尺寸', (token) => {
    const q = parseSearchQuery('inductor', `2.2μH ${token}`, [])
    expect(q.package).toBeUndefined()
  })

  it('三轴尺寸不作为封装约束（与表单及结构化封装列一致）', () => {
    const q = parseSearchQuery('inductor', '2.2μH 3.2×2.5×1.0mm', [])
    expect(q.package).toBeUndefined()
  })

  it('无单位三轴尺寸不截取前两轴作为封装约束', () => {
    const text = '2.2μH 3.2×2.5×1.0'
    expect(parseSearchQuery('inductor', text, []).package).toBeUndefined()
    const bom = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'inductor', text }, metricEntries)
    expect(bom.request?.package).toBeUndefined()
    expect(bom.classification?.structural.package).toBeUndefined()
  })

  it.each(['3.2x2.5mm', '3.2X2.5MM', '3.2 * 2.5 mm', '3.2×2.5'])(
    '整行 BOM 中与 3.2×2.5mm 等价的 %s 不产生封装歧义',
    (value) => {
      const bom = evaluateMaterialLibraryBom({
        context: 'FULL_BOM_ROW', category: 'inductor', text: `2.2μH,3.2×2.5mm,${value}`
      }, metricEntries)
      expect(bom.classification?.ambiguities).toEqual([])
      expect(bom.blocked).toBe(false)
      expect(decisionPns(bom.decisions)).toEqual(['SKFB322512-2R2M'])
    }
  )

  it('结构化封装列与描述中的等价尺寸保留首个封装原文', () => {
    const bom = evaluateMaterialLibraryBom({
      context: 'STRUCTURED_BOM_FIELDS', category: 'inductor',
      fields: [{ name: 'package', value: '3.2x2.5mm' }, { name: 'description', value: '2.2μH 3.2×2.5mm' }]
    }, metricEntries)
    expect(bom.classification?.ambiguities).toEqual([])
    expect(bom.classification?.structural.package).toBe('3.2x2.5mm')
    expect(decisionPns(bom.decisions)).toEqual(['SKFB322512-2R2M'])
  })

  it('整行 BOM 中不同的双轴封装仍阻断候选', () => {
    const bom = evaluateMaterialLibraryBom({
      context: 'FULL_BOM_ROW', category: 'inductor', text: '2.2μH,3.2×2.5mm,2.5x2.0mm'
    }, metricEntries)
    expect(bom.classification?.ambiguities).toContainEqual({
      field: 'package', values: ['3.2×2.5', '2.5x2.0'], reason: 'MULTIPLE_PACKAGES'
    })
    expect(bom.blocked).toBe(true)
    expect(bom.decisions).toEqual([])
  })

  it('无 mm 后缀的既有无单位尺寸保持不变', () => {
    const q = parseSearchQuery('inductor', '2.2μH 3.2×2.5', [])
    expect(q.package).toBe('3.2×2.5')
    expect(q.textTokens).toEqual([])
  })

  it('自由文本、整行 BOM 与智能选型按 3.2×2.5mm 约束排除 2.5×2.0mm 料号', async () => {
    for (const variant of ['3.2×2.5mm', '3.2×2.5MM', '3.2×2.5 mm', '3.2 × 2.5 mm']) {
      const text = `2.2μH ${variant}`
      const free = evaluateMaterialLibraryText(text, 'inductor', metricEntries)
      expect(free.request?.package, `${variant} free package`).toBe('3.2×2.5')
      expect(decisionPns(free.decisions), `${variant} free`).toContain('SKFB322512-2R2M')
      expect(decisionPns(free.decisions), `${variant} free`).not.toContain('SKFB252010PL2R2M')

      const bom = evaluateMaterialLibraryBom(
        { context: 'FULL_BOM_ROW', category: 'inductor', text: `2.2μH,${variant}` },
        metricEntries
      )
      expect(bom.request?.package, `${variant} bom package`).toBe('3.2×2.5')
      expect(decisionPns(bom.decisions), `${variant} bom`).toContain('SKFB322512-2R2M')
      expect(decisionPns(bom.decisions), `${variant} bom`).not.toContain('SKFB252010PL2R2M')

      const smart = await runMaterialBusiness({ kind: 'smart', text }, metricFacts)
      expect(smart.view.request?.package, `${variant} smart package`).toBe('3.2×2.5')
      expect(decisionPns(smart.decisions), `${variant} smart`).toContain('SKFB322512-2R2M')
      expect(decisionPns(smart.decisions), `${variant} smart`).not.toContain('SKFB252010PL2R2M')
    }
  })
})
