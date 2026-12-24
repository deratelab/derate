import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { makeCatalogBridge, resolveCatalogProfile } from '../../tools/mcp-server/catalog-bridge'
const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'derate bridge '))
const profile = path.join(root, 'synthetic profile')
const entryFile = path.join(root,'main.cjs')
const executable = path.join(root,'bin',process.platform==='win32'?'derate-catalog.exe':'derate-catalog')
const fixture = path.join(root,'batch')
const hash='a'.repeat(64)
function configured() {return makeCatalogBridge({entryFile,profile})}
const deadline=()=>performance.now()+10000
function fake(body:string) {
  writeFileSync(fixture,`let incoming='';
process.stdin.on('data',chunk=>{
 incoming+=chunk.toString();
 const end=incoming.indexOf('\\n');if(end<0)return;
 const request=JSON.parse(incoming.slice(0,end));process.stdin.pause();
 const emit=v=>process.stdout.write(JSON.stringify(v)+'\\n');
 const quit=(code=0)=>process.stdout.write('',()=>process.exit(code));
 ${body}
});`)
}
const record=(k:string)=>({partKey:k,packageId:'demo',version:'1',archiveSha256:hash,usage:'reference',origin:'external',
  record:{mfr:k.split(':')[0],mpn:k.slice(k.indexOf(':')+1),schemaKey:'resistor',status:'draft'},evidenceNeedsRecheck:false})
beforeAll(()=>{
  mkdirSync(profile);mkdirSync(path.dirname(executable));writeFileSync(entryFile,'')
  copyFileSync(process.execPath,executable)
  if(process.platform!=='win32')chmodSync(executable,0o700)
})
afterAll(()=>rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}))

describe('Catalog bridge process and local path boundary',()=>{
  it('binds only explicit same absolute profile, refuses conflict/relative/link and unconfigured access',async()=>{
    expect(resolveCatalogProfile(['--catalog-profile',profile],profile)).toBe(profile)
    expect(()=>resolveCatalogProfile(['--catalog-profile',profile],root)).toThrow('catalog-profile-invalid')
    expect(()=>resolveCatalogProfile([], 'relative')).toThrow('catalog-profile-invalid')
    const link=path.join(root,'link')
    symlinkSync(profile,link,process.platform==='win32'?'junction':'dir')
    expect(()=>resolveCatalogProfile([],link)).toThrow('catalog-profile-invalid')
    const bridge=makeCatalogBridge({entryFile})
    await expect(bridge.read({mode:'summary'},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow('catalog-not-configured')
    const absent=path.join(profile,'entry.cjs');writeFileSync(absent,'')
    await expect(makeCatalogBridge({profile,entryFile:absent}).read({mode:'summary'},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow('query-unavailable')
  })
  it('streams verified frames only after exit zero and leaves parent stdin open',async()=>{
    const a=record('mfr:a'),b=record('mfr:b')
    fake(`if(process.argv[3]!=='--guarded'||process.env.DERATE_MCP_CATALOG_PROFILE)process.exit(4);
 emit({type:'page',generation:9,total:2,offset:0,parts:[${JSON.stringify(a)}]});
 emit({type:'page',generation:9,total:2,offset:1,parts:[${JSON.stringify(b)}]});
 emit({type:'complete',generation:9,checkedCount:2,returnedCount:2,total:2,nextOffset:2});quit();`)
    const out=await configured().read({mode:'scan',generation:9,offset:0,limit:2},{deadline:deadline(),signal:new AbortController().signal})
    expect(out.parts.map(r=>r.partKey)).toEqual(['mfr:a','mfr:b'])
    expect(out.nextOffset).toBe(2)
    expect(out.pages).toHaveLength(2)
  })
  it('allows empty terminal pages beyond total but rejects empty pages before total',async()=>{
    fake("emit({type:'page',generation:9,total:1,offset:2,parts:[]});emit({type:'complete',generation:9,checkedCount:0,returnedCount:0,total:1,nextOffset:2});quit();")
    const end=await configured().read({mode:'scan',generation:9,offset:2,limit:1},{deadline:deadline(),signal:new AbortController().signal})
    expect(end.nextOffset).toBe(2);expect(end.parts).toEqual([])
    fake("emit({type:'page',generation:9,total:1,offset:0,parts:[]});emit({type:'complete',generation:9,checkedCount:0,returnedCount:0,total:1,nextOffset:0});quit();")
    await expect(configured().read({mode:'scan',generation:9,offset:0,limit:1},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow('query-unavailable')
  })
  it('validates lookup window coverage and deduplication against the original request',async()=>{
    fake(`emit({type:'lookup',generation:9,parts:[${JSON.stringify(record('mfr:a'))}],missingPartKeys:['mfr:b']});emit({type:'complete',generation:9,checkedCount:2,returnedCount:1});quit();`)
    const out=await configured().read({mode:'lookup',partKeys:['mfr:a','mfr:a','mfr:b']},{deadline:deadline(),signal:new AbortController().signal})
    expect(out).toMatchObject({generation:9,checkedCount:2,returnedCount:1,missingPartKeys:['mfr:b']})
  })
  it('rejects provisional success on nonzero exit, generation drift and incomplete terminal frame',async()=>{
    const page=`emit({type:'page',generation:9,total:1,offset:0,parts:[${JSON.stringify(record('mfr:a'))}]});`
    const complete=`emit({type:'complete',generation:9,checkedCount:1,returnedCount:1,total:1,nextOffset:1});`
    for(const [code,body] of [
      ['database-unavailable',page+complete+"process.stderr.write('database-unavailable: hidden path');quit(1);"],
      ['query-unavailable',page+"emit({type:'complete',generation:8,checkedCount:1,returnedCount:1,total:1,nextOffset:1});quit();"],
      ['query-unavailable',page+'quit();']
    ]){
      fake(body)
      await expect(configured().read({mode:'scan',generation:9,offset:0,limit:1},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow(code)
    }
  })
  it('kills timed-out or cancelled children and waits for process exit',async()=>{
    fake('setInterval(()=>{},1000);')
    await expect(configured().read({mode:'summary'},{deadline:performance.now()+150,signal:new AbortController().signal})).rejects.toThrow('timeout')
    const controller=new AbortController()
    const pending=configured().read({mode:'summary'},{deadline:deadline(),signal:controller.signal})
    setTimeout(()=>controller.abort(),100)
    await expect(pending).rejects.toThrow('cancelled')
  })
  it('rejects byte-overflow and malformed frames without exposing child output',async()=>{
    fake("process.stdout.write('x'.repeat(4194305),()=>quit());")
    await expect(configured().read({mode:'summary'},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow('package-limit')
    fake("process.stdout.write(Buffer.from([255,10]),()=>quit());")
    await expect(configured().read({mode:'summary'},{deadline:deadline(),signal:new AbortController().signal})).rejects.toThrow('query-unavailable')
  })
})
