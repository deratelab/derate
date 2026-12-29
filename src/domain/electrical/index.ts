export {
  calculateSnubber,
  estimateSnubberParasiticCapacitance,
  snubberEnergyPower,
  type SnubberInput,
  type SnubberResult
} from './rc-snubber'
export { type BuckInput, type BuckResult, calculateBuck } from './buck'
export { type BoostInput, type BoostResult, calculateBoost } from './boost'
export {
  type LcMode,
  type LcInput,
  type LcResult,
  LC_READOUT_FREQUENCY,
  type LcResponse,
  calculateLc,
  calculateLcResponse,
  lcGainDb
} from './lc-filter'
export { type Topology, type RippleInput, type RippleResult, calculateRipple } from './ripple'
export { type FeedbackResult, calculateFeedback, referenceFeedback } from './feedback'
export {
  type FeedbackAnchor,
  type FeedbackPairStatus,
  type FeedbackPair,
  withinFeedbackTarget,
  pairFeedback
} from './feedback-pair'
export {
  type SelectedParts,
  type RippleCheck,
  type SelectionResult,
  evaluateBuckSelection,
  evaluateBoostSelection
} from './selection'
export {
  classDTopologies,
  type ClassDTopology,
  referenceClassDParts,
  classDResponse,
  type ClassDResponse
} from './class-d-filter'
export {
  type ESeriesName,
  E12,
  E24,
  E96,
  E_SERIES_TABLES,
  type ESeriesQuantization,
  quantizeESeries,
  STANDARD_CAPACITOR_VOLTAGES_V,
  recommendCapacitorVoltageV
} from './e-series'
export {
  type QuantizedPowerTier,
  type PowerTierQuantizer,
  selectResistorPowerTier,
  validatePowerDerating
} from './power-tier'
export {
  type LdoOutputMode,
  type LdoSystemConditions,
  type LdoChipParams,
  type LdoExternalParts,
  type LdoInput,
  type LdoThermalStatus,
  type LdoResult,
  calculateLdo,
  validateLdoOperatingConditions
} from './ldo'
export {
  type ResistorNetworkMode,
  type DividerSeries,
  type DividerConditions,
  type DividerParts,
  type DividerResult,
  pairDividerResistor,
  calculateDivider,
  type CurrentLimitConditions,
  type CurrentLimitResult,
  calculateCurrentLimit,
  type CurrentSenseConditions,
  type CurrentSenseResult,
  calculateCurrentSense,
  validateDividerConditions,
  validateCurrentLimitConditions,
  validateCurrentSenseConditions
} from './resistor-network'

export { ElectricalCalculationError, type ElectricalErrorCode } from './calculation-error'
