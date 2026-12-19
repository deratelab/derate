/** Slim Worker facts and generation-bound evidence hydration for the optional Catalog 1.0 host. */
import { canonicalPackageCode } from '@/utils/units'
import type { RuleCandidate } from '../part-number/rule-core/types'
import { invoke } from '@tauri-apps/api/core'
import { lifecycleAllowsAutoRecommendation } from '../part-number/catalog-authority'
import type { BusinessFact } from '../part-number/candidate-evaluation'
import { MANUFACTURER_IDENTITIES, resolveManufacturerId } from '../part-number/manufacturer-policy'
import type { PartDatabaseEntry } from '../part-number/types'
import { decimalKey, type FieldComparison } from './verification'
import {
  hasLocalCatalogEvidence,
  localCatalogIdentity,
  localCatalogPartKey,
  readLocalCatalogDetail,
  readLocalCatalogSnapshot,
  sameLocalCatalogProjection,
  type LocalCatalogDetail,
  type LocalCatalogIdentity,
  type LocalCatalogItem,
  type LocalCatalogSnapshot
} from './local-catalog'

const SUPPORTED = new Set(['resistor', 'mlcc', 'inductor'])
export const LOCAL_CATALOG_CHANGING_EVENT = 'derate-local-catalog-changing'
export const LOCAL_CATALOG_CHANGE_EVENT = 'derate-local-catalog-changed'
export interface LocalCatalogRules {
  readonly generation: number
  readonly key: string
  readonly tombstones: readonly Pick<LocalCatalogItem, 'partKey' | 'packageId' | 'version'>[]
  readonly ownedKeys: readonly string[]
}
export interface LocalCatalogProjection {
  readonly snapshot: LocalCatalogSnapshot
  readonly facts: readonly BusinessFact[]
  readonly rules: LocalCatalogRules
}

function recordObject(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}
function scalar(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const [significand, exponentString] = String(value).split('e')
  if (!exponentString) return significand
  const negative = significand.startsWith('-')
  const unsigned = negative ? significand.slice(1) : significand
  const [integer, fraction = ''] = unsigned.split('.')
  const digits = integer + fraction
  const shift = integer.length + Number(exponentString)
  const decimal = shift <= 0 ? '0.' + '0'.repeat(-shift) + digits
    : shift >= digits.length ? digits + '0'.repeat(shift - digits.length)
    : digits.slice(0, shift) + '.' + digits.slice(shift)
  return (negative ? '-' : '') + decimal
}
function isKnownManufacturer(mfr: string, category: PartDatabaseEntry['category']) {
  return MANUFACTURER_IDENTITIES.find((id) => id.id === mfr && id.categories.includes(category))?.id
}

