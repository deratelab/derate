import { Worker } from 'node:worker_threads'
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
  readonly name: string
  readonly args: Json
  readonly deadline: number
  readonly id: string | number
  readonly modern: boolean
}
export interface WorkerCatalogPort {
  read(input: CatalogBatchRequest, context: { deadline: number; signal: AbortSignal; rpcId: string | number; operationToken?: number }): Promise<CatalogBatchResult>
}
const object = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function runIsolatedTool(
  entryFile: string, name: string, args: Json, context: IsolatedToolContext, catalog: WorkerCatalogPort
): Promise<Json> {
  if (context.signal.aborted) return Promise.reject(new Error('cancelled'))
  if (performance.now() >= context.deadline) return Promise.reject(new Error('timeout'))
  const job: WorkerJob = {
    kind: 'derate-mcp-tool', name, args, deadline: context.deadline,
    id: context.id, modern: context.modern
  }
  const worker = new Worker(entryFile, { workerData: job, stdout: true, stderr: true })
  worker.stdout?.resume()
  worker.stderr?.resume()
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    let catalogWork: Promise<void> | undefined
    let done = false
    async function settle(value: Json | null, error: string): Promise<void> {
      if (done) return
      done = true
      context.signal.removeEventListener('abort', cancel)
      controller.abort()
      await Promise.allSettled([worker.terminate(), catalogWork])
      if (value) resolve(value)
      else reject(new Error(error))
    }
    const cancel = () => { void settle(null, 'cancelled') }
    context.signal.addEventListener('abort', cancel, { once: true })
    worker.on('error', () => { void settle(null, 'internal-error') })
    worker.on('exit', () => { void settle(null, 'internal-error') })
    worker.on('message', (message: unknown) => {
      if (done) return
      if (!object(message)) { void settle(null, 'internal-error'); return }
      if (message.type === 'tool-result' && object(message.result)) {
        void settle(message.result, '')
        return
      }
      if (message.type !== 'catalog-request' || !object(message.request) || catalogWork) {
        void settle(null, 'internal-error')
        return
      }
      // The bridge is parent-owned. The worker can issue one closed data request,
      // never choose a binary, profile, command, path, or transaction.
      catalogWork = Promise.resolve().then(() => catalog.read(message.request as CatalogBatchRequest, {
        deadline: context.deadline, signal: controller.signal, rpcId: context.id, operationToken: context.operationToken
      })).then(
        (value) => { if (!done) worker.postMessage({ type: 'catalog-result', value }) },
        (error: unknown) => {
          if (!done) {
            const code = catalogBridgeErrorCode(error)
            worker.postMessage({ type: 'catalog-error', code })
          }
        }
      )
    })
    if (context.signal.aborted) cancel()
  })
}
