import { equal } from '@/shared/immutable'
import type { BusinessRun, BusinessRunView } from './engine'
import type { BusinessDecision, BusinessFact } from './part-number/candidate-evaluation'
import type { PartCategory } from '@/domain/part-number'
import type {
  AutomaticChoice,
  CandidateDisplayPage,
  CandidateGroupOffsets,
  PreferenceCapture
} from './candidate-display'
import type { CatalogDetailPage } from '@/features/materials/catalog-association'
export interface BusinessComputationPort {
  run(request: BusinessRun): Promise<BusinessRunView>
  page(id: string, offset: number, limit: number): Promise<readonly BusinessDecision[]>
  automaticChoice?(
    id: string,
    captured: PreferenceCapture,
    allowDraft: boolean
  ): Promise<AutomaticChoice>
  displayPage(
    id: string,
    captured: PreferenceCapture,
    category: PartCategory | null,
    offsets: CandidateGroupOffsets,
    size: number
  ): Promise<CandidateDisplayPage>
  opaquePage(id: string, offset: number, limit: number): Promise<readonly BusinessFact[]>
  catalogDetails?(
    id: string,
    candidateIdentity: string,
    offset: number,
    limit: number
  ): Promise<CatalogDetailPage>
  verifyTarget(id: string, partNumber: string): Promise<BusinessDecision>
  cancel(id: string): void
  release(id: string): Promise<void>
  /** Drop the current transport epoch and all retained Worker data without disabling future runs. */
  reset?(): void
}
/** A fault ends one epoch. Only a new explicit run starts another Worker; old calls never replay. */
export function createBusinessWorkerClient(): BusinessComputationPort & {
  reset(): void
  dispose(): void
} {
  let worker: Worker | null = null
  let epoch = 0
  let disposed = false
  type Context = {
    id: string
    facts: BusinessRun['facts']
    signature: readonly unknown[]
    refs: number
    ready: Promise<unknown>
  }
  const runs = new Map<
    string,
    { epoch: number; context: Context; started: boolean; aborted: boolean }
  >()
  const contexts = new Map<string, Context>()
  type FactContext = { id: string; ready: Promise<unknown> }
  // Registered and retiring contexts both pin their facts until the release acknowledgement.
  const usesFacts = (facts: BusinessRun['facts']) =>
    [...contexts.values()].some((context) => context.facts === facts)
  const snapshots = new Map<BusinessRun['facts'], FactContext>()
  let latestSnapshot: FactContext | null = null
  const pending = new Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  const fault = (code: string) => {
    const old = worker
    worker = null
    epoch++
    old?.terminate()
    runs.clear()
    contexts.clear()
    snapshots.clear()
    latestSnapshot = null
    for (const job of pending.values()) {
      clearTimeout(job.timer)
      job.reject(new Error(code))
    }
    pending.clear()
  }
  const start = () => {
    if (disposed) throw new Error('business-worker-disposed')
    if (worker) return worker
    const current = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const capturedEpoch = epoch
    worker = current
    current.onerror = () => {
      if (worker === current) fault('business-worker-error')
    }
    current.onmessageerror = () => {
      if (worker === current) fault('business-worker-message-error')
    }
    current.onmessage = (event) => {
      if (worker !== current || epoch !== capturedEpoch) return
      const reply = event.data
      if (reply?.protocol !== 1 || reply.epoch !== capturedEpoch) return
      const job = pending.get(reply.requestId)
      if (!job) return
      pending.delete(reply.requestId)
      clearTimeout(job.timer)
      reply.ok ? job.resolve(reply.result) : job.reject(new Error(reply.error))
    }
    return current
  }
  const call = <T>(operation: string, args: Record<string, unknown>): Promise<T> =>
    new Promise((resolve, reject) => {
      if (disposed || !worker) {
        reject(new Error(disposed ? 'business-worker-disposed' : 'business-worker-run-unavailable'))
        return
      }
      const requestId = crypto.randomUUID()
      const timer = setTimeout(() => fault('business-worker-timeout'), 125_000)
      pending.set(requestId, { resolve: (value) => resolve(value as T), reject, timer })
      try {
        worker.postMessage({ protocol: 1, epoch, requestId, operation, ...args })
      } catch {
        fault('business-worker-transfer-error')
      }
    })
  const existing = <T>(
    id: string,
    operation: string,
    args: Record<string, unknown>
  ): Promise<T> => {
    if (runs.get(id)?.epoch !== epoch)
      return Promise.reject(new Error('business-worker-run-unavailable'))
    return call<T>(operation, { id, ...args })
  }
  const release = async (id: string): Promise<void> => {
    const run = runs.get(id)
    if (!run || run.epoch !== epoch) return
    runs.delete(id)
    const context = run.context
    const lastRun = --context.refs === 0
    try {
      if (run.started) await call('release', { id })
    } finally {
      if (lastRun) {
        // A cancel during registration must not wait for the registration reply.
        const capturedEpoch = run.epoch
        void context.ready
          .catch(() => {})
          .then(async () => {
            if (epoch !== capturedEpoch || !worker) return
            await call('releaseContext', { id: context.id })
            if (epoch !== capturedEpoch || !worker) return
            contexts.delete(context.id)
            const snapshot = snapshots.get(context.facts)
            // A fact registration cannot disappear until every context using it has
            // actually been released, even if those releases finish out of order.
            if (snapshot && !usesFacts(context.facts) && snapshot !== latestSnapshot) {
              snapshots.delete(context.facts)
              await call('releaseFacts', { id: snapshot.id })
            }
          })
          .catch(() => {})
      }
    }
  }
  return {
    async run(run) {
      if (runs.has(run.id)) throw new Error('pool-identity-conflict')
      start()
      const capturedEpoch = epoch
      const signature = [run.policy, run.preferredManufacturers, run.catalogRules?.key]
      let context = [...contexts.values()].find(
        (value) => value.refs > 0 && value.facts === run.facts && equal(value.signature, signature)
      )
      if (!context) {
        const id = crypto.randomUUID()
        let snapshot = snapshots.get(run.facts)
        if (!snapshot) {
          for (const [facts, old] of snapshots)
            if (!usesFacts(facts)) {
              snapshots.delete(facts)
              void old.ready
                .then(() => {
                  if (worker && epoch === capturedEpoch) return call('releaseFacts', { id: old.id })
                })
                .catch(() => {})
            }
          const factsId = crypto.randomUUID()
          snapshot = {
            id: factsId,
            ready: call('facts', { id: factsId, facts: run.facts })
          }
          snapshots.set(run.facts, snapshot)
        }
        latestSnapshot = snapshot
        const capturedSnapshot = snapshot
        context = {
          id,
          facts: run.facts,
          signature,
          refs: 0,
          ready: capturedSnapshot.ready.then(() =>
            context!.refs === 0
              ? true
              : call('context', {
                  id,
                  factsId: capturedSnapshot.id,
                  policy: run.policy,
                  preferredManufacturers: run.preferredManufacturers,
                  catalogRules: run.catalogRules
                })
          )
        }
        if (capturedEpoch !== epoch || !worker) {
          snapshots.clear()
          latestSnapshot = null
          await context.ready
          throw new Error('business-worker-transfer-error')
        }
        contexts.set(id, context)
      }
      const reservation = { epoch: capturedEpoch, context, started: false, aborted: false }
      context.refs++
      runs.set(run.id, reservation)
      try {
        await context.ready
        if (epoch !== capturedEpoch || runs.get(run.id) !== reservation || reservation.aborted)
          throw new Error('cancelled')
        reservation.started = true
        const view = await call<BusinessRunView>('run', {
          run: { id: run.id, input: run.input, budgetMs: run.budgetMs, reuseScope: run.reuseScope },
          contextId: context.id
        })
        if (epoch !== capturedEpoch || runs.get(run.id) !== reservation || reservation.aborted)
          throw new Error('cancelled')
        return view
      } catch (error) {
        if (capturedEpoch === epoch && runs.get(run.id) === reservation)
          await release(run.id).catch(() => {})
        throw error
      }
    },
    catalogDetails: (id, candidateIdentity, offset, limit) =>
      existing(id, 'catalogDetails', { candidateIdentity, offset, limit }),
    verifyTarget: (id, partNumber) => existing(id, 'verifyTarget', { partNumber }),
    page: (id, offset, limit) => existing(id, 'page', { offset, limit }),
    automaticChoice: (id, captured, allowDraft) =>
      existing(id, 'automaticChoice', { captured, allowDraft }),
    displayPage: (id, captured, category, offsets, size) =>
      existing(id, 'displayPage', { captured, category, offsets, size }),
    opaquePage: (id, offset, limit) => existing(id, 'opaquePage', { offset, limit }),
    cancel(id) {
      const run = runs.get(id)
      if (run?.epoch === epoch) {
        run.aborted = true
        if (run.started) worker?.postMessage({ protocol: 1, epoch, operation: 'cancel', id })
      }
    },
    release,
    reset() {
      if (!disposed) fault('cancelled')
    },
    dispose() {
      disposed = true
      fault('business-worker-disposed')
    }
  }
}
