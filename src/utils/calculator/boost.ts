import { checkedGroups, type CalcResultGroup, formatCurrent, formatPercent, formatInductance, formatCapacitance, formatResistance, formatPower, formatValue } from './common'
import { type BoostInput, type BoostResult } from '@/domain/electrical'

export { type BoostInput, type BoostResult, calculateBoost } from '@/domain/electrical'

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
