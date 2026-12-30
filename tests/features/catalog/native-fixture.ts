import type { invoke } from '@tauri-apps/api/core'
import {
  localCatalogPartKey,
  type LocalCatalogDetail,
  type LocalCatalogItem,
  type LocalCatalogMount,
  type LocalCatalogOrigin,
  type LocalCatalogRecord,
  type LocalCatalogSnapshot,
  type LocalCatalogSummary,
  type LocalCatalogUsage
} from '@/features/catalog-records/local-catalog'

export const nativeProjectionBytes = (parts: readonly LocalCatalogItem[]) =>
  parts.reduce((total, part) => total + new TextEncoder().encode(JSON.stringify(part)).length, 0)

export type CatalogSchemaKey = LocalCatalogRecord['schemaKey']

export function catalogNativeFixture(version = 'v1', generation = 1, status: 'verified' | 'draft' = 'verified') {
  const mount = {
    packageId: 'maker', version, archiveSha256: 'a'.repeat(64), sourceId: 'maker',
    usage: 'selection', enabled: true, priority: 0, origin: 'external',
    generatedAt: '2025-01-01T00:00:00Z', partCount: 1
  } as const
  const part: LocalCatalogItem = {
    partKey: 'giantohm:TEST-R', packageId: mount.packageId, version, archiveSha256: mount.archiveSha256,
    usage: mount.usage, origin: mount.origin,
    record: { mfr: 'giantohm', mpn: 'TEST-R', schemaKey: 'resistor', status,
      series: 'data-' + version, seriesName: version + ' series', specsSummary: version + ' facts',
      specs: { resistanceOhm: 100, tolerancePercent: 1 } }
  }
  const projectionBytes = nativeProjectionBytes([part])
  const summary: LocalCatalogSummary = {
    protocolVersion: 'derate.catalog/1.0', generation, snapshotKey: 'maker-' + version,
    mounts: [mount], history: [], counts: { verified: Number(status === 'verified'), draft: Number(status === 'draft'), tombstone: 0 }, projectionBytes
  }
  const page = { generation, total: 1, offset: 0, parts: [part], projectionBytes }
  return { summary, page, part }
}

export interface SyntheticCatalogRecordOptions {
  mfr?: string
  mpn: string
  schemaKey: CatalogSchemaKey
  status?: 'verified' | 'draft' | 'tombstone'
  manufacturerName?: string
  series?: string
  seriesName?: string
  packageCode?: string
  lifecycleStatus?: string
  specsSummary?: string
  displayFields?: string[]
  physical?: Record<string, unknown>
  specs?: Record<string, unknown>
  packageId?: string
  version?: string
  archiveSha256?: string
  origin?: LocalCatalogOrigin
  usage?: LocalCatalogUsage
  docId?: string
  docTitle?: string
  docSha256?: string
  verifiedAt?: string
  verifiedBy?: string
  pageNo?: number
  locatorText?: string
  extraCoveredFields?: string[]
}

function collectCoveredFields(
  physical?: Record<string, unknown>,
  specs?: Record<string, unknown>,
  extra: readonly string[] = []
): string[] {
  const fields: string[] = []
  for (const [namespace, section] of [['physical', physical], ['specs', specs]] as const) {
    if (!section) continue
    for (const [key, value] of Object.entries(section)) {
      if (namespace === 'specs' && key === 'customParams' && Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object' && typeof (item as { key?: unknown }).key === 'string') {
            fields.push(`specs.customParams.${(item as { key: string }).key}`)
          }
        }
      } else if (value !== undefined && value !== null) {
        fields.push(`${namespace}.${key}`)
      }
    }
  }
  for (const field of extra) if (!fields.includes(field)) fields.push(field)
  return fields
}

