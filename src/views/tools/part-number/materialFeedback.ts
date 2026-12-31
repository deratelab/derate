import { computed, shallowRef, type Ref } from 'vue'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { FILE_LIMITS } from '@/features/materials/files/contract'
import {
  catalogErrorCode,
  formatCatalogUserError,
  isCatalogErrorMessage
} from '@/features/catalog-records/read'

/** UI-only status copy is evaluated in the current locale, never persisted in the business session. */
type MaterialFeedback = string | (() => string)
export type MaterialError = MaterialFeedback | { runId: string; raw: string }

export function feedbackValue(error: MaterialError): MaterialFeedback {
  return typeof error === 'object' ? error.raw : error
}

// Lazy reads bypass act(). Only retire the error this run was retrying.
export function candidateReadFeedback(target: Ref<MaterialError>, runId: string) {
  const previous = target.value
  return {
    succeeded() {
      if (typeof previous === 'object' && previous.runId === runId && target.value === previous)
        target.value = ''
    },
    failed(reason: unknown) {
      target.value = { runId, raw: materialRawError(reason) }
    }
  }
}

export function localizedNoticeRef() {
  const message = shallowRef<MaterialFeedback>('')
  return computed<string, MaterialFeedback>({
    get: () => (typeof message.value === 'function' ? message.value() : message.value),
    set: (value) => {
      message.value = value
    }
  })
}

