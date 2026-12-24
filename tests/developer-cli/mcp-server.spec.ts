import { afterAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { buildSync } from 'esbuild'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { MAX_FRAME_BYTES, frameFits } from '../../tools/mcp-server/protocol'

const version = '2026-07-28'
const meta = {
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': {}
}
type Reply = Record<string, any>
const children = new Set<ChildProcessWithoutNullStreams>()
afterAll(() => { for (const child of children) child.kill() })
const testServer = buildSync({
  stdin: {
    contents: `
import { serveMcp } from './protocol'
const wait = (ms, signal) => new Promise(resolve => {
  if (signal.aborted) { resolve(null); return }
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(null) }, {once:true})
})
void serveMcp({
  input: process.stdin, output: process.stdout,
  deadlineMs: Number(process.env.MCP_TEST_DEADLINE || 1000),
  tools: [{name:'probe',description:'test-only synthetic probe',inputSchema:{type:'object'}}],
  async callTool(name,args,ctx) {
    if (args.wait) await wait(args.wait,ctx.signal)
    if (typeof args.size === 'number') return {content:[{type:'text',text:'synthetic boundary'}],structuredContent:{value:String.fromCharCode(30028,92,34)+ 'x'.repeat(args.size)}}
    return {content:[{type:'text',text:args.text || 'probe'}], structuredContent:{
      schemaVersion:'derate.mcp/1.0',authority:'read-only',grantsLocalTrust:false,
      automaticRecommendationAllowed:false,tool:name,text:args.text,remaining:ctx.deadline-performance.now()}}
  }
}).then(()=>{ process.exitCode = 0 })
`,
    resolveDir: join(process.cwd(),'tools/mcp-server')
  },
  bundle: true, write: false, platform:'node', format:'cjs', target:'node20'
}).outputFiles[0].text

function launch(deadlineMs = 1000) {
  const child = spawn(process.execPath, ['-e',testServer], {
    windowsHide: true,
    env: {...process.env,MCP_TEST_DEADLINE:String(deadlineMs)}
  })
  children.add(child)
  const replies: Reply[] = []
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let stderr = ''
  child.stderr.on('data',chunk => { stderr += String(chunk) })
  lines.on('line', line => {
    replies.push(JSON.parse(line))
  })
  const closed = new Promise<number | null>(resolve => child.once('close',code => {
    children.delete(child); lines.close(); resolve(code)
  }))
  const write = (value: unknown) => child.stdin.write(JSON.stringify(value)+'\n')
  const send = (id: number | string, method: string, params = {}) => write({jsonrpc:'2.0',id,method,params})
  const call = (id: number | string, args = {}) => send(id,'tools/call',{name:'probe',arguments:args,_meta:meta})
  async function find(predicate: (frame: Reply) => boolean): Promise<Reply> {
    for (let n=0;n<400;n++) {
      const found = replies.find(predicate)
      if(found)return found
      if(child.exitCode !== null) throw Error('Synthetic subprocess exited: '+stderr)
      await new Promise(resolve => setTimeout(resolve,5))
    }
    throw Error('No response: '+JSON.stringify(replies))
  }
  const read = (id: number|string|null) => find(frame => frame.id === id)
  const end = async() => {child.stdin.end(); expect(await closed).toBe(0); expect(stderr).toBe('')}
  return {child,write,send,call,read,find,end,replies,closed}
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve,ms))

