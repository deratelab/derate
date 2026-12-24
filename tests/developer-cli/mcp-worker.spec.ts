import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runIsolatedTool, type WorkerCatalogPort } from '../../tools/mcp-server/worker-client'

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
      const { workerData, parentPort } = require('node:worker_threads')
      const state = new Int32Array(workerData.args.flag)
      Atomics.store(state, 0, 1)
      Atomics.wait(state, 0, 1, 5000)
      parentPort.postMessage({ type: 'tool-result', result: { unexpected: true } })
    `)
    const buffer = new SharedArrayBuffer(4)
    const controller = new AbortController()
    const deadline = performance.now() + 10000
    try {
      const task = runIsolatedTool(worker.file, 'demo', { flag: buffer }, {
        id: 7, modern: true, deadline, signal: controller.signal
      }, unused)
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
      worker.release()
    }
  })

  it('keeps catalog I/O in the parent and returns only the worker tool result', async () => {
    const worker = fixture(`
      const { parentPort } = require('node:worker_threads')
      parentPort.on('message', (message) => parentPort.postMessage({
        type: 'tool-result', result: { generation: message.value.generation, type: message.type }
      }))
      parentPort.postMessage({ type: 'catalog-request', request: { mode: 'summary' } })
    `)
    const controller = new AbortController()
    let calls = 0
    try {
      const result = await runIsolatedTool(worker.file, 'demo', {}, {
        id: 1, modern: false, deadline: performance.now() + 5000, signal: controller.signal
      }, {
        read: async input => {
          calls++
          expect(input).toEqual({ mode: 'summary' })
          return { generation: 9, pages: [], parts: [], missingPartKeys: [], checkedCount: 0, returnedCount: 0 }
        }
      })
      expect(calls).toBe(1)
      expect(result).toEqual({ generation: 9, type: 'catalog-result' })
    } finally {
      controller.abort()
      worker.release()
    }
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
