import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { catalogBridgeErrorCode, makeCatalogBridge, resolveCatalogProfile, type CatalogBatchRequest, type CatalogBatchResult } from './catalog-bridge'
import { boundedToolError, serveMcp } from './protocol'
import { createToolWorker, type WorkerJob } from './worker-client'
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
    const tools = createToolWorker(__filename, transport)
    await serveMcp({
      input: transport.input, output: transport.output, managedLifecycle: transport.lifecycle,
      tools: toolDefinitions,
      callTool: tools.run,
      teardown: async () => { await tools.close(); transport.close() }
    })
    if (transport.failed) throw new Error('managed-transport-invalid')
    return
  }
  const options = settings(argv)
  // Development compilation executes a temporary CJS file, while the
  // native reader must remain bound to the actual launched entry's sibling
  // bin directory. Standalone bundles are their own main module.
  const catalog = makeCatalogBridge({ entryFile: require.main?.filename ?? __filename, profile: options.profile })
  const tools = createToolWorker(__filename, catalog)
  await serveMcp({
    input: process.stdin,
    output: process.stdout,
    deadlineMs: options.deadlineMs,
    tools: toolDefinitions,
    callTool: tools.run,
    teardown: tools.close
  })
}

if (isMainThread) {
  void run().catch(() => {
    process.stderr.write('mcp-configuration-invalid\n')
    process.exitCode = 2
  })
} else {
  const port = parentPort
  if (port && workerData?.kind === 'derate-mcp-worker') {
    let previous = 0
    type Operation = { token: number; reply?: (event: unknown) => void }
    let active: Operation | undefined
    port.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') throw new Error('worker-message-invalid')
      const value = message as { kind?: string; token?: number; type?: string }
      if (value.kind !== 'derate-mcp-tool') {
        if (!active || active.token !== value.token || !active.reply) throw new Error('worker-message-invalid')
        active.reply(message)
        return
      }
      const job = message as WorkerJob
      if (active || !Number.isSafeInteger(job.token) || job.token <= previous) throw new Error('worker-message-invalid')
      previous = job.token
      const current: Operation = { token: job.token }
      active = current
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.max(0, job.deadline - performance.now()))
      let sent = false
      const read = (request: CatalogBatchRequest): Promise<CatalogBatchResult> => {
        if (sent) return Promise.reject(new Error('query-unavailable'))
        if (controller.signal.aborted) return Promise.reject(new Error('timeout'))
        sent = true
        return new Promise((resolve, reject) => {
          const abort = () => { current.reply = undefined; reject(new Error('timeout')) }
          current.reply = raw => {
            const event = raw as { type?: string; value?: CatalogBatchResult; code?: string }
            current.reply = undefined
            controller.signal.removeEventListener('abort', abort)
            if (event?.type === 'catalog-result' && event.value) resolve(event.value)
            else reject(new Error(catalogBridgeErrorCode(new Error(event?.code))))
          }
          controller.signal.addEventListener('abort', abort, { once: true })
          port.postMessage({ type: 'catalog-request', token: job.token, request })
        })
      }
      const post = (result: Record<string, unknown>) => {
        clearTimeout(timer)
        active = undefined
        port.postMessage({ type: 'tool-result', token: job.token, result })
      }
      void runTool(job.name, job.args, {
        deadline: job.deadline, id: job.id, modern: job.modern, signal: controller.signal
      }, read).then(
        post,
        () => post(boundedToolError(job.name, controller.signal.aborted ? 'timeout' : 'tool-failed'))
      )
    })
  }
}
