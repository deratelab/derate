import { performance } from 'node:perf_hooks'
import { parsePowerFilter, evaluatePowerFilter, type PowerFilterFields } from '@/features/materials/part-number/power-filter'
import { catalogBridgeErrorCode, type CatalogBatchRequest, type CatalogBatchResult, type CatalogRecord } from './catalog-bridge'
import { boundedToolError, frameFits, type ToolContext } from './protocol'

type Dict = Record<string, unknown>
type ReadCatalog = (request: CatalogBatchRequest) => Promise<CatalogBatchResult>
const plain = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const uint = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const exact = (value: Dict, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key))
const sha = /^[a-f0-9]{64}$/
const schemaFields: Readonly<Record<string, readonly string[]>> = {
  resistor: ['resistanceOhm','tolerancePercent','ratedPowerW','tcrPpmPerC'],
  mlcc: ['capacitanceF','ratedVoltageV','tolerancePercent','dielectric'],
  inductor: ['inductanceH','dcrOhm','ratedCurrentA','saturationCurrentA'],
  mcu: ['coreArchitecture','flashBytes','sramBytes','maxFrequencyHz','supplyVoltageV','gpioCount','supplyVoltageMinV','supplyVoltageMaxV','adcCount','adcChannels','adcResolutionBits'],
  dcdc: ['inputVoltageMinV','inputVoltageMaxV','outputVoltageV','outputVoltageMinV','outputVoltageMaxV','outputCurrentMaxA','outputCurrentTypA','outputMode','testInputVoltageV','testOutputVoltageV','testTemperatureC','topology'],
  ldo: ['inputVoltageMinV','inputVoltageMaxV','outputVoltageV','outputVoltageMinV','outputVoltageMaxV','outputCurrentMaxA','outputCurrentTypA','outputMode','testInputVoltageV','testOutputVoltageV','testTemperatureC','dropoutTypV','dropoutTestCurrentA','dropoutTestOutputVoltageV','dropoutTestTemperatureC'],
  charger: ['batteryChemistry','cellCount','chargeCurrentMaxA','terminationVoltageV','powerPath']
}
const fieldEnums: Readonly<Record<string, readonly string[]>> = {
  dielectric: ['C0G','NP0','X5R','X7R','X7S','X8R','Y5V','Z5U'],
  coreArchitecture: ['Cortex-M0','Cortex-M0+','Cortex-M3','Cortex-M4','Cortex-M4F','RISC-V','其他'],
  outputMode: ['fixed','adjustable'],
  topology: ['buck','boost','buck_boost'],
  batteryChemistry: ['li_ion','li_polymer','lifepo4'],
  powerPath: ['present','absent']
}
const powerKeys = ['inputMin','inputMax','outputVoltage','outputMode','outputCurrent','topology','maxDropout','dropoutTemperature']

function invalid(): never { throw new Error('query-invalid') }
function keyValid(key: unknown): key is string {
  if (typeof key !== 'string') return false
  const colon = key.indexOf(':')
  return colon > 0 && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(key.slice(0, colon)) &&
    key.slice(colon + 1).trim() === key.slice(colon + 1) &&
    [...key.slice(colon + 1)].length >= 1 && [...key.slice(colon + 1)].length <= 255 &&
    !/[\x00-\x1f\x7f-\x9f]/.test(key)
}

