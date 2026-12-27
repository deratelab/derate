/**
 * 电感统一正反例 corpus（`PART_NUMBER_PARSER_CORPUS_COVERAGE_IMPLEMENTATION`）。
 *
 * 现行测试规范：`docs/architecture.md#testing-contract`
 *   - DoD#4：为电感建立**独立 expected** 的可执行代表语料（不复用电阻 matcher）；
 *   - `LQH32PN4R7MGR0` 不得继续静默解析成错误核心值（`7 μH`）；
 *   - `VLS252010HBX-4R7M` 缺少 `4R7` R 记法解析路径。
 *
 * 数据：`tests/fixtures/part-number/editable/pn-parse.json#category=inductor`（正向）
 * 与 `#consumer=inductor-corpus`（类别隔离负例）。
 *
 * 冻结口径：
 * - **返回非空 ≠ 解析正确**：每条正例都断言核心字段（电感量）明确 expected；
 * - **未核实 raw 输入不得作为 oracle**：期望来自已裁决来源（Murata LQH32PN 官方系列编码、TDK VLS R 记法）；
 * - **负例必须证明「不得静默错值」**：不支持的编码返回 `null`，不落入通用兜底产出错误核心值。
 */
import { describe, expect, it } from 'vitest'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { parseSearchQuery } from '@/features/materials/part-number/search-query'
import { pnForcedCategoryCases, pnParamCases, type PnParamCase } from '../../part-number/support/editable-fixtures'

// 副作用：注册全部厂商规则（含电感 Murata / TDK / Würth / Sunlord）
const inductorCases = pnParamCases.filter((item) => item.category === 'inductor')
const forcedCases = pnForcedCategoryCases.filter((item) => item.consumer === 'inductor-corpus')

function assertView(
  view: { category: string; manufacturer: string; series: string; params: ReadonlyArray<{ name: string; value: string }> },
  expected: PnParamCase['expected'],
  label: string,
  prefix: string
): void {
  if (expected.category !== undefined) {
    expect(view.category, `${label} | field=${prefix}.category | actual=${JSON.stringify(view.category)}`).toBe(expected.category)
  }
  if (expected.manufacturerContains !== undefined) {
    expect(view.manufacturer, `${label} | field=${prefix}.manufacturer | actual=${JSON.stringify(view.manufacturer)}`).toContain(
      expected.manufacturerContains
    )
  }
  if (expected.manufacturerExact !== undefined) {
    expect(view.manufacturer, `${label} | field=${prefix}.manufacturer | actual=${JSON.stringify(view.manufacturer)}`).toBe(
      expected.manufacturerExact
    )
  }
  if (expected.seriesContains !== undefined) {
    expect(view.series, `${label} | field=${prefix}.series | actual=${JSON.stringify(view.series)}`).toContain(expected.seriesContains)
  }
  if (expected.seriesExact !== undefined) {
    expect(view.series, `${label} | field=${prefix}.series | actual=${JSON.stringify(view.series)}`).toBe(expected.seriesExact)
  }
  for (const [name, value] of Object.entries(expected.params ?? {})) {
    const actual = view.params.find((param) => param.name === name)?.value
    expect(actual, `${label} | field=${prefix}.params.${name} | actual=${JSON.stringify(actual)}`).toBe(value)
  }
  for (const [name, substrings] of Object.entries(expected.paramsContaining ?? {})) {
    const actual = view.params.find((param) => param.name === name)?.value ?? ''
    for (const substring of substrings) {
      expect(
        actual,
        `${label} | field=${prefix}.params.${name} | missing=${JSON.stringify(substring)} | actual=${JSON.stringify(actual)}`
      ).toContain(substring)
    }
  }
  for (const name of expected.paramsMissingOrEmpty ?? []) {
    const actual = view.params.find((param) => param.name === name)?.value
    expect(actual ?? '', `${label} | field=${prefix}.params.${name} | expected='' | actual=${JSON.stringify(actual)}`).toBe('')
  }
}

