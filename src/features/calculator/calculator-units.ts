import type { UnitOption } from './calculator-input-types'

export const frequencyUnits: UnitOption[] = [
  { label: 'Hz', scale: 1 },
  { label: 'kHz', scale: 1e3 },
  { label: 'MHz', scale: 1e6 }
]
export const inductanceUnits: UnitOption[] = [
  { label: 'nH', scale: 1e-9 },
  { label: 'μH', scale: 1e-6 },
  { label: 'mH', scale: 1e-3 },
  { label: 'H', scale: 1 }
]
export const capacitanceUnits: UnitOption[] = [
  { label: 'pF', scale: 1e-12 },
  { label: 'nF', scale: 1e-9 },
  { label: 'μF', scale: 1e-6 },
  { label: 'mF', scale: 1e-3 }
]
export const resistanceUnits: UnitOption[] = [
  { label: 'mΩ', scale: 1e-3 },
  { label: 'Ω', scale: 1 },
  { label: 'kΩ', scale: 1e3 },
  { label: 'MΩ', scale: 1e6 }
]
export const currentUnits: UnitOption[] = [
  { label: 'mA', scale: 1e-3 },
  { label: 'A', scale: 1 }
]
export const voltageUnits: UnitOption[] = [
  { label: 'mV', scale: 1e-3 },
  { label: 'V', scale: 1 }
]
