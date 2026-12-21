'use strict'

function classifyCapacity(stats, expected) {
  const totals = stats.summary
  const observed = !totals
    ? (stats.error && stats.actualRows === 0 ? 'rejected' : 'missing')
    : stats.error || totals.failed
      ? 'failed'
      : totals.cancelled || totals.unprocessed
        ? (stats.cancelRequestedAtMs === null ? 'incomplete' : 'cancelled')
        : 'complete'
  return {
    observed,
    meetsExpectation: expected === observed &&
      (expected !== 'cancelled' || (stats.recoveryRows === 1 && stats.cancelLatencyMs !== null)) &&
      (expected !== 'rejected' || (
        stats.jobState === null && stats.actualRows === 0 &&
        /(?:batch-identities-invalid|session-limit)/.test(stats.error)
      ))
  }
}
module.exports = { classifyCapacity }
