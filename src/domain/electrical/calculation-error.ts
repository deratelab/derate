export type ElectricalErrorCode =
  | 'ambient-temperature-and-maximum-junction-temperature-must-be-finite'
  | 'boost-voltage-feedback-or-reference-ripple-ratio-is-outside-its'
  | 'buck-voltage-feedback-or-reference-ripple-ratio-is-outside-its'
  | 'calculated-adjustable-output-voltage-must-be-below-vin'
  | 'ccm-cannot-be-maintained-across-the-input-range-adjust-the'
  | 'divider-resistor-pair-cannot-be-represented'
  | 'duty-cycle-cannot-be-represented'
  | 'esr-must-be-finite-and-nonnegative'
  | 'estimated-junction-temperature-cannot-be-represented'
  | 'feedback-reference-voltage-cannot-exceed-output-voltage'
  | 'feedback-reference-voltage-cannot-exceed-output-voltage-0-vref-vout'
  | 'feedback-reference-voltage-cannot-exceed-target-output-voltage'
  | 'feedback-reference-voltage-vfb-cannot-exceed-target-output-voltage'
  | 'feedback-voltage-increment-cannot-be-represented'
  | 'input-and-output-voltages-do-not-match-this-topology'
  | 'input-voltages-must-satisfy-0-vinmin-vinmax-vout'
  | 'invalid-capacitance-basis'
  | 'load-voltage-drop-vf-must-be-below-vsupply'
  | 'maximum-junction-temperature-tj-max-must-exceed-ambient-temperature-ta'
  | 'output-voltage-must-be-lower-than-input-voltage-0-vout'
  | 'parallel-part-count-must-be-a-positive-safe-integer'
  | 'peak-to-peak-ripple-divided-by-average-current-must-be'
  | 'power-derating-factor-must-be-finite-and-at-least-1'
  | 'required-derated-power-cannot-be-represented'
  | 'resistor-power-must-be-finite-and-nonnegative'
  | 'ripple-ratio-must-be-less-than-2'
  | 'standard-value-rounding-result-cannot-be-represented'
  | 'target-deviation-cannot-be-represented'
  | 'target-output-voltage-cannot-exceed-input-voltage'
  | 'target-output-voltage-must-be-below-input-voltage-0-vout'
  | 'target-output-voltage-strictly-below-input'
  | 'this-operating-point-is-outside-ccm-adjust-the-inputs'
  | 'unknown-class-d-filter-connection'
  | 'unknown-lc-calculation-mode'
  | 'unknown-ldo-output-mode'
  | 'unknown-ripple-topology'
  | 'unknown-standard-value-series'
  | 'unloaded-ringing-frequency-must-exceed-loaded-ringing-frequency'
  | 'voltages-must-satisfy-0-vdc-vpeak'

/** Stable machine-readable cause; original Error.message remains compatible with CLI and callers. */
export class ElectricalCalculationError extends Error {
  constructor(
    readonly code: ElectricalErrorCode,
    message: string,
    readonly details?: { series?: string }
  ) {
    super(message)
  }
}
