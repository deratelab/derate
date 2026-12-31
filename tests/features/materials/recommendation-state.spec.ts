import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { setLocale } from '@/composables/useLocale'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { candidateGroupKey, recommendationState } from '@/features/materials/candidate-display'
import { useCandidateDetails } from '@/views/tools/part-number/useCandidateDetails'
import {
  candidateDetailsView,
  candidateRelationRows,
  engineeringDisplayValue,
  explicitRequirementText,
  specMatchScoreText,
  specMatchTooltipText,
  candidateDcrWarningText,
  candidateSourceTone,
  dcrWarningText,
  candidateTone,
  candidateEvidenceOf,
  isDefaultChecked,
  recommendationLabel,
  selectionTone
} from '@/views/tools/part-number/panels/businessCandidateDisplay'
const preference = { revision: 1, allowed: true, key: null, reason: 'included' }
const active = evaluateBusinessPool({
  request: {
    category: 'resistor',
    coreValue: 100,
    package: '0603',
    capability: { tolerance: '±1%', power: 0.1 },
    textTokens: []
  },
  facts: [catalogFactFixture('resistor').fact],
  explicitlySubmittedFields: new Set(['value', 'package', 'tolerance', 'power']),
  mode: 'spec',
  policy: createAllEnabledPolicySnapshot(),
  preferredManufacturers: [],
  enumerationComplete: true
}).page(0, 1)[0]
describe('one recommendation state across selection projections', () => {
  it.each([
    ['complete', true, true, 'recommended'],
    ['excluded', true, false, 'preference-excluded'],
    ['partial', false, true, 'ineligible']
  ] as const)('separates MLCC coverage, trust and preference for a %s pool', (_, enumerationComplete, allowed, expected) => {
    // Only the nominal capacitance (60) and package (10) are submitted.
    const pool = evaluateBusinessPool({
      request: { category: 'mlcc', coreValue: 22e-6, package: '0603', capability: {}, textTokens: [] },
      facts: catalogFactsFromPairs([catalogPairFixture('mlcc', 1), catalogPairFixture('mlcc')]).facts,
      mode: 'spec', policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete
    })
    expect(pool.availableCount).toBe(1)
    expect(pool.rejected.hard).toBe(1)
    const [decision] = pool.page(0, 1)
    expect(decision.fact.entry.partNumber).toBe('TCC0603X5R226M100CT')
    expect(decision.comparison.specMatch).toMatchObject({
      basis: 'mlcc-fixed-100-v1', score: 0.7, submittedScore: 1, coverage: 0.7
    })
    expect(decision.eligibleForVerifiedSelection).toBe(enumerationComplete)
    expect(recommendationState(decision, allowed)).toBe(expected)
    expect(decision.automaticApplication).toBe(false)
  })

  it.each(['nrnd', 'eol', 'obsolete'] as const)(
    'keeps %s a manual warning while list, detail and default check all exclude recommendation',
    (status) => {
      expect(active.eligibleForVerifiedSelection).toBe(true)
      // A synthetic display projection only; no native receipt or signed record is altered.
      const decision = {
        ...active,
        fact: {
          ...active.fact,
          entry: { ...active.fact.entry, catalogLifecycle: { status, sourceText: status } }
        }
      }
      const row = { decision, recommendation: preference, checked: false }
      expect(recommendationState(decision, true)).toBe('ineligible')
      expect(recommendationLabel(row)).toBe('—')
      expect(candidateDetailsView(decision, preference)?.recommended).toBe('未推荐')
      expect(isDefaultChecked(row)).toBe(false)
      expect(candidateEvidenceOf(decision)?.detail).toContain('人工选用')
      expect(decision.eligibleForVerifiedSelection).toBe(true)
    }
  )
  it('retains preference exclusion text separately from source and trust eligibility', () => {
    const excluded = { ...preference, allowed: false }
    const row = { decision: active, recommendation: excluded, checked: false }
    expect(recommendationLabel(row)).toBe('偏好排除')
    expect(candidateDetailsView(active, excluded)?.recommended).toBe('未推荐')
    expect(isDefaultChecked(row)).toBe(false)
  })

  it.each([
    ['omitted', undefined, 'recommended', true, 'verified'],
    ['satisfied', { requestedV: 50, mwvV: 75, status: 'satisfied' as const, reason: '', source: 'table' }, 'recommended', true, 'verified'],
    ['unsatisfied', { requestedV: 100, mwvV: 75, status: 'unsatisfied' as const, reason: '', source: 'table' }, 'ineligible', false, 'warning'],
    ['unverified', { requestedV: 50, mwvV: null, status: 'unverified' as const, reason: '非 GR', source: 'table' }, 'ineligible', false, 'warning']
  ] as const)(
    'prevents default check and recommendation bypass when MWV voltageReference is %s',
    (_, voltageReference, expectedState, expectedChecked, expectedTone) => {
      const decision = {
        ...active,
        comparison: {
          ...active.comparison,
          ...(voltageReference ? { voltageReference } : {})
        }
      }
      const row = { decision, recommendation: preference, checked: false }
      expect(recommendationState(decision, true)).toBe(expectedState)
      expect(isDefaultChecked(row)).toBe(expectedChecked)
      expect(candidateTone(decision)).toBe(expectedTone)
      expect(candidateDetailsView(decision, preference)?.isRecommended).toBe(expectedChecked)
    }
  )
})

