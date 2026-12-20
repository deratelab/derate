import { describe, expect, it } from 'vitest'
import {
  classDResponse,
  referenceClassDParts,
  type ClassDTopology
} from '@/features/calculator/presentation/class-d-filter'
import { lcGainDb } from '@/features/calculator/presentation/lc-filter'

const l = 10e-6
const cg = 0.68e-6
const cbtl = 0.68e-6
const resistance = 4

describe('Class-D 物理元件参考', () => {
  it('匹配参考工作簿 D33/D37 的桥接跨线算例', () => {
    const result = referenceClassDParts('differential', 4, 40e3, 0.707)
    expect(result.l * 1e6).toBeCloseTo(11.255653684009571, 9)
    expect(result.cbtl! * 1e6).toBeCloseTo(0.70326590478731243, 9)
    expect(result.cg).toBeNull()
  })

  it.each(['single', 'differential', 'ground', 'hybrid'] as const)(
    '%s 的物理元件参考回算出输入 f₀ 与 Q',
    (topology) => {
      const reference = referenceClassDParts(topology, 8, 63e3, 0.82)
      const response = classDResponse(
        topology,
        reference.l,
        reference.cg ?? 0,
        reference.cbtl ?? 0,
        8
      )
      expect(response.naturalFrequency).toBeCloseTo(63e3, 6)
      expect(response.q).toBeCloseTo(0.82, 10)
      if (topology === 'hybrid') expect(reference.cg! / reference.cbtl!).toBeCloseTo(0.2, 12)
    }
  )
})

describe('Class-D 实际元件和纯阻负载响应', () => {
  it('10 μH / 0.68 μF / 4 Ω 跨线算例符合独立 f₀、Q、半功率及 20 kHz 读数', () => {
    const response = classDResponse('differential', l, 0, cbtl, resistance)
    expect(response.naturalFrequency).toBeCloseTo(43_156.943336283781, 3)
    expect(response.q).toBeCloseTo(0.73756355658, 10)
    expect(response.cutoffFrequency).toBeCloseTo(44_936.0571895, 3)
    expect(response.gainAt20kHz).toBeCloseTo(-0.0491520431, 9)
  })

  it.each([
    ['single', l, cg],
    ['differential', 2 * l, cbtl],
    ['ground', 2 * l, cg / 2],
    ['hybrid', 2 * l, cbtl + cg / 2]
  ] as const)('%s 与完整物理负载环路的频响相符', (topology, loopL, loopC) => {
    const response = classDResponse(topology, l, cg, cbtl, resistance)
    const directGain = (f: number) => {
      const w = 2 * Math.PI * f
      return -20 * Math.log10(Math.hypot(1 - w * w * loopL * loopC, (w * loopL) / resistance))
    }
    expect(response.naturalFrequency).toBeCloseTo(1 / (2 * Math.PI * Math.sqrt(loopL * loopC)), 7)
    expect(response.q).toBeCloseTo(resistance * Math.sqrt(loopC / loopL), 11)
    expect(response.gainAt20kHz).toBeCloseTo(directGain(20e3), 10)
    expect(directGain(response.cutoffFrequency)).toBeCloseTo(-10 * Math.log10(2), 10)
    expect(lcGainDb(response.naturalFrequency, response.dampingTerm, 1e6)).toBeCloseTo(
      directGain(1e6),
      9
    )
  })

  it('同一组器件只调整负载时 f₀ 保持，Q 和半功率点按负载改变', () => {
    const responses = [2, 3, 4, 6, 8].map((load) =>
      classDResponse('differential', l, 0, cbtl, load)
    )
    const [low, , middle, , high] = responses
    expect(low.naturalFrequency).toBe(high.naturalFrequency)
    expect(high.q / low.q).toBeCloseTo(4, 12)
    expect(low.cutoffFrequency).toBeLessThan(middle.cutoffFrequency)
    expect(high.cutoffFrequency).toBeGreaterThan(middle.cutoffFrequency)
  })

  it('只读取所选接法的有效元件值', () => {
    expect(classDResponse('differential', l, NaN, cbtl, 4).q).toBeGreaterThan(0)
    expect(classDResponse('ground', l, cg, Infinity, 4).q).toBeGreaterThan(0)
    expect(() => classDResponse('hybrid', l, cg, NaN, 4)).toThrow(/跨线电容/)
  })

  it.each([0, -1, NaN, Infinity])('拒绝非法参考参数、实际元件或负载 %s', (value) => {
    expect(() => referenceClassDParts('single', value, 50e3, 0.7)).toThrow()
    expect(() => referenceClassDParts('single', 4, value, 0.7)).toThrow()
    expect(() => referenceClassDParts('single', 4, 50e3, value)).toThrow()
    expect(() => classDResponse('hybrid', value, cg, cbtl, 4)).toThrow()
    expect(() => classDResponse('hybrid', l, value, cbtl, 4)).toThrow()
    expect(() => classDResponse('hybrid', l, cg, cbtl, value)).toThrow()
  })

  it('拒绝未知接法、不可表示的等效负载和 LC 乘积', () => {
    expect(() => referenceClassDParts('none' as ClassDTopology, 4, 50e3, 0.7)).toThrow(/未知/)
    expect(() => classDResponse('toString' as ClassDTopology, l, cg, cbtl, 4)).toThrow(/未知/)
    expect(() => classDResponse('ground', 1e200, 1e200, 0, 4)).toThrow(/LC 乘积/)
    expect(() => classDResponse('differential', l, 0, cbtl, Number.MIN_VALUE)).toThrow(
      /等效扬声器负载/
    )
  })
})
