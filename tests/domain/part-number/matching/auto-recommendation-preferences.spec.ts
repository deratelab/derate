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