it('exposes four stable trust tones without upgrading reference or rule candidates', () => {
  expect(candidateTone(active)).toBe('verified')
  expect(
    candidateTone({
      ...active,
      comparison: {
        ...active.comparison,
        voltageReference: { requestedV: 50, mwvV: 75, status: 'satisfied', reason: '', source: 'table' }
      }
    })
  ).toBe('verified')
  expect(
    candidateTone({
      ...active,
      comparison: {
        ...active.comparison,
        voltageReference: { requestedV: 100, mwvV: 75, status: 'unsatisfied', reason: '', source: 'table' }
      }
    })
  ).toBe('warning')
  expect(candidateTone({ ...active, fact: { ...active.fact, source: 'bundled-unverified' } })).toBe('reference')
  expect(candidateTone({ ...active, fact: { ...active.fact, source: 'rule-generated' } })).toBe('rule')
  expect(candidateTone({ ...active, compatible: false })).toBe('warning')
  expect(candidateDetailsView(active, preference)?.sourceAuthorized).toBe(true)
  expect(
    candidateDetailsView({ ...active, fact: { ...active.fact, source: 'rule-generated' } }, preference)
      ?.sourceAuthorized
  ).toBe(false)
})

it('selectionTone never paints unconfirmed or deprecated selections as verified', () => {
  expect(selectionTone(null)).toBe('reference')
  expect(selectionTone({ trust: 'catalog-verified', fact: active.fact })).toBe('verified')
  expect(selectionTone({ trust: 'unverified', fact: active.fact })).toBe('reference')
  expect(selectionTone({ trust: 'history-only', fact: { ...active.fact, source: 'history-only' } })).toBe('reference')
  expect(selectionTone({ trust: 'unverified', fact: { ...active.fact, source: 'rule-generated' } })).toBe('rule')
  expect(
    selectionTone({
      trust: 'catalog-verified',
      fact: { ...active.fact, evidence: { ...active.fact.evidence, ruleConflict: true } }
    })
  ).toBe('warning')
  expect(
    selectionTone({
      trust: 'catalog-verified',
      fact: {
        ...active.fact,
        entry: { ...active.fact.entry, catalogLifecycle: { status: 'eol', sourceText: 'EOL' } }
      }
    })
  ).toBe('warning')
})

