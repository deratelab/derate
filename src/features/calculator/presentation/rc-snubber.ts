import { t } from '@/composables/useLocale'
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
  const group: CalcResultGroup = {
    title: t('calculator.selected-component-verification'),
    items: []
  }
  if (selected.rs !== undefined) {
    const deviation = (selected.rs / reference.rs - 1) * 100
    if (!Number.isFinite(deviation))
      throw new Error(t('calculator.snubber-resistance-deviation-invalid'))
    group.items.push({
      label: t('calculator.selected-rs'),
      numericPolicy: selected.rs === 0 ? 'nonnegative' : undefined,
      value: formatResistance(selected.rs),
      unit: '',
      description:
        selected.rs === 0
          ? t('calculator.snubber-zero-no-damping')
          : t('calculator.snubber-resistance-deviation', {
              deviation: String(deviation.toFixed(2))
            })
    })
  }
  if (selected.cs !== undefined) {
    const power = snubberEnergyPower(selected.cs, input.vpeak - input.vdc, input.fsw)
    const displayPower =
      power > 0 && power < 5e-5 ? power.toExponential(3) + ' W' : formatPower(power)
    group.items.push(
      { label: t('calculator.selected-cs'), value: formatCapacitance(selected.cs), unit: '' },
      {
        label: t('calculator.estimated-v-energy-power-for-selected-cs'),
        numericPolicy: input.vpeak === input.vdc ? 'nonnegative' : undefined,
        value: displayPower,
        unit: '',
        description: t('calculator.estimated-from-one-complete-charge-discharge-per-cycle-not-for')
      }
    )
  }
  return group.items.length ? checkedGroups([group]) : []
}

/** 格式化 Snubber 结果 */
export function formatSnubberResult(r: SnubberResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: t('calculator.snubber-parameters'),
      items: [
        {
          label: t('calculator.snubber-capacitor-cs'),
          highlight: true,
          value: formatCapacitance(r.cs),
          unit: '',
          description: t('calculator.high-dv-dt-ceramic-capacitor-c0g-np0')
        },
        {
          label: t('calculator.snubber-resistor-rs'),
          highlight: true,
          value: formatResistance(r.rs),
          unit: ''
        },
        {
          label: t('calculator.estimated-v-energy-power'),
          numericPolicy: r.rsPower === 0 ? 'nonnegative' : undefined,
          value: formatPower(r.rsPower),
          unit: '',
          description: t(
            'calculator.assumes-capacitor-voltage-vpeak-vdc-and-one-complete-charge-discharge'
          )
        }
      ]
    }
  ])
}