function fact(item: LocalCatalogItem, snapshot: LocalCatalogSnapshot): BusinessFact {
  const p = item.record
  const manufacturer = text(p.manufacturerName) ?? p.mfr
  const expected = isKnownManufacturer(p.mfr, p.schemaKey)
  const displayMapped = resolveManufacturerId(manufacturer, p.schemaKey)
  const manufacturerConflict = displayMapped !== null && expected !== displayMapped
  const series = text(p.series)
  const seriesName = text(p.seriesName)
  const sourceId = snapshot.summary.mounts.find((m) => m.packageId === item.packageId)?.sourceId
  if (!sourceId) throw new Error('catalog-local-invalid')
  const raw = recordObject(p.specs)
  const physical = recordObject(p.physical)
  const specs: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw))
    if (typeof value === 'string' || typeof value === 'number') specs[key] = String(value)
  const labels = {
    resistanceOhm: ['resistance', ' Ω'],
    capacitanceF: ['capacitance', 'F'],
    inductanceH: ['inductance', 'H'],
    tolerancePercent: ['tolerance', '%'],
    ratedPowerW: ['power', 'W'],
    ratedVoltageV: ['voltage', 'V'],
    dcrOhm: ['dcr', 'Ω'],
    ratedCurrentA: ['ratedCurrent', 'A'],
    saturationCurrentA: ['saturationCurrent', 'A']
  } as const
  for (const [name, [key, unit]] of Object.entries(labels)) {
    const value = scalar(raw[name])
    if (value !== null) specs[key] = (name === 'tolerancePercent' ? '±' : '') + value + unit
  }
  const packageCode = text(p.packageCode)
  if (packageCode) specs.size = packageCode
  const packageFact = packageCode ? { code: packageCode, name: null, standard: null } : null
  const temperature = physical.operatingTemperatureReference === 'ambient' ? {
    minC: scalar(physical.operatingMinC) ?? undefined,
    maxC: scalar(physical.operatingMaxC) ?? undefined
  } : null
  const rawLifecycle = p.lifecycleStatus
  const lifecycle = rawLifecycle === 'active' || rawLifecycle === 'nrnd' ||
    rawLifecycle === 'eol' || rawLifecycle === 'obsolete' ? rawLifecycle : 'unknown'
  const entry: PartDatabaseEntry = {
    partNumber: p.mpn,
    manufacturer,
    category: p.schemaKey,
    series: seriesName ?? series ?? '',
    description: text(p.specsSummary) ?? '',
    keywords: series && seriesName && series !== seriesName ? [series] : [],
    specs,
    localCatalog: {
      partKey: item.partKey, manufacturerSlug: p.mfr, sourceId,
      series, seriesName, manufacturerConflict
    },
    catalogLifecycle: { status: lifecycle, sourceText: null },
    catalogPreferenceId: manufacturerConflict ? undefined : expected
  }
  if (p.schemaKey === 'resistor') entry.catalogResistorFacts = {
    resistanceOhm: scalar(raw.resistanceOhm), tolerancePercent: scalar(raw.tolerancePercent),
    ratedPowerW: scalar(raw.ratedPowerW), tcrPpmPerC: raw.tcrPpmPerC === undefined ? null :
      { min: scalar(raw.tcrPpmPerC), max: scalar(raw.tcrPpmPerC) },
    package: packageFact, operatingTemperature: temperature
  }
  if (p.schemaKey === 'mlcc') entry.catalogFacts = {
    capacitanceF: scalar(raw.capacitanceF), tolerancePercent: scalar(raw.tolerancePercent),
    ratedVoltageV: scalar(raw.ratedVoltageV), dielectric: typeof raw.dielectric === 'string'
      ? { code: raw.dielectric, standard: 'unspecified' } : null,
    package: packageFact, operatingTemperature: temperature
      ? { reference: 'ambient', ...temperature } : null, unsupported: []
  }
  return {
    identity: localCatalogIdentity(item, snapshot.summary.generation),
    source: 'catalog-local',
    parameterSupport: SUPPORTED.has(p.schemaKey) ? 'supported' : 'opaque',
    entry,
    evidence: { localCatalogItem: item, generation: snapshot.summary.generation }
  }
}

export function projectLocalCatalog(snapshot: LocalCatalogSnapshot): LocalCatalogProjection {
  const parts = snapshot.parts
  return {
    snapshot,
    facts: parts.filter((item) => item.record.status !== 'tombstone').map((item) => fact(item, snapshot)),
    rules: {
      generation: snapshot.summary.generation,
      key: JSON.stringify([snapshot.summary.generation, snapshot.summary.snapshotKey]),
      tombstones: parts.filter((item) => item.record.status === 'tombstone')
        .map(({ partKey, packageId, version }) => ({ partKey, packageId, version })),
      ownedKeys: parts.map((item) => item.partKey)
    }
  }
}

export function ruleCatalogKey(fact: BusinessFact): string | null {
  if (fact.source === 'catalog-local') return null
  const { entry } = fact
  const id = entry.catalogPreferenceId ?? resolveManufacturerId(entry.manufacturer, entry.category)
  if (!id) return null
  try { return localCatalogPartKey(id, entry.partNumber) } catch { return null }
}

