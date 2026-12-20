import { describe, it, expect } from 'vitest'
import {
  existingRuleInventory,
  parseBusinessPartNumber
} from '@/domain/part-number/rule-core/business-parser'
import type { ManufacturerRule } from '@/domain/part-number/types'
import { pnBusinessParseCases } from '../../../part-number/support/editable-fixtures'

// 数据：tests/fixtures/part-number/editable/pn-parse.json#consumer=business-parser
const businessCases = pnBusinessParseCases.filter((item) => item.consumer === 'business-parser')

describe('pure finite manufacturer parsing', () => {
  it('contains all 30 existing rule identities across three categories without registration', () => {
    expect(existingRuleInventory).toHaveLength(30)
    expect(new Set(existingRuleInventory.map((r) => r.ruleId)).size).toBe(30)
    expect(new Set(existingRuleInventory.map((r) => r.category))).toEqual(
      new Set(['resistor', 'mlcc', 'inductor'])
    )
  })
  for (const item of businessCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const parsed = parseBusinessPartNumber({ kind: 'parse', ...item.input })
      expect(parsed.status, `${label} | field=status`).toBe(item.expected.status)
      if (item.expected.patternIndexes !== undefined) {
        expect(
          parsed.matches.map((m) => m.patternIndex),
          `${label} | field=patternIndexes`
        ).toEqual(item.expected.patternIndexes)
      }
      if (item.expected.ruleIds !== undefined) {
        expect(
          parsed.matches.map((m) => m.ruleId),
          `${label} | field=ruleIds`
        ).toEqual(item.expected.ruleIds)
      }
      if (item.expected.firstMatch !== undefined) {
        expect(parsed.matches[0], `${label} | field=matches[0]`).toMatchObject(
          item.expected.firstMatch
        )
      }
      for (const expectedParam of item.expected.parametersContaining ?? []) {
        expect(
          parsed.matches.flatMap((m) => m.parameters),
          `${label} | field=parameters`
        ).toEqual(expect.arrayContaining([expect.objectContaining(expectedParam)]))
      }
      if (item.expected.firstMatch !== undefined) {
        for (const expectedParam of item.expected.parametersContaining ?? []) {
          expect(parsed.matches[0].parameters, `${label} | field=matches[0].parameters`).toEqual(
            expect.arrayContaining([expect.objectContaining(expectedParam)])
          )
        }
      }
      if (item.expected.complete !== undefined) {
        expect(parsed.complete, `${label} | field=complete`).toBe(item.expected.complete)
      }
      if (item.expected.diagnostics !== undefined) {
        expect(parsed.diagnostics, `${label} | field=diagnostics`).toEqual(
          item.expected.diagnostics
        )
      }
      if (item.expected.matchCount !== undefined) {
        expect(parsed.matches.length, `${label} | field=matchCount`).toBe(item.expected.matchCount)
      }
      if (item.expected.matchByRuleId !== undefined) {
        const expectedMatch = item.expected.matchByRuleId
        const match = parsed.matches.find((entry) => entry.ruleId === expectedMatch.ruleId)
        expect(match, `${label} | missingRule=${expectedMatch.ruleId}`).toBeDefined()
        if (!match) return
        if (expectedMatch.category !== undefined) {
          expect(match.category, `${label} | field=matches.${expectedMatch.ruleId}.category`).toBe(
            expectedMatch.category
          )
        }
        if (expectedMatch.manufacturerContains !== undefined) {
          expect(
            match.manufacturer,
            `${label} | field=matches.${expectedMatch.ruleId}.manufacturer | actual=${JSON.stringify(match.manufacturer)}`
          ).toContain(expectedMatch.manufacturerContains)
        }
        for (const expectedParam of expectedMatch.parametersContaining ?? []) {
          expect(
            match.parameters,
            `${label} | field=matches.${expectedMatch.ruleId}.parameters`
          ).toEqual(expect.arrayContaining([expect.objectContaining(expectedParam)]))
        }
      }
      for (const series of item.expected.matchesSeriesContaining ?? []) {
        expect(
          parsed.matches.some((entry) => entry.series.includes(series)),
          `${label} | missingMatchSeries=${series}`
        ).toBe(true)
      }
    })
  }
  it('preserves all ambiguous rule matches and reports category conflict explicitly', () => {
    const rule = (id: string, category: 'mlcc' | 'resistor'): ManufacturerRule => ({
      id,
      manufacturer: id,
      category,
      series: 'test',
      patterns: [
        { regex: /^ABC$/, parse: () => [{ name: 'field', value: id, description: 'literal' }] }
      ]
    })
    const assets = [rule('one', 'mlcc'), rule('two', 'mlcc'), rule('three', 'resistor')]
    const identities = Object.fromEntries(
      assets.map((r) => [
        r.id,
        { ruleVersion: '1', contentHash: '0'.repeat(64), sourceModule: 'test-fixture' }
      ])
    )
    const result = parseBusinessPartNumber({ kind: 'parse', partNumber: 'ABC' }, assets, identities)
    expect(result.status).toBe('ambiguous')
    expect(result.matches.map((m) => m.ruleId)).toEqual(['one', 'two', 'three'])
    const conflict = parseBusinessPartNumber(
      { kind: 'parse', partNumber: 'ABC', category: 'inductor' },
      assets,
      identities
    )
    expect(conflict).toMatchObject({
      status: 'rejected',
      diagnostics: ['category-conflict'],
      matches: [],
      complete: true
    })
    expect(parseBusinessPartNumber({ kind: 'parse', partNumber: 'X'.repeat(513) }).status).toBe(
      'rejected'
    )
  })
})
