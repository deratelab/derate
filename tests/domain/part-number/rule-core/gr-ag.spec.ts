import { describe, expect, it } from 'vitest'
import { generateGrAg } from '@/domain/part-number/rule-core/gr-ag'
import { generationCases } from '../../../part-number/support/editable-fixtures'

// 数据：tests/fixtures/part-number/editable/generation.json#consumer=gr-ag-api
const apiCases = generationCases.filter((item) => item.consumer === 'gr-ag-api')

describe('full existing GR/AG generation without Catalog dependency', () => {
  for (const item of apiCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=generation.json | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const outcome = generateGrAg(item.series, item.input)
      if (item.expected.candidatesEmpty === true) {
        expect(
          outcome.candidates,
          `${label} | actual=${JSON.stringify(outcome.candidates.map((c) => c.partNumber))}`
        ).toEqual([])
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
      const partNumbers = outcome.candidates.map((candidate) => candidate.partNumber)
      if (item.expected.candidatesExactly !== undefined) {
        expect(partNumbers, `${label} | field=candidates`).toEqual(item.expected.candidatesExactly)
      }
      if (item.expected.firstPartNumber !== undefined) {
        expect(partNumbers[0], `${label} | field=candidates[0]`).toBe(item.expected.firstPartNumber)
      }
      if (item.expected.firstCandidateMatch !== undefined) {
        expect(outcome.candidates[0], `${label} | field=candidates[0]`).toMatchObject(
          item.expected.firstCandidateMatch
        )
      }
    })
  }
})
