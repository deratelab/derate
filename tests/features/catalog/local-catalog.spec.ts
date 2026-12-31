import { describe, expect, it, vi } from 'vitest'
import type { invoke } from '@tauri-apps/api/core'
import {
  holdLocalCatalogDetails, hydrateLocalCatalogFact, readLocalCatalogDetail,
  readLocalCatalogSnapshot, readRetainedLocalCatalogDetail
} from '@/features/catalog/read'
import {
  hasLocalCatalogEvidence,
  localCatalogPartKey,
  localCatalogSummary,
  type LocalCatalogDetail,
  type LocalCatalogItem,
  type LocalCatalogSummary
} from '@/features/catalog-records/local-catalog'
import {
  hasVerifiedLocalCatalogFact,
  mayAuthorizeLocalCatalog,
  projectLocalCatalog
} from '@/features/catalog-records/local-catalog-projection'
import {
  autoRecommendationIdentityForEntry,
  decideAutoRecommendation,
  defaultAutoRecommendationConfig
} from '@/features/materials/part-number/auto-recommendation-preferences'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { BusinessEngine } from '@/features/materials/engine'
import { MaterialApplication } from '@/features/materials/material-application'
import { WorkbenchSession } from '@/features/materials/workbench-session'
import type { BusinessComputationPort } from '@/features/materials/worker-client'
import {
  nativeProjectionBytes,
  syntheticCatalogSnapshot,
  syntheticDraftResistorCohort,
  syntheticVerifiedResistorCohort
} from './native-fixture'

const { invokeNative } = vi.hoisted(() => ({ invokeNative: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeNative }))

const SHA = 'a'.repeat(64)
const PN = 'GR0201F29K4TBG00'
const item: LocalCatalogItem = {
  partKey: 'giantohm:' + PN, packageId: 'tools', version: 'v1',
  archiveSha256: SHA, origin: 'external', usage: 'selection',
  record: {
    mfr: 'giantohm', mpn: PN, schemaKey: 'resistor', status: 'verified',
    manufacturerName: 'GiantOhm',
    specs: { resistanceOhm: 29400, tolerancePercent: 1, ratedPowerW: 0.05 }
  }
}
const summary: LocalCatalogSummary = {
  protocolVersion: 'derate.catalog/1.0', snapshotKey: 'test-mount-order', generation: 7,
  mounts: [{
    packageId: 'tools', version: 'v1', archiveSha256: SHA, origin: 'external',
    sourceId: 'external:stable-source', usage: 'selection', enabled: true,
    priority: 0, generatedAt: '2025-01-01T00:00:00Z', partCount: 1
  }],
  history: [], counts: { draft: 0, tombstone: 0, verified: 1 }, projectionBytes: nativeProjectionBytes([item])
}
const detail: LocalCatalogDetail = {
  ...item,
  documents: [{ id: 'resistor-sheet', mfr: 'giantohm', fileSha256: SHA, title: 'Synthetic source' }],
  record: {
    ...item.record,
    verification: { verifiedAt: '2025-01-01T00:00:00Z', verifiedBy: 'example' },
    evidence: [{
      docId: 'resistor-sheet', pageNo: 1, locatorText: 'Table 1',
      coveredFields: ['specs.resistanceOhm', 'specs.tolerancePercent', 'specs.ratedPowerW'],
      needsRecheck: false
    }]
  }
}
const mock = (fn: (command: string, payload?: Record<string, unknown>) => unknown): typeof invoke =>
  (async (command: string, payload?: Record<string, unknown>) => fn(command, payload)) as typeof invoke
const identity = {
  partKey: item.partKey, packageId: item.packageId, version: item.version,
  archiveSha256: SHA, generation: 7
}

