/** Transport-independent Catalog 1.0 wire validation and evidence identity. */

export const LOCAL_CATALOG_PROTOCOL = 'derate.catalog/1.0' as const
export const LOCAL_CATALOG_PART_LIMIT = 20_000
const MAX_PROJECTION_BYTES = 16 * 1024 * 1024
const PAGE_SIZE = 200
const HASH = /^[a-f0-9]{64}$/
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/
const STATUS = ['verified', 'draft', 'tombstone'] as const
const SCHEMAS = ['resistor', 'mlcc', 'inductor', 'mcu', 'dcdc', 'ldo', 'charger'] as const
export type LocalCatalogStatus = (typeof STATUS)[number]
export type CatalogSchemaKey = (typeof SCHEMAS)[number]
export type LocalCatalogUsage = 'reference' | 'selection'
export type LocalCatalogOrigin = 'external' | 'embedded'
type JsonObject = Readonly<Record<string, unknown>>
export type LocalCatalogCounts = Readonly<Record<LocalCatalogStatus, number>>

export interface CatalogCustomParameter {
  readonly key: string
  readonly label: string
  readonly value: string
  readonly unit?: string
}
export interface CatalogPhysical {
  readonly lengthMm?: number
  readonly widthMm?: number
  readonly heightMm?: number
  readonly pitchMm?: number
  readonly pinCount?: number
  readonly operatingMinC?: number
  readonly operatingMaxC?: number
  readonly operatingTemperatureReference?: 'ambient' | 'junction' | 'case'
}
export interface CatalogRegulatorSpecs {
  readonly inputVoltageMinV?: number
  readonly inputVoltageMaxV?: number
  readonly outputVoltageV?: number
  readonly outputVoltageMinV?: number
  readonly outputVoltageMaxV?: number
  readonly outputCurrentMaxA?: number
  readonly outputCurrentTypA?: number
  readonly outputMode?: 'fixed' | 'adjustable'
  readonly testInputVoltageV?: number
  readonly testOutputVoltageV?: number
  readonly testTemperatureC?: number
}
export interface CatalogSpecsBySchema {
  readonly resistor: {
    readonly resistanceOhm?: number
    readonly tolerancePercent?: number
    readonly ratedPowerW?: number
    readonly tcrPpmPerC?: number
  }
  readonly mlcc: {
    readonly capacitanceF?: number
    readonly ratedVoltageV?: number
    readonly tolerancePercent?: number
    readonly dielectric?: 'C0G' | 'NP0' | 'X5R' | 'X7R' | 'X7S' | 'X8R' | 'Y5V' | 'Z5U'
  }
  readonly inductor: {
    readonly inductanceH?: number
    readonly dcrOhm?: number
    readonly ratedCurrentA?: number
    readonly saturationCurrentA?: number
  }
  readonly mcu: {
    readonly coreArchitecture?:
      | 'Cortex-M0'
      | 'Cortex-M0+'
      | 'Cortex-M3'
      | 'Cortex-M4'
      | 'Cortex-M4F'
      | 'RISC-V'
      | '其他'
    readonly flashBytes?: number
    readonly sramBytes?: number
    readonly maxFrequencyHz?: number
    readonly supplyVoltageV?: number
    readonly gpioCount?: number
    readonly supplyVoltageMinV?: number
    readonly supplyVoltageMaxV?: number
    readonly adcCount?: number
    readonly adcChannels?: number
    readonly adcResolutionBits?: number
  }
  readonly dcdc: CatalogRegulatorSpecs & { readonly topology?: 'buck' | 'boost' | 'buck_boost' }
  readonly ldo: CatalogRegulatorSpecs & {
    readonly dropoutTypV?: number
    readonly dropoutTestCurrentA?: number
    readonly dropoutTestOutputVoltageV?: number
    readonly dropoutTestTemperatureC?: number
  }
  readonly charger: {
    readonly batteryChemistry?: 'li_ion' | 'li_polymer' | 'lifepo4'
    readonly cellCount?: number
    readonly chargeCurrentMaxA?: number
    readonly terminationVoltageV?: number
    readonly powerPath?: 'present' | 'absent'
  }
}

