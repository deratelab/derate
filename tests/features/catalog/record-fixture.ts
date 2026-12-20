import type { BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import type {
  CatalogSchemaKey,
  LocalCatalogDetail,
  LocalCatalogItem,
  LocalCatalogOrigin,
  LocalCatalogSummary,
  LocalCatalogUsage
} from '@/features/catalog-records/local-catalog'
import { projectLocalCatalog, type LocalCatalogProjection } from '@/features/catalog-records/local-catalog-projection'
import {
  syntheticCatalogPair,
  syntheticCatalogSnapshot,
  syntheticSevenCategoryPairs,
  type SyntheticCatalogRecordOptions
} from './native-fixture'

export type CatalogPair = {
  item: LocalCatalogItem
  detail: LocalCatalogDetail
}

export function catalogPairFixture(
  category: CatalogSchemaKey,
  index = 0,
  overrides: Partial<SyntheticCatalogRecordOptions> = {}
): CatalogPair {
  const base = syntheticSevenCategoryPairs()[category].verified.detail.record
  const mfr =
    category === 'resistor'
      ? 'giantohm'
      : category === 'mlcc'
        ? 'cctc'
        : category === 'inductor'
          ? 'scientic'
          : 'synthetic-ic'
  const manufacturerName =
    category === 'resistor'
      ? 'giantohm'
      : category === 'mlcc'
        ? 'CCTC'
        : category === 'inductor'
          ? 'Scientic'
          : 'Synthetic Semi'
  const series = category === 'resistor' ? 'gr' : category === 'mlcc' ? 'tcc' : category === 'inductor' ? 'skfb' : 'syn'
  const seriesName = category === 'resistor' ? 'GR' : category === 'mlcc' ? 'TCC' : category === 'inductor' ? 'SKFB' : 'SYN'
  const physical: Record<string, unknown> = {
    lengthMm: 1.6,
    widthMm: 0.8,
    heightMm: 0.45,
    operatingMinC: -55,
    operatingMaxC: category === 'mlcc' ? 85 : 155,
    operatingTemperatureReference: index === 1 && category === 'mlcc' ? 'junction' : 'ambient'
  }
  let mpn = String(base.mpn)
  let specs = structuredClone((base.specs ?? {}) as Record<string, unknown>)
  if (category === 'resistor') {
    mpn = index === 1 ? 'GR0603F0R00T5G00' : 'GR0603F1000T5G00' + (index > 1 ? index : '')
    specs = {
      resistanceOhm: index === 1 ? 0 : 100,
      tolerancePercent: 1,
      ratedPowerW: 0.1,
      tcrPpmPerC: 100
    }
  } else if (category === 'mlcc') {
    mpn =
      index === 2
        ? 'TCC' + 'X'.repeat(252)
        : index === 1
          ? 'TCC0603X7R104K500CT'
          : 'TCC0603X5R226M100CT'
    specs = {
      capacitanceF: index === 1 ? 1e-7 : 22e-6,
      tolerancePercent: index === 1 ? 10 : 20,
      ratedVoltageV: index === 1 ? 50 : 10,
      dielectric: index === 1 ? 'X7R' : 'X5R'
    }
  } else if (category === 'inductor') {
    mpn = index > 0 ? `SKFB201210PL1R0MH0${index}` : 'SKFB201210PL1R0MH01'
  }

  return syntheticCatalogPair({
    mfr,
    manufacturerName,
    mpn,
    schemaKey: category,
    status: 'verified',
    series,
    seriesName,
    packageCode: '0603',
    lifecycleStatus: index === 1 && category === 'mlcc' ? 'nrnd' : 'active',
    specsSummary: category === 'resistor' ? '100 Ω ±1% 0603 1/10W' : '规范单位测试记录',
    physical,
    specs,
    packageId: 'release-fixture',
    version: 'release-fixture',
    archiveSha256: 'd'.repeat(64),
    origin: 'external' as LocalCatalogOrigin,
    usage: 'selection' as LocalCatalogUsage,
    docId: `doc-${category}-${index}`,
    docSha256: 'e'.repeat(64),
    ...overrides
  })
}

export function catalogFactFixture(
  category: CatalogSchemaKey,
  index = 0,
  options: {
    generation?: number
    hydrated?: boolean
    overrides?: Partial<SyntheticCatalogRecordOptions>
  } = {}
): { fact: BusinessFact; pair: CatalogPair; projection: LocalCatalogProjection } {
  const pair = catalogPairFixture(category, index, options.overrides)
  const generation = options.generation ?? 1
  const { snapshot } = syntheticCatalogSnapshot([pair], { generation })
  const projection = projectLocalCatalog(snapshot)
  const baseFact = projection.facts[0]
  const fact: BusinessFact =
    options.hydrated === false
      ? baseFact
      : { ...baseFact, evidence: { ...baseFact.evidence, catalogDetail: pair.detail } }
  return { fact, pair, projection }
}

export function catalogFactsFromPairs(
  pairs: readonly CatalogPair[],
  options: { generation?: number; hydrated?: boolean } = {}
): {
  facts: readonly BusinessFact[]
  projection: LocalCatalogProjection
  summary: LocalCatalogSummary
  detailsByKey: ReadonlyMap<string, LocalCatalogDetail>
} {
  const generation = options.generation ?? 1
  const { snapshot, detailsByKey } = syntheticCatalogSnapshot(pairs, { generation })
  const projection = projectLocalCatalog(snapshot)
  const facts =
    options.hydrated === false
      ? projection.facts
      : projection.facts.map((fact) => {
          const item = fact.evidence.localCatalogItem as LocalCatalogItem
          const detail = detailsByKey.get(item.partKey)
          return detail ? { ...fact, evidence: { ...fact.evidence, catalogDetail: detail } } : fact
        })
  return { facts, projection, summary: snapshot.summary, detailsByKey }
}

export function localSummaryFixture(
  pairs: readonly CatalogPair[] = [catalogPairFixture('resistor')],
  generation = 1
): LocalCatalogSummary {
  return syntheticCatalogSnapshot(pairs, { generation }).snapshot.summary
}