const messages: Readonly<Record<string, PlainLocaleMessageKey>> = {
  'file-drop-limit': 'materials.feedback-drop-limit',
  'file-header-ambiguous': 'materials.feedback-header-ambiguous',
  'file-header-invalid': 'materials.feedback-header-invalid',
  'file-delimiter-ambiguous': 'materials.feedback-delimiter-ambiguous',
  'file-delimited-invalid': 'materials.feedback-delimited-invalid',
  'file-column-role-ambiguous': 'materials.feedback-columns-invalid',
  'file-columns-invalid': 'materials.feedback-columns-invalid',
  'file-encoding-invalid': 'materials.feedback-encoding',
  'file-encoding-conflict': 'materials.feedback-encoding',
  'file-worksheet-invalid': 'materials.feedback-worksheet',
  'file-format-unsupported': 'materials.feedback-file-format',
  'file-xls-unsupported': 'materials.legacy-xls-is-not-supported-convert-it-to-xlsx-or',
  'file-cell-type-unsupported': 'materials.feedback-workbook',
  'file-cell-value-invalid': 'materials.feedback-workbook',
  // Native workbook budgets differ from the selected sheet's FILE_LIMITS.
  'xlsx-row-limit': 'materials.feedback-workbook-rows',
  'xlsx-column-limit': 'materials.feedback-workbook-columns',
  'xlsx-cell-limit': 'materials.feedback-workbook-cells',
  'xlsx-text-limit': 'materials.feedback-workbook-text',
  'file-grant-limit': 'materials.feedback-resource-limit',
  'job-limit': 'materials.feedback-resource-limit',
  'job-lock-failed': 'materials.feedback-resource-busy',
  'file-binary-request-required': 'materials.feedback-file-read',
  'file-frame-invalid': 'materials.feedback-file-read',
  'file-metadata-invalid': 'materials.feedback-file-read',
  'file-protocol-invalid': 'materials.feedback-file-read',
  'file-grant-invalid': 'materials.feedback-file-grant',
  'file-grant-expired': 'materials.feedback-file-grant',
  'file-window-denied': 'materials.feedback-file-grant',
  'file-unavailable': 'materials.feedback-file-read',
  'file-read-failed': 'materials.feedback-file-read',
  'file-write-failed': 'materials.feedback-file-read',
  'file-name-invalid': 'materials.feedback-file-read',
  'file-lock-failed': 'materials.feedback-file-read',
  'save-failed': 'materials.feedback-file-read',
  'row-pool-not-loaded': 'materials.match-bom-before-selecting',
  'session-selection-superseded': 'materials.feedback-stale-candidate',
  'session-view-superseded': 'materials.feedback-stale-candidate',
  'workspace-selection-superseded': 'materials.feedback-stale-candidate',
  'workspace-superseded': 'materials.feedback-stale-candidate',
  'selection-clear-superseded': 'materials.feedback-stale-candidate',
  'selected-candidate-unavailable': 'materials.feedback-stale-candidate',
  'candidate-not-in-pool': 'materials.feedback-stale-candidate',
  'selection-source-run-unavailable': 'materials.feedback-stale-candidate',
  'catalog-local-refresh-required': 'materials.feedback-settings-changed',
  'preference-changed-rerun-required': 'materials.feedback-settings-changed',
  'policy-changed-rerun-required': 'materials.feedback-settings-changed',
  'context-changed-rerun-required': 'materials.feedback-settings-changed',
  'placement-state-ambiguous': 'materials.placement-review',
  'candidate-confirmation-ineligible': 'materials.feedback-candidate-ineligible',
  'selection-input-unresolved': 'materials.feedback-candidate-ineligible',
  'target-request-mismatch': 'materials.feedback-candidate-ineligible',
  'target-category-conflict': 'materials.feedback-candidate-ineligible',
  'target-identity-ambiguous': 'materials.feedback-candidate-ineligible',
  'target-context-blocked': 'materials.feedback-candidate-ineligible',
  'target-rule-unsupported': 'materials.feedback-target-unsupported',
  'parse-unsupported': 'materials.feedback-parse-unsupported',
  'manual-input-invalid': 'materials.feedback-manual-input-invalid',
  'row-input-unsupported': 'materials.feedback-row-input-unsupported',
  'target-context-unavailable': 'materials.feedback-run-unavailable',
  'pool-not-found': 'materials.feedback-run-unavailable',
  'file-timeout': 'materials.feedback-run-unavailable',
  'file-worker-failed': 'materials.feedback-run-unavailable',
  'file-job-active': 'materials.feedback-resource-busy',
  'job-active': 'materials.feedback-resource-busy',
  'row-run-active': 'materials.feedback-resource-busy',
  'import-operation-conflict': 'materials.feedback-resource-busy',
  'business-active-limit': 'materials.feedback-resource-limit',
  'business-pool-budget-exceeded': 'materials.feedback-resource-limit',
  'business-decode-budget-exceeded': 'materials.feedback-resource-limit',
  'input-limit': 'materials.feedback-resource-limit',
  'session-limit': 'materials.feedback-resource-limit',
  'selection-history-limit': 'materials.feedback-resource-limit',
  'bom-target-changed-retry': 'materials.bom-target-changed-retry',
  'bom-clear-target-failed-retry': 'materials.bom-clear-target-failed-retry',
  'input-full-part-number-required': 'materials.enter-a-full-part-number',
  'input-query-required': 'materials.feedback-query-required',
  'input-smart-required': 'materials.enter-a-full-part-number-specification-or-description',
  'input-spec-missing-core': 'materials.diagnostic-missing-core',
  'input-spec-invalid-field': 'materials.diagnostic-invalid-field',
  'copy-failed': 'materials.copy-failed-retry-or-copy-manually',
  cancelled: 'materials.bom-status-cancelled',
  'batch-failed': 'materials.batch-failed'
}
export function materialErrorCode(raw: string) {
  return raw
    .trim()
    .replace(/^Error:\s*/, '')
    .split(':', 1)[0]
}
function mappedError(raw: string): string | undefined {
  const code = materialErrorCode(raw)
  const exact = raw.trim().replace(/^Error:\s*/, '')
  const key = Object.hasOwn(messages, code) ? messages[code] : undefined
  if (key) return t(key)
  if (code === 'file-limit' || code === 'file-frame-limit')
    return t('materials.feedback-file-limit', { limit: String(FILE_LIMITS.bytes / 1024 / 1024) })
  if (code === 'file-text-limit')
    return t('materials.feedback-text-limit', { limit: String(FILE_LIMITS.text) })
  if (code === 'file-shape-limit') {
    if (exact === 'file-shape-limit:rows')
      return t('materials.feedback-rows-limit', { limit: String(FILE_LIMITS.rows) })
    if (exact === 'file-shape-limit:columns')
      return t('materials.feedback-columns-limit', { limit: String(FILE_LIMITS.columns) })
    if (exact === 'file-shape-limit:cells')
      return t('materials.feedback-cells-limit', { limit: String(FILE_LIMITS.cells) })
    return t('materials.feedback-shape-limit', {
      rows: String(FILE_LIMITS.rows),
      columns: String(FILE_LIMITS.columns),
      cells: String(FILE_LIMITS.cells)
    })
  }
  // Match only recognized code families, never interpolate a native payload or user text.
  if (/^xlsx-[a-z-]+$/.test(code)) return t('materials.feedback-workbook')
  if (/^business-worker-[a-z-]+$/.test(code)) return t('materials.feedback-run-unavailable')
  if (isCatalogErrorMessage(code)) return formatCatalogUserError(raw)
}
export function materialRawError(reason: unknown): string {
  return reason instanceof Error ? String(reason) : catalogErrorCode(reason)
}
export function materialErrorMessage(error: MaterialError): string {
  const reason = feedbackValue(error)
  if (typeof reason === 'function') return reason()
  return reason ? (mappedError(reason) ?? t('materials.feedback-unknown')) : ''
}
export function hasSafeErrorDiagnostic(error: MaterialError): boolean {
  const reason = feedbackValue(error)
  return typeof reason === 'string' && !!reason && mappedError(reason) === undefined
}
export function materialOutputDiagnostic(code: string): string {
  if (code === 'formula-cached-value-only') return t('materials.feedback-formula-cached')
  if (code === 'worksheet-selection-available') return t('materials.feedback-sheet-available')
  if (code === 'formula-like-text-prefixed') return t('materials.feedback-formula-protected')
  if (code === 'selection-columns-unsupported-or-ambiguous')
    return t('materials.feedback-selection-columns')
  if (code === 'unsupported-history-rows-retained')
    return t('materials.feedback-history-unsupported')
  return t('materials.feedback-unrecognized-output-warning')
}
