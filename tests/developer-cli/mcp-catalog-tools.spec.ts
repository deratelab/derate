import { expect, it } from 'vitest'
import { performance } from 'node:perf_hooks'
import { catalogTool, catalogRecordView } from '../../tools/mcp-server/catalog-tools'
import { MAX_FRAME_BYTES, type ToolContext } from '../../tools/mcp-server/protocol'
import type { CatalogBatchRequest, CatalogBatchResult, CatalogRecord } from '../../tools/mcp-server/catalog-bridge'

const context = (modern: boolean): ToolContext => ({ modern,id:'x'.repeat(1010),deadline:performance.now()+15000,signal:new AbortController().signal })
const sha = 'a'.repeat(64)
function row(index: number, matches: boolean, long = false): CatalogRecord {
  const mpn = 'P'+String(index).padStart(4,'0')+(long ? '"漢'.repeat(100) : '')
  return { partKey:'synthetic:'+mpn,packageId:'synthetic',version:'1',archiveSha256:sha,
    origin:'embedded',usage:'reference',evidenceNeedsRecheck:index===1,
    record:{mfr:'synthetic',mpn,schemaKey:'dcdc',status:'verified',lifecycleStatus:'nrnd',
      specs:{ inputVoltageMinV:1,inputVoltageMaxV:matches?12:4,outputMode:'fixed',outputVoltageV:3.3,
        outputCurrentMaxA:1, topology:'buck', customParams:[{ key:'leak',value:'private-path' }] },
      documents:['private'],evidence:['private'],verification:{ user:'private' }, specsSummary:'private-path' } }
}
function scan(rows: readonly CatalogRecord[]) {
  const reads: CatalogBatchRequest[] = []
  return { reads, read: async (request: CatalogBatchRequest): Promise<CatalogBatchResult> => {
    reads.push(request)
    if (request.mode !== 'scan') throw Error('query-invalid')
    const parts=rows.slice(request.offset,request.offset+request.limit)
    return {generation:7,pages:[],parts:[...parts],missingPartKeys:[],checkedCount:parts.length,returnedCount:parts.length,total:rows.length,nextOffset:request.offset+parts.length}
  } }
}
const args={mode:'power_filter',category:'dcdc',generation:7,fields:{inputMax:'5V'}}
function structured(result: Record<string,unknown>): Record<string,unknown> {
  return result.structuredContent as Record<string,unknown>
}
function text(result: Record<string,unknown>): string {
  return (result.content as { text: string }[])[0].text
}
function bytes(out: Record<string,unknown>,ctx:ToolContext):number {
  return Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',id:ctx.id,result:ctx.modern?{...out,resultType:'complete'}:out}),'utf8')
}
for (const modern of [false,true]) {
  it('reports partial zero matches without claiming whole catalog absence: '+modern,async()=>{
    const rows=Array.from({length:2001},(_,i)=>row(i+1,i===2000))
    const port=scan(rows)
    const first=await catalogTool('catalog_query',args,context(modern),port.read)
    expect(port.reads).toEqual([{mode:'scan',generation:7,offset:0,limit:2000}])
    expect(structured(first)).toMatchObject({checkedCount:2000,scannedCount:2000,matchedCount:0,returnedCount:0,
      uncheckedCount:1,omittedCount:null,complete:false,nextScanOffset:2000,total:2001,incompleteReasons:['scan-budget']})
    expect(text(first)).toMatch(/^Incomplete result:/)
    expect(text(first)).toContain('1 underlying records not checked')
    const second=await catalogTool('catalog_query',structured(first).nextScan as Record<string,unknown>,context(modern),port.read)
    expect(structured(second)).toMatchObject({checkedCount:1,scannedCount:1,matchedCount:1,returnedCount:1,
      uncheckedCount:0,omittedCount:0,complete:true,total:2001,nextScanOffset:2001})
  })
  it('stops before the first unreturned match against the full frame budget: '+modern,async()=>{
    const rows=Array.from({length:2000},(_,i)=>row(i+1,true,true))
    const port=scan(rows),ctx=context(modern)
    const out=await catalogTool('catalog_query',args,ctx,port.read)
    const data=structured(out),records=data.records as Record<string,unknown>[]
    expect(port.reads).toHaveLength(1)
    expect(bytes(out,ctx)).toBeLessThanOrEqual(MAX_FRAME_BYTES)
    expect(records.length).toBeGreaterThan(0)
    expect(records.length).toBeLessThan(2000)
    const n=records.length
    expect(records.map(x=>x.partKey)).toEqual(rows.slice(0,n).map(x=>x.partKey))
    expect(data).toMatchObject({checkedCount:2000,scannedCount:n,matchedCount:2000,returnedCount:n,
      uncheckedCount:0,omittedKnownMatches:2000-n,omittedCount:2000-n,nextScanOffset:n,complete:false,incompleteReasons:['frame-budget']})
    expect(text(out)).toMatch(/^Incomplete result:/)
    expect(text(out)).toContain('virtual-reference-only')
    expect(text(out)).toContain('evidence-needs-recheck')
    expect(text(out)).toContain('known retained records not shown')
    expect(JSON.stringify(out)).not.toContain('private-path')
    const next=await catalogTool('catalog_query',data.nextScan as Record<string,unknown>,context(modern),port.read)
    expect((structured(next).records as Record<string,unknown>[])[0].partKey).toBe(rows[n].partKey)
  })
}
it('excludes all raw private fields and suppresses tombstone specs without granting authority',()=>{
  const original=row(1,true)
  const tombstone={...original,record:{...original.record,status:'tombstone'}}
  const value=catalogRecordView(tombstone,7)
  expect(value).toMatchObject({recordStatus:'tombstone',canAutoSelectViaMcp:false,evidenceIncluded:false,record:{mpn:'P0001',schemaKey:'dcdc'},warnings:expect.arrayContaining(['tombstone'])})
  expect(value.record).not.toHaveProperty('specs')
  expect(JSON.stringify(catalogRecordView(original,7))).not.toContain('private')
})
it('does not call the bridge for unknown fields or wrong types',async()=>{
  const port=scan([])
  for(const query of [{...args,sql:'SELECT'},{...args,fields:{inputMax:5}},{...args,offset:2.1},{...args,category:'mcu'},{...args,fields:{topology:'not-supported'}}]) {
    const out=await catalogTool('catalog_query',query,context(false),port.read)
    expect(out.isError).toBe(true)
    expect(structured(out)).toHaveProperty('error.code','query-invalid')
  }
  expect(port.reads).toHaveLength(0)
})
it('keeps lookup request order, distinct missing and duplicate identity reports',async()=>{
  const a=row(1,true), b=row(2,true),missing='synthetic:missing'
  const result=await catalogTool('catalog_query',{mode:'lookup',generation:7,partKeys:[b.partKey,missing,a.partKey,b.partKey]},context(true),
    async()=>({generation:7,pages:[],parts:[b,a],missingPartKeys:[missing],checkedCount:3,returnedCount:2}))
  const payload=structured(result)
  expect(payload).toMatchObject({inputCount:4,checkedCount:4,returnedCount:4,complete:true,missingPartKeys:[missing]})
  expect((payload.records as Record<string,unknown>[]).map(r=>r.partKey)).toEqual([b.partKey,a.partKey,b.partKey])
})
it('preserves tombstones and advances ordinary page by actual count',async()=>{
  const source=row(1,true)
  const port=scan([{...source,record:{...source.record,status:'tombstone'}},row(2,true)])
  const out=await catalogTool('catalog_query',{mode:'page',generation:7,offset:0,limit:1},context(false),port.read)
  expect(structured(out)).toMatchObject({complete:true,returnedCount:1,nextOffset:1,hasMore:true,total:2})
  expect((structured(out).records as Record<string,unknown>[])[0]).toHaveProperty('recordStatus','tombstone')
})


