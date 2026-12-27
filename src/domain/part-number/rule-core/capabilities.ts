import { resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import type { PartDatabaseEntry, ParsedPart } from '@/domain/part-number/types'
import type { RuleCapability, RuleModule } from '@/domain/part-number/rule-core/types'

import { ruleDescriptions, cctcDielectrics } from './descriptions'

const ruleInventory = Object.entries(ruleDescriptions).map(([ruleId, description]) => ({
  ruleId,
  ...description
}))

type EncoderMetadata = { series: string; dielectrics: readonly string[] }
const noDielectrics = Object.freeze([])
const materialEncoders: Readonly<Record<string, EncoderMetadata>> = {
  'dingsheng-gr': { series: 'GR', dielectrics: noDielectrics },
  'dingsheng-ag': { series: 'AG', dielectrics: noDielectrics },
  'cctc-mlcc': {
    series: 'TCC',
    dielectrics: cctcDielectrics
  }
}

function capabilities(
  encoderFor: (id: string) => EncoderMetadata | undefined
): readonly RuleCapability[] {
  return Object.freeze(
    ruleInventory.map((asset): RuleCapability => {
      const encoder = encoderFor(asset.ruleId)
      return Object.freeze({
        ruleId: asset.ruleId,
        category: asset.category,
        manufacturerId: resolveManufacturerId(asset.manufacturer, asset.category),
        manufacturerLabel: asset.manufacturer,
        seriesCode: encoder?.series ?? asset.series,
        decode: 'supported',
        encode: encoder ? 'supported' : 'unsupported',
        specificationMatch: encoder ? 'encoded-and-decoded-fields' : 'decoded-fields-only',
        bomMatch: encoder ? 'encoded-and-decoded-fields' : 'decoded-fields-only',
        catalogVerification: asset.category === 'inductor' ? 'opaque-only' : 'signed-fact-required',
        limitations: Object.freeze(
          encoder
            ? ['仅既有编码和联合矩阵范围；未知能力不补造', '规则不证明 SKU 存在或可信事实']
            : [
                '仅已支持完整 PN 的解码字段可按原请求比较',
                '不枚举系列、不生成替代项；缺失能力保留未知',
                '规则不证明 SKU 存在或可信事实'
              ]
        ),
        dielectrics: encoder?.dielectrics ?? noDielectrics
      })
    })
  )
}

export const materialRuleCapabilities = /* @__PURE__ */ capabilities((id) => materialEncoders[id])

export function capabilitiesForRules(rules: readonly RuleModule[]): readonly RuleCapability[] {
  return capabilities((id) => {
    const encoder = rules.find((rule) => rule.decoderRuleId === id)
    return encoder
      ? {
          series: encoder.identity.seriesCode,
          dielectrics: encoder.preferenceDielectrics ?? noDielectrics
        }
      : undefined
  })
}

export type GiantohmResistorSeries = 'GR' | 'AG'

const GIANTOHM_RESISTOR_SERIES_BY_CODE = new Map<string, GiantohmResistorSeries>([
  ['GR', 'GR'],
  ['AG', 'AG']
])

const GIANTOHM_RULE_SERIES_LABELS = new Map<string, GiantohmResistorSeries>(
  ruleInventory
    .filter((asset) => asset.ruleId === 'dingsheng-gr' || asset.ruleId === 'dingsheng-ag')
    .map((asset) => [
      asset.series.trim().toUpperCase(),
      asset.ruleId === 'dingsheng-ag' ? 'AG' : 'GR'
    ])
)

function parseGiantohmSeriesText(seriesText: string): GiantohmResistorSeries | null {
  const normalized = seriesText.trim().toUpperCase()
  if (!normalized) return null
  const exact =
    GIANTOHM_RESISTOR_SERIES_BY_CODE.get(normalized) ?? GIANTOHM_RULE_SERIES_LABELS.get(normalized)
  if (exact) return exact
  if (normalized.startsWith('GR ')) return 'GR'
  if (normalized.startsWith('AG ')) return 'AG'
  return null
}

/**
 * Confirm GiantOhm resistor GR/AG series strictly from explicit manufacturer and series evidence.
 * Never guesses from part-number prefixes, display-name substrings, or non-GiantOhm records.
 */
export function resolveGiantohmResistorSeries(
  entry: PartDatabaseEntry
): GiantohmResistorSeries | null {
  if (entry.category !== 'resistor') return null
  if (entry.localCatalog) {
    if (entry.localCatalog.manufacturerConflict) return null
    if (entry.localCatalog.manufacturerSlug !== 'giantohm') return null
    const canonical = entry.localCatalog.series?.trim().toUpperCase() ?? ''
    return GIANTOHM_RESISTOR_SERIES_BY_CODE.get(canonical) ?? null
  }
  const manufacturerId =
    entry.catalogPreferenceId ?? resolveManufacturerId(entry.manufacturer, 'resistor')
  if (manufacturerId !== 'giantohm') return null
  return parseGiantohmSeriesText(entry.series)
}

/** Confirm GiantOhm AG series for a parsed part without inferring certification from substrings. */
export function isGiantohmAgParsedPart(parsed: ParsedPart): boolean {
  if (parsed.category !== 'resistor') return false
  if (resolveManufacturerId(parsed.manufacturer, 'resistor') !== 'giantohm') return false
  return parseGiantohmSeriesText(parsed.series) === 'AG'
}