function assertInductor(item: PnParamCase): void {
  const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.partNumber)} | expected=${JSON.stringify(item.expected)}`
  const expected = item.expected

  if (expected.businessStatus !== undefined) {
    const outcome = parseBusinessPartNumber({ kind: 'parse', partNumber: item.partNumber })
    expect(outcome.status, `${label} | field=status | actual=${JSON.stringify(outcome.status)}`).toBe(expected.businessStatus)
    const match = outcome.matches.find((entry) => entry.ruleId === expected.ruleId)
    expect(match, `${label} | missingRule=${expected.ruleId}`).toBeDefined()
    if (!match) return
    assertView(
      { category: match.category, manufacturer: match.manufacturer, series: match.series, params: match.parameters },
      expected,
      label,
      `matches.${match.ruleId}`
    )
    for (const [name, value] of Object.entries(expected.ruleParams ?? {})) {
      expect(
        match.parameters.find((param) => param.name === name)?.value,
        `${label} | field=matches.${match.ruleId}.params.${name}`
      ).toBe(value)
    }
    if (expected.allMatchesParamAgree !== undefined) {
      const { name, value } = expected.allMatchesParamAgree
      for (const entry of outcome.matches) {
        expect(
          entry.parameters.find((param) => param.name === name)?.value,
          `${label} | field=matches[${entry.ruleId}].${name}`
        ).toBe(value)
      }
    }
    for (const series of expected.matchesSeriesContaining ?? []) {
      expect(
        outcome.matches.some((entry) => entry.series.includes(series)),
        `${label} | missingMatchSeries=${series} | actual=${outcome.matches.map((entry) => entry.series).join(',')}`
      ).toBe(true)
    }
    return
  }

  const parsed = parsePartNumber(item.partNumber)
  expect(parsed, `${label} | actual=null`).not.toBeNull()
  if (!parsed) return
  assertView(
    { category: parsed.category, manufacturer: parsed.manufacturer, series: parsed.series, params: parsed.params },
    expected,
    label,
    'result'
  )
}

describe('电感正例（editable/pn-parse.json）', () => {
  for (const item of inductorCases) {
    it(`${item.caseId} ${item.note}`, () => assertInductor(item))
  }
})

describe('电感负例：不支持格式不得静默错值（editable/pn-parse.json#consumer=inductor-corpus）', () => {
  it('auto-detect 案例保持 category 缺失（不得注入默认类别）', () => {
    const auto = forcedCases.filter((item) => item.context === 'auto-detect')
    expect(auto.length).toBeGreaterThan(0)
    for (const item of auto) expect('category' in item, item.caseId).toBe(false)
  })
  for (const item of forcedCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.partNumber)} | category=${item.category}`
      const parsed = parsePartNumber(item.partNumber, item.category)
      if (item.expectedNull) {
        expect(parsed, `${label} | actual=${JSON.stringify(parsed)}`).toBeNull()
        return
      }
      expect(parsed, `${label} | actual=null`).not.toBeNull()
      expect(parsed?.category, `${label} | field=category`).toBe(item.expectedCategory)
    })
  }
})

// 复用已有 SKFB 原厂证据与 editable 电感字面预期；不把 reference-catalog 的电气事实灌入 PN 规则。
describe('PN 解码不能替代厂家电气事实', () => {
  const cases = [
    ['SPM5030T-4R7M', 4.7e-6],
    ['VLS252010HBX-4R7M', 4.7e-6],
    ['SWPA5040S100MT', 10e-6],
    ['SKFB160808PB2R2M', 2.2e-6],
    ['SKFB201210PL1R0MH01', 1e-6],
    ['SKFB252010PL2R2M', 2.2e-6],
    ['SKFB322512-2R2M', 2.2e-6]
  ] as const
  for (const [partNumber, coreValue] of cases) {
    it(partNumber + ' 的 DCR 与各维电流在候选判定中保持 unknown', () => {
      const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber })
      expect(parsed.status).toBe('matched')
      expect(parsed.matches).toHaveLength(1)
      const fact = parsedBusinessFact(parsed.matches[0])
      for (const field of ['dcr', 'ratedCurrent', 'saturationCurrent', 'rmsCurrent']) {
        expect(fact.entry.specs[field], field).toBeUndefined()
      }
      const pool = evaluateBusinessPool({
        request: {
          category: 'inductor', exactPartNumber: partNumber, coreValue, textTokens: [],
          capability: { dcrLimit: 1, current: { rated: 1, saturation: 1, rms: 1, effective: 1 } }
        },
        mode: 'identity', facts: [fact], policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [], enumerationComplete: true
      })
      expect(pool.complete).toBe(true)
      const decisions = pool.page(0, 10)
      expect(decisions).toHaveLength(1)
      const decision = decisions[0]
      expect(decision.compatible).toBe(false)
      expect(decision.eligibleForVerifiedSelection).toBe(false)
      expect(decision.automaticApplication).toBe(false)
      for (const field of ['dcr', 'ratedCurrent', 'saturationCurrent', 'rmsCurrent', 'effectiveCurrentLimit']) {
        expect(decision.comparison.capabilityReasons, field).toEqual(
          expect.arrayContaining([expect.objectContaining({ field, actual: 'unknown' })])
        )
      }
    })
  }
})

