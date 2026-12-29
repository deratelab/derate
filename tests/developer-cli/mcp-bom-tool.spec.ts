import { describe, expect, it, vi } from 'vitest'
import { BusinessEngine } from '@/features/materials/engine'
import { bomTool } from '../../tools/mcp-server/bom-tool'
import type { CatalogBatchRequest, CatalogBatchResult, CatalogRecord } from '../../tools/mcp-server/catalog-bridge'
import type { ToolContext } from '../../tools/mcp-server/protocol'
const key='giantohm:GR0603F100RT5G00'
const alternate='giantohm:AG0603F100RT5G00'
const known={fields:[{name:'manufacturerPartNumber',value:'GR0603F100RT5G00'},{name:'mfr',value:'giantohm'}],category:'resistor'}
const unknown={fields:[{name:'manufacturerPartNumber',value:'UC-UNKNOWN-123'}]}
const ctx=(modern=false):ToolContext=>({id:'bom-fixture',modern,deadline:performance.now()+15000,signal:new AbortController().signal})
function hit(status='tombstone',mfr='giantohm'):CatalogRecord{
  return {partKey:mfr+':GR0603F100RT5G00',packageId:'synthetic',version:'1',archiveSha256:'a'.repeat(64),usage:'selection',origin:'external',record:{mfr,mpn:'GR0603F100RT5G00',schemaKey:'resistor',status},evidenceNeedsRecheck:false}
}
const catalog=(records:CatalogRecord[]=[])=>(async (request:CatalogBatchRequest):Promise<CatalogBatchResult>=>{
  const keys=request.mode==='lookup'?request.partKeys:[]
  const parts=records.filter(r=>keys.includes(r.partKey))
  return {generation:7,pages:[],parts,missingPartKeys:keys.filter(k=>!parts.some(r=>r.partKey===k)),checkedCount:keys.length,returnedCount:parts.length}
})
describe('MCP BOM precheck scope and canonical risk suppression',()=>{
  it.each([false,true])('states no found risk only for checked identities, never whole BOM (%s)',async modern=>{
    const read=vi.fn(catalog())
    const result=await bomTool({rows:[known,unknown],includeLocalCatalogRisks:true},ctx(modern),read)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][0]).toMatchObject({mode:'lookup',partKeys:[key,alternate]})
    expect(result.structuredContent).toMatchObject({inputCount:2,checkedCount:2,returnedCount:2,complete:false,knownRisks:{}})
    const structured=result.structuredContent as {rows:Array<{catalogCoverage:Record<string,unknown>}>}
    expect(structured.rows[0].catalogCoverage).toMatchObject({checkedCount:2,missingPartKeys:[key,alternate]})
    expect(structured.rows[1].catalogCoverage).toMatchObject({checkedCount:0,missingPartKeys:[]})
    expect(JSON.stringify(result.content)).toMatch(/incomplete.*checked identities only/i)
  })
  it.each([false,true])('reports tombstone and remaining unknown risk scope without a candidate for tombstone (%s)',async modern=>{
    const read=vi.fn(catalog([hit()]))
    const result=await bomTool({rows:[known,unknown],includeLocalCatalogRisks:true,generation:7},ctx(modern),read)
    expect(read).toHaveBeenCalledTimes(1)
    expect(result.structuredContent).toMatchObject({complete:false,blockedPartKeys:[key],knownRisks:{tombstone:1}})
    const rows=(result.structuredContent as {rows:unknown[]}).rows
    expect(rows[0]).toMatchObject({candidates:[{partKey:alternate}],catalogRisks:[{partKey:key,code:'tombstone'}],catalogMatches:[{partKey:key,recordStatus:'tombstone',canAutoSelectViaMcp:false}]})
    expect(JSON.stringify(result.content)).toContain(key)
    expect(JSON.stringify(result.content)).toMatch(/incomplete.*unmapped/i)
  })
  it('resolves the existing manufacturer field alias without guessing from the display label',async()=>{
    const read=vi.fn(catalog())
    await bomTool({rows:[{...known,fields:[known.fields[0],{name:'manufacturer',value:'giantohm'}]}],includeLocalCatalogRisks:true},ctx(),read)
    expect(read.mock.calls[0][0]).toMatchObject({mode:'lookup',partKeys:[key,alternate]})
  })
  it('checks the original manufacturer PN before equivalent generated candidates without a category hint',async()=>{
    const original='GR0603F1000T5G00'
    const read=vi.fn(catalog([hit()]))
    const result=await bomTool({rows:[{fields:[
      {name:'manufacturer',value:'giantohm'},{name:'manufacturerPartNumber',value:original}
    ]}],includeLocalCatalogRisks:true},ctx(),read)
    expect(read.mock.calls[0][0]).toMatchObject({mode:'lookup',partKeys:['giantohm:'+original,key,alternate]})
    expect(JSON.stringify(result.content)).toContain('rule-candidate')
    expect(result.structuredContent).toMatchObject({blockedPartKeys:[key],rows:[{
      catalogCoverage:{unmappedCount:0,missingPartKeys:['giantohm:'+original,alternate]}
    }]})
  })
  it('does not mask a candidate from another manufacturer or grant selection for an owned winner',async()=>{
    const read=vi.fn(catalog([hit('tombstone','other')]))
    const result=await bomTool({rows:[known],includeLocalCatalogRisks:true},ctx(),read)
    expect(result.structuredContent).toMatchObject({blockedPartKeys:[]})
    const declared=hit('draft');declared.evidenceNeedsRecheck=true
    declared.record.lifecycleStatus='nrnd'
    const owned=await bomTool({rows:[known],includeLocalCatalogRisks:true},ctx(),catalog([declared]))
    expect(owned.structuredContent).toMatchObject({knownRisks:{'draft-only':1,'evidence-needs-recheck':1,'lifecycle-nrnd':1},
      rows:[{candidates:[{partKey:alternate}],catalogMatches:[{recordStatus:'draft',canAutoSelectViaMcp:false}]}]})
  })
  it('leaves pure rules explicitly not checked and never sends full raw BOM',async()=>{
    const read=vi.fn(catalog())
    const result=await bomTool({rows:[{...known,fields:[...known.fields,{name:'quantity',value:'9000000'},{name:'referenceDesignator',value:'USER-PRIVATE-REF'}]}]},ctx(),read)
    expect(read).not.toHaveBeenCalled()
    expect(result.structuredContent).toMatchObject({catalogStatus:'not-checked',grantsLocalTrust:false})
    expect(JSON.stringify(result)).not.toContain('USER-PRIVATE-REF')
    expect(JSON.stringify(result)).not.toContain('9000000')
  })
  it('returns bounded read-only tool errors for 101 rows, oversized rows, forbidden fields, and failed Catalog access',async()=>{
    const read=vi.fn(catalog())
    const expectError=async(args:Record<string,unknown>,code:string,context=ctx(),reader:(request:CatalogBatchRequest)=>Promise<CatalogBatchResult>=read)=>{
      const result=await bomTool(args,context,reader)
      expect(result.isError).toBe(true)
      expect(result.structuredContent).toMatchObject({
        schemaVersion:'derate.mcp/1.0',authority:'read-only',grantsLocalTrust:false,
        automaticRecommendationAllowed:false,tool:'bom_precheck',error:{code}
      })
    }
    await expectError({lines:Array(101).fill('A')},'limit-exceeded')
    await expectError({lines:['a'.repeat(1025)]},'limit-exceeded')
    await expectError({lines:['a'],generation:7},'invalid-input')
    await expectError({rows:[known],includeLocalCatalogRisks:true},'query-unavailable',ctx(),async()=>{throw Error('query-unavailable')})
    await expectError({rows:[known],includeLocalCatalogRisks:true},'catalog-not-configured',ctx(),async()=>{throw Error('catalog-not-configured')})
    const cancelled=new AbortController();cancelled.abort()
    await expectError({rows:[known]},'cancelled',{...ctx(),signal:cancelled.signal})
  })
  it('ignores blank manufacturer cells instead of treating them as conflicting constraints',async()=>{
    const read=vi.fn(catalog())
    const result=await bomTool({rows:[{fields:[{name:'manufacturer',value:''},{name:'mpn',value:'GR0603F100RT5G00'}]}],includeLocalCatalogRisks:true},ctx(),read)
    expect(result.isError).not.toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][0]).toMatchObject({mode:'lookup',partKeys:[key,alternate]})
  })

  it('processes 100 text and 100 structured rows serially, preserving exact row order and release',async()=>{
    const release=vi.spyOn(BusinessEngine.prototype,'release')
    try {
      const read=vi.fn(catalog())
      const text=await bomTool({lines:Array(100).fill('GR0603F100RT5G00')},ctx(),read)
      const structured=await bomTool({rows:Array(100).fill(known)},ctx(),read)
      for(const result of [text,structured]){
        const data=result.structuredContent as {inputCount:number;checkedCount:number;rows:Array<{rowNumber:number}>}
        expect(data.inputCount).toBe(100);expect(data.checkedCount).toBe(100)
        expect(data.rows.map(r=>r.rowNumber)).toEqual(Array.from({length:data.rows.length},(_,i)=>i+1))
      }
      expect(release).toHaveBeenCalledTimes(200)
      expect(read).not.toHaveBeenCalled()
    }finally{release.mockRestore()}
  },20000)
  it('does one guarded risk read for more than fifty explicit keys and retains row mappings',async()=>{
    const rows=Array.from({length:60},(_,i)=>({fields:[{name:'mfr',value:'synthetic'},{name:'mpn',value:'X-UNLISTED-'+i}]}))
    const read=vi.fn(catalog())
    const result=await bomTool({rows,includeLocalCatalogRisks:true},ctx(),read)
    expect(read).toHaveBeenCalledTimes(1)
    const request=read.mock.calls[0][0]
    expect(request.mode).toBe('lookup')
    if(request.mode!=='lookup')throw Error('unexpected mode')
    expect(request.partKeys).toEqual(rows.map((_r,i)=>'synthetic:X-UNLISTED-'+i))
    expect(result.structuredContent).toMatchObject({catalogCoverage:{checkedCount:60,knownIdentityCount:60}})
    const output=(result.structuredContent as {rows:Array<{catalogCoverage:Record<string,unknown>}>}).rows
    expect(output[59].catalogCoverage.missingPartKeys).toEqual(['synthetic:X-UNLISTED-59'])
  })
  it('releases a successful row before risk failure and recovers on a fresh invocation',async()=>{
    const {BusinessEngine}=await import('@/features/materials/engine')
    const release=vi.spyOn(BusinessEngine.prototype,'release')
    try{
      const failed=await bomTool({rows:[known,unknown],includeLocalCatalogRisks:true},ctx(),async()=>{throw Error('timeout')})
      expect(failed.isError).toBe(true)
      expect(failed.structuredContent).toMatchObject({tool:'bom_precheck',error:{code:'timeout'}})
      expect(release).toHaveBeenCalledTimes(2)
      await expect(bomTool({rows:[known],includeLocalCatalogRisks:true},ctx(),catalog())).resolves.toHaveProperty('structuredContent')
      expect(release).toHaveBeenCalledTimes(3)
    }finally{release.mockRestore()}
  })

  it('caps unique canonical risk keys at 300 before candidate work and reports omitted scope',async()=>{
    const rows=Array.from({length:100},(_,i)=>({fields:[{name:'mfr',value:'synthetic'},...Array.from({length:4},(_,j)=>({name:'mpn',value:'X-'+i+'-'+j}))]}))
    const read=vi.fn(catalog())
    const result=await bomTool({rows,includeLocalCatalogRisks:true},ctx(),read)
    expect(read).toHaveBeenCalledTimes(1)
    const request=read.mock.calls[0][0]
    expect(request.mode).toBe('lookup')
    if(request.mode!=='lookup')throw Error('unexpected mode')
    expect(request.partKeys).toHaveLength(300)
    expect(request.partKeys[0]).toBe('synthetic:X-0-0')
    expect(request.partKeys[299]).toBe('synthetic:X-74-3')
    expect(result.structuredContent).toMatchObject({complete:false,catalogCoverage:{checkedCount:300,knownIdentityCount:400,knownUncheckedCount:100}})
    expect(JSON.stringify(result.content)).toContain('unqueried mapped keys 100')
  })
  it('retains discovered blocked identities and counts when full response frame is reduced',async()=>{
    const long=(i:number,j:number)=>'x'.repeat(242)+'-'+i+'-'+j
    const rows=Array.from({length:100},(_,i)=>({fields:[{name:'mfr',value:'synthetic'},...Array.from({length:3},(_,j)=>({name:'mpn',value:long(i,j)}))]}))
    const read=async (request:CatalogBatchRequest):Promise<CatalogBatchResult>=>{
      const keys=request.mode==='lookup'?request.partKeys:[]
      const parts=keys.map(partKey=>({partKey,packageId:'synthetic',version:'1',archiveSha256:'a'.repeat(64),usage:'reference' as const,origin:'external' as const,record:{mfr:'synthetic',mpn:partKey.slice('synthetic:'.length),schemaKey:'resistor',status:'tombstone'},evidenceNeedsRecheck:false}))
      return {generation:7,pages:[],parts,missingPartKeys:[],checkedCount:keys.length,returnedCount:parts.length}
    }
    const context={...ctx(true),id:'i'.repeat(1024)}
    const result=await bomTool({rows,includeLocalCatalogRisks:true},context,read)
    const data=result.structuredContent as {returnedCount:number;omittedCount:number;incompleteReasons:string[];knownRisks:Record<string,number>;blockedPartKeys:string[]}
    expect(data.knownRisks.tombstone).toBe(300);expect(data.blockedPartKeys).toHaveLength(300)
    expect(data.returnedCount).toBeLessThan(100);expect(data.omittedCount).toBe(100-data.returnedCount)
    expect(data.incompleteReasons).toContain('response-budget')
    expect(Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',id:context.id,result:{...result,resultType:'complete'}}))).toBeLessThanOrEqual(262144)
    expect(JSON.stringify(result.content)).toContain('tombstone 300')
  })
})