function safeToken(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f\x7f-\x9f]/.test(value) ? value : undefined
}
export function catalogRecordView(row: CatalogRecord, generation: number): Dict {
  const source = row.record
  const status = source.status
  const category = source.schemaKey
  if (!keyValid(row.partKey) || !sha.test(row.archiveSha256) || !['verified','draft','tombstone'].includes(String(status)) ||
    typeof category !== 'string' || !Object.prototype.hasOwnProperty.call(schemaFields,category)) throw new Error('query-unavailable')
  const lifecycle = ['active','nrnd','eol','obsolete'].includes(String(source.lifecycleStatus)) ? source.lifecycleStatus : 'unknown'
  const warnings: string[] = []
  if (status === 'tombstone') warnings.push('tombstone')
  if (status === 'draft') warnings.push('draft-only')
  if (row.origin === 'embedded') warnings.push('virtual-reference-only')
  if (['nrnd','eol','obsolete'].includes(String(lifecycle))) warnings.push('lifecycle-' + lifecycle)
  if (row.evidenceNeedsRecheck) warnings.push('evidence-needs-recheck')
  const record: Dict = { mfr: source.mfr, mpn: source.mpn, schemaKey: category }
  if (status !== 'tombstone') {
    const packageCode = safeToken(source.packageCode)
    if (packageCode !== undefined) record.packageCode = packageCode
    const specs: Dict = {}
    if (plain(source.specs)) for (const key of schemaFields[category]) {
      const value = source.specs[key]
      if (typeof value === 'number' && Number.isFinite(value) && !Object.prototype.hasOwnProperty.call(fieldEnums,key)) specs[key] = value
      else if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(fieldEnums,key) && fieldEnums[key].includes(value)) specs[key] = value
    }
    record.specs = specs
  }
  return { generation, partKey: row.partKey, packageId: row.packageId, version: row.version, archiveSha256: row.archiveSha256,
    origin: row.origin, recordStatus: status, lifecycleStatus: lifecycle, isVirtualReference: row.origin === 'embedded',
    desktopMountUsage: row.usage, canAutoSelectViaMcp: false, evidenceIncluded: false, evidenceNeedsRecheck: row.evidenceNeedsRecheck,
    record, warnings }
}

function result(tool: string, payload: Dict, text: string): Dict {
  return { content: [{ type: 'text', text }], structuredContent: {
    schemaVersion: 'derate.mcp/1.0', tool, authority: 'read-only', grantsLocalTrust: false,
    automaticRecommendationAllowed: false, ...payload
  } }
}
function fits(out: Dict, context: ToolContext): boolean {
  return frameFits({ jsonrpc: '2.0', id: context.id, result: context.modern ? { ...out, resultType: 'complete' } : out })
}
function guard(context: ToolContext): void {
  if (context.signal.aborted) throw new Error('cancelled')
  if (performance.now() >= context.deadline) throw new Error('timeout')
}
function riskText(records: readonly Dict[]): string {
  const risks = new Map<string, { count: number; example: unknown }>()
  for (const row of records) for (const warning of row.warnings as string[]) {
    const previous = risks.get(warning)
    risks.set(warning, { count: (previous?.count ?? 0) + 1, example: previous?.example ?? row.partKey })
  }
  const pieces = [...risks].map(([code, risk]) => code + ': ' + risk.count + ' (e.g. ' + JSON.stringify(risk.example) + ')')
  if (risks.has('virtual-reference-only')) pieces.push('Built-in virtual references are not purchasable.')
  if (risks.has('tombstone')) pieces.push('Suppressed identities must not be selected.')
  return (pieces.length ? ' Observed risks: ' + pieces.join('; ') + '.' : ' No risk flags in the checked records; this does not verify procurement or evidence completeness.') +
    ' Read-only; no automatic selection or trust grant.'
}
function crop(count: number, render: (n: number) => Dict, context: ToolContext, name: string): Dict {
  // Fast-path full result first: complete output is often smaller than truncated output.
  guard(context)
  const full = render(count)
  if (fits(full, context)) return full
  // Search a maximal safe prefix; the final whole-frame check is authoritative.
  let lo = 0, hi = count - 1, best: Dict | undefined
  while (lo <= hi) {
    guard(context)
    const mid = Math.floor((lo + hi) / 2), out = render(mid)
    if (fits(out, context)) { best = out; lo = mid + 1 } else hi = mid - 1
  }
  return best ?? boundedToolError(name, 'limit-exceeded')
}
function overviewPayload(summary: Dict): Dict {
  // Explicit whitelist, not the native summary object.
  const counts = plain(summary.counts) ? summary.counts : {}
  const mounts = Array.isArray(summary.mounts) ? summary.mounts : []
  return {
    generation: summary.generation, snapshotKey: summary.snapshotKey, legacyDetected: summary.legacyDetected,
    counts: { draft: counts.draft, verified: counts.verified, tombstone: counts.tombstone },
    mounts: mounts.map((raw: unknown) => {
      if (!plain(raw)) throw new Error('query-unavailable')
      return { packageId: raw.packageId, version: raw.version, archiveSha256: raw.archiveSha256, origin: raw.origin,
        desktopMountUsage: raw.desktopMountUsage, enabled: raw.enabled, priority: raw.priority, partCount: raw.partCount, shadowedCount: raw.shadowedCount }
    })
  }
}

