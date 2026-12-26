import { spawn } from 'node:child_process'
import { lstatSync, realpathSync, statfsSync } from 'node:fs'
import path from 'node:path'

const MAX_INPUT = 512 * 1024
const MAX_FRAME = 4 * 1024 * 1024
const MAX_OUTPUT = 40 * 1024 * 1024
const ERROR_CODES = [
  'catalog-not-configured', 'query-unavailable', 'catalog-profile-invalid',
  'query-invalid', 'query-budget', 'package-limit', 'stale-generation',
  'database-recovery-required', 'database-version-unsupported', 'database-unavailable',
  'catalog-profile-in-use', 'timeout', 'cancelled', 'file-unavailable'
] as const
export type CatalogBridgeError = typeof ERROR_CODES[number]
const errors: ReadonlySet<string> = new Set(ERROR_CODES)
function fail(code: CatalogBridgeError): never { throw new Error(code) }
export function catalogBridgeErrorCode(cause: unknown): CatalogBridgeError {
  return cause instanceof Error && errors.has(cause.message) ? cause.message as CatalogBridgeError : 'query-unavailable'
}

type JsonRecord = Record<string, unknown>
export type CatalogBatchRequest =
  | { mode: 'summary' }
  | { mode: 'lookup'; generation?: number; partKeys: readonly string[]; includeSummary?: boolean }
  | { mode: 'scan'; generation: number; offset: number; limit: number; includeSummary?: boolean }
export interface CatalogRecord {
  partKey: string
  packageId: string
  version: string
  archiveSha256: string
  usage: 'reference' | 'selection'
  origin: 'embedded' | 'external'
  record: JsonRecord
  evidenceNeedsRecheck: boolean
}
export interface CatalogPage { generation: number; total: number; offset: number; parts: CatalogRecord[] }
export interface CatalogBatchResult {
  generation: number
  summary?: JsonRecord
  pages: CatalogPage[]
  parts: CatalogRecord[]
  missingPartKeys: string[]
  checkedCount: number
  returnedCount: number
  total?: number
  nextOffset?: number
}
export interface CatalogBridgeOptions { readonly entryFile: string; readonly profile?: string }
export interface CatalogReadOptions { readonly deadline: number; readonly signal: AbortSignal }
export interface CatalogBridge { read(request: CatalogBatchRequest, options: CatalogReadOptions): Promise<CatalogBatchResult> }

