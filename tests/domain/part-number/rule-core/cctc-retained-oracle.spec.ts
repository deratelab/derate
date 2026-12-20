import { describe, expect, it } from 'vitest'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import matrix from '../../../fixtures/part-number/oracle/cctc-matrix.json'

// 单一来源：tests/fixtures/part-number/oracle/cctc-matrix.json（原 cctc-oracle.fixture.ts 原值迁移）。
const oracle = matrix.matrix.flatMap((group) =>
  group.partNumbers.map((partNumber, index) => ({
    partNumber,
    capacitanceF: matrix.capacities[index].farads,
    dielectric: group.dielectric,
    voltage: group.voltage
  }))
)

describe('retained independent CCTC 84 PN oracle through V2', () => {
  it('keeps all original literal PN expectations', () => {
    expect(matrix.capacities).toHaveLength(14)
    expect(matrix.matrix).toHaveLength(6)
    expect(oracle).toHaveLength(84)
    expect(new Set(oracle.map((item) => item.partNumber)).size).toBe(84)
  })
  it.each(oracle)(
    '$partNumber parses and remains in the independent generated subset',
    (expected) => {
      const parsed = cctcRule.parse(expected.partNumber)
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) throw new Error('independent oracle PN rejected')
      expect(parsed.fields).toMatchObject({
        package: '0603',
        dielectric: expected.dielectric,
        voltage: expected.voltage,
        tolerance: '±5%'
      })
      expect(Number(parsed.fields.capacitanceF)).toBeCloseTo(expected.capacitanceF, 15)
      const result = cctcRule.generate(
        {
          packageEia: '0603',
          capacitanceF: expected.capacitanceF,
          dielectric: expected.dielectric
        },
        { limit: 1000 }
      )
      expect(result.candidates.map((candidate) => candidate.partNumber)).toContain(
        expected.partNumber
      )
    }
  )
})
