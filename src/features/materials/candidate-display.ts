import type { CandidateRequest, ManufacturerId, PartCategory } from '@/domain/part-number'
import { judgePermitted, type PoolJudgment } from './part-number/candidate-ranking'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { lifecycleAllowsAutoRecommendation } from '@/features/catalog-records/record-facts'
import type { BusinessDecision } from './part-number/candidate-evaluation'
import {
  autoRecommendationIdentityForEntry,
  decideAutoRecommendation,
  type AutoRecommendationNamespace,
  type AutoRecommendationSnapshot
} from './part-number/auto-recommendation-preferences'

export interface PreferenceCapture {
  readonly revision: number
  readonly snapshot: AutoRecommendationSnapshot
  readonly namespace: AutoRecommendationNamespace
  readonly bypass: boolean
}
export interface BusinessRecommendation {
  readonly revision: number
  readonly allowed: boolean
  readonly key: string | null
  readonly reason: string
}
/**
 * 电阻 MWV 电压参考门禁：未输入电压或参考满足时放行；超限（unsatisfied）或无法核实（unverified）
 * 时阻止自动推荐、自动勾选、自动核验与自动填草稿，但保留候选可见、参考提示与人工复核能力。
 */
export function voltageReferenceAllowsAutoProcessing(
  decision: Pick<BusinessDecision, 'comparison'>
): boolean {
  const reference = decision.comparison.voltageReference
  return reference === undefined || reference.status === 'satisfied'
}
/** Final read-only recommendation state; selection, list, details and default checks share it. */
export function recommendationState(
  decision: BusinessDecision,
  allowed: boolean
): 'recommended' | 'preference-excluded' | 'ineligible' {
  if (
    !mayAuthorizeLocalCatalog(decision.fact) ||
    !decision.eligibleForVerifiedSelection ||
    !lifecycleAllowsAutoRecommendation(decision.fact.entry) ||
    !voltageReferenceAllowsAutoProcessing(decision)
  )
    return 'ineligible'
  return allowed ? 'recommended' : 'preference-excluded'
}
/** Uses only the immutable submission capture, including when read inside the Worker. */
export function recommendationForDecision(
  captured: PreferenceCapture,
  decision: BusinessDecision
): BusinessRecommendation {
  if (captured.bypass && decision.fact.source !== 'catalog-local')
    return { revision: captured.revision, allowed: true, key: null, reason: 'included' }
  const decided = decideAutoRecommendation(
    autoRecommendationIdentityForEntry(
      decision.fact.entry,
      decision.fact.source === 'rule-generated' || decision.fact.source === 'rule-parsed'
        ? { kind: 'rules' }
        : captured.namespace
    ),
    captured.snapshot
  )
  return {
    revision: captured.revision,
    allowed: decided.allowed,
    key: decided.key,
    reason: decided.reason
  }
}
export const CANDIDATE_GROUPS = [
  { key: 'exact', label: '显式条件相等' },
  { key: 'compatible', label: '偏好范围内候选' },
  { key: 'reference', label: '参考候选' },
  { key: 'preference-excluded', label: '偏好未纳入' },
  { key: 'example', label: '内置示例' }
] as const
export type CandidateGroupKey = (typeof CANDIDATE_GROUPS)[number]['key']
export type CandidateGroupOffsets = Readonly<Partial<Record<CandidateGroupKey, number>>>