it('suppresses the same-key rule for a conflicting verified resistance without authorizing a replacement', async () => {
  const owned = hit('verified')
  const result = await bomTool(
    { rows: [known], includeLocalCatalogRisks: true, generation: 7 },
    ctx(),
    catalog([{ ...owned, record: { ...owned.record, specs: { resistanceOhm: 101 } } }])
  )
  expect(result.structuredContent).toMatchObject({
    rows: [
      {
        candidates: [{ partKey: alternate }],
        diagnostics: expect.arrayContaining(['RULE_CATALOG_CONFLICT']),
        candidateCoverage: { suppressedCount: 1, returnedCount: 1, withheldUncheckedCount: 0 },
        catalogMatches: [
          {
            partKey: key,
            recordStatus: 'verified',
            conflictFields: ['resistanceOhm'],
            canAutoSelectViaMcp: false
          }
        ]
      }
    ]
  })
})

describe('bounded BOM previews after specification ranking', () => {
  const prefix = ['GR0402J9R95TAG00', 'AG0402J9R95TAG00', 'GR0402F9R95TAG00']
  const keys = prefix.map((pn) => 'giantohm:' + pn)
  const owned = { ...hit(), partKey: keys[0], record: { ...hit().record, mpn: prefix[0] } }
  it.each([false, true])('reports the three-record prefix and nine omitted rules before suppression (%s)', async (risks) => {
    const read = vi.fn(catalog([owned]))
    const result = await bomTool({ lines: ['9.95Ω'], includeLocalCatalogRisks: risks }, ctx(), read)
    expect(read).toHaveBeenCalledTimes(risks ? 1 : 0)
    if (risks) expect(read.mock.calls[0][0]).toMatchObject({ mode: 'lookup', partKeys: keys })
    const remaining = risks ? prefix.slice(1) : prefix
    expect(result.structuredContent).toMatchObject({
      complete: false, incompleteReasons: ['candidate-limit'], inputCount: 1, checkedCount: 1, returnedCount: 1,
      omittedCount: 0, grantsLocalTrust: false, automaticRecommendationAllowed: false,
      catalogStatus: risks ? 'incomplete' : 'not-checked',
      catalogCoverage: { checkedCount: risks ? 3 : 0, knownIdentityCount: 3, omittedCandidateCount: 9 },
      rows: [{ candidates: remaining.map(partNumber => ({ partNumber, automaticApplication: false,
        skuVerified: false, eligibleForVerifiedSelection: false })),
        complete: false, candidateCoverage: { total: 12, omittedCount: 9, returnedCount: remaining.length,
          suppressedCount: risks ? 1 : 0, withheldUncheckedCount: 0 },
        catalogCoverage: { checkedCount: risks ? 3 : 0, missingPartKeys: risks ? keys.slice(1) : [] },
        catalogMatches: risks ? [{ partKey: keys[0], screened: true, canAutoSelectViaMcp: false }] : []
      }]
    })
    expect(JSON.stringify(result.content)).toMatch(/incomplete.*candidate-limit/i)
    expect(JSON.stringify(result)).not.toContain('AG0402F9R95TAG00')
  })
  it('reserves the key budget for submitted identities and withholds all unchecked preview candidates', async () => {
    const submitted = Array.from({ length: 75 }, (_, index) => ({ fields: [
      { name: 'mfr', value: 'synthetic' },
      ...Array.from({ length: 4 }, (_, part) => ({ name: 'mpn', value: 'INPUT-' + index + '-' + part }))
    ] }))
    const preview = { category: 'resistor', fields: [{ name: 'value', value: '9.95Ω' }] }
    const read = vi.fn(catalog())
    const result = await bomTool({ rows: [preview, ...submitted], includeLocalCatalogRisks: true }, ctx(), read)
    const request = read.mock.calls[0][0]
    if (request.mode !== 'lookup') throw Error('expected lookup')
    expect(request.partKeys).toHaveLength(300)
    expect(request.partKeys.every(key => key.startsWith('synthetic:INPUT-'))).toBe(true)
    expect(result.structuredContent).toMatchObject({ complete: false, catalogCoverage: {
      checkedCount: 300, knownIdentityCount: 303, knownUncheckedCount: 3, uncheckedKeyOccurrences: 3 } })
    const data = result.structuredContent as { rows: unknown[] }
    expect(data.rows[0]).toMatchObject({ candidates: [], catalogStatus: 'incomplete',
      incompleteReasons: expect.arrayContaining(['candidate-limit', 'catalog-key-budget']),
      candidateCoverage: { total: 12, returnedCount: 0, withheldUncheckedCount: 3, suppressedCount: 0, omittedCount: 9 },
      catalogCoverage: { checkedCount: 0, missingPartKeys: [], uncheckedPartKeys: keys, omittedCount: 12 }
    })
  })
  it('keeps an MLCC without a package in rule-only scope without generating packages', async () => {
    const read = vi.fn(catalog())
    const result = await bomTool({ lines: ['100nF'] }, ctx(), read)
    expect(read).not.toHaveBeenCalled()
    expect(result.structuredContent).toMatchObject({ catalogStatus: 'not-checked', rows: [{
      category: 'mlcc', candidates: [], candidateCoverage: { total: 0, returnedCount: 0, omittedCount: 0 },
      catalogCoverage: { checkedCount: 0, missingPartKeys: [] }
    }] })
  })
  it('does not turn an unknown total into an empty verified pool', async () => {
    const result = await bomTool({ rows: [unknown], includeLocalCatalogRisks: true }, ctx(), catalog())
    expect(result.structuredContent).toMatchObject({ complete: false, catalogStatus: 'incomplete',
      catalogCoverage: { unknownCandidateEnumerationRows: 1, omittedCandidateCount: null },
      rows: [{ blocked: true, candidateCoverage: { total: null, omittedCount: null, returnedCount: 0 },
        catalogCoverage: { checkedCount: 0, missingPartKeys: [], omittedCount: null } }] })
    expect(JSON.stringify(result.content)).toMatch(/incomplete.*omitted rule candidates unknown/i)
  })
  it.each(['stale-generation', 'query-unavailable', 'cancelled'] as const)(
    'fails closed on a late or incomplete lookup with %s', async code => {
      const controller = new AbortController()
      const result = await bomTool({ rows: [known], generation: 7, includeLocalCatalogRisks: true },
        { ...ctx(), signal: controller.signal }, async request => {
          const response = await catalog()(request)
          if (code === 'cancelled') controller.abort()
          if (code === 'stale-generation') return { ...response, generation: 8 }
          if (code === 'query-unavailable') return { ...response, missingPartKeys: [] }
          return response
        })
      expect(result).toMatchObject({ isError: true, structuredContent: { error: { code },
        automaticRecommendationAllowed: false, grantsLocalTrust: false } })
      expect(result.structuredContent).not.toHaveProperty('rows')
    })
})


