import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import { inductorDcrWarning } from '@/domain/part-number'
import type { BusinessRunView } from '@/features/materials/engine'
import type { BomRowReason } from '@/features/materials/material-application'
import type { BusinessRow } from '@/features/materials/workbench-session'
import { bomRowReviewIssues, isCurrentBomRun } from '@/features/materials/bom-row-review'
import { placementPreventsSelection } from '@/features/materials/part-number/bom-placement'
import { selectionTone } from './businessCandidateDisplay'

type RecordedReason = Readonly<{ runId: string; issue: BomRowReason }>
const explicitReasons: ReadonlySet<string> = new Set([
  'source-review-required',
  'manufacturer-value-review-required',
  'footprint-unresolved',
  'placement-state-ambiguous',
  'placement-state-conflict',
  'quantity-reference-conflict',
  'quantity-format-unresolved',
  'reference-designator-duplicate',
  'reference-designator-unresolved',
  'comment-role-ambiguous',
  'ambiguous-core',
  'core-required',
  'voltage-required',
  'voltage-exceeded',
  'voltage-unverified',
  'zero-dcr',
  'invalid-dcr',
  'equivalent',
  'tradeoff',
  'incomparable',
  'missing-evidence',
  'unmet'
])

/** Retained pools from a failed/interrupted replacement are not a current option source. */
export function currentBomRun(
  row: BusinessRow | undefined,
  run: BusinessRunView | null | undefined,
  running: boolean
): BusinessRunView | undefined {
  return run && isCurrentBomRun(row, run.id, running) ? run : undefined
}

export function resolvedByManualChoice(reason: string): boolean {
  return reason === 'equivalent' || reason === 'tradeoff' || reason === 'incomparable'
}

/** Pure current-attempt presentation. Selection authorization remains with MaterialSelection. */
export function projectBomRowState(
  row: BusinessRow,
  run: BusinessRunView | null | undefined,
  running: boolean,
  recognized: boolean,
  recorded?: RecordedReason
) {
  const { lastRun, selection } = row
  const excluded = (row.source.eda as { excluded?: boolean } | undefined)?.excluded === true
  const placementBlocked = placementPreventsSelection(row.source)
  const sourceIssues = bomRowReviewIssues(row)
  const replacement = lastRun?.summary.replacementOutcome
  const cancelled = lastRun?.state === 'cancelled'
  const interrupted = lastRun?.state === 'interrupted'
  const partial = lastRun?.state === 'partial'
  const failed = lastRun?.state === 'failed'
  const failedAttempt = failed && lastRun.summary.outcome === 'failed'
  const completed = lastRun?.state === 'completed' && !replacement && !running
  const currentRun = currentBomRun(row, run, running)
  const verified = selection?.trust === 'catalog-verified'
  const dcrWarning = selection
    ? inductorDcrWarning(selection.fact.entry, selection.fact.evidence.invalidDcr === true)
    : null
  const reason =
    currentRun && !verified
      ? recorded && recorded.runId === lastRun?.id
        ? recorded.issue
        : typeof lastRun?.summary.reason === 'string'
          ? { reason: lastRun.summary.reason }
          : undefined
      : undefined
  // Source review precedes candidate diagnostics and remains visible even if
  // the latest run failed or a selected item has a distinct DCR warning.
  const reviewReasons: BomRowReason[] = sourceIssues.map((reason) => ({ reason }))
  if (
    reason &&
    !reviewReasons.some((issue) => issue.reason === reason.reason) &&
    reason.reason !== dcrWarning
  )
    reviewReasons.push(reason)
  const reasonCodes = [
    ...new Set([
      ...sourceIssues,
      ...(reason && explicitReasons.has(reason.reason) ? [reason.reason] : []),
      ...(dcrWarning ? [dcrWarning] : [])
    ])
  ]
  const diagnosticWarning = Boolean(
    reason && explicitReasons.has(reason.reason) && !resolvedByManualChoice(reason.reason)
  )
  const abnormal = Boolean(
    diagnosticWarning ||
      sourceIssues.length ||
      partial ||
      failed ||
      replacement ||
      cancelled ||
      interrupted ||
      dcrWarning
  )
  const pending = !excluded && (!verified || !completed || abnormal || Boolean(reason))
  const statusKey: PlainLocaleMessageKey = excluded
    ? 'materials.bom-status-dnp'
    : running
      ? 'materials.bom-status-running'
      : replacement === 'failed'
        ? 'materials.bom-status-failed-kept'
        : replacement === 'unprocessed'
          ? 'materials.bom-status-unprocessed-kept'
          : partial
            ? 'materials.bom-status-partial'
            : failed
              ? failedAttempt
                ? selection
                  ? 'materials.bom-status-failed-kept'
                  : 'materials.bom-status-failed'
                : 'materials.bom-status-blocked'
              : cancelled
                ? selection
                  ? 'materials.bom-status-cancelled-kept'
                  : 'materials.bom-status-cancelled'
                : interrupted
                  ? selection
                    ? 'materials.bom-status-unprocessed-kept'
                    : 'materials.bom-status-unprocessed'
                  : sourceIssues.length
                    ? 'materials.bom-status-review'
                    : verified && completed
                      ? 'materials.bom-status-verified'
                      : selection?.trust === 'unverified'
                        ? 'materials.bom-status-draft'
                        : selection?.trust === 'history-only'
                          ? 'materials.source-history-record'
                          : completed
                            ? 'materials.bom-status-completed'
                            : 'materials.bom-status-pending'
  return {
    statusKey,
    pending,
    abnormal,
    excluded,
    hasRun: Boolean(currentRun),
    candidateCount: currentRun?.availableCount ?? 0,
    hasSelection: Boolean(selection),
    canRun: Boolean(row.source.input),
    placementBlocked,
    trustTone:
      abnormal || !recognized
        ? ('warning' as const)
        : verified && !completed
          ? ('reference' as const)
          : selectionTone(selection),
    reviewReasons,
    reasonCodes,
    dcrWarning
  }
}