it('shows explicit met counts independently of supplemented fields and the historical score', () => {
  const decision = (fields: ('value' | 'package' | 'power')[]) => evaluateBusinessPool({
    request: { category: 'resistor', coreValue: 100, package: '0603', capability: { power: 0.25 }, textTokens: [] },
    facts: [active.fact], mode: 'spec', policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [],
    enumerationComplete: true, explicitlySubmittedFields: new Set(fields)
  }).page(0, 1)[0]
  const supplemented = decision(['value', 'package'])
  const explicit = decision(['value', 'package', 'power'])
  expect(explicitRequirementText(supplemented)).toBe('2/2')
  expect(candidateRelationRows(supplemented)).toHaveLength(2)
  expect(explicitRequirementText(explicit)).toBe('2/3')
  expect(specMatchScoreText(supplemented)).toBe(specMatchScoreText(explicit))
  expect(explicitRequirementText(decision([]))).toBe('未评估')
  expect(candidateRelationRows(decision([]))).toEqual([])
})

it('renders existing comparison relations and explicit zero/invalid diagnostics without granting trust', () => {
  const rows = candidateRelationRows(active)
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every(row => !!row.required && !!row.actual && !!row.text)).toBe(true)
  expect(dcrWarningText('zero-dcr')).toContain('0 Ω')
  expect(dcrWarningText('invalid-dcr')).toContain('无效')
  expect(dcrWarningText(null)).toBe('')
})

it('keeps an authoritative source badge independent from an unmatched candidate comparison and shows only real catalog DCR zero', () => {
  const unmatched = { ...active, compatible: false }
  expect(candidateTone(unmatched)).toBe('warning')
  expect(candidateSourceTone(unmatched)).toBe('verified')
  const fact = catalogFactFixture('inductor').fact
  const candidate = { ...active, fact: { ...fact, entry: { ...fact.entry, catalogInductorFacts: { dcrOhm: 0 } } } }
  expect(candidateDcrWarningText(candidate)).toContain('0 Ω')
  expect(candidateDcrWarningText({ ...candidate, fact: { ...candidate.fact, entry: { ...candidate.fact.entry, catalogInductorFacts: { dcrOhm: null } } } })).toBe('')
})

it('formats only known engineering dimensions without changing recorded values', () => {
  expect(engineeringDisplayValue('resistor','value','10000')).toBe('10kΩ')
  expect(engineeringDisplayValue('mlcc','value','1e-7')).toBe('100nF')
  expect(engineeringDisplayValue('inductor','dcr','0.05')).toBe('50mΩ')
  expect(engineeringDisplayValue('resistor','partNumber','10000')).toBe('10000')
  expect(engineeringDisplayValue('mlcc','value','1e100000')).toBe('1e100000')
  expect(candidateRelationRows(active,true).every(row => !row.text.includes('相等'))).toBe(true)
})

it('isolates embedded reference provenance, not an MPN prefix, from ordinary groups', () => {
  const item = active.fact.evidence.localCatalogItem as import('@/features/catalog-records/local-catalog').LocalCatalogItem
  const reference = { ...active, fact: { ...active.fact, evidence: { ...active.fact.evidence, localCatalogItem: { ...item, origin: 'embedded', usage: 'reference' } } } }
  const external = { ...active, fact: { ...active.fact, entry: { ...active.fact.entry, partNumber: 'DERATE-DEMO-EXTERNAL' } } }
  expect(candidateGroupKey(reference, true, 'resistor')).toBe('example')
  expect(candidateGroupKey(reference, false, 'resistor')).toBe('example')
  expect(candidateGroupKey(external, true, 'resistor')).toBe('compatible')
  expect(recommendationState(reference, true)).toBe('ineligible')
  expect(reference.comparison).toBe(active.comparison)
})


