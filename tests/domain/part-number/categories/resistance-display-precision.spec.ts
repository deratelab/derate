/**
 * S1 实施聚焦测试：阻值显示精度（冻结契约 §5 逐条断言）。
 *
 * 期望值全部来自独立 oracle `resistance-display-oracle.ts`（不 import 生产
 * 实现），禁止用生产 formatter 反推 expected；本 spec 只做「oracle 字面量
 * vs 生产输出」与「往返性质」的严格比较。
 */
import { describe, expect, it } from 'vitest'
import { formatOhm } from '@/shared/units/component-units'
import {
  buildEntrySummary,
  buildPartSummary,
  buildResistorParseDescription,
  formatResistanceSummary
} from '@/features/materials/part-number/part-summary'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import type { ParsedPart } from '@/domain/part-number/types'
import { parseMaterialPartNumber } from '../../../part-number/support/parsed-part'
import {
  R1_FORMAT_OHM_CASES,
  R2_PARSE_CASES,
  R3_DESC_CASES,
  ROUND_TRIP_VALUES,
  FULL_CHAIN_QUERIES,
  PARSED_CHAIN_CASES,
  readDisplayOhm,
  cleanDisplayNoise
} from '../../../part-number/categories/resistance-display-oracle'
import { runMaterialBusiness } from '../../../part-number/support/material-business'

describe('R1 formatOhm：冻结字面量（§5.1 正例 + §5.3 反例）', () => {
  for (const [value, expected] of R1_FORMAT_OHM_CASES) {
    it(`formatOhm(${value}) → '${expected}'`, () => {
      expect(formatOhm(value)).toBe(expected)
    })
  }
})

describe('R2 正式 parser：冻结字面量（§5.1 正例 + §5.3 反例）', () => {
  for (const [pn, expected, ohm] of R2_PARSE_CASES) {
    it(`${pn} → params['阻值']='${expected}'（${ohm}Ω）`, () => {
      const parsed = parseMaterialPartNumber(pn, 'resistor')
      const param = parsed.params.find((p) => p.name === '阻值')?.value
      expect(param, pn).toBe(expected)
    })
  }
})

describe('工程单位摘要保留独立字面量的数值、档位与精度', () => {
  for (const [value, expected] of R3_DESC_CASES) {
    it(`阻值 ${value}Ω 对应 ${expected}`, () => {
      const summary = formatResistanceSummary(`${value} Ω`)
      expect(summary).toBe(expected.replace(/Ohms$/, 'Ω'))
      expect(readDisplayOhm(summary)).toBe(value)
    })
  }
})

describe('往返性质：展示 → 独立解析 → 原值（严格相等）', () => {
  for (const [index, value] of ROUND_TRIP_VALUES.entries()) {
    it(`[${index}] formatOhm(${value}) 回读 = ${cleanDisplayNoise(value)}`, () => {
      expect(readDisplayOhm(formatOhm(value))).toBe(cleanDisplayNoise(value))
    })
  }

  it('R1 与 R2 对同一数值展示一致（去空格/尾零差异后回读相等）', () => {
    for (const [, param, ohm] of R2_PARSE_CASES) {
      if (!(ohm > 0)) continue
      expect(readDisplayOhm(param), `parser ${param}`).toBe(ohm)
      expect(readDisplayOhm(formatOhm(ohm)), `formatOhm(${ohm})`).toBe(ohm)
    }
  })
})

describe('全链路：查询 → RuleCore 生成 → 判定/展示', () => {
  for (const { query, pn, resistance } of FULL_CHAIN_QUERIES) {
    it(`'${query}' → ${pn}，全链路 '${resistance}'`, async () => {
      const spec = extractResistorSpec(query)
      expect(spec, query).not.toBeNull()
      const fields = {
        resistance: formatOhm(spec!.resistance),
        package: spec!.package_ || '0603',
        tolerance: spec!.tolerance || '±1%',
        power: '',
        voltage: '',
        series: 'GR' as const,
        raw: ''
      }
      const { decisions } = await runMaterialBusiness({
        kind: 'form',
        input: { category: 'resistor', fields }
      })
      const decision = decisions.find(
        (entry) => entry.fact.source === 'rule-generated' && entry.fact.entry.partNumber === pn
      )
      expect(decision, query).toBeDefined()
      const candidate = decision!.fact.evidence.candidate as { fields: { resistanceOhm: string } }
      expect(formatOhm(Number(candidate.fields.resistanceOhm))).toBe(resistance)
      expect(readDisplayOhm(decision!.comparison.matchedItems.join(' '))).toBe(
        readDisplayOhm(resistance)
      )
      expect(buildEntrySummary(decision!.fact.entry)).toContain(resistance)
      expect(readDisplayOhm(buildEntrySummary(decision!.fact.entry))).toBe(readDisplayOhm(resistance))
    })
  }
})

describe('§5.2 全链路：正式解析 → 参数/摘要/描述', () => {
  for (const { pn, param, summaryResistance, descResistance } of PARSED_CHAIN_CASES) {
    it(`${pn} → '${param}' / 摘要 '${summaryResistance}' / 描述 '${descResistance}'`, () => {
      const parsed = parseMaterialPartNumber(pn, 'resistor')
      const value = parsed.params.find((p) => p.name === '阻值')?.value
      expect(value, pn).toBe(param)
      const summary = buildPartSummary(parsed as ParsedPart)
      expect(summary, pn).toContain(summaryResistance)
      const desc = buildResistorParseDescription(parsed)
      expect(desc, pn).toContain(descResistance.replace(/Ohms$/, 'Ω'))
    })
  }
})

describe('阻值展示与回读无损结构性断言', () => {
  it('1234Ω 与 1234000Ω 的正式 parser 参数归一后与输入严格相等', () => {
    for (const [pn, , ohm] of R2_PARSE_CASES) {
      if (ohm <= 0) continue
      const parsed = parseMaterialPartNumber(pn, 'resistor')
      const param = String(parsed.params.find((p) => p.name === '阻值')?.value ?? '')
      expect(extractResistorSpec(param)?.resistance, pn).toBe(ohm)
    }
  })
})
