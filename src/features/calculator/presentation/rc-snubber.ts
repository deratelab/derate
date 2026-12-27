/** RC 吸收计算器的默认草稿和展示；纯公式由电气领域提供。 */
import {
  checkedGroups,
  formatCapacitance,
  formatResistance,
  formatPower,
  type CalcResultGroup
} from './common'
import { snubberEnergyPower, type SnubberInput, type SnubberResult } from '@/domain/electrical'

export {
  calculateSnubber,
  estimateSnubberParasiticCapacitance,
  type SnubberInput,
  type SnubberResult
} from '@/domain/electrical'

/** 默认 Snubber 参数 */
export function defaultSnubberInput(): SnubberInput {
  return {
    fr: 50e6, // 50 MHz 振铃
    cp: 200e-12, // 200 pF 寄生电容
    vpeak: 60, // 60V 峰值
    vdc: 24, // 24V 母线
    fsw: 100e3 // 100 kHz 开关频率
  }
}

/** 实选元件与理论参考分开验算。外加 Cs 不替代寄生 Cp，Rs 不参与完整充放电能量估算。 */
export function checkSnubberParts(
  input: SnubberInput,
  reference: SnubberResult,
  selected: { rs?: number; cs?: number }
): CalcResultGroup[] {
  const group: CalcResultGroup = { title: '实选元件验算', items: [] }
  if (selected.rs !== undefined) {
    const deviation = (selected.rs / reference.rs - 1) * 100
    if (!Number.isFinite(deviation)) throw new Error('实选阻值偏差不可表示')
    group.items.push({
      label: '实选 Rs',
      value: formatResistance(selected.rs),
      unit: '',
      description:
        selected.rs === 0
          ? '0 Ω 无阻尼作用，请重新选型'
          : `相对理论阻值偏差 ${deviation.toFixed(2)}%`
    })
  }
  if (selected.cs !== undefined) {
    const power = snubberEnergyPower(selected.cs, input.vpeak - input.vdc, input.fsw)
    const displayPower =
      power > 0 && power < 5e-5 ? power.toExponential(3) + ' W' : formatPower(power)
    group.items.push(
      { label: '实选 Cs', value: formatCapacitance(selected.cs), unit: '' },
      {
        label: '实选 Cs 的 ΔV 能量功率估算',
        value: displayPower,
        unit: '',
        description: '按每周期一次完整充放电估算，不用于额定功率选型'
      }
    )
  }
  const zero = selected.rs === 0 ? ['实选 Rs'] : []
  if (input.vpeak === input.vdc) zero.push('实选 Cs 的 ΔV 能量功率估算')
  return group.items.length ? checkedGroups([group], zero) : []
}

/** 格式化 Snubber 结果 */
export function formatSnubberResult(r: SnubberResult): CalcResultGroup[] {
  return checkedGroups(
    [
      {
        title: '吸收电路参数',
        items: [
          {
            label: '吸收电容 Cs',
            highlight: true,
            value: formatCapacitance(r.cs),
            unit: '',
            description: '高 dv/dt 陶瓷电容 (C0G/NP0)'
          },
          { label: '吸收电阻 Rs', highlight: true, value: formatResistance(r.rs), unit: '' },
          {
            label: 'ΔV 能量功率估算',
            value: formatPower(r.rsPower),
            unit: '',
            description:
              '假设电容跨压为 Vpeak−Vdc，且每周期一次完整充放电；不代表实际总损耗，不用于额定功率选型'
          }
        ]
      }
    ],
    r.rsPower === 0 ? ['ΔV 能量功率估算'] : []
  )
}
