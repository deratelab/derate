/**
 * BOOST 升压转换器计算器
 *
 * 原理: Vout = Vin / (1 - D)  (D = 占空比)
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

/** Boost 计算输入参数 */
export interface BoostInput {
  vinMin: number // 最小输入电压 (V)
  vinMax: number // 最大输入电压 (V)
  vout: number // 输出电压 (V)
  iout: number // 输出电流 (A)
  fsw: number // 开关频率 (Hz)
  deltaIl: number // 电感电流纹波比率 (0.2~0.4，默认 0.3)
  deltaVout: number // 输出电压纹波 (V)
  vref: number // 反馈参考电压 (V)
}

/** Boost 计算结果 */
export interface BoostResult {
  dutyCycleMax: number // 最大占空比 (VinMin)
  dutyCycleMin: number // 最小占空比 (VinMax)
  inductance: number // 电感值 (H)
  iLPeak: number // 电感峰值电流 (A)
  iLrms: number // 电感 RMS 电流 (A)
  cin: number // 输入电容 (F)
  cout: number // 输出电容 (F)
  rfbt: number // 上端反馈电阻 (Ω)
  rfbb: number // 下端反馈电阻 (Ω)
  powerDissipation: number // 估算功耗 (W)
}

/** 默认 Boost 参数 */
export function defaultBoostInput(): BoostInput {
  return {
    vinMin: 3.3,
    vinMax: 5,
    vout: 12,
    iout: 1,
    fsw: 500e3,
    deltaIl: 0.3,
    deltaVout: 0.12, // 1% of 12V
    vref: 0.6
  }
}

/** Boost 计算 */
export function calculateBoost(input: BoostInput, referenceRb = 10e3): BoostResult {
  const { vinMin, vinMax, vout, iout, fsw, deltaIl, deltaVout, vref } = input

  assertNumbers({
    最小输入电压: vinMin,
    最大输入电压: vinMax,
    输出电压: vout,
    输出电流: iout,
    开关频率: fsw,
    纹波比率: deltaIl,
    输出纹波: deltaVout,
    反馈参考电压: vref
  })
  if (!(vinMin <= vinMax && vinMax < vout))
    throw new Error('输入电压必须满足 0 < VinMin ≤ VinMax < Vout')
  if (!(vref <= vout)) throw new Error('反馈参考电压不得大于输出电压')
  if (!(deltaIl < 2)) throw new Error('纹波比率必须小于 2')

  // 占空比 D = 1 - Vin/Vout
  const dutyCycleMax = 1 - vinMin / vout
  const dutyCycleMin = 1 - vinMax / vout

  // 输入平均电流 (最坏情况 VinMin)
  const iinAvg = positive(vout * iout, '输出功率') / positive(vinMin * 0.85, '输入电流分母') // 效率 85%

  // 电感电流纹波
  const deltaIlAbs = positive(iinAvg * deltaIl, '电感纹波电流')

  // 电感 L = Vin × D / (ΔIL × fsw)
  const inductance =
    positive(vinMin * dutyCycleMax, '电感伏秒') / positive(deltaIlAbs * fsw, '电感分母')

  positive(inductance, '电感值')
  // ΔIL/Iavg 随 Vin²(1−Vin/Vout) 变化，区间内极大值在 2Vout/3。
  const points = [vinMin, vinMax]
  const criticalVin = 2 * (vout / 3)
  if (criticalVin > vinMin && criticalVin < vinMax) points.push(criticalVin)
  for (const vin of points) {
    const average = positive((vout * iout) / positive(vin * 0.85, '输入电流分母'), '平均电感电流')
    const ripple = positive(
      (vin * (1 - vin / vout)) / positive(inductance * fsw, '纹波分母'),
      '电感纹波'
    )
    if (!(ripple / average < 2)) throw new Error('整个输入电压范围无法保持 CCM，请调整参数')
  }

  // 峰值电流
  const iLPeak = iinAvg + deltaIlAbs / 2

  // RMS 电流
  const iLrms = Math.sqrt(
    positive(iinAvg * iinAvg, '输入电流平方') +
      positive(positive(deltaIlAbs * deltaIlAbs, '纹波电流平方') / 12, '纹波均方项')
  )

  // 输出电容 Cout = (Iout × D_max) / (fsw × ΔVout)
  const cout =
    positive(iout * dutyCycleMax, '输出电容电流') / positive(fsw * deltaVout, '输出电容分母')

  // 输入电容 (经验值: 约为输出电容的 2 倍)
  const cin = cout * 2

  // 反馈电阻
  const rfbb = positive(referenceRb, '参考下端电阻')
  const rfbt = rfbb * (vout / vref - 1)

  // 功耗估算
  const powerOut = vout * iout
  const powerDissipation = (powerOut * 0.15) / 0.85

  const result = {
    dutyCycleMax,
    dutyCycleMin,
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
  if (!(dutyCycleMax < 1 && dutyCycleMin < 1)) throw new Error('计算结果不可表示：占空比')
  return result
}

/** 格式化 Boost 结果 */
export function formatBoostResult(r: BoostResult, precise = false): CalcResultGroup[] {
  const current = precise ? (value: number) => formatValue(value, 'A') : formatCurrent
  const power = precise ? (value: number) => formatValue(value, 'W') : formatPower
  return checkedGroups(
    [
      {
        title: '工作状态',
        items: [
          { label: '最大占空比 (Vin=min)', value: formatPercent(r.dutyCycleMax), unit: '' },
          { label: '最小占空比 (Vin=max)', value: formatPercent(r.dutyCycleMin), unit: '' },
          { label: '电感峰值电流', value: current(r.iLPeak), unit: '' },
          { label: '电感 RMS 电流', value: current(r.iLrms), unit: '' },
          { label: '估算功耗', value: power(r.powerDissipation), unit: '' }
        ]
      },
      {
        title: '电感计算参考',
        items: [
          { label: '参考电感值', value: formatInductance(r.inductance), unit: '' },
          { label: '峰值电流余量参考', value: current(r.iLPeak * 1.3), unit: '' }
        ]
      },
      {
        title: '电容计算参考',
        items: [
          { label: '输出电容', value: formatCapacitance(r.cout), unit: '' },
          {
            label: '输入电容 (经验参考)',
            value: formatCapacitance(r.cin),
            unit: '',
            description: '沿用 2×Cout 经验值，不是公式下限'
          }
        ]
      },
      {
        title: '反馈网络',
        items: [
          { label: '上端电阻 Rfbt', value: formatResistance(r.rfbt), unit: '' },
          { label: '下端电阻 Rfbb', value: formatResistance(r.rfbb), unit: '' }
        ]
      }
    ],
    r.rfbt === 0 ? ['上端电阻 Rfbt'] : []
  )
}
