import zh from '../../locales/zh-CN.json'
import en from '../../locales/en-US.json'
import { ref, readonly } from 'vue'

export type Locale = 'zh-CN' | 'en-US'
export const LOCALE_STORAGE_KEY = 'derate-locale:v1'

export function parseLocale(value: unknown): Locale {
  return value === 'en-US' ? 'en-US' : 'zh-CN'
}
function restoreLocale(): Locale {
  try {
    return parseLocale(globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY))
  } catch {
    return 'zh-CN'
  }
}
const currentLocale = ref<Locale>(restoreLocale())
export const locale = readonly(currentLocale)
export function setLocale(value: unknown): void {
  if (value !== 'zh-CN' && value !== 'en-US') return
  currentLocale.value = value
  try {
    globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, value)
  } catch {
    /* session locale remains available */
  }
}

type Messages = typeof zh
type Namespace = keyof Messages
export type LocaleMessageKey = {
  [N in Namespace]: `${N}.${Extract<keyof Messages[N], string>}`
}[Namespace]

export interface LocaleMessageValues {
  'materials.bom-group-undone': { length: string }
  'materials.bom-group-applied': { length: string }
  'materials.bom-replace-warning': { total: string; affected: string }
  'materials.bom-group-preview-summary': {
    ready: string
    selected: string
    conflict: string
    hidden: string
  }
  'materials.bom-group-calculating': { done: string; total: string }
  'materials.bom-group-preview-scope': { total: string; quantity: string }
  'materials.bom-group-preview-filter-hidden': { count: string }
  'materials.rows-summary-base': { total: string; recognized: string }
  'materials.rows-summary-draft': { draft: string }
  'materials.rows-summary-verified': { verified: string }
  'materials.add-drafts-to-results': { length: string }
  'materials.bom-drafts-added-to-results': { count: string }
  'materials.bom-group-progress': { length: string }
  'materials.bom-group-selected': { length: string; quantity: string }
  'materials.selection-warning-count': { count: string }
  'materials.bom-page-range': { start: string; end: string; total: string }
  'materials.bom-hidden-selection': { length: string }
  'materials.requirements-count': { met: string; required: string }
  'catalog.projection-bytes': { bytes: string; limit: string }
  'catalog.select-source-for-disable': { packageId: string }
  'materials.bom-filter-all': { count: string }
  'materials.bom-filter-pending': { count: string }
  'materials.bom-filter-abnormal': { count: string }
  'materials.diagnostic-value-pair': { left: string; right: string }
  'materials.feedback-scene': { category: string; mode: string; count: string }
  'materials.feedback-submitted': { text: string }
  'materials.feedback-file-limit': { limit: string }
  'materials.feedback-text-limit': { limit: string }
  'materials.feedback-rows-limit': { limit: string }
  'materials.feedback-columns-limit': { limit: string }
  'materials.feedback-cells-limit': { limit: string }
  'materials.feedback-shape-limit': { rows: string; columns: string; cells: string }
  'materials.import-duplicate-column-role': { columns: string }
  'calculator.adopt-standard-value': { series: string; value: string }
  'calculator.full-scale-sense-with-error': { value: string; error: string }
  'calculator.valid-field-required': { label: string }
  'calculator.field-unit-scale-invalid': { label: string }
  'calculator.field-out-of-range': { label: string }
  'calculator.positive-field-required': { label: string }
  'calculator.result-display-not-representable': { label: string }
  'calculator.switch-ripple-preset-confirm': { topology: string }
  'calculator.ripple-preset-restored': { topology: string }
  'calculator.linkage-label-value': { label: string; value: string }
  'calculator.linkage-inductance': { label: string; value: string }
  'calculator.linkage-capacitance': { label: string; value: string }
  'calculator.linkage-resistance': { label: string; value: string }
  'calculator.linkage-current-requirement': { value: string }
  'calculator.linkage-voltage-recommendation': { voltage: string }
  'calculator.linkage-power-tier': { value: string }
  'calculator.linkage-derated-power-tier': { value: string }
  'calculator.linkage-voltage-reference': { voltage: string }
  'calculator.linkage-quantized-lc': { original: string; value: string; error: string }
  'calculator.linkage-snubber-cap': { label: string; series: string; value: string }
  'calculator.linkage-snubber-resistor': {
    label: string
    original: string
    series: string
    value: string
  }
  'calculator.ldo-maximum-power': { power: string; thermal: string }
  'calculator.ldo-over-temperature': { limit: string }
  'calculator.ldo-low-temperature-margin': { margin: string }
  'calculator.ldo-temperature-margin': { margin: string }
  'calculator.ldo-headroom-margin': { margin: string }
  'calculator.ldo-headroom-deficit': { deficit: string }
  'calculator.ldo-cin-voltage-reference': { value: string }
  'calculator.ldo-cout-voltage-reference': { value: string }
  'calculator.feedback-power-derating': { power: string; tier: string }
  'calculator.feedback-power': { power: string }
  'calculator.resistor-terminal-voltage-power': { voltage: string; power: string }
  'calculator.resistor-recommended-tier-suffix': { tier: string }
  'calculator.recommended-standard-value': { series: string }
  'calculator.standard-value-deviation': { error: string }
  'calculator.resistor-relative-target': { error: string }
  'calculator.resistor-terminal-voltage-derating': { voltage: string; tier: string }
  'calculator.resistor-voltage-above-smd': { voltage: string }
  'calculator.resistor-derating-tier': { tier: string }
  'calculator.snubber-resistance-deviation': { deviation: string }
  'calculator.recommended-standard-power-tier': { tier: string }
  'calculator.parallel-capacitor-count': { count: string }
  'catalog.snapshot-generation': { generation: string }
  'app.unknown-tool-path': { path: string }
  'materials.replace-existing-draft': { mode: string }
  'materials.enter-category': { category: string }
  'materials.confirm-input-replacement-failed': { reason: string }
  'materials.replace-calculation-draft': { category: string; calculator: string; slot: string }
  'materials.cleared-active-selection': { removed: string }
  'materials.retained-verified-history': { retained: string }
  'catalog.effective-record-counts': { verified: string; draft: string; tombstone: string }
  'calculator.find-slot-parts': { label: string }
  'calculator.unknown-standard-value-series': { series: string }
  'settings.catalog-draft-generation': { draft: string; generation: string }
  'settings.open-tool-shortcut': { tool: string }
  'materials.bom-input-row-count': { count: string }
  'materials.import-column-sample-suffix': { sample: string }
  'materials.import-column-sample': { header: string; index: string; sample: string }
  'materials.available-group-unknown-total': { count: string }
  'materials.reserved-category': { category: string }
  'materials.column-required': { column: string }
  'materials.column-bom-only': { column: string }
  'materials.copied-selection-field': { label: string }
  'materials.pasted-bom-match-complete': { count: string }
  'materials.imported-bom-match-complete': { count: string }
  'materials.automatic-selection-summary': {
    blocked: string
    exhausted: string
    failed: string
    retained: string
    selected: string
  }
  'materials.publication-reason-suffix': { reason: string }
  'materials.publication-summary-suffix': { parts: string }
  'materials.reference-more': { additional: string; head: string }
  'materials.lifecycle-status': { status: string }
  'materials.candidate-total': { count: string }
  'materials.candidate-available-unknown-total': { count: string }
  'materials.added-selection-count': { count: string }
  'materials.submitted-category-specification': { category: string }
  'calculator.independent-ripple-model-capacitance-esr-equivalent-parallel-capacitance': {
    value: string
  }
  'calculator.back-to-design': { value: string }
  'calculator.insufficient-headroom-vin-vout-below-vdropout-shortfall': {
    value: string
    value2: string
  }
  'calculator.junction-temperature-exceeds-limit-estimated-tj-c-tj-max-c': {
    tjMax: string
    value: string
  }
  'calculator.low-thermal-margin-estimated-tj-c-only-c-below-tj': { value: string; value2: string }
  'calculator.recommended': { cinRecommendedVoltageV: string }
  'calculator.recommended-ldo-calculator': { coutRecommendedVoltageV: string }
  'calculator.lock-target-divider-voltage-auto-pair': { series: string }
  'calculator.independent-ripple-model-capacitance-and-esr-contributions-parallel-capacitance-fixed': {
    hostLabel: string
  }
  'serial.connected-serial-port-tool': { port: string }
  'serial.log-exported-to': { savedPath: string }
  'serial.receive-buffer-overflow-dropped-bytes': { overflow: string }
  'serial.port-opened': { port: string }
  'serial.payload-exceeds-bytes': { MAXSENDBYTES: string }
  'serial.repeat-send-complete-sent': { loopSentCount: string }
  'serial.repeat-send-stopped-sent': { sent: string }
  'settings.enabled-packages-verified': { length: string; value: string }
  'settings.package-records-shadowed': { partCount: string; shadowedCount: string }
  'settings.allow-automatic-selection-of': { packageId: string }
  'settings.package-records': { partCount: string }
  'settings.added-overridden-shadowed-draft-tombstones': {
    added: string
    draft: string
    overridden: string
    shadowed: string
  }
  'settings.retired-winners': { retiredWinners: string }
  'settings.versions': { versions: string }
  'settings.clear-package-history': { packageId: string }
  'settings.page': { workspace: string }
  'settings.category': { category: string }
  'settings.mode': { mode: string }
  'settings.candidates': { candidatecount: string }
  'settings.catalog-status': { catalogstate: string }
  'settings.include-redacted-diagnostics-unchecked-by-default-limit-kb': { value: string }
  'settings.prepared-redacted-diagnostics-b-total-payload-limit-kb': {
    diagnosticsBytes: string
    value: string
  }
  'settings.preference-mode': { label: string }
  'settings.select-series': { label: string }
  'settings.dielectric-preference': { label: string }
  'settings.series-preference': { label: string }
  'materials.rows-selected': { length: string }
  'materials.rows-selected-outside-filter': { length: string }
  'materials.bom-unmatched-skipped': { count: string }
  'materials.select-entire-batch': { count: string }
  'materials.apply-verified': { length: string }
  'materials.select-source-row': { ordinal: string }
  'materials.candidates': { candidateCount: string }
  'materials.row-bom-match-panel': { candidateRowId: string }
  'materials.items-candidate-pool-paging': { totalCount: string }
  'materials.available-total-unknown': { availableCount: string }
  'materials.copied-part-number': { partNumber: string }
  'materials.copy-failed-retry-or-copy-manually-candidate-results': { partNumber: string }
  'materials.select': { partNumber: string }
  'materials.copy-part-number': { partNumber: string }
  'materials.available-total-unknown-candidate-results': { availableCount: string }
  'materials.distinct-identities-none-selected-automatically': { catalogIdentityCount: string }
  'materials.document-page': { docId: string; pageNo: string }
  'materials.entry': {
    entryLabel: string
    match: string
    source: string
    trust: string
    value: string
  }
  'materials.copy-part-number-selection-result-panel': { value: string }
  'materials.copy-original-description': { value: string }
  'materials.smart-shortcut': { action: string }
  'materials.fuzzy-query-placeholder': {
    value: string
    value2: string
  }
  'materials.in': { value: string }
  'materials.parse-query-placeholder': { scopeHint: string; value: string }
  'materials.search-smart-selection-panel': { resolvedCategoryLabel: string }
  'materials.copy-submitted-input-smart-selection-panel': { submitted: string }
  'materials.keyword-search-smart-selection-panel': { fuzzyCategoryLabel: string }
  'materials.is-unknown-check-the-specification': { label: string }
  'materials.does-not-meet-the-requirement': { label: string }
  'materials.bom-matching-incomplete-total-completed-partial-blocked-failed-cancelled-unprocessed': {
    blocked: string
    cancelled: string
    completed: string
    failed: string
    partial: string
    total: string
    unprocessed: string
  }
  'materials.bom-matching-complete-pasted-imported': { imported: string; textCount: string }
  'materials.drafts-filled': { drafted: string }
  'materials.verified-selections': { selected: string }
  'materials.retained': { retained: string }
  'materials.blocked': { blocked: string }
  'materials.no-eligible-candidate': { exhausted: string }
  'materials.failed': { failed: string }
  'materials.automatic-selection-stopped-unprocessed': { cause: string; count: string }
  'materials.exact-match': { label: string }
  'materials.satisfied-with-difference-req-actual': {
    label: string
    required: string
    value: string
  }
  'materials.unmet-req-actual': { actual: string; label: string; required: string }
  'materials.unknown-business-candidate-display': { label: string }
  'materials.met-req-actual': { label: string; required: string; value: string }
  'materials.met-business-candidate-display': { label: string }
  'materials.required-business-candidate-display': {
    actual: string
    required: string
    value: string
  }
  'materials.combined-score-c-fixed-weight': { fixedWeight: string; value: string }
  'materials.submitted-base-hit-rate-h': { missing: string }
  'materials.request-coverage-k-business-candidate-display': { missing: string }
  'materials.met-fields-summary': { value: string }
  'materials.unspecified': { value: string }
  'materials.unknown-fields-summary': { value: string }
  'materials.unmet-business-candidate-display': { value: string }
  'materials.actual-required': { actual: string; field: string; required: string }
  'materials.ref': { head: string }
  'materials.unsupported-selection-format-read-0-unsupported': { unsupportedCount: string }
  'materials.history-only-readable-unsupported-imported-history-cannot-grant-verification': {
    supportedCount: string
    unsupportedCount: string
  }
  'materials.rows-imported-original-columns-and-row-numbers-retained': { length: string }
  'materials.complete-candidates': { availableCount: string }
  'materials.partial-candidates': { value: string }
  'materials.checked-and-applied-as-a-draft-catalog-verification-is-a': { partNumber: string }
  'materials.exported': { format: string }
  'materials.copied-selection-results-to-clipboard': { length: string }
  'settings.diagnostic-events-dropped': { count: number }
  'calculator.copy-value': { value: string }
  'materials.rows-summary': { total: number; recognized: number; draft: number; verified: number }
  'materials.power-package-reference-note': { power: string }
  'catalog.error-record-identity': { packageId: string; partKey: string }
  'catalog.error-member-line': { member: string; row: number }
  'catalog.error-member': { member: string }
}
export type PlainLocaleMessageKey = Exclude<LocaleMessageKey, keyof LocaleMessageValues>

function messageAt(language: Locale, key: LocaleMessageKey): string {
  const [namespace, message] = key.split('.', 2)
  const resources = language === 'en-US' ? en : zh
  const section = resources[namespace as Namespace] as Readonly<Record<string, string>>
  return section[message]
}

export function plainMessageAt(language: Locale, key: PlainLocaleMessageKey): string {
  return messageAt(language, key)
}

export function t<K extends LocaleMessageKey>(
  key: K,
  ...values: K extends keyof LocaleMessageValues ? [LocaleMessageValues[K]] : []
): string {
  const text = messageAt(currentLocale.value, key)
  if (!values.length) return text
  const parameters = values[0] as Readonly<Record<string, string | number>>
  return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, name: string) => String(parameters[name]))
}