/** Stable partition of evaluator order; no comparison, score or sort is recalculated. */
export function candidateGroupKey(
  decision: BusinessDecision,
  allowed: boolean,
  category: PartCategory | null
): CandidateGroupKey {
  const record = decision.fact.evidence.localCatalogItem as LocalCatalogItem | undefined
  if (
    decision.fact.source === 'catalog-local' &&
    record?.origin === 'embedded' &&
    record.usage === 'reference'
  )
    return 'example'
  if (!allowed) return 'preference-excluded'
  if (category !== 'mlcc') return 'compatible'
  const explicit = (decision.comparison.specMatch?.breakdown ?? []).filter(
    (item) => item.explicitlySubmitted
  )
  if (
    !decision.compatible ||
    explicit.some(
      (item) => !item.relation || item.relation === 'unknown' || item.relation === 'not-satisfied'
    )
  )
    return 'reference'
  if (explicit.length && explicit.every((item) => item.relation === 'equal')) return 'exact'
  return 'compatible'
}
export interface CandidateDisplayGroup {
  readonly key: CandidateGroupKey
  readonly label: string
  /** Available members; a partial run still has an unknown final total. */
  readonly count: number
  readonly offset: number
  readonly decisions: readonly BusinessDecision[]
}
export interface CandidateDisplayPage {
  readonly groups: readonly CandidateDisplayGroup[]
}
export interface CandidatePoolReader {
  readonly availableCount: number
  page(offset: number, limit: number): readonly BusinessDecision[]
}
/** Worker index stores only positions in the original pool, never duplicated candidate facts. */
export function buildCandidateDisplayIndex(
  pool: CandidatePoolReader,
  captured: PreferenceCapture,
  category: PartCategory | null
): ReadonlyMap<CandidateGroupKey, readonly number[]> {
  const groups = new Map<CandidateGroupKey, number[]>(CANDIDATE_GROUPS.map(({ key }) => [key, []]))
  for (let offset = 0; offset < pool.availableCount; offset += 1000) {
    pool.page(offset, 1000).forEach((decision, index) => {
      const key = candidateGroupKey(
        decision,
        recommendationForDecision(captured, decision).allowed,
        category
      )
      groups.get(key)!.push(offset + index)
    })
  }
  return groups
}
export function readCandidateDisplayPage(
  pool: CandidatePoolReader,
  index: ReadonlyMap<CandidateGroupKey, readonly number[]>,
  offsets: CandidateGroupOffsets,
  size: number
): CandidateDisplayPage {
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) throw new Error('display-page-invalid')
  const groups = CANDIDATE_GROUPS.flatMap(({ key, label }) => {
    const positions = index.get(key) ?? []
    const offset = offsets[key] ?? 0
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (positions.length && offset >= positions.length)
    )
      throw new Error('display-page-invalid')
    return positions.length
      ? [
          {
            key,
            label,
            count: positions.length,
            offset,
            decisions: positions
              .slice(offset, offset + size)
              .map((position) => pool.page(position, 1)[0])
          }
        ]
      : []
  })
  return { groups }
}

/** Read-only Worker-side decision. An incomplete scan cannot publish even a provisional winner. */
export function assessCandidatePool(
  pool: CandidatePoolReader & { complete: boolean; totalCount: number | null },
  request: CandidateRequest,
  preferred: readonly ManufacturerId[],
  captured: PreferenceCapture,
  allowDraft: boolean,
  signal: { readonly aborted: boolean },
  select?: (row: BusinessDecision) => void,
  sourceIdentity?: string | null
): PoolJudgment {
  const incomplete = { state: 'pending', reason: 'incomplete' } as const
  if (
    !pool.complete ||
    pool.totalCount !== pool.availableCount ||
    !Number.isSafeInteger(pool.availableCount) ||
    pool.availableCount < 0
  )
    return incomplete
  if (sourceIdentity === null) return { state: 'pending', reason: 'source-review-required' }
  let offset = 0
  function* permitted() {
    while (offset < pool.availableCount) {
      if (signal.aborted) return
      const limit = Math.min(1000, pool.availableCount - offset)
      const page = pool.page(offset, limit)
      if (!page.length || page.length > limit) return
      for (const row of page) {
        if (signal.aborted) return
        if (
          sourceIdentity !== undefined &&
          (row.fact.identity !== sourceIdentity || !row.eligibleForVerifiedSelection)
        )
          continue
        if (recommendationForDecision(captured, row).allowed) yield row
      }
      offset += page.length
    }
  }
  let winner: BusinessDecision | undefined
  const result = judgePermitted(
    permitted(),
    request,
    new Set(preferred),
    allowDraft && sourceIdentity === undefined,
    (row) => {
      winner = row
    }
  )
  if (signal.aborted) return { state: 'pending', reason: 'cancelled' }
  if (offset !== pool.availableCount) return incomplete
  if (winner) select?.(winner)
  return result
}

export interface AutomaticChoice {
  readonly judgment: PoolJudgment
  readonly winner?: BusinessDecision
}
