/** Catalog availability and user-facing diagnostics. */
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'

export type CatalogSourceState =
  | 'no-active'
  | 'no-verified'
  | 'records'
  | 'unavailable'
  | 'recovery-required'
export interface CatalogSourceSummary {
  readonly state: CatalogSourceState | 'read-failed'
  readonly label: string
  readonly detail: string
}
export function catalogErrorCode(reason: unknown): string {
  return reason && typeof reason === 'object' && 'code' in reason
    ? String(reason.code)
    : reason instanceof Error
      ? reason.message
      : String(reason)
}

const CATALOG_ERROR_CODE_MESSAGES: ReadonlyArray<readonly [string, PlainLocaleMessageKey]> = [
  [
    "catalog-profile-in-use",
    "catalog.error-catalog-profile-in-use"
  ],
  [
    "database-version-unsupported",
    "catalog.error-database-version-unsupported"
  ],
  [
    "database-unavailable",
    "catalog.error-database-unavailable"
  ],
  [
    "database-recovery-required",
    "catalog.the-local-component-catalog-needs-recovery-before-it-can-be"
  ],
  [
    "catalog-recovery-required",
    "catalog.the-local-component-catalog-needs-recovery-before-it-can-be"
  ],
  [
    "generation-conflict",
    "catalog.error-generation-conflict"
  ],
  [
    "file-unavailable",
    "catalog.error-file-unavailable"
  ],
  [
    "native-task-failed",
    "catalog.error-native-task-failed"
  ],
  [
    "window-denied",
    "catalog.error-window-denied"
  ],
  [
    "package-invalid",
    "catalog.error-package-invalid"
  ],
  [
    "package-limit",
    "catalog.error-package-limit"
  ],
  [
    "catalog-local-budget",
    "catalog.error-catalog-local-budget"
  ],
  [
    "catalog-evidence-document-conflict",
    "catalog.error-catalog-evidence-document-conflict"
  ],
  [
    "catalog-selection-ineligible",
    "catalog.error-catalog-selection-ineligible"
  ],
  [
    "catalog-conflict",
    "catalog.error-catalog-conflict"
  ],
  [
    "catalog-version-immutable",
    "catalog.error-catalog-version-immutable"
  ],
  [
    "catalog-generated-in-future",
    "catalog.error-catalog-generated-in-future"
  ],
  [
    "protocol-unsupported",
    "catalog.error-protocol-unsupported"
  ],
  [
    "json-invalid",
    "catalog.error-json-invalid"
  ],
  [
    "parts-integrity-invalid",
    "catalog.error-parts-integrity-invalid"
  ],
  [
    "catalog-version-rollback",
    "catalog.error-catalog-version-rollback"
  ],
  [
    "catalog-version-conflict",
    "catalog.error-catalog-version-conflict"
  ],
  [
    "rollback-rejected",
    "catalog.error-rollback-rejected"
  ],
  [
    "version-content-conflict",
    "catalog.error-version-content-conflict"
  ],
  [
    "preview-invalid",
    "catalog.error-preview-invalid"
  ],
  [
    "preview-expired",
    "catalog.error-preview-expired"
  ],
  [
    "preview-unavailable",
    "catalog.error-preview-unavailable"
  ],
  [
    "file-dialog-active",
    "catalog.error-file-dialog-active"
  ],
  [
    "query-invalid",
    "catalog.error-query-invalid"
  ]
]

/** 判断原始错误信息是否属于 Catalog 错误码（用于在展示边界映射中文并避免重复告警）。 */
export function isCatalogErrorMessage(raw: string): boolean {
  const text = raw.trim()
  if (!text) return false
  if (/(?:^|[\s:])database-[a-z0-9-]+/i.test(text)) return true
  return CATALOG_ERROR_CODE_MESSAGES.some(([code]) => text.includes(code))
}

function catalogErrorIdentity(reason: unknown): string {
  if (!reason || typeof reason !== 'object' || !('packageId' in reason) || !('partKey' in reason)) return ''
  const { packageId, partKey } = reason
  if (
    typeof packageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(packageId) ||
    typeof partKey !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}:[a-z\d ._+#-]{1,255}$/i.test(partKey)
  ) return ''
  return t('catalog.error-record-identity', { packageId, partKey })
}

function catalogErrorLocation(reason: unknown): string {
  if (!reason || typeof reason !== 'object' || !('member' in reason)) return ''
  const member = reason.member
  if (member !== 'manifest.json' && member !== 'documents.jsonl' && member !== 'parts.jsonl') return ''
  const row = 'row' in reason ? reason.row : undefined
  return typeof row === 'number' && Number.isSafeInteger(row) && row > 0 && member !== 'manifest.json'
    ? t('catalog.error-member-line', { member, row })
    : t('catalog.error-member', { member })
}

/**
 * 将 Catalog 底层错误码映射为面向用户的中文提示。
 *
 * 仅用于前端展示边界；底层原始错误码仍保留于 CatalogApplication.state.error 供内部诊断使用。
 */
export function formatCatalogUserError(reason: unknown): string {
  const raw = (typeof reason === 'string' ? reason : catalogErrorCode(reason))
    .trim()
    .replace(/^Error:\s*/, '')
  if (!raw) return ''
  for (const [code, key] of CATALOG_ERROR_CODE_MESSAGES) {
    if (raw === code || raw.startsWith(code + ':')) return t(key) + catalogErrorLocation(reason) + catalogErrorIdentity(reason)
  }
  if (/(?:^|[\s:])database-[a-z0-9-]+/i.test(raw)) {
    return t('catalog.the-local-component-catalog-needs-recovery-before-it-can-be')
  }
  return t('catalog.the-local-component-catalog-could-not-be-read-try-again')
}
