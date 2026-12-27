import { resolveManufacturerId } from '@/domain/part-number/manufacturer-policy'
import type { PartCategory, PartDatabaseEntry, ParsedPart } from '@/domain/part-number/types'
import type { RuleCapability, RuleModule } from '@/domain/part-number/rule-core/types'

// Static metadata for consumers that do not execute rule code. A contract test
// checks this inventory and the encoder metadata against the actual registry.
const inventory = [
  ['murata-lqh', 'Murata (村田)', 'inductor', 'LQH 绕线功率电感', 1],
  ['murata-lqw', 'Murata (村田)', 'inductor', 'LQW 绕线高频电感', 1],
  ['murata-general-inductor', 'Murata (村田)', 'inductor', '通用料号', 1],
  ['tdk-vls', 'TDK', 'inductor', 'VLS 金属功率电感', 1],
  ['tdk-clf', 'TDK', 'inductor', 'CLF 绕线功率电感', 1],
  ['tdk-spm', 'TDK', 'inductor', 'SPM 大电流功率电感', 1],
  ['wurth-we', 'Würth Elektronik', 'inductor', 'WE 系列功率电感', 1],
  ['sunlord-swpa', 'Sunlord (顺络)', 'inductor', 'SWPA 功率电感', 1],
  ['scientic-skfb', 'Scientic', 'inductor', 'SKFB', 4],
  ['rc-reel-series', 'Yageo (国巨)', 'resistor', 'RC 厚膜 (卷盘 07/13)', 1],
  ['uniohm-std', 'UniOhm (厚声)', 'resistor', '厚膜电阻 (标准料号)', 1],
  ['yageo-rl', 'Yageo (国巨)', 'resistor', 'RL 精密厚膜', 1],
  ['ms-metal-strip', 'UniOhm (厚声)', 'resistor', '金属模压/合金 (Metal Strip)', 1],
  ['uniohm-cs', 'UniOhm (厚声)', 'resistor', 'CS 合金/低阻', 1],
  ['cr-13-series', 'LIZ (丽智电子)', 'resistor', 'CR 贴片电阻', 1],
  ['dingsheng-gr', 'GaintOhm (鼎声)', 'resistor', 'GR 厚膜电阻', 1],
  ['dingsheng-ag', 'GaintOhm (鼎声)', 'resistor', 'AG 车规级厚膜电阻', 1],
  ['yageo-rc', 'Yageo (国巨)', 'resistor', 'RC/AC 厚膜电阻', 1],
  ['uniohm', 'UniOhm (厚声)', 'resistor', '厚膜电阻', 1],
  ['samsung-rc', 'Samsung (三星)', 'resistor', 'RC 厚膜电阻', 1],
  ['vishay-crcw', 'Vishay', 'resistor', 'CRCW 厚膜', 1],
  ['fenghua', 'Fenghua (风华高科)', 'resistor', '厚膜电阻', 2],
  ['ralec', 'Ralec (旺诠)', 'resistor', 'RTT 厚膜', 1],
  ['walsin', 'Walsin (华新科)', 'resistor', 'WR 厚膜', 1],
  ['cctc', 'CCTC (三环)', 'resistor', 'TC 厚膜', 1],
  ['murata-grm', 'Murata (村田)', 'mlcc', 'GRM 通用MLCC', 1],
  ['samsung-cl', 'Samsung (三星)', 'mlcc', 'CL 通用MLCC', 1],
  ['tdk-c', 'TDK', 'mlcc', 'C 通用MLCC', 1],
  ['yageo-cc', 'Yageo (国巨)', 'mlcc', 'CC 通用MLCC', 1],
  ['cctc-mlcc', 'CCTC (三环)', 'mlcc', 'TCC', 5]
] as const satisfies readonly (readonly [string, string, PartCategory, string, number])[]

export const ruleInventory = Object.freeze(
  inventory.map(([ruleId, manufacturer, category, series, patternCount]) =>
    Object.freeze({ ruleId, manufacturer, category, series, patternCount, parse: true as const })
  )
)

type EncoderMetadata = { series: string; dielectrics: readonly string[] }
const noDielectrics = Object.freeze([])
const materialEncoders: Readonly<Record<string, EncoderMetadata>> = {
  'dingsheng-gr': { series: 'GR', dielectrics: noDielectrics },
  'dingsheng-ag': { series: 'AG', dielectrics: noDielectrics },
  'cctc-mlcc': {
    series: 'TCC',
    dielectrics: Object.freeze(['C0G', 'X7R', 'X6T', 'X5R', 'X7S', 'X7T', 'X6S'])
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

export const materialRuleCapabilities = capabilities((id) => materialEncoders[id])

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
