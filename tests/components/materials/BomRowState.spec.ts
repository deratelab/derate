// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { projectBomRowState } from '@/views/tools/part-number/panels/bomRowState'
import { pendingReason } from '@/views/tools/part-number/panels/bomMessages'
import { setLocale, locale } from '@/composables/useLocale'
import type { BusinessRow, BusinessSelection } from '@/features/materials/workbench-session'
import type { BusinessRunView } from '@/features/materials/engine'
import { catalogFactFixture } from '../../features/catalog/record-fixture'

const fact = catalogFactFixture('resistor').fact
const selection: BusinessSelection = {
  userSelection: 'selected',
  trust: 'catalog-verified',
  manual: false,
  fact,
  reason: 'synthetic',
  comparison: { hardMatched: true, capabilityReasons: [], specMatch: null }
}
const view: BusinessRunView = {
  id: 'run',
  request: { category: 'resistor', textTokens: [], capability: {} },
  blocked: false,
  complete: true,
  totalCount: 1,
  availableCount: 1,
  opaqueCount: 0,
  evaluatedCount: 1,
  diagnostics: [],
  ruleEvidence: [],
  inputEvidence: {}
}
const row: BusinessRow = {
  id: 'row',
  entry: 'bom',
  source: { input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '10kΩ 0603' } } },
  request: view.request,
  ruleEvidence: [],
  selection,
  lastRun: { id: 'run', state: 'completed', summary: { complete: true } }
}

it.each([
  ['completed', {}, false, 'materials.bom-status-verified', false, false, 'verified', true],
  ['completed', {}, true, 'materials.bom-status-running', true, false, 'reference', false],
  ['partial', {}, false, 'materials.bom-status-partial', true, true, 'warning', true],
  [
    'failed',
    { outcome: 'failed' },
    false,
    'materials.bom-status-failed-kept',
    true,
    true,
    'warning',
    false
  ],
  [
    'failed',
    { outcome: 'blocked' },
    false,
    'materials.bom-status-blocked',
    true,
    true,
    'warning',
    true
  ],
  ['cancelled', {}, false, 'materials.bom-status-cancelled-kept', true, true, 'warning', false],
  ['interrupted', {}, false, 'materials.bom-status-unprocessed-kept', true, true, 'warning', false],
  [
    'completed',
    { replacementOutcome: 'failed' },
    false,
    'materials.bom-status-failed-kept',
    true,
    true,
    'warning',
    false
  ],
  [
    'completed',
    { replacementOutcome: 'unprocessed' },
    false,
    'materials.bom-status-unprocessed-kept',
    true,
    true,
    'warning',
    false
  ]
] as const)(
  'projects the current attempt %s/%j, not prior trust',
  (state, summary, running, statusKey, pending, abnormal, trustTone, hasRun) => {
    expect(
      projectBomRowState({ ...row, lastRun: { id: 'run', state, summary } }, view, running, true)
    ).toMatchObject({
      statusKey,
      pending,
      abnormal,
      trustTone,
      hasRun,
      candidateCount: hasRun ? 1 : 0,
      hasSelection: true,
      canRun: true
    })
  }
)

  it('distinguishes draft, history, clean evaluated, unprocessed and assembly restrictions', () => {
  for (const [trust, manual, statusKey] of [
    ['unverified', false, 'materials.bom-status-draft'],
    ['unverified', true, 'materials.bom-status-selected-unverified'],
    ['history-only', false, 'materials.source-history-record']
  ] as const) {
    expect(
      projectBomRowState({ ...row, selection: { ...selection, trust, manual } }, view, false, true)
    ).toMatchObject({ statusKey, pending: true, abnormal: false })
  }
  expect(projectBomRowState({ ...row, selection: null }, view, false, true)).toMatchObject({
    statusKey: 'materials.bom-status-completed',
    pending: true,
    abnormal: false
  })
  expect(
    projectBomRowState({ ...row, selection: null, lastRun: undefined }, undefined, false, true)
  ).toMatchObject({ statusKey: 'materials.bom-status-pending', pending: true, hasRun: false })
  expect(
    projectBomRowState(
      { ...row, source: { eda: { excluded: true, issues: [] } } },
      undefined,
      false,
      true
    )
  ).toMatchObject({
    statusKey: 'materials.bom-status-dnp',
    pending: false,
    excluded: true,
    placementBlocked: true,
    canRun: false
  })
  expect(
    projectBomRowState(
      { ...row, source: { ...row.source, eda: { issues: ['placement-state-ambiguous'] } } },
      view,
      false,
      true
    )
  ).toMatchObject({
    pending: true,
    abnormal: true,
    placementBlocked: true,
    reasonCodes: ['placement-state-ambiguous']
  })
})

it('orders source issues before current reason and ignores old or resolved identity reasons', () => {
  const unresolved = {
    ...row,
    selection: null,
    source: {
      ...row.source,
      eda: {
        issues: [
          'manufacturer-value-review-required',
          'reference-designator-duplicate',
          'quantity-reference-conflict'
        ]
      }
    }
  }
  const resolved = {
    ...unresolved,
    lastRun: {
      id: 'run',
      state: 'completed' as const,
      summary: { inputEvidence: { automaticSourceIdentity: fact.identity } }
    }
  }
  const current = { runId: 'run', issue: { reason: 'missing-evidence', field: 'power' } }
  const projected = projectBomRowState(resolved, view, false, true, current)
  expect(projected.reasonCodes).toEqual([
    'reference-designator-duplicate',
    'quantity-reference-conflict',
    'missing-evidence'
  ])
  expect(projected.reviewReasons).toEqual([
    { reason: 'reference-designator-duplicate' },
    { reason: 'quantity-reference-conflict' },
    { reason: 'missing-evidence', field: 'power' }
  ])
  expect(
    projectBomRowState(resolved, view, false, true, { ...current, runId: 'old' }).reasonCodes
  ).toEqual(['reference-designator-duplicate', 'quantity-reference-conflict'])
  expect(
    projectBomRowState(
      {
        ...resolved,
        lastRun: {
          ...resolved.lastRun,
          summary: { ...resolved.lastRun.summary, replacementOutcome: 'failed' }
        }
      },
      view,
      false,
      true,
      current
    ).reasonCodes
  ).toEqual([
    'manufacturer-value-review-required',
    'reference-designator-duplicate',
    'quantity-reference-conflict'
  ])
  expect(
    projectBomRowState({ ...resolved, selection }, view, false, true, current).reasonCodes
  ).toEqual(['reference-designator-duplicate', 'quantity-reference-conflict'])
})

it('localizes each individual source issue with a specific actionable message', () => {
  const previous = locale.value
  const cases = [
    ['quantity-reference-conflict', '数量与位号', 'Quantity conflicts'],
    ['quantity-format-unresolved', '数量格式', 'Quantity format'],
    ['reference-designator-duplicate', '位号重复', 'Duplicate or overlapping'],
    ['reference-designator-unresolved', '位号格式', 'Reference designator format'],
    ['comment-role-ambiguous', 'Comment 列语义', 'Comment column mapping']
  ] as const
  try {
    for (const [reason, zh, en] of cases) {
      setLocale('zh-CN')
      expect(pendingReason({ reason })).toContain(zh)
      setLocale('en-US')
      expect(pendingReason({ reason })).toContain(en)
      expect(pendingReason({ reason })).not.toMatch(/[\u4e00-\u9fff]/)
    }
  } finally {
    setLocale(previous)
  }
})
