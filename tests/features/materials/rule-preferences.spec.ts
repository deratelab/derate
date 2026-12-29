import { catalogFactFixture } from '../catalog/record-fixture'
import { expect, it } from 'vitest'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import {
  addRulePreferenceTargets,
  buildManufacturerPreferenceTargets
} from '@/features/settings/manufacturerPreferences'
import { autoRecommendationIdentityForEntry } from '@/features/materials/part-number/auto-recommendation-preferences'

it('offers actual rule capabilities without Catalog facts and keeps their preference namespace separate', () => {
  const targets = addRulePreferenceTargets(
    buildManufacturerPreferenceTargets([], { kind: 'bundled' }),
    materialRules.capabilities
  )
  const resistor = targets.resistor[0].options[0]
  expect(resistor.sourceKind).toBe('rules')
  expect(resistor.series.map((series) => series.label)).toEqual(['GR', 'AG'])
  const mlcc = targets.mlcc[0].options[0]
  expect(mlcc.series.map((series) => series.label)).toEqual(['TCC'])
  expect(mlcc.series[0].dielectrics.map((item) => item.key)).toContain('C0G')
  const local = autoRecommendationIdentityForEntry(
    {
      partNumber: 'GR0603F1KT5G00',
      manufacturer: 'GaintOhm (鼎声)',
      category: 'resistor',
      series: 'GR',
      description: '',
      keywords: [],
      specs: {}
    },
    { kind: 'rules' }
  )
  expect(local.manufacturerKey).toBe(resistor.manufacturerKey)
  expect(resistor.series.some((series) => series.key === local.seriesKey)).toBe(true)
  expect(targets.inductor[0].options[0].series.map((series) => series.label)).toEqual(['SKFB'])
})

it('projects catalog and bundled identities as stable source kinds, separate from rule capabilities', () => {
  const catalog = catalogFactFixture('resistor').fact.entry
  const bundled = {
    category:'resistor' as const, manufacturer:'GaintOhm (鼎声)', partNumber:'BUNDLED-SYN',
    series:'GR', description:'synthetic', keywords:[], specs:{}
  }
  const targets = addRulePreferenceTargets(
    buildManufacturerPreferenceTargets([catalog,bundled],{kind:'bundled'}),
    materialRules.capabilities
  )
  const options=targets.resistor[0].options
  expect(options.map(option=>option.sourceKind)).toEqual(['rules','catalog','bundled'])
  expect(options.map(option=>JSON.parse(option.manufacturerKey)[1])).toEqual(options.map(option=>option.sourceKind))
  expect(new Set(options.map(option=>option.manufacturerKey)).size).toBe(3)
})