export interface LocalCatalogMount {
  readonly packageId: string
  readonly version: string
  readonly archiveSha256: string
  readonly sourceId: string
  readonly usage: LocalCatalogUsage
  readonly enabled: boolean
  readonly priority: number
  readonly generatedAt: string
  readonly partCount: number
  readonly origin: LocalCatalogOrigin
  readonly counts?: LocalCatalogCounts
  readonly shadowedCount?: number
}
export interface LocalCatalogHistory {
  readonly packageId: string
  readonly sourceId: string
  readonly generatedAt: string
  readonly versions: number
}
export interface LocalCatalogSummary {
  readonly protocolVersion: typeof LOCAL_CATALOG_PROTOCOL
  readonly generation: number
  readonly mounts: readonly LocalCatalogMount[]
  readonly history: readonly LocalCatalogHistory[]
  readonly counts: LocalCatalogCounts
  readonly snapshotKey: string
  readonly legacyDetected?: boolean
}
export interface LocalCatalogRecord extends JsonObject {
  readonly mfr: string
  readonly mpn: string
  readonly schemaKey: (typeof SCHEMAS)[number]
  readonly status: LocalCatalogStatus
}
export interface LocalCatalogItem {
  readonly partKey: string
  readonly packageId: string
  readonly version: string
  readonly archiveSha256: string
  readonly usage: LocalCatalogUsage
  readonly origin: LocalCatalogOrigin
  readonly record: LocalCatalogRecord
}
export interface LocalCatalogSnapshot {
  readonly summary: LocalCatalogSummary
  readonly parts: readonly LocalCatalogItem[]
  readonly blockedKeys: readonly string[]
}
export interface LocalCatalogIdentity {
  readonly generation: number
  readonly partKey: string
  readonly packageId: string
  readonly version: string
  readonly archiveSha256: string
}
export interface LocalCatalogDetail extends LocalCatalogItem {
  readonly documents: readonly JsonObject[]
}

function invariant(ok: unknown, code = 'catalog-local-invalid'): asserts ok {
  if (!ok) throw new Error(code)
}
function object(value: unknown): JsonObject {
  invariant(value !== null && typeof value === 'object' && !Array.isArray(value))
  return value as JsonObject
}
function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}
function count(value: unknown): LocalCatalogCounts {
  const record = object(value)
  const { draft, verified, tombstone } = record
  invariant(nonnegative(draft) && nonnegative(verified) && nonnegative(tombstone))
  invariant(Number.isSafeInteger(draft + verified + tombstone))
  return { draft, verified, tombstone }
}
function origin(value: unknown): value is LocalCatalogOrigin {
  return value === 'external' || value === 'embedded'
}
function usage(value: unknown): value is LocalCatalogUsage {
  return value === 'reference' || value === 'selection'
}
function hash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value)
}

export function trimCatalogMpn(mpn: string): string {
  // Rust str::trim follows Unicode White_Space; ECMAScript trim additionally
  // strips U+FEFF, which is valid inside an MPN and must not alias another key.
  return mpn.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
}

