import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import type { RuleCategory as PartCategory } from '@/domain/part-number'
import {
  understandBusinessForm,
  type BusinessFormInput
} from '@/features/materials/part-number/input-understanding'
import { INDUCTOR_PACKAGE_OPTIONS, type SpecFormState } from './spec-form-state'
import { isQuantityField, preferredSpecUnit, projectSpecQuantity } from './spec-form-quantity'

export function specFieldErrorKey(
  category: PartCategory,
  key: keyof SpecFormState
): PlainLocaleMessageKey {
  if (key === 'resistance') return 'materials.diagnostic-invalid-resistance'
  if (key === 'capacitance') return 'materials.diagnostic-invalid-capacitance'
  if (key === 'inductance') return 'materials.diagnostic-invalid-inductance'
  if (key === 'voltage') return 'materials.diagnostic-invalid-voltage'
  if (key === 'power') return 'materials.diagnostic-invalid-power'
  if (key === 'current') return 'materials.diagnostic-invalid-current'
  if (key === 'dcr') return 'materials.diagnostic-invalid-dcr'
  if (key === 'pkg' && category === 'inductor')
    return 'materials.diagnostic-invalid-inductor-package'
  return 'materials.diagnostic-invalid-field'
}

export function normalizedSpecFormInput(
  category: PartCategory,
  form: SpecFormState
): BusinessFormInput {
  const value = (key: keyof SpecFormState) =>
    isQuantityField(key)
      ? (projectSpecQuantity(key, form[key], preferredSpecUnit(form, key))?.value ?? form[key])
      : form[key]
  const common = { package: form.pkg, tolerance: form.tolerance, raw: '' }
  if (category === 'resistor')
    return {
      category,
      fields: {
        ...common,
        resistance: value('resistance'),
        power: value('power'),
        voltage: value('voltage'),
        series: form.series as '' | 'GR' | 'AG'
      }
    }
  if (category === 'mlcc')
    return {
      category,
      fields: {
        ...common,
        capacitance: value('capacitance'),
        voltage: value('voltage'),
        dielectric: form.dielectric
      }
    }
  return {
    category,
    fields: {
      ...common,
      inductance: value('inductance'),
      dcr: value('dcr'),
      current: value('current')
    }
  }
}
export function validateSpecForm(category: PartCategory, form: SpecFormState) {
  const input = normalizedSpecFormInput(category, form)
  const fields = new Set<keyof SpecFormState>()
  const primary =
    category === 'resistor' ? 'resistance' : category === 'mlcc' ? 'capacitance' : 'inductance'
  for (const key of Object.keys(input.fields)) {
    if (isQuantityField(key) && !projectSpecQuantity(key, form[key], preferredSpecUnit(form, key)))
      fields.add(key)
  }
  for (const [key, value] of Object.entries(input.fields)) {
    if (value.length > 16384) fields.add(key === 'package' ? 'pkg' : (key as keyof SpecFormState))
  }
  if (fields.size) return { input, fields, missing: false }
  if (!Object.values(input.fields).some((value) => value.trim()))
    return { input, fields, missing: true }
  const coreMissing = !form[primary].trim()
  const probeInput: BusinessFormInput = coreMissing
    ? ({
        category,
        fields: {
          ...input.fields,
          [primary]: category === 'resistor' ? '10kΩ' : category === 'mlcc' ? '100nF' : '10μH'
        }
      } as BusinessFormInput)
    : input
  const understood = understandBusinessForm(probeInput)
  for (const error of understood.requestErrors) {
    if (error.field === 'value') {
      if (!coreMissing) fields.add(primary)
    } else if (error.field === 'package') {
      // Existing inductor presets can be ambiguous metric/EIA codes. Preserve the entered
      // code and its downstream request-error/blocked outcome instead of inventing a
      // footprint, removing the constraint, or preventing the existing review flow.
      const legacyPreset =
        category === 'inductor' &&
        error.code === 'INVALID_FORM_FIELD' &&
        (INDUCTOR_PACKAGE_OPTIONS as readonly string[]).includes(form.pkg.trim())
      if (!legacyPreset) fields.add('pkg')
    } else if (error.field.toLowerCase().includes('current')) fields.add('current')
    else if (Object.prototype.hasOwnProperty.call(form, error.field))
      fields.add(error.field as keyof SpecFormState)
    else if (!coreMissing) fields.add(primary)
  }
  return { input, fields, missing: (coreMissing || !understood.request) && !fields.size }
}
