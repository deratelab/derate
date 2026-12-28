import { ElectricalCalculationError } from './calculation-error'
import { assertNumbers, positive } from '@/shared/numbers'
import type { BuckInput } from './buck'
import type { BoostInput } from './boost'

export interface SelectedParts {
  l: number
  cin: number
  cout: number
  esrIn: number | null
  esrOut: number | null
  capacityBasis: 'effective' | 'nominal'
}
export interface RippleCheck {
  capacitive: number | null
  esr: number | null
  total: number | null
  applicable: boolean
  target: number | null
  meetsTarget: boolean | null
  vin: number
}
export interface SelectionResult {
  parts: SelectedParts
  voltage: number
  current: number
  dutyMin: number
  dutyMax: number
  deltaIL: number
  deltaVinAt: number
  iPeak: number
  iValley: number
  iRms: number
  peakVin: number
  ccmRatio: number
  ccmVin: number
  ccm: boolean
  inputRipple: RippleCheck
  outputRipple: RippleCheck
}
function validateParts(p: SelectedParts) {
  assertNumbers({ l: p.l, cin: p.cin, cout: p.cout })
  for (const value of [p.esrIn, p.esrOut])
    if (value !== null) assertNumbers({ ESR: value }, ['ESR'])
  if (!['effective', 'nominal'].includes(p.capacityBasis))
    throw new ElectricalCalculationError('invalid-capacitance-basis', '电容数值依据无效')
}
function ripple(
  capacitive: number | null,
  current: number,
  esrValue: number | null,
  applicable: boolean,
  target: number | null,
  vin: number
): RippleCheck {
  if (!applicable)
    return { capacitive: null, esr: null, total: null, applicable, target, meetsTarget: null, vin }
  const esr =
    esrValue === null ? null : esrValue === 0 ? 0 : positive(current * esrValue, 'ESR纹波')
  const total =
    esr === null || capacitive === null ? null : positive(capacitive + esr, '保守纹波估算')
  return {
    capacitive,
    esr,
    total,
    applicable,
    target,
    meetsTarget: total === null || target === null ? null : total <= target,
    vin
  }
}
export function evaluateBuckSelection(i: BuckInput, p: SelectedParts): SelectionResult {
  assertNumbers(i)
  validateParts(p)
  if (!(i.vout < i.vin && i.vref <= i.vout && i.deltaIl < 2))
    throw new ElectricalCalculationError(
      'buck-voltage-feedback-or-reference-ripple-ratio-is-outside-its',
      'Buck 电压、反馈或参考纹波比率超出有效域'
    )
  const d = positive(i.vout / i.vin, '占空比')
  if (!(d < 1))
    throw new ElectricalCalculationError(
      'duty-cycle-cannot-be-represented',
      '计算结果不可表示：占空比'
    )
  const deltaIL = positive(
    positive((i.vin - i.vout) * d, '电感伏秒') / positive(p.l * i.fsw, '电感分母'),
    '电感纹波'
  )
  const iPeak = positive(i.iout + deltaIL / 2, '电感峰值电流')
  const iValley = i.iout - deltaIL / 2
  const iRms = positive(
    Math.sqrt(
      positive(i.iout * i.iout, '电流平方') +
        positive(positive(deltaIL * deltaIL, '纹波平方') / 12, '纹波均方项')
    ),
    'RMS电流'
  )
  const ccmRatio = positive(deltaIL / i.iout, 'CCM比率'),
    ccm = ccmRatio < 2
  const inputApplicable = ccm && iValley >= d * i.iout
  const inputCap = inputApplicable
    ? positive(
        positive(
          positive(i.iout * d, '输入电容电流') * positive(1 - d, '关断比例'),
          '输入电容分子'
        ) / positive(i.fsw * p.cin, '输入电容分母'),
        '输入容性纹波'
      )
    : null
  const outputCap = ccm
    ? positive(deltaIL / positive(8 * i.fsw * p.cout, '输出电容分母'), '输出容性纹波')
    : null
  return {
    parts: { ...p },
    voltage: i.vout,
    current: i.iout,
    dutyMin: d,
    dutyMax: d,
    deltaIL,
    deltaVinAt: i.vin,
    iPeak,
    iValley,
    iRms,
    peakVin: i.vin,
    ccmRatio,
    ccmVin: i.vin,
    ccm,
    inputRipple: ripple(inputCap, iPeak, p.esrIn, inputApplicable, i.deltaVin, i.vin),
    outputRipple: ripple(outputCap, deltaIL, p.esrOut, ccm, i.deltaVout, i.vin)
  }
}
/** 沿既有理想 D 与 85% 平均电流预算；不同区间极值使用各自解析驻点。 */
export function evaluateBoostSelection(i: BoostInput, p: SelectedParts): SelectionResult {
  assertNumbers(i)
  validateParts(p)
  if (!(i.vinMin <= i.vinMax && i.vinMax < i.vout && i.vref <= i.vout && i.deltaIl < 2))
    throw new ElectricalCalculationError(
      'boost-voltage-feedback-or-reference-ripple-ratio-is-outside-its',
      'Boost 电压、反馈或参考纹波比率超出有效域'
    )
  const point = (vin: number) => {
    const duty = positive(1 - vin / i.vout, '占空比')
    if (!(duty < 1))
      throw new ElectricalCalculationError(
        'duty-cycle-cannot-be-represented',
        '计算结果不可表示：占空比'
      )
    const average = positive(
      positive(i.vout * i.iout, '输出功率') / positive(0.85 * vin, '平均电流分母'),
      '平均电流'
    )
    const delta = positive(
      positive(vin * duty, '电感伏秒') / positive(p.l * i.fsw, '电感分母'),
      '电感纹波'
    )
    return {
      vin,
      duty,
      average,
      delta,
      ratio: positive(delta / average, 'CCM比率'),
      valley: average - delta / 2
    }
  }
  const inRange = (vin: number) => vin >= i.vinMin && vin <= i.vinMax
  const points = (critical: number) =>
    [i.vinMin, i.vinMax, ...(inRange(critical) ? [critical] : [])].map(point)
  const low = point(i.vinMin),
    high = point(i.vinMax)
  const ccmPoint = points(2 * (i.vout / 3)).reduce((a, b) => (a.ratio >= b.ratio ? a : b))
  const deltaPoint = points(i.vout / 2).reduce((a, b) => (a.delta >= b.delta ? a : b))
  const ccm = ccmPoint.ratio < 2
  // q=ΔIL/[2(Iavg−Iout)]，驻点和 CCM、ΔIL 的驻点均不同。
  const outputCritical = i.vout * ((3 + 0.85 - Math.sqrt((3 + 0.85) ** 2 - 16 * 0.85)) / (4 * 0.85))
  const outputApplicable = ccm && points(outputCritical).every((v) => v.valley >= i.iout)
  const iPeak = positive(low.average + low.delta / 2, '电感峰值电流')
  const iRms = positive(
    Math.sqrt(
      positive(low.average * low.average, '平均电流平方') +
        positive(positive(low.delta * low.delta, '纹波平方') / 12, '纹波均方项')
    ),
    'RMS电流'
  )
  const inputCap = ccm
    ? positive(deltaPoint.delta / positive(8 * i.fsw * p.cin, '输入电容分母'), '输入容性纹波')
    : null
  const outputCap = outputApplicable
    ? positive(
        positive(i.iout * low.duty, '输出电容电流') / positive(i.fsw * p.cout, '输出电容分母'),
        '输出容性纹波'
      )
    : null
  return {
    parts: { ...p },
    voltage: i.vout,
    current: i.iout,
    dutyMin: high.duty,
    dutyMax: low.duty,
    deltaIL: deltaPoint.delta,
    deltaVinAt: deltaPoint.vin,
    iPeak,
    iValley: ccmPoint.valley,
    iRms,
    peakVin: i.vinMin,
    ccmRatio: ccmPoint.ratio,
    ccmVin: ccmPoint.vin,
    ccm,
    inputRipple: ripple(inputCap, deltaPoint.delta, p.esrIn, ccm, null, deltaPoint.vin),
    outputRipple: ripple(outputCap, iPeak, p.esrOut, outputApplicable, i.deltaVout, i.vinMin)
  }
}