function samePath(a: string, b: string) {
  const norm = (p: string) => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p)
  return norm(a) === norm(b)
}
function plainLocal(p: string, kind: 'file' | 'directory', code: CatalogBridgeError): string {
  // Never resolve a relative configuration or Windows network/device namespace.
  if (!path.isAbsolute(p) || (process.platform !== 'win32' && p.startsWith('//')) || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(p))) fail(code)
  try {
    const normalized = path.resolve(p)
    const root = path.parse(normalized).root
    let component = root
    const components = path.relative(root, normalized).split(path.sep).filter(Boolean)
    for (const segment of components) {
      component = path.join(component, segment)
      const stat = lstatSync(component)
      if (stat.isSymbolicLink()) fail(code)
      if (component !== normalized && !stat.isDirectory()) fail(code)
    }
    const stat = lstatSync(normalized)
    if (!(kind === 'file' ? stat.isFile() : stat.isDirectory())) fail(code)
    const actual = realpathSync.native(normalized)
    if (!samePath(actual, normalized)) fail(code)
    // Linux exposes stable filesystem magic numbers. Reject network and
    // userspace-backed filesystems conservatively rather than treating them as local.
    if (process.platform === 'linux') {
      const magic = statfsSync(actual).type >>> 0
      if ([0x6969,0x517b,0xff534d42,0xfe534d42,0x65735546,0x01021997,0x00c36400,0x5346414f,0x73757245,0x564c].includes(magic)) fail(code)
    }
    if (process.platform === 'darwin' && (/^\/(?:Network|net)(?:\/|$)/.test(actual))) fail(code)
    if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(actual)) fail(code)
    return actual
  } catch {
    return fail(code)
  }
}
export function resolveCatalogProfile(argv: readonly string[], envProfile?: string): string | undefined {
  let explicit: string | undefined
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--catalog-profile') continue
    if (explicit !== undefined || !argv[i + 1] || argv[i + 1].startsWith('--')) fail('catalog-profile-invalid')
    explicit = argv[++i]
  }
  const file = explicit === undefined ? undefined : plainLocal(explicit, 'directory', 'catalog-profile-invalid')
  const env = envProfile === undefined ? undefined : plainLocal(envProfile, 'directory', 'catalog-profile-invalid')
  if (file && env && !samePath(file, env)) fail('catalog-profile-invalid')
  return file ?? env
}
const object = (v: unknown): JsonRecord => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail('query-unavailable')
  return v as JsonRecord
}
function uint(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) fail('query-unavailable')
  return v
}
function str(v: unknown): string { if (typeof v !== 'string') fail('query-unavailable'); return v }
function bool(v: unknown): boolean { if (typeof v !== 'boolean') fail('query-unavailable'); return v }
function array(v: unknown): unknown[] { if (!Array.isArray(v)) fail('query-unavailable'); return v }
function sha(v: unknown): string { if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) fail('query-unavailable'); return v }
function exact(v: JsonRecord, keys: readonly string[]) {
  if (Object.keys(v).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(v, key))) fail('query-unavailable')
}
function catalogRecord(v: unknown): CatalogRecord {
  const r = object(v)
  exact(r, ['partKey','packageId','version','archiveSha256','usage','origin','record','evidenceNeedsRecheck'])
  if (r.usage !== 'reference' && r.usage !== 'selection') fail('query-unavailable')
  if (r.origin !== 'embedded' && r.origin !== 'external') fail('query-unavailable')
  const record = object(r.record)
  if (['documents','evidence','verification'].some(key => key in record)) fail('query-unavailable')
  const partKey = str(r.partKey)
  if (partKey !== str(record.mfr) + ':' + str(record.mpn)) fail('query-unavailable')
  return { partKey, packageId: str(r.packageId), version: str(r.version), archiveSha256: sha(r.archiveSha256),
    usage: r.usage, origin: r.origin, record, evidenceNeedsRecheck: bool(r.evidenceNeedsRecheck) }
}
function summaryFrame(v: unknown): JsonRecord {
  const s = object(v)
  exact(s, ['protocolVersion','generation','counts','mounts','snapshotKey','legacyDetected'])
  if (s.protocolVersion !== 'derate.catalog/1.0') fail('query-unavailable')
  uint(s.generation); sha(s.snapshotKey); bool(s.legacyDetected)
  const counts = object(s.counts)
  exact(counts, ['draft','verified','tombstone'])
  uint(counts.draft); uint(counts.verified); uint(counts.tombstone)
  let priority = -1
  for (const mount of array(s.mounts)) {
    const m = object(mount)
    exact(m,['packageId','version','archiveSha256','origin','desktopMountUsage','enabled','priority','partCount','shadowedCount'])
    str(m.packageId); str(m.version); sha(m.archiveSha256); bool(m.enabled)
    if (m.origin !== 'embedded' && m.origin !== 'external') fail('query-unavailable')
    if (m.desktopMountUsage !== 'reference' && m.desktopMountUsage !== 'selection') fail('query-unavailable')
    const next = uint(m.priority)
    if (next <= priority || uint(m.shadowedCount) > uint(m.partCount)) fail('query-unavailable')
    priority = next
  }
  return s
}
export function catalogBatchDecoder(request: CatalogBatchRequest) {
  let generation = 'generation' in request ? request.generation : undefined
  let summary: JsonRecord | undefined
  const pages: CatalogPage[] = []
  const parts: CatalogRecord[] = []
  const missingPartKeys: string[] = []
  let nextOffset = request.mode === 'scan' ? request.offset : undefined
  let total: number | undefined
  let completed: CatalogBatchResult | undefined
  let seen = 0
  const expectedKeys = request.mode === 'lookup' ? Array.from(new Set(request.partKeys)) : []
  const wantsSummary = request.mode === 'summary' || !!request.includeSummary
  function agree(v: unknown) {
    const n = uint(v)
    if (generation !== undefined && generation !== n) fail('query-unavailable')
    generation = n
    return n
  }
  return {
    frame(raw: Buffer) {
      if (completed) fail('query-unavailable')
      const f = object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)))
      if (f.type === 'summary') {
        exact(f,['type','summary'])
        if (!wantsSummary || summary || seen !== 0 || pages.length) fail('query-unavailable')
        summary = summaryFrame(f.summary); agree(summary.generation)
        return
      }
      if (wantsSummary && !summary) fail('query-unavailable')
      const gen = agree(f.generation)
      if (f.type === 'lookup' && request.mode === 'lookup') {
        exact(f,['type','generation','parts','missingPartKeys'])
        const found = array(f.parts).map(catalogRecord)
        const missing = array(f.missingPartKeys).map(str)
        const window = expectedKeys.slice(seen, seen+50)
        if (window.length === 0 || found.length+missing.length !== window.length) fail('query-unavailable')
        const foundSet = new Set(found.map(r => r.partKey))
        const missingSet = new Set(missing)
        if (foundSet.size !== found.length || missingSet.size !== missing.length ||
            found.some(r => !window.includes(r.partKey) || missingSet.has(r.partKey)) ||
            missing.some(k => !window.includes(k)) ||
            found.some((r,i) => r.partKey !== window.filter(k=>foundSet.has(k))[i]) ||
            missing.some((k,i)=> k!==window.filter(x=>missingSet.has(x))[i])) fail('query-unavailable')
        parts.push(...found); missingPartKeys.push(...missing); seen += window.length
        return
      }
      if (f.type === 'page' && request.mode === 'scan') {
        exact(f,['type','generation','total','offset','parts'])
        const n = uint(f.total)
        if (total !== undefined && total !== n) fail('query-unavailable')
        total = n
        const offset = uint(f.offset), rows = array(f.parts).map(catalogRecord)
        if (offset !== nextOffset || rows.length>200 || seen+rows.length>request.limit || pages.length>=10 ||
            (rows.length>0 && offset+rows.length>n) || (rows.length===0 && offset<n)) fail('query-unavailable')
        let previous = parts.at(-1)?.partKey
        for (const r of rows) {
          // SQLite BINARY order compares UTF-8 bytes, not locale/UTF-16.
          if (previous !== undefined && Buffer.compare(Buffer.from(previous),Buffer.from(r.partKey))>=0) fail('query-unavailable')
          previous = r.partKey
        }
        pages.push({generation:gen,total:n,offset,parts:rows})
        parts.push(...rows); seen += rows.length; nextOffset=offset+rows.length
        return
      }
      if (f.type !== 'complete') fail('query-unavailable')
      exact(f,request.mode==='scan'? ['type','generation','checkedCount','returnedCount','total','nextOffset'] :
        ['type','generation','checkedCount','returnedCount'])
      const checkedCount=uint(f.checkedCount),returnedCount=uint(f.returnedCount)
      if (checkedCount!==seen || returnedCount!==parts.length ||
          (request.mode==='lookup' && seen!==expectedKeys.length)) fail('query-unavailable')
      if (request.mode==='scan' && (pages.length===0 || uint(f.total)!==total || uint(f.nextOffset)!==nextOffset)) fail('query-unavailable')
      completed={generation:gen,summary,pages,parts,missingPartKeys,checkedCount,returnedCount,total,nextOffset}
    },
    result() { if (!completed) fail('query-unavailable'); return completed }
  }
}