describe('Catalog 1.0 Workbench boundary', () => {
  it('derives exact, case-sensitive keys while leaving the full packaging suffix', () => {
    expect(localCatalogPartKey('giantohm', '  ABC:TR+  ')).toBe('giantohm:ABC:TR+')
    expect(localCatalogPartKey('giantohm', 'abc:TR+')).not.toBe('giantohm:ABC:TR+')
    expect(localCatalogPartKey('giantohm', '\uFEFFABC')).toBe('giantohm:\uFEFFABC')
    expect(() => localCatalogPartKey('GiantOhm', 'ABC')).toThrow()
  })
  it('rejects a partial generation and a row that supplies embedded evidence in the Worker page', async () => {
    const stale = mock((cmd) => cmd === 'catalog_local_summary' ? summary
      : { generation: 8, total: 1, offset: 0, parts: [item], projectionBytes: nativeProjectionBytes([item]) })
    await expect(readLocalCatalogSnapshot(stale)).rejects.toThrow('stale-generation')
    const leaked = mock((cmd) => cmd === 'catalog_local_summary' ? { ...summary, projectionBytes: nativeProjectionBytes([detail]) }
      : { generation: 7, total: 1, offset: 0, parts: [detail], projectionBytes: nativeProjectionBytes([detail]) })
    await expect(readLocalCatalogSnapshot(leaked)).rejects.toThrow('catalog-local-invalid')
  })
  it('rejects duplicate canonical keys and a claimed snapshot larger than the full-mode ceiling', async () => {
    const duplicate = mock((cmd) => cmd === 'catalog_local_summary'
      ? { ...summary, counts: { ...summary.counts, verified: 2 }, projectionBytes: nativeProjectionBytes([item,item]) }
      : { generation: 7, total: 2, offset: 0, parts: [item, item], projectionBytes: nativeProjectionBytes([item,item]) })
    await expect(readLocalCatalogSnapshot(duplicate)).rejects.toThrow('catalog-local-invalid')
    const oversized = mock((cmd) => {
      expect(cmd).toBe('catalog_local_summary')
      return { ...summary, counts: { ...summary.counts, verified: 20_001 } }
    })
    await expect(readLocalCatalogSnapshot(oversized)).rejects.toThrow('catalog-local-projection-limit')
  })
  it('uses exact native projection byte receipts instead of re-serializing parsed numbers', async () => {
    const raw = JSON.stringify(item).replace('29400', '29400.0').replace('0.05', '5e-2')
    const native = JSON.parse(raw)
    const projectionBytes = new TextEncoder().encode(raw).length
    expect(projectionBytes).not.toBe(nativeProjectionBytes([native]))
    const observed = { ...summary, projectionBytes }
    const page = { generation: 7, total: 1, offset: 0, projectionBytes, parts: [native] }
    await expect(readLocalCatalogSnapshot(mock(cmd => cmd === 'catalog_local_summary' ? observed : page)))
      .resolves.toMatchObject({ summary: observed, parts: [item] })
    for (const invalid of [undefined, -1, 1.5, 0, 4 * 1024 * 1024 + 1, Number.NaN]) {
      await expect(readLocalCatalogSnapshot(mock(cmd => cmd === 'catalog_local_summary' ? observed : { ...page, projectionBytes: invalid })))
        .rejects.toThrow('catalog-local-invalid')
    }
    await expect(readLocalCatalogSnapshot(mock(cmd => cmd === 'catalog_local_summary' ? observed : { ...page, projectionBytes: projectionBytes - 1 })))
      .rejects.toThrow('catalog-local-invalid')
    await expect(readLocalCatalogSnapshot(mock(cmd => cmd === 'catalog_local_summary' ? observed : { ...page, projectionBytes: projectionBytes + 1 })))
      .rejects.toThrow('catalog-local-projection-limit')
    let reads = 0
    await expect(readLocalCatalogSnapshot(mock(cmd => cmd === 'catalog_local_summary' ? { ...observed, projectionBytes: projectionBytes + Number(reads++ !== 0) } : page)))
      .rejects.toThrow('stale-generation')
  })
  it('retains summary and rejects an oversized native snapshot before issuing a page request', async () => {
    const observed = { ...summary, projectionBytes: 16 * 1024 * 1024 + 1 }
    expect(localCatalogSummary(observed)).toEqual(observed)
    const call = vi.fn(() => observed)
    await expect(readLocalCatalogSnapshot(mock(call))).rejects.toThrow('catalog-local-projection-limit')
    expect(call.mock.calls).toEqual([['catalog_local_summary', undefined]])
    for (const invalid of [undefined, -1, 1.1, NaN, 0]) {
      expect(() => localCatalogSummary({ ...summary, projectionBytes: invalid })).toThrow('catalog-local-invalid')
    }
  })
  it('requires an exact original source, full field coverage and matching projected values', async () => {
    const fact = projectLocalCatalog({ summary, parts: [item], blockedKeys: [] }).facts[0]
    expect(mayAuthorizeLocalCatalog(fact)).toBe(true)
    expect(hasVerifiedLocalCatalogFact(fact)).toBe(false)
    expect(hasVerifiedLocalCatalogFact(await hydrateLocalCatalogFact(fact, mock(() => detail)))).toBe(true)
    await expect(readLocalCatalogDetail(identity, mock(() => ({ ...detail, version: 'new' })))).rejects.toThrow()
    expect(hasLocalCatalogEvidence({ ...detail, documents: [{ ...detail.documents[0], mfr: 'not-giantohm' }] })).toBe(false)
    expect(hasLocalCatalogEvidence({
      ...detail, record: { ...detail.record, specs: { ...item.record.specs as object, tcrPpmPerC: 100 } }
    })).toBe(false)
    await expect(hydrateLocalCatalogFact(fact, mock(() => ({
      ...detail, record: { ...detail.record, specs: { ...item.record.specs as object, ratedPowerW: 2 } }
    })))).rejects.toThrow('catalog-local-evidence-invalid')
  })
  it('never enables automatic selection through a reference mount or contradictory display alias', () => {
    for (const candidate of [
      { ...item, usage: 'reference' as const },
      { ...item, record: { ...item.record, manufacturerName: 'Vishay' } }
    ]) {
      const fact = projectLocalCatalog({ summary, parts: [candidate], blockedKeys: [] }).facts[0]
      expect(mayAuthorizeLocalCatalog(fact)).toBe(false)
    }
  })
  it('holds one exact old snapshot for explanation and releases only after its last pool retires', async () => {
    const calls: string[] = []
    const scope = projectLocalCatalog({ summary, parts: [item], blockedKeys: [] }).rules
    const native = mock((command, payload) => {
      calls.push(command)
      if (command === 'catalog_local_hold') return 'one-lease'
      if (command === 'catalog_local_part') {
        expect(payload?.snapshotToken).toBe('one-lease')
        expect(payload?.expectedGeneration).toBe(7)
        return detail
      }
    })
    const first = await holdLocalCatalogDetails(scope, native)
    const second = await holdLocalCatalogDetails(scope, native)
    await first()
    await expect(readRetainedLocalCatalogDetail(identity, native)).resolves.toMatchObject(detail)
    await second()
    await second()
    expect(calls).toEqual(['catalog_local_hold', 'catalog_local_part', 'catalog_local_release'])
  })
  it('keeps the four series combinations and does not widen old numeric restrictions', () => {
    const make = (series: string | null, seriesName: string | null) => {
      const candidate = { ...item, record: { ...item.record, series, seriesName } }
      const fact = projectLocalCatalog({ summary, parts: [candidate], blockedKeys: [] }).facts[0]
      return autoRecommendationIdentityForEntry(fact.entry)
    }
    expect(make('series-1', 'Series Label').seriesLabel).toBe('Series Label')
    expect(make('series-1', null).seriesLabel).toBe('series-1')
    expect(make(null, 'Series Label').seriesKey).toBe(make(null, null).seriesKey)
    expect(make('series-1', 'Series Label').seriesKey).not.toBe(make(null, null).seriesKey)
    const config = defaultAutoRecommendationConfig()
    config.resistor['["resistor","lite","294"]'] = { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
    expect(decideAutoRecommendation(make('series-1', null), { revision: 1, config }).allowed).toBe(false)
  })
  it('suppresses the real rule identity for a tombstone in exact resolution and direct target checking', async () => {
    const tombstone: LocalCatalogItem = {
      ...item, record: { mfr: 'giantohm', mpn: PN, status: 'tombstone', schemaKey: 'resistor' }
    }
    const projected = projectLocalCatalog({
      summary, parts: [tombstone], blockedKeys: [tombstone.partKey]
    })
    const engine = new BusinessEngine(materialRules)
    const base = {
      input: { kind: 'parse' as const, partNumber: PN, category: 'resistor' as const },
      facts: [],
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [], budgetMs: 3000
    }
    const before = await engine.run({ id: 'without-mask', ...base }, { aborted: false })
    expect(before.availableCount).toBeGreaterThan(0)
    const after = await engine.run({
      id: 'with-mask', ...base, catalogRules: projected.rules
    }, { aborted: false })
    expect(after.availableCount).toBe(0)
    expect(after.diagnostics).toContainEqual(expect.objectContaining({
      kind: 'CATALOG_TOMBSTONE', packageId: item.packageId, partKey: item.partKey
    }))
    expect(() => engine.verifyTarget('with-mask', PN)).toThrow()
  })
})


function applicationHarness() {
  const partNumber = 'SYNTHETIC-EXACT-PN-058'
  const unchanged = { ...item, partKey: 'giantohm:' + partNumber, record: { ...item.record, mpn: partNumber } }
  const complete = {
    ...detail, partKey: unchanged.partKey,
    record: { ...detail.record, mpn: partNumber }
  }
  let projection = projectLocalCatalog({ summary, parts: [unchanged], blockedKeys: [] })
  const engine = new BusinessEngine(materialRules)
  const workspace = new WorkbenchSession()
  const computation: BusinessComputationPort = {
    run: async (run) => engine.run(run, { aborted: false }),
    verifyTarget: async (id, pn) => engine.verifyTarget(id, pn),
    page: async (...args) => engine.page(...args),
    displayPage: async (...args) => engine.displayPage(...args),
    opaquePage: async (...args) => engine.opaquePage(...args),
    release: async (id) => engine.release(id),
    cancel() {}
  }
  const application = new MaterialApplication(workspace, computation, () => ({
    facts: projection.facts, catalogRules: projection.rules,
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    recommendation: { revision: 0, config: defaultAutoRecommendationConfig() },
    recommendationNamespace: { kind: 'bundled' }
  }))
  return { workspace, application, complete, partNumber,
    revoke() {
      projection = projectLocalCatalog({
        summary: { ...summary, generation: 8, snapshotKey: 'revoked' },
        parts: [{ ...unchanged, usage: 'reference' }], blockedKeys: []
      })
    }
  }
}

it('persists a 1.0 verified selection only after exact native detail and then releases the run lease', async () => {
  const { application, workspace, complete, partNumber } = applicationHarness()
  invokeNative.mockReset().mockImplementation(async (command) => {
    if (command === 'catalog_local_hold') return 'accepted'
    if (command === 'catalog_local_part') return complete
  })
  const { rowId } = await application.submit({ kind: 'parse', partNumber, category: 'resistor' })
  const [candidate] = await application.page(rowId, 0, 10)
  expect(candidate.eligibleForVerifiedSelection).toBe(true)
  expect(candidate.fact.evidence.catalogDetail).toBeUndefined()
  await application.applyVerified(rowId, candidate)
  expect(workspace.current.rows[0].selection).toMatchObject({
    trust: 'catalog-verified', fact: { source: 'catalog-local', evidence: { catalogDetail: complete } }
  })
  expect(invokeNative).toHaveBeenCalledWith('catalog_local_part', {
    expectedGeneration: 7, partKey: complete.partKey, packageId: 'tools', version: 'v1', archiveSha256: SHA
  })
  await application.release(rowId)
  expect(invokeNative).toHaveBeenCalledWith('catalog_local_release', { token: 'accepted' })
})

it('rejects a late exact-detail response after local authorization is revoked', async () => {
  const { application, workspace, complete, partNumber, revoke } = applicationHarness()
  let resolveDetail!: (detail: LocalCatalogDetail) => void
  let detailStarted!: () => void
  const started = new Promise<void>(resolve => { detailStarted = resolve })
  invokeNative.mockReset().mockImplementation(async (command) => {
    if (command === 'catalog_local_hold') return 'revoked'
    if (command === 'catalog_local_part') {
      detailStarted()
      return new Promise<LocalCatalogDetail>(resolve => { resolveDetail = resolve })
    }
  })
  const { rowId } = await application.submit({ kind: 'parse', partNumber, category: 'resistor' })
  const [candidate] = await application.page(rowId, 0, 10)
  const confirming = application.applyVerified(rowId, candidate)
  const rejected = expect(confirming).rejects.toThrow('catalog-local-refresh-required')
  await started
  revoke()
  resolveDetail(complete)
  await rejected
  expect(workspace.current.rows[0].selection).toBeNull()
  await application.release(rowId)
})

describe('Catalog 1.0 synthetic resistor cohorts and evidence gates', () => {
  it('keeps all 14 synthetic draft resistors out of verified selection', async () => {
    const drafts = syntheticDraftResistorCohort()
    expect(drafts).toHaveLength(14)
    const { snapshot } = syntheticCatalogSnapshot(drafts, { generation: 11 })
    const projection = projectLocalCatalog(snapshot)
    expect(projection.facts).toHaveLength(14)
    for (const fact of projection.facts) {
      expect(mayAuthorizeLocalCatalog(fact)).toBe(false)
      expect(hasVerifiedLocalCatalogFact(fact)).toBe(false)
    }

    const engine = new BusinessEngine(materialRules)
    const view = await engine.run({
      id: 'draft-resistor-cohort',
      input: {
        kind: 'form',
        input: {
          category: 'resistor',
          fields: { resistance: '100Ω', package: '0603', tolerance: '1%', power: '0.1W', voltage: '', raw: '' }
        }
      },
      facts: projection.facts,
      catalogRules: projection.rules,
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      budgetMs: 10_000
    }, { aborted: false })
    const localRows = engine.page(view.id, 0, 100).filter((d) => d.fact.source === 'catalog-local')
    expect(localRows.length).toBeGreaterThan(0)
    expect(localRows.every((d) => d.eligibleForVerifiedSelection === false)).toBe(true)
  })

  it('requires exact document sha256, matching mfr, docId and full field coverage across 11 verified resistors', async () => {
    const cohort = syntheticVerifiedResistorCohort()
    expect(cohort).toHaveLength(11)
    const { snapshot, call } = syntheticCatalogSnapshot(cohort, { generation: 12 })
    const projection = projectLocalCatalog(snapshot)
    expect(projection.facts).toHaveLength(11)

    for (const [index, fact] of projection.facts.entries()) {
      expect(mayAuthorizeLocalCatalog(fact)).toBe(true)
      // Slim Worker row alone never satisfies verified hydration
      expect(hasVerifiedLocalCatalogFact(fact)).toBe(false)
      const hydrated = await hydrateLocalCatalogFact(fact, call)
      expect(hasVerifiedLocalCatalogFact(hydrated)).toBe(true)
      const hydratedDetail = hydrated.evidence.catalogDetail as LocalCatalogDetail
      const specKeys = Object.keys((hydratedDetail.record.specs ?? {}) as Record<string, unknown>)
      const evidence = (hydratedDetail.record.evidence as Array<{ docId: string; coveredFields: string[]; needsRecheck: boolean }>)[0]
      expect(hydratedDetail.documents[0]).toMatchObject({
        id: evidence.docId,
        mfr: hydratedDetail.record.mfr,
        fileSha256: expect.stringMatching(/^[a-f0-9]{64}$/)
      })
      expect(evidence.needsRecheck).toBe(false)
      for (const key of specKeys) expect(evidence.coveredFields).toContain(`specs.${key}`)
      expect(cohort[index].detail.partKey).toBe(hydratedDetail.partKey)
    }

    // Negative evidence gates: missing docId, wrong mfr, fake sha256, recheck flag, missing coverage
    const sampleFact = projection.facts[0]
    const validDetail = cohort[0].detail
    const validEv = (validDetail.record.evidence as Array<Record<string, unknown>>)[0]
    const invalidDetails: LocalCatalogDetail[] = [
      { ...validDetail, documents: [] },
      { ...validDetail, documents: [{ ...validDetail.documents[0], mfr: 'other-mfr' }] },
      { ...validDetail, documents: [{ ...validDetail.documents[0], fileSha256: 'not-a-sha256' }] },
      { ...validDetail, record: { ...validDetail.record, verification: undefined } },
      { ...validDetail, record: { ...validDetail.record, evidence: [{ ...validEv, docId: 'missing-doc' }] } },
      { ...validDetail, record: { ...validDetail.record, evidence: [{ ...validEv, needsRecheck: true }] } },
      { ...validDetail, record: { ...validDetail.record, evidence: [{ ...validEv, coveredFields: ['specs.resistanceOhm'] }] } }
    ]
    for (const bad of invalidDetails) {
      expect(hasLocalCatalogEvidence(bad)).toBe(false)
      await expect(hydrateLocalCatalogFact(sampleFact, mock(() => bad))).rejects.toThrow('catalog-local-evidence-invalid')
    }
  })

  it('hydrates GR0603F100RT5G00 through MaterialApplication, guards late detail after revocation and releases lease', async () => {
    const cohort = syntheticVerifiedResistorCohort()
    const targetPair = cohort.find((pair) => pair.item.record.mpn === 'GR0603F100RT5G00')
    expect(targetPair).toBeDefined()
    if (!targetPair) throw new Error('expected GR0603F100RT5G00 in synthetic cohort')

    const current = projectLocalCatalog(syntheticCatalogSnapshot(cohort, { generation: 21 }).snapshot)
    const engine = new BusinessEngine(materialRules)
    const workspace = new WorkbenchSession()
    const computation: BusinessComputationPort = {
      run: async (run) => engine.run(run, { aborted: false }),
      verifyTarget: async (id, pn) => engine.verifyTarget(id, pn),
      page: async (...args) => engine.page(...args),
      displayPage: async (...args) => engine.displayPage(...args),
      opaquePage: async (...args) => engine.opaquePage(...args),
      catalogDetails: async (...args) => engine.catalogDetails(...args),
      release: async (id) => engine.release(id),
      cancel() {}
    }
    const application = new MaterialApplication(workspace, computation, () => ({
      facts: current.facts,
      catalogRules: current.rules,
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      recommendation: { revision: 0, config: defaultAutoRecommendationConfig() },
      recommendationNamespace: { kind: 'bundled' }
    }))

    invokeNative.mockReset().mockImplementation(async (command) => {
      if (command === 'catalog_local_hold') return 'gr-lease-21'
      if (command === 'catalog_local_part') return targetPair.detail
    })
    const { rowId } = await application.submit({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '100Ω', package: '0603', tolerance: '1%', power: '0.1W', voltage: '', raw: '' }
      }
    })
    const matches = (await application.page(rowId, 0, 100)).filter((d) => d.fact.entry.partNumber === 'GR0603F100RT5G00')
    expect(matches).toHaveLength(1)
    expect(matches[0].eligibleForVerifiedSelection).toBe(true)

    const details = await application.catalogDetails(rowId, matches[0].fact.identity)
    expect(details.items[0].state).toBe('matched')
    expect(details.items[0].fields.find((f) => f.field === 'package')).toMatchObject({
      rule: '0603',
      fact: 'EIA-0603',
      state: 'matched'
    })

    await application.applyVerified(rowId, matches[0])
    expect(workspace.current.rows[0].selection?.fact.evidence.catalogDetail).toEqual(targetPair.detail)
    await application.release(rowId)
    expect(invokeNative).toHaveBeenCalledWith('catalog_local_release', { token: 'gr-lease-21' })
  })

  it('rejects legacy origins, null archiveSha256, legacy manufacturer paths and legacy-lite-file selection grants', () => {
    expect(() => localCatalogPartKey('legacy/file/5', 'R0603')).toThrow('catalog-local-invalid')
    const baseMount = {
      packageId: 'acme',
      version: 'v1',
      archiveSha256: SHA,
      sourceId: 'external:acme',
      usage: 'reference' as const,
      enabled: true,
      priority: 0,
      generatedAt: '2026-12-19T00:00:00Z',
      partCount: 1,
      origin: 'external' as const
    }
    const baseSummary = {
      protocolVersion: 'derate.catalog/1.0',
      generation: 1,
      mounts: [baseMount],
      history: [],
      counts: { verified: 1, draft: 0, tombstone: 0 },
      snapshotKey: 'k', projectionBytes: 200
    }
    expect(localCatalogSummary({ ...baseSummary, legacyDetected: true }).legacyDetected).toBe(true)
    expect(() =>
      localCatalogSummary({ ...baseSummary, mounts: [{ ...baseMount, origin: 'legacy-file' }] })
    ).toThrow('catalog-local-invalid')
    expect(() =>
      localCatalogSummary({ ...baseSummary, mounts: [{ ...baseMount, origin: 'legacy-seed' }] })
    ).toThrow('catalog-local-invalid')
    expect(() =>
      localCatalogSummary({ ...baseSummary, mounts: [{ ...baseMount, archiveSha256: null }] })
    ).toThrow('catalog-local-invalid')
    expect(() =>
      localCatalogSummary({
        ...baseSummary,
        mounts: [{ ...baseMount, packageId: 'legacy-lite-file', usage: 'selection' }]
      })
    ).toThrow('catalog-local-invalid')
  })
})
