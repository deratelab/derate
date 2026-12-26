import { PassThrough, Writable, type Readable } from 'node:stream'
import { catalogBatchDecoder, catalogBridgeErrorCode, type CatalogBatchRequest, type CatalogBatchResult } from './catalog-bridge'
import { MAX_FRAME_BYTES, type ManagedLifecycle } from './protocol'

export const MANAGED_SWITCH = '--managed-native-transport'
const MAX_BATCH = 512 * 1024
const MAX_PAGE = 4 * 1024 * 1024
const MAX_AGGREGATE = 40 * 1024 * 1024
const MAX_ENVELOPE = MAX_PAGE + 1024 + 8192 // bounded RPC ID and fixed framing overhead
const MAX_CLIENT_QUEUE = (MAX_FRAME_BYTES + 2) * 10
const MAX_WIRE_QUEUE = MAX_BATCH * 3
type RpcId = string | number
type Dict = Record<string, unknown>
type Pending = {
  requestId: number; rpcId: RpcId; operationToken: number; decoder: ReturnType<typeof catalogBatchDecoder>
  count: number; signal: AbortSignal; abort: () => void; timer: ReturnType<typeof setTimeout>
  resolve: (value: CatalogBatchResult) => void; reject: (reason: Error) => void
}
const object = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v: Dict, fields: readonly string[]) =>
  Object.keys(v).length === fields.length && fields.every(k => Object.prototype.hasOwnProperty.call(v, k))
const rpcId = (v: unknown): v is RpcId =>
  typeof v === 'string' ? Buffer.byteLength(v, 'utf8') <= 1024 : typeof v === 'number' && Number.isSafeInteger(v)
const positiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const uint = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function batchRequest(value: unknown): value is CatalogBatchRequest {
  if (!object(value)) return false
  const optional = (keys: string[]) => Object.keys(value).every(k => keys.includes(k))
  if (value.mode === 'summary') return exact(value, ['mode'])
  if (value.mode === 'lookup') return optional(['mode', 'generation', 'partKeys', 'includeSummary']) &&
    Array.isArray(value.partKeys) && value.partKeys.length > 0 && value.partKeys.length <= 2000 &&
    value.partKeys.every(v => typeof v === 'string') &&
    (value.generation === undefined || uint(value.generation)) &&
    (value.includeSummary === undefined || typeof value.includeSummary === 'boolean')
  return value.mode === 'scan' && optional(['mode', 'generation', 'offset', 'limit', 'includeSummary']) &&
    uint(value.generation) && uint(value.offset) && uint(value.limit) && value.limit > 0 && value.limit <= 2000 &&
    (value.includeSummary === undefined || typeof value.includeSummary === 'boolean')
}

/**
 * Private native-child transport; client bytes are always opaque base64 in a
 * distinct envelope. Only the parent Node main thread interprets sideband
 * frames. A caller cannot choose a profile, binary, filesystem or SQL.
 * The native broker is the authority; decoding here grants no trust.
 */
