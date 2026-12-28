import { describe, it, expect } from 'vitest'
import {
  WorkbenchSession,
  type BusinessRow,
  type BusinessSelection
} from '@/features/materials/workbench-session'
import { catalogFactFixture } from '../catalog/record-fixture'
const { fact } = catalogFactFixture('resistor', 0, { hydrated: true })
const selection: BusinessSelection = {
  userSelection: 'selected',
  trust: 'unverified',
  manual: true,
  reason: '用户选择',
  fact,
  comparison: { hardMatched: true, capabilityReasons: [], specMatch: null }
}
const row: BusinessRow = {
  id: 'row',
  entry: 'bom',
  source: { rowNumber: 7, cells: [{ raw: 'original' }] },
  request: null,
  ruleEvidence: [],
  selection,
  lastRun: { id: 'run', state: 'completed', summary: { complete: true } }
}
const intent = { rowId: 'row', factIdentity: fact.identity, runId: 'run', automatic: false }
describe('WorkbenchSession Catalog 1.0 write guards and memory lifecycle', () => {
  it('starts empty, preserves original source and deeply freezes accepted values', async () => {
    const session = new WorkbenchSession()
    await session.update((d) => ({ ...d, rows: [row] }))
    expect(session.current.rows[0].source.rowNumber).toBe(7)
    expect(Object.isFrozen(session.current.rows[0].selection!.fact.evidence.catalogDetail)).toBe(true)
    expect(new WorkbenchSession().current.rows).toEqual([])
  })
  it('reuses immutable rows and still checks replacement rows and duplicate ids', async () => {
    const session = new WorkbenchSession()
    await session.update((doc) => ({ ...doc, rows: [row, { ...row, id: 'other' }] }))
    const first = session.row('row')!
    await session.update((doc) => ({ ...doc, rows: [first, { ...doc.rows[1], selection: null }] }))
    expect(session.row('row')).toBe(first)
    await expect(
      session.update((doc) => ({ ...doc, rows: [first, first] }))
    ).rejects.toThrow('session-identity')
    await expect(
      session.update((doc) => ({ ...doc, rows: [{ ...first, ruleEvidence: null! }] }))
    ).rejects.toThrow('session-row-invalid')
    expect(session.row('row')).toBe(first)
  })
  it('publishes a verified manual or automatic selection with stored provenance and no receipt', async () => {
    for (const automatic of [false, true]) {
      const session = new WorkbenchSession()
      await session.update((d) => ({ ...d, rows: [row] }))
      await session.applyVerified({ ...intent, automatic })
      expect(session.current.rows[0].selection).toMatchObject({
        trust: 'catalog-verified',
        manual: !automatic,
        fact: { source: 'catalog-local' }
      })
      expect(session.current.rows[0].selection).not.toHaveProperty('receipt')
      expect(session.current.rows[0].selection).not.toHaveProperty('receiptId')
    }
  })
  it.each(['clear', 'replace', 'remove', 'dispose'] as const)(
    'rejects publication after %s before the commit microtask',
    async (operation) => {
      const session = new WorkbenchSession()
      await session.update((d) => ({ ...d, rows: [row] }))
      const pending = session.applyVerified(intent),
        rejected = expect(pending).rejects.toThrow('session-selection-superseded')
      if (operation === 'clear') await session.clear()
      if (operation === 'dispose') session.dispose()
      if (operation === 'remove') await session.update((d) => ({ ...d, rows: [] }))
      if (operation === 'replace')
        await session.update((d) => ({
          ...d,
          rows: [{ ...row, selection: { ...selection, reason: 'later manual choice' } }]
        }))
      await rejected
      expect(session.current.rows.some((r) => r.selection?.trust === 'catalog-verified')).toBe(false)
    }
  )
  it.each(['draft', 'conflict', 'reference', 'identity', 'no-detail', 'opaque'] as const)(
    'rejects %s without leaving a dirty selection',
    async (kind) => {
      let candidate = selection
      if (kind === 'draft')
        candidate = {
          ...selection,
          fact: catalogFactFixture('resistor', 0, { hydrated: true, overrides: { status: 'draft' } }).fact
        }
      if (kind === 'conflict')
        candidate = {
          ...selection,
          fact: { ...fact, evidence: { ...fact.evidence, ruleConflict: { state: 'conflict' } } }
        }
      if (kind === 'reference')
        candidate = {
          ...selection,
          comparison: {
            hardMatched: true,
            capabilityReasons: [
              { field: 'power', actual: 'unknown', required: '1W', text: 'unknown' }
            ],
            specMatch: null
          }
        }
      if (kind === 'identity')
        candidate = {
          ...selection,
          fact: { ...fact, entry: { ...fact.entry, partNumber: 'forged' } }
        }
      if (kind === 'no-detail')
        candidate = {
          ...selection,
          fact: { ...fact, evidence: { ...fact.evidence, catalogDetail: undefined } }
        }
      if (kind === 'opaque')
        candidate = { ...selection, fact: { ...fact, parameterSupport: 'opaque' } }
      const session = new WorkbenchSession()
      await session.update((d) => ({ ...d, rows: [row] }))
      const before = session.current
      await expect(session.applyVerified(intent, candidate)).rejects.toThrow(
        'session-catalog-verification-required'
      )
      expect(session.current).toEqual(before)
    }
  )
  it('rejects a forged verified state through the ordinary update path', async () => {
    const session = new WorkbenchSession()
    await session.update((d) => ({ ...d, rows: [row] }))
    await expect(
      session.update((d) => ({
        ...d,
        rows: [{ ...row, selection: { ...selection, trust: 'catalog-verified' } }]
      }))
    ).rejects.toThrow('session-catalog-selection-required')
  })
  it('retains immutable verified history and refuses fabricated history', async () => {
    const session = new WorkbenchSession()
    await session.update((d) => ({ ...d, rows: [row] }))
    await session.applyVerified(intent)
    const previous = session.current.rows[0].selection!
    await session.applyVerified(intent, { ...selection, reason: 'replacement' })
    expect(session.current.rows[0].selectionHistory).toEqual([previous])
    await expect(
      session.update((d) => ({
        ...d,
        rows: d.rows.map((r) => ({ ...r, selectionHistory: [{ ...previous, reason: 'tampered' }] }))
      }))
    ).rejects.toThrow('session-history-evidence-mismatch')
  })
  it('clear cancels owned work and removes rows, sources and jobs', async () => {
    const session = new WorkbenchSession()
    let cancelled = false
    session.cancellations.set('job', () => {
      cancelled = true
    })
    await session.update((d) => ({ ...d, rows: [row] }))
    await session.clear()
    expect(cancelled).toBe(true)
    expect(session.current.rows).toEqual([])
    expect(session.current.jobs).toEqual([])
  })
})
