import { describe, expect, it, vi } from 'vitest'
import { BusinessEngine, BUSINESS_POOL_BUDGET, type BusinessRun } from '@/features/materials/engine'
import { MaterialApplication } from '@/features/materials/material-application'
import { WorkbenchSession } from '@/features/materials/workbench-session'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import { parseImport, exportTable } from '@/features/materials/files/parser'
import { businessSelectionOutput } from '@/features/materials/selection-output'
import type { BusinessComputationPort } from '@/features/materials/worker-client'
const input = { kind: 'text' as const, text: '1kΩ 0603 ±1% 0.1W' }
function harness(limits = BUSINESS_POOL_BUDGET) {
  const engine = new BusinessEngine(materialRules, limits)
  const workspace = new WorkbenchSession()
  const run = vi.fn((request: BusinessRun) => engine.run(request, { aborted: false }))
  const port: BusinessComputationPort = {
    run,
    page: async (...args) => engine.page(...args),
    displayPage: async (...args) => engine.displayPage(...args),
    opaquePage: async (...args) => engine.opaquePage(...args),
    verifyTarget: async (...args) => engine.verifyTarget(...args),
    cancel: vi.fn(),
    release: async (id) => engine.release(id)
  }
  const context = {
    facts: [],
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    recommendation: { revision: 0, config: defaultAutoRecommendationConfig() },
    recommendationNamespace: { kind: 'bundled' as const }
  }
  return {
    engine,
    workspace,
    run,
    context,
    port,
    application: new MaterialApplication(workspace, port, () => context)
  }
}
function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

