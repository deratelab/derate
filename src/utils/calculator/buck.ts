import { checkedGroups, type CalcResultGroup, formatCurrent, formatPercent, formatInductance, formatCapacitance, formatResistance, formatPower, formatValue } from './common'
import { type BuckInput, type BuckResult } from '@/domain/electrical'

export { type BuckInput, type BuckResult, calculateBuck } from '@/domain/electrical'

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
