/**
 * Objective Catalog record fact normalization and risk classification.
 * Shared across desktop views and read-only MCP projections without
 * conflating desktop trust authorization with MCP's zero-trust envelope.
 */
import type { CatalogLifecycleStatus } from '@/domain/part-number'
import type { LocalCatalogOrigin, LocalCatalogStatus } from './local-catalog'

export type DiscontinuedLifecycleStatus = 'nrnd' | 'eol' | 'obsolete'

export type CatalogRecordRiskCode =
  | 'tombstone'
  | 'draft-only'
  | 'virtual-reference-only'
  | `lifecycle-${DiscontinuedLifecycleStatus}`
  | 'evidence-needs-recheck'

export const DISCONTINUED_LIFECYCLE_STATUSES: readonly DiscontinuedLifecycleStatus[] = [
  'nrnd',
  'eol',
  'obsolete'
]

export interface CatalogRecordFactInput {
  readonly origin: LocalCatalogOrigin
  readonly status: LocalCatalogStatus
  readonly lifecycleStatus?: unknown
  readonly evidenceNeedsRecheck?: boolean
}

export interface CatalogRecordFacts {
  readonly lifecycleStatus: CatalogLifecycleStatus
  readonly isDiscontinuedLifecycle: boolean
  readonly isVirtualReference: boolean
  readonly riskCodes: readonly CatalogRecordRiskCode[]
}

export function normalizeCatalogLifecycleStatus(value: unknown): CatalogLifecycleStatus {
  return value === 'active' || value === 'nrnd' || value === 'eol' || value === 'obsolete'
    ? value
    : 'unknown'
}

export function isDiscontinuedLifecycleStatus(
  value: unknown
): value is DiscontinuedLifecycleStatus {
  return value === 'nrnd' || value === 'eol' || value === 'obsolete'
}

export function isVirtualReferenceOrigin(origin: LocalCatalogOrigin): boolean {
  return origin === 'embedded'
}

export function classifyCatalogRecordFacts(input: CatalogRecordFactInput): CatalogRecordFacts {
  const lifecycleStatus = normalizeCatalogLifecycleStatus(input.lifecycleStatus)
  const isDiscontinuedLifecycle = isDiscontinuedLifecycleStatus(lifecycleStatus)
  const isVirtualReference = isVirtualReferenceOrigin(input.origin)
  const riskCodes: CatalogRecordRiskCode[] = []
  if (input.status === 'tombstone') riskCodes.push('tombstone')
  if (input.status === 'draft') riskCodes.push('draft-only')
  if (isVirtualReference) riskCodes.push('virtual-reference-only')
  if (isDiscontinuedLifecycle) riskCodes.push(`lifecycle-${lifecycleStatus}`)
  if (input.evidenceNeedsRecheck === true) riskCodes.push('evidence-needs-recheck')
  return {
    lifecycleStatus,
    isDiscontinuedLifecycle,
    isVirtualReference,
    riskCodes
  }
}

/** 冻结生命周期策略：仅 NRND/EOL/Obsolete 默认排除自动推荐；unknown 不额外禁用。 */
export function lifecycleAllowsAutoRecommendation(entry: {
  readonly catalogLifecycle?: { readonly status?: string }
}): boolean {
  return !isDiscontinuedLifecycleStatus(entry.catalogLifecycle?.status)
}
