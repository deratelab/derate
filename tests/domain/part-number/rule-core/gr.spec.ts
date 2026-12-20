import { describe, expect, it } from 'vitest'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { readResistorParams } from '@/features/materials/part-number/categories/resistor/projection'
import { generationCases } from '../../../part-number/support/editable-fixtures'

// Independent literal oracle retained against the sole current GR implementation.
// 数据：tests/fixtures/part-number/editable/generation.json#consumer=gr-core
const coreCases = generationCases.filter((item) => item.consumer === 'gr-core')
const rule = createGrAgRule('GR')

describe('current GR RuleCore with retained independent literals', () => {
  for (const item of coreCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=generation.json | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const outcome = rule.generate(item.input, { limit: 5 })

      if (item.expected.candidatesEmpty === true) {
        expect(
          outcome.candidates,
          `${label} | actual=${JSON.stringify(outcome.candidates.map((c) => c.partNumber))}`
        ).toEqual([])
        if (item.expected.rejectedCodes !== undefined) {
          expect(
            outcome.rejected.map((rejection) => rejection.code),
            `${label} | field=rejected`
          ).toEqual(item.expected.rejectedCodes)
        }
        if (item.expected.firstRejectedCode !== undefined) {
          expect(outcome.rejected[0]?.code, `${label} | field=rejected[0].code`).toBe(
            item.expected.firstRejectedCode
          )
        }
        return
      }
      if (item.expected.candidatesEmpty === false) {
        expect(
          outcome.candidates.length,
          `${label} | field=candidates | candidatesEmpty=false`
        ).toBeGreaterThan(0)
      }

      expect(outcome.rejected, `${label} | field=rejected`).toEqual([])
      const partNumbers = outcome.candidates.map((candidate) => candidate.partNumber)
      if (item.expected.candidatesExactly !== undefined) {
        expect(partNumbers, `${label} | field=candidates`).toEqual(item.expected.candidatesExactly)
      }
      const expectedPn = item.expected.candidatesExactly?.[0] ?? item.expected.firstPartNumber
      if (expectedPn !== undefined) {
        expect(partNumbers, `${label} | missing=${expectedPn}`).toContain(expectedPn)
        if (item.expected.firstPartNumber !== undefined) {
          expect(partNumbers[0], `${label} | field=candidates[0]`).toBe(
            item.expected.firstPartNumber
          )
        }
      }
      if (item.expected.resistanceCode !== undefined) {
        expect(
          outcome.candidates[0]?.fields.resistanceCode,
          `${label} | field=resistanceCode`
        ).toBe(item.expected.resistanceCode)
      }
      if (item.expected.parseOk !== undefined) {
        expect(rule.parse(expectedPn!).ok, `${label} | field=parse.ok`).toBe(item.expected.parseOk)
      }
      if (item.expected.parsedResistance !== undefined) {
        const parsed = parseBusinessPartNumber({
          kind: 'parse',
          category: 'resistor',
          partNumber: expectedPn!
        })
        expect(parsed.status, `${label} | field=parse.status`).toBe('matched')
        const parsedResistance = readResistorParams(parsed.matches[0].parameters).value?.spec
          .resistance
        expect(parsedResistance, `${label} | field=parsedResistance`).toBeCloseTo(
          item.expected.parsedResistance,
          item.expected.parsedResistancePrecision ?? 9
        )
      }
    })
  }

  it('uses the frozen full scope instead of retired narrow restrictions', () => {
    for (const pn of ['GR0402F100RTAG00', 'GR0603J100RT5G00', 'GR0603F0RT5G00']) {
      expect(rule.parse(pn).ok, pn).toBe(true)
    }
    for (const pn of ['GR1205F100RT5G00', 'GR0603Z100RT5G00', 'NOT-A-PN']) {
      expect(rule.parse(pn)).toMatchObject({ ok: false, code: 'invalid-input' })
    }
    for (const rejected of [{ package: '1205' }, { tolerance: '±0.1%' }, { resistanceOhm: -1 }]) {
      expect(
        rule.generate(
          { package: '0603', tolerance: '±1%', resistanceOhm: 100, ...rejected },
          { limit: 5 }
        ).candidates
      ).toEqual([])
    }
  })

  it('honors zero budget and cancellation for direct and chunked generation', () => {
    for (const budget of [{ limit: 0 }, { limit: 1, signal: { aborted: true } }]) {
      expect(
        rule.generate({ package: '0603', tolerance: '±1%', resistanceOhm: 100 }, budget).candidates
      ).toEqual([])
      expect([
        ...rule.generateChunked({ package: '0603', tolerance: '±1%', resistanceOhm: 100 }, budget)
      ]).toEqual([])
    }
  })
})
