import { performance } from 'node:perf_hooks'
import type { Readable, Writable } from 'node:stream'

export const MAX_FRAME_BYTES = 262144
const MAX_ID_BYTES = 1024
const MAX_QUEUED_TOOLS = 8
const LEGACY_VERSION = '2025-11-25'
const MODERN_VERSION = '2026-07-28'
const supportedVersions = [LEGACY_VERSION, MODERN_VERSION]
const VERSION = 'io.modelcontextprotocol/protocolVersion'
const CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities'
const CLIENT_INFO = 'io.modelcontextprotocol/clientInfo'
const LOG_LEVEL = 'io.modelcontextprotocol/logLevel'
const capabilities = { tools: {} }

type Dict = Record<string, unknown>
type RequestId = string | number
export type ToolDefinition = { readonly name: string; readonly [key: string]: unknown }
export type ToolContext = {
  readonly deadline: number
  readonly signal: AbortSignal
  readonly id: RequestId
  readonly modern: boolean
  readonly operationToken?: number
}
export interface ManagedLifecycle {
  takeToken(): number | undefined
  beforeResponse(operationToken: number): boolean
  noResponse(operationToken: number, rpcId: RequestId | null): void
  setCatalogRevoker(handler: ((operationToken: number) => void) | undefined): void
}
export interface McpServerOptions {
  readonly input: Readable
  readonly output: Writable
  readonly deadlineMs?: number
  readonly tools: readonly ToolDefinition[]
  readonly callTool: (name: string, args: Dict, context: ToolContext) => Promise<Dict>
  readonly teardown?: () => Promise<void> | void
  readonly managedLifecycle?: ManagedLifecycle
}
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const has = (value: Dict, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)
function validId(value: unknown): value is RequestId {
  return typeof value === 'string' ? Buffer.byteLength(value, 'utf8') <= MAX_ID_BYTES
    : typeof value === 'number' && Number.isSafeInteger(value)
}
function validInfo(value: unknown): value is Dict {
  return isDict(value) && typeof value.name === 'string' && value.name.length > 0 &&
    typeof value.version === 'string' && value.version.length > 0
}
function encodedFrame(frame: unknown): string | null {
  try {
    const json = JSON.stringify(frame)
    return typeof json === 'string' && Buffer.byteLength(json, 'utf8') <= MAX_FRAME_BYTES ? json : null
  } catch { return null }
}
export function frameFits(frame: unknown): boolean { return encodedFrame(frame) !== null }
const errorDescriptions: Readonly<Record<string,string>> = {
  'stale-generation': 'Catalog changed. Read catalog_overview again before querying.',
  'catalog-not-configured': 'No Catalog profile was configured at startup.',
  'query-unavailable': 'The local Catalog reader or profile is unavailable.',
  timeout: 'The read-only request timed out. Retry with a smaller scope.',
  busy: 'The read-only server is busy. Retry later.',
  'limit-exceeded': 'The result exceeds its response budget. Reduce the requested scope.',
  'tool-failed': 'The read-only tool could not complete. No result is available.'
}
const inputHints: Readonly<Record<string, string>> = {
  catalog_query: 'Use generation (integer from catalog_overview) and mode. For mode "lookup" supply partKeys: ["mfr:mpn"]. For "power_filter" supply category ("dcdc" or "ldo") and fields (e.g. {"inputMax":"5 V"}). For "page" supply offset and limit.',
  parse_part_number: 'Supply partNumber (string) to parse, or partNumbers (array), category and coreValue to match.',
  calculate_circuit: 'Check calculator and input. For buck use numeric vin, vout, iout, fsw, deltaIl, deltaVout, deltaVin and vref inside input, with vin > vout.',
  bom_precheck: 'Supply lines (array of strings) or rows (array of objects with fields: [{name,value}]). For Catalog checks set includeLocalCatalogRisks: true.'
}
export function boundedToolError(tool: string, code: string): Dict {
  const hint = code === 'query-invalid' || code === 'invalid-input' ? inputHints[tool] : undefined
  return {
    isError: true,
    content: [{ type: 'text', text: hint ?? errorDescriptions[code] ?? 'The read-only request could not complete.' }],
    structuredContent: {
      schemaVersion: 'derate.mcp/1.0',
      authority: 'read-only',
      grantsLocalTrust: false,
      automaticRecommendationAllowed: false,
      tool,
      error: { code }
    }
  }
}
const rpcError = (id: RequestId | null, code: number, message: string, data?: Dict): Dict => ({
  jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) }
})
const success = (id: RequestId, result: Dict, modern: boolean): Dict => ({
  jsonrpc: '2.0', id, result: modern ? { ...result, resultType: 'complete' } : result
})

