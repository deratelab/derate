import { equal } from '@/shared/immutable'
import {
  normalizeDielectricKey,
  resolveManufacturerId,
  type PartCategory,
  type PartDatabaseEntry
} from '@/domain/part-number'

export type AutoRecommendationMode = 'all' | 'selected'
export interface AutoRecommendationManufacturerConfig {
  mode: AutoRecommendationMode
  seriesKeys: string[]
  /** MLCC only; each selected series has its own normalized dielectric choices. */
  seriesDielectricKeys: Record<string, string[]>
}
export type AutoRecommendationConfig = Record<
  PartCategory,
  Record<string, AutoRecommendationManufacturerConfig>
>
export interface AutoRecommendationSnapshotManufacturerConfig {
  readonly mode: AutoRecommendationMode
  readonly seriesKeys: readonly string[]
  readonly seriesDielectricKeys: Readonly<Record<string, readonly string[]>>
}
export interface AutoRecommendationSnapshot {
  readonly revision: number
  readonly config: Readonly<
    Record<PartCategory, Readonly<Record<string, AutoRecommendationSnapshotManufacturerConfig>>>
  >
}
export interface AutoRecommendationNamespace {
  kind: 'bundled' | 'rules'
}
export interface AutoRecommendationIdentity {
  category: PartCategory
  manufacturerKey: string | null
  manufacturerLabel: string
  seriesKey: string | null
  seriesLabel: string
  dielectricKey: string | null
  dielectricLabel: string
  /** Composite identity retained for row snapshots and diagnostics. */
  key: string | null
  label: string
}
export type AutoRecommendationDecision =
  | { allowed: true; reason: 'included'; key: string }
  | { allowed: false; reason: 'not-selected' | 'identity-unknown'; key: string | null }

export const AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY = 'tool-auto-recommendation-preferences:v3'

export function defaultAutoRecommendationConfig(): AutoRecommendationConfig {
  return {
    resistor: {},
    mlcc: {},
    inductor: {},
    mcu: {},
    dcdc: {},
    ldo: {},
    charger: {}
  }
}

export function defaultAutoRecommendationManufacturerConfig(): AutoRecommendationManufacturerConfig {
  return { mode: 'all', seriesKeys: [], seriesDielectricKeys: {} }
}

const pack = (parts: readonly string[]): string => JSON.stringify(parts)

export type AutoRecommendationSource = 'catalog' | 'rules' | 'bundled'

/** Parse the source independently from textual key canonicalization. The
 * scope of a valid rule/bundled key is known even if it uses JSON whitespace;
 * a noncanonical Catalog key cannot be safely joined to nested series IDs. */
export function parseAutoRecommendationManufacturerKey(
  category: PartCategory,
  key: string
): { source: AutoRecommendationSource; id: string; canonical: boolean } | null {
  let value: unknown
  try {
    value = JSON.parse(key)
  } catch {
    return null
  }
  if (!Array.isArray(value) || value.length !== 3 || value[0] !== category) return null
  const [, source, id] = value
  if (
    (source !== 'catalog' && source !== 'rules' && source !== 'bundled') ||
    typeof id !== 'string' ||
    !id.trim()
  )
    return null
  return { source, id, canonical: pack([category, source, id]) === key }
}

const compareKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function unknownIdentity(category: PartCategory, label: string): AutoRecommendationIdentity {
  return {
    category,
    manufacturerKey: null,
    manufacturerLabel: label,
    seriesKey: null,
    seriesLabel: '系列未知',
    dielectricKey: null,
    dielectricLabel: '介质未知',
    key: null,
    label
  }
}

export function autoRecommendationIdentityForEntry(
  entry: PartDatabaseEntry,
  namespace?: AutoRecommendationNamespace
): AutoRecommendationIdentity {
  if (entry.localCatalog) {
    const local = entry.localCatalog
    const manufacturerKey = pack([entry.category, 'catalog', local.manufacturerSlug])
    // Keep custom series choices source-scoped without adding an alias to the stored numeric keys.
    const seriesKey =
      local.series === null
        ? pack([manufacturerKey, '$unmarked-series'])
        : pack([manufacturerKey, local.sourceId, local.series])
    const normalized =
      entry.category === 'mlcc' ? normalizeDielectricKey(entry.specs.dielectric ?? '') : ''
    return {
      category: entry.category,
      manufacturerKey,
      manufacturerLabel: entry.manufacturer,
      seriesKey,
      seriesLabel: local.seriesName ?? local.series ?? '系列未提供',
      dielectricKey: normalized || null,
      dielectricLabel: normalized || '介质未知',
      key: pack([manufacturerKey, seriesKey, normalized]),
      label: [entry.manufacturer, local.seriesName ?? local.series ?? '系列未提供', normalized]
        .filter(Boolean)
        .join(' / ')
    }
  }
  const manufacturerId = resolveManufacturerId(entry.manufacturer, entry.category)
  const seriesId = entry.series
  if (!manufacturerId) return unknownIdentity(entry.category, '厂家身份未知')

  const scope = [namespace?.kind === 'rules' ? 'rules' : 'bundled']
  const manufacturerKey = pack([entry.category, ...scope, manufacturerId])
  const seriesKey = seriesId ? pack([manufacturerKey, seriesId]) : null
  const dielectric = entry.category === 'mlcc' ? entry.specs.dielectric : undefined
  const normalizedDielectric = dielectric ? normalizeDielectricKey(dielectric) : ''
  const seriesLabel = seriesId || '系列未知'
  const manufacturerLabel = entry.manufacturer
  const dielectricLabel = normalizedDielectric || '介质未知'
  const key =
    seriesKey && (entry.category !== 'mlcc' || normalizedDielectric)
      ? pack([
          manufacturerKey,
          seriesId!,
          ...(entry.category === 'mlcc' ? [normalizedDielectric] : [])
        ])
      : null
  return {
    category: entry.category,
    manufacturerKey,
    manufacturerLabel,
    seriesKey,
    seriesLabel,
    dielectricKey: normalizedDielectric || null,
    dielectricLabel,
    key,
    label:
      entry.category === 'mlcc'
        ? `${manufacturerLabel} · ${seriesLabel} · ${dielectricLabel}`
        : `${manufacturerLabel} · ${seriesLabel}`
  }
}

