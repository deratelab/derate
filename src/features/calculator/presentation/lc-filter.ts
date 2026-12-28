import { t } from '@/composables/useLocale'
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
      title: t('calculator.filter-parameters'),
      items: [
        {
          label: t('calculator.lc-characteristic-frequency-f0'),
          value: formatFreq(r.fc),
          unit: ''
        },
        {
          label: t('calculator.inductance'),
          highlight: true,
          value: formatInductance(r.l),
          unit: ''
        },
        {
          label: t('calculator.capacitance'),
          highlight: true,
          value: formatCapacitance(r.c),
          unit: ''
        },
        { label: t('calculator.characteristic-impedance'), value: formatResistance(r.z0), unit: '' }
      ]
    },
    {
      title: t('calculator.design-reference'),
      items: [
        {
          label: t('calculator.period-t-1-f0'),
          value: `${positive(positive(1 / r.fc, t('calculator.period-t-1-f0')) * 1e6, t('calculator.period-t-1-f0')).toFixed(2)}`,
          unit: 'μs'
        },
        {
          label: t('calculator.angular-frequency-0'),
          value: `${(positive(2 * Math.PI * r.fc, t('calculator.angular-frequency-0')) / 1e3).toFixed(2)}`,
          unit: 'k rad/s'
        }
      ]
    }
  ])
}
