import { describe, expect, it, vi } from 'vitest'
import { calculateDivider, calculateLdo, selectResistorPowerTier } from '@/domain/electrical'
import { defaultLdoInput } from '@/features/calculator/presentation/ldo'

describe('resistor power tier policy boundary', () => {
  it('uses ordered caller ratings, accepts equality, and stops after the first covering rating', () => {
    function* ratings() {
      yield { option: 'too small', ratedW: 0.125 }
      yield { option: 'covered', ratedW: 0.25 }
      throw new Error('unneeded tier was read')
    }
    expect(selectResistorPowerTier(0.125, 2, ratings())).toEqual({
      actualW: 0.125, derating: 2, requiredW: 0.25, standardPower: 'covered', ratedW: 0.25
    })
  })

  it('rejects invalid requirements before touching any ratings and does not cap over-range power', () => {
    function* neverRead(): Iterable<{ option: string; ratedW: number }> {
      throw new Error('ratings read before validation')
    }
    expect(() => selectResistorPowerTier(-1, 2, neverRead())).toThrow('电阻功耗必须为非负有限值')
    expect(() => selectResistorPowerTier(Number.MAX_VALUE, 2, neverRead())).toThrow('降额后所需功率不可表示')
    expect(selectResistorPowerTier(1, 2, [{ option: '1 W', ratedW: 1 }])).toBeNull()
  })

  it('passes numeric power and derating from the divider and adjustable LDO to the supplied policy', () => {
    const quantize = vi.fn<(actualW: number, derating: number) => null>(() => null)
    const result = calculateDivider(
      { vin: 10, voutTarget: 5, series: 'E24', derating: 3 },
      { anchor: 'r1', r1: 32, r2: 48 },
      quantize
    )
    expect(quantize.mock.calls).toEqual([[0.5, 3], [0.75, 3]])
    expect(result.r1PowerTier).toBeNull()
    expect(result.r2PowerTier).toBeNull()

    quantize.mockClear()
    const ldo = calculateLdo(defaultLdoInput(), quantize)
    expect(ldo.feedback).not.toBeNull()
    expect(quantize.mock.calls).toEqual([[ldo.feedback?.topPower, 2], [ldo.feedback?.bottomPower, 2]])

    quantize.mockClear()
    const fixed = defaultLdoInput()
    fixed.chip.mode = 'fixed'
    expect(calculateLdo(fixed, quantize).feedback).toBeNull()
    expect(quantize).not.toHaveBeenCalled()
  })
})
