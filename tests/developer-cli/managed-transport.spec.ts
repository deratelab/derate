import { PassThrough } from 'node:stream'
import { mkdtempSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createToolWorker } from '../../tools/mcp-server/worker-client'
import { describe, expect, it } from 'vitest'
import { createManagedTransport } from '../../tools/mcp-server/managed-transport'
import { MAX_FRAME_BYTES, serveMcp } from '../../tools/mcp-server/protocol'

type Envelope = Record<string, unknown>
const deadline = () => performance.now() + 10_000
function fixture() {
  const source = new PassThrough()
  const sink = new PassThrough()
  const frames: Envelope[] = []
  sink.on('data', (chunk: Buffer) => frames.push(JSON.parse(chunk.toString())))
  const transport = createManagedTransport(source, sink)
  const receive = (value: unknown) => source.write(JSON.stringify(value) + '\n')
  let readToken = 0
  let operation = 0
  const read = (rpcId: string | number, signal = new AbortController().signal) =>
    transport.read({mode:'summary'}, {deadline:deadline(), signal, rpcId, operationToken:++readToken})
  const client = (raw: Buffer | string) => {
    const operationToken=++operation
    receive({kind:'client-rpc',operationToken,frame:Buffer.from(raw).toString('base64')})
    return operationToken
  }
  const native = (kind: string, requestId: number, rpcId: string | number, rest = {}) =>
    receive({kind,requestId,rpcId,operationToken:requestId,...rest})
  const summary = (generation: number) => ({type:'summary',summary:{
    protocolVersion:'derate.catalog/1.0',generation,counts:{draft:0,verified:0,tombstone:0},
    mounts:[],snapshotKey:'a'.repeat(64),legacyDetected:false
  }})
  const complete = (generation: number) => ({type:'complete',generation,checkedCount:0,returnedCount:0})
  return {source,sink,frames,transport,receive,read,native,summary,complete,client}
}
describe('private managed native-child transport', () => {
  it('keeps opaque client bytes separate, including invalid UTF-8 and nested sideband shapes', () => {
    const f=fixture()
    const received: Buffer[]=[]
    f.transport.input.on('data', (chunk:Buffer) => received.push(chunk))
    const bytes=Buffer.concat([Buffer.from([255]),Buffer.from('{"kind":"catalog-read"}\n')])
    f.client(bytes)
    expect(Buffer.concat(received)).toEqual(bytes)
    expect(f.frames).toEqual([])
    expect(f.transport.lifecycle.takeToken()).toBe(1)
    expect(f.transport.lifecycle.beforeResponse(1)).toBe(true)
    f.transport.output.write(Buffer.from('{"jsonrpc":"2.0","id":4,"result":{}}\n'))
    expect(f.frames).toEqual([{kind:'client-rpc',operationToken:1,frame:Buffer.from('{"jsonrpc":"2.0","id":4,"result":{}}\n').toString('base64')}])
    f.transport.close()
  })
  it('accepts exact client wire boundary and rejects noncanonical or multiple embedded lines', () => {
    const f=fixture()
    const values: Buffer[]=[]
    f.transport.input.on('data',(chunk:Buffer)=>values.push(chunk))
    const boundary=Buffer.concat([Buffer.alloc(MAX_FRAME_BYTES+1,32),Buffer.from('\n')])
    f.client(boundary)
    expect(Buffer.concat(values)).toEqual(boundary)
    f.client('{}\n{}\n')
    expect(f.transport.failed).toBe(true)
  })
  it('releases one complete same-generation read only after the native terminal receipt', async () => {
    const f=fixture()
    let resolved=false
    const pending=f.read('client-id').then(value=>{resolved=true;return value})
    expect(f.frames[0]).toMatchObject({kind:'catalog-read',requestId:1,rpcId:'client-id',request:{mode:'summary'}})
    expect(Number(f.frames[0].remainingMs)).toBeLessThanOrEqual(10000)
    f.native('catalog-frame',1,'client-id',{frame:f.summary(7)})
    f.native('catalog-frame',1,'client-id',{frame:f.complete(7)})
    await Promise.resolve()
    expect(resolved).toBe(false)
    f.native('catalog-done',1,'client-id')
    await expect(pending).resolves.toMatchObject({generation:7,checkedCount:0,returnedCount:0})
    f.native('catalog-done',1,'client-id')
    expect(f.transport.failed).toBe(true)
  })
  it('refuses a forged or wrong typed RPC ID, malformed sideband, and incomplete completion', async () => {
    for (const variant of ['wrong-id','wrong-token','extra-field','incomplete'] as const) {
      const f=fixture()
      const p=f.read(5)
      const failure=expect(p).rejects.toThrow('query-unavailable')
      if (variant==='wrong-id') f.native('catalog-frame',1,'5',{frame:f.summary(7)})
      if (variant==='wrong-token') f.native('catalog-frame',1,5,{frame:f.summary(7),operationToken:2})
      if (variant==='extra-field') f.native('catalog-frame',1,5,{frame:f.summary(7),profile:'not-allowed'})
      if (variant==='incomplete') f.native('catalog-done',1,5)
      await failure
      expect(f.transport.failed).toBe(true)
    }
  })
  it('rejects generation drift and emits no raw Catalog frame to the client', async () => {
    const f=fixture()
    const p=f.read(5)
    const failure=expect(p).rejects.toThrow('query-unavailable')
    f.native('catalog-frame',1,5,{frame:f.summary(7)})
    f.native('catalog-frame',1,5,{frame:f.complete(8)})
    await failure
    expect(f.transport.failed).toBe(true)
    expect(f.frames).toHaveLength(1)
  })
  it('cancels only the matching request; late terminal frames cannot satisfy a new read', async () => {
    const f=fixture()
    const controller=new AbortController()
    const p=f.read('old',controller.signal)
    const cancelled=expect(p).rejects.toThrow('cancelled')
    controller.abort()
    await cancelled
    expect(f.frames[1]).toEqual({kind:'catalog-cancel',requestId:1,rpcId:'old',operationToken:1})
    const fresh=f.read('new')
    expect(f.frames[2]).toMatchObject({kind:'catalog-read',requestId:2,rpcId:'new'})
    f.native('catalog-frame',1,'old',{frame:f.summary(1)})
    f.native('catalog-done',1,'old')
    f.native('catalog-frame',2,'new',{frame:f.summary(8)})
    f.native('catalog-frame',2,'new',{frame:f.complete(8)})
    f.native('catalog-done',2,'new')
    await expect(fresh).resolves.toMatchObject({generation:8})
    expect(f.transport.failed).toBe(false)
    f.transport.close()
  })
  it('rejects unknown path/SQL fields, over-budget batch, and concurrent request', async () => {
    const f=fixture()
    const ctx={deadline:deadline(),signal:new AbortController().signal,rpcId:1,operationToken:1}
    // Explicit cast represents hostile runtime input, not a supported API.
    const injected={mode:'summary',profile:'synthetic',sql:'SELECT 1'} as unknown as {mode:'summary'}
    await expect(f.transport.read(injected,ctx)).rejects.toThrow('query-unavailable')
    await expect(f.transport.read({mode:'lookup',partKeys:['x'.repeat(512*1024)]},ctx)).rejects.toThrow('query-invalid')
    expect(f.frames).toEqual([])
    const p=f.read(1)
    await expect(f.read(2)).rejects.toThrow('query-unavailable')
    f.native('catalog-error',1,1,{code:'catalog-not-configured'})
    await expect(p).rejects.toThrow('catalog-not-configured')
    f.transport.close()
  })
  it('accounts aggregate bytes even for a retired request and accepts fragmented envelopes', async () => {
    const f=fixture()
    const controller=new AbortController()
    const p=f.read('retired',controller.signal)
    const rejected=expect(p).rejects.toThrow('cancelled')
    controller.abort()
    await rejected
    const envelope=Buffer.from(JSON.stringify({kind:'catalog-frame',requestId:1,rpcId:'retired',operationToken:1,
      frame:{type:'page',payload:'z'.repeat(4*1024*1024-128)}})+'\n')
    // Each frame is under 4 MiB, but eleven frames exceed the 40 MiB aggregate.
    for (let i=0;i<10;i++) {
      f.source.write(envelope.subarray(0,17))
      f.source.write(envelope.subarray(17))
      expect(f.transport.failed).toBe(false)
    }
    f.source.write(envelope)
    expect(f.transport.failed).toBe(true)
  }, 15000)
  it('refuses oversize native frame and sanitizes an unexpected native error', async () => {
    const f=fixture()
    const p=f.read(6)
    const failure=expect(p).rejects.toThrow('query-unavailable')
    f.native('catalog-frame',1,6,{frame:{type:'summary',payload:'x'.repeat(4*1024*1024)}})
    await failure
    expect(f.transport.failed).toBe(true)
    const other=fixture()
    const p2=other.read(7)
    other.native('catalog-error',1,7,{code:'internal hidden path'})
    await expect(p2).rejects.toThrow('query-unavailable')
    expect(other.transport.failed).toBe(false)
    other.transport.close()
  })
  it('retires >64 pure cancellations with trusted original token and permits request-ID reuse', async () => {
    const f=fixture()
    const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}
    const served=serveMcp({
      input:f.transport.input,output:f.transport.output,managedLifecycle:f.transport.lifecycle,
      tools:[{name:'probe'}],
      callTool:async (_name,_args,ctx)=>new Promise(resolve=>{
        if (ctx.signal.aborted) resolve({})
        else ctx.signal.addEventListener('abort',()=>resolve({}),{once:true})
      }),
      teardown:()=>f.transport.close()
    })
    for (let i=0;i<70;i++) {
      const token=f.client(JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{_meta:meta,name:'probe'}})+'\n')
      const notice=f.client(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:7}})+'\n')
      await new Promise<void>(resolve=>setImmediate(resolve))
      expect(f.frames.at(-2)).toEqual({kind:'request-settled',operationToken:token,rpcId:7})
      expect(f.frames.at(-1)).toEqual({kind:'request-settled',operationToken:notice,rpcId:null})
    }
    expect(f.frames).toHaveLength(140)
    const token=f.client('{"jsonrpc":"2.0","id":7.0,"method":"ping","params":{"_meta":'+JSON.stringify(meta)+'}}\n')
    expect(f.frames.at(-1)).toMatchObject({kind:'client-rpc',operationToken:token})
    expect(JSON.parse(Buffer.from(String(f.frames.at(-1)?.frame),'base64').toString())).toMatchObject({id:7,result:{resultType:'complete'}})
    expect(f.transport.failed).toBe(false)
    f.transport.close(); await served
  })
  it('retires queued and active jobs separately; malformed or duplicate RPC retains its own operation identity', async () => {
    const f=fixture()
    const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}
    const served=serveMcp({
      input:f.transport.input,output:f.transport.output,managedLifecycle:f.transport.lifecycle,
      tools:[{name:'probe'}],
      callTool:async (_name,_args,ctx)=>new Promise(resolve=>{
        if (ctx.signal.aborted) resolve({})
        else ctx.signal.addEventListener('abort',()=>resolve({}),{once:true})
      }),teardown:()=>f.transport.close()
    })
    const call=(id:number)=>f.client(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{_meta:meta,name:'probe'}})+'\n')
    const cancel=(id:number)=>f.client(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id}})+'\n')
    const active=call(1), queued=call(2), duplicate=call(1)
    expect(f.frames.at(-1)).toMatchObject({kind:'client-rpc',operationToken:duplicate})
    expect(JSON.parse(Buffer.from(String(f.frames.at(-1)?.frame),'base64').toString())).toMatchObject({id:null,error:{code:-32600}})
    const notice=cancel(2)
    expect(f.frames.at(-2)).toEqual({kind:'request-settled',operationToken:queued,rpcId:2})
    expect(f.frames.at(-1)).toEqual({kind:'request-settled',operationToken:notice,rpcId:null})
    const malformed=f.client('{"jsonrpc":"1.0","id":1,"method":"ping"}\n')
    await new Promise<void>(resolve=>setImmediate(resolve))
    expect(f.frames.at(-1)).toMatchObject({kind:'client-rpc',operationToken:malformed})
    const finalNotice=cancel(1)
    expect(f.frames.at(-2)).toEqual({kind:'request-settled',operationToken:active,rpcId:1})
    expect(f.frames.at(-1)).toEqual({kind:'request-settled',operationToken:finalNotice,rpcId:null})
    f.transport.close(); await served
  })

  it('proactively terminates a real Worker after closed Catalog data was delivered but before tool result', async () => {
    const f=fixture()
    const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'derate-managed-revoke-'))
    const worker=join(dir,'worker.cjs')
    const flags=new Int32Array(new SharedArrayBuffer(8))
    writeFileSync(worker, `
      const {parentPort}=require('node:worker_threads')
      parentPort.on('message',job=>{
        if(job.kind!=='derate-mcp-tool')return
        const flags=new Int32Array(job.args.flags)
        if(job.args.catalog){
          parentPort.once('message',msg=>{
            if(msg.type!=='catalog-result'||msg.value.generation!==7||msg.token!==job.token)throw Error('unexpected read')
            Atomics.store(flags,0,1)
            Atomics.wait(flags,0,1,5000)
            Atomics.store(flags,0,2)
            parentPort.postMessage({type:'tool-result',token:job.token,result:{forbiddenLateCatalog:true}})
          })
          parentPort.postMessage({type:'catalog-request',token:job.token,request:{mode:'summary'}})
        }else{
          Atomics.store(flags,1,1)
          Atomics.wait(flags,1,1,5000)
          parentPort.postMessage({type:'tool-result',token:job.token,result:{pureResult:true}})
        }
      })
    `)
    let finished=0
    const pool=createToolWorker(worker,f.transport)
    const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}
    const served=serveMcp({
      input:f.transport.input,output:f.transport.output,managedLifecycle:f.transport.lifecycle,
      tools:[{name:'probe'}],
      callTool:(name,args,context)=>pool.run(name,{catalog:args.catalog,flags:flags.buffer},context)
        .finally(()=>{finished++}),
      teardown:async()=>{await pool.close();f.transport.close()}
    })
    const until=async (predicate:()=>boolean)=>{
      const end=performance.now()+3000
      while(!predicate()&&performance.now()<end) await new Promise(resolve=>setTimeout(resolve,5))
      expect(predicate()).toBe(true)
    }
    const call=(catalog:boolean)=>f.client(JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{_meta:meta,name:'probe',arguments:{catalog}}})+'\n')
    try {
      const old=call(true)
      await until(()=>f.frames.some(frame=>frame.kind==='catalog-read'&&frame.operationToken===old))
      f.native('catalog-frame',1,7,{operationToken:old,frame:f.summary(7)})
      f.native('catalog-frame',1,7,{operationToken:old,frame:f.complete(7)})
      f.native('catalog-done',1,7,{operationToken:old})
      await until(()=>Atomics.load(flags,0)===1)
      // The real worker has read the completed generation and is busy, not
      // awaiting native I/O. It must be terminated before any stale result.
      f.receive({kind:'catalog-revoke',operationToken:old})
      await until(()=>finished===1)
      await until(()=>f.frames.some(frame=>frame.kind==='client-rpc'&&frame.operationToken===old))
      const denial=f.frames.find(frame=>frame.kind==='client-rpc'&&frame.operationToken===old)!
      expect(JSON.parse(Buffer.from(String(denial.frame),'base64').toString())).toMatchObject({
        id:7,result:{isError:true,structuredContent:{error:{code:'cancelled'},grantsLocalTrust:false}}
      })
      expect(Atomics.load(flags,0)).toBe(1) // synchronous work never reached the late result
      const fresh=call(false)
      await until(()=>Atomics.load(flags,1)===1)
      f.receive({kind:'catalog-revoke',operationToken:old})
      f.receive({kind:'catalog-revoke',operationToken:fresh})
      await new Promise<void>(resolve=>setImmediate(resolve))
      expect(finished).toBe(1)
      Atomics.store(flags,1,2); Atomics.notify(flags,1)
      await until(()=>finished===2)
      await until(()=>f.frames.some(frame=>frame.kind==='client-rpc'&&frame.operationToken===fresh))
      const reply=f.frames.find(frame=>frame.kind==='client-rpc'&&frame.operationToken===fresh)!
      expect(JSON.parse(Buffer.from(String(reply.frame),'base64').toString())).toMatchObject({id:7,result:{pureResult:true}})
      expect(f.transport.failed).toBe(false)
    } finally {
      Atomics.store(flags,0,2); Atomics.notify(flags,0)
      Atomics.store(flags,1,2); Atomics.notify(flags,1)
      f.transport.close(); await served
      rmSync(worker,{force:true}); rmdirSync(dir)
    }
  }, 15000)

})