it('projects only approved overview mount, counts and snapshot fields', async () => {
  let called=0
  const out=await catalogTool('catalog_overview',{},context(true),async request=>{
    expect(request).toEqual({mode:'summary'})
    called++
    return {generation:7,pages:[],parts:[],missingPartKeys:[],checkedCount:0,returnedCount:0, summary:{
      generation:7,snapshotKey:sha,legacyDetected:false,sourceId:'private',history:['private'],
      counts:{draft:2,verified:3,tombstone:1,private:'private'},
      mounts:[{packageId:'synthetic',version:'1',origin:'embedded',desktopMountUsage:'reference',enabled:true,
        priority:0,partCount:6,shadowedCount:0,archiveSha256:sha,sourceId:'private',path:'private'}]
    }}
  })
  expect(called).toBe(1)
  expect(structured(out)).toMatchObject({generation:7,snapshotKey:sha,counts:{draft:2,verified:3,tombstone:1}})
  expect(JSON.stringify(out)).not.toContain('private')
  expect(text(out)).toContain('not purchasable')
  expect(text(out)).toContain('generation: 7')
})
it('rejects a scan with generation mismatch rather than returning partial results', async()=>{
  const out=await catalogTool('catalog_query',args,context(false),async()=>({generation:8,pages:[],parts:[],missingPartKeys:[],checkedCount:0,returnedCount:0,total:0}))
  expect(structured(out)).toHaveProperty('error.code','stale-generation')
})
