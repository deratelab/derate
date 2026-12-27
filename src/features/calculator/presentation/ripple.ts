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
  return checkedGroups(
    [
      {
        title: '工作点',
        items: [
          { label: '占空比', value: `${(r.dutyCycle * 100).toFixed(1)}`, unit: '%' },
          { label: '电感纹波电流 ΔIL', value: formatCurrent(r.deltaIl), unit: '' }
        ]
      },
      {
        title: '纹波分析',
        items: [
          {
            label: '容值贡献',
            value: `${(r.rippleCap * 1000).toFixed(2)}`,
            unit: 'mV',
            description:
              r.topology === 'boost' ? 'CCM：ΔV = Iout·D/(fsw·Cout)' : 'ΔV = ΔIL/(8·fsw·Cout)'
          },
          {
            label: 'ESR 贡献',
            value: `${(r.rippleEsr * 1000).toFixed(2)}`,
            unit: 'mV',
            description: r.topology === 'boost' ? 'CCM：ΔV = IL峰值 × ESR' : 'ΔV = ΔIL × ESR'
          },
          {
            label: '总纹波 (保守)',
            highlight: true,
            value: `${(r.rippleTotal * 1000).toFixed(2)}`,
            unit: 'mV'
          },
          {
            label: '纹波率',
            value: `${r.rippleTotalPct.toFixed(2)}`,
            unit: '%',
            description:
              r.rippleTotalPct > 2 ? '⚠ 纹波偏大，建议增大输出电容' : '纹波率 ≤ 2%（仅作提示）'
          }
        ]
      }
    ],
    r.rippleEsr === 0 ? ['ESR 贡献'] : []
  )
}
