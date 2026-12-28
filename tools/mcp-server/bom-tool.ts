import { ALL_CATEGORIES, assertActive as guard, hasOnlyKeys, isRecord } from '../shared/tool-contract'
import { randomUUID } from 'node:crypto'
import { BusinessEngine, type BusinessRunView } from '@/features/materials/engine'
import type { BusinessBomInput } from '@/features/materials/part-number/input-understanding'
import type { BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import { assemblyColumnRole, assessPlacement } from '@/features/materials/part-number/bom-placement'
import { resolveBomFieldRole } from '@/features/materials/part-number/bom-field-roles'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createAllEnabledPolicySnapshot, resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import type { PartCategory } from '@/domain/part-number/types'
import type { RuleCandidate } from '@/domain/part-number/rule-core/types'
import { ruleCatalogKey, verifyLocalCatalogFact } from '@/features/catalog-records/local-catalog-projection'
import { associationRuleCandidate } from '@/features/materials/catalog-association'
import { localCatalogPartKey, type LocalCatalogItem, type LocalCatalogStatus } from '@/features/catalog-records/local-catalog'
import { classifyCatalogRecordFacts } from '@/features/catalog-records/record-facts'
import { catalogBridgeErrorCode, type CatalogBatchRequest, type CatalogBatchResult, type CatalogRecord } from './catalog-bridge'
import { boundedToolError, frameFits, type ToolContext } from './protocol'

type Dict = Record<string,unknown>
type Input = { readonly rows: BusinessBomInput[]; readonly risks: boolean; readonly generation?: number }
const tool = 'bom_precheck'
const categories: readonly PartCategory[] = ALL_CATEGORIES
const BOM_ERRORS: ReadonlySet<string> = new Set(['invalid-input','limit-exceeded','timeout','cancelled','tool-failed'])
function bomErrorCode(cause:unknown):string {
  if(cause instanceof Error && BOM_ERRORS.has(cause.message)) return cause.message
  const bridge=catalogBridgeErrorCode(cause)
  if(cause instanceof Error && cause.message===bridge) return bridge
  return 'tool-failed'
}
const MAX_CANDIDATES = 3
const MAX_KEYS = 300
function fail(code:string): never {throw new Error(code)}
function obj(v:unknown): Dict {
  if(!isRecord(v))fail('invalid-input')
  return v
}
function exact(v:Dict,allowed:readonly string[]) {if(!hasOnlyKeys(v,allowed))fail('invalid-input')}
function cat(v:unknown): PartCategory|undefined {
  if(v===undefined)return
  if(typeof v!=='string'||!categories.includes(v as PartCategory))fail('invalid-input')
  return v as PartCategory
}
function parseInput(raw:Dict): Input {
  exact(raw,['lines','rows','includeLocalCatalogRisks','generation'])
  if(Buffer.byteLength(JSON.stringify(raw),'utf8')>128*1024)fail('limit-exceeded')
  const risks=raw.includeLocalCatalogRisks===undefined?false:raw.includeLocalCatalogRisks
  if(typeof risks!=='boolean' || (raw.generation!==undefined && !risks))fail('invalid-input')
  const generation=raw.generation
  if(generation!==undefined&&(typeof generation!=='number'||!Number.isSafeInteger(generation)||generation<0))fail('invalid-input')
  if((raw.lines===undefined)===(raw.rows===undefined))fail('invalid-input')
  const values=raw.lines??raw.rows
  if(!Array.isArray(values)||values.length===0)fail('invalid-input')
  if(values.length>100)fail('limit-exceeded')
  const rows=values.map((v):BusinessBomInput=>{
    if(raw.lines!==undefined){
      if(typeof v!=='string'||!v.trim())fail('invalid-input')
      if(Buffer.byteLength(v,'utf8')>1024)fail('limit-exceeded')
      return {context:'FULL_BOM_ROW',text:v}
    }
    const r=obj(v);exact(r,['fields','category'])
    if(Buffer.byteLength(JSON.stringify(r),'utf8')>1024)fail('limit-exceeded')
    if(!Array.isArray(r.fields)||r.fields.length===0||r.fields.length>256)fail('invalid-input')
    const fields=r.fields.map(f=>{
      const item=obj(f);exact(item,['name','value'])
      if(typeof item.name!=='string'||!item.name.trim()||typeof item.value!=='string')fail('invalid-input')
      return {name:item.name,value:item.value}
    })
    return {context:'STRUCTURED_BOM_FIELDS',fields,category:cat(r.category)}
  })
  return {rows,risks,generation:generation as number|undefined}
}
function safeKey(mfr:unknown,pn:string):string|null {
  if(typeof mfr!=='string')return null
  try{return localCatalogPartKey(mfr,pn)}catch{return null}
}
function recordItem(record:CatalogRecord):LocalCatalogItem {
  const r=record.record
  if(typeof r.mfr!=='string'||typeof r.mpn!=='string'||typeof r.schemaKey!=='string'||
    !categories.includes(r.schemaKey as PartCategory)||!['draft','verified','tombstone'].includes(String(r.status))||
    safeKey(r.mfr,r.mpn)!==record.partKey)fail('query-unavailable')
  return {...record, record:r as LocalCatalogItem['record']}
}
interface Candidate {partNumber:string;category:PartCategory;source:BusinessFact['source'];rule:RuleCandidate;key:string|null}
interface Row {
  rowNumber:number
  view: { category:PartCategory|null; coreValue?:number; package?:string; intent:string|null; blocked:boolean; diagnostics:string[]; total:number|null; checked:number; complete:boolean }
  explicitKeys:string[]
  explicitUnmapped:number
  unidentified:boolean
  candidates:Candidate[]
}
function recordView(view:BusinessRunView,input:BusinessBomInput,facts:BusinessFact[],rowNumber:number):Row {
  const e=view.inputEvidence
  const intent=typeof e.inputIntent==='object'&&e.inputIntent!==null?e.inputIntent as Dict:{}
  const category=view.request?.category??(typeof intent.category==='string'&&categories.includes(intent.category as PartCategory)?intent.category as PartCategory:null)
  const pns = new Set<string>()
  for(const values of [e.explicitSourcePartNumbers]) {
    if(Array.isArray(values))for(const v of values)if(typeof v==='string'&&v.trim())pns.add(v)
  }
  if(view.request?.exactPartNumber)pns.add(view.request.exactPartNumber)
  const manufacturer=typeof e.sourceManufacturer==='object'&&e.sourceManufacturer!==null?e.sourceManufacturer as Dict:{}
  let explicitMfr:unknown=manufacturer.id
  let constrainedManufacturer=typeof manufacturer.raw==='string'&&manufacturer.raw.length>0
  if(input.context==='STRUCTURED_BOM_FIELDS'){
    const explicitSlugs=input.fields.filter(f=>f.name==='mfr'&&f.value.trim()).map(f=>f.value.trim())
    const canonical=new Set(explicitSlugs.filter(v=>safeKey(v,'placeholder')!==null))
    // 'mfr' is a protocol field; untyped/display aliases remain the engine's own resolution.
    if(canonical.size===1&&explicitSlugs.length===1){explicitMfr=[...canonical][0];constrainedManufacturer=true}
    const manufacturerValues=input.fields.filter(f=>resolveBomFieldRole(f.name)==='manufacturer'&&f.value.trim()).map(f=>f.value.trim())
    // Specification inference can leave sourceManufacturer empty. Resolve the
    // submitted identity independently of any generated alternative.
    if(!explicitMfr && category && manufacturerValues.length)
      explicitMfr=resolveManufacturerId(manufacturerValues[0],category)
    if(new Set(manufacturerValues).size>1){explicitMfr=undefined;constrainedManufacturer=true}
    for(const field of input.fields){
      const role=resolveBomFieldRole(field.name)
      if(role==='manufacturer'&&field.value.trim())constrainedManufacturer=true
      if(role==='manufacturerPartNumber'&&field.value.trim())pns.add(field.value)
    }
  }
  const candidates=facts.map(fact=>({partNumber:fact.entry.partNumber,category:fact.entry.category,source:fact.source,rule:associationRuleCandidate(fact),key:ruleCatalogKey(fact)}))
  const explicitKeys:string[]=[]
  let explicitUnmapped=0
  for(const pn of pns){
    let key=safeKey(explicitMfr,pn)
    if(!key&&!constrainedManufacturer){
      const keys=new Set(candidates.filter(c=>c.partNumber===pn&&c.key!==null).map(c=>c.key!))
      if(keys.size===1)key=[...keys][0]
    }
    if(key){if(!explicitKeys.includes(key))explicitKeys.push(key)}else explicitUnmapped++
  }
  const diagnostics=[...new Set(view.diagnostics.flatMap(d=>typeof d==='object'&&d!==null&&'kind' in d&&typeof d.kind==='string'?[d.kind]:[]))]
  return {
    rowNumber,view:{category,coreValue:view.request?.coreValue,package:view.request?.package,
      intent:typeof intent.kind==='string'?intent.kind:null,blocked:view.blocked,diagnostics,total:view.totalCount,checked:view.evaluatedCount,complete:view.complete},
    explicitKeys,explicitUnmapped,unidentified:!pns.size&&!candidates.length,candidates
  }
}
function ruleSummary(candidate:Candidate) {
  return {partNumber:candidate.partNumber,partKey:candidate.key,category:candidate.category,source:candidate.source,
    skuVerified:false,eligibleForVerifiedSelection:false,automaticApplication:false}
}
function recordFacts(hit:CatalogRecord) {
  return classifyCatalogRecordFacts({
    origin: hit.origin,
    status: hit.record.status as LocalCatalogStatus,
    lifecycleStatus: hit.record.lifecycleStatus,
    evidenceNeedsRecheck: hit.evidenceNeedsRecheck
  })
}

export async function bomTool(args:Dict,context:ToolContext,read:(request:CatalogBatchRequest)=>Promise<CatalogBatchResult>):Promise<Dict> {
  try {
  const input=parseInput(args)
  const engine=new BusinessEngine(materialRules)
  const policy=createAllEnabledPolicySnapshot()
  const rows:Row[]=[]
  for (const [index,original] of input.rows.entries()) {
    guard(context)
    let source = original
    if (original.context === 'STRUCTURED_BOM_FIELDS') {
      const placementFields = original.fields.flatMap(field => {
        const role = assemblyColumnRole(field.name)
        return role ? [{role,value:field.value}] : []
      })
      const placement = assessPlacement(placementFields)
      if (placement.excluded || placement.ambiguous) {
        rows.push({rowNumber:index+1,view:{category:original.category??null,intent:null,blocked:true,
          diagnostics:[placement.ambiguous?'PLACEMENT_STATE_AMBIGUOUS':'PLACEMENT_EXCLUDED'],total:0,checked:0,complete:true},
          explicitKeys:[],explicitUnmapped:0,unidentified:false,candidates:[]})
        continue
      }
      source = {...original,fields:original.fields.filter(field=>!assemblyColumnRole(field.name))}
    }
    const id=randomUUID()
    try{
      const view=await engine.run({id,input:{kind:'bom',input:source},facts:[],policy,preferredManufacturers:[],
        budgetMs:Math.max(1,Math.floor(context.deadline-performance.now()))},context.signal)
      guard(context)
      const facts=view.availableCount>0?engine.page(id,0,MAX_CANDIDATES).map(decision=>decision.fact):[]
      rows.push(recordView(view,source,facts,index+1))
    } finally{
      engine.release(id)
      if(engine.poolUsage.bytes!==0||engine.poolUsage.candidates!==0)fail('tool-failed')
    }
  }
  const unique=new Set<string>()
  // Give every row's explicitly submitted canonical identity first priority.
  for(const row of rows)for(const key of row.explicitKeys)unique.add(key)
  for(const row of rows)for(const candidate of row.candidates)if(candidate.key)unique.add(candidate.key)
  const checkedKeys=input.risks?Array.from(unique).slice(0,MAX_KEYS):[]
  let catalog:CatalogBatchResult|undefined
  const byKey=new Map<string,CatalogRecord>()
  if(input.risks){
    guard(context)
    catalog=await read(checkedKeys.length?{mode:'lookup',generation:input.generation,partKeys:checkedKeys}:{mode:'summary'})
    guard(context)
    if(input.generation!==undefined&&catalog.generation!==input.generation)fail('stale-generation')
    for(const part of catalog.parts){recordItem(part);byKey.set(part.partKey,part)}
    const received=new Set([...byKey.keys(),...catalog.missingPartKeys])
    if(received.size!==checkedKeys.length||checkedKeys.some(k=>!received.has(k))||catalog.checkedCount!==checkedKeys.length)fail('query-unavailable')
  }
  const checked=new Set(checkedKeys)
  const allReasons=new Set<string>()
  const risksByCode=new Map<string,number>()
  const blockedKeys=new Set<string>()
  let unmapped=0,unidentified=0,unknownEnumeration=0,omittedCandidates=0,knownUnchecked=0
  const rowResults=rows.map(row=>{
    const reasons=new Set<string>()
    const candidateOmitted=row.view.total===null?null:Math.max(0,row.view.total-row.candidates.length)
    if(!row.view.complete||candidateOmitted===null){reasons.add('candidate-enumeration-incomplete');unknownEnumeration++}
    if(candidateOmitted!==null&&candidateOmitted>0){reasons.add('candidate-limit');omittedCandidates+=candidateOmitted}
    const keys=[...new Set([...row.explicitKeys,...row.candidates.flatMap(c=>c.key?[c.key]:[])])]
    const rowUnmapped=row.explicitUnmapped+row.candidates.filter(c=>!c.key).length
    const uncheckedKeys=input.risks?keys.filter(k=>!checked.has(k)):[]
    const checkedRow=input.risks?keys.filter(k=>checked.has(k)):[]
    if(input.risks){
      if(rowUnmapped){reasons.add('unmapped-identities');unmapped+=rowUnmapped}
      if(row.unidentified){reasons.add('unidentified-row');unidentified++}
      if(uncheckedKeys.length){reasons.add('catalog-key-budget');knownUnchecked+=uncheckedKeys.length}
    }
    const catalogRisks=checkedRow.flatMap(key=>{
      const hit=byKey.get(key)
      if(!hit)return []
      return recordFacts(hit).riskCodes.map(code=>{
        risksByCode.set(code,(risksByCode.get(code)??0)+1)
        if(code==='tombstone')blockedKeys.add(key)
        return {partKey:key,code,source:row.explicitKeys.includes(key)?'submitted':'rule-candidate'}
      })
    })
    const catalogMatches=checkedRow.flatMap(key=>{
      const hit=byKey.get(key)
      if(!hit)return []
      const facts=recordFacts(hit)
      const conflictFields=hit.record.status==='tombstone'?[]:row.candidates.filter(c=>c.key===key).flatMap(c=>{
        const verification=verifyLocalCatalogFact(c.rule,recordItem(hit))
        return verification.fields.filter(f=>f.state==='conflict').map(f=>f.field)
      })
      return [{generation:catalog!.generation,partKey:key,packageId:hit.packageId,version:hit.version,
        archiveSha256:hit.archiveSha256,origin:hit.origin,desktopMountUsage:hit.usage,
        recordStatus:hit.record.status,lifecycleStatus:facts.lifecycleStatus,
        evidenceIncluded:false,evidenceNeedsRecheck:hit.evidenceNeedsRecheck,isVirtualReference:facts.isVirtualReference,
        canAutoSelectViaMcp:false,screened:hit.record.status==='tombstone',conflictFields:[...new Set(conflictFields)]}]
    })
    // A known effective winner owns the entire identity. Never fill its missing
    // fields from a rule or present a tombstoned rule as a candidate.
    const candidates=row.candidates.filter(c=>!input.risks||!!c.key&&(checked.has(c.key)&&!byKey.has(c.key))).map(ruleSummary)
    for(const reason of reasons)allReasons.add(reason)
    return {rowNumber:row.rowNumber,category:row.view.category,intent:row.view.intent,
      specification:{coreValue:row.view.coreValue,package:row.view.package},blocked:row.view.blocked,
      diagnostics:[...row.view.diagnostics,...(catalogMatches.some(match=>match.conflictFields.length)?['RULE_CATALOG_CONFLICT']:[])],recognized:!row.view.blocked&&(row.view.category!==null||row.candidates.length>0),
      candidates, candidateCoverage:{total:row.view.total,checkedCount:row.view.checked,returnedCount:candidates.length,
        omittedCount:candidateOmitted,omittedUnit:'rule-candidates',suppressedCount:input.risks?row.candidates.filter(c=>c.key&&byKey.has(c.key)).length:0,
        withheldUncheckedCount:input.risks?row.candidates.filter(c=>!c.key||!checked.has(c.key)).length:0,incompleteReasons:[...reasons]},
      catalogStatus:input.risks?(reasons.size?'incomplete':'checked'):'not-checked',
      catalogCoverage:{checkedCount:checkedRow.length,unmappedCount:input.risks?rowUnmapped:0,uncheckedPartKeys:uncheckedKeys,
        missingPartKeys:checkedRow.filter(k=>!byKey.has(k)),omittedCount:input.risks?(candidateOmitted===null?null:uncheckedKeys.length+rowUnmapped+candidateOmitted):null},
      catalogMatches,catalogRisks,complete:reasons.size===0,incompleteReasons:[...reasons]}
  })
  const originalReasons=[...allReasons]
  const riskSummary=Object.fromEntries(risksByCode)
  const rowNotes=rowResults.slice(0,10).map(row=>{
    const flags=row.catalogRisks.map(risk=>risk.source+' '+JSON.stringify(risk.partKey)+' '+risk.code)
    return '#'+row.rowNumber+' '+(row.category??'unknown')+' '+row.catalogStatus+
      (flags.length?' '+flags.join(', '):'')
  }).join('; ')
  for(let returned=rowResults.length;returned>=1;returned--){
    guard(context)
    const reasons=[...originalReasons,...(returned<rowResults.length?['response-budget']:[])]
    const complete=reasons.length===0
    const structuredContent={
      schemaVersion:'derate.mcp/1.0',authority:'read-only',grantsLocalTrust:false,automaticRecommendationAllowed:false,
      tool,inputCount:rows.length,checkedCount:rows.length,returnedCount:returned,complete,omittedCount:rows.length-returned,omittedUnit:'rows',
      incompleteReasons:reasons,rows:rowResults.slice(0,returned),generation:catalog?.generation,
      catalogStatus:input.risks?(complete?'checked':'incomplete'):'not-checked',
      catalogCoverage:{checkedCount:checkedKeys.length,knownIdentityCount:unique.size,knownUncheckedCount:input.risks?unique.size-checkedKeys.length:0,
        unmappedIdentityOccurrences:unmapped,unidentifiedRows:unidentified,unknownCandidateEnumerationRows:unknownEnumeration,
        omittedCandidateCount:unknownEnumeration?null:omittedCandidates,uncheckedKeyOccurrences:knownUnchecked},
      knownRisks:riskSummary,blockedPartKeys:[...blockedKeys]}
    const incomplete=complete?'':`Result incomplete: ${reasons.join(', ')}. `
    const riskText=risksByCode.size?` Known risks: ${[...risksByCode].map(([code,count])=>code+' '+count).join(', ')}.`:
      input.risks?(checkedKeys.length?' No risk found among checked identities only; unchecked identities are not verified.':' No Catalog identities were checked; risk remains unknown.'):''
    const text=incomplete+`Processed ${rows.length} BOM rows, showing ${returned} (omitted ${rows.length-returned}). `+
      (input.risks?`Checked ${checkedKeys.length} unique Catalog identities; unqueried mapped keys ${unique.size-checkedKeys.length}, unmapped occurrences ${unmapped}, unidentified rows ${unidentified}, unknown candidate enumeration rows ${unknownEnumeration}, omitted rule candidates ${unknownEnumeration?'unknown':omittedCandidates}.`:
        'Catalog not checked; rule results only.')+
      riskText+(blockedKeys.size?` Blocked tombstone identities: ${[...blockedKeys].slice(0,3).join(', ')}${blockedKeys.size>3?' (additional blocked identities in structured output)':''}. Do not use these parts.`:'')+
      ' Row preview: '+rowNotes+'. No trust, automatic selection, or procurement approval is granted. Narrow the request to inspect any remaining scope.'
    const result={content:[{type:'text',text}],structuredContent}
    if(frameFits({jsonrpc:'2.0',id:context.id,result:context.modern?{...result,resultType:'complete'}:result}))return result
  }
  return boundedToolError(tool,'limit-exceeded')
  } catch (cause) {
    return boundedToolError(tool,bomErrorCode(cause))
  }
}
