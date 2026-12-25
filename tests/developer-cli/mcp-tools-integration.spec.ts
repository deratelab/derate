import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const profiles = ['zero', 'many', 'clean', 'blocked'] as const
type Profile = (typeof profiles)[number]
type Reply = { id: number; result?: { content: { text: string }[]; structuredContent: Record<string, unknown>; isError?: boolean }; error?: unknown }
const marker = 'giantohm:GR0603F100RT5G00'
const nativeFixture = [
  "const path = require('node:path')",
  "const profile = path.basename(process.argv[2])",
  "const emit = value => process.stdout.write(JSON.stringify(value) + '\\n')",
  "const prefix = (i, wide) => 'P'+String(i).padStart(4,'0')+(wide?'-'+'x'.repeat(180):'')",
  "const power = i => { const mpn=prefix(i,profile==='many'); return {partKey:'synthetic:'+mpn,packageId:'synthetic',version:'v1',archiveSha256:'a'.repeat(64),usage:'reference',origin:i===1?'embedded':'external',evidenceNeedsRecheck:i===2,record:{mfr:'synthetic',mpn,schemaKey:'dcdc',status:'verified',packageCode:'SOT-23',specs:{inputVoltageMinV:1,inputVoltageMaxV:profile==='zero'&&i<2001?4:12,outputVoltageV:3.3,outputCurrentMaxA:1,outputMode:'fixed',topology:'buck'}}} }",
  "const marker='giantohm:GR0603F100RT5G00'",
  "const passive = {partKey:marker,packageId:'synthetic',version:'v1',archiveSha256:'a'.repeat(64),usage:'selection',origin:'external',evidenceNeedsRecheck:false,record:{mfr:'giantohm',mpn:'GR0603F100RT5G00',schemaKey:'resistor',status:profile==='blocked'?'tombstone':'verified',lifecycleStatus:'active',specs:{resistanceOhm:100}}}",
  "const summary = {protocolVersion:'derate.catalog/1.0',generation:7,mounts:[],counts:{draft:0,verified:1,tombstone:0},snapshotKey:'b'.repeat(64),legacyDetected:false}",
  "let buffer=''",
  "process.stdin.setEncoding('utf8').on('data', chunk => {",
  "  buffer+=chunk; if (!buffer.includes('\\n'))return; const request=JSON.parse(buffer.trim()); process.stdin.destroy()",
  "  if (request.mode==='summary'||request.includeSummary) emit({type:'summary',summary})",
  "  if(request.mode==='summary') return emit({type:'complete',generation:7,checkedCount:0,returnedCount:0})",
  "  if(request.mode==='lookup'){const keys=[...new Set(request.partKeys)]; let returned=0; for(let i=0;i<keys.length;i+=50){const group=keys.slice(i,i+50);const parts=group.includes(marker)?[passive]:[];returned+=parts.length;emit({type:'lookup',generation:7,parts,missingPartKeys:group.filter(k=>k!==marker)})};return emit({type:'complete',generation:7,checkedCount:keys.length,returnedCount:returned})}",
  "  const total=profile==='zero'?2001:2000;const end=Math.min(total,request.offset+request.limit);let seen=0",
  "  for(let start=request.offset;start<end;start+=200){const len=Math.min(200,end-start);const parts=Array.from({length:len},(_,off)=>power(start+off+1));emit({type:'page',generation:7,total,offset:start,parts});seen+=len}",
  "  if(!seen)emit({type:'page',generation:7,total,offset:request.offset,parts:[]})",
  "  emit({type:'complete',generation:7,checkedCount:seen,returnedCount:seen,total,nextOffset:request.offset+seen})",
  "})"
].join('\n')

