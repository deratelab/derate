import { describe, expect, it } from 'vitest'
import { calculateFeedback } from '@/utils/calculator/feedback'
import { pairFeedback, withinFeedbackTarget } from '@/utils/calculator/feedback-pair'

describe('E96 反馈自动选配', () => {
  it('按两种锚定方向选配，保留用户手调阻值', () => {
    expect(pairFeedback(3.3, 0.6, 'rb', { rt: 0, rb: 10_000 })).toEqual({
      rt: 45_300,
      rb: 10_000,
      status: 'matched'
    })

    const pair = pairFeedback(3.3, 0.6, 'rt', { rt: 47_000, rb: 10_000 })
    expect(pair).toEqual({ rt: 47_000, rb: 10_500, status: 'matched' })
    expect(calculateFeedback(3.3, 0.6, pair.rt, pair.rb, 2).voltage).toBeCloseTo(3.285714285714, 10)
  })

  it('跨十进制档位，以下端阻值回算的电压误差选择最邻近候选', () => {
    expect(pairFeedback(1 + 12_000 / 9_980, 1, 'rt', { rt: 12_000, rb: 20_000 }).rb).toBe(10_000)
    // 100 kΩ 更接近理想阻值 100.998 kΩ，102 kΩ 的回算电压更接近目标。
    const pair = pairFeedback(1 + 100_000 / 100_998, 1, 'rt', { rt: 100_000, rb: 500_000 })
    expect(pair.rb).toBe(102_000)
    expect(pair.status).toBe('matched')
  })

  it('给出超出 ±1% 的最佳候选，阈值不取显示舍入值', () => {
    const pair = pairFeedback(104.48, 1, 'rb', { rt: 0, rb: 1_000 })
    expect(pair).toEqual({ rt: 102_000, rb: 1_000, status: 'nearest' })
    expect(calculateFeedback(104.48, 1, pair.rt, pair.rb, 0).voltage).toBe(103)
    expect(withinFeedbackTarget(1, 1.01)).toBe(true)
    expect(withinFeedbackTarget(1, 0.99)).toBe(true)
    expect(withinFeedbackTarget(1, 1.0100001)).toBe(false)
    expect(withinFeedbackTarget(1, 0.9899999)).toBe(false)
  })

  it('直接反馈单独处理，目标不可达或固定零阻值时保留现有阻值', () => {
    expect(pairFeedback(0.6, 0.6, 'rb', { rt: 45_300, rb: 10_000 })).toEqual({
      rt: 0,
      rb: 10_000,
      status: 'direct'
    })
    expect(pairFeedback(0.6, 0.6, 'rt', { rt: 0, rb: 10_000 }).status).toBe('direct')
    expect(pairFeedback(0.6, 0.6, 'rt', { rt: 4_700, rb: 10_000 })).toEqual({
      rt: 4_700,
      rb: 10_000,
      status: 'unavailable'
    })
    expect(pairFeedback(3.3, 0.6, 'rt', { rt: 0, rb: 10_000 }).status).toBe('unavailable')
    expect(pairFeedback(0.5, 0.6, 'rb', { rt: 45_300, rb: 10_000 }).status).toBe('unavailable')
  })

  it('只校验固定阻值，可恢复非法伴随值并拒绝非法锚定', () => {
    expect(pairFeedback(3.3, 0.6, 'rb', { rt: -20, rb: 10_000 }).rt).toBe(45_300)
    expect(pairFeedback(3.3, 0.6, 'rt', { rt: 47_000, rb: NaN }).rb).toBe(10_500)
    expect(() => pairFeedback(3.3, 0.6, 'rt', { rt: -20, rb: 10_000 })).toThrow()
    expect(() => pairFeedback(3.3, 0.6, 'rb', { rt: 47_000, rb: 0 })).toThrow()
  })
})