/** A potential grant is not proof. Worker results never enter confirmed history without detail. */
export function mayAuthorizeLocalCatalog(fact: Pick<BusinessFact, 'source' | 'identity' | 'evidence' | 'entry'>): boolean {
  if (fact.source !== 'catalog-local' || fact.evidence.ruleConflict ||
    fact.entry.localCatalog?.manufacturerConflict !== false ||
    !fact.entry.catalogPreferenceId || !lifecycleAllowsAutoRecommendation(fact.entry)) return false
  const row = fact.evidence.localCatalogItem as LocalCatalogItem | undefined
  const generation = fact.evidence.generation
  return !!row && typeof generation === 'number' && Number.isSafeInteger(generation) &&
    generation > 0 && row.origin === 'external' && row.usage === 'selection' &&
    row.record?.status === 'verified' && typeof row.archiveSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(row.archiveSha256) &&
    row.partKey === fact.entry.localCatalog?.partKey && row.record.mpn === fact.entry.partNumber &&
    row.record.schemaKey === fact.entry.category &&
    row.record.mfr === fact.entry.localCatalog.manufacturerSlug &&
    row.record.mfr === fact.entry.catalogPreferenceId &&
    (text(row.record.manufacturerName) ?? row.record.mfr) === fact.entry.manufacturer &&
    fact.identity === localCatalogIdentity(row, generation)
}

export interface LocalCatalogRuleVerification {
  readonly state: 'matched' | 'conflict' | 'unknown'
  readonly candidate: RuleCandidate
  readonly item: LocalCatalogItem | null
  readonly fields: readonly FieldComparison[]
  readonly automaticApplication: false
}

export function verifyLocalCatalogFact(
  candidate: RuleCandidate,
  item: LocalCatalogItem | null
): LocalCatalogRuleVerification {
  const fields: FieldComparison[] = []
  const compare = (field: string, rule: unknown, actual: unknown, numeric = false) => {
    const normalized = (value: unknown) =>
      field === 'package' && typeof value === 'string' ? canonicalPackageCode(value) : value
    const a = numeric ? decimalKey(String(rule)) : normalized(rule)
    const b = numeric ? decimalKey(String(actual)) : normalized(actual)
    fields.push({
      field,
      rule,
      fact: actual,
      state:
        rule === undefined ||
        rule === null ||
        actual === undefined ||
        actual === null ||
        a === null ||
        b === null
          ? 'unknown'
          : a === b
            ? 'matched'
            : 'conflict'
    })
  }
  if (item) {
    const record = item.record
    const manufacturerName = text(record.manufacturerName) ?? record.mfr
    const expected = SUPPORTED.has(record.schemaKey)
      ? isKnownManufacturer(record.mfr, record.schemaKey as PartDatabaseEntry['category'])
      : undefined
    const displayMapped = SUPPORTED.has(record.schemaKey)
      ? resolveManufacturerId(manufacturerName, record.schemaKey as PartDatabaseEntry['category'])
      : null
    const resolvedPref = displayMapped !== null && expected !== displayMapped ? null : (expected ?? null)
    compare('manufacturerPreferenceId', candidate.manufacturerId, resolvedPref)
    compare('mpn', candidate.partNumber, record.mpn)
    compare('schemaKey', candidate.categoryId, record.schemaKey)
    compare('package', candidate.fields.package, text(record.packageCode))
    const specs = recordObject(record.specs)
    const primaryField =
      record.schemaKey === 'resistor'
        ? 'resistanceOhm'
        : record.schemaKey === 'mlcc'
          ? 'capacitanceF'
          : 'inductanceH'
    compare(
      primaryField,
      candidate.fields.resistanceOhm ??
        candidate.fields.capacitanceF ??
        candidate.fields.inductanceH,
      specs[primaryField],
      true
    )
    const label = (value: string | undefined) => value?.replace(/^±/, '').replace(/[%V]$/, '')
    if (candidate.fields.tolerance !== undefined)
      compare('tolerancePercent', label(candidate.fields.tolerance), specs.tolerancePercent, true)
    if (record.schemaKey === 'mlcc') {
      compare('dielectric', candidate.fields.dielectric, specs.dielectric)
      compare('ratedVoltageV', label(candidate.fields.voltage), specs.ratedVoltageV, true)
    }
    if (record.schemaKey === 'resistor' && candidate.fields.derivedPower !== undefined) {
      const power = candidate.fields.derivedPower.replace(/W$/, '')
      const fraction = /^(\d+)\/(\d+)$/.exec(power)
      compare(
        'ratedPowerW',
        fraction ? Number(fraction[1]) / Number(fraction[2]) : Number(power),
        specs.ratedPowerW,
        true
      )
    }
  }
  return {
    candidate,
    item,
    fields,
    automaticApplication: false,
    state: !item
      ? 'unknown'
      : fields.some((f) => f.state === 'conflict')
        ? 'conflict'
        : fields.some((f) => f.state === 'unknown')
          ? 'unknown'
          : 'matched'
  }
}

