'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { classifyCapacity } = require('./workbench-capacity-outcomes.cjs')

const done = { summary: { completed: 88, blocked: 12, failed: 0, cancelled: 0, unprocessed: 0 }, error: null }
test('domain-level rejected rows are accounted for without a workload early stop', () => {
  assert.deepEqual(classifyCapacity(done, 'complete'), { observed: 'complete', meetsExpectation: true })
})
test('business failure and incomplete processing never count as a successful workload', () => {
  const failed = { ...done, error: 'business-pool-budget-exceeded' }
  assert.deepEqual(classifyCapacity(failed, 'complete'), { observed: 'failed', meetsExpectation: false })
  assert.deepEqual(classifyCapacity({ ...done, summary: { ...done.summary, unprocessed: 5 }, cancelRequestedAtMs: null }, 'complete'),
    { observed: 'incomplete', meetsExpectation: false })
})
test('requested cancellation requires real terminal cancellation and a successful retry', () => {
  const stopped = { summary: { cancelled: 20 }, cancelRequestedAtMs: 70, cancelLatencyMs: 47 }
  assert.equal(classifyCapacity(stopped, 'cancelled').meetsExpectation, false)
  assert.equal(classifyCapacity({ ...stopped, recoveryRows: 1 }, 'cancelled').meetsExpectation, true)
})
test('stress admission is only satisfied by explicit known rejection with no job or rows', () => {
  const safe = { error: 'batch-identities-invalid', actualRows: 0, jobState: null }
  assert.deepEqual(classifyCapacity(safe, 'rejected'), { observed: 'rejected', meetsExpectation: true })
  assert.equal(classifyCapacity({ ...safe, error: 'timeout' }, 'rejected').meetsExpectation, false)
  assert.equal(classifyCapacity({ ...safe, jobState: 'failed' }, 'rejected').meetsExpectation, false)
})
