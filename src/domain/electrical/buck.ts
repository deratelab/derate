import { ElectricalCalculationError } from './calculation-error'
/**
 * BUCK 降压转换器计算器
 *
 * 原理: Vout = D × Vin (D = 占空比)
 * 连续导通模式 (CCM) 下的参数计算
 */

import { assertNumbers, positive } from '@/shared/numbers'

/** Buck 计算输入参数 */
export interface BuckInput {
  vin: number // 输入电压 (V)
  vout: number // 输出电压 (V)
  iout: number // 输出电流 (A)
  fsw: number // 开关频率 (Hz)
  deltaIl: number // 电感电流纹波比率 (0.2~0.4，默认 0.3)
  deltaVout: number // 输出电压纹波 (V)，默认取 Vout 的 1%
  deltaVin: number // 输入电压纹波 (V)，默认取 Vin 的 0.5%
  vref: number // 反馈参考电压 (V)，默认 0.6V
}

/** Buck 计算结果 */
export interface BuckResult {
  dutyCycle: number // 占空比
  deltaIL: number // 电感电流纹波 (A)
  inductance: number // 电感值 (H)
  iLPeak: number // 电感峰值电流 (A)
  iLrms: number // 电感有效值电流 (A)
  cin: number // 输入电容 (F)
  cout: number // 输出电容 (F)
  rfbt: number // 上端反馈电阻 (Ω)
  rfbb: number // 下端反馈电阻 (Ω)，假设 Rfbb=10k
  powerDissipation: number // 估算功耗 (W)
}

/** Buck 计算 */
export function calculateBuck(input: BuckInput, referenceRb = 10e3): BuckResult {
  const { vin, vout, iout, fsw, deltaIl, deltaVout, deltaVin, vref } = input

  assertNumbers({
    输入电压: vin,
    输出电压: vout,
    输出电流: iout,
    开关频率: fsw,
    纹波比率: deltaIl,
    输出纹波: deltaVout,
    输入纹波: deltaVin,
    反馈参考电压: vref
  })
  if (!(vout < vin))
    throw new ElectricalCalculationError(
      'output-voltage-must-be-lower-than-input-voltage-0-vout',
      '输出电压必须小于输入电压（0< Vout < Vin）'
    )
  if (!(vref <= vout))
    throw new ElectricalCalculationError(
      'feedback-reference-voltage-cannot-exceed-output-voltage-0-vref-vout',
      '反馈参考电压不得大于输出电压（0< Vref ≤ Vout）'
    )
  if (!(deltaIl < 2))
    throw new ElectricalCalculationError(
      'peak-to-peak-ripple-divided-by-average-current-must-be',
      '纹波比率必须小于 2（峰峰值/平均值比，临界为 2）'
    )

  // 占空比
  const dutyCycle = vout / vin

  // 电感电流纹波 (A)
  const deltaIL = positive(iout * deltaIl, '电感纹波电流')

  // 电感值 L = (Vin - Vout) × D / (ΔIL × fsw)
  const inductance =
    positive((vin - vout) * dutyCycle, '电感伏秒') / positive(deltaIL * fsw, '电感分母')

  // 电感峰值电流
  const iLPeak = iout + deltaIL / 2

  // 电感有效值电流 (近似)
  const iLrms = Math.sqrt(
    positive(iout * iout, '输出电流平方') +
      positive(positive(deltaIL * deltaIL, '纹波电流平方') / 12, '纹波均方项')
  )

  // 输出电容 Cout = ΔIL / (8 × fsw × ΔVout)
  const cout = deltaIL / positive(8 * fsw * deltaVout, '输出电容分母')

  // 输入电容 Cin = Iout × D × (1-D) / (fsw × ΔVin)
  const cin =
    positive(
      positive(iout * dutyCycle, '输入电容电流') * positive(1 - dutyCycle, '关断比例'),
      '输入电容分子'
    ) / positive(fsw * deltaVin, '输入电容分母')

  // 反馈电阻 (假设 Rfbb = 10kΩ)
  const rfbb = positive(referenceRb, '参考下端电阻')
  const rfbt = rfbb * (vout / vref - 1)

  // 估算功耗 (假设效率 85%)
  const efficiency = 0.85
  const powerOut = positive(vout * iout, '输出功率')
  const powerDissipation = (powerOut * (1 - efficiency)) / efficiency

  const result = {
    dutyCycle,
    deltaIL,
    inductance,
    iLPeak,
    iLrms,
    cin,
    cout,
    rfbt,
    rfbb,
    powerDissipation
  }
  assertNumbers(result, vref === vout ? ['rfbt'] : [])
  if (!(dutyCycle < 1))
    throw new ElectricalCalculationError(
      'duty-cycle-cannot-be-represented',
      '计算结果不可表示：占空比'
    )
  return result
}
