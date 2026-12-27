/** Run-bound read-only Catalog 1.0 relationships. Never part of stored snapshots or selection proposals. */
import type {
  BusinessFact,
  BusinessDecision
} from '@/features/materials/part-number/candidate-evaluation'
import type { RuleCandidate } from '@/domain/part-number/rule-core/types'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core/business-parser'
import { parsedBusinessCandidate } from '@/features/materials/part-number/candidate-sources'
import { resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import type { FieldComparison } from './verification'
import type { LocalCatalogDetail, LocalCatalogItem } from './local-catalog'

export interface CatalogDetail {
  readonly runId: string
  readonly candidateIdentity: string
  readonly catalogIdentity: string
  readonly localCatalogItem: LocalCatalogItem
  readonly detail?: LocalCatalogDetail
  readonly rule: {
    readonly identity: string
    readonly source: string
    readonly evidence: BusinessFact['evidence']
  } | null
  readonly state: 'matched' | 'conflict' | 'unknown' | 'opaque'
  readonly fields: readonly FieldComparison[]
  readonly decision: BusinessDecision | null
}
export interface CatalogDetailPage {
  readonly runId: string
  readonly candidateIdentity: string
  readonly offset: number
  readonly catalogIdentityCount: number
  readonly totalCount: number
  readonly items: readonly CatalogDetail[]
}
/** Exact PN, explicit non-null manufacturer mapping and category; never null == null. */
export function catalogAssociationKey(fact: BusinessFact): string | null {
  if (fact.source === 'catalog-local') {
    if (fact.entry.localCatalog?.manufacturerConflict) return null
    const manufacturer = fact.entry.catalogPreferenceId
    return manufacturer
      ? JSON.stringify([fact.entry.category, fact.entry.partNumber, manufacturer])
      : null
  }
  const manufacturer =
    fact.entry.catalogPreferenceId ??
    resolveManufacturerId(fact.entry.manufacturer, fact.entry.category)
  return manufacturer
    ? JSON.stringify([fact.entry.category, fact.entry.partNumber, manufacturer])
    : null
}
export function associationRuleCandidate(fact: BusinessFact): RuleCandidate {
  return fact.source === 'rule-parsed'
    ? parsedBusinessCandidate(fact.evidence.match as BusinessParseMatch)
    : (fact.evidence.candidate as RuleCandidate)
}
