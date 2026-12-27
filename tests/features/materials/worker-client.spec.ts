import { defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createBusinessWorkerClient } from '@/features/materials/worker-client'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { BusinessRun } from '@/features/materials/engine'
type Message = {
  operation: string
  epoch: number
  requestId: string
  id?: string
  facts?: BusinessRun['facts']
  run?: { id: string }
  [key: string]: unknown
}
class FakeWorker {
  static instances: FakeWorker[] = []
  messages: Message[] = []
  terminated = false
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onmessageerror: (() => void) | null = null
  constructor() {
    FakeWorker.instances.push(this)
  }
  postMessage(message: Message) {
    this.messages.push(message)
    if (['release', 'releaseContext', 'releaseFacts'].includes(message.operation))
      queueMicrotask(() => this.reply(message))
  }
  terminate() {
    this.terminated = true
  }
  reply(message: Message, result: unknown = true) {
    this.onmessage?.({
      data: { protocol: 1, epoch: message.epoch, requestId: message.requestId, ok: true, result }
    })
  }
}
const tick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const facts: BusinessRun['facts'] = Object.freeze([])
const run = (id: string, revision = 0): BusinessRun => ({
  id,
  input: { kind: 'text', text: '1kΩ' },
  facts,
  policy: createAllEnabledPolicySnapshot(revision),
  preferredManufacturers: [],
  budgetMs: 30000
})
async function register(worker: FakeWorker) {
  const snapshot = worker.messages.find((m) => m.operation === 'facts')!
  worker.reply(snapshot)
  await tick()
  const context = worker.messages.find((m) => m.operation === 'context')!
  if (context) worker.reply(context)
  await tick()
}
beforeEach(() => {
  FakeWorker.instances = []
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
describe('Worker immutable snapshots and epochs', () => {
  it('releases old contexts before freeing their snapshot after a newer snapshot is loaded', async () => {
    const client = createBusinessWorkerClient(),
      a = client.run(run('a')),
      worker = FakeWorker.instances[0]
    await register(worker)
    worker.reply(worker.messages.find((m) => m.operation === 'run')!, { id: 'a' })
    await a
    const b = client.run({ ...run('b'), facts: Object.freeze([]) })
    worker.reply(worker.messages.filter((m) => m.operation === 'facts').at(-1)!)
    await tick()
    worker.reply(worker.messages.filter((m) => m.operation === 'context').at(-1)!)
    await tick()
    worker.reply(worker.messages.find((m) => m.run?.id === 'b')!, { id: 'b' })
    await b
    await client.release('a')
    await tick()
    const operations = worker.messages.map((m) => m.operation)
    expect(operations.indexOf('releaseContext')).toBeGreaterThan(-1)
    expect(operations.indexOf('releaseFacts')).toBeGreaterThan(operations.indexOf('releaseContext'))
    client.dispose()
  })
  it('transfers a snapshot once while different preference contexts and BOM rows reuse it', async () => {
    const client = createBusinessWorkerClient()
    const a = client.run(run('a')),
      b = client.run(run('b', 1)),
      worker = FakeWorker.instances[0]
    expect(worker.messages.filter((m) => m.operation === 'facts')).toHaveLength(1)
    worker.reply(worker.messages[0])
    await tick()
    const contexts = worker.messages.filter((m) => m.operation === 'context')
    expect(contexts).toHaveLength(2)
    contexts.forEach((m) => worker.reply(m))
    await tick()
    worker.messages
      .filter((m) => m.operation === 'run')
      .forEach((m) => worker.reply(m, { id: m.run!.id }))
    await expect(a).resolves.toMatchObject({ id: 'a' })
    await expect(b).resolves.toMatchObject({ id: 'b' })
    expect(
      worker.messages.filter((m) => m.operation === 'context').every((m) => !('facts' in m))
    ).toBe(true)
    expect(
      worker.messages.filter((m) => m.operation === 'run').every((m) => !('facts' in m.run!))
    ).toBe(true)
    await client.release('a')
    await client.release('b')
    // Release acknowledgements are asynchronous; the subsequent run uses its existing facts registration.
    const c = client.run(run('c', 2))
    await tick()
    worker.messages
      .filter((m) => m.operation === 'context')
      .slice(2)
      .forEach((m) => worker.reply(m))
    await tick()
    const message = worker.messages.find((m) => m.operation === 'run' && m.run?.id === 'c')!
    worker.reply(message, { id: 'c' })
    await c
    expect(worker.messages.filter((m) => m.operation === 'facts')).toHaveLength(1)
    client.dispose()
  })
  it('shares in-flight registration and rejects duplicate run IDs', async () => {
    const client = createBusinessWorkerClient(),
      a = client.run(run('same')),
      b = client.run(run('other'))
    await expect(client.run(run('same'))).rejects.toThrow('pool-identity-conflict')
    const worker = FakeWorker.instances[0]
    await register(worker)
    expect(worker.messages.filter((m) => m.operation === 'context')).toHaveLength(1)
    worker.messages
      .filter((m) => m.operation === 'run')
      .forEach((m) => worker.reply(m, { id: m.run!.id }))
    await expect(a).resolves.toMatchObject({ id: 'same' })
    await expect(b).resolves.toMatchObject({ id: 'other' })
    client.dispose()
  })
  it('retires a shared context exactly once when its pools release concurrently', async () => {
    const client = createBusinessWorkerClient()
    try {
      const a = client.run(run('a'))
      const b = client.run(run('b'))
      const worker = FakeWorker.instances[0]
      await register(worker)
      expect(worker.messages.filter(m => m.operation === 'context')).toHaveLength(1)
      for (const request of worker.messages.filter(m => m.operation === 'run'))
        worker.reply(request, { id: request.run!.id })
      await Promise.all([a, b])
      await Promise.all([client.release('a'), client.release('b')])
      expect(worker.messages.filter(m => m.operation === 'releaseContext')).toHaveLength(1)
      expect(worker.messages.filter(m => m.operation === 'releaseFacts')).toHaveLength(0)

      const c = client.run(run('c'))
      await tick()
      expect(worker.messages.filter(m => m.operation === 'facts')).toHaveLength(1)
      const contexts = worker.messages.filter(m => m.operation === 'context')
      expect(contexts).toHaveLength(2)
      worker.reply(contexts[1])
      await tick()
      worker.reply(worker.messages.find(m => m.run?.id === 'c')!, { id: 'c' })
      await expect(c).resolves.toEqual({ id: 'c' })
    } finally {
      client.dispose()
    }
  })

  it('cancels during facts registration without starting a context or replaying the run', async () => {
    const client = createBusinessWorkerClient(),
      pending = client.run(run('old')),
      rejected = expect(pending).rejects.toThrow('cancelled'),
      worker = FakeWorker.instances[0]
    client.cancel('old')
    await client.release('old')
    worker.reply(worker.messages[0])
    await rejected
    expect(worker.messages.some((m) => m.operation === 'run')).toBe(false)
    client.dispose()
  })
  it('rejects stale senders and epochs even when a reply targets a live request ID', async () => {
    const client = createBusinessWorkerClient()
    try {
      const failed = expect(client.run(run('old'))).rejects.toThrow('business-worker-error')
      const old = FakeWorker.instances[0]
      await register(old)
      old.onerror!()
      await failed
      const pending = client.run(run('current'))
      const active = FakeWorker.instances[1]
      await register(active)
      const request = active.messages.find(m => m.operation === 'run')!
      old.reply(request, { id: 'stale-worker' })
      active.reply({ ...request, epoch: old.messages[0].epoch }, { id: 'stale-epoch' })
      active.reply(request, { id: 'current' })
      await expect(pending).resolves.toEqual({ id: 'current' })
    } finally {
      client.dispose()
    }
  })

  it('retires loaded pools and rejects in-flight run and page calls on reset', async () => {
    const client = createBusinessWorkerClient()
    try {
      const done = client.run(run('loaded'))
      const old = FakeWorker.instances[0]
      await register(old)
      old.reply(old.messages.find(m => m.run?.id === 'loaded')!, { id: 'loaded' })
      await done
      const page = expect(client.page('loaded', 0, 1)).rejects.toThrow('cancelled')
      const pending = expect(client.run(run('pending'))).rejects.toThrow('cancelled')
      await tick()
      expect(old.messages.some(m => m.operation === 'page')).toBe(true)
      expect(old.messages.some(m => m.run?.id === 'pending')).toBe(true)
      const staleListener = old.onmessage!
      client.reset()
      await Promise.all([page, pending])
      expect(old.terminated).toBe(true)
      await expect(client.page('loaded', 0, 1)).rejects.toThrow('business-worker-run-unavailable')
      expect(FakeWorker.instances).toHaveLength(1)

      const rerun = client.run(run('loaded'))
      const fresh = FakeWorker.instances[1]
      expect(fresh.messages.filter(m => m.operation === 'facts')).toHaveLength(1)
      expect(fresh.messages[0].facts).toEqual(facts)
      await register(fresh)
      const request = fresh.messages.find(m => m.run?.id === 'loaded')!
      staleListener({
        data: { protocol: 1, epoch: request.epoch, requestId: request.requestId, ok: true, result: { id: 'stale-sender' } }
      })
      fresh.reply({ ...request, epoch: old.messages[0].epoch }, { id: 'stale-epoch' })
      fresh.reply(request, { id: 'loaded' })
      await expect(rerun).resolves.toEqual({ id: 'loaded' })
      expect(fresh.messages.some(m => m.run?.id === 'pending')).toBe(false)
    } finally {
      client.dispose()
    }
  })

  it('resets lazily before first use and cannot reopen a disposed client', async () => {
    const client = createBusinessWorkerClient()
    client.reset()
    expect(FakeWorker.instances).toHaveLength(0)
    const rejected = expect(client.run(run('registering'))).rejects.toThrow('cancelled')
    const worker = FakeWorker.instances[0]
    expect(worker.messages.map(m => m.operation)).toEqual(['facts'])
    client.reset()
    worker.reply(worker.messages[0])
    await rejected
    expect(worker.terminated).toBe(true)
    expect(worker.messages.map(m => m.operation)).toEqual(['facts'])
    client.dispose()
    client.reset()
    await expect(client.run(run('disposed'))).rejects.toThrow('business-worker-disposed')
    expect(FakeWorker.instances).toHaveLength(1)
  })

  it('recovers only on an explicit new run after the first postMessage fails', async () => {
    const original = FakeWorker.prototype.postMessage
    let first = true
    vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementation(function (
      this: FakeWorker,
      message
    ) {
      if (first) {
        first = false
        throw new Error('clone failed')
      }
      original.call(this, message)
    })
    const client = createBusinessWorkerClient()
    await expect(client.run(run('broken'))).rejects.toThrow('business-worker-transfer-error')
    const next = client.run(run('new')),
      fresh = FakeWorker.instances[1]
    await register(fresh)
    fresh.reply(fresh.messages.find((m) => m.operation === 'run')!, { id: 'new' })
    await expect(next).resolves.toMatchObject({ id: 'new' })
    client.dispose()
    vi.restoreAllMocks()
  })
  it.each(['onerror', 'onmessageerror', 'timeout'] as const)(
    'ends one epoch on %s without replaying old calls',
    async (fault) => {
      if (fault === 'timeout') vi.useFakeTimers()
      const client = createBusinessWorkerClient(),
        pending = client.run(run('old')),
        rejected = expect(pending).rejects.toThrow(),
        old = FakeWorker.instances[0]
      if (fault === 'timeout') await vi.advanceTimersByTimeAsync(125000)
      else old[fault]?.()
      await rejected
      expect(old.terminated).toBe(true)
      await expect(client.page('old', 0, 1)).rejects.toThrow('business-worker-run-unavailable')
      const next = client.run(run('new')),
        fresh = FakeWorker.instances[1]
      await register(fresh)
      fresh.reply(fresh.messages.find((m) => m.operation === 'run')!, { id: 'new' })
      await next
      expect(fresh.messages.some((m) => m.run?.id === 'old')).toBe(false)
      client.dispose()
    }
  )
})

it('requests an automatic choice by retained run and preference without transferring candidate pages', async () => {
  const client = createBusinessWorkerClient()
  const active = client.run(run('choice'))
  const worker = FakeWorker.instances[0]
  await register(worker)
  worker.reply(worker.messages.find((item) => item.operation === 'run')!, { id: 'choice' })
  await active
  const captured = { namespace: { kind: 'bundled' }, revision: 7, bypass: false,
    snapshot: { revision: 7, config: defaultAutoRecommendationConfig() } } as const
  const result = client.automaticChoice!('choice', captured, true)
  await tick()
  const message = worker.messages.at(-1)!
  expect(message).toMatchObject({ operation: 'automaticChoice', id: 'choice', captured, allowDraft: true })
  expect(worker.messages.some((item) => item.operation === 'page')).toBe(false)
  const pending = { judgment: { state: 'pending', reason: 'missing-evidence', field: 'power' } }
  worker.reply(message, pending)
  expect(await result).toEqual(pending)
  await client.release('choice')
  client.dispose()
})