type Job = {
  id: RequestId
  name: string
  args: Dict
  modern: boolean
  deadline: number
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  settled: boolean
  operationToken?: number
}
const metadataKeysAllowed = new Set([VERSION, CLIENT_CAPABILITIES, CLIENT_INFO, LOG_LEVEL])
const LOG_LEVELS = new Set(['debug','info','notice','warning','error','critical','alert','emergency'])
const toolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

/**
 * Handler must stop promptly on signal abort, including waiting for subprocess
 * closure. A timed-out handler never releases its serial slot early.
 * Framing, protocol state and deadlines stay on the event-loop control plane.
 */
export function serveMcp(options: McpServerOptions): Promise<void> {
  const { input, output, callTool } = options
  const deadlineMs = options.deadlineMs ?? 10_000
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 15_000) throw Error('invalid-deadline')
  const tools = options.tools.map(tool => ({
    ...tool, annotations: { ...(isDict(tool.annotations) ? tool.annotations : {}), ...toolAnnotations }
  }))
  let legacy: 'new' | 'initializing' | 'ready' = 'new'
  let stopping = false
  let currentToken: number | undefined
  let blocked = false
  let active: Job | undefined
  let activePromise: Promise<void> | undefined
  const jobs = new Map<RequestId, Job>()
  const queue: Job[] = []
  const bytes = Buffer.alloc(MAX_FRAME_BYTES + 1)
  let length = 0
  let discarding = false
  let pausedChunk: Buffer | undefined
  let pausedOffset = 0
  let pausedReceived = 0
  let finish!: () => void
  const finished = new Promise<void>(resolve => { finish = resolve })

  function write(frame: Dict, encoded = encodedFrame(frame), operationToken = currentToken): void {
    if (stopping) return
    if (encoded === null) {
      encoded = encodedFrame(rpcError(validId(frame.id) ? frame.id : null, -32603, 'Response exceeds frame budget'))!
    }
    try {
      if (options.managedLifecycle && (operationToken === undefined || !options.managedLifecycle.beforeResponse(operationToken))) {
        void shutdown(); return
      }
      if (!output.write(encoded + '\n', 'utf8')) {
        // Bound unsent output: only one final response plus already-buffered
        // control messages from a single read chunk can be in production.
        if (!blocked) { blocked = true; input.pause() }
        else if (output.writableLength > MAX_FRAME_BYTES * 2 + 2) void shutdown()
      }
    } catch { void shutdown() }
  }

  function replyTool(job: Job, result: Dict): void {
    const frame = success(job.id, result, job.modern)
    const encoded = encodedFrame(frame)
    if (performance.now() >= job.deadline && !job.controller.signal.aborted) {
      job.controller.abort()
      write(success(job.id, boundedToolError(job.name, 'timeout'), job.modern), undefined, job.operationToken)
    } else if (encoded === null) {
      write(success(job.id, boundedToolError(job.name, 'limit-exceeded'), job.modern), undefined, job.operationToken)
    } else write(frame, encoded, job.operationToken)
  }

  function settle(job: Job, code?: string, result?: Dict): void {
    if (job.settled) return
    job.settled = true
    if (job.timer) clearTimeout(job.timer)
    jobs.delete(job.id)
    if (job !== active) {
      const index = queue.indexOf(job)
      if (index >= 0) queue.splice(index, 1)
    }
    if (code || result) replyTool(job, code ? boundedToolError(job.name, code) : result!)
    else if (job.operationToken !== undefined) options.managedLifecycle?.noResponse(job.operationToken, job.id)
  }
  function expire(job: Job): void {
    if (job.settled) return
    job.controller.abort()
    settle(job, 'timeout')
    if (job !== active) pump()
  }
  function cancel(job: Job): void {
    if (job.settled) return
    job.controller.abort()
    settle(job)
  }
  function pump(): void {
    if (active || stopping || blocked) return
    const job = queue.shift()
    if (!job) return
    active = job
    if (performance.now() >= job.deadline) {
      expire(job)
      active = undefined
      pump()
      return
    }
    activePromise = (async () => {
      try {
        const result = await Promise.resolve().then(() => callTool(job.name, job.args, {
          deadline: job.deadline, signal: job.controller.signal, id: job.id, modern: job.modern, operationToken: job.operationToken
        }))
        if (!job.settled) {
          if (performance.now() >= job.deadline) expire(job)
          else if (isDict(result)) settle(job, undefined, result)
          else settle(job, 'tool-failed')
        }
      } catch {
        if (!job.settled) settle(job, performance.now() >= job.deadline ? 'timeout' : 'tool-failed')
      } finally {
        active = undefined
        activePromise = undefined
        pump()
      }
    })()
  }

  function handle(value: unknown, received: number): void {
    if (!isDict(value) || value.jsonrpc !== '2.0' || typeof value.method !== 'string' ||
      (has(value, 'id') && !validId(value.id))) {
      write(rpcError(null, -32600, 'Invalid Request'))
      return
    }
    const method = value.method
    const id = has(value, 'id') ? value.id as RequestId : undefined
    if (id === undefined) {
      if (method === 'notifications/initialized' && legacy === 'initializing') legacy = 'ready'
      if (method === 'notifications/cancelled' && isDict(value.params) && validId(value.params.requestId)) {
        const job = jobs.get(value.params.requestId)
        if (job) cancel(job)
      }
      if (currentToken !== undefined) options.managedLifecycle?.noResponse(currentToken, null)
      return
    }
    if (jobs.has(id) || active?.id === id) {
      write(rpcError(null, -32600, 'Duplicate request ID'))
      return
    }
    if (value.params !== undefined && !isDict(value.params)) {
      write(rpcError(id, -32602, 'Invalid params'))
      return
    }
    const params = value.params ?? {} as Dict
    if (method === 'initialize') {
      if (has(params, '_meta') && !isDict(params._meta)) {
        write(rpcError(id, -32602, 'Invalid initialization params'))
        return
      }
      if (isDict(params._meta) && Object.keys(params._meta).some(key => key.startsWith('io.modelcontextprotocol/'))) {
        write(rpcError(id, -32602, 'Modern clients do not initialize'))
        return
      }
      if (legacy !== 'new') { write(rpcError(id, -32600, 'Already initialized')); return }
      if (typeof params.protocolVersion !== 'string' || !params.protocolVersion.trim() || !validInfo(params.clientInfo) || !isDict(params.capabilities) ||
        Object.keys(params).some(key => !['protocolVersion', 'clientInfo', 'capabilities', '_meta'].includes(key))) {
        write(rpcError(id, -32602, 'Invalid initialization params'))
        return
      }
      legacy = 'initializing'
      write(success(id, { protocolVersion: LEGACY_VERSION, serverInfo: { name: 'derate-mcp', version: '1.0' }, capabilities }, false))
      return
    }
    const discovery = method === 'server/discover'
    if (!discovery && method !== 'ping' && method !== 'tools/list' && method !== 'tools/call') {
      write(rpcError(id, -32601, 'Method not found'))
      return
    }
    const modern = discovery || has(params, '_meta') && (legacy === 'new' || !isDict(params._meta) ||
      Object.keys(params._meta).some(key => key.startsWith('io.modelcontextprotocol/')))
    if (modern) {
      const meta = params._meta
      if (!isDict(meta) || typeof meta[VERSION] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(meta[VERSION])) {
        write(rpcError(id, -32602, 'Invalid or missing protocol metadata'))
        return
      }
      if (meta[VERSION] !== MODERN_VERSION) {
        write(rpcError(id, -32022, 'Unsupported protocol version', { supported: supportedVersions, requested: meta[VERSION] }))
        return
      }
      if (!isDict(meta[CLIENT_CAPABILITIES]) ||
        (has(meta, 'progressToken') && !validId(meta.progressToken)) ||
        (has(meta, LOG_LEVEL) && (typeof meta[LOG_LEVEL] !== 'string' || !LOG_LEVELS.has(meta[LOG_LEVEL] as string))) ||
        (has(meta, CLIENT_INFO) && !validInfo(meta[CLIENT_INFO])) ||
        Object.keys(meta).some(key => key.startsWith('io.modelcontextprotocol/') && !metadataKeysAllowed.has(key))) {
        write(rpcError(id, -32602, 'Invalid or missing protocol metadata'))
        return
      }
    } else if (legacy !== 'ready' && !(method === 'ping' && legacy === 'initializing')) {
      write(rpcError(id, -32602, 'Initialization or protocol metadata required'))
      return
    }

    const business = { ...params }
    delete business._meta
    if (discovery || method === 'ping' || method === 'tools/list') {
      if (Object.keys(business).length) { write(rpcError(id, -32602, 'Invalid params')); return }
      if (discovery) {
        write(success(id, { supportedVersions, serverInfo: { name: 'derate-mcp', version: '1.0' },
          capabilities, ttlMs: 0, cacheScope: 'private' }, true))
        return
      }
      write(success(id, method === 'ping' ? {} : { tools }, modern))
      return
    }
    if (typeof business.name !== 'string' || !tools.some(tool => tool.name === business.name) ||
        (business.arguments !== undefined && !isDict(business.arguments)) ||
        Object.keys(business).some(key => key !== 'name' && key !== 'arguments')) {
      write(rpcError(id, -32602, 'Invalid tool call'))
      return
    }
    const job: Job = { id, name: business.name, args: business.arguments ?? {} as Dict,
      modern, deadline: received + deadlineMs, controller: new AbortController(), settled: false, operationToken: currentToken }
    if (queue.length >= MAX_QUEUED_TOOLS) { replyTool(job, boundedToolError(job.name, 'busy')); return }
    jobs.set(id, job)
    job.timer = setTimeout(() => expire(job), Math.max(0, job.deadline - performance.now()))
    queue.push(job)
    pump()
  }

  function frame(received: number): void {
    if (options.managedLifecycle) {
      currentToken = options.managedLifecycle.takeToken()
      if (currentToken === undefined) { void shutdown(); return }
    }
    try {
      const count = length > 0 && bytes[length - 1] === 13 ? length - 1 : length
      if (discarding || count > MAX_FRAME_BYTES) {
        write(rpcError(null, -32700, 'Frame exceeds byte limit'))
        return
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count))
      handle(JSON.parse(text), received)
    } catch { write(rpcError(null, -32700, 'Parse error')) }
    finally { currentToken = undefined }
  }
  function consume(chunk: Buffer, from = 0, received = performance.now()): void {
    for (let i = from; i < chunk.length && !stopping; i++) {
      const byte = chunk[i]
      if (byte === 10) {
        frame(received)
        length = 0
        discarding = false
        if (blocked && i + 1 < chunk.length) {
          pausedChunk = chunk
          pausedOffset = i + 1
          pausedReceived = received
          return
        }
      } else if (!discarding) {
        if (length < bytes.length) bytes[length++] = byte
        else discarding = true
      }
    }
  }
  const onData = (chunk: Buffer | string) => consume(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  function drain(): void {
    if (stopping) return
    blocked = false
    if (pausedChunk) {
      const chunk = pausedChunk
      const offset = pausedOffset
      pausedChunk = undefined
      consume(chunk, offset, pausedReceived)
    }
    if (!blocked) { input.resume(); pump() }
  }
  async function shutdown(): Promise<void> {
    if (stopping) return finished
    stopping = true
    options.managedLifecycle?.setCatalogRevoker(undefined)
    input.pause()
    pausedChunk = undefined
    for (const job of [...jobs.values()]) cancel(job)
    await Promise.allSettled([Promise.resolve().then(() => options.teardown?.()), activePromise])
    input.removeListener('data', onData)
    input.removeListener('end', shutdown)
    input.removeListener('error', shutdown)
    input.removeListener('close', shutdown)
    output.removeListener('drain', drain)
    output.removeListener('error', shutdown)
    output.removeListener('close', shutdown)
    process.removeListener('SIGINT', shutdown)
    process.removeListener('SIGTERM', shutdown)
    finish()
  }
  options.managedLifecycle?.setCatalogRevoker(operationToken => {
    // The transport only invokes this for the currently Catalog-bearing
    // operation after a private native revoke, never from public client RPC.
    const job = active
    if (!job || job.settled || job.operationToken !== operationToken) return
    job.controller.abort()
    settle(job, 'cancelled')
  })
  input.on('data', onData)
  input.once('end', shutdown)
  input.once('close', shutdown)
  input.once('error', shutdown)
  output.on('drain', drain)
  output.once('close', shutdown)
  output.once('error', shutdown)
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return finished
}