describe('TDK VLS/CLF 与 Murata LQW 电感编码精度回归', () => {
  it.each([
    ['VLS252010HBX-100M', '10.0 μH', '±20%'],
    ['VLS252010HBX-101M', '100.0 μH', '±20%'],
    ['VLS252010HBX-471K', '470.0 μH', '±10%'],
    ['VLS252010HBX-4R7M', '4.7 μH', '±20%'],
    ['VLS252010HBX-R47M', '0.47 μH', '±20%'],
    ['CLF7045T-100M', '10.0 μH', '±20%'],
    ['CLF7045T-101M', '100.0 μH', '±20%'],
    ['CLF7045T-4R7N', '4.7 μH', '±30%']
  ] as const)('TDK %s 正确解出 %s / %s', (pn, inductance, tolerance) => {
    const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: pn, category: 'inductor' })
    expect(parsed.status).toBe('matched')
    expect(parsed.matches).toHaveLength(1)
    const params = Object.fromEntries(parsed.matches[0].parameters.map((p) => [p.name, p.value]))
    expect(params['电感量']).toBe(inductance)
    expect(params['精度']).toBe(tolerance)
  })

  it.each([
    ['LQW15AN10NJ00D', '0402', '10 nH', '±5%'],
    ['LQW15AN4N7J00D', '0402', '4.7 nH', '±5%'],
    ['LQW15ANR10J00D', '0402', '100 nH', '±5%'],
    ['LQW18AN1R0K00D', '0603', '1 μH', '±10%'],
    ['LQW15AN10NZ00D', '0402', '10 nH', '码: Z']
  ] as const)('Murata %s 独立解码封装 %s / 感值 %s / 精度 %s', (pn, pkg, inductance, tolerance) => {
    const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: pn, category: 'inductor' })
    expect(parsed.status).toBe('matched')
    expect(parsed.matches).toHaveLength(1)
    const params = Object.fromEntries(parsed.matches[0].parameters.map((p) => [p.name, p.value]))
    expect(params['封装']).toBe(pkg)
    expect(params['电感量']).toBe(inductance)
    expect(params['精度']).toBe(tolerance)
  })

  it('截断的 Murata LQW 料号不被猜测匹配', () => {
    expect(parseBusinessPartNumber({ kind: 'parse', partNumber: 'LQW15AN10N', category: 'inductor' }).status).toBe('unknown')
    expect(parseBusinessPartNumber({ kind: 'parse', partNumber: 'LQW15AN10NJ', category: 'inductor' }).status).toBe('unknown')
  })

  it('电感查询中裸 500mA 与 250uA/µA/μA 均正确解析为有效电流限制', () => {
    expect(parseSearchQuery('inductor', '10uH 500mA', []).current).toEqual({ effective: 0.5 })
    expect(parseSearchQuery('inductor', '10uH 250uA', []).current).toEqual({ effective: 0.00025 })
    expect(parseSearchQuery('inductor', '10uH 250µA', []).current).toEqual({ effective: 0.00025 })
    expect(parseSearchQuery('inductor', '10uH 250μA', []).current).toEqual({ effective: 0.00025 })
    expect(parseSearchQuery('inductor', '10uH Irated 500mA', []).current).toEqual({ rated: 0.5 })
  })
})