export async function catalogTool(name: string, args: Dict, context: ToolContext, read: ReadCatalog): Promise<Dict> {
  try {
    guard(context)
    if (name === 'catalog_overview') {
      if (Object.keys(args).length) invalid()
      const data = await read({ mode: 'summary' }); guard(context)
      if (!data.summary) throw new Error('query-unavailable')
      const payload = overviewPayload(data.summary)
      const out = result(name, payload, `Catalog generation: ${data.generation}. Verified status and mount usage are observations, not procurement or selection authority. Built-in virtual references are not purchasable.`)
      return fits(out, context) ? out : boundedToolError(name, 'limit-exceeded')
    }
    if (name !== 'catalog_query' || !uint(args.generation)) invalid()
    const generation = args.generation
    if (args.mode === 'lookup') {
      if (!exact(args,['mode','generation','partKeys']) || !Array.isArray(args.partKeys) ||
        args.partKeys.length < 1 || args.partKeys.length > 50 || !args.partKeys.every(keyValid)) invalid()
      const keys: string[] = args.partKeys
      const data = await read({ mode:'lookup', generation, partKeys: keys }); guard(context)
      if (data.generation !== generation) throw new Error('stale-generation')
      const found = new Map(data.parts.map(row => [row.partKey, catalogRecordView(row,generation)]))
      const missing = new Set(data.missingPartKeys)
      if (keys.some(key => !found.has(key) && !missing.has(key))) throw new Error('query-unavailable')
      const allRecords = [...found.values()]
      const summaryRisk = riskText(allRecords)
      return crop(keys.length, n => {
        if (n === 0 && keys.length) return boundedToolError(name, 'limit-exceeded')
        const prefix = keys.slice(0,n), records = prefix.flatMap(key => found.has(key) ? [found.get(key)!] : [])
        const missingPartKeys = prefix.filter(key => missing.has(key))
        const omittedCount = keys.length - n
        const complete = omittedCount === 0
        return result(name, { generation, mode:'lookup', inputCount: keys.length, checkedCount: keys.length,
          returnedCount:n, records, missingPartKeys, total: keys.length, complete, omittedCount, omittedUnit:'key-reports',
          incompleteReasons: complete ? [] : ['frame-budget'], ...(complete ? {} : { nextPartKeys: keys.slice(n) }) },
          (complete ? 'Lookup complete. ' : 'Incomplete result: frame budget; ') +
          'Checked ' + keys.length + ' requested keys; returned ' + n + ' key reports; ' + omittedCount + ' not shown. ' +
          (complete ? '' : 'Retry the remaining keys in the same generation.') + summaryRisk)
      }, context, name)
    }
    if (args.mode === 'page') {
      if (!exact(args,['mode','generation','offset','limit']) || !uint(args.offset) || !uint(args.limit) || args.limit < 1 || args.limit > 50) invalid()
      const offset = args.offset, limit = args.limit
      const data = await read({ mode:'scan',generation,offset,limit }); guard(context)
      if (data.generation !== generation) throw new Error('stale-generation')
      if (!uint(data.total)) throw new Error('query-unavailable')
      const total = data.total, rows = data.parts.map(row => catalogRecordView(row,generation))
      const available = Math.min(limit, Math.max(0,total-offset))
      if (rows.length > available || (available > 0 && rows.length === 0)) throw new Error('query-unavailable')
      const summaryRisk = riskText(rows)
      return crop(rows.length,n => {
        if (n === 0 && available) return boundedToolError(name,'limit-exceeded')
        const omittedCount = available - n, complete = omittedCount === 0
        const nextOffset = offset + n, hasMore = nextOffset < total
        return result(name,{ generation, mode:'page', offset, inputCount:available, checkedCount:rows.length, returnedCount:n,
          total, records:rows.slice(0,n), complete, hasMore, nextOffset, omittedCount, omittedUnit:'window-records',
          incompleteReasons:complete ? [] : [...(n < rows.length ? ['frame-budget'] : []), ...(rows.length < available ? ['scan-budget'] : [])] },
          (complete ? 'Requested page complete. ' : 'Incomplete result: page budget; ') +
          'Checked ' + rows.length + ' records in this window; returned ' + n + '; ' + omittedCount + ' window records not shown. ' +
          (hasMore ? 'Continue at offset ' + nextOffset + ' in the same generation.' : 'End of catalog.') + summaryRisk)
      },context,name)
    }
    if (args.mode !== 'power_filter' || !exact(args,['mode','generation','category','fields','offset']) ||
      (args.category !== 'dcdc' && args.category !== 'ldo') || !plain(args.fields) || !exact(args.fields,powerKeys) ||
      Object.values(args.fields).some(v => typeof v !== 'string' || v.length > 128) || (args.offset !== undefined && !uint(args.offset))) invalid()
    const category = args.category, fields = args.fields as PowerFilterFields, offset = (args.offset as number | undefined) ?? 0
    const parsed = parsePowerFilter(category,fields)
    if (!parsed.ok) invalid()
    const data = await read({mode:'scan', generation,offset,limit:2000}); guard(context)
    if (data.generation !== generation) throw new Error('stale-generation')
    if (!uint(data.total)) throw new Error('query-unavailable')
    const total = data.total, checkedCount = data.parts.length
    if (checkedCount > 2000 || offset + checkedCount > total && checkedCount !== 0 || (offset < total && !checkedCount)) throw new Error('query-unavailable')
    const hits: { index: number; record: Dict }[] = [], inspected: Dict[] = []
    for (let index=0;index<checkedCount;index++) {
      guard(context)
      const row = data.parts[index], raw = row.record
      if (raw.schemaKey !== category) continue
      const item = catalogRecordView(row,generation)
      inspected.push(item)
      if (raw.status === 'tombstone') continue
      const match = evaluatePowerFilter(parsed.request,plain(raw.specs) ? raw.specs : {})
      if (match.status !== 'mismatch') hits.push({index, record:{ ...item, filterStatus:match.status, evidenceCoverage:'insufficient', filterIssues:match.issues }})
    }
    const matchedCount = hits.length, preScanEnd = offset + checkedCount
    const uncheckedCount = Math.max(0,total-preScanEnd)
    const summaryRisk = riskText(hits.map(hit => hit.record))
    return crop(matchedCount,n => {
      const nextScanOffset = n < matchedCount ? offset+hits[n].index : preScanEnd
      const scannedCount = nextScanOffset-offset, hasMore = nextScanOffset < total
      if (hasMore && scannedCount === 0) return boundedToolError(name,'limit-exceeded')
      const omittedKnownMatches = matchedCount-n
      const complete = !hasMore
      const incompleteReasons = complete ? [] : [...(omittedKnownMatches ? ['frame-budget'] : []), ...(uncheckedCount ? ['scan-budget'] : [])]
      return result(name,{ generation,mode:'power_filter',category,offset,inputCount:Math.min(2000,Math.max(0,total-offset)),
        checkedCount,scannedCount,matchedCount,returnedCount:n,total,complete,records:hits.slice(0,n).map(hit=>hit.record),
        nextScanOffset,hasMore,uncheckedCount,omittedKnownMatches,omittedCount:uncheckedCount ? null : omittedKnownMatches,
        omittedUnit:'filter-matches',incompleteReasons,
        ...(hasMore ? {nextScan:{mode:'power_filter',generation,category,fields,offset:nextScanOffset}} : {}) },
        (complete ? 'Power filter complete. ' : 'Incomplete result: ' + incompleteReasons.join(', ') + '. ') +
        'Checked ' + checkedCount + ' underlying records; ' + matchedCount + ' retained by filter (matches or unknowns); displayed ' + n + '; ' +
        omittedKnownMatches + ' known retained records not shown; ' + uncheckedCount + ' underlying records not checked. ' +
        (hasMore ? 'Continue in the same generation with the same filter at scan offset ' + nextScanOffset + '. ' : '') +
        'Unknown specifications are not matches; evidence not included. ' + summaryRisk)
    },context,name)
  } catch (reason) { return boundedToolError(name, catalogBridgeErrorCode(reason)) }
}