describe('candidate pool lifecycle against a real engine', () => {
  it('does not launch an immediately cancelled single run when the running row first becomes observable', async () => {
    const h = harness()
    const unsubscribe = h.workspace.subscribe(() => {
      const job = h.workspace.current.jobs.find((item) => item.state === 'running')
      if (job) h.application.cancel(job.rowIds[0])
    })
    await expect(h.application.submit(input)).rejects.toThrow('cancelled')
    unsubscribe()
    expect(h.run).not.toHaveBeenCalled()
    expect(h.port.cancel).toHaveBeenCalledTimes(1)
    expect(h.workspace.current.jobs[0].state).toBe('cancelled')
    expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })

  it('replaces successful batch pools in place and preserves prior evidence and pool usage on a failed replacement', async () => {
    const h = harness()
    const text = '1kΩ 0603 ±1% 0.1W\n2kΩ 0603 ±1% 0.1W'
    const ids = await h.application.submitBomText(text, 'resistor')
    const baseline = h.engine.poolUsage
    expect(baseline.bytes).toBeGreaterThan(0)
    const old = ids.map((id) => h.application.view(id)!.id)
    await h.application.runRows(ids)
    expect(h.engine.poolUsage).toEqual(baseline)
    expect(old.every((id) => !ids.some((row) => h.application.view(row)?.id === id))).toBe(true)
    for (const id of old) expect(() => h.engine.page(id, 0, 1)).toThrow('pool-not-found')

    const retained = ids.map((id) => h.application.view(id))
    const first = (await h.application.page(ids[0], 0, 1))[0]
    const started = gate(), respond = gate()
    const page = h.port.page
    h.port.page = async (...args) => {
      if (args[0] === retained[0]?.id && args[1] === 0) {
        started.open()
        await respond.wait
      }
      return page(...args)
    }
    const stale = expect(h.application.autoApply(ids[0], 'bom-default')).rejects.toThrow('session-selection-superseded')
    await started.wait
    h.run.mockRejectedValueOnce(new Error('worker-fault'))
    await expect(h.application.runRows(ids)).rejects.toThrow('worker-fault')
    respond.open()
    await stale
    expect(h.workspace.current.rows[0].selection).toBeNull()
    expect(h.workspace.current.jobs.at(-1)).toMatchObject({
      state: 'failed', summary: { total: 2, failed: 1, unprocessed: 1, complete: false }
    })
    expect(h.workspace.current.rows.map((row) => row.lastRun?.summary.replacementOutcome)).toEqual(['failed', 'unprocessed'])
    expect(ids.map((id) => h.application.view(id))).toEqual(retained)
    expect(await h.application.autoApply(ids[0], 'bom-default')).toEqual({ outcome: 'blocked', checked: 0 })
    expect((await h.application.page(ids[0], 0, 1))[0].fact.identity).toBe(first.fact.identity)
    expect(h.engine.poolUsage).toEqual(baseline)
    expect(await h.application.submitBomText(text, 'resistor')).toEqual(ids)
    expect(h.workspace.current.rows.map((row) => row.lastRun?.summary.replacementOutcome)).toEqual([undefined, undefined])
    await h.application.clear()
    expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })

  it('detaches before a delayed release and its acknowledgement cannot erase a newer rerun', async () => {
    const h = harness()
    const { rowId, view } = await h.application.submit(input)
    const baseline = h.engine.poolUsage
    const releasing = gate(), acknowledged = gate()
    const release = h.port.release
    h.port.release = async (id) => {
      if (id === view.id) {
        releasing.open()
        await acknowledged.wait
      }
      await release(id)
    }
    const old = h.application.release(rowId)
    await releasing.wait
    expect(h.application.view(rowId)).toBeNull()
    expect(h.application.recommendationRevision(rowId)).toBeNull()
    const next = await h.application.runRow(rowId)
    expect(next.id).not.toBe(view.id)
    acknowledged.open()
    await old
    expect(h.application.view(rowId)).toBe(next)
    expect((await h.application.page(rowId, 0, 1))[0]).toBeDefined()
    expect(h.engine.poolUsage).toEqual(baseline)
    await h.application.clear()
    expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })

  it.each(['single', 'batch'] as const)(
    'reclaims an unpublished %s pool if clear wins between session publication and ownership transfer',
    async (kind) => {
      const h = harness()
      let clearing: Promise<void> | undefined
      const unsubscribe = h.workspace.subscribe(() => {
        if (!clearing && h.workspace.current.rows.some((row) => row.lastRun?.state === 'completed'))
          clearing = h.application.clear()
      })
      const pending = kind === 'single' ? h.application.submit(input)
        : h.application.submitBomText('1kΩ 0603 ±1% 0.1W', 'resistor')
      await expect(pending).rejects.toThrow('workspace-superseded')
      await clearing
      unsubscribe()
      expect(clearing).toBeDefined()
      expect(h.workspace.current.rows).toEqual([])
      expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
      const clearedId = h.run.mock.calls[0][0].id
      expect(() => h.engine.page(clearedId, 0, 1)).toThrow('pool-not-found')
    }
  )

  it('discards a delayed batch callback after clear without affecting a fresh generation', async () => {
    const h = harness()
    const ready = gate(), respond = gate()
    h.run.mockImplementationOnce(async (request) => {
      const view = await h.engine.run(request, { aborted: false })
      ready.open()
      await respond.wait
      return view
    })
    const old = h.application.submitBomText('1kΩ 0603 ±1% 0.1W', 'resistor')
    const stale = expect(old).rejects.toThrow('workspace-superseded')
    await ready.wait
    const oldId = h.run.mock.calls[0][0].id
    await h.application.clear()
    expect(h.port.cancel).toHaveBeenCalledTimes(1)
    expect(h.port.cancel).toHaveBeenCalledWith(oldId)
    const fresh = await h.application.submit(input)
    respond.open()
    await stale
    expect(h.workspace.current.rows.map((row) => row.id)).toEqual([fresh.rowId])
    expect(h.application.view(fresh.rowId)).toBe(fresh.view)
    expect(() => h.engine.page(oldId, 0, 1)).toThrow('pool-not-found')
    await h.application.dispose()
    expect(h.application.view(fresh.rowId)).toBeNull()
    expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
})

describe('bounded retained runs and immutable session branches', () => {
  it('completes 65 normal submissions and keeps the first candidates, source and selection', async () => {
    const h = harness()
    const ids: string[] = []
    for (let i = 0; i < 65; i++)
      ids.push((await h.application.submit(input, { sequence: i })).rowId)
    expect(h.workspace.current.rows).toHaveLength(65)
    expect(h.workspace.current.jobs).toHaveLength(64)
    expect(h.workspace.current.jobs.every((job) => job.state !== 'running')).toBe(true)
    const first = (await h.application.page(ids[0], 0, 8))[0]
    const last = (await h.application.page(ids[64], 0, 8))[0]
    expect(first.fact.entry.partNumber).toBe('GR0603F1KT5G00')
    expect(last.fact.entry.partNumber).toBe(first.fact.entry.partNumber)
    const selected = await h.application.addSelection(ids[0], first, '65th run review')
    expect(h.workspace.current.rows.find((row) => row.id === selected)?.selection?.trust).toBe(
      'unverified'
    )
    expect(new Set(h.run.mock.calls.map(([run]) => run.facts)).size).toBe(1)
    expect(h.engine.poolUsage.bytes).toBeGreaterThan(65 * 1024)
    await h.application.clear()
    expect(h.engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
  it.each(['paste', 'csv', 'xlsx'] as const)(
    'retains 10 physical %s rows through first/last page, choice and export',
    async (kind) => {
      const h = harness()
      let ids: readonly string[]
      if (kind === 'paste')
        ids = await h.application.submitBomText(
          Array.from({ length: 10 }, () => '1kΩ 0603 ±1% 0.1W').join('\n'),
          'resistor'
        )
      else {
        const header = ['描述', '数量', '备注']
        const rows = Array.from({ length: 10 }, (_, i) => [
          '1kΩ 0603 ±1% 0.1W',
          String(i + 1),
          '=1+1'
        ])
        const sheet = await parseImport((await exportTable(header, rows, kind)).bytes, kind)
        ids = await h.application.importSheet(
          { id: kind, name: kind, sha256: 'a'.repeat(64), format: kind, evidence: {} },
          sheet,
          'resistor'
        )
        await h.application.runRows(ids)
      }
      expect(ids).toHaveLength(10)
      for (const id of [ids[0], ids[9]]) {
        const page = await h.application.displayPage(id, {}, 1)
        expect(page.groups[0].count).toBeGreaterThan(1)
        await h.application.displayPage(id, { compatible: 1 }, 1)
        const candidate = (await h.application.page(id, 0, 8))[0]
        await h.application.addSelection(id, candidate, 'review original row')
      }
      const output = businessSelectionOutput(h.workspace.current)
      expect(output.rows).toHaveLength(2)
      const csv = new TextDecoder().decode((await exportTable(output.headers, output.rows, 'csv')).bytes)
      expect(csv).toContain('GR0603F1KT5G00')
      expect(h.workspace.current.rows.find((row) => row.id === ids[0])?.source.rowNumber).toBe(
        kind === 'paste' ? 1 : 2
      )
      expect(h.workspace.current.rows.find((row) => row.id === ids[9])?.source.rowNumber).toBe(
        kind === 'paste' ? 10 : 11
      )
      expect(new Set(h.run.mock.calls.map(([run]) => run.facts)).size).toBe(1)
    }
  )
  it('rejects a new or explicit rerun at actual budget while preserving the prior pool and source run', async () => {
    const h = harness({ ...BUSINESS_POOL_BUDGET, bytes: 8000 })
    const first = await h.application.submit(input)
    const candidate = (await h.application.page(first.rowId, 0, 8))[0]
    const original = h.application.view(first.rowId)
    await expect(h.application.runRow(first.rowId)).rejects.toThrow('business-pool-budget-exceeded')
    expect(h.application.view(first.rowId)).toBe(original)
    expect((await h.application.page(first.rowId, 0, 8))[0].fact.identity).toBe(
      candidate.fact.identity
    )
    await expect(h.application.submit(input)).rejects.toThrow('business-pool-budget-exceeded')
    expect(h.workspace.current.rows.find((row) => row.id === first.rowId)?.lastRun?.id).toBe(
      original?.id
    )
  })
  it('preserves unchanged immutable row/source references on a later command', async () => {
    const h = harness()
    await h.application.submit(input)
    const before = h.workspace.current.rows[0]
    await h.application.submit(input)
    expect(h.workspace.current.rows[0]).toBe(before)
    expect(Object.isFrozen(before.source)).toBe(true)
  })
  it.each(['hole', 'extra-key', 'cycle', 'infinite', 'dangerous-key'] as const)(
    'rejects a new malformed internal branch: %s',
    async (kind) => {
      const workspace = new WorkbenchSession()
      let data: unknown = [1, 2]
      if (kind === 'hole') data = new Array(2)
      if (kind === 'extra-key') Object.assign(data as object, { extra: 3 })
      if (kind === 'cycle') {
        const cycle: Record<string, unknown> = {}
        cycle.self = cycle
        data = cycle
      }
      if (kind === 'infinite') data = Infinity
      if (kind === 'dangerous-key') data = JSON.parse('{"__proto__":1}')
      await expect(
        workspace.update((doc) => ({
          ...doc,
          rows: [
            {
              id: 'bad',
              entry: 'text',
              source: { data },
              request: null,
              ruleEvidence: [],
              selection: null
            }
          ]
        }))
      ).rejects.toThrow('session-value-invalid')
      expect(workspace.current.rows).toEqual([])
    }
  )
  it('bounds target decode evidence without evicting a previous cached target', async () => {
    const parse = vi.fn(materialRules.parse!)
    const engine = new BusinessEngine(
      { ...materialRules, parse },
      { ...BUSINESS_POOL_BUDGET, decodeBytes: 66000 }
    )
    const view = await engine.run(
      {
        id: 'decode-budget',
        input,
        facts: [],
        policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [],
        budgetMs: 30000
      },
      { aborted: false }
    )
    const first = engine.verifyTarget(view.id, 'GR0603F1KT5G00')
    let rejected = false
    for (let i = 0; i < 100; i++) {
      try {
        engine.verifyTarget(view.id, 'UNKNOWN-' + i)
      } catch (error) {
        if (String(error).includes('business-decode-budget-exceeded')) {
          rejected = true
          break
        }
      }
    }
    expect(rejected).toBe(true)
    expect(engine.verifyTarget(view.id, 'GR0603F1KT5G00').fact.identity).toBe(first.fact.identity)
    expect(
      parse.mock.calls.filter(([input]) => input.partNumber === 'GR0603F1KT5G00')
    ).toHaveLength(1)
  })
  it('charges empty retained pools and keeps their original contexts when admission is exhausted', async () => {
    const engine = new BusinessEngine(materialRules, { ...BUSINESS_POOL_BUDGET, bytes: 3000 })
    const request = {
      id: 'empty-first',
      input: { kind: 'text' as const, text: '10uH 0603' },
      facts: [],
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      budgetMs: 30000
    }
    const first = await engine.run(request, { aborted: false })
    expect(first.availableCount).toBe(0)
    expect(engine.poolUsage.bytes).toBeGreaterThan(1024)
    await engine.run({ ...request, id: 'empty-second' }, { aborted: false })
    await expect(engine.run({ ...request, id: 'empty-third' }, { aborted: false })).rejects.toThrow(
      'business-pool-budget-exceeded'
    )
    expect(engine.page(first.id, 0, 8)).toEqual([])
  })
  it('releases only the failed run decode charges while another run remains in flight', async () => {
    let entered = false
    const heldSignal = { aborted: false }
    const failedSignal = { aborted: false }
    const rule = {
      ...materialRules.rules[0],
      plan: () => [{ fields: {}, defaults: [] }],
      *generateChunked() {
        entered = true
        for (let i = 0; i < 1000; i++) yield { candidates: [], rejected: [], totalCount: 0 }
      }
    }
    const registry = {
      ...materialRules,
      rules: [rule],
      parse: (input: Parameters<NonNullable<typeof materialRules.parse>>[0]) => {
        const parsed = materialRules.parse!(input)
        if (input.partNumber === 'GR0603F1KT5G00') failedSignal.aborted = true
        return parsed
      }
    }
    const engine = new BusinessEngine(registry)
    const request = {
      facts: [],
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      budgetMs: 30000
    }
    const held = engine.run({ ...request, id: 'held', input }, heldSignal)
    const stopped = expect(held).rejects.toThrow('cancelled')
    await vi.waitFor(() => expect(entered).toBe(true))
    const before = engine.poolUsage.bytes
    await expect(
      engine.run(
        { ...request, id: 'failed', input: { kind: 'parse', partNumber: 'GR0603F1KT5G00' } },
        failedSignal
      )
    ).rejects.toThrow('cancelled')
    expect(engine.poolUsage.bytes).toBe(before)
    heldSignal.aborted = true
    await stopped
  })
})


describe('BOM feedback: paste batch identity and default generated draft', () => {
  const raw = '电阻,29.4Kohm,1%,0201,50mW,25V,RCO201FR-0729K4L'
  it('keeps repeated physical lines but coalesces concurrent and repeated submission of the same draft', async () => {
    const h = harness()
    const text = raw + '\n\n' + raw
    const [first, concurrent] = await Promise.all([
      h.application.submitBomText(text, null), h.application.submitBomText(text, null)
    ])
    expect(concurrent).toEqual(first)
    expect(first).toHaveLength(2)
    expect(h.workspace.current.rows.map(row => row.source.rowNumber)).toEqual([1, 3])
    expect(h.run).toHaveBeenCalledTimes(2)
    expect(await h.application.autoApply(first[0], 'bom-default')).toEqual({ outcome: 'drafted', checked: 1 })
    const selected = h.workspace.current.rows[0].selection
    expect(selected).toMatchObject({ trust: 'unverified', manual: false, recommended: false,
      fact: { source: 'rule-generated', entry: { partNumber: 'GR0201F29K4TBG00', specs: { resistance: '29400 Ω' } } } })
    expect(selected).not.toHaveProperty('receiptId')
    expect(selected).not.toHaveProperty('receipt')
    expect(h.workspace.current.rows[0].source.input).toEqual({ kind: 'bom', input: { context: 'FULL_BOM_ROW', text: raw } })
    expect(await h.application.submitBomText(text, null)).toEqual(first)
    expect(h.workspace.current.rows).toHaveLength(2)
    expect(h.run).toHaveBeenCalledTimes(4)
    expect(await h.application.autoApply(first[0], 'bom-default')).toEqual({ outcome: 'retained', checked: 0 })
    expect(h.workspace.current.rows[0].selection).toEqual(selected)
    await h.application.submitBomText('1kΩ 0603 ±1%', null)
    expect(h.workspace.current.rows).toHaveLength(3)
    await h.application.clear()
    const reset = await h.application.submitBomText(text, null)
    expect(reset).toHaveLength(2)
    expect(reset).not.toEqual(first)
  })
  it('reuses the appended row after a failed run and retries with a fresh pool', async () => {
    const h = harness()
    h.run.mockRejectedValueOnce(new Error('worker-fault'))
    await expect(h.application.submitBomText(raw, null)).rejects.toThrow('worker-fault')
    const id = h.workspace.current.rows[0].id
    expect(await h.application.submitBomText(raw, null)).toEqual([id])
    expect(h.workspace.current.rows).toHaveLength(1)
    expect(h.application.view(id)?.complete).toBe(true)
  })
})