let root = ''
let entry = ''
let binary = ''
beforeAll(() => {
  const launchEnv = { ...process.env }
  delete launchEnv.DERATE_MCP_CATALOG_PROFILE
  const bundle = spawnSync(process.execPath, ['tools/mcp-server/cli.cjs', '--bundle'], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 25000, env: launchEnv
  })
  expect(bundle.status, bundle.stderr).toBe(0)
  root = mkdtempSync(join(realpathSync.native(tmpdir()), 'derate mcp tools-'))
  entry = join(root, 'service.cjs')
  const bin = join(root, 'bin'); mkdirSync(bin)
  binary = join(bin, process.platform === 'win32' ? 'derate-catalog.exe' : 'derate-catalog')
  writeFileSync(entry, bundle.stdout)
  copyFileSync(process.execPath, binary)
  if (process.platform !== 'win32') chmodSync(binary, 0o755)
  writeFileSync(join(root, 'batch'), nativeFixture)
  for (const profile of profiles) mkdirSync(join(root, profile))
}, 30000)

afterAll(() => {
  if (!root) return
  for (const file of [entry, binary, join(root, 'batch')]) {
    if (file && basename(file)) rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 })
  }
  for (const dir of [...profiles, 'bin']) rmdirSync(join(root, dir))
  rmdirSync(root)
})

async function host(modern: boolean, profile?: Profile) {
  const env = { ...process.env }
  delete env.DERATE_MCP_CATALOG_PROFILE
  const child = spawn(process.execPath, [entry, ...(profile ? ['--catalog-profile', join(root, profile)] : [])], {
    cwd: root, env, stdio: ['pipe','pipe','pipe'], windowsHide: true, shell: false
  })
  let diagnostics = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += String(chunk).slice(0, 256) })
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const reader = createInterface({ input: child.stdout })
  const waiting = new Map<number, { resolve: (value: Reply) => void; reject: (error: Error) => void }>()
  reader.on('line', (line) => {
    const frame = JSON.parse(line) as Reply
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(262144)
    waiting.get(frame.id)?.resolve(frame)
  })
  child.on('error', () => { for (const slot of waiting.values()) slot.reject(new Error('spawn failed')) })
  child.on('close', () => { for (const slot of waiting.values()) slot.reject(new Error('MCP closed: ' + diagnostics)) })
  let sequence = 0
  async function request(method: string, params?: Record<string, unknown>) {
    const id = ++sequence
    const reply = new Promise<Reply>((resolve, reject) => { waiting.set(id, { resolve, reject }) })
    const timer = setTimeout(() => waiting.get(id)?.reject(new Error('MCP response timeout: ' + diagnostics)), 13000)
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id, params: modern ? { ...params, _meta:meta } : params }) + '\n')
    try { return await reply } finally { clearTimeout(timer); waiting.delete(id) }
  }
  const close = async () => {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 2500)
    await closed
    clearTimeout(timer)
    reader.close()
  }
  if (!modern) {
    try {
      const initialized = await request('initialize', {
        protocolVersion: '2025-11-25', clientInfo: { name: 'synthetic', version: '1' }, capabilities: {}
      })
      expect(initialized.error).toBeUndefined()
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    } catch (error) { await close(); throw error }
  }
  return { request, close }
}

const tool = async (
  session: Awaited<ReturnType<typeof host>>, name: string, args: Record<string, unknown>
) => {
  const response = await session.request('tools/call', { name, arguments: args })
  expect(response.error).toBeUndefined()
  expect(response.result?.structuredContent).toMatchObject({
    schemaVersion: 'derate.mcp/1.0', authority: 'read-only', grantsLocalTrust: false, automaticRecommendationAllowed: false, tool: name
  })
  if (!response.result) throw Error('missing result')
  return response.result
}

const scan = { generation: 7, mode: 'power_filter', category: 'dcdc', fields: { inputMax: '5 V' } }
const rows = [
  { category: 'resistor', fields: [{ name: 'manufacturerPartNumber', value: 'GR0603F100RT5G00' }, { name: 'manufacturer', value: 'giantohm' }] },
  { fields: [{ name: 'manufacturerPartNumber', value: 'UC-UNKNOWN-123' }] }
]

