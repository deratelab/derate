import { candidateGroupKey } from '@/features/materials/candidate-display'
import { describe, expect, it, vi } from 'vitest'
import { BusinessEngine, type BusinessInput } from '@/features/materials/engine'
import { MaterialApplication } from '@/features/materials/material-application'
import { WorkbenchSession } from '@/features/materials/workbench-session'
import type { BusinessComputationPort } from '@/features/materials/worker-client'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import {
  autoRecommendationIdentityForEntry,
  defaultAutoRecommendationConfig,
  type AutoRecommendationSnapshot
} from '@/features/materials/part-number/auto-recommendation-preferences'
import { explicitRequirementText, specMatchTooltipText } from '@/views/tools/part-number/panels/businessCandidateDisplay'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { catalogFactFixture } from '../catalog/record-fixture'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'

const defaults = {
  facts: [],
  policy: createAllEnabledPolicySnapshot(),
  preferredManufacturers: [],
  budgetMs: 10_000
}
function harness() {
  const workspace=new WorkbenchSession()
  const confirm=vi.spyOn(workspace,'applyVerified')
  const engine = new BusinessEngine(materialRules)
  let recommendation: AutoRecommendationSnapshot = {
    revision: 0,
    config: defaultAutoRecommendationConfig()
  }
  const computation: BusinessComputationPort = {
    run: (run) => engine.run(run, { aborted: false }),
    page: async (...args) => engine.page(...args),
    displayPage: async (...args) => engine.displayPage(...args),
    opaquePage: async (...args) => engine.opaquePage(...args),
    verifyTarget: async (...args) => engine.verifyTarget(...args),
    cancel: () => {},
    release: async (id) => engine.release(id)
  }
  const application = new MaterialApplication(workspace, computation, () => ({
    ...defaults,
    recommendation,
    recommendationNamespace: { kind: 'bundled' }
  }))
  return {
    engine,
    workspace,
    application,
    confirm,
    setRecommendation: (next: AutoRecommendationSnapshot) => {
      recommendation = next
    }
  }
}
describe('selection identity and submitted comparison evidence', () => {
  it('isolates the Murata ambiguous parse without projecting a request and refuses every application selection entry', async () => {
    const { application, workspace, engine, confirm } = harness()
    const { rowId, view } = await application.submit({
      kind: 'parse',
      category: 'inductor',
      partNumber: 'LQH32PN100MGR0'
    })
    expect(view.ruleEvidence[0].status).toBe('ambiguous')
    expect(view.ruleEvidence[0].matches.map((match) => match.ruleId)).toEqual([
      'murata-lqh',
      'murata-general-inductor'
    ])
    expect(view.blocked).toBe(true)
    expect(view.request).toBeNull()
    expect(view.availableCount).toBe(0)
    expect(view.inputEvidence).toEqual({
      kind: 'parse',
      partNumber: 'LQH32PN100MGR0',
      category: 'inductor'
    })
    await expect(application.page(rowId, 0, 100)).rejects.toThrow('pool-not-found')
    const fact = parsedBusinessFact(view.ruleEvidence[0].matches[0])
    const syntheticDecision = {
      fact,
      comparison: { hardMatched: true, capabilityReasons: [], specMatch: null, matchedItems: [] },
      compatible: true,
      relevance: 'strong' as const,
      textScore: 0,
      eligibleForVerifiedSelection: false,
      automaticApplication: false as const
    }
    await expect(
      application.addSelection(rowId, syntheticDecision, 'explicit user click')
    ).rejects.toThrow('selection-input-unresolved')
    await expect(
      application.saveDraft(rowId, syntheticDecision, 'explicit BOM target')
    ).rejects.toThrow('selection-input-unresolved')
    expect(workspace.current.rows).toHaveLength(1)
    expect(workspace.current.rows[0].selection).toBeNull()
    await workspace.update((doc) => ({
      ...doc,
      rows: doc.rows.map((row) => ({
        ...row,
        selection: {
          userSelection: 'selected',
          trust: 'unverified',
          manual: true,
          fact,
          reason: 'stale draft'
        }
      }))
    }))
    await expect(application.applyStoredVerifiedSelection(rowId)).rejects.toThrow(
      'selection-input-unresolved'
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(() => engine.verifyTarget(view.id, 'LQH32PN100MGR0')).toThrow(
      'target-context-unavailable'
    )
  })
  it.each<BusinessInput>([
    {
      kind: 'form',
      input: {
        category: 'mlcc',
        fields: {
          capacitance: '100nF',
          package: '0603',
          dielectric: 'X7R',
          voltage: '50V',
          tolerance: '±10%',
          raw: ''
        }
      }
    },
    { kind: 'text', text: '100nF 0603 X7R 50V ±10%' },
    {
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        fields: [
          { name: '描述', value: '100nF 0603 X7R 50V ±10%' },
          { name: '厂商料号', value: 'CL10B104KB8NNNC' }
        ]
      }
    }
  ])(
    'carries only actual submitted specification fields into the same TCC comparison: $kind',
    async (input) => {
      const engine = new BusinessEngine(materialRules)
      const view = await engine.run(
        { ...defaults, id: 'explicit-' + input.kind, input },
        { aborted: false }
      )
      const decision = engine
        .page(view.id, 0, 1000)
        .find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!
      expect(decision).toBeDefined()
      expect(
        decision.comparison.specMatch?.breakdown
          .filter((item) => item.explicitlySubmitted)
          .map((item) => [item.field, item.relation])
      ).toEqual([
        ['value', 'equal'],
        ['package', 'equal'],
        ['tolerance', 'equal'],
        ['voltage', 'equal'],
        ['dielectric', 'equal']
      ])
      expect(candidateGroupKey(decision, true, 'mlcc')).toBe('exact')
      expect(decision.eligibleForVerifiedSelection).toBe(false)
    }
  )
  it('distinguishes a satisfied 25V request from the literal 50V target and excludes pure-PN fallback evidence', async () => {
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run(
      { ...defaults, id: 'different', input: { kind: 'text', text: '100nF 0603 X7R 25V ±10%' } },
      { aborted: false }
    )
    const decision = engine
      .page(view.id, 0, 1000)
      .find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!
    expect(
      decision.comparison.specMatch?.breakdown.find((item) => item.field === 'voltage')
    ).toMatchObject({ explicitlySubmitted: true, relation: 'satisfied-different' })
    expect(candidateGroupKey(decision, true, 'mlcc')).toBe('compatible')
    expect(specMatchTooltipText(decision)).toContain('耐压满足但不同（要求25V，候选50V）')
    const source = await engine.run(
      {
        ...defaults,
        id: 'fallback',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            fields: [{ name: '厂商料号', value: 'CL10B104KB8NNNC' }]
          }
        }
      },
      { aborted: false }
    )
    const fallback = engine.page(source.id, 0, 1000)
    expect(fallback.length).toBeGreaterThan(0)
    expect(fallback.some((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')).toBe(true)
    expect(
      fallback.every((d) =>
        d.comparison.specMatch?.breakdown.every((item) => !item.explicitlySubmitted)
      )
    ).toBe(true)
    expect(
      specMatchTooltipText(fallback.find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!)
    ).toBe('字段比较证据未提供')
  })
  it('uses structured specification columns but ignores quantity, designator, item number and unknown columns', async () => {
    const engine = new BusinessEngine(materialRules)
    const fields = [
      { name: '容值', value: '100nF' },
      { name: '封装', value: '0603' },
      { name: '精度', value: '±10%' },
      { name: '耐压', value: '50V' },
      { name: '介质', value: 'X7R' }
    ]
    const view = await engine.run(
      {
        ...defaults,
        id: 'columns',
        input: { kind: 'bom', input: { context: 'STRUCTURED_BOM_FIELDS', fields } }
      },
      { aborted: false }
    )
    const target = engine
      .page(view.id, 0, 1000)
      .find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!
    expect(
      target.comparison.specMatch?.breakdown
        .filter((item) => item.explicitlySubmitted)
        .map((item) => [item.field, item.relation])
    ).toEqual([
      ['value', 'equal'],
      ['package', 'equal'],
      ['tolerance', 'equal'],
      ['voltage', 'equal'],
      ['dielectric', 'equal']
    ])
    const metadata = await engine.run(
      {
        ...defaults,
        id: 'metadata',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            fields: [
              { name: '厂商料号', value: 'CL10B104KB8NNNC' },
              ...['数量', '位号', '物料号', '自定义'].map((name) => ({
                name,
                value: '1uF 0402 X5R 16V ±20%'
              }))
            ]
          }
        }
      },
      { aborted: false }
    )
    const decoded = engine
      .page(metadata.id, 0, 1000)
      .find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!
    expect(decoded).toBeDefined()
    expect(decoded.comparison.specMatch?.breakdown.every((item) => !item.explicitlySubmitted)).toBe(
      true
    )
    expect(metadata.request).toMatchObject({ coreValue: 1e-7, package: '0603', dielectric: 'X7R' })
    // An existing first-stage candidate triggers the established low-score PN supplement phase.
    const reference = parsedBusinessFact(
      materialRules.parse!({ kind: 'parse', partNumber: 'TCC0603X7R104K500CT' }).matches[0]
    )
    const mixed = await engine.run(
      {
        ...defaults,
        facts: [reference],
        id: 'mixed',
        input: {
          kind: 'bom',
          input: {
            context: 'STRUCTURED_BOM_FIELDS',
            fields: [
              { name: '描述', value: '100nF' },
              { name: '厂商料号', value: 'CL10B104KB8NNNC' }
            ]
          }
        }
      },
      { aborted: false }
    )
    const supplemented = engine
      .page(mixed.id, 0, 1000)
      .find((d) => d.fact.entry.partNumber === 'TCC0603X7R104K500CT')!
    expect(supplemented, JSON.stringify(mixed)).toBeDefined()
    expect(
      supplemented.comparison.specMatch?.breakdown
        .filter((item) => item.explicitlySubmitted)
        .map((item) => item.field)
    ).toEqual(['value'])
  })
  it('retains same-comparison unknown and additional capability reasons without changing scores', async () => {
    const record = catalogFactFixture('mlcc', 1).fact
    const engine = new BusinessEngine(materialRules)
    const view = await engine.run(
      {
        ...defaults,
        facts: [record],
        id: 'capabilities',
        input: { kind: 'text', text: '100nF 0603 X7R 50V ±10% 工作温度 -40~85℃' }
      },
      { aborted: false }
    )
    const decision = engine.page(view.id, 0, 1000).find((d) => d.fact.identity === record.identity)!
    expect(
      decision.comparison.specMatch?.breakdown.every((item) => item.relation === 'equal')
    ).toBe(true)
    expect(decision.compatible).toBe(false)
    expect(candidateGroupKey(decision, true, 'mlcc')).toBe('reference')
    expect(decision.comparison.capabilityReasons).toContainEqual(
      expect.objectContaining({ field: 'temperature', actual: 'unknown', required: '-40~85℃' })
    )
    expect(specMatchTooltipText(decision)).toContain('工作温度')
    expect(specMatchTooltipText(decision)).toContain('-40~85℃')
    const withoutMetadata = evaluateBusinessPool({
      request: view.request!,
      mode: 'spec',
      facts: [record],
      policy: defaults.policy,
      preferredManufacturers: [],
      enumerationComplete: true
    }).page(0, 1)[0]
    expect(decision.comparison.specMatch?.score).toBe(withoutMetadata.comparison.specMatch?.score)
    expect(decision.comparison.specMatch?.submittedScore).toBe(
      withoutMetadata.comparison.specMatch?.submittedScore
    )
    expect(decision.comparison.specMatch?.coverage).toBe(
      withoutMetadata.comparison.specMatch?.coverage
    )
    expect(decision.eligibleForVerifiedSelection).toBe(withoutMetadata.eligibleForVerifiedSelection)
    const local = parsedBusinessFact(
      materialRules.parse!({ kind: 'parse', partNumber: 'TCC0603X7R104K500CT' }).matches[0]
    )
    const unknown = {
      ...local,
      identity: 'unknown-voltage',
      // Stale display text must not supply missing structured evidence.
      entry: { ...local.entry, numeric: { ...local.entry.numeric, ratedVoltageV: undefined } }
    }
    const unknownView = await engine.run(
      {
        ...defaults,
        facts: [unknown],
        id: 'unknown',
        input: { kind: 'text', text: '100nF 0603 X7R 50V' }
      },
      { aborted: false }
    )
    const unknownDecision = engine
      .page(unknownView.id, 0, 1000)
      .find((d) => d.fact.identity === unknown.identity)!
    expect(
      unknownDecision.comparison.specMatch?.breakdown.find((item) => item.field === 'voltage')
    ).toMatchObject({ explicitlySubmitted: true, relation: 'unknown' })
    expect(specMatchTooltipText(unknownDecision)).toContain('耐压未知')
    expect(explicitRequirementText(unknownDecision)).toBe('3/4')
  })
  it('does not confuse source-PN ambiguity with an independent explicit BOM specification or block normal reference selection', async () => {
    const { application, workspace } = harness()
    for (const input of [
      { kind: 'smart' as const, text: 'LQH32PN100MGR0' },
      {
        kind: 'bom' as const,
        input: {
          context: 'STRUCTURED_BOM_FIELDS' as const,
          fields: [{ name: '厂商料号', value: 'LQH32PN100MGR0' }]
        }
      }
    ]) {
      const result = await application.submit(input)
      expect(result.view.blocked, JSON.stringify(result.view)).toBe(true)
      await expect(
        application.verifyAndApplySelection(result.rowId, 'LQH32PN100MGR0', 'ambiguous source')
      ).rejects.toThrow()
      expect(workspace.current.rows.find((row) => row.id === result.rowId)?.selection).toBeNull()
    }
    const explicit = await application.submit({
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        fields: [
          { name: '描述', value: '2.2uH 0603' },
          { name: '厂商料号', value: 'LQH32PN100MGR0' }
        ]
      }
    })
    expect(explicit.view.availableCount).toBe(0)
    expect(explicit.view.ruleEvidence).toMatchObject([{ status: 'ambiguous' }])
    expect(explicit.view.request).toMatchObject({ coreValue: 2.2e-6, package: '0603' })
    expect(explicit.view.inputEvidence.supplementation).toMatchObject({ changed: false })
    expect((explicit.view.inputEvidence.inputIntent as { sourcePartNumbers: string[] }).sourcePartNumbers).toEqual(['LQH32PN100MGR0'])
    expect(explicit.view.blocked).toBe(false)
    const target = await application.verifyAndApplySelection(
      explicit.rowId,
      'SKFB160808PB2R2M',
      'independent explicit target'
    )
    expect(target.fact.entry.partNumber).toBe('SKFB160808PB2R2M')
    expect(workspace.current.rows.find((row) => row.id === explicit.rowId)?.selection?.trust).toBe(
      'unverified'
    )
    const tcc = await application.submit({
      kind: 'parse',
      partNumber: 'TCC0603X7R104K500CT',
      category: 'mlcc'
    })
    expect(tcc.view.ruleEvidence[0]).toMatchObject({ status: 'matched' })
    expect(tcc.view.ruleEvidence[0].matches.length).toBeGreaterThan(1)
    const candidates = await application.page(tcc.rowId, 0, 100)
    expect(candidates.length).toBeGreaterThan(0)
    await expect(
      application.addSelection(tcc.rowId, candidates[0], 'matched same-semantic TCC')
    ).resolves.toBeTypeOf('string')
    const resistor = await application.submit({ kind: 'text', text: '10kΩ 0603 ±1% 1/10W' })
    const gr = (await application.page(resistor.rowId, 0, 100)).find(
      (d) => d.fact.entry.partNumber === 'GR0603F10KT5G00'
    )!
    expect(specMatchTooltipText(gr)).not.toContain('未知')
    await expect(
      application.saveDraft(resistor.rowId, gr, 'normal rule selection')
    ).resolves.toBeUndefined()
  })
  it('partitions the entire display pool before group pages without changing original candidate order or composite identities', async () => {
    const original = parsedBusinessFact(
      materialRules.parse!({ kind: 'parse', partNumber: 'TCC0603X7R104K500CT' }).matches[0]
    )
    const facts = Array.from({ length: 73 }, (_, i) => ({
      ...original,
      source: 'bundled-unverified' as const,
      identity: `independent-source-${String(i).padStart(2, '0')}`,
      entry: {
        ...original.entry,
        partNumber: `UNIQUE-PN-${String(i).padStart(2, '0')}`,
        numeric: { ...original.entry.numeric, ratedVoltageV: [25, 50, 16][i % 3] }
      }
    }))
    const engine = new BusinessEngine(createRuleRegistry([]))
    const view = await engine.run(
      {
        ...defaults,
        facts,
        id: 'partition',
        input: { kind: 'text', text: '100nF 0603 X7R 25V ±10%' }
      },
      { aborted: false }
    )
    const originalOrder = engine.page(view.id, 0, 1000).map((d) => d.fact.identity)
    expect(originalOrder).toHaveLength(73)
    const captured = {
      revision: 0,
      snapshot: { revision: 0, config: defaultAutoRecommendationConfig() },
      namespace: { kind: 'bundled' as const },
      bypass: true
    }
    const first = engine.displayPage(view.id, captured, 'mlcc', {}, 8)
    expect(first.groups.map((group) => [group.key, group.count, group.decisions.length])).toEqual([
      ['exact', 25, 8],
      ['compatible', 24, 8],
      ['reference', 24, 8]
    ])
    const second = engine.displayPage(
      view.id,
      captured,
      'mlcc',
      { exact: 8, compatible: 8, reference: 8 },
      8
    )
    const third = engine.displayPage(
      view.id,
      captured,
      'mlcc',
      { exact: 16, compatible: 16, reference: 16 },
      8
    )
    const fourth = engine.displayPage(view.id, captured, 'mlcc', { exact: 24 }, 8)
    const exactIds = [
      ...first.groups[0].decisions,
      ...second.groups[0].decisions,
      ...third.groups[0].decisions,
      ...fourth.groups[0].decisions
    ].map((d) => d.fact.identity)
    expect(exactIds).toEqual(
      Array.from({ length: 25 }, (_, i) => `independent-source-${String(i * 3).padStart(2, '0')}`)
    )
    const otherIds = [1, 2].map((group) =>
      [
        ...first.groups[group].decisions,
        ...second.groups[group].decisions,
        ...third.groups[group].decisions
      ].map((d) => d.fact.identity)
    )
    expect(otherIds[0]).toEqual(
      Array.from(
        { length: 24 },
        (_, i) => `independent-source-${String(i * 3 + 1).padStart(2, '0')}`
      )
    )
    expect(otherIds[1]).toEqual(
      Array.from(
        { length: 24 },
        (_, i) => `independent-source-${String(i * 3 + 2).padStart(2, '0')}`
      )
    )
    expect(new Set([...exactIds, ...otherIds.flat()]).size).toBe(73)
    expect(new Set([...exactIds, ...otherIds.flat()])).toEqual(new Set(originalOrder))
    expect(engine.page(view.id, 0, 1000).map((d) => d.fact.identity)).toEqual(originalOrder)
  })
  it('keeps display preference partition bound to the submitted capture when live preferences change', async () => {
    const { application, setRecommendation } = harness()
    const input = { kind: 'text' as const, text: '100nF 0603 X7R 50V ±10%' }
    const first = await application.submit(input)
    const page = await application.displayPage(first.rowId, {})
    expect(page.groups.some((group) => group.key === 'exact')).toBe(true)
    const target = (await application.page(first.rowId, 0, 1000)).find(
      (decision) => decision.fact.entry.partNumber === 'TCC0603X7R104K500CT'
    )!
    const identity = autoRecommendationIdentityForEntry(target.fact.entry, { kind: 'rules' })
    const config = defaultAutoRecommendationConfig()
    config.mlcc[identity.manufacturerKey!] = {
      mode: 'selected',
      seriesKeys: [],
      seriesDielectricKeys: {}
    }
    setRecommendation({ revision: 1, config })
    expect(await application.displayPage(first.rowId, {})).toEqual(page)
    expect(application.recommendationFor(first.rowId, target).allowed).toBe(true)
    const next = await application.submit(input)
    const excluded = await application.displayPage(next.rowId, {})
    expect(excluded.groups.map((group) => group.key)).toEqual(['preference-excluded'])
    expect(excluded.groups[0].count).toBe(next.view.availableCount)
    expect(excluded.groups[0].decisions.length).toBeLessThanOrEqual(8)
  })
})
