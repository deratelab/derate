import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { catalogBridgeErrorCode, makeCatalogBridge, resolveCatalogProfile, type CatalogBatchRequest, type CatalogBatchResult } from './catalog-bridge'
import { boundedToolError, serveMcp } from './protocol'
import { runIsolatedTool, type WorkerJob } from './worker-client'
import { runTool, toolDefinitions } from './tools'
import { createManagedTransport, MANAGED_SWITCH } from './managed-transport'

function settings(argv: readonly string[]) {
  const catalogArgs: string[] = []
  let deadlineMs: number | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--deadline-ms') {
      const value = argv[++i]
      if (deadlineMs !== undefined || !value || !/^\d+$/.test(value)) throw new Error('configuration-invalid')
      deadlineMs = Number(value)
      if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 15000) {
        throw new Error('configuration-invalid')
      }
    } else if (arg === '--catalog-profile') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) throw new Error('configuration-invalid')
      catalogArgs.push(arg, value)
    } else {
      throw new Error('configuration-invalid')
    }
  }
  return {
    deadlineMs,
    profile: resolveCatalogProfile(catalogArgs, process.env.DERATE_MCP_CATALOG_PROFILE)
  }
}

async function run() {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && argv[0] === MANAGED_SWITCH) {
    // Only a native broker can supply authority and closed-reader frames.
    // Do not resolve profile arguments/environment or spawn a native process.
    const transport = createManagedTransport(process.stdin, process.stdout)
    await serveMcp({
      input: transport.input, output: transport.output, managedLifecycle: transport.lifecycle,
      tools: toolDefinitions,
      callTool: (name, args, context) => runIsolatedTool(__filename, name, args, context, transport),
      teardown: () => transport.close()
    })
    if (transport.failed) throw new Error('managed-transport-invalid')
    return
  }
  const options = settings(argv)
  const catalog = makeCatalogBridge({ entryFile: __filename, profile: options.profile })
  await serveMcp({
    input: process.stdin,
    output: process.stdout,
    deadlineMs: options.deadlineMs,
    tools: toolDefinitions,
    callTool: (name, args, context) => runIsolatedTool(__filename, name, args, context, catalog)
  })
}

if (isMainThread) {
  void run().catch(() => {
    process.stderr.write('mcp-configuration-invalid\n')
    process.exitCode = 2
  })
} else {
  const job = workerData as WorkerJob
  const port = parentPort
  if (port && job?.kind === 'derate-mcp-tool') {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(0, job.deadline - performance.now()))
    let sent = false
    const read = (request: CatalogBatchRequest): Promise<CatalogBatchResult> => {
      if (sent) return Promise.reject(new Error('query-unavailable'))
      if (controller.signal.aborted) return Promise.reject(new Error('timeout'))
      sent = true
      return new Promise((resolve, reject) => {
        const abort = () => { port.removeListener('message', reply); reject(new Error('timeout')) }
        const reply = (event: { type?: string; value?: CatalogBatchResult; code?: string }) => {
          controller.signal.removeEventListener('abort', abort)
          if (event?.type === 'catalog-result' && event.value) resolve(event.value)
          else reject(new Error(catalogBridgeErrorCode(new Error(event?.code))))
        }
        controller.signal.addEventListener('abort', abort, { once: true })
        port.once('message', reply)
        port.postMessage({ type: 'catalog-request', request })
      })
    }
    const post = (result: Record<string, unknown>) => port.postMessage({ type: 'tool-result', result })
    void runTool(job.name, job.args, {
      deadline: job.deadline, id: job.id, modern: job.modern, signal: controller.signal
    }, read).then(
      post,
      () => post(boundedToolError(job.name, controller.signal.aborted ? 'timeout' : 'tool-failed'))
    ).finally(() => { clearTimeout(timer) })
  }
}
