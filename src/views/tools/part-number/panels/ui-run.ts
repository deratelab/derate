import { t } from '@/composables/useLocale'
import type { BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import type { BusinessRunView } from '@/features/materials/engine'
import type { BusinessCandidateRow, CandidateGroupKey } from './businessCandidateDisplay'

/** 页面持有的当前查询结果视图；候选池仍属于物料应用的 Worker。 */
export interface UiRun {
  rowId: string
  view: BusinessRunView
  rows: BusinessCandidateRow[]
  opaqueFacts?: readonly BusinessFact[]
  opaqueOffset?: number
  groups?: readonly UiCandidateGroup[]
  offset: number
  totalCount: number | null
  hasMore: boolean
  hasPrevious: boolean
  groupView: CandidateGroupView
  /** Explicit user choices only; false overrides survive default-checked pages too. */
  manualChecks: Map<string, boolean>
  pageRevision: number
}
export interface UiCandidateGroup {
  key: CandidateGroupKey
  label: string
  count: number
  offset: number
  rows: BusinessCandidateRow[]
}

export type CategoryRunKind = 'match' | 'fuzzy' | 'parse'

export interface BomRowView {
  id: string
  ordinal: number
  designator: string
  quantity?: string
  source?: string
  sourcePartNumber?: string
  structuredGroupKey?: string | null
  relatedGroupKey?: string | null
  excluded: boolean
  hasRun: boolean
  abnormal: boolean
  raw: string
  category: string
  categoryId?: string
  recognized?: boolean
  status: string
  matchedPartNumber: string
  selectionIdentity: string
  trustTone?: 'verified' | 'rule' | 'reference' | 'warning'
  selectionTrust: 'catalog-verified' | 'unverified' | 'history-only' | null
  pending?: boolean
  warning?: string
  pendingReason?: string
  reviewReasons?: readonly string[]
  reasonCodes?: readonly string[]
  matchedDescription: string
  candidateCount: number
  hasSelection: boolean
  autoDraft?: boolean
  canRun: boolean
  placementBlocked?: boolean
}

/** User actions may never select non-assembly or otherwise non-runnable rows. */
export function canSelectBomRow(row: BomRowView): boolean {
  return row.canRun && !row.excluded && !row.placementBlocked
}

export interface BomCandidateOption {
  identity: string
  label: string
}

export interface BusinessFieldOriginView {
  field: string
  source: 'description' | 'pn-fallback'
  display: string
  partNumber?: string
}
export interface BusinessAttributeView {
  raw: string
}
export interface BusinessSourceManufacturerView {
  raw: string
  id?: string | null
}
export interface BusinessInputEvidence {
  intent?: string
  category?: string
  categoryEvidence?: { resolvedCategory?: string | null }
  inputIntent?: { category?: string | null }
  fieldOrigins?: BusinessFieldOriginView[]
  attributes?: BusinessAttributeView[]
  sourceManufacturer?: BusinessSourceManufacturerView | null
  residualTokens?: string[]
  diagnostics?: readonly unknown[]
  blocked?: boolean
  blockReason?: string | null
}
export interface CandidateGroupView {
  resetKey: string | null
  pageByGroup: Record<CandidateGroupKey, number>
  expanded: Set<CandidateGroupKey>
}
export function createCandidateGroupView(): CandidateGroupView {
  return {
    resetKey: null,
    pageByGroup: { exact: 0, compatible: 0, reference: 0, 'preference-excluded': 0, example: 0 },
    expanded: new Set()
  }
}

/** A partial pool's available prefix is never presented as a complete total. */
export function candidatePoolSummary(
  view: Pick<BusinessRunView, 'complete' | 'totalCount' | 'availableCount'>
): string {
  return view.complete && view.totalCount !== null
    ? t('materials.candidate-total', { count: String(view.totalCount) })
    : t('materials.candidate-available-unknown-total', { count: String(view.availableCount) })
}

/** Whether the current run has at least one checked candidate on this page or across pages. */
export function hasCheckedCandidates(
  run: Pick<UiRun, 'view' | 'rows' | 'manualChecks'> | null | undefined,
  rows?: readonly BusinessCandidateRow[]
): boolean {
  if (!run || run.view.blocked || run.view.availableCount <= 0) return false
  const currentRows = rows ?? run.rows
  if (currentRows.some((row) => row.checked)) return true
  for (const checked of run.manualChecks.values()) {
    if (checked) return true
  }
  return false
}
