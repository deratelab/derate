import { snapshot, type BusinessRow, type WorkbenchSession } from './workbench-session'
import type { BusinessComputationPort } from './worker-client'
import type { BusinessInput, BusinessRunView } from './engine'
import type { PreferenceCapture } from './candidate-display'
import type { CandidatePoolOwnership } from './candidate-pool-ownership'
import type { BusinessContext } from './application-context'

interface BatchSummary {
  readonly total: number
  readonly completed: number
  readonly partial: number
  readonly blocked: number
  readonly failed: number
  readonly cancelled: number
  readonly unprocessed: number
  readonly complete: boolean
}
export interface BatchResult {
  readonly completedRuns: ReadonlyMap<string, string>
  readonly summary: BatchSummary
  readonly cancelled: boolean
  readonly failure?: { readonly cause: unknown }
}
export interface BomBatchResult extends BatchResult {
  readonly rowIds: readonly string[]
  readonly textCount: number
}
interface BatchDependencies {
  readonly workspace: WorkbenchSession
  readonly computation: BusinessComputationPort
  readonly pools: CandidatePoolOwnership
  readonly captureContext: () => BusinessContext
  readonly capturePreference: (
    context: BusinessContext,
    input: BusinessInput,
    view: BusinessRunView
  ) => PreferenceCapture
  readonly assertGeneration: (generation: number) => void
  readonly isDisposed: () => boolean
}

