import { t } from '@/composables/useLocale'
import type { BomRowReason, MaterialApplication } from '@/features/materials/material-application'
import type { BomBatchResult } from '@/features/materials/material-batch'
import { materialErrorMessage } from '../materialFeedback'
import { fieldLabelOf } from './businessCandidateDisplay'

type Publication = Pick<
  Awaited<ReturnType<MaterialApplication['applyBomRows']>>,
  'drafted' | 'selected' | 'retained' | 'blocked' | 'exhausted' | 'failed' | 'firstReason'
>
export function publicationSummary({
  drafted,
  selected,
  retained,
  blocked,
  exhausted,
  failed,
  firstReason
}: Publication): Publication {
  return { drafted, selected, retained, blocked, exhausted, failed, firstReason }
}

export function pendingReason({ reason, field }: BomRowReason): string {
  const label = field === 'power' ? t('materials.rated-power') : field && fieldLabelOf(field)
  switch (reason) {
    case 'quantity-reference-conflict':
      return t('materials.bom-review-quantity-conflict')
    case 'quantity-format-unresolved':
      return t('materials.bom-review-quantity-format')
    case 'reference-designator-duplicate':
      return t('materials.bom-review-designator-duplicate')
    case 'reference-designator-unresolved':
      return t('materials.bom-review-designator-format')
    case 'comment-role-ambiguous':
      return t('materials.bom-review-comment-role')
    case 'core-required':
      return t('materials.diagnostic-missing-core')
    case 'source-review-required':
    case 'manufacturer-value-review-required':
      return t('materials.source-identity-review')
    case 'footprint-unresolved':
      return t('materials.footprint-review')
    case 'placement-state-ambiguous':
    case 'placement-state-conflict':
      return t('materials.placement-review')
    case 'ambiguous-core':
      return t('materials.confirm-the-resistance-unit-before-selecting')
    case 'voltage-required':
      return t('materials.confirm-the-required-voltage-rating')
    case 'voltage-exceeded':
      return t('materials.working-voltage-exceeds-the-reference-limit')
    case 'voltage-unverified':
      return t('materials.check-the-working-voltage-limit')
    case 'zero-dcr':
      return t('materials.review-the-zero-dcr-in-the-catalog')
    case 'invalid-dcr':
      return t('materials.invalid-catalog-dcr')
    case 'equivalent':
      return t('materials.choose-between-equivalent-candidates')
    case 'tradeoff':
    case 'incomparable':
      return t('materials.compare-the-tradeoffs-before-selecting')
    case 'missing-evidence':
      return label
        ? t('materials.is-unknown-check-the-specification', { label: String(label) })
        : t('materials.candidate-specifications-are-incomplete')
    case 'unmet':
      return label
        ? t('materials.does-not-meet-the-requirement', { label: String(label) })
        : t('materials.candidates-do-not-meet-the-requirements')
    default:
      return t('materials.row-blocked-or-candidate-pool-incomplete')
  }
}

export function matchNotice({
  summary: s,
  textCount
}: Pick<BomBatchResult, 'summary' | 'textCount'>): string {
  if (!s.total) return t('materials.no-bom-rows-to-match')
  if (!s.complete)
    return t(
      'materials.bom-matching-incomplete-total-completed-partial-blocked-failed-cancelled-unprocessed',
      {
        total: String(s.total),
        completed: String(s.completed),
        partial: String(s.partial),
        blocked: String(s.blocked),
        failed: String(s.failed),
        cancelled: String(s.cancelled),
        unprocessed: String(s.unprocessed)
      }
    )
  const imported = s.total - textCount
  if (textCount && imported)
    return t('materials.bom-matching-complete-pasted-imported', {
      textCount: String(textCount),
      imported: String(imported)
    })
  return textCount
    ? t('materials.pasted-bom-match-complete', { count: String(textCount) })
    : t('materials.imported-bom-match-complete', { count: String(imported) })
}

export function publicationNotice(
  result: Publication,
  batch?: Pick<BomBatchResult, 'summary' | 'textCount'>
): string {
  const { drafted, selected, retained, blocked, exhausted, failed, firstReason } = result
  const reason = firstReason && pendingReason(firstReason)
  if (!batch)
    return (
      t('materials.automatic-selection-summary', {
        selected: String(selected),
        exhausted: String(exhausted),
        blocked: String(blocked),
        retained: String(retained),
        failed: String(failed)
      }) + (reason ? t('materials.publication-reason-suffix', { reason: String(reason) }) : '')
    )
  const parts = [t('materials.drafts-filled', { drafted: String(drafted) })]
  if (selected) parts.push(t('materials.verified-selections', { selected: String(selected) }))
  if (retained) parts.push(t('materials.retained', { retained: String(retained) }))
  if (blocked) parts.push(t('materials.blocked', { blocked: String(blocked) }))
  if (exhausted) parts.push(t('materials.no-eligible-candidate', { exhausted: String(exhausted) }))
  if (failed) parts.push(t('materials.failed', { failed: String(failed) }))
  if (reason) parts.push(reason)
  return (
    matchNotice(batch) +
    t('materials.publication-summary-suffix', {
      parts: String(parts.join(t('materials.publication-summary-separator')))
    })
  )
}

export function stoppedNotice(stopped: string, count: number): string {
  const cause =
    stopped === 'cancelled'
      ? t('materials.bom-status-cancelled')
      : stopped === 'batch-failed'
        ? t('materials.batch-failed')
        : stopped === 'context-changed-rerun-required'
          ? t('materials.matching-settings-changed-run-matching-again')
          : materialErrorMessage(stopped)
  return t('materials.automatic-selection-stopped-unprocessed', {
    count: String(count),
    cause: String(cause)
  })
}
