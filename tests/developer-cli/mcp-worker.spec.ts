import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createToolWorker, type WorkerCatalogPort } from '../../tools/mcp-server/worker-client'

function fixture(script: string) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'derate-mcp-worker-'))
  const file = join(dir, 'worker.cjs')
  writeFileSync(file, script)
  return { file, release() { rmSync(file, { force: true }); rmdirSync(dir) } }
}

const unused: WorkerCatalogPort = { read() { throw new Error('unexpected catalog use') } }

describe('isolated MCP tool worker', () => {
  it('interrupts a synchronous worker without blocking the server thread', async () => {
    const worker = fixture(`
      const { parentPort } = require('node:worker_threads')
      parentPort.on('message', job => {
        const state = new Int32Array(job.args.flag)
        Atomics.store(state, 0, 1)
        Atomics.wait(state, 0, 1, 5000)
        parentPort.postMessage({ type: 'tool-result', token: job.token, result: { unexpected: true } })
      })
    `)
    const buffer = new SharedArrayBuffer(4)
    const controller = new AbortController()
    const deadline = performance.now() + 10000
    const pool = createToolWorker(worker.file, unused)
    try {
      const task = pool.run('demo', { flag: buffer }, {
        id: 7, modern: true, deadline, signal: controller.signal
      })
      const result = expect(task).rejects.toThrow('cancelled')
      const until = performance.now() + 3000
      while (!Atomics.load(new Int32Array(buffer), 0) && performance.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(Atomics.load(new Int32Array(buffer), 0)).toBe(1)
      controller.abort()
      await result
    } finally {
      controller.abort()
      await pool.close()
      worker.release()
    }
  })

  it('keeps catalog I/O in the parent and returns only the worker tool result', async () => {
    const worker = fixture(`
      const { parentPort } = require('node:worker_threads')
      parentPort.on('message', message => {
        if (message.kind === 'derate-mcp-tool') parentPort.postMessage({
          type: 'catalog-request', token: message.token, request: { mode: 'summary' }
        })
        else parentPort.postMessage({
          type: 'tool-result', token: message.token, result: { generation: message.value.generation, type: message.type }
        })
      })
    `)
    const controller = new AbortController()
    let calls = 0
    const pool = createToolWorker(worker.file, {
      read: async input => {
        calls++
        expect(input).toEqual({ mode: 'summary' })
        return { generation: 9, pages: [], parts: [], missingPartKeys: [], checkedCount: 0, returnedCount: 0 }
      }
    })
    try {
      const result = await pool.run('demo', {}, {
        id: 1, modern: false, deadline: performance.now() + 5000, signal: controller.signal
      })
      expect(calls).toBe(1)
      expect(result).toEqual({ generation: 9, type: 'catalog-result' })
    } finally {
      controller.abort()
      await pool.close()
      worker.release()
    }
  })

  it('reuses a healthy worker, retires a wrong-token worker, and restarts without leaking a result', async () => {
    const worker = fixture(`
      const { parentPort, threadId } = require('node:worker_threads')
      parentPort.on('message', job => parentPort.postMessage({
        type: 'tool-result', token: job.args.wrong ? job.token + 1 : job.token,
        result: { threadId, id: job.id }
      }))
    `)
    const pool = createToolWorker(worker.file, unused)
    const call = (id: number, wrong = false) => pool.run('probe', { wrong }, {
      id, modern: true, deadline: performance.now() + 5000, signal: new AbortController().signal
    })
    try {
      const first = await call(1)
      const second = await call(2)
      expect(second).toEqual({ threadId: first.threadId, id: 2 })
      await expect(call(3, true)).rejects.toThrow('internal-error')
      const recovered = await call(4)
      expect(recovered.id).toBe(4)
      expect(recovered.threadId).not.toBe(first.threadId)
      await pool.close()
      await expect(call(5)).rejects.toThrow('internal-error')
    } finally { await pool.close(); worker.release() }
  })

  it('builds and discovers from a standalone entry outside the checkout with no Catalog configured', () => {
    const env = { ...process.env }
    delete env.DERATE_MCP_CATALOG_PROFILE
    const built = spawnSync(process.execPath, ['tools/mcp-server/cli.cjs', '--bundle'], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, env
    })
    expect(built.status).toBe(0)
    expect(built.stderr).toBe('')
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'derate mcp standalone-'))
    const file = join(dir, 'service.cjs')
    try {
      writeFileSync(file, built.stdout)
      const hello = JSON.stringify({ jsonrpc: '2.0', id: 'discovery', method: 'server/discover',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } })
      const result = spawnSync(process.execPath, [file], {
        cwd: dir, input: hello + '\n', encoding: 'utf8', timeout: 10000, env
      })
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      const lines = result.stdout.trim().split('\n')
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0])).toMatchObject({ id: 'discovery', result: {
        supportedVersions: expect.arrayContaining(['2025-11-25', '2026-07-28']),
        ttlMs: 0, cacheScope: 'private', resultType: 'complete'
      }})
    } finally { rmSync(file, { force: true }); rmdirSync(dir) }
  })
})
