/**
 * BUCK 降压转换器计算器
 *
 * 原理: Vout = D × Vin (D = 占空比)
 * 连续导通模式 (CCM) 下的参数计算
 */

import {
  positive,
  assertNumbers,
  checkedGroups,
  CalcResultGroup,
  formatCurrent,
  formatPercent,
  formatInductance,
  formatCapacitance,
  formatResistance,
  formatPower,
  formatValue
} from './common'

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

/** 默认 Buck 参数 */
export function defaultBucketInput(): BuckInput {
  return {
    vin: 12,
    vout: 3.3,
    iout: 2,
    fsw: 500e3,
    deltaIl: 0.3,
    deltaVout: 0.033, // 1% of 3.3V
    deltaVin: 0.06, // 0.5% of 12V
    vref: 0.6
  }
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
  if (!(vout < vin)) throw new Error('输出电压必须小于输入电压（0< Vout < Vin）')
  if (!(vref <= vout)) throw new Error('反馈参考电压不得大于输出电压（0< Vref ≤ Vout）')
  if (!(deltaIl < 2)) throw new Error('纹波比率必须小于 2（峰峰值/平均值比，临界为 2）')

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
  if (!(dutyCycle < 1)) throw new Error('计算结果不可表示：占空比')
  return result
}

/** 格式化 Buck 结果为展示用字符串组 */
export function formatBuckResult(r: BuckResult, precise = false): CalcResultGroup[] {
  const current = precise ? (value: number) => formatValue(value, 'A') : formatCurrent
  const power = precise ? (value: number) => formatValue(value, 'W') : formatPower
  return checkedGroups(
    [
      {
        title: '工作状态',
        items: [
          { label: '占空比', value: formatPercent(r.dutyCycle), unit: '' },
          { label: '电感纹波电流', value: current(r.deltaIL), unit: '' },
          { label: '电感峰值电流', value: current(r.iLPeak), unit: '' },
          { label: '电感 RMS 电流', value: current(r.iLrms), unit: '' },
          { label: '估算功耗', value: power(r.powerDissipation), unit: '' }
        ]
      },
      {
        title: '电感计算参考',
        items: [
          {
            label: '参考电感值',
            value: formatInductance(r.inductance),
            unit: '',
            description: '当前条件的计算参考；仍需核对芯片允许范围'
          },
          {
            label: '峰值电流余量参考',
            value: current(r.iLPeak * 1.3),
            unit: '',
            description: '留 30% 余量'
          }
        ]
      },
      {
        title: '电容计算参考',
        items: [
          {
            label: '输出电容',
            value: formatCapacitance(r.cout),
            unit: '',
            description: '需满足 ESR 要求'
          },
          {
            label: '输入电容',
            value: formatCapacitance(r.cin),
            unit: '',
            description: '靠近 IC 引脚放置'
          }
        ]
      },
      {
        title: '反馈网络',
        items: [
          {
            label: '上端电阻 Rfbt',
            value: formatResistance(r.rfbt),
            unit: '',
            description: '接 Vout'
          },
          { label: '下端电阻 Rfbb', value: formatResistance(r.rfbb), unit: '', description: '接地' }
        ]
      }
    ],
    r.rfbt === 0 ? ['上端电阻 Rfbt'] : []
  )
}
