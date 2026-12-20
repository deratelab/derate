import { describe, expect, it, vi } from 'vitest'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { readCandidatePages } from '@/features/materials/candidate-pages'
import { WorkbenchSession } from '@/features/materials/workbench-session'

function pagePort() {
  return {
    page: vi.fn(async (_id: string, offset: number, limit: number) =>
      Array.from({ length: limit }, (_, n) =>
        ({ fact: { identity: String(offset + n) } }) as BusinessDecision))
  }
}

describe('ordered on-demand candidate pages', () => {
  it('requests only the first 64 candidates when an early hit ends the scan', async () => {
    const port = pagePort()
    for await (const candidates of readCandidatePages(port, { id: 'run', availableCount: 1500 }, () => {})) {
      expect(candidates[1].fact.identity).toBe('1')
      break
    }
    expect(port.page.mock.calls).toEqual([['run', 0, 64]])
  })

  it('continues at the exact next offset, retaining total order without over-reading the tail', async () => {
    const port = pagePort()
    const seen: string[] = []
    for await (const candidates of readCandidatePages(port, { id: 'run', availableCount: 1100 }, () => {})) {
      seen.push(...candidates.map((row) => row.fact.identity))
    }
    expect(port.page.mock.calls).toEqual([['run', 0, 64], ['run', 64, 1000], ['run', 1064, 36]])
    expect(seen).toEqual(Array.from({ length: 1100 }, (_, n) => String(n)))
  })

  it('rejects a stale returned page before yielding any candidates or fetching the next one', async () => {
    let live = true
    const mocked = pagePort()
    const page = vi.fn(async (...args: Parameters<typeof mocked.page>) => {
      live = false
      return mocked.page(...args)
    })
    const cursor = readCandidatePages({ page }, { id: 'old', availableCount: 2000 }, () => {
      if (!live) throw new Error('session-selection-superseded')
    })
    await expect(cursor.next()).rejects.toThrow('session-selection-superseded')
    expect(page).toHaveBeenCalledTimes(1)
  })
})

it('indexes only the held immutable session revision, preserving row identity and retiring job membership', async () => {
  const workspace = new WorkbenchSession()
  await workspace.update((doc) => ({
    ...doc,
    rows: ['physical-2', 'physical-7'].map((id) => ({
      id, entry: 'bom', source: {}, request: null, ruleEvidence: [], selection: null
    })),
    jobs: [{ id: 'run', rowIds: ['physical-7'], state: 'running', summary: {} }]
  }))
  const held = workspace.current
  expect(workspace.row('physical-7')).toBe(held.rows[1])
  expect(workspace.hasRunningRows(new Set(['physical-7']))).toBe(true)
  expect(workspace.isRunning('run')).toBe(true)
  await workspace.update((doc) => ({
    ...doc, jobs: doc.jobs.map((job) => ({ ...job, state: 'completed' }))
  }))
  expect(workspace.row('physical-7')).toBe(held.rows[1])
  expect(workspace.isRunning('run')).toBe(false)
  expect(workspace.runningJobs('physical-7')).toEqual([])
  expect(workspace.runningJobs('physical-7', held)[0]).toBe(held.jobs[0])
  await workspace.clear()
  expect(workspace.row('physical-7')).toBeUndefined()
  expect(workspace.row('physical-7', held)).toBe(held.rows[1])
})