/** Canonical keys are case-sensitive and keep punctuation and packaging suffixes. */
export function localCatalogPartKey(mfr: string, mpn: string): string {
  const pn = trimCatalogMpn(mpn)
  invariant(SLUG.test(mfr) && !!pn && [...pn].length <= 255 && !/[\x00-\x1f\x7f-\x9f]/.test(mpn))
  return mfr + ':' + pn
}
export function localCatalogSummary(raw: unknown): LocalCatalogSummary {
  const summary = object(raw)
  invariant(
    summary.protocolVersion === LOCAL_CATALOG_PROTOCOL &&
      nonnegative(summary.generation) &&
      text(summary.snapshotKey) &&
      Array.isArray(summary.mounts) &&
      Array.isArray(summary.history) &&
      (summary.legacyDetected === undefined || typeof summary.legacyDetected === 'boolean')
  )
  const keys = new Set<string>(),
    ranks = new Set<number>()
  for (const mount of summary.mounts as unknown[]) {
    const row = object(mount)
    const {
      packageId,
      version,
      origin: source,
      archiveSha256,
      sourceId,
      usage: grant,
      enabled,
      priority,
      generatedAt,
      partCount
    } = row
    invariant(
      text(packageId) &&
        text(version) &&
        origin(source) &&
        hash(archiveSha256) &&
        text(sourceId) &&
        usage(grant) &&
        (source === 'external' || grant === 'reference') &&
        (packageId !== 'legacy-lite-file' || grant === 'reference') &&
        typeof enabled === 'boolean' &&
        nonnegative(priority) &&
        text(generatedAt) &&
        nonnegative(partCount) &&
        partCount > 0
    )
    invariant(!keys.has(packageId) && !ranks.has(priority))
    keys.add(packageId)
    ranks.add(priority)
  }
  for (const value of summary.history as unknown[]) {
    const { packageId, sourceId, generatedAt, versions } = object(value)
    invariant(
      text(packageId) &&
        text(sourceId) &&
        text(generatedAt) &&
        nonnegative(versions) &&
        versions > 0
    )
  }
  count(summary.counts)
  return summary as unknown as LocalCatalogSummary
}
function item(raw: unknown, detail = false): LocalCatalogItem {
  const value = object(raw)
  const { partKey, packageId, version, origin: source, archiveSha256, usage: grant } = value
  const record = object(value.record)
  const { mfr, mpn, status, schemaKey } = record
  invariant(
    text(partKey) &&
      text(packageId) &&
      text(version) &&
      origin(source) &&
      hash(archiveSha256) &&
      usage(grant) &&
      (source === 'external' || grant === 'reference') &&
      (packageId !== 'legacy-lite-file' || grant === 'reference') &&
      text(mfr) &&
      typeof mpn === 'string' &&
      partKey === localCatalogPartKey(mfr, mpn) &&
      SLUG.test(mfr) &&
      typeof status === 'string' &&
      STATUS.some((entry) => entry === status) &&
      typeof schemaKey === 'string' &&
      SCHEMAS.some((entry) => entry === schemaKey)
  )
  invariant(
    !('documents' in record) &&
      (detail ||
        (!('evidence' in record) && !('verification' in record) && !('documents' in value)))
  )
  if (status === 'tombstone') invariant(Object.keys(record).length === 4)
  return value as unknown as LocalCatalogItem
}
function sameMount(value: LocalCatalogItem, mount: LocalCatalogMount | undefined): boolean {
  return (
    !!mount?.enabled &&
    value.version === mount.version &&
    value.archiveSha256 === mount.archiveSha256 &&
    value.usage === mount.usage &&
    value.origin === mount.origin
  )
}
function fence(value: LocalCatalogSummary): string {
  return JSON.stringify([value.generation, value.snapshotKey, value.counts, value.mounts])
}

/** One decode transaction for a native read, independent of the calling transport. */
export function beginLocalCatalogSnapshot(summary: LocalCatalogSummary) {
  const counts = count(summary.counts)
  const total = counts.draft + counts.verified + counts.tombstone
  invariant(total <= LOCAL_CATALOG_PART_LIMIT, 'catalog-local-projection-limit')
  const sourceById = new Map(summary.mounts.map((m) => [m.packageId, m]))
  const parties: LocalCatalogItem[] = []
  const claimed = new Set<string>()
  const projected = { draft: 0, verified: 0, tombstone: 0 }
  let bytes = 0
  const encoder = new TextEncoder()
  return {
    generation: summary.generation,
    pageSize: PAGE_SIZE,
    get nextOffset() {
      return parties.length
    },
    total,
    append(raw: unknown) {
      const offset = parties.length
      const page = object(raw)
      invariant(page.generation === summary.generation, 'stale-generation')
      invariant(
        page.total === total &&
          page.offset === offset &&
          Array.isArray(page.parts) &&
          page.parts.length > 0 &&
          page.parts.length <= PAGE_SIZE &&
          offset + page.parts.length <= total
      )
      for (const raw of page.parts as unknown[]) {
        const row = item(raw)
        invariant(!claimed.has(row.partKey) && sameMount(row, sourceById.get(row.packageId)))
        bytes += encoder.encode(JSON.stringify(row)).length
        invariant(bytes <= MAX_PROJECTION_BYTES, 'catalog-local-projection-limit')
        claimed.add(row.partKey)
        projected[row.record.status] += 1
        parties.push(row)
      }
    },
    assertCounts(): void {
      for (const status of STATUS) invariant(projected[status] === counts[status])
    },
    finish(raw: unknown): LocalCatalogSnapshot {
      const final = localCatalogSummary(raw)
      invariant(fence(summary) === fence(final), 'stale-generation')
      return {
        summary,
        parts: parties,
        blockedKeys: parties
          .filter((row) => row.record.status === 'tombstone')
          .map((row) => row.partKey)
      }
    }
  }
}

export function localCatalogIdentity(item: LocalCatalogItem, generation: number) {
  return JSON.stringify(['catalog', generation, item.archiveSha256, item.partKey])
}

