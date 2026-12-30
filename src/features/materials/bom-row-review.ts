import type { BusinessInput } from './engine'
import type { BusinessRow } from './workbench-session'

/** Input evidence is immutable. A complete current run may resolve only its own identity concern. */
export function bomRowReviewIssues(row: BusinessRow): readonly string[] {
  const eda = row.source.eda as { issues?: readonly string[] } | undefined
  const issues = new Set(eda?.issues ?? [])
  const run = row.lastRun
  if (!run || run.summary.replacementOutcome) return [...issues]
  const evidence = run.summary.inputEvidence as Readonly<Record<string, unknown>> | undefined
  if (run.state === 'completed' && typeof evidence?.automaticSourceIdentity === 'string') {
    issues.delete('manufacturer-value-review-required')
  }
  if (evidence?.footprintUnresolved === true) issues.add('footprint-unresolved')
  if (
    evidence?.automaticSourceIdentity === null &&
    !issues.has('manufacturer-value-review-required') &&
    !issues.has('footprint-unresolved')
  )
    issues.add('source-review-required')
  return [...issues]
}

export function isBomSourceRow(row: BusinessRow): boolean {
  return (
    (row.entry === 'bom' || row.entry === 'import') && typeof row.source.selectionOf !== 'string'
  )
}

export function isBomInputRow(row: BusinessRow | undefined): row is BusinessRow {
  return Boolean(
    row && isBomSourceRow(row) && (row.source.input as BusinessInput | undefined)?.kind === 'bom'
  )
}

/** An accepted pool can be retained for history without remaining the current BOM attempt. */
export function isCurrentBomRun(
  row: BusinessRow | undefined,
  runId: string,
  running: boolean
): boolean {
  const lastRun = row?.lastRun
  if (!lastRun || running || lastRun.summary.replacementOutcome || lastRun.id !== runId)
    return false
  return (
    lastRun.state === 'completed' ||
    lastRun.state === 'partial' ||
    (lastRun.state === 'failed' && lastRun.summary.outcome !== 'failed')
  )
}
