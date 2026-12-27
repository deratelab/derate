import { describe, expect, it } from 'vitest'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { recommendationState } from '@/features/materials/candidate-display'
import {
  candidateDetailsView,
  candidateRelationRows,
  explicitRequirementText,
  specMatchScoreText,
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
