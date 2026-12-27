import { BusinessEngine, type BusinessRun } from './engine'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
const engine = new BusinessEngine(materialRules)
const contexts = new Map<
  string,
  Pick<BusinessRun, 'facts' | 'policy' | 'preferredManufacturers' | 'catalogRules'>
>()
const snapshots = new Map<string, BusinessRun['facts']>()
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}
const jobs = new Map<string, { aborted: boolean }>()
self.onmessage = async (event: MessageEvent) => {
  const message = event.data
  if (message?.protocol !== 1) return
  if (message.operation === 'cancel') {
    const job = jobs.get(message.id)
    if (job) job.aborted = true
    return
  }
  try {
    let result: unknown
    if (message.operation === 'facts') {
      if (snapshots.has(message.id)) throw new Error('snapshot-identity-conflict')
      snapshots.set(message.id, freeze(message.facts))
      result = true
    } else if (message.operation === 'releaseFacts') {
      const facts = snapshots.get(message.id)
      if ([...contexts.values()].some((context) => context.facts === facts))
        throw new Error('snapshot-in-use')
      snapshots.delete(message.id)
      result = true
    } else if (message.operation === 'context') {
      if (contexts.has(message.id)) throw new Error('context-identity-conflict')
      const facts = snapshots.get(message.factsId)
      if (!facts) throw new Error('snapshot-not-found')
      contexts.set(
        message.id,
        freeze({
          facts,
          policy: message.policy,
          preferredManufacturers: message.preferredManufacturers,
          catalogRules: message.catalogRules
        })
      )
      result = true
    } else if (message.operation === 'releaseContext') {
      contexts.delete(message.id)
      result = true
    } else if (message.operation === 'run') {
      const context = contexts.get(message.contextId)
      if (!context) throw new Error('context-not-found')
      const run = { ...message.run, ...context } as BusinessRun
      if (jobs.has(run.id)) throw new Error('job-active')
      const signal = { aborted: false }
      jobs.set(run.id, signal)
      try {
        result = await engine.run(run, signal)
      } finally {
        jobs.delete(run.id)
      }
    } else if (message.operation === 'catalogDetails')
      result = engine.catalogDetails(
        message.id,
        message.candidateIdentity,
        message.offset,
        message.limit
      )
    else if (message.operation === 'verifyTarget')
      result = engine.verifyTarget(message.id, message.partNumber)
    else if (message.operation === 'page')
      result = engine.page(message.id, message.offset, message.limit)
    else if (message.operation === 'automaticChoice')
      result = engine.automaticChoice(message.id, message.captured, message.allowDraft)
    else if (message.operation === 'displayPage')
      result = engine.displayPage(
        message.id,
        message.captured,
        message.category,
        message.offsets,
        message.size
      )
    else if (message.operation === 'opaquePage')
      result = engine.opaquePage(message.id, message.offset, message.limit)
    else if (message.operation === 'release') {
      engine.release(message.id)
      result = true
    } else throw new Error('business-operation-invalid')
    self.postMessage({
      protocol: 1,
      epoch: message.epoch,
      requestId: message.requestId,
      ok: true,
      result
    })
  } catch (error) {
    self.postMessage({
      protocol: 1,
      epoch: message.epoch,
      requestId: message.requestId,
      ok: false,
      error: error instanceof Error ? error.message : 'business-worker-failed'
    })
  }
}