describe.each([false, true])('MCP business transport modern=%s', modern => {
  it('discovers exactly five read-only tools and keeps pure operations usable with no profile', async () => {
    const session = await host(modern)
    try {
      const listResponse = await session.request('tools/list')
      const result = listResponse.result as unknown as {
        tools: { name: string; description: string; annotations: Record<string, boolean> }[]
      }
      expect(result.tools.map(x=>x.name).sort()).toEqual(['bom_precheck','calculate_circuit','catalog_overview','catalog_query','parse_part_number'])
      expect(result.tools.every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint && t.annotations.idempotentHint && !t.annotations.openWorldHint)).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(listResponse), 'utf8')).toBeLessThan(16 * 1024)
      const desc = (name: string) => result.tools.find(tool => tool.name === name)?.description ?? ''
      for (const toolDef of result.tools) {
        const sentences = toolDef.description.split(/\.\s+/).filter(Boolean)
        expect(sentences.length).toBeGreaterThanOrEqual(2)
        expect(sentences.length).toBeLessThanOrEqual(3)
        expect(Buffer.byteLength(toolDef.description, 'utf8')).toBeLessThan(512)
      }
      expect(desc('calculate_circuit')).toMatch(/read-only engineering estimate/i)
      expect(desc('calculate_circuit')).toMatch(/do not claim component selection, catalog verification, or procurement approval/i)
      expect(desc('parse_part_number')).toContain('skuVerified: false')
      expect(desc('parse_part_number')).toMatch(/never checks the local Catalog/i)
      expect(desc('parse_part_number')).toMatch(/do not claim a part exists, is verified, or is purchasable/i)
      expect(desc('catalog_overview')).toContain('origin "embedded"')
      expect(desc('catalog_overview')).toContain('desktopMountUsage')
      expect(desc('catalog_overview')).toMatch(/not purchasable/i)
      expect(desc('catalog_query')).toContain('recordStatus "tombstone"')
      expect(desc('catalog_query')).toContain('origin "embedded"')
      expect(desc('catalog_query')).toContain('canAutoSelectViaMcp')
      expect(desc('catalog_query')).toContain('complete is false')
      expect(desc('catalog_query')).toContain('uncheckedCount > 0')
      expect(desc('catalog_query')).toContain('evidenceIncluded is false')
      expect(desc('catalog_query')).not.toMatch(/\bscore\b|match(?:ing)?\s*(?:rate|percent|degree)|%/i)
      expect(desc('bom_precheck')).toContain('complete is false')
      expect(desc('bom_precheck')).toContain('catalogStatus is not "checked"')
      expect(desc('bom_precheck')).toMatch(/do not claim the full BOM is risk-free/i)
      // Clients that only project top-level properties still need every mode.
      const schema = (name: string) => result.tools.find(tool => tool.name === name)
      expect(schema('catalog_query')).toMatchObject({ inputSchema: { required: ['generation', 'mode'],
        properties: { mode: { enum: ['lookup', 'page', 'power_filter'] }, partKeys: { type: 'array' },
          fields: { properties: { inputMax: { type: 'string' } } } } } })
      expect(schema('calculate_circuit')).toMatchObject({ inputSchema: { properties: {
        input: { properties: { vin: {}, vinMin: {}, fr: {} } } } } })
      expect(schema('parse_part_number')).toMatchObject({ inputSchema: { properties: { partNumber: {}, partNumbers: {} } } })
      expect(schema('bom_precheck')).toMatchObject({ inputSchema: { properties: { lines: {}, rows: {}, includeLocalCatalogRisks: {} } } })
      const calc = await tool(session, 'calculate_circuit', { calculator: 'buck', input: {
        vin:12,vout:5,iout:1,fsw:100000,deltaIl:0.3,deltaVout:0.05,deltaVin:0.1,vref:0.6
      } })
      expect(calc.isError).not.toBe(true)
      const parse = await tool(session, 'parse_part_number', { partNumber: 'GR0603F1000T5G00', category: 'resistor' })
      expect(parse.isError).not.toBe(true)
      const unavailable = await tool(session, 'catalog_overview', {})
      expect(unavailable.structuredContent.error).toMatchObject({ code: 'catalog-not-configured' })
    } finally { await session.close() }
  }, 16000)

  it.each(['zero', 'many'] as const)('reports bounded scan coverage for %s without overclaiming', async profile => {
    const session = await host(modern, profile)
    try {
      const result = await tool(session, 'catalog_query', scan)
      const body = result.structuredContent
      expect(result.isError).not.toBe(true)
      expect(body.complete).toBe(false)
      expect(body.incompleteReasons).not.toEqual([])
      expect(typeof body.omittedCount === 'number' || body.omittedCount === null).toBe(true)
      expect(result.content[0].text).toMatch(/^(?:result is )?(?:result )?incomplete\b/i)
      if (profile === 'zero') {
        expect(body.scannedCount).toBe(2000)
        expect(body.returnedCount).toBe(0)
        expect(body.nextScanOffset).toBe(2000)
        const next = await tool(session, 'catalog_query', { ...scan, offset: 2000 })
        expect(next.structuredContent).toMatchObject({ returnedCount:1, scannedCount:1, complete:true })
      } else {
        expect(typeof body.returnedCount).toBe('number')
        expect(body.returnedCount).toBeGreaterThan(0)
        expect(body.returnedCount).toBeLessThan(2000)
        expect(body.nextScanOffset).toBe(body.returnedCount)
        expect(body.scannedCount).toBe(body.returnedCount)
        expect(body.omittedKnownMatches).toBeGreaterThan(0)
        expect(body.checkedCount).toBe(2000)
        expect(body.uncheckedCount).toBe(0)
        expect(body.omittedCount).toBe(body.omittedKnownMatches)
      }
    } finally { await session.close() }
  }, 22000)

  it.each(['clean', 'blocked'] as const)('states incomplete BOM coverage and preserves the %s risk verdict', async profile => {
    const session = await host(modern, profile)
    try {
      const result = await tool(session, 'bom_precheck', { rows, includeLocalCatalogRisks: true, generation: 7 })
      const body = result.structuredContent
      expect(result.isError).not.toBe(true)
      expect(body).toMatchObject({ complete:false, inputCount:2, checkedCount:2 })
      expect(Number((body.catalogCoverage as { unmappedIdentityOccurrences: number }).unmappedIdentityOccurrences)).toBeGreaterThanOrEqual(1)
      expect(body.incompleteReasons).not.toEqual([])
      expect(result.content[0].text).toMatch(/^(?:result is )?(?:result )?incomplete\b/i)
      if (profile === 'blocked') {
        expect(body.blockedPartKeys).toEqual([marker])
        expect(JSON.stringify(body)).toContain('tombstone')
        expect(result.content[0].text).toMatch(/tombstone|blocked/i)
      } else expect(JSON.stringify(body)).not.toContain('"tombstone"')
    } finally { await session.close() }
  }, 16000)

  it('preserves exact bom_precheck error codes over stdio without collapsing into tool-failed', async () => {
    const session = await host(modern)
    try {
      const invalid = await tool(session, 'bom_precheck', { lines: ['10k 0603'], generation: 7 })
      expect(invalid.isError).toBe(true)
      expect(invalid.structuredContent).toMatchObject({
        schemaVersion: 'derate.mcp/1.0', authority: 'read-only', grantsLocalTrust: false,
        automaticRecommendationAllowed: false, tool: 'bom_precheck', error: { code: 'invalid-input' }
      })
      const unconfigured = await tool(session, 'bom_precheck', { rows, includeLocalCatalogRisks: true })
      expect(unconfigured.isError).toBe(true)
      expect(unconfigured.structuredContent).toMatchObject({
        tool: 'bom_precheck', error: { code: 'catalog-not-configured' }
      })
    } finally { await session.close() }
  }, 12000)
})