export function syntheticCatalogPair(options: SyntheticCatalogRecordOptions): {
  item: LocalCatalogItem
  detail: LocalCatalogDetail
} {
  const mfr = options.mfr ?? 'giantohm'
  const status = options.status ?? 'verified'
  const packageId = options.packageId ?? 'synthetic-catalog'
  const version = options.version ?? '2026.12.19'
  const archiveSha256 = options.archiveSha256 ?? 'a'.repeat(64)
  const origin = options.origin ?? 'external'
  const usage = options.usage ?? (origin === 'external' ? 'selection' : 'reference')
  const partKey = localCatalogPartKey(mfr, options.mpn)

  const baseRecord: Record<string, unknown> = {
    mfr,
    mpn: options.mpn,
    schemaKey: options.schemaKey,
    status
  }
  if (status !== 'tombstone') {
    if (options.manufacturerName !== undefined) baseRecord.manufacturerName = options.manufacturerName
    if (options.series !== undefined) baseRecord.series = options.series
    if (options.seriesName !== undefined) baseRecord.seriesName = options.seriesName
    if (options.packageCode !== undefined) baseRecord.packageCode = options.packageCode
    if (options.lifecycleStatus !== undefined) baseRecord.lifecycleStatus = options.lifecycleStatus
    if (options.specsSummary !== undefined) baseRecord.specsSummary = options.specsSummary
    if (options.displayFields !== undefined) baseRecord.displayFields = options.displayFields
    if (options.physical !== undefined) baseRecord.physical = options.physical
    if (options.specs !== undefined) baseRecord.specs = options.specs
  }

  const item: LocalCatalogItem = {
    partKey,
    packageId,
    version,
    archiveSha256,
    usage,
    origin,
    record: baseRecord as LocalCatalogRecord
  }

  if (status !== 'verified') {
    return { item, detail: { ...item, documents: [] } }
  }

  const docId = options.docId ?? `doc-${options.schemaKey}-${mfr}`
  const docSha256 = options.docSha256 ?? 'b'.repeat(64)
  const coveredFields = collectCoveredFields(options.physical, options.specs, options.extraCoveredFields)
  const detail: LocalCatalogDetail = {
    ...item,
    documents: [
      {
        id: docId,
        mfr,
        docType: 'datasheet',
        title: options.docTitle ?? `Synthetic ${options.schemaKey} specification`,
        fileSha256: docSha256
      }
    ],
    record: {
      ...item.record,
      verification: {
        verifiedAt: options.verifiedAt ?? '2026-12-19T00:00:00Z',
        verifiedBy: options.verifiedBy ?? 'synthetic-reviewer'
      },
      evidence: [
        {
          docId,
          pageNo: options.pageNo ?? 1,
          locatorText: options.locatorText ?? 'Synthetic parameter table',
          coveredFields,
          needsRecheck: false
        }
      ]
    }
  }
  return { item, detail }
}

export function syntheticCatalogSnapshot(
  pairs: readonly { item: LocalCatalogItem; detail: LocalCatalogDetail }[],
  options: {
    generation?: number
    snapshotKey?: string
    sourceId?: string
    generatedAt?: string
  } = {}
): {
  snapshot: LocalCatalogSnapshot
  detailsByKey: ReadonlyMap<string, LocalCatalogDetail>
  call: typeof invoke
  leases: { held: string[]; released: string[] }
} {
  const generation = options.generation ?? 1
  const parts = pairs.map((p) => p.item)
  const counts = { verified: 0, draft: 0, tombstone: 0 }
  const mountMap = new Map<string, LocalCatalogMount>()
  for (const part of parts) {
    counts[part.record.status] += 1
    const existing = mountMap.get(part.packageId)
    if (existing) {
      mountMap.set(part.packageId, { ...existing, partCount: existing.partCount + 1 })
    } else {
      mountMap.set(part.packageId, {
        packageId: part.packageId,
        version: part.version,
        archiveSha256: part.archiveSha256,
        sourceId: options.sourceId ?? `external:${part.packageId}`,
        usage: part.usage,
        enabled: true,
        priority: mountMap.size,
        generatedAt: options.generatedAt ?? '2026-12-19T00:00:00Z',
        partCount: 1,
        origin: part.origin
      })
    }
  }
  const summary: LocalCatalogSummary = {
    protocolVersion: 'derate.catalog/1.0',
    generation,
    snapshotKey: options.snapshotKey ?? `synthetic-gen-${generation}`,
    mounts: [...mountMap.values()],
    history: [],
    counts, projectionBytes: nativeProjectionBytes(parts)
  }
  const snapshot: LocalCatalogSnapshot = {
    summary,
    parts,
    blockedKeys: parts.filter((p) => p.record.status === 'tombstone').map((p) => p.partKey)
  }
  const detailsByKey = new Map(pairs.map((p) => [p.item.partKey, p.detail]))
  const leases = { held: [] as string[], released: [] as string[] }
  let seq = 0
  const call = (async (command: string, payload?: Record<string, unknown>) => {
    if (command === 'catalog_local_summary') return summary
    if (command === 'catalog_local_parts') {
      const offset = Number(payload?.offset ?? 0)
      const limit = Number(payload?.limit ?? 200)
      if (payload?.expectedGeneration !== generation) throw new Error('stale-generation')
      return {
        generation,
        total: parts.length,
        offset,
        parts: parts.slice(offset, offset + limit),
        projectionBytes: nativeProjectionBytes(parts.slice(offset, offset + limit))
      }
    }
    if (command === 'catalog_local_part') {
      const detail = detailsByKey.get(String(payload?.partKey ?? ''))
      if (!detail) throw new Error('catalog-local-not-found')
      return detail
    }
    if (command === 'catalog_local_hold') {
      if (payload?.expectedGeneration !== generation) throw new Error('stale-generation')
      const token = `lease-${generation}-${++seq}`
      leases.held.push(token)
      return token
    }
    if (command === 'catalog_local_release') {
      leases.released.push(String(payload?.token ?? ''))
      return null
    }
    throw new Error(`unexpected-command:${command}`)
  }) as typeof invoke
  return { snapshot, detailsByKey, call, leases }
}

