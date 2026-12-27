import { t } from '@/composables/useLocale'
import type { UnitOption } from './calculator-input-types'
import { numericItem } from '@/features/calculator/presentation/selection-display'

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
    get label() {
      return t('calculator.inductor-l')
    },
    get field() {
      return t('calculator.operating-inductance')
    },
    unit: 'H',
    units: [
      { label: 'μH', scale: 1e-6 },
      { label: 'mH', scale: 1e-3 },
      { label: 'H', scale: 1 }
    ]
  },
  cin: {
    get label() {
      return t('calculator.input-capacitor-cin')
    },
    get field() {
      return t('calculator.combined-capacitance')
    },
    unit: 'F',
    units: capacitance
  },
  cout: {
    get label() {
      return t('calculator.output-capacitor-cout')
    },
    get field() {
      return t('calculator.combined-capacitance')
    },
    unit: 'F',
    units: capacitance
  },
  rt: {
    get label() {
      return t('calculator.upper-feedback-resistor-rt')
    },
    get field() {
      return t('calculator.rt-resistance')
    },
    unit: 'Ω',
    units: resistance
  },
  rb: {
    get label() {
      return t('calculator.lower-feedback-resistor-rb')
    },
    get field() {
      return t('calculator.rb-resistance')
    },
    unit: 'Ω',
    units: resistance
  }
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
