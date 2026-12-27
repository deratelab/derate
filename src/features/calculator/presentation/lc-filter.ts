import { positive } from '@/shared/numbers'
import {
  checkedGroups,
  type CalcResultGroup,
  formatFreq,
  formatInductance,
  formatCapacitance,
  formatResistance
} from './common'
import { type LcInput, type LcResult } from '@/domain/electrical'

export {
  type LcMode,
  type LcInput,
  type LcResult,
  LC_READOUT_FREQUENCY,
  type LcResponse,
  calculateLc,
  calculateLcResponse,
  lcGainDb
} from '@/domain/electrical'

/** 默认 LC 参数 */
export function defaultLcInput(): LcInput {
  return {
    mode: 'calc-fc',
    fc: 100e3,
    l: 10e-6,
    c: 100e-9,
    z: 50
  }
}

export function formatLcResponseFrequency(frequency: number): string {
  return frequency < 0.1 || frequency >= 1e9
    ? `${frequency.toExponential(2)} Hz`
    : formatFreq(frequency)
}

/** 格式化 LC 结果 */
export function formatLcResult(r: LcResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: '滤波器参数',
      items: [
        { label: 'LC 特征频率 f₀', value: formatFreq(r.fc), unit: '' },
        { label: '电感值', highlight: true, value: formatInductance(r.l), unit: '' },
        { label: '电容值', highlight: true, value: formatCapacitance(r.c), unit: '' },
        { label: '特性阻抗', value: formatResistance(r.z0), unit: '' }
      ]
    },
    {
      title: '设计参考',
      items: [
        {
          label: '周期 T = 1/f₀',
          value: `${positive(positive(1 / r.fc, '周期') * 1e6, '显示周期').toFixed(2)}`,
          unit: 'μs'
        },
        {
          label: '角频率 ω₀',
          value: `${(positive(2 * Math.PI * r.fc, '角频率') / 1e3).toFixed(2)}`,
          unit: 'k rad/s'
        }
      ]
    }
  ])
}