/** Verify field-by-field evidence bound to a document owned by the exact same manufacturer. */
export function hasLocalCatalogEvidence(value: LocalCatalogDetail): boolean {
  try {
    const { record } = value
    if (record.status !== 'verified' || !Array.isArray(record.evidence)) return false
    const verification = object(record.verification)
    if (!text(verification.verifiedAt) || !text(verification.verifiedBy)) return false
    const docs = new Set<string>(),
      covered = new Set<string>()
    for (const doc of value.documents) {
      if (
        !text(doc.id) ||
        docs.has(doc.id) ||
        doc.mfr !== record.mfr ||
        !text(doc.fileSha256) ||
        !/^[a-fA-F0-9]{64}$/.test(doc.fileSha256)
      )
        return false
      docs.add(doc.id)
    }
    const populated = new Set<string>()
    for (const namespace of ['physical', 'specs'] as const) {
      if (record[namespace] === undefined) continue
      const section = object(record[namespace])
      for (const key of Object.keys(section)) {
        const field = namespace + '.' + key
        if (field === 'specs.customParams') {
          const customs = section[key]
          if (!Array.isArray(customs)) return false
          for (const raw of customs as unknown[]) {
            const param = object(raw)
            if (
              !text(param.key) ||
              !text(param.label) ||
              !text(param.value) ||
              ('unit' in param && typeof param.unit !== 'string') ||
              populated.has(field + '.' + param.key)
            )
              return false
            populated.add(field + '.' + param.key)
          }
        } else {
          if (section[key] === null || section[key] === undefined) return false
          populated.add(field)
        }
      }
    }
    for (const raw of record.evidence as unknown[]) {
      const proof = object(raw)
      if (
        !text(proof.docId) ||
        !docs.has(proof.docId) ||
        !nonnegative(proof.pageNo) ||
        proof.pageNo < 1 ||
        !text(proof.locatorText) ||
        typeof proof.needsRecheck !== 'boolean' ||
        !Array.isArray(proof.coveredFields) ||
        !proof.coveredFields.every(text)
      )
        return false
      const seen = new Set<string>()
      for (const key of proof.coveredFields as string[]) {
        if (!populated.has(key) || seen.has(key)) return false
        seen.add(key)
        if (!proof.needsRecheck) covered.add(key)
      }
    }
    if (!docs.size || !covered.size) return false
    return [...populated].every((key) => covered.has(key))
  } catch {
    return false
  }
}
export function sameLocalCatalogProjection(
  slim: LocalCatalogItem,
  detail: LocalCatalogDetail
): boolean {
  const equal = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true
    if (Array.isArray(a) && Array.isArray(b)) {
      return (
        a.length === b.length && a.every((value: unknown, index: number) => equal(value, b[index]))
      )
    }
    if (
      a === null ||
      b === null ||
      typeof a !== 'object' ||
      typeof b !== 'object' ||
      Array.isArray(a) ||
      Array.isArray(b)
    )
      return false
    const x = a as JsonObject,
      y = b as JsonObject
    const keys = Object.keys(x)
    return (
      keys.length === Object.keys(y).length &&
      keys.every((k) => Object.prototype.hasOwnProperty.call(y, k) && equal(x[k], y[k]))
    )
  }
  if (
    slim.partKey !== detail.partKey ||
    slim.packageId !== detail.packageId ||
    slim.version !== detail.version ||
    slim.archiveSha256 !== detail.archiveSha256 ||
    slim.usage !== detail.usage ||
    slim.origin !== detail.origin
  )
    return false
  const record = Object.fromEntries(
    Object.entries(detail.record).filter(([key]) => key !== 'evidence' && key !== 'verification')
  )
  return equal(slim.record, record)
}

export function decodeLocalCatalogDetail(
  raw: unknown,
  key: Omit<LocalCatalogIdentity, 'generation'>
): LocalCatalogDetail {
  const response = object(raw)
  const detail = item(response, true)
  invariant(
    detail.partKey === key.partKey &&
      detail.packageId === key.packageId &&
      detail.version === key.version &&
      detail.archiveSha256 === key.archiveSha256 &&
      Array.isArray(response.documents)
  )
  const documents = (response.documents as unknown[]).map(object)
  const result = { ...detail, documents }
  if (detail.record.status === 'verified')
    invariant(hasLocalCatalogEvidence(result), 'catalog-local-evidence-invalid')
  return result
}
