import { Worker } from 'node:worker_threads'
import { isRecord as object } from '../shared/tool-contract'
import { catalogBridgeErrorCode, type CatalogBatchRequest, type CatalogBatchResult } from './catalog-bridge'

type Json = Record<string, unknown>
export interface IsolatedToolContext {
  readonly deadline: number
  readonly signal: AbortSignal
  readonly id: string | number
  readonly modern: boolean
  readonly operationToken?: number
}
export interface WorkerJob {
  readonly kind: 'derate-mcp-tool'
  readonly token: number
  readonly name: string
  readonly args: Json
  readonly deadline: number
  readonly id: string | number
  readonly modern: boolean
}
export interface WorkerCatalogPort {
  read(input: CatalogBatchRequest, context: { deadline: number; signal: AbortSignal; rpcId: string | number; operationToken?: number }): Promise<CatalogBatchResult>
}
const MAX_JOBS_PER_WORKER = 64

type Active = {
  worker: Worker
  token: number
  context: IsolatedToolContext
  controller: AbortController
  resolve: (result: Json) => void
  reject: (error: Error) => void
  cancel: () => void
  timer: ReturnType<typeof setTimeout>
  catalogWork?: Promise<void>
  catalogPending: boolean
  done: boolean
}

/** One serial computation owner per MCP server. No worker/bridge is shared
 * across sessions; cancellation or a malformed job retires the whole worker.
 * Only a successful, fully settled operation can reuse it. */
export function createToolWorker(entryFile: string, catalog: WorkerCatalogPort) {
  let worker: Worker | undefined
  let active: Active | undefined
  let activeTask: Promise<Json> | undefined
  let retirement: Promise<void> | undefined
  let closed = false
  let nextToken = 0
  let reuseCount = 0

  function retire(target: Worker): Promise<void> {
    if (retirement) return retirement
    if (worker === target) worker = undefined
    const terminal = target.terminate().then(() => {})
    retirement = terminal
    void terminal.then(
      () => { if (retirement === terminal) retirement = undefined },
      () => { closed = true; if (retirement === terminal) retirement = undefined }
    )
    return terminal
  }

  async function settle(a: Active, result: Json | null, cause?: Error): Promise<void> {
    if (a.done) return
    a.done = true
    clearTimeout(a.timer)
    a.context.signal.removeEventListener('abort', a.cancel)
    a.controller.abort()
    const discard = cause !== undefined || closed || ++reuseCount >= MAX_JOBS_PER_WORKER
    // Do not release the protocol's serial slot until the parent-owned native
    // read is terminal AND any retired worker has actually exited.
    const terminal = await Promise.allSettled([discard ? retire(a.worker) : undefined, a.catalogWork])
    if (active === a) { active = undefined; activeTask = undefined }
    if (terminal[0].status === 'rejected') {
      closed = true // never admit a second worker while retirement is unproved
      a.reject(new Error('internal-error', { cause: terminal[0].reason }))
    } else if (cause || !result) {
      a.reject(cause ?? new Error('internal-error'))
    } else {
      if (!discard) a.worker.unref()
      a.resolve(result)
    }
  }

  function onMessage(target: Worker, message: unknown): void {
    const a = active
    if (!a || a.worker !== target || a.done) {
      // An unsolicited or late message is never accepted by a future job.
      // During explicit retirement its exit is already being awaited.
      if (worker === target) {
        void retire(target).catch(() => { closed = true })
      }
      return
    }
    if (!object(message) || message.token !== a.token) {
      void settle(a, null, new Error('internal-error'))
      return
    }
    if (message.type === 'tool-result' && object(message.result) && !a.catalogPending) {
      void settle(a, message.result)
      return
    }
    if (message.type !== 'catalog-request' || !object(message.request) || a.catalogWork) {
      void settle(a, null, new Error('internal-error'))
      return
    }
    // The parent owns exactly one closed read, with the original typed RPC
    // identity, operation token and deadline. The worker cannot choose paths.
    a.catalogPending = true
    a.catalogWork = Promise.resolve().then(() => catalog.read(message.request as CatalogBatchRequest, {
      deadline: a.context.deadline, signal: a.controller.signal,
      rpcId: a.context.id, operationToken: a.context.operationToken
    })).then(
      value => {
        a.catalogPending = false
        if (!a.done) target.postMessage({ type: 'catalog-result', token: a.token, value })
      },
      (error: unknown) => {
        a.catalogPending = false
        if (!a.done) target.postMessage({ type: 'catalog-error', token: a.token, code: catalogBridgeErrorCode(error) })
      }
    ).catch((cause: unknown) => {
      a.catalogPending = false
      if (!a.done) void settle(a, null, new Error('internal-error', { cause }))
    })
  }

  function ensureWorker(): Worker {
    if (worker) { worker.ref(); return worker }
    const target = new Worker(entryFile, { workerData: { kind: 'derate-mcp-worker' }, stdout: true, stderr: true })
    worker = target
    reuseCount = 0
    target.stdout?.resume()
    target.stderr?.resume()
    target.on('message', message => onMessage(target, message))
    target.on('error', cause => {
      if (active?.worker === target && !active.done) {
        void settle(active, null, new Error('internal-error', { cause }))
      } else if (worker === target) {
        void retire(target).catch(() => { closed = true })
      }
    })
    target.on('exit', code => {
      if (worker === target) worker = undefined
      if (active?.worker === target && !active.done) {
        void settle(active, null, new Error('internal-error', { cause: new Error('Worker exit: ' + code) }))
      }
    })
    return target
  }

  function run(name: string, args: Json, context: IsolatedToolContext): Promise<Json> {
    if (closed) return Promise.reject(new Error('internal-error'))
    if (retirement) return retirement.then(() => run(name, args, context))
    if (active) return Promise.reject(new Error('busy'))
    if (context.signal.aborted) return Promise.reject(new Error('cancelled'))
    if (performance.now() >= context.deadline) return Promise.reject(new Error('timeout'))
    if (nextToken >= Number.MAX_SAFE_INTEGER) return Promise.reject(new Error('internal-error'))
    let target: Worker
    try { target = ensureWorker() }
    catch (cause) { return Promise.reject(new Error('internal-error', { cause })) }
    const job: WorkerJob = {
      kind: 'derate-mcp-tool', token: ++nextToken, name, args,
      deadline: context.deadline, id: context.id, modern: context.modern
    }
    const task = new Promise<Json>((resolve, reject) => {
      const a: Active = {
        worker: target, token: job.token, context, controller: new AbortController(),
        resolve, reject, done: false, catalogPending: false,
        cancel: () => { void settle(a, null, new Error('cancelled')) },
        timer: setTimeout(() => { void settle(a, null, new Error('timeout')) },
          Math.max(0, context.deadline - performance.now()))
      }
      active = a
      context.signal.addEventListener('abort', a.cancel, { once: true })
      if (context.signal.aborted) { a.cancel(); return }
      try { target.postMessage(job) }
      catch (cause) { void settle(a, null, new Error('internal-error', { cause })) }
    })
    activeTask = task
    return task
  }

  async function close(): Promise<void> {
    closed = true
    active?.cancel()
    await activeTask?.catch(() => {})
    if (retirement) await retirement
    if (worker) await retire(worker)
  }
  return { run, close }
}
