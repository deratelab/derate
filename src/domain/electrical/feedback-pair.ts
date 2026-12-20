import { assertNumbers } from '@/shared/numbers'
import { E96 } from './e-series'

export type FeedbackAnchor = 'rt' | 'rb'
export type FeedbackPairStatus = 'matched' | 'nearest' | 'direct' | 'unavailable'

export interface FeedbackPair {
  rt: number
  rb: number
  status: FeedbackPairStatus
}

export function withinFeedbackTarget(target: number, voltage: number): boolean {
  return voltage >= target * 0.99 && voltage <= target * 1.01
}

export function pairFeedback(
  target: number,
  vref: number,
  anchor: FeedbackAnchor,
  current: Pick<FeedbackPair, 'rt' | 'rb'>
): FeedbackPair {
  const { rt, rb } = current
  assertNumbers({ target, vref, [anchor]: current[anchor] }, ['rt'])
  if (target === vref && (anchor === 'rb' || rt === 0)) {
    assertNumbers({ rb })
    return { rt: 0, rb, status: 'direct' }
  }
  const gain = (target - vref) / vref
  const ideal = anchor === 'rb' ? rb * gain : rt / gain
  if (!(target > vref && Number.isFinite(ideal) && ideal > 0))
    return { rt, rb, status: 'unavailable' }

  const power = Math.floor(Math.log10(ideal))
  let best = { rt, rb, voltage: NaN, error: Infinity }
  // The target voltage is monotonic in either resistor. The neighboring decades include
  // both sides of the ideal value, even when that value is close to a decade boundary.
  for (const decade of [power - 1, power, power + 1]) {
    for (const step of E96) {
      const value = Number(step + 'e' + (decade - 2))
      if (!(Number.isFinite(value) && value > 0)) continue
      const nextRt = anchor === 'rt' ? rt : value
      const nextRb = anchor === 'rb' ? rb : value
      const voltage = vref * (1 + nextRt / nextRb)
      if (!(voltage > vref && Number.isFinite(voltage))) continue
      const error = Math.abs(voltage - target)
      if (error < best.error) best = { rt: nextRt, rb: nextRb, voltage, error }
    }
  }
  if (!Number.isFinite(best.error)) return { rt, rb, status: 'unavailable' }
  return {
    rt: best.rt,
    rb: best.rb,
    status: withinFeedbackTarget(target, best.voltage) ? 'matched' : 'nearest'
  }
}