it('keeps a structured MPN eligible for lookup when DNP only occurs in a qualified header', async () => {
  const read = vi.fn(catalog())
  const fields = [...known.fields, { name: '非DNP', value: 'yes' }, { name: 'DNP原因', value: '缺货' }]
  await bomTool({ rows: [{ ...known, fields }], includeLocalCatalogRisks: true }, ctx(), read)
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][0]).toMatchObject({ mode: 'lookup', partKeys: [key, alternate] })
})

it('blocks excluded and ambiguous assembly rows before any candidate or identity lookup', async()=>{
  const read=vi.fn(catalog([]))
  const row=(fitted:string,dnp:string)=>({category:'resistor',fields:[{name:'Value',value:'10kΩ'},{name:'MPN',value:'TEST-PART'},{name:'Fitted',value:fitted},{name:'DNP',value:dnp}]})
  const result=await bomTool({rows:[row('DNP','yes'),row('yes','yes'),row('unknown','no')]},ctx(),read)
  expect(result.structuredContent).toMatchObject({rows:[
    {blocked:true,diagnostics:['PLACEMENT_EXCLUDED'],candidates:[]},
    {blocked:true,diagnostics:['PLACEMENT_STATE_AMBIGUOUS'],candidates:[]},
    {blocked:true,diagnostics:['PLACEMENT_STATE_AMBIGUOUS'],candidates:[]}
  ]})
  expect(read).not.toHaveBeenCalled()
})

it('does not treat an ordinary lot or board identifier as an explicit Catalog source',async()=>{
  const read=vi.fn(catalog())
  const result=await bomTool({lines:['10kΩ 0603 ±1% 0.1W LOT2026 PCB2026-A'],includeLocalCatalogRisks:true},ctx(),read)
  expect(result.structuredContent).toBeDefined()
  expect(JSON.stringify(read.mock.calls)).not.toMatch(/LOT2026|PCB2026-A/)
  expect(result.structuredContent).toMatchObject({rows:[{catalogCoverage:{unmappedCount:0}}]})
})