export function localCatalogRuleConflict(fact: BusinessFact, rule: RuleCandidate): boolean {
  const item = fact.evidence.localCatalogItem as LocalCatalogItem | undefined
  if (!item || item.record.mfr !== rule.manufacturerId ||
    item.record.mpn !== rule.partNumber || item.record.schemaKey !== rule.categoryId) return false
  return verifyLocalCatalogFact(rule, item).state === 'conflict'
}

export function hasVerifiedLocalCatalogFact(fact: Pick<BusinessFact, 'source' | 'identity' | 'evidence' | 'entry'>): boolean {
  if (!mayAuthorizeLocalCatalog(fact)) return false
  const detail = fact.evidence.catalogDetail as LocalCatalogDetail | undefined
  const item = fact.evidence.localCatalogItem as LocalCatalogItem
  return !!detail && sameLocalCatalogProjection(item, detail) && hasLocalCatalogEvidence(detail)
}

export async function hydrateLocalCatalogFact(
  fact: BusinessFact,
  call: typeof invoke = invoke
): Promise<BusinessFact> {
  if (fact.source !== 'catalog-local') return fact
  if (!mayAuthorizeLocalCatalog(fact)) throw new Error('catalog-local-authorization-invalid')
  const item = fact.evidence.localCatalogItem as LocalCatalogItem
  const { partKey, packageId, version, archiveSha256 } = item
  const catalogDetail = await readLocalCatalogDetail({
    partKey, packageId, version, archiveSha256, generation: fact.evidence.generation as number
  }, call)
  const hydrated = { ...fact, evidence: { ...fact.evidence, catalogDetail } }
  if (!hasVerifiedLocalCatalogFact(hydrated)) throw new Error('catalog-local-evidence-invalid')
  return hydrated
}

interface LocalCatalogLease {
  readonly scope: string
  readonly token: Promise<string>
  count: number
}
const detailLeases = new Map<number, LocalCatalogLease>()

/** One native lease per retained generation, shared by all current Workbench pools. */
export async function holdLocalCatalogDetails(
  scope: LocalCatalogRules,
  call: typeof invoke = invoke
): Promise<() => Promise<void>> {
  const generation = scope.generation
  const current = detailLeases.get(generation)
  if (current && current.scope !== scope.key) throw new Error('catalog-local-refresh-required')
  const lease = current ?? {
    scope: scope.key,
    token: call<string>('catalog_local_hold', { expectedGeneration: generation }).then(token => {
      if (typeof token !== 'string' || !token) throw new Error('catalog-local-lease-invalid')
      return token
    }),
    count: 0
  }
  if (!current) detailLeases.set(generation, lease)
  lease.count++
  try {
    await lease.token
  } catch (error) {
    lease.count--
    if (!lease.count && detailLeases.get(generation) === lease) detailLeases.delete(generation)
    throw error
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    if (--lease.count === 0 && detailLeases.get(generation) === lease) {
      detailLeases.delete(generation)
      await call('catalog_local_release', { token: await lease.token })
    }
  }
}

/** Only explanation uses retained authority; selection always hydrates without a lease. */
export async function readRetainedLocalCatalogDetail(
  identity: LocalCatalogIdentity,
  call: typeof invoke = invoke
): Promise<LocalCatalogDetail> {
  const lease = detailLeases.get(identity.generation)
  return readLocalCatalogDetail(identity, call, lease ? await lease.token : undefined)
}

export async function loadLocalCatalogProjection(call: typeof invoke = invoke) {
  return projectLocalCatalog(await readLocalCatalogSnapshot(call))
}