/** Independent 14-item draft resistor cohort (Catalog 1.0). */
export function syntheticDraftResistorCohort() {
  const specs: Array<[string, string, number, number, number]> = [
    ['SYN-DRAFT-R-01', 'EIA-0402', 0, 5, 0.0625],
    ['SYN-DRAFT-R-02', 'EIA-0402', 10, 1, 0.0625],
    ['SYN-DRAFT-R-03', 'EIA-0402', 100, 1, 0.0625],
    ['SYN-DRAFT-R-04', 'EIA-0402', 1000, 1, 0.0625],
    ['SYN-DRAFT-R-05', 'EIA-0402', 5100, 5, 0.0625],
    ['SYN-DRAFT-R-06', 'EIA-0402', 10000, 1, 0.0625],
    ['SYN-DRAFT-R-07', 'EIA-0603', 47, 1, 0.1],
    ['SYN-DRAFT-R-08', 'EIA-0603', 100, 1, 0.1],
    ['SYN-DRAFT-R-09', 'EIA-0603', 470, 1, 0.1],
    ['SYN-DRAFT-R-10', 'EIA-0603', 2200, 1, 0.1],
    ['SYN-DRAFT-R-11', 'EIA-0603', 10000, 1, 0.1],
    ['SYN-DRAFT-R-12', 'EIA-0603', 47000, 1, 0.1],
    ['SYN-DRAFT-R-13', 'EIA-0805', 100000, 1, 0.125],
    ['SYN-DRAFT-R-14', 'EIA-0805', 1000000, 5, 0.125]
  ]
  return specs.map(([mpn, packageCode, resistanceOhm, tolerancePercent, ratedPowerW]) =>
    syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm（鼎声微电）',
      mpn,
      schemaKey: 'resistor',
      status: 'draft',
      series: 'gr',
      seriesName: 'GR',
      packageCode,
      packageId: 'synthetic-draft-resistors',
      version: '2026.12.19',
      archiveSha256: 'c'.repeat(64),
      specs: { resistanceOhm, tolerancePercent, ratedPowerW }
    })
  )
}

/** Independent 11-item verified resistor cohort (Catalog 1.0), including 0.0625W EIA-0402 and GR0603F100RT5G00. */
export function syntheticVerifiedResistorCohort() {
  const specs: Array<[string, string, number, number, number]> = [
    ['SYN-VER-R-01', 'EIA-0402', 0, 5, 0.0625],
    ['SYN-VER-R-02', 'EIA-0402', 100, 1, 0.0625],
    ['SYN-VER-R-03', 'EIA-0402', 5100, 5, 0.0625],
    ['SYN-VER-R-04', 'EIA-0402', 10000, 1, 0.0625],
    ['SYN-VER-R-05', 'EIA-0603', 10, 1, 0.1],
    ['SYN-VER-R-06', 'EIA-0603', 47, 1, 0.1],
    ['GR0603F100RT5G00', 'EIA-0603', 100, 1, 0.1],
    ['SYN-VER-R-08', 'EIA-0603', 1000, 1, 0.1],
    ['SYN-VER-R-09', 'EIA-0603', 10000, 1, 0.1],
    ['SYN-VER-R-10', 'EIA-0805', 47000, 1, 0.125],
    ['SYN-VER-R-11', 'EIA-0805', 100000, 1, 0.125]
  ]
  return specs.map(([mpn, packageCode, resistanceOhm, tolerancePercent, ratedPowerW], index) =>
    syntheticCatalogPair({
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm(鼎声微电)',
      mpn,
      schemaKey: 'resistor',
      status: 'verified',
      series: 'gr',
      seriesName: 'GR',
      packageCode,
      packageId: 'synthetic-verified-resistors',
      version: '2026.12.19',
      archiveSha256: 'd'.repeat(64),
      docId: 'syn-gr-datasheet-v1',
      docSha256: 'e'.repeat(64),
      pageNo: index + 1,
      locatorText: `Synthetic Table Row ${index + 1}`,
      specs: { resistanceOhm, tolerancePercent, ratedPowerW }
    })
  )
}

