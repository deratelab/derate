import { ElectricalCalculationError } from './calculation-error'
import { assertNumbers, positive } from '@/shared/numbers'

export interface FeedbackResult {
  rt: number
  rb: number
  voltage: number
  deviation: number
  dividerCurrent: number
  topPower: number
  bottomPower: number
  dividerPower: number
  externalCurrent: number
  totalCurrent: number
}
/** 无 FB 偏置/漏电的标称分压模型。外部负载与本分支分压电流只在这里求和。 */
export function calculateFeedback(
  target: number,
  vref: number,
  rt: number,
  rb: number,
  externalCurrent: number
): FeedbackResult {
  assertNumbers({ target, vref, rt, rb, externalCurrent }, ['rt', 'externalCurrent'])
  const ratio = rt === 0 ? 0 : positive(rt / rb, '反馈阻值比')
  const voltage = positive(vref * positive(1 + ratio, '反馈增益'), '反馈回算电压')
  if (rt > 0 && voltage === vref)
    throw new ElectricalCalculationError(
      'feedback-voltage-increment-cannot-be-represented',
      '计算结果不可表示：反馈电压增量'
    )
  const dividerCurrent = positive(vref / rb, '分压电流')
  const topPower =
    rt === 0
      ? 0
      : positive(positive(dividerCurrent * dividerCurrent, '分压电流平方') * rt, '上端电阻功耗')
  const bottomPower = positive(
    positive(dividerCurrent * dividerCurrent, '分压电流平方') * rb,
    '下端电阻功耗'
  )
  const dividerPower = positive(topPower + bottomPower, '分压功耗')
  const totalCurrent = positive(externalCurrent + dividerCurrent, '功率级总输出电流')
  const deviation = (voltage / target - 1) * 100
  if (!Number.isFinite(deviation))
    throw new ElectricalCalculationError(
      'target-deviation-cannot-be-represented',
      '计算结果不可表示：目标偏差'
    )
  return {
    rt,
    rb,
    voltage,
    deviation,
    dividerCurrent,
    topPower,
    bottomPower,
    dividerPower,
    externalCurrent,
    totalCurrent
  }
}
export function referenceFeedback(
  target: number,
  vref: number,
  rb: number,
  externalCurrent: number
): FeedbackResult {
  assertNumbers({ target, vref, rb })
  if (vref > target)
    throw new ElectricalCalculationError(
      'feedback-reference-voltage-cannot-exceed-target-output-voltage',
      '反馈参考电压不得大于目标输出电压'
    )
  const rt =
    target === vref ? 0 : positive(rb * positive(target / vref - 1, '参考反馈比'), '参考上端电阻')
  return {
    ...calculateFeedback(target, vref, rt, rb, externalCurrent),
    voltage: target,
    deviation: 0
  }
}