it('preserves five fulfilled explicit requirements and an independent recorded 0.89 specification score', () => {
  const score = active.comparison.specMatch!
  const met = score.breakdown.find(item=>item.status==='met')!
  const breakdown = (['value','package','tolerance','power','voltage'] as const).map(field=>({
    ...met, field, requested:true, explicitlySubmitted:true, status:'met' as const, relation:'equal' as const
  }))
  const snapshot = {...active,comparison:{...active.comparison,specMatch:{...score,score:0.89,breakdown}}}
  expect(explicitRequirementText(snapshot)).toBe('5/5')
  expect(specMatchScoreText(snapshot)).toBe('89%')
  expect(candidateRelationRows(snapshot,true)).toEqual([])
  expect(candidateRelationRows(snapshot)).toHaveLength(5)
  expect(candidateDetailsView(snapshot,preference)?.specMatchScore).toBe('89%')
  expect(snapshot.comparison.specMatch.score).toBe(0.89)
})

it('collapses equivalent catalog resistor power and inductor current without leaking Chinese into English UI', () => {
  const score = active.comparison.specMatch!
  const met = score.breakdown.find((item) => item.status === 'met')!
  const resistorEqual = {
    ...active,
    comparison: {
      ...active.comparison,
      specMatch: {
        ...score,
        breakdown: [
          {
            ...met,
            field: 'power' as const,
            requested: true,
            explicitlySubmitted: true,
            status: 'met' as const,
            relation: undefined,
            required: '1/10W',
            actual: '0.1W'
          },
          {
            ...met,
            field: 'tolerance' as const,
            requested: true,
            explicitlySubmitted: true,
            status: 'met' as const,
            relation: undefined,
            required: '1%',
            actual: '±1%'
          }
        ]
      }
    }
  }
  expect(candidateRelationRows(resistorEqual, true)).toEqual([])

  const inductorFact = catalogFactFixture('inductor').fact
  const inductorDecision = {
    ...active,
    fact: inductorFact,
    comparison: {
      ...active.comparison,
      capabilityReasons: [{ field: 'dcr', actual: '0.08Ω', required: '0.05Ω', text: 'dcr > limit' }],
      specMatch: {
        ...score,
        breakdown: [
          {
            ...met,
            field: 'current' as const,
            requested: true,
            explicitlySubmitted: true,
            status: 'met' as const,
            relation: undefined,
            required: 'rated=1A',
            actual: '满足'
          }
        ]
      }
    }
  }
  try {
    setLocale('en-US')
    expect(candidateRelationRows(inductorDecision, true)).toEqual([])
    const full = candidateRelationRows(inductorDecision, false)
    expect(full[0].actual).toBe('Met')
    expect(full[0].text).not.toContain('满足')
    expect(specMatchTooltipText(inductorDecision)).not.toContain('满足')
    const detail = candidateDetailsView(inductorDecision, preference)!
    expect(detail.referenceReasons[0]).toEqual({
      field: 'DCR',
      actual: '80mΩ',
      required: '50mΩ',
      text: ''
    })
  } finally {
    setLocale('zh-CN')
  }
})

it('resets candidate detail state across switches and restores scroll position on close', async () => {
  const rowId = ref('row-1')
  const catalogState = ref({
    summary: null,
    factsState: 'idle' as const,
    mounts: [],
    error: null
  })
  const catalogDetails = vi.fn().mockRejectedValueOnce(new Error('catalog-unavailable'))
  const details = useCandidateDetails({
    application: { catalogDetails },
    currentRowId: rowId,
    catalogState: catalogState as never
  })
  const firstRow = { decision: active, checked: false, recommendation: preference }
  const secondRow = {
    decision: { ...active, fact: { ...active.fact, identity: 'second-identity' } },
    checked: false,
    recommendation: preference
  }
  details.openDetail(firstRow)
  await Promise.resolve()
  const keyA = details.detailKey.value
  rowId.value = ''
  details.openDetail(secondRow)
  expect(details.detailKey.value).not.toBe(keyA)
  expect(details.detailCatalogError.value).toBe('')
  expect(details.detailCatalogLoading.value).toBe(false)
  details.closeDetail()
  expect(details.detailOpen.value).toBe(false)
})