const FULL_PHYSICAL: Record<string, unknown> = {
  lengthMm: 1.6,
  widthMm: 0.8,
  heightMm: 0.45,
  pitchMm: 0.5,
  pinCount: 2,
  operatingMinC: -55,
  operatingMaxC: 155,
  operatingTemperatureReference: 'ambient'
}

/** Complementary 7-category draft/verified pairs covering all 51 registered parameter paths plus dynamic customParams. */
export function syntheticSevenCategoryPairs(): Record<
  CatalogSchemaKey,
  { draft: { item: LocalCatalogItem; detail: LocalCatalogDetail }; verified: { item: LocalCatalogItem; detail: LocalCatalogDetail } }
> {
  const definitions: Record<
    CatalogSchemaKey,
    { mfr: string; manufacturerName: string; packageCode: string; specsSummary: string; specs: Record<string, unknown>; physical: Record<string, unknown> }
  > = {
    resistor: {
      mfr: 'giantohm',
      manufacturerName: 'GiantOhm（鼎声微电）',
      packageCode: 'EIA-0603',
      specsSummary: '0603 0Ω ±1% 0.1W 100ppm/℃',
      physical: { ...FULL_PHYSICAL },
      specs: {
        resistanceOhm: 0,
        tolerancePercent: 1,
        ratedPowerW: 0.1,
        tcrPpmPerC: 100,
        customParams: [{ key: 'pulse_rating_10us', label: '脉冲额定', value: '3.5 W' }]
      }
    },
    mlcc: {
      mfr: 'cctc',
      manufacturerName: 'CCTC (三环)',
      packageCode: 'EIA-0603',
      specsSummary: '0603 100nF 50V ±10% X7R',
      physical: { ...FULL_PHYSICAL, heightMm: 0.8, operatingMaxC: 125 },
      specs: {
        capacitanceF: 1e-7,
        ratedVoltageV: 50,
        tolerancePercent: 10,
        dielectric: 'X7R'
      }
    },
    inductor: {
      mfr: 'scientic',
      manufacturerName: 'Scientic',
      packageCode: '2012',
      specsSummary: '2012 1uH 0.12Ω 1.5A Isat 2.1A',
      physical: { ...FULL_PHYSICAL, lengthMm: 2.0, widthMm: 1.25, heightMm: 1.0, operatingTemperatureReference: 'case' },
      specs: {
        inductanceH: 1e-6,
        dcrOhm: 0.12,
        ratedCurrentA: 1.5,
        saturationCurrentA: 2.1
      }
    },
    mcu: {
      mfr: 'synthetic-ic',
      manufacturerName: 'Synthetic Semi',
      packageCode: 'LQFP48',
      specsSummary: 'LQFP48 Cortex-M4F 256KB Flash 72MHz',
      physical: { ...FULL_PHYSICAL, lengthMm: 7, widthMm: 7, heightMm: 1.4, pitchMm: 0.5, pinCount: 48, operatingTemperatureReference: 'junction' },
      specs: {
        coreArchitecture: 'Cortex-M4F',
        flashBytes: 262144,
        sramBytes: 65536,
        maxFrequencyHz: 72000000,
        supplyVoltageV: 3.3,
        gpioCount: 37,
        supplyVoltageMinV: 2.0,
        supplyVoltageMaxV: 3.6,
        adcCount: 2,
        adcChannels: 16,
        adcResolutionBits: 12,
        customParams: [{ key: 'fixture_note', label: '样例标记', value: '合成只读 IC' }]
      }
    },
    dcdc: {
      mfr: 'synthetic-ic',
      manufacturerName: 'Synthetic Semi',
      packageCode: 'SOT-23-6',
      specsSummary: 'SOT-23-6 Buck 4.5-24V 2A',
      physical: { ...FULL_PHYSICAL, lengthMm: 2.9, widthMm: 1.6, heightMm: 1.1, pitchMm: 0.95, pinCount: 6, operatingTemperatureReference: 'junction' },
      specs: {
        inputVoltageMinV: 4.5,
        inputVoltageMaxV: 24,
        outputVoltageV: 3.3,
        outputVoltageMinV: 0.8,
        outputVoltageMaxV: 12,
        outputCurrentMaxA: 2,
        outputCurrentTypA: 1.5,
        outputMode: 'adjustable',
        testInputVoltageV: 12,
        testOutputVoltageV: 3.3,
        testTemperatureC: 25,
        topology: 'buck'
      }
    },
    ldo: {
      mfr: 'synthetic-ic',
      manufacturerName: 'Synthetic Semi',
      packageCode: 'SOT-23-5',
      specsSummary: 'SOT-23-5 LDO 3.3V 300mA',
      physical: { ...FULL_PHYSICAL, lengthMm: 2.9, widthMm: 1.6, heightMm: 1.1, pitchMm: 0.95, pinCount: 5, operatingTemperatureReference: 'junction' },
      specs: {
        inputVoltageMinV: 2.5,
        inputVoltageMaxV: 5.5,
        outputVoltageV: 3.3,
        outputVoltageMinV: 3.234,
        outputVoltageMaxV: 3.366,
        outputCurrentMaxA: 0.3,
        outputCurrentTypA: 0.25,
        outputMode: 'fixed',
        testInputVoltageV: 4.3,
        testOutputVoltageV: 3.3,
        testTemperatureC: 25,
        dropoutTypV: 0.18,
        dropoutTestCurrentA: 0.3,
        dropoutTestOutputVoltageV: 3.3,
        dropoutTestTemperatureC: 25
      }
    },
    charger: {
      mfr: 'synthetic-ic',
      manufacturerName: 'Synthetic Semi',
      packageCode: 'QFN-16',
      specsSummary: 'QFN-16 1S Li-Ion 1A 4.2V Charger',
      physical: { ...FULL_PHYSICAL, lengthMm: 3, widthMm: 3, heightMm: 0.75, pitchMm: 0.5, pinCount: 16, operatingTemperatureReference: 'junction' },
      specs: {
        batteryChemistry: 'li_ion',
        cellCount: 1,
        chargeCurrentMaxA: 1.0,
        terminationVoltageV: 4.2,
        powerPath: 'present'
      }
    }
  }

  const result = {} as Record<
    CatalogSchemaKey,
    { draft: { item: LocalCatalogItem; detail: LocalCatalogDetail }; verified: { item: LocalCatalogItem; detail: LocalCatalogDetail } }
  >
  for (const [schemaKey, def] of Object.entries(definitions) as Array<[CatalogSchemaKey, (typeof definitions)[CatalogSchemaKey]]>) {
    const tag = schemaKey.toUpperCase()
    result[schemaKey] = {
      draft: syntheticCatalogPair({
        mfr: def.mfr,
        manufacturerName: def.manufacturerName,
        mpn: `SYN-SEVEN-${tag}-DRAFT`,
        schemaKey,
        status: 'draft',
        packageCode: def.packageCode,
        specsSummary: def.specsSummary,
        physical: def.physical,
        specs: def.specs,
        packageId: 'synthetic-seven-categories',
        archiveSha256: 'f'.repeat(64)
      }),
      verified: syntheticCatalogPair({
        mfr: def.mfr,
        manufacturerName: def.manufacturerName,
        mpn: `SYN-SEVEN-${tag}-VER`,
        schemaKey,
        status: 'verified',
        packageCode: def.packageCode,
        specsSummary: def.specsSummary,
        physical: def.physical,
        specs: def.specs,
        packageId: 'synthetic-seven-categories',
        archiveSha256: 'f'.repeat(64),
        docId: `doc-seven-${schemaKey}`,
        docSha256: '9'.repeat(64)
      })
    }
  }
  return result
}
