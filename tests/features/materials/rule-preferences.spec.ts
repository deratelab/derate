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
  expect(resistor.sourceLabel).toContain('本地规则')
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
