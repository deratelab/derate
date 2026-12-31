import { consumeCurrentLabel, normalizeQueryTokens } from '@/domain/part-number'
import { normalizeSpecAtomWidth, parsePower } from '@/shared/units'
import type { SpecFormState } from './spec-form-state'

export const QUANTITY_UNITS = {
  resistance: ['mΩ', 'Ω', 'kΩ', 'MΩ'],
  capacitance: ['pF', 'nF', 'μF', 'mF', 'F'],
  inductance: ['nH', 'μH', 'mH', 'H'],
  voltage: ['V', 'kV'],
  current: ['mA', 'A'],
  power: ['mW', 'W'],
  dcr: ['mΩ', 'Ω']
} as const
export type QuantityField = keyof typeof QUANTITY_UNITS
const defaults: Record<QuantityField, string> = {
  resistance: 'Ω',
  capacitance: 'nF',
  inductance: 'μH',
  voltage: 'V',
  current: 'A',
  power: 'W',
  dcr: 'mΩ'
}
// The reactive form object lives for the session; preferences are never serialized.
const preferredUnits = new WeakMap<SpecFormState, Partial<Record<QuantityField, string>>>()
export function preferredSpecUnit(form: SpecFormState, field: QuantityField): string {
  return preferredUnits.get(form)?.[field] ?? defaults[field]
}
export function chooseSpecUnit(form: SpecFormState, field: QuantityField, unit: string): void {
  if (!(QUANTITY_UNITS[field] as readonly string[]).includes(unit)) return
  const prefs = preferredUnits.get(form) ?? {}
  prefs[field] = unit
  preferredUnits.set(form, prefs)
}
export interface QuantityProjection {
  readonly magnitude: string
  readonly unit: string
  readonly value: string
  readonly composite?: boolean
}
const numeric = /^(?:\d+(?:\.\d+)?|\.\d+)$/
const numericScale: Record<string, number> = {
  mΩ: 1e-3,
  Ω: 1,
  kΩ: 1e3,
  MΩ: 1e6,
  pF: 1e-12,
  nF: 1e-9,
  μF: 1e-6,
  mF: 1e-3,
  F: 1,
  nH: 1e-9,
  μH: 1e-6,
  mH: 1e-3,
  H: 1,
  V: 1,
  kV: 1e3,
  mA: 1e-3,
  A: 1,
  mW: 1e-3,
  W: 1
}

/** Only a named structured field is interpreted using its visible unit. */
export function projectSpecQuantity(
  field: QuantityField,
  text: string,
  unit = defaults[field]
): QuantityProjection | null {
  const raw = (normalizeSpecAtomWidth(text) ?? text).trim()
  if (!(QUANTITY_UNITS[field] as readonly string[]).includes(unit)) return null
  if (!raw) return { magnitude: '', unit, value: '' }
  const pack = (magnitude: string, target: string): QuantityProjection | null => {
    const scaled = Number(magnitude) * numericScale[target]
    if (
      !numeric.test(magnitude) ||
      !Number.isFinite(scaled) ||
      (field !== 'resistance' && scaled <= 0) ||
      (scaled === 0 && /[1-9]/.test(magnitude))
    )
      return null
    magnitude = magnitude.startsWith('.') ? '0' + magnitude : magnitude
    return { magnitude, unit: target, value: magnitude + target }
  }
  if (numeric.test(raw)) return pack(raw, unit)
  if (field === 'resistance') {
    const rkm = /^(\d+)([RrKkMm])(\d+)$/.exec(raw)
    if (rkm) {
      const target =
        rkm[2] === 'm' ? 'mΩ' : rkm[2] === 'M' ? 'MΩ' : rkm[2].toLowerCase() === 'k' ? 'kΩ' : 'Ω'
      return pack(rkm[1] + '.' + rkm[3], target)
    }
    const rlead = /^[Rr](\d{1,3})$/.exec(raw)
    if (rlead) return pack('0.' + rlead[1], 'Ω')
  }
  if (field === 'power') {
    const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?:\s*([Ww]))?$/.exec(raw)
    if (fraction && (fraction[3] || unit === 'W')) {
      const magnitude = fraction[1] + '/' + fraction[2]
      const value = magnitude + 'W'
      return parsePower(value) > 0 ? { magnitude, unit: 'W', value } : null
    }
  }
  const m = /^((?:\d+(?:\.\d+)?|\.\d+))\s*([^\d\s]+)$/.exec(raw)
  if (m) {
    const suffix = m[2].replace(/µ|u/g, 'μ')
    let canonical = suffix
    if (field === 'resistance' || field === 'dcr') {
      const ohm = /^(m|M|k|K)?(?:[Ωω]|[Rr]|ohm)$/i.exec(suffix)
      if (ohm) {
        const prefix = ohm[1] ?? ''
        canonical = (prefix === 'K' ? 'k' : prefix) + 'Ω'
      } else if (/^[kKMm]$/.test(suffix)) {
        canonical = (suffix === 'M' ? 'M' : suffix === 'm' ? 'm' : 'k') + 'Ω'
      }
    } else if (field === 'voltage') {
      const voltage = /^(k?)[Vv](?:DC)?$/i.exec(suffix)
      canonical = voltage ? (voltage[1] ? 'kV' : 'V') : suffix
    } else {
      const final = suffix.slice(-1).toUpperCase()
      const rawPrefix = suffix.slice(0, -1)
      const prefix =
        rawPrefix === 'P'
          ? 'p'
          : rawPrefix === 'N'
            ? 'n'
            : rawPrefix === 'U' || rawPrefix === 'u' || rawPrefix === 'µ'
              ? 'μ'
              : rawPrefix
      canonical = prefix + final
    }
    if ((QUANTITY_UNITS[field] as readonly string[]).includes(canonical))
      return pack(m[1], canonical)
  }
  // Calculator handoff and existing form support independent labelled currents (ASCII & Chinese).
  if (field === 'current' && /[a-z\u4e00-\u9fff]/i.test(raw) && !/\d\s*MA\b/.test(raw)) {
    const tokens = normalizeQueryTokens(raw)
    let valid = tokens.length > 0
    let count = 0
    for (let i = 0; i < tokens.length; ) {
      const span = consumeCurrentLabel(
        tokens,
        i,
        () => {
          count++
        },
        () => {
          valid = false
        }
      )
      if (!span) {
        valid = false
        break
      }
      i += span
    }
    if (valid && count > 0) return { magnitude: raw, unit, value: raw, composite: true }
  }
  return null
}
export function isQuantityField(field: string): field is QuantityField {
  return Object.prototype.hasOwnProperty.call(QUANTITY_UNITS, field)
}
