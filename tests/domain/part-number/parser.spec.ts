import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { evaluateMaterialLibraryText } from '../../part-number/support/material-business'
import { pnBusinessParseCases, pnForcedCategoryCases } from '../../part-number/support/editable-fixtures'

// 三品类 PN 字面表由各品类 spec 消费；本文件保留类别/未知输入的强制类别契约。
// 数据：tests/fixtures/part-number/editable/pn-parse.json#consumer=parser
const forcedCases = pnForcedCategoryCases.filter((item) => item.consumer === 'parser')
const businessCases = pnBusinessParseCases.filter((item) => item.consumer === 'parser')

describe('料号解析：类别隔离与未知输入（editable/pn-parse.json）', () => {
  for (const item of forcedCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.partNumber)} | category=${JSON.stringify(item.category)}`
      const parsed = parsePartNumber(item.partNumber, item.category)
      if (item.expectedNull) {
        expect(parsed, `${label} | actual=${JSON.stringify(parsed)}`).toBeNull()
        return
      }
      expect(parsed, `${label} | actual=null`).not.toBeNull()
      expect(parsed?.category, `${label} | field=category`).toBe(item.expectedCategory)
    })
  }

  it('auto-detect 案例保持 category 缺失（不得注入默认类别）', () => {
    const auto = forcedCases.filter((item) => item.context === 'auto-detect')
    expect(auto.length).toBeGreaterThan(0)
    for (const item of auto) expect('category' in item, item.caseId).toBe(false)
  })

  for (const item of businessCases) {    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const outcome = parseBusinessPartNumber({ kind: 'parse', ...item.input })
      expect(outcome.status, `${label} | field=status | actual=${JSON.stringify(outcome.status)}`).toBe(item.expected.status)
      if (item.expected.matchByRuleId !== undefined) {
        const expectedMatch = item.expected.matchByRuleId
        const match = outcome.matches.find((entry) => entry.ruleId === expectedMatch.ruleId)
        expect(match, `${label} | missingRule=${expectedMatch.ruleId}`).toBeDefined()
        if (!match) return
        if (expectedMatch.category !== undefined) {
          expect(match.category, `${label} | field=matches.${expectedMatch.ruleId}.category`).toBe(expectedMatch.category)
        }
        if (expectedMatch.manufacturerContains !== undefined) {
          expect(
            match.manufacturer,
            `${label} | field=matches.${expectedMatch.ruleId}.manufacturer | actual=${JSON.stringify(match.manufacturer)}`
          ).toContain(expectedMatch.manufacturerContains)
        }
        for (const expectedParam of expectedMatch.parametersContaining ?? []) {
          expect(match.parameters, `${label} | field=matches.${expectedMatch.ruleId}.parameters`).toEqual(
            expect.arrayContaining([expect.objectContaining(expectedParam)])
          )
        }
      }
      for (const series of item.expected.matchesSeriesContaining ?? []) {
        expect(
          outcome.matches.some((entry) => entry.series.includes(series)),
          `${label} | missingMatchSeries=${series}`
        ).toBe(true)
      }
    })
  }
})

describe('V2 显式 bundled facts 与完整候选池', () => {
  it('按感值检索到合成电感条目，来源保持 bundled-unverified', () => {
    const out = evaluateMaterialLibraryText('10uH', 'inductor')
    const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === 'TEST-ORBIT-L-A')
    expect(out.complete).toBe(true)
    expect(hit?.fact.source).toBe('bundled-unverified')
    expect(hit?.eligibleForVerifiedSelection).toBe(false)
    expect(hit?.automaticApplication).toBe(false)
  })
})
