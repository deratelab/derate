export type { CatalogLifecycleStatus } from './catalog-lifecycle'
export type { ResistorCatalogFacts } from './resistor-catalog-facts'
export {
  categoryCapabilities,
  supportsPassiveLinkage,
  type CategoryCapabilities
} from './category-capabilities'
export {
  type BusinessFact,
  type CandidateFacts,
  type CategoryEvaluation,
  type PreparedCandidateValues,
  comparisonMatchState,
  computeCandidateFacts,
  hasCategoryCore,
  isComparisonCompatible,
  matchesCoreValue,
  prepareCandidateValues
} from './candidate-facts'
export {
  CURRENT_VALUE,
  type CurrentDimension,
  type CurrentRequest,
  type CurrentTokenState,
  type RequestError,
  type TcrValue,
  type TemperatureRequest,
  candidateCurrents,
  consumeCurrentLabel,
  matchCurrentLabelPhrase,
  currentDimensionLabel,
  isTcrLabel,
  mergeCurrentRequest,
  parseCurrentAmps,
  parseTcrRequest,
  parseTemperatureRequest,
  resolveEffectiveCurrentLimit
} from './capability-model'
export {
  dcrFieldAtom,
  inductorDcrWarning,
  parseDcrField,
  readInductorDcr
} from './categories/inductor/dcr'
export { inductorSemantics } from './categories/inductor/semantics'
export {
  type InductorFormFields,
  type InductorSpec,
  specFromInductorFormFields
} from './categories/inductor/spec'
export { decimalFromNumber } from './categories/mlcc/catalog-facts'
export { mlccSemantics } from './categories/mlcc/semantics'
export {
  type MlccFormFields,
  type MlccSpec,
  normalizeDielectricKey,
  specFromMlccFormFields
} from './categories/mlcc/spec'
export { toleranceDisplayLabel } from './categories/resistor/encoding'
export { GR_MWV_TABLE } from './categories/resistor/gr-voltage-table'
export {
  RE_RESISTOR_FORM_CORE,
  type ResistorFormFields,
  type ResistorSpec,
  extractResistorSpec,
  hasAmbiguousResistorSpecColumn,
  isGrAgPartNumberToken,
  isMalformedResistorCoreExpression,
  isResistorSpecColumnShape,
  readInvalidResistorSpecColumnCore,
  readResistorSpecColumn,
  resistorPackageAliasOf,
  specFromResistorFormFields
} from './categories/resistor/spec'
export { CATEGORY_SYNONYMS, PART_CATEGORY_LABELS, matchCategoryName } from './category-labels'
export {
  MANUFACTURER_IDENTITIES,
  MANUFACTURER_IDS,
  type ManufacturerConfig,
  type ManufacturerId,
  type ManufacturerPolicySnapshot,
  PART_CATEGORIES,
  candidatePartKey,
  canonicalManufacturerName,
  canonicalizeConfig,
  configsEqual,
  createManufacturerPolicySnapshot,
  defaultManufacturerConfig,
  isManufacturerEnabled,
  manufacturerLabel,
  manufacturersForCategory,
  resolveEntryManufacturerId,
  resolveManufacturerId
} from './manufacturer-policy'
export { PACKAGE_POWER_OPTIONS, PACKAGE_SIZES, getPackageConfig } from './package-config'
export {
  malformedUnderscoreSpecParts,
  normalizeQueryTokenSpans,
  normalizeQueryTokens,
  normalizeSeriesToken
} from './query-tokens'
export { type CandidateRequest, type CapabilityRequest, type RequestContext } from './request'
export {
  isGiantohmAgParsedPart,
  materialRuleCapabilities,
  resolveGiantohmResistorSeries
} from './rule-core/capabilities'
export { parseOhm, shiftDecimal } from './rule-core/semantics'
export {
  type RuleCandidate,
  type RuleCapability,
  type RuleIdentity,
  type RuleRegistry
} from './rule-core/types'
export {
  type ParsedParam,
  type ParsedPart,
  type PartCategory,
  type PartDatabaseEntry,
  type RuleCategory,
  type SpecScoreField,
  type SpecScoreItem
} from './types'
