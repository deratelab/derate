import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { makeCatalogBridge, resolveCatalogProfile } from './catalog-bridge'
import { boundedToolError, serveMcp } from './protocol'
import { runIsolatedTool, type WorkerJob } from './worker-client'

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
  const options = settings(process.argv.slice(2))
  const catalog = makeCatalogBridge({ entryFile: __filename, profile: options.profile })
  await serveMcp({
    input: process.stdin,
    output: process.stdout,
    deadlineMs: options.deadlineMs,
    tools: [],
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
  if (job?.kind === 'derate-mcp-tool') {
    // A tool reaches this branch only after registration by the local server.
    parentPort?.postMessage({ type: 'tool-result', result: boundedToolError(job.name, 'internal-error') })
  }
}