describe('MCP protocol stdio synthetic subprocess', () => {
  it('negotiates only the legacy version, retains request IDs, and requires initialized',async () => {
    const run=launch()
    try {
      run.send(1,'tools/list')
      expect((await run.read(1)).error.code).toBe(-32602)
      run.send('1','initialize',{protocolVersion:'2021-01-01',clientInfo:{name:'probe',version:'1'},capabilities:{}})
      expect((await run.read('1')).result.protocolVersion).toBe('2025-11-25')
      run.send(2,'ping')
      expect((await run.read(2)).result).toEqual({})
      run.send(3,'tools/list')
      expect((await run.read(3)).error.code).toBe(-32602)
      run.send(4,'initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'probe',version:'1'},capabilities:{}})
      expect((await run.read(4)).error.code).toBe(-32600)
      run.write({jsonrpc:'2.0',method:'notifications/initialized'})
      run.send(5,'tools/list')
      expect((await run.read(5)).result.tools[0].annotations).toEqual({readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false})
      run.send(6,'tools/call',{name:'probe',arguments:{},_meta:{progressToken:'p'}})
      expect((await run.read(6)).result.resultType).toBeUndefined()
      run.write({jsonrpc:'2.0',method:'unknown-notification'})
      await run.end()
      expect(run.replies).toHaveLength(7)
    } finally {if(run.child.exitCode===null)run.child.kill()}
  })
  it('discovers modern versions and permits direct calls, requiring per-request metadata',async () => {
    const run=launch()
    try{
      run.send(1,'ping',{_meta:meta})
      expect((await run.read(1)).result.resultType).toBe('complete')
      run.send(2,'server/discover',{_meta:meta})
      expect((await run.read(2)).result).toMatchObject({supportedVersions:['2025-11-25',version],ttlMs:0,cacheScope:'private',resultType:'complete'})
      run.send(3,'tools/list')
      expect((await run.read(3)).error.code).toBe(-32602)
      run.send(4,'tools/list',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':'2099-01-01'}})
      expect((await run.read(4)).error).toMatchObject({code:-32022,data:{requested:'2099-01-01',supported:['2025-11-25',version]}})
      run.send(5,'tools/list',{_meta:{'io.modelcontextprotocol/protocolVersion':version}})
      expect((await run.read(5)).error.code).toBe(-32602)
      run.send(6,'tools/list',{_meta:{...meta,'io.modelcontextprotocol/clientInfo':{name:1}}})
      expect((await run.read(6)).error.code).toBe(-32602)
      run.send(7,'tools/list',{_meta:meta})
      expect((await run.read(7)).result.tools).toHaveLength(1)
      run.call(8)
      expect((await run.read(8)).result).toMatchObject({resultType:'complete',structuredContent:{authority:'read-only',grantsLocalTrust:false}})
      run.send(9,'unknown',{_meta:meta})
      expect((await run.read(9)).error.code).toBe(-32601)
      run.send(10,'tools/call',{_meta:meta,name:'unknown'})
      expect((await run.read(10)).error.code).toBe(-32602)
      run.send(11,'ping',{_meta:{...meta,progressToken:1,'io.modelcontextprotocol/logLevel':'warning'}})
      expect((await run.read(11)).result.resultType).toBe('complete')
      run.send(12,'ping',{_meta:{...meta,'io.modelcontextprotocol/logLevel':'unknown'}})
      expect((await run.read(12)).error.code).toBe(-32602)
      run.send(13,'ping',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':'private-path-marker'}})
      expect((await run.read(13)).error.code).toBe(-32602)
      expect(JSON.stringify(await run.read(13))).not.toContain('private-path-marker')
      run.send(14,'server/discover')
      expect((await run.read(14)).error.code).toBe(-32602)
      run.send(15,'server/discover',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':'2099-01-01'}})
      expect((await run.read(15)).error.code).toBe(-32022)
      run.send(16,'server/discover',{_meta:{'io.modelcontextprotocol/protocolVersion':version}})
      expect((await run.read(16)).error.code).toBe(-32602)
      await run.end()
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
  it('accepts exact input bytes, rejects +1 and invalid UTF-8, safely resumes at the next frame',async () => {
    const run=launch()
    try {
      const request = {jsonrpc:'2.0',id:1,method:'ping',params:{_meta:{...meta,padding:''}}}
      const initial = JSON.stringify(request)
      request.params._meta.padding='x'.repeat(MAX_FRAME_BYTES-Buffer.byteLength(initial))
      const exact=JSON.stringify(request)
      expect(Buffer.byteLength(exact)).toBe(MAX_FRAME_BYTES)
      run.child.stdin.write(exact.slice(0,7000))
      run.child.stdin.write(exact.slice(7000)+'\r\n')
      expect((await run.read(1)).result.resultType).toBe('complete')
      run.child.stdin.write(exact+' \n')
      await run.find(r=>r.error?.code===-32700)
      run.child.stdin.write(Buffer.from([0xff,10]))
      run.send(2,'ping',{_meta:meta})
      expect((await run.read(2)).result.resultType).toBe('complete')
      expect(run.replies.filter(r=>r.error?.code===-32700)).toHaveLength(2)
      run.child.stdin.write('{"jsonrpc":"2.0","method":"ping","id":"'+ 'a'.repeat(1025)+'"}\n')
      await run.find(r=>r.error?.code===-32600)
      await run.end()
    } finally {if(run.child.exitCode===null)run.child.kill()}
  })
  it('checks complete escaped UTF-8 response frames, rejects oversized tool output',async () => {
    const run=launch()
    try {
      expect(frameFits({x:'a'.repeat(MAX_FRAME_BYTES-8)})).toBe(true)
      expect(frameFits({x:'a'.repeat(MAX_FRAME_BYTES-7)})).toBe(false)
      run.call(1,{text:'界'.repeat(60000)})
      const frame=await run.read(1)
      expect(frame.result).toMatchObject({resultType:'complete',isError:true,structuredContent:{error:{code:'limit-exceeded'}}})
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(MAX_FRAME_BYTES)
      await run.end()
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
  it('measures exact final JSON-RPC bytes including escaped strings, multibytes and ID',async () => {
    const run=launch()
    try {
      const id='id-界'
      const frame={jsonrpc:'2.0',id,result:{content:[{type:'text',text:'synthetic boundary'}],structuredContent:{value:String.fromCharCode(30028,92,34)},resultType:'complete'}}
      const size=MAX_FRAME_BYTES-Buffer.byteLength(JSON.stringify(frame),'utf8')
      run.call(id,{size})
      expect(Buffer.byteLength(JSON.stringify(await run.read(id)),'utf8')).toBe(MAX_FRAME_BYTES)
      run.call('id-界+',{size})
      expect((await run.read('id-界+')).result.structuredContent.error.code).toBe('limit-exceeded')
      await run.end()
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
  it('includes queue dwell time in the one request deadline',async () => {
    const run=launch(1000)
    try {
      run.call(1,{wait:650})
      run.call(2,{wait:600})
      expect((await run.read(1)).result.isError).toBeUndefined()
      expect((await run.read(2)).result.structuredContent.error.code).toBe('timeout')
      run.call(3)
      expect((await run.read(3)).result.resultType).toBe('complete')
      await run.end()
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
  it('keeps control responsive, cancellation silent and queue bounded; retries after timeout',async () => {
    const run=launch(500)
    try {
      run.call(1,{wait:2000})
      for(let i=2;i<=10;i++)run.call(i,{wait:2000})
      const busy=await run.read(10)
      expect(busy.result.structuredContent.error.code).toBe('busy')
      run.send(20,'ping',{_meta:meta})
      expect((await run.read(20)).result.resultType).toBe('complete')
      for(let i=2;i<=9;i++)run.write({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:i}})
      run.write({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:1}})
      run.call(21,{wait:2000})
      expect((await run.read(21)).result.structuredContent.error.code).toBe('timeout')
      run.call(22)
      expect((await run.read(22)).result.resultType).toBe('complete')
      expect(run.replies.some(r=>typeof r.id==='number'&&r.id>=1&&r.id<=9)).toBe(false)
      await run.end()
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
  it('EOF aborts work and does not publish late success',async () => {
    const run=launch()
    try {
      run.call(1,{wait:2000})
      run.send(2,'ping',{_meta:meta})
      await run.read(2)
      await run.end()
      await pause(10)
      expect(run.replies.some(r=>r.id===1)).toBe(false)
    }finally{if(run.child.exitCode===null)run.child.kill()}
  })
})
