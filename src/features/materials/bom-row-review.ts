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