/** Runs one ordered batch and publishes only accepted session snapshots. */
export async function executeMaterialBatch(
  {
    workspace,
    computation,
    pools,
    captureContext,
    capturePreference,
    assertGeneration,
    isDisposed
  }: BatchDependencies,
  rowIds: readonly string[],
  added: readonly BusinessRow[],
  removedIds: readonly string[] = []
): Promise<BatchResult> {
  const generation = workspace.generationToken
  if (!rowIds.length || rowIds.length > 20_000) throw new Error('batch-identities-invalid')
  const membership = new Set(rowIds)
  if (membership.size !== rowIds.length) throw new Error('batch-identities-invalid')
  const document = workspace.current
  const additions = new Map(added.map((row) => [row.id, row]))
  const requested = new Map(rowIds.map((id, index) => [id, index]))
  const originals = rowIds.map((id) => {
    const row = additions.get(id) ?? workspace.row(id, document)
    if (!row?.source.input) throw new Error('row-input-unsupported')
    return { id, input: row.source.input as BusinessInput }
  })
  if (workspace.hasRunningRows(membership, document)) throw new Error('row-run-active')
  if (removedIds.length && workspace.hasRunningRows(new Set(removedIds), document))
    throw new Error('row-run-active')
  const id = crypto.randomUUID()
  const context = captureContext()
  const completedRuns = new Map<string, string>()
  const outcomes = { completed: 0, partial: 0, blocked: 0 }
  let aborted = false
  let current = ''
  let processed = 0
  const summarize = (failed = 0, cancelled = 0): BatchSummary => ({
    total: rowIds.length,
    ...outcomes,
    failed,
    cancelled,
    unprocessed: rowIds.length - processed - failed - cancelled,
    complete: !aborted && failed === 0 && outcomes.completed === rowIds.length
  })
  const evidence = (summary: BatchSummary, count: number) => ({
    ...summary,
    processed: count,
    policy: context.policy,
    recommendationRevision: context.recommendation.revision
  })
  const assertRunning = (doc: typeof document): void => {
    assertGeneration(generation)
    if (!workspace.isRunning(id, doc)) throw new Error('workspace-superseded')
  }
  const cancel = () => {
    if (aborted) return
    aborted = true
    if (current) computation.cancel(current)
  }
  workspace.cancellations.set(id, cancel)
  type PendingRow = {
    row: (typeof originals)[number]
    view: BusinessRunView
    outcome: keyof typeof outcomes
    result: Pick<BusinessRow, 'request' | 'ruleEvidence' | 'lastRun'>
  }
  const pending = new Map<string, PendingRow>()
  let lastFlush = performance.now()
  const flush = async (): Promise<void> => {
    if (!pending.size) return
    const entries = [...pending.values()]
    const next = { ...outcomes }
    for (const { outcome } of entries) next[outcome]++
    const nextProcessed = processed + entries.length
    await workspace.update((doc) => {
      assertRunning(doc)
      return {
        ...doc,
        rows: doc.rows.map((item) => {
          const update = pending.get(item.id)
          return update ? { ...item, ...update.result } : item
        }),
        jobs: doc.jobs.map((job) =>
          job.id === id
            ? {
                ...job,
                summary: evidence(
                  { ...summarize(), ...next, unprocessed: rowIds.length - nextProcessed },
                  nextProcessed
                )
              }
            : job
        )
      }
    })
    assertGeneration(generation)
    const retired = entries.map(({ row, view }) =>
      pools.publishPool(row.id, {
        view,
        catalogKey: context.catalogRules?.key,
        preference: capturePreference(context, row.input, view)
      })
    )
    for (const { row, view, outcome } of entries)
      if (outcome === 'completed') completedRuns.set(row.id, view.id)
    pending.clear()
    processed = nextProcessed
    Object.assign(outcomes, next)
    lastFlush = performance.now()
    await Promise.allSettled(retired)
  }
  const finish = async (failure?: { cause: unknown }): Promise<BatchResult> => {
    const summary = summarize(failure ? 1 : 0, aborted ? rowIds.length - processed : 0)
    const state = aborted
      ? 'cancelled'
      : failure
        ? 'failed'
        : summary.complete
          ? 'completed'
          : summary.blocked === summary.total
            ? 'failed'
            : 'partial'
    await workspace.update((doc) => {
      assertRunning(doc)
      return {
        ...doc,
        rows: doc.rows.map((row) => {
          const index = requested.get(row.id)
          if (index === undefined || index < processed) return row
          const outcome = aborted
            ? 'cancelled'
            : index === processed && failure
              ? 'failed'
              : 'unprocessed'
          // A failed replacement or an untouched tail did not supersede its last accepted pool.
          // Keep this attempt's outcome visible without rebinding the previous candidates.
          if (!aborted && row.lastRun && pools.get(row.id)?.view.id === row.lastRun.id)
            return {
              ...row,
              lastRun: {
                ...row.lastRun,
                summary: { ...row.lastRun.summary, replacementOutcome: outcome }
              }
            }
          return {
            ...row,
            lastRun: {
              id: id + ':' + index,
              state: outcome === 'unprocessed' ? 'interrupted' : outcome,
              summary: {
                outcome,
                complete: false,
                recommendationRevision: context.recommendation.revision
              }
            }
          }
        }),
        jobs: doc.jobs.map((job) =>
          job.id === id
            ? {
                ...job,
                state,
                summary: {
                  ...evidence(summary, processed),
                  ...(failure ? { error: String(failure.cause) } : {})
                }
              }
            : job
        )
      }
    })
    return { summary, completedRuns, cancelled: aborted, ...(failure ? { failure } : {}) }
  }
  try {
    const removed = removedIds.length ? new Set(removedIds) : null
    await workspace.update((doc) => {
      const baseRows = removed ? doc.rows.filter((row) => !removed.has(row.id)) : doc.rows
      const baseJobs = removed
        ? doc.jobs.flatMap((job) => {
            const kept = job.rowIds.filter((rowId) => !removed.has(rowId))
            return kept.length ? [{ ...job, rowIds: kept }] : []
          })
        : doc.jobs
      return {
        ...doc,
        rows: added.length ? [...baseRows, ...added] : baseRows,
        jobs: [
          ...baseJobs,
          { id, rowIds: [...rowIds], state: 'running', summary: evidence(summarize(), 0) }
        ]
      }
    })
    if (removedIds.length) {
      await Promise.allSettled(removedIds.map((oldId) => pools.releaseRow(oldId)))
    }
    for (const row of originals) {
      if (aborted) break
      current = id + ':' + (processed + pending.size)
      let view: BusinessRunView
      try {
        if (context.catalogRules) {
          await pools.holdDetails(current, context.catalogRules)
          if (aborted) throw new Error('cancelled')
          assertGeneration(generation)
        }
        view = await computation.run({
          id: current,
          input: row.input,
          facts: context.facts,
          catalogRules: context.catalogRules,
          policy: context.policy,
          preferredManufacturers: context.preferredManufacturers,
          budgetMs: 30_000,
          reuseScope: id
        })
      } catch (cause) {
        await pools.retire(current).catch(() => {})
        current = ''
        await flush()
        return await finish(aborted ? undefined : { cause })
      }
      if (aborted) {
        await pools.retire(view.id).catch(() => {})
        current = ''
        break
      }
      const outcome = view.blocked ? 'blocked' : view.complete ? 'completed' : 'partial'
      const summary = snapshot({
        outcome,
        complete: outcome === 'completed',
        totalCount: view.totalCount,
        availableCount: view.availableCount,
        evaluatedCount: view.evaluatedCount,
        diagnostics: view.diagnostics,
        inputEvidence: view.inputEvidence,
        policy: context.policy,
        preferredManufacturers: context.preferredManufacturers,
        recommendationRevision: context.recommendation.revision
      })
      pending.set(row.id, {
        row,
        view,
        outcome,
        result: {
          request: view.request,
          ruleEvidence: snapshot(view.ruleEvidence) as unknown as readonly Readonly<
            Record<string, unknown>
          >[],
          lastRun: { id: view.id, state: outcome === 'blocked' ? 'failed' : outcome, summary }
        }
      })
      current = ''
      if (processed === 0 || pending.size >= 16 || performance.now() - lastFlush >= 100)
        await flush()
    }
    await flush()
    return await finish()
  } catch (error) {
    if (current) await pools.retire(current).catch(() => {})
    for (const { view } of pending.values()) await pools.retire(view.id).catch(() => {})
    if (!isDisposed() && workspace.isRunning(id)) {
      // The save itself could have failed. Never publish uncommitted row outcomes as successful.
      await workspace.update((doc) => ({
        ...doc,
        jobs: doc.jobs.map((job) =>
          job.id === id
            ? {
                ...job,
                state: aborted ? 'cancelled' : 'failed',
                summary: {
                  ...evidence(summarize(0, aborted ? rowIds.length - processed : 0), processed),
                  error: String(error)
                }
              }
            : job
        )
      }))
    }
    throw error
  } finally {
    workspace.cancellations.delete(id)
  }
}
