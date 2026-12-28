import { describe, expect, it, vi } from 'vitest'
import type { CandidateRequest, SpecScoreField } from '@/domain/part-number'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import {
  autoRecommendationIdentityForEntry,
  defaultAutoRecommendationConfig
} from '@/features/materials/part-number/auto-recommendation-preferences'
import {
  assessCandidatePool,
  buildCandidateDisplayIndex,
  recommendationForDecision,
  recommendationState,
  type PreferenceCapture
} from '@/features/materials/candidate-display'
import {
  candidateDetailsView,
  isDefaultChecked,
  recommendationLabel
} from '@/views/tools/part-number/panels/businessCandidateDisplay'
import { catalogFactFixture } from '../catalog/record-fixture'

describe('preference isolation in actual recommendation, list and automatic pool decisions', () => {
  const cases: {
    manufacturer: string
    request: CandidateRequest & { category: 'resistor' | 'mlcc' | 'inductor' }
    fields: SpecScoreField[]
  }[] = [
    {
      manufacturer: 'giantohm',
      request: {
        category: 'resistor',
        coreValue: 100,
        package: '0603',
        capability: { tolerance: '±1%', power: 0.1 },
        textTokens: []
      },
      fields: ['value', 'package', 'tolerance', 'power']
    },
    {
      manufacturer: 'cctc',
      request: {
        category: 'mlcc',
        coreValue: 22e-6,
        package: '0603',
        dielectric: 'X5R',
        capability: { tolerance: '±20%', voltage: 10 },
        textTokens: []
      },
      fields: ['value', 'package', 'dielectric', 'voltage', 'tolerance']
    },
    {
      manufacturer: 'scientic',
      request: {
        category: 'inductor',
        coreValue: 1e-6,
        package: '0603',
        capability: { dcrLimit: 0.2 },
        textTokens: []
      },
      fields: ['value', 'package', 'dcr']
    }
  ]

  it.each(cases)(
    'keeps a verified $request.category candidate recommended until its own Catalog preference excludes it',
    ({ manufacturer, request, fields }) => {
      const { fact } = catalogFactFixture(
        request.category,
        0,
        request.category === 'inductor'
          ? { overrides: { specs: { inductanceH: 1e-6, dcrOhm: 0.1 } } }
          : {}
      )
      const pool = evaluateBusinessPool({
        request,
        facts: [fact],
        explicitlySubmittedFields: new Set(fields),
        mode: 'spec',
        policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [],
        enumerationComplete: true
      })
      expect(pool.availableCount).toBe(1)
      const [decision] = pool.page(0, 1)
      expect(decision.eligibleForVerifiedSelection).toBe(true)
      const identity = autoRecommendationIdentityForEntry(fact.entry)
      const config = defaultAutoRecommendationConfig()
      for (const source of ['rules', 'bundled']) {
        config[request.category][JSON.stringify([request.category, source, manufacturer])] = {
          mode: 'selected',
          seriesKeys: [],
          seriesDielectricKeys: {}
        }
      }
      const capture: PreferenceCapture = {
        revision: 1,
        snapshot: { revision: 1, config },
        namespace: { kind: 'bundled' },
        bypass: false
      }
      const reader = {
        availableCount: pool.availableCount,
        complete: true,
        totalCount: pool.availableCount,
        page: (offset: number, limit: number) => pool.page(offset, limit)
      }
      const included = recommendationForDecision(capture, decision)
      expect(included.allowed).toBe(true)
      expect(recommendationState(decision, included.allowed)).toBe('recommended')
      expect(recommendationLabel({ decision, recommendation: included, checked: false })).toBe(
        '推荐'
      )
      expect(isDefaultChecked({ decision, recommendation: included, checked: false })).toBe(true)
      expect(candidateDetailsView(decision, included)?.isRecommended).toBe(true)
      const select = vi.fn()
      expect(
        assessCandidatePool(reader, request, [], capture, false, { aborted: false }, select)
      ).toMatchObject({
        state: 'unique',
        source: 'verified',
        identity: fact.identity
      })
      expect(select).toHaveBeenCalledWith(decision)
      expect(
        buildCandidateDisplayIndex(reader, capture, request.category).get('preference-excluded')
      ).toEqual([])

      // A real Catalog selection preference excludes only its own source, not a
      // candidate's trusted identity, and never mutates the candidate or evidence.
      const nextConfig = {
        ...config,
        [request.category]: {
          ...config[request.category],
          [identity.manufacturerKey!]: {
            mode: 'selected' as const,
            seriesKeys: [],
            seriesDielectricKeys: {}
          }
        }
      }
      const next: PreferenceCapture = {
        ...capture,
        revision: 2,
        snapshot: { revision: 2, config: nextConfig }
      }
      const excluded = recommendationForDecision(next, decision)
      expect(recommendationForDecision(capture, decision)).toEqual(included)
      expect(excluded.revision).toBe(2)
      expect(excluded.allowed).toBe(false)
      expect(recommendationLabel({ decision, recommendation: excluded, checked: true })).toBe(
        '偏好排除'
      )
      expect(isDefaultChecked({ decision, recommendation: excluded, checked: true })).toBe(false)
      expect(candidateDetailsView(decision, excluded)?.isRecommended).toBe(false)
      expect(decision.eligibleForVerifiedSelection).toBe(true)
      expect(decision.fact.identity).toBe(fact.identity)
      expect(
        buildCandidateDisplayIndex(reader, next, request.category).get('preference-excluded')
      ).toEqual([0])
      select.mockClear()
      expect(
        assessCandidatePool(reader, request, [], next, false, { aborted: false }, select)
      ).toMatchObject({
        state: 'pending',
        reason: 'no-candidate'
      })
      expect(select).not.toHaveBeenCalled()
    }
  )
})
