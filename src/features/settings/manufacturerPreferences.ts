import {
  manufacturerLabel,
  resolveManufacturerId,
  type ManufacturerId,
  type PartCategory,
  type PartDatabaseEntry,
  type RuleCapability
} from '@/domain/part-number'
import {
  autoRecommendationIdentityForEntry,
  parseAutoRecommendationManufacturerKey,
  type AutoRecommendationSource,
  type AutoRecommendationNamespace
} from '@/features/materials/part-number/auto-recommendation-preferences'

export interface ManufacturerPreferenceDielectric {
  key: string
  label: string
}

export interface ManufacturerPreferenceSeries {
  key: string
  label: string
  dielectrics: ManufacturerPreferenceDielectric[]
}

export interface ManufacturerPreferenceOption {
  category: PartCategory
  manufacturerId: ManufacturerId
  manufacturerKey: string
  label: string
  sourceKind: AutoRecommendationSource
  series: ManufacturerPreferenceSeries[]
}

export interface ManufacturerPreferenceTarget {
  category: PartCategory
  manufacturerId: ManufacturerId
  label: string
  options: ManufacturerPreferenceOption[]
}

const TARGETS: Readonly<Record<PartCategory, readonly { id: ManufacturerId; label: string }[]>> = {
  mcu: [],
  dcdc: [],
  ldo: [],
  charger: [],
  resistor: [{ id: 'giantohm', label: manufacturerLabel('giantohm') }],
  mlcc: [{ id: 'cctc', label: 'CCTC（三环）' }],
  inductor: [{ id: 'scientic', label: 'Scientic（三体微）' }]
}

interface MutableOption {
  category: PartCategory
  manufacturerId: ManufacturerId
  manufacturerKey: string
  label: string
  sourceKind: AutoRecommendationSource
  series: Map<string, { label: string; dielectrics: Map<string, string> }>
}

function localManufacturerId(entry: PartDatabaseEntry): ManufacturerId | null {
  if (entry.localCatalog) {
    const mapped = entry.catalogPreferenceId
    return mapped && TARGETS[entry.category].some((target) => target.id === mapped)
      ? (mapped as ManufacturerId)
      : null
  }
  const resolved = resolveManufacturerId(entry.manufacturer, entry.category)
  return resolved && TARGETS[entry.category].some((target) => target.id === resolved)
    ? resolved
    : null
}

const SOURCE_ORDER: Readonly<Record<AutoRecommendationSource, number>> = {
  catalog: 0,
  bundled: 1,
  rules: 2
}

/**
 * 只从当前 Provider 记录投影首批受支持厂家的可配置系列与系列内介质。
 * Catalog 项必须有 Provider 显式的本地厂家映射和匹配的 source namespace；不读 PN 推断系列。
 */
export function buildManufacturerPreferenceTargets(
  entries: readonly PartDatabaseEntry[],
  namespace: AutoRecommendationNamespace
): Record<PartCategory, ManufacturerPreferenceTarget[]> {
  const grouped = new Map<string, MutableOption>()

  for (const entry of entries) {
    const manufacturerId = localManufacturerId(entry)
    if (!manufacturerId) continue
    const identity = autoRecommendationIdentityForEntry(entry, namespace)
    if (!identity.manufacturerKey || !identity.seriesKey) continue
    const scope = parseAutoRecommendationManufacturerKey(entry.category, identity.manufacturerKey)
    if (!scope) continue
    // Scientic's only supported preference is the series covered by the current SKFB rule.
    if (
      !entry.localCatalog &&
      entry.category === 'inductor' &&
      identity.seriesLabel.trim().toUpperCase() !== 'SKFB'
    )
      continue
    const key = `${entry.category}:${identity.manufacturerKey}`
    let option = grouped.get(key)
    if (!option) {
      option = {
        category: entry.category,
        manufacturerId,
        manufacturerKey: identity.manufacturerKey,
        label: TARGETS[entry.category].find((target) => target.id === manufacturerId)!.label,
        sourceKind: scope.source,
        series: new Map()
      }
      grouped.set(key, option)
    }
    let series = option.series.get(identity.seriesKey)
    if (!series) {
      const label =
        entry.localCatalog?.series === null
          ? '未标注系列'
          : entry.localCatalog
            ? identity.seriesLabel + ' · ' + entry.localCatalog.sourceId
            : identity.seriesLabel
      series = { label, dielectrics: new Map() }
      option.series.set(identity.seriesKey, series)
    }
    if (entry.category === 'mlcc' && identity.dielectricKey) {
      series.dielectrics.set(identity.dielectricKey, identity.dielectricKey)
    }
  }

  const result = {
    resistor: [],
    mlcc: [],
    inductor: [],
    mcu: [],
    dcdc: [],
    ldo: [],
    charger: []
  } as Record<PartCategory, ManufacturerPreferenceTarget[]>
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    for (const target of TARGETS[category]) {
      const options = [...grouped.values()]
        .filter((option) => option.category === category && option.manufacturerId === target.id)
        .map((option) => ({
          category,
          manufacturerId: option.manufacturerId,
          manufacturerKey: option.manufacturerKey,
          label: option.label,
          sourceKind: option.sourceKind,
          series: [...option.series]
            .map(([key, series]) => ({
              key,
              label: series.label,
              dielectrics: [...series.dielectrics]
                .map(([dielectricKey, label]) => ({ key: dielectricKey, label }))
                .sort((a, b) => a.label.localeCompare(b.label))
            }))
            .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
        }))
        .sort((a, b) => SOURCE_ORDER[a.sourceKind] - SOURCE_ORDER[b.sourceKind])
      result[category].push({ category, manufacturerId: target.id, label: target.label, options })
    }
  }
  return result
}

/** Rule options describe supported operations, never fabricated Catalog/SKU records. */
export function addRulePreferenceTargets(
  targets: Record<PartCategory, ManufacturerPreferenceTarget[]>,
  capabilities: readonly RuleCapability[]
): Record<PartCategory, ManufacturerPreferenceTarget[]> {
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    for (const target of targets[category]) {
      const supported = capabilities.filter(
        (capability) =>
          capability.category === category && capability.manufacturerId === target.manufacturerId
      )
      if (!supported.length) continue
      const manufacturerKey = JSON.stringify([category, 'rules', target.manufacturerId])
      target.options.unshift({
        category,
        manufacturerId: target.manufacturerId,
        manufacturerKey,
        label: target.label,
        sourceKind: 'rules',
        series: supported.map((capability) => ({
          key: JSON.stringify([manufacturerKey, capability.seriesCode]),
          label: capability.seriesCode,
          dielectrics: capability.dielectrics.map((key) => ({ key, label: key }))
        }))
      })
    }
  }
  return targets
}