function nativeEnvironment(): NodeJS.ProcessEnv {
  // No PATH, HOME, private preferences, language-model credentials, or inherited DERATE settings.
  const env: NodeJS.ProcessEnv = {}
  if (process.platform==='win32' && process.env.SystemRoot) env.SystemRoot=process.env.SystemRoot
  return env
}
export function makeCatalogBridge(options: CatalogBridgeOptions): CatalogBridge {
  const profile=options.profile===undefined ? undefined : plainLocal(options.profile,'directory','catalog-profile-invalid')
  return { async read(request, {deadline,signal}) {
    if (!profile) fail('catalog-not-configured')
    if (signal.aborted) fail('cancelled')
    if (!Number.isFinite(deadline) || deadline<=performance.now()) fail('timeout')
    const entry=plainLocal(options.entryFile,'file','query-unavailable')
    plainLocal(profile,'directory','query-unavailable')
    const root=path.dirname(entry), bin=path.join(root,'bin')
    plainLocal(bin,'directory','query-unavailable')
    const executable=plainLocal(path.join(bin,process.platform==='win32'?'derate-catalog.exe':'derate-catalog'),'file','query-unavailable')
    const input=Buffer.from(JSON.stringify(request),'utf8')
    if (input.length>MAX_INPUT) fail('query-invalid')
    const state=catalogBatchDecoder(request)
    return await new Promise<CatalogBatchResult>((resolve,reject)=>{
      const child=spawn(executable,['batch',profile,'--guarded'],{
        cwd:root,env:nativeEnvironment(),shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']
      })
      let reason:CatalogBridgeError|undefined
      let rawCount=0, pendingLength=0
      let pending:Buffer[]=[]
      let stderr=Buffer.alloc(0)
      let killTimer:ReturnType<typeof setTimeout>|undefined
      const stop=(code:CatalogBridgeError)=>{
        reason??=code
        child.stdin.destroy()
        if (child.exitCode===null && child.signalCode===null) {
          child.kill()
          if (process.platform!=='win32' && !killTimer) {
            killTimer=setTimeout(()=>{
              if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
            }, 250)
          }
        }
      }
      const cancel=()=>stop('cancelled')
      signal.addEventListener('abort',cancel,{once:true})
      if(signal.aborted) cancel()
      const timer=setTimeout(()=>stop('timeout'),Math.max(1, Math.min(2147483647,deadline-performance.now())))
      child.on('error',()=>stop('query-unavailable'))
      child.stdin.on('error',()=>{ child.stdin.destroy() })
      child.stderr.on('data',(data:Buffer)=>{
        if (stderr.length<2048) stderr=Buffer.concat([stderr,data.subarray(0,2048-stderr.length)])
      })
      child.stdout.on('data',(data:Buffer)=>{
        if(reason) return
        try {
          if (performance.now()>=deadline) {stop('timeout');return}
          rawCount+=data.length
          if(rawCount>MAX_OUTPUT) {stop('package-limit');return}
          let start=0
          while(start<data.length){
            const lf=data.indexOf(10,start)
            const end=lf===-1?data.length:lf
            const chunk=data.subarray(start,end)
            pendingLength+=chunk.length
            if(pendingLength>MAX_FRAME) {stop('package-limit');return}
            if(chunk.length)pending.push(chunk)
            if(lf===-1)break
            state.frame(Buffer.concat(pending,pendingLength))
            pending=[];pendingLength=0;start=lf+1
          }
        } catch {stop('query-unavailable')}
      })
      child.stdout.on('error',()=>stop('query-unavailable'))
      child.stderr.on('error',()=>stop('query-unavailable'))
      child.on('close',(code)=>{
        clearTimeout(timer)
        if(killTimer) clearTimeout(killTimer)
        signal.removeEventListener('abort',cancel)
        child.stdin.destroy()
        if(signal.aborted)reason??='cancelled'
        if(performance.now()>=deadline)reason??='timeout'
        if(reason){reject(new Error(reason));return}
        if(code!==0){
          const native=stderr.toString('utf8').split(':',1)[0].trim()
          reject(new Error(errors.has(native)?native:'query-unavailable'));return
        }
        if(pendingLength!==0){reject(new Error('query-unavailable'));return}
        try {resolve(state.result())}catch {reject(new Error('query-unavailable'))}
      })
      // Deliberately do not close the pipe: the Rust watchdog owns the lifetime.
      if(!reason) child.stdin.write(Buffer.concat([input,Buffer.from('\n')]))
    })
  }}
}
