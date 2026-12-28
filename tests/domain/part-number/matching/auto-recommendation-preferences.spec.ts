import { describe, expect, it } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import {
  autoRecommendationIdentityForEntry,
  canonicalizeAutoRecommendationConfig,
  decideAutoRecommendation,
  defaultAutoRecommendationConfig,
  type AutoRecommendationSnapshot
} from '@/features/materials/part-number/auto-recommendation-preferences'

const entry = (overrides: Partial<PartDatabaseEntry> = {}): PartDatabaseEntry => ({
  partNumber: 'X', manufacturer: 'GiantOhm (鼎声)', category: 'resistor', series: 'GR',
  description: '', keywords: [], specs: {}, ...overrides
})

describe('auto recommendation preference identities', () => {
  it('defaults every category to compatible all mode', () => {
    const config = defaultAutoRecommendationConfig()
    const snapshot: AutoRecommendationSnapshot = { revision: 0, config }
    expect(decideAutoRecommendation(autoRecommendationIdentityForEntry(entry({ manufacturer: 'unknown', series: '' })), snapshot))
      .toMatchObject({ allowed: true, reason: 'included' })
  })

  it('selected mode supports multiple identities and explicit empty scope', () => {
    const base = defaultAutoRecommendationConfig()
    const gr = autoRecommendationIdentityForEntry(entry({ series: 'GR' }))
    const ag = autoRecommendationIdentityForEntry(entry({ series: 'AG' }))
    const grAgain = autoRecommendationIdentityForEntry(entry({ series: 'GR', partNumber: 'Y' }))
    const selected = canonicalizeAutoRecommendationConfig({ ...base, resistor: {
      [gr.manufacturerKey!]: { mode: 'selected', seriesKeys: [ag.seriesKey!, gr.seriesKey!, gr.seriesKey!], seriesDielectricKeys: {} }
    } })!
    const snapshot: AutoRecommendationSnapshot = { revision: 4, config: selected }
    expect(decideAutoRecommendation(grAgain, snapshot).allowed).toBe(true)
    expect(decideAutoRecommendation(ag, snapshot).allowed).toBe(true)
    expect(decideAutoRecommendation(autoRecommendationIdentityForEntry(entry({ series: 'X' })), snapshot).allowed).toBe(false)
    const empty = { ...selected, resistor: { [gr.manufacturerKey!]: { mode: 'selected' as const, seriesKeys: [], seriesDielectricKeys: {} } } }
    expect(decideAutoRecommendation(gr, { revision: 5, config: empty }).allowed).toBe(false)
  })

  it('keeps Catalog 1.0 identities separate from rules and stable across display renames and package versions', () => {
    const bundled = autoRecommendationIdentityForEntry(entry())
    const catalogEntry = entry({
      localCatalog: {
        partKey: 'giantohm:X',
        manufacturerSlug: 'giantohm',
        sourceId: 'src-a',
        series: 'gr',
        seriesName: 'GR',
        manufacturerConflict: false
      }
    })
    const catalogId = autoRecommendationIdentityForEntry(catalogEntry)
    expect(catalogId.key).not.toBeNull()
    expect(catalogId.key).not.toBe(bundled.key)
    const renamed = {
      ...catalogEntry,
      manufacturer: 'Renamed display',
      localCatalog: { ...catalogEntry.localCatalog!, seriesName: 'Renamed Series' }
    }
    expect(autoRecommendationIdentityForEntry(renamed).key).toBe(catalogId.key)
    expect(
      autoRecommendationIdentityForEntry({
        ...catalogEntry,
        localCatalog: { ...catalogEntry.localCatalog!, manufacturerSlug: 'other-mfr' }
      }).key
    ).not.toBe(catalogId.key)
    expect(
      autoRecommendationIdentityForEntry({
        ...catalogEntry,
        localCatalog: { ...catalogEntry.localCatalog!, sourceId: 'src-b' }
      }).key
    ).not.toBe(catalogId.key)

    // Legacy restrictive preference keys must not silently widen Catalog 1.0 entries.
    const legacyConfig = defaultAutoRecommendationConfig()
    legacyConfig.resistor[JSON.stringify(['resistor', 'lite', '42'])] = {
      mode: 'selected',
      seriesKeys: ['s1'],
      seriesDielectricKeys: {}
    }
    expect(decideAutoRecommendation(catalogId, { revision: 1, config: legacyConfig })).toMatchObject({
      allowed: false,
      reason: 'identity-unknown'
    })
  })

  it.each([
    ['resistor', 'GiantOhm (鼎声)', 'giantohm', 'GR'],
    ['mlcc', 'CCTC', 'cctc', 'TCC'],
    ['inductor', 'Scientic（三体微）', 'scientic', 'SKFB']
  ] as const)('isolates rules, bundled and Catalog manufacturer preferences for %s', (category, manufacturer, id, series) => {
    const source = entry({ category, manufacturer, series, specs: category === 'mlcc' ? { dielectric: 'X7R' } : {} })
    const rules = autoRecommendationIdentityForEntry(source, { kind: 'rules' })
    const bundled = autoRecommendationIdentityForEntry(source, { kind: 'bundled' })
    const catalog = (slug: string, key: string | null = series) => autoRecommendationIdentityForEntry({
      ...source,
      localCatalog: {
        partKey: slug + ':TEST', manufacturerSlug: slug, sourceId: 'fixture-source',
        series: key, seriesName: key, manufacturerConflict: false
      }
    })
    const own = catalog(id)
    const another = catalog('test-other')
    const unmarked = catalog(id, null)
    const config = defaultAutoRecommendationConfig()
    const selected = (seriesKeys: string[] = [], seriesDielectricKeys: Record<string, string[]> = {}) =>
      ({ mode: 'selected' as const, seriesKeys, seriesDielectricKeys })
    config[category][rules.manufacturerKey!] = selected(
      [rules.seriesKey!],
      category === 'mlcc' ? { [rules.seriesKey!]: ['X7R'] } : {}
    )
    config[category][bundled.manufacturerKey!] = selected()
    const decide = (identity: ReturnType<typeof autoRecommendationIdentityForEntry>) =>
      decideAutoRecommendation(identity, { revision: 1, config })
    expect(decide(rules).allowed).toBe(true)
    expect(decide(bundled).allowed).toBe(false)
    expect(decide(own).allowed).toBe(true)
    expect(decide(another).allowed).toBe(true)
    expect(decide(unmarked).allowed).toBe(true)
    config[category][another.manufacturerKey!] = { mode: 'all', seriesKeys: [], seriesDielectricKeys: {} }
    config[category][own.manufacturerKey!] = selected([own.seriesKey!],
      category === 'mlcc' ? { [own.seriesKey!]: ['X7R'] } : {})
    expect(decide(own).allowed).toBe(true)
    expect(decide(another).allowed).toBe(true)
    expect(decide(unmarked).allowed).toBe(false)
    config[category][own.manufacturerKey!] = selected([unmarked.seriesKey!],
      category === 'mlcc' ? { [unmarked.seriesKey!]: ['X7R'] } : {})
    expect(decide(unmarked).allowed).toBe(true)
    expect(decide(own).allowed).toBe(false)
    if (category === 'mlcc') {
      const missing = autoRecommendationIdentityForEntry({
        ...source, specs: {},
        localCatalog: { partKey: id + ':TEST', manufacturerSlug: id, sourceId: 'fixture-source',
          series: null, seriesName: null, manufacturerConflict: false }
      })
      expect(decide(missing)).toMatchObject({ allowed: false, reason: 'identity-unknown' })
    }
  })

  it('recognizes rule and bundled scope even with noncanonical JSON spacing', () => {
    const catalog = autoRecommendationIdentityForEntry(entry({
      localCatalog: { partKey: 'giantohm:TEST', manufacturerSlug: 'giantohm', sourceId: 'fixture-source',
        series: 'GR', seriesName: 'GR', manufacturerConflict: false }
    }))
    const config = defaultAutoRecommendationConfig()
    config.resistor['[ "resistor", "rules", "giantohm" ]'] =
      { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
    config.resistor['[ "resistor", "bundled", "giantohm" ]'] =
      { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
    expect(decideAutoRecommendation(catalog, { revision: 1, config })).toMatchObject({ allowed: true, reason: 'included' })
    // Whitespace changes the nested manufacturer/series identity for a Catalog
    // key, so its selected scope cannot be proven without migration.
    config.resistor['[ "resistor", "catalog", "giantohm" ]'] =
      { mode: 'selected', seriesKeys: ['legacy-series'], seriesDielectricKeys: {} }
    expect(decideAutoRecommendation(catalog, { revision: 2, config })).toMatchObject({ allowed: false, reason: 'identity-unknown' })
  })

  it.each([
    'old-display-name', '42', '["resistor","lite","42"]',
    '["resistor","rules"]', '["mlcc","rules","giantohm"]', '["resistor","unknown","42"]'
  ])('keeps unresolved restrictive historical key %s fail-closed for Catalog', (legacy) => {
    const catalog = autoRecommendationIdentityForEntry(entry({
      localCatalog: { partKey: 'giantohm:TEST', manufacturerSlug: 'giantohm', sourceId: 'fixture-source',
        series: 'GR', seriesName: 'GR', manufacturerConflict: false }
    }))
    const config = defaultAutoRecommendationConfig()
    config.resistor[legacy] = { mode: 'selected', seriesKeys: ['legacy-series'], seriesDielectricKeys: {} }
    expect(decideAutoRecommendation(catalog, { revision: 1, config })).toMatchObject({
      allowed: false, reason: 'identity-unknown'
    })
  })

  it('canonicalizes manufacturer order, empty defaults and empty dielectric residue while preserving history', () => {
    const config = defaultAutoRecommendationConfig()
    config.mlcc.z = { mode: 'all', seriesKeys: [], seriesDielectricKeys: { empty: [] } }
    config.mlcc.b = { mode: 'selected', seriesKeys: ['hidden', 'visible', 'visible'],
      seriesDielectricKeys: { visible: ['X7R', 'C0G', 'X7R'], hidden: ['X5R'], removed: [] } }
    config.mlcc.a = { mode: 'all', seriesKeys: ['old'], seriesDielectricKeys: { old: ['C0G'] } }
    const canonical = canonicalizeAutoRecommendationConfig(config)!
    expect(Object.keys(canonical.mlcc)).toEqual(['a', 'b'])
    expect(canonical.mlcc).toEqual({
      a: { mode: 'all', seriesKeys: ['old'], seriesDielectricKeys: { old: ['C0G'] } },
      b: { mode: 'selected', seriesKeys: ['hidden', 'visible'],
        seriesDielectricKeys: { hidden: ['X5R'], visible: ['C0G', 'X7R'] } }
    })
  })

  it('uses only dielectric aliases for MLCC and never reads the PN', () => {
    const c0g = autoRecommendationIdentityForEntry(entry({ category: 'mlcc', manufacturer: 'CCTC', series: 'TCC', specs: { dielectric: 'C0G' } }))
    const aliases = ['NP0', 'NPO', 'C0G', 'COG'].map((dielectric) =>
      autoRecommendationIdentityForEntry(entry({ category: 'mlcc', manufacturer: 'CCTC', series: 'TCC', specs: { dielectric }, partNumber: 'TCC0603COG' }))
    )
    const unknown = autoRecommendationIdentityForEntry(entry({ category: 'mlcc', manufacturer: 'CCTC', series: 'TCC', specs: {}, partNumber: 'TCC0603COG' }))
    expect(aliases.map((identity) => identity.key)).toEqual([c0g.key, c0g.key, c0g.key, c0g.key])
    expect(unknown.key).toBeNull()
  })

  it('never fills missing authoritative dielectric from the PN for Catalog 1.0 MLCC entries', () => {
    const missingDielectric = entry({
      category: 'mlcc',
      partNumber: 'TCC0603COG330J500CT',
      specs: {},
      localCatalog: {
        partKey: 'cctc:TCC0603COG330J500CT',
        manufacturerSlug: 'cctc',
        sourceId: 'src-cctc',
        series: 'tcc',
        seriesName: 'TCC',
        manufacturerConflict: false
      }
    })
    const identity = autoRecommendationIdentityForEntry(missingDielectric)
    expect(identity.dielectricKey).toBeNull()
    const config = defaultAutoRecommendationConfig()
    config.mlcc[identity.manufacturerKey!] = {
      mode: 'selected',
      seriesKeys: [identity.seriesKey!],
      seriesDielectricKeys: { [identity.seriesKey!]: ['C0G'] }
    }
    expect(decideAutoRecommendation(identity, { revision: 1, config })).toMatchObject({
      allowed: false,
      reason: 'identity-unknown'
    })
  })

  it('MLCC 自定义模式要求同厂家真实系列与介质同时匹配', () => {
    const base = entry({ category: 'mlcc', manufacturer: 'CCTC', series: 'TCC' })
    const selected = autoRecommendationIdentityForEntry({ ...base, specs: { dielectric: 'X7R' } })
    const wrongDielectric = autoRecommendationIdentityForEntry({ ...base, specs: { dielectric: 'X5R' } })
    const wrongSeries = autoRecommendationIdentityForEntry({ ...base, series: 'OTHER', specs: { dielectric: 'X7R' } })
    const config = defaultAutoRecommendationConfig()
    config.mlcc[selected.manufacturerKey!] = {
      mode: 'selected', seriesKeys: [selected.seriesKey!], seriesDielectricKeys: { [selected.seriesKey!]: [selected.dielectricKey!] }
    }
    const snapshot = { revision: 1, config }
    expect(decideAutoRecommendation(selected, snapshot).allowed).toBe(true)
    expect(decideAutoRecommendation(wrongDielectric, snapshot).allowed).toBe(false)
    expect(decideAutoRecommendation(wrongSeries, snapshot).allowed).toBe(false)
  })
})