export function decideAutoRecommendation(
  identity: AutoRecommendationIdentity,
  snapshot: AutoRecommendationSnapshot
): AutoRecommendationDecision {
  const config = identity.manufacturerKey
    ? snapshot.config[identity.category][identity.manufacturerKey]
    : undefined
  // Only unresolved historical restrictions guard the Catalog category.
  // Current rule/bundled choices belong to independent sources and never
  // constrain a Catalog manufacturer, including the same manufacturer.
  if (
    identity.manufacturerKey &&
    parseAutoRecommendationManufacturerKey(identity.category, identity.manufacturerKey)?.source ===
      'catalog' &&
    Object.entries(snapshot.config[identity.category]).some(([key, value]) => {
      if (value.mode !== 'selected') return false
      const parsed = parseAutoRecommendationManufacturerKey(identity.category, key)
      return parsed === null || (parsed.source === 'catalog' && !parsed.canonical)
    })
  )
    return { allowed: false, reason: 'identity-unknown', key: identity.key }
  if (!config || config.mode === 'all')
    return { allowed: true, reason: 'included', key: identity.key ?? '' }
  if (!identity.seriesKey || (identity.category === 'mlcc' && !identity.dielectricKey)) {
    return { allowed: false, reason: 'identity-unknown', key: null }
  }
  const included =
    config.seriesKeys.includes(identity.seriesKey) &&
    (identity.category !== 'mlcc' ||
      config.seriesDielectricKeys[identity.seriesKey]?.includes(identity.dielectricKey!) === true)
  return included
    ? { allowed: true, reason: 'included', key: identity.key ?? '' }
    : { allowed: false, reason: 'not-selected', key: identity.key }
}

export function canonicalizeAutoRecommendationConfig(
  input: unknown
): AutoRecommendationConfig | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const source = input as Record<string, unknown>
  const config = defaultAutoRecommendationConfig()
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    const value = source[category]
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    const manufacturers = value as Record<string, unknown>
    const canonicalManufacturers: [string, AutoRecommendationManufacturerConfig][] = []
    for (const [manufacturerKey, rawConfig] of Object.entries(manufacturers).sort(([a], [b]) =>
      compareKey(a, b)
    )) {
      if (
        manufacturerKey.length === 0 ||
        manufacturerKey.length > 1024 ||
        typeof rawConfig !== 'object' ||
        rawConfig === null ||
        Array.isArray(rawConfig)
      )
        return null
      const record = rawConfig as Record<string, unknown>
      const seriesKeys = record.seriesKeys
      const validList = (list: unknown): list is string[] =>
        Array.isArray(list) && list.every((key) => typeof key === 'string' && key.length <= 1024)
      if ((record.mode !== 'all' && record.mode !== 'selected') || !validList(seriesKeys))
        return null
      const rawSeriesDielectrics = record.seriesDielectricKeys
      if (
        typeof rawSeriesDielectrics !== 'object' ||
        rawSeriesDielectrics === null ||
        Array.isArray(rawSeriesDielectrics)
      )
        return null
      const dielectrics: [string, string[]][] = []
      for (const [seriesKey, values] of Object.entries(
        rawSeriesDielectrics as Record<string, unknown>
      ).sort(([a], [b]) => compareKey(a, b))) {
        if (seriesKey.length === 0 || seriesKey.length > 1024 || !validList(values)) return null
        if (category === 'mlcc' && values.length)
          dielectrics.push([seriesKey, [...new Set(values)].sort()])
      }
      const series = [...new Set(seriesKeys)].sort()
      // Empty default is implicit. Nonempty hidden/history selections are kept
      // even in all mode, and a selected-empty entry remains restrictive.
      if (record.mode === 'all' && series.length === 0 && dielectrics.length === 0) continue
      canonicalManufacturers.push([
        manufacturerKey,
        {
          mode: record.mode,
          seriesKeys: series,
          seriesDielectricKeys: Object.fromEntries(dielectrics)
        }
      ])
    }
    config[category] = Object.fromEntries(canonicalManufacturers)
  }
  return config
}

/** Shared semantic equivalence for editor, save and storage synchronization. */
export function equivalentAutoRecommendationConfig(left: unknown, right: unknown): boolean {
  const a = canonicalizeAutoRecommendationConfig(left)
  const b = canonicalizeAutoRecommendationConfig(right)
  return a !== null && b !== null && equal(a, b)
}
