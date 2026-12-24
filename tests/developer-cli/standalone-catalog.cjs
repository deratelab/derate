'use strict'

// Invoked by the Rust integration test which owns the synthetic profile and
// checks the original database group after both child processes exit.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { delimiter, join } = require('node:path')
const { createInterface } = require('node:readline')

const [, , binary, profile] = process.argv
const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'derate native tools-'))
const entry = join(root, 'service.cjs')
const executable = process.platform === 'win32' ? 'derate-catalog.exe' : 'derate-catalog'

async function check(installed) {
  const child = spawn(process.execPath, [entry, '--catalog-profile', realpathSync.native(profile)], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, PATH: root + delimiter + process.env.PATH }
  })
  const closed = once(child, 'close')
  const timer = setTimeout(() => child.kill(), 20000)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function call(id, name, args) {
    const params = { name, arguments: args, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {}
    } }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) + '\n')
    const reply = JSON.parse((await lines.next()).value)
    assert.equal(reply.id, id)
    assert.equal(reply.result.structuredContent.grantsLocalTrust, false)
    return reply.result.structuredContent
  }
  try {
    const summary = await call(1, 'catalog_overview', {})
    if (!installed) {
      assert.equal(summary.error.code, 'query-unavailable')
      const parsed = await call(2, 'parse_part_number', { partNumber: 'GR0603F1000T5G00' })
      assert.equal(parsed.error, undefined)
    } else {
      assert.equal(summary.generation, 7)
      const page = await call(2, 'catalog_query', { mode: 'lookup', generation: 7, partKeys: ['test:R1'] })
      assert.equal(page.complete, true)
      assert.equal(page.records[0].packageId, 'winner')
      assert.equal(page.records[0].record.specs.resistanceOhm, 10)
    }
  } finally {
    child.stdin.end()
    const [code] = await closed
    clearTimeout(timer)
    assert.equal(code, 0)
  }
}

async function verify() {
  try {
    writeFileSync(entry, execFileSync(process.execPath, ['../tools/mcp-server/cli.cjs', '--bundle'], {
      maxBuffer: 16 * 1024 * 1024, timeout: 30000
    }))
    mkdirSync(join(root, 'bin'))
    // A working namesake on PATH must not substitute for the missing sibling.
    copyFileSync(binary, join(root, executable))
    await check(false)
    copyFileSync(binary, join(root, 'bin', executable))
    await check(true)
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
void verify().catch(error => { console.error(error); process.exitCode = 1 })