export function createManagedTransport(source: Readable, sink: Writable) {
  const input = new PassThrough({ highWaterMark: MAX_FRAME_BYTES + 2 })
  let stopped = false
  let failed = false
  let next = 0
  let pending: Pending | undefined
  const cancelled = new Map<number, { rpcId: RpcId; operationToken: number; count: number }>()
  let lastOperation = 0
  let catalogOperation: number | undefined
  let catalogRevoker: ((operationToken: number) => void) | undefined
  const incomingTokens: number[] = []
  const outgoingTokens: number[] = []
  const storage = Buffer.alloc(MAX_ENVELOPE)
  let length = 0

  function stop(invalid: boolean) {
    if (stopped) return
    stopped = true
    failed = invalid
    source.removeListener('data', data)
    source.removeListener('end', ended)
    source.removeListener('close', ended)
    source.removeListener('error', broken)
    // Stop native input without waiting on a deliberately held-open parent pipe.
    source.pause()
    source.destroy()
    if (pending) rejectPending('query-unavailable')
    cancelled.clear()
    catalogOperation = undefined; catalogRevoker = undefined
    incomingTokens.length = 0; outgoingTokens.length = 0
    length = 0
    input.destroy()
    if (invalid) output.destroy()
  }
  function broken() { stop(true) }
  function ended() { stop(length !== 0) }
  function send(frame: Dict, done?: (error?: Error | null) => void) {
    if (stopped) { done?.(new Error('managed-transport-invalid')); return }
    const encoded = JSON.stringify(frame) + '\n'
    if (Buffer.byteLength(encoded, 'utf8') > MAX_ENVELOPE ||
        sink.writableLength + Buffer.byteLength(encoded, 'utf8') > MAX_WIRE_QUEUE) {
      broken(); done?.(new Error('managed-transport-invalid')); return
    }
    try {
      sink.write(encoded, 'utf8', error => {
        if (error) broken()
        done?.(error)
      })
    } catch { broken(); done?.(new Error('managed-transport-invalid')) }
  }
  const output = new Writable({
    highWaterMark: MAX_FRAME_BYTES + 2,
    write(chunk: Buffer, _encoding, done) {
      const operationToken = outgoingTokens.shift()
      if (operationToken === undefined || chunk.length > MAX_FRAME_BYTES + 1 || chunk.at(-1) !== 10) {
        broken(); done(new Error('managed-transport-invalid')); return
      }
      // The public protocol is already bounded and encoded as exactly one line.
      send({ kind: 'client-rpc', operationToken, frame: chunk.toString('base64') }, done)
    }
  })
  // The protocol attaches its own error handlers; this is also safe if setup
  // fails before serveMcp attaches them.
  output.on('error', broken)
  function takePending(): Pending {
    if (!pending) throw new Error('managed-transport-invalid')
    const item = pending
    pending = undefined
    item.signal.removeEventListener('abort', item.abort)
    clearTimeout(item.timer)
    return item
  }
  function rejectPending(code: string) {
    takePending().reject(new Error(code))
  }
  function cancelPending(code: 'cancelled' | 'timeout') {
    if (!pending) return
    const item = takePending()
    if (cancelled.size >= 8) { item.reject(new Error(code)); broken(); return }
    cancelled.set(item.requestId, {rpcId:item.rpcId,operationToken:item.operationToken,count:item.count})
    send({ kind: 'catalog-cancel', requestId: item.requestId, rpcId: item.rpcId, operationToken:item.operationToken })
    item.reject(new Error(code))
  }
  function receive(raw: Buffer) {
    const frame: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    if (!object(frame)) throw new Error('managed-transport-invalid')
    if (frame.kind === 'client-rpc') {
      if (!exact(frame, ['kind','frame','operationToken']) || !positiveId(frame.operationToken) || frame.operationToken <= lastOperation || incomingTokens.length >= 64 || typeof frame.frame !== 'string' ||
          frame.frame.length > Math.ceil((MAX_FRAME_BYTES + 2) / 3) * 4) throw new Error('managed-transport-invalid')
      const bytes = Buffer.from(frame.frame, 'base64')
      if (bytes.toString('base64') !== frame.frame || bytes.length > MAX_FRAME_BYTES + 2 ||
          bytes.at(-1) !== 10 || bytes.subarray(0, -1).includes(10) ||
          input.writableLength + input.readableLength + bytes.length > MAX_CLIENT_QUEUE) throw new Error('managed-transport-invalid')
      lastOperation = frame.operationToken
      incomingTokens.push(lastOperation)
      input.write(bytes)
      return
    }
    if (frame.kind === 'catalog-revoke') {
      if (!exact(frame, ['kind','operationToken']) || !positiveId(frame.operationToken)) throw new Error('managed-transport-invalid')
      // Keep provenance after catalog-done: computation/serialization may
      // still be in flight. A retired or pure-TS operation cannot be aborted
      // by this Catalog-only control.
      if (catalogOperation === frame.operationToken) {
        catalogOperation = undefined
        catalogRevoker?.(frame.operationToken)
      }
      return
    }
    if (!positiveId(frame.requestId) || !rpcId(frame.rpcId) || !positiveId(frame.operationToken)) throw new Error('managed-transport-invalid')
    const id = frame.requestId, rpc = frame.rpcId, token = frame.operationToken
    const terminal = frame.kind === 'catalog-done' || frame.kind === 'catalog-error'
    if (frame.kind === 'catalog-frame') {
      if (!exact(frame,['kind','requestId','rpcId','operationToken','frame']) || !object(frame.frame)) throw new Error('managed-transport-invalid')
    } else if (frame.kind === 'catalog-done') {
      if (!exact(frame,['kind','requestId','rpcId','operationToken'])) throw new Error('managed-transport-invalid')
    } else if (frame.kind === 'catalog-error') {
      if (!exact(frame,['kind','requestId','rpcId','operationToken','code']) || typeof frame.code !== 'string' || frame.code.length > 64) throw new Error('managed-transport-invalid')
    } else throw new Error('managed-transport-invalid')
    const retired = cancelled.get(id)
    const bytes = frame.kind === 'catalog-frame' ? Buffer.from(JSON.stringify(frame.frame), 'utf8') : undefined
    if (bytes && bytes.length > MAX_PAGE) throw new Error('managed-transport-invalid')
    if (retired) {
      if (retired.rpcId !== rpc || retired.operationToken !== token) throw new Error('managed-transport-invalid')
      if (bytes) {
        retired.count += bytes.length + 1
        if (retired.count > MAX_AGGREGATE) throw new Error('managed-transport-invalid')
      }
      if (terminal) cancelled.delete(id)
      // Late data can never restart a cancelled read or be returned to worker,
      // and remains subject to the same physical frame/aggregate budgets.
      return
    }
    if (!pending || pending.requestId !== id || pending.rpcId !== rpc || pending.operationToken !== token) throw new Error('managed-transport-invalid')
    if (bytes) {
      pending.count += bytes.length + 1
      if (pending.count > MAX_AGGREGATE) throw new Error('managed-transport-invalid')
      pending.decoder.frame(bytes)
    } else if (frame.kind === 'catalog-error') {
      const code = frame.code === 'managed-stale' ? 'cancelled' : catalogBridgeErrorCode(new Error(frame.code as string))
      rejectPending(code)
    } else {
      const result = pending.decoder.result()
      takePending().resolve(result)
    }
  }
  function data(chunk: Buffer | string) {
    if (stopped) return
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    try {
      let from = 0
      while (from < bytes.length && !stopped) {
        const lf = bytes.indexOf(10, from)
        const end = lf === -1 ? bytes.length : lf
        const part = bytes.subarray(from, end)
        if (length + part.length > MAX_ENVELOPE) throw new Error('managed-transport-invalid')
        part.copy(storage, length)
        length += part.length
        if (lf === -1) break
        const raw = storage.subarray(0, length)
        length = 0
        receive(raw)
        from = lf + 1
      }
    } catch { broken() }
  }
  source.on('data', data)
  source.once('end', ended)
  source.once('close', ended)
  source.once('error', broken)
  sink.on('error', broken)
  const lifecycle: ManagedLifecycle = {
    takeToken() {
      const token = incomingTokens.shift()
      if (token === undefined) broken()
      return token
    },
    beforeResponse(operationToken) {
      if (stopped || outgoingTokens.length >= 64 || !positiveId(operationToken)) { broken(); return false }
      if (catalogOperation === operationToken) catalogOperation = undefined
      outgoingTokens.push(operationToken)
      return true
    },
    noResponse(operationToken, rpc) {
      if (!positiveId(operationToken) || (rpc !== null && !rpcId(rpc))) { broken(); return }
      if (catalogOperation === operationToken) catalogOperation = undefined
      send({kind:'request-settled', operationToken, rpcId:rpc})
    },
    setCatalogRevoker(handler) { catalogRevoker = handler }
  }
  return {
    input, output, lifecycle,
    get failed() { return failed },
    close() { stop(false) },
    read(request: CatalogBatchRequest, context: { deadline: number; signal: AbortSignal; rpcId: RpcId; operationToken?: number }) {
      if (stopped || pending || !rpcId(context.rpcId) || !positiveId(context.operationToken) || !batchRequest(request)) return Promise.reject(new Error('query-unavailable'))
      if (context.signal.aborted) return Promise.reject(new Error('cancelled'))
      if (!Number.isFinite(context.deadline) || context.deadline <= performance.now()) return Promise.reject(new Error('timeout'))
      if (Buffer.byteLength(JSON.stringify(request), 'utf8') > MAX_BATCH) return Promise.reject(new Error('query-invalid'))
      if (next >= Number.MAX_SAFE_INTEGER) { broken(); return Promise.reject(new Error('query-unavailable')) }
      const operationToken = context.operationToken
      const requestId = ++next
      const remainingMs = Math.max(1, Math.min(10_000, Math.floor(context.deadline - performance.now())))
      return new Promise<CatalogBatchResult>((resolve, reject) => {
        const abort = () => cancelPending('cancelled')
        const timer = setTimeout(() => cancelPending('timeout'), remainingMs)
        pending = { requestId, rpcId: context.rpcId, operationToken, decoder: catalogBatchDecoder(request), count: 0,
          signal: context.signal, abort, timer, resolve, reject }
        context.signal.addEventListener('abort', abort, { once: true })
        catalogOperation = operationToken
        send({ kind: 'catalog-read', requestId, rpcId: context.rpcId, operationToken, request, remainingMs })
        if (context.signal.aborted) abort()
      })
    }
  }
}
