import type { UnitOption } from '@/components/tool/CalcInputPanel.vue'
import { numericItem } from '@/utils/calculator/selection-display'

export type ConverterPartKey = 'l' | 'cin' | 'cout' | 'rt' | 'rb'
export type PowerPartKey = Extract<ConverterPartKey, 'l' | 'cin' | 'cout'>

const resistance = [
  { label: 'Ω', scale: 1 },
  { label: 'kΩ', scale: 1e3 },
  { label: 'MΩ', scale: 1e6 }
]
const capacitance = [
  { label: 'nF', scale: 1e-9 },
  { label: 'μF', scale: 1e-6 },
  { label: 'mF', scale: 1e-3 }
]

export const converterParts: Record<
  ConverterPartKey,
  { label: string; field: string; unit: string; units: UnitOption[] }
> = {
  l: {
    label: '电感 L',
    field: '工作电感',
    unit: 'H',
    units: [
      { label: 'μH', scale: 1e-6 },
      { label: 'mH', scale: 1e-3 },
      { label: 'H', scale: 1 }
    ]
  },
  cin: { label: '输入电容 Cin', field: '合成容量', unit: 'F', units: capacitance },
  cout: { label: '输出电容 Cout', field: '合成容量', unit: 'F', units: capacitance },
  rt: { label: '反馈上端电阻 Rt', field: 'Rt 阻值', unit: 'Ω', units: resistance },
  rb: { label: '反馈下端电阻 Rb', field: 'Rb 阻值', unit: 'Ω', units: resistance }
}

export function readout(value: number, unit: string, precision = 3): string {
  return numericItem('', value, unit, precision)
    .value.toString()
    .replace(/(\.\d*?[1-9])0+(?= )|\.0+(?= )/g, '$1')
    .replace(' u', ' μ')
}

export function isPowerPart(key: ConverterPartKey): key is PowerPartKey {
  return key === 'l' || key === 'cin' || key === 'cout'
}
