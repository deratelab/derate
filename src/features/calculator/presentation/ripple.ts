import { t } from '@/composables/useLocale'
import { checkedGroups, type CalcResultGroup, formatCurrent } from './common'
import { type RippleInput, type RippleResult } from '@/domain/electrical'

export {
  type Topology,
  type RippleInput,
  type RippleResult,
  calculateRipple
} from '@/domain/electrical'

/** 默认纹波估算参数 */
export function defaultRippleInput(): RippleInput {
  return {
    topology: 'buck',
    vin: 12,
    vout: 3.3,
    iout: 2,
    fsw: 500e3,
    l: 10e-6,
    cout: 22e-6,
    esr: 0.01,
    numCaps: 1
  }
}

/** 格式化纹波估算结果 */
export function formatRippleResult(r: RippleResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: t('calculator.operating-point'),
      items: [
        {
          label: t('calculator.duty-cycle'),
          value: `${(r.dutyCycle * 100).toFixed(1)}`,
          unit: '%'
        },
        {
          label: t('calculator.inductor-ripple-current-il'),
          value: formatCurrent(r.deltaIl),
          unit: ''
        }
      ]
    },
    {
      title: t('calculator.ripple-analysis'),
      items: [
        {
          label: t('calculator.capacitance-contribution'),
          value: `${(r.rippleCap * 1000).toFixed(2)}`,
          unit: 'mV',
          description:
            r.topology === 'boost' ? 'CCM：ΔV = Iout·D/(fsw·Cout)' : 'ΔV = ΔIL/(8·fsw·Cout)'
        },
        {
          label: t('calculator.esr-contribution'),
          numericPolicy: r.rippleEsr === 0 ? 'nonnegative' : undefined,
          value: `${(r.rippleEsr * 1000).toFixed(2)}`,
          unit: 'mV',
          description:
            r.topology === 'boost' ? t('calculator.ripple-esr-peak-formula') : 'ΔV = ΔIL × ESR'
        },
        {
          label: t('calculator.total-ripple-conservative'),
          highlight: true,
          value: `${(r.rippleTotal * 1000).toFixed(2)}`,
          unit: 'mV'
        },
        {
          label: t('calculator.ripple-ratio'),
          value: `${r.rippleTotalPct.toFixed(2)}`,
          unit: '%',
          description:
            r.rippleTotalPct > 2
              ? t('calculator.ripple-high-warning')
              : t('calculator.ripple-ratio-reference')
        }
      ]
    }
  ])
}
