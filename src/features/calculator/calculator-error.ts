import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { FiniteNumberError } from '@/shared/numbers'
import { ElectricalCalculationError, type ElectricalErrorCode } from '@/domain/electrical'

const errorKeys: Record<
  Exclude<ElectricalErrorCode, 'unknown-standard-value-series'>,
  PlainLocaleMessageKey
> = {
  'ambient-temperature-and-maximum-junction-temperature-must-be-finite':
    'calculator.ambient-temperature-and-maximum-junction-temperature-must-be-finite',
  'boost-voltage-feedback-or-reference-ripple-ratio-is-outside-its':
    'calculator.boost-voltage-feedback-or-reference-ripple-ratio-is-outside-its',
  'buck-voltage-feedback-or-reference-ripple-ratio-is-outside-its':
    'calculator.buck-voltage-feedback-or-reference-ripple-ratio-is-outside-its',
  'calculated-adjustable-output-voltage-must-be-below-vin':
    'calculator.calculated-adjustable-output-voltage-must-be-below-vin',
  'ccm-cannot-be-maintained-across-the-input-range-adjust-the':
    'calculator.ccm-cannot-be-maintained-across-the-input-range-adjust-the',
  'divider-resistor-pair-cannot-be-represented':
    'calculator.divider-resistor-pair-cannot-be-represented',
  'duty-cycle-cannot-be-represented': 'calculator.duty-cycle-cannot-be-represented',
  'esr-must-be-finite-and-nonnegative': 'calculator.esr-must-be-finite-and-nonnegative',
  'estimated-junction-temperature-cannot-be-represented':
    'calculator.estimated-junction-temperature-cannot-be-represented',
  'feedback-reference-voltage-cannot-exceed-output-voltage':
    'calculator.feedback-reference-voltage-cannot-exceed-output-voltage',
  'feedback-reference-voltage-cannot-exceed-output-voltage-0-vref-vout':
    'calculator.feedback-reference-voltage-cannot-exceed-output-voltage-0-vref-vout',
  'feedback-reference-voltage-cannot-exceed-target-output-voltage':
    'calculator.feedback-reference-voltage-cannot-exceed-target-output-voltage',
  'feedback-reference-voltage-vfb-cannot-exceed-target-output-voltage':
    'calculator.feedback-reference-voltage-vfb-cannot-exceed-target-output-voltage',
  'feedback-voltage-increment-cannot-be-represented':
    'calculator.feedback-voltage-increment-cannot-be-represented',
  'input-and-output-voltages-do-not-match-this-topology':
    'calculator.input-and-output-voltages-do-not-match-this-topology',
  'input-voltages-must-satisfy-0-vinmin-vinmax-vout':
    'calculator.input-voltages-must-satisfy-0-vinmin-vinmax-vout',
  'invalid-capacitance-basis': 'calculator.invalid-capacitance-basis',
  'load-voltage-drop-vf-must-be-below-vsupply':
    'calculator.load-voltage-drop-vf-must-be-below-vsupply',
  'maximum-junction-temperature-tj-max-must-exceed-ambient-temperature-ta':
    'calculator.maximum-junction-temperature-tj-max-must-exceed-ambient-temperature-ta',
  'output-voltage-must-be-lower-than-input-voltage-0-vout':
    'calculator.output-voltage-must-be-lower-than-input-voltage-0-vout',
  'parallel-part-count-must-be-a-positive-safe-integer':
    'calculator.parallel-part-count-must-be-a-positive-safe-integer',
  'peak-to-peak-ripple-divided-by-average-current-must-be':
    'calculator.peak-to-peak-ripple-divided-by-average-current-must-be',
  'power-derating-factor-must-be-finite-and-at-least-1':
    'calculator.power-derating-factor-must-be-finite-and-at-least-1',
  'required-derated-power-cannot-be-represented':
    'calculator.required-derated-power-cannot-be-represented',
  'resistor-power-must-be-finite-and-nonnegative':
    'calculator.resistor-power-must-be-finite-and-nonnegative',
  'ripple-ratio-must-be-less-than-2': 'calculator.ripple-ratio-must-be-less-than-2',
  'standard-value-rounding-result-cannot-be-represented':
    'calculator.standard-value-rounding-result-cannot-be-represented',
  'target-deviation-cannot-be-represented': 'calculator.target-deviation-cannot-be-represented',
  'target-output-voltage-cannot-exceed-input-voltage':
    'calculator.target-output-voltage-cannot-exceed-input-voltage',
  'target-output-voltage-must-be-below-input-voltage-0-vout':
    'calculator.target-output-voltage-must-be-below-input-voltage-0-vout',
  'target-output-voltage-strictly-below-input':
    'calculator.target-output-voltage-strictly-below-input',
  'this-operating-point-is-outside-ccm-adjust-the-inputs':
    'calculator.this-operating-point-is-outside-ccm-adjust-the-inputs',
  'unknown-class-d-filter-connection': 'calculator.unknown-class-d-filter-connection',
  'unknown-lc-calculation-mode': 'calculator.unknown-lc-calculation-mode',
  'unknown-ldo-output-mode': 'calculator.unknown-ldo-output-mode',
  'unknown-ripple-topology': 'calculator.unknown-ripple-topology',
  'unloaded-ringing-frequency-must-exceed-loaded-ringing-frequency':
    'calculator.unloaded-ringing-frequency-must-exceed-loaded-ringing-frequency',
  'voltages-must-satisfy-0-vdc-vpeak': 'calculator.voltages-must-satisfy-0-vdc-vpeak'
}
export function calculatorError(error: unknown): string {
  if (error instanceof FiniteNumberError) return t('calculator.numeric-result-not-representable')
  if (!(error instanceof ElectricalCalculationError))
    return error instanceof Error ? error.message : String(error)
  if (error.code === 'unknown-standard-value-series')
    return t('calculator.unknown-standard-value-series', { series: error.details?.series ?? '' })
  return t(errorKeys[error.code])
}
