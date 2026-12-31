import { describe, it, expect, vi } from 'vitest'
import type { LocalCatalogDetail } from '@/features/catalog-records/local-catalog'

const nativeDetails = vi.hoisted(() => new Map<string, LocalCatalogDetail>())
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'catalog_local_hold') return 'test-lease'
    if (cmd === 'catalog_local_release') return null
    if (cmd === 'catalog_local_part') {
      const key = `${args?.partKey ?? ''}:${args?.packageId ?? ''}:${args?.version ?? ''}:${args?.archiveSha256 ?? ''}`
      const detail = nativeDetails.get(key)
      if (!detail) throw new Error('catalog-part-not-found:' + key)
      return detail
    }
    return null
  })
}))

import { businessSelectionOutput } from '@/features/materials/selection-output'
import { MaterialApplication } from '@/features/materials/material-application'
import { bomRowReviewIssues } from '@/features/materials/bom-row-review'
import { structuredReviewKey } from '@/features/materials/bom-review-groups'
import { WorkbenchSession } from '@/features/materials/workbench-session'
import { BusinessEngine } from '@/features/materials/engine'
import type { BusinessComputationPort } from '@/features/materials/worker-client'
import type { BusinessRunView } from '@/features/materials/engine'
import type { BusinessDecision, BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { createManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import {
  autoRecommendationIdentityForEntry,
  canonicalizeAutoRecommendationConfig,
  defaultAutoRecommendationConfig,
  type AutoRecommendationNamespace,
  type AutoRecommendationSnapshot
} from '@/features/materials/part-number/auto-recommendation-preferences'
import { catalogFactFixture, catalogFactsFromPairs, catalogPairFixture } from '../catalog/record-fixture'
import { parseImport } from '@/features/materials/files/parser'
function harness(
  onStart?: (count: number) => void,
  initial?: AutoRecommendationSnapshot,
  namespace?: AutoRecommendationNamespace,
  facts: readonly BusinessFact[] = [],
  registry = createRuleRegistry([cctcRule, createGrAgRule('GR'), createGrAgRule('AG')])
) {
  let count = 0
  const workspace = new WorkbenchSession()
  const engine = new BusinessEngine(registry)
  const signals = new Map<string, { aborted: boolean }>()
  const computation: BusinessComputationPort = {
    verifyTarget: async (id, pn) => engine.verifyTarget(id, pn),
    run: async (request) => {
      const signal = { aborted: false }
      signals.set(request.id, signal)
      const pending = engine.run(request, signal)
      onStart?.(++count)
      try {
        return await pending
      } finally {
        signals.delete(request.id)
      }
    },
    page: async (...args) => engine.page(...args),
    displayPage: async (...args) => engine.displayPage(...args),
    opaquePage: async (...args) => engine.opaquePage(...args),
    release: async (id) => engine.release(id),
    cancel: (id) => {
      const signal = signals.get(id)
      if (signal) signal.aborted = true
    }
  }
  let catalogRules: import('@/features/catalog-records/local-catalog-projection').LocalCatalogRules | undefined
  let recommendation = initial ?? { revision: 0, config: defaultAutoRecommendationConfig() }
  const application = new MaterialApplication(workspace, computation, () => ({
    facts,
    catalogRules,
    policy: createManufacturerPolicySnapshot(
      workspace.current.settings.enabled,
      workspace.current.settings.revision
    ),
    preferredManufacturers: workspace.current.settings.preferred,
    recommendation,
    recommendationNamespace: namespace ?? { kind: 'bundled' }
  }))
  return {
    workspace,
    application,
    engine,
    computation,
    setCatalogRules: (next: typeof catalogRules) => { catalogRules = next },
    setRecommendation: (next: AutoRecommendationSnapshot) => {
      recommendation = next
    }
  }
}
const source = {
  id: 'bom-source',
  name: '物料.csv',
  sha256: 'c'.repeat(64),
  format: 'csv',
  evidence: {}
}
const sheet = () =>
  parseImport(
    new TextEncoder().encode('阻值,封装,精度,数量\n1kΩ,0603,±1%,2\n2kΩ,0603,±1%,3\n0R,0603,±1%,0'),
    'csv'
  )
describe('application uses real rule/evaluation core for every durable entry', () => {
  it('runs an entire BOM under one bounded job and persists requests and source identities without full pools', async () => {
    const { workspace, application } = harness()
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    expect(await application.runRows(ids)).toEqual({ processed: 3, blocked: 0, cancelled: false })
    expect(workspace.current.jobs).toHaveLength(1)
    expect(workspace.current.jobs[0].state).toBe('completed')
    expect(workspace.current.rows.map((row) => row.source.rowNumber)).toEqual([2, 3, 4])
    expect(workspace.current.rows.map((row) => row.request?.coreValue)).toEqual([1000, 2000, 0])
    const last = workspace.current.rows[2]
    expect(last.lastRun?.summary.complete).toBe(true)
    const candidates = await application.page(ids[2], 0, 100)
    expect(candidates.map((candidate) => candidate.fact.entry.partNumber)).toContain(
      'GR0603F0RT5G00'
    )
    await application.saveDraft(ids[2], candidates[0], '保留零欧手工选择')
    expect(workspace.current.rows[2].selection).toMatchObject({
      userSelection: 'selected',
      trust: 'unverified',
      recommended: false,
      request: { coreValue: 0 },
      fact: { source: 'rule-generated' }
    })
    expect(JSON.stringify(workspace.current)).not.toContain('"candidates"')
    expect(workspace.current.rows.every((row) => row.lastRun?.state === 'completed')).toBe(true)
  })
  it('retires an unpublished run when its result cannot enter the session', async () => {
    const { application, computation, engine } = harness()
    const run = computation.run
    computation.run = async (request) => ({ ...(await run(request)), diagnostics: [Infinity] })
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    await expect(application.runRows(ids)).rejects.toThrow('session-value-invalid')
    expect(application.view(ids[0])).toBeNull()
    expect(engine.poolUsage).toEqual({ bytes: 0, candidates: 0 })
  })
  it('does not report a non-blocked partial computation as a completed BOM job', async () => {
    const { workspace, application, computation } = harness()
    const run = computation.run
    computation.run = async (...args) => ({ ...await run(...args), complete: false, blocked: false })
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    await application.runRows(ids.slice(0, 1))
    expect(workspace.current.rows[0].lastRun?.state).toBe('partial')
    expect(workspace.current.jobs[0]).toMatchObject({
      state: 'partial', summary: { complete: false, partial: 1, completed: 0, total: 1 }
    })
  })
  it('separates a blocked result from completed and partial rows', async () => {
    const { workspace, application, computation } = harness()
    const run = computation.run
    let index = 0
    computation.run = async (...args) => {
      const view = await run(...args)
      switch (index++) {
        case 0: return { ...view, blocked: true, complete: true }
        case 1: return { ...view, blocked: false, complete: false }
        default: return view
      }
    }
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    const result = await application.runBomBatch('', null, ids)
    expect(result.summary).toEqual({
      total: 3, completed: 1, partial: 1, blocked: 1, failed: 0, cancelled: 0, unprocessed: 0, complete: false
    })
    expect(workspace.current.jobs[0]).toMatchObject({ state: 'partial', summary: result.summary })
    expect(workspace.current.rows.map((row) => row.lastRun?.summary.outcome)).toEqual(['blocked', 'partial', 'completed'])
    expect(await application.autoApply(ids[0], 'bom-default')).toMatchObject({ outcome: 'blocked' })
    expect(await application.autoApply(ids[1], 'bom-default')).toMatchObject({ outcome: 'blocked' })
  })
  it('reports a worker exception and untouched tail separately and retries the same physical rows', async () => {
    const { workspace, application, computation } = harness()
    const run = computation.run
    const fault = new Error('worker-fault')
    let calls = 0
    computation.run = async (...args) => {
      if (++calls === 2) throw fault
      return run(...args)
    }
    const imported = (await application.importSheet(source, await sheet(), 'resistor')).slice(0, 1)
    const text = '  1kΩ 0603 ±1%  \n\n  1kΩ 0603 ±1%  '
    const before = await application.runBomBatch(text, 'resistor', imported)
    expect(before.failure?.cause).toBe(fault)
    expect(before.summary).toEqual({
      total: 3, completed: 1, partial: 0, blocked: 0, failed: 1, cancelled: 0, unprocessed: 1, complete: false
    })
    expect(workspace.current.jobs[0]).toMatchObject({ state: 'failed', rowIds: before.rowIds, summary: before.summary })
    const byId = new Map(workspace.current.rows.map((row) => [row.id, row]))
    expect(before.rowIds.map((id) => byId.get(id)?.lastRun?.state)).toEqual(['completed', 'failed', 'interrupted'])
    expect(before.rowIds.map((id) => byId.get(id)?.source.rowNumber)).toEqual([1, 3, 2])
    expect(byId.get(before.rowIds[1])?.source.input).toMatchObject({ input: { text: '  1kΩ 0603 ±1%  ' } })
    const retried = await application.runBomBatch(text, 'resistor', imported)
    expect(retried.rowIds).toEqual(before.rowIds)
    expect(retried.summary).toMatchObject({ total: 3, completed: 3, complete: true })
    expect(workspace.current.rows).toHaveLength(5)
    expect(workspace.current.jobs).toHaveLength(2)
  })
  it('counts cancelled current and remaining rows once whether the worker returns or rejects', async () => {
    const { workspace, application, computation } = harness()
    const run = computation.run
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    await application.runRows(ids)
    let calls = 0
    for (const abortRejects of [true, false]) {
      calls = 0
      computation.run = async (...args) => {
        if (++calls !== 2) return run(...args)
        application.cancelAll()
        if (abortRejects) throw new Error('cancelled')
        return run(...args)
      }
      const result = await application.runBomBatch('', null, ids)
      expect(result.cancelled).toBe(true)
      expect(result.failure).toBeUndefined()
      expect(result.summary).toEqual({
        total: 3, completed: 1, partial: 0, blocked: 0, failed: 0, cancelled: 2, unprocessed: 0, complete: false
      })
      expect(workspace.current.rows.map((row) => row.lastRun?.state)).toEqual(['completed', 'cancelled', 'cancelled'])
      expect(workspace.current.jobs.at(-1)).toMatchObject({ state: 'cancelled', summary: result.summary })
      expect(await application.autoApply(ids[2], 'bom-default')).toEqual({ outcome: 'blocked', checked: 0 })
    }
  })
  it('does not call a visually finished batch complete if aborted while retiring its previous result', async () => {
    const { workspace, application, computation } = harness()
    const ids = (await application.importSheet(source, await sheet(), 'resistor')).slice(0, 1)
    await application.runRows(ids)
    const release = computation.release
    computation.release = async (id) => {
      application.cancelAll()
      await release(id)
    }
    expect(await application.runRows(ids)).toEqual({ processed: 1, blocked: 0, cancelled: true })
    expect(workspace.current.jobs.at(-1)).toMatchObject({
      state: 'cancelled', summary: { total: 1, completed: 1, cancelled: 0, unprocessed: 0, complete: false }
    })
  })
  it('clear cancels the actual active computation and prevents later BOM rows from restoring data', async () => {
    let entered!: () => void
    const active = new Promise<void>((resolve) => {
      entered = resolve
    })
    const { workspace, application } = harness((count) => {
      if (count === 2) entered()
    })
    const ids = await application.importSheet(source, await sheet(), 'resistor')
    const running = application.runRows(ids)
    const rejected = expect(running).rejects.toThrow()
    await active
    await application.clear()
    await rejected
    expect(workspace.current.rows).toEqual([])
  })
  it('app-exit dispose blocks a late worker result from writing back to the shared workspace', async () => {
    const { workspace, application } = harness((count) => {
      if (count === 1) application.dispose()
    })

    const running = application.submit({ kind: 'text', category: 'resistor', text: '1kΩ 0603 ±1%' })
    await expect(running).rejects.toThrow()
    // 应用退出后不允许 :finish / :error 污染工作区：running 任务保持原状，行未写入计算结果。
    // 普通页面导航不再调用 dispose，运行任务随应用生命周期继续。
    expect(workspace.current.jobs.some((job) => job.state === 'running')).toBe(true)
    expect(workspace.current.rows.every((row) => !row.lastRun)).toBe(true)
    expect(workspace.current.rows.every((row) => row.selection === null)).toBe(true)
  })
  it('does not use a previously displayed candidate after its owned pool is released', async () => {
    const { workspace, application } = harness()
    const { rowId } = await application.submit({
      kind: 'text',
      category: 'resistor',
      text: '1kΩ 0603 ±1%'
    })
    const candidate = (await application.page(rowId, 0, 1))[0]
    await application.release(rowId)
    await expect(application.saveDraft(rowId, candidate, 'obsolete page')).rejects.toThrow(
      'row-pool-not-loaded'
    )
    expect(workspace.current.rows[0].selection).toBeNull()
  })
})

// ── 候选偏好契约：应用编排消费 all/selected，偏好不进入 evaluator ──
const bundledEntry = (overrides: Partial<PartDatabaseEntry> = {}): PartDatabaseEntry => ({
  partNumber: 'PN',
  manufacturer: 'GiantOhm (鼎声)',
  category: 'resistor',
  series: 'GR',
  description: '',
  keywords: [],
  specs: {},
  ...overrides
})
const catalogNamespace: AutoRecommendationNamespace = {
  kind: 'bundled'
}
/** 带 Catalog 1.0 localCatalog 身份的 MLCC 条目：厂家/系列/介质逐层身份，不读 PN。 */
const catalogEntry = (overrides: Partial<PartDatabaseEntry> = {}): PartDatabaseEntry => ({
  ...bundledEntry({
    category: 'mlcc',
    manufacturer: 'CCTC',
    series: 'TCC',
    specs: { dielectric: 'X7R' }
  }),
  localCatalog: {
    partKey: 'cctc:' + (overrides.partNumber ?? 'PN'),
    manufacturerSlug: 'cctc',
    sourceId: 'src-cctc',
    series: 'tcc',
    seriesName: 'TCC',
    manufacturerConflict: false
  },
  catalogFacts: {
    dielectric: { code: 'X7R', standard: 'EIA' }
  } as unknown as PartDatabaseEntry['catalogFacts'],
  ...overrides
})
function catalogDecision(id: string, entryValue: PartDatabaseEntry): BusinessDecision {
  const mfr =
    entryValue.localCatalog?.manufacturerSlug ??
    (entryValue.category === 'mlcc' ? 'cctc' : entryValue.category === 'inductor' ? 'scientic' : 'giantohm')
  const basePair = catalogPairFixture(entryValue.category)
  const baseSpecs = (basePair.detail.record.specs ?? {}) as Record<string, unknown>
  const specs =
    entryValue.category === 'mlcc' && entryValue.specs.dielectric
      ? { ...baseSpecs, dielectric: entryValue.specs.dielectric }
      : baseSpecs
  const { fact, pair } = catalogFactFixture(entryValue.category, 0, {
    hydrated: false,
    overrides: {
      mfr,
      manufacturerName: entryValue.manufacturer,
      mpn: entryValue.partNumber,
      series: entryValue.localCatalog?.series ?? (entryValue.series ? entryValue.series.toLowerCase() : undefined),
      seriesName: entryValue.localCatalog?.seriesName ?? (entryValue.series || undefined),
      packageId: 'pkg-' + mfr,
      version: 'v-' + id,
      archiveSha256: 'd'.repeat(64),
      specs
    }
  })
  const detailKey = `${pair.detail.partKey}:${pair.detail.packageId}:${pair.detail.version}:${pair.detail.archiveSha256 ?? ''}`
  nativeDetails.set(detailKey, pair.detail)
  return {
    fact,
    comparison: {
      hardMatched: true,
      capabilityReasons: [],
      specMatch: { score: 1, breakdown: [] }
    } as unknown as BusinessDecision['comparison'],
    compatible: true,
    relevance: 'strong',
    textScore: 1,
    eligibleForVerifiedSelection: true,
    automaticApplication: false
  }
}
const selectedConfig = (
  category: 'resistor' | 'mlcc',
  identity: ReturnType<typeof autoRecommendationIdentityForEntry>,
  seriesKeys: string[],
  dielectrics: Record<string, string[]> = {}
): AutoRecommendationSnapshot => {
  const config = canonicalizeAutoRecommendationConfig({
    ...defaultAutoRecommendationConfig(),
    [category]: {
      [identity.manufacturerKey!]: {
        mode: 'selected',
        seriesKeys,
        seriesDielectricKeys: dielectrics
      }
    }
  })!
  return { revision: 7, config }
}
/** 受控 computation：不跑真实规则，只返回固定完整池，隔离偏好消费这一层。 */
function preferenceHarness(opts: {
  decisions: readonly BusinessDecision[]
  facts?: readonly BusinessFact[]
  recommendation?: AutoRecommendationSnapshot
  namespace?: AutoRecommendationNamespace
  request?: CandidateRequest
  beforeApply?: ()=>Promise<void>
}) {
  const workspace=new WorkbenchSession()
  if(opts.beforeApply){const apply=workspace.applyVerified.bind(workspace);vi.spyOn(workspace,'applyVerified').mockImplementation(async(...args)=>{await opts.beforeApply!();return apply(...args)})}
  const baseView: BusinessRunView = {
    id: 'view',
    request: opts.request ?? { category: 'mlcc', coreValue: 1e-7, textTokens: [], capability: { voltage: 16 } },
    blocked: false,
    complete: true,
    totalCount: opts.decisions.length,
    availableCount: opts.decisions.length,
    opaqueCount: 0,
    evaluatedCount: opts.decisions.length,
    diagnostics: [],
    ruleEvidence: [],
    inputEvidence: {}
  }
  const computation: BusinessComputationPort = {
    verifyTarget: async (_id, partNumber) => {
      const matches = opts.decisions.filter((candidate) =>
        candidate.fact.source === 'catalog-local'
          ? candidate.fact.entry.partNumber === partNumber
          : candidate.fact.entry.partNumber.toUpperCase() === partNumber.toUpperCase()
      )
      if (matches.length !== 1)
        throw new Error(matches.length ? 'target-identity-ambiguous' : 'target-rule-unsupported')
      return matches[0]
    },
    run: async (run) => ({ ...baseView, id: run.id }),
    page: async (_id, offset, limit) => Object.freeze(opts.decisions.slice(offset, offset + limit)),
    displayPage: async () => {
      throw new Error('unused-display-operation')
    },
    opaquePage: async () => [],
    release: async () => {},
    cancel: () => {}
  }
  let recommendation = opts.recommendation ?? {
    revision: 0,
    config: defaultAutoRecommendationConfig()
  }
  const application = new MaterialApplication(workspace, computation, () => ({
    facts: opts.facts ?? opts.decisions.map((decision) => decision.fact),
    policy: createManufacturerPolicySnapshot(
      workspace.current.settings.enabled,
      workspace.current.settings.revision
    ),
    preferredManufacturers: workspace.current.settings.preferred,
    recommendation,
    recommendationNamespace: opts.namespace ?? { kind: 'bundled' }
  }))
  return {
    workspace,
    application,
    computation,
    setRecommendation: (next: AutoRecommendationSnapshot) => {
      recommendation = next
    }
  }
}
async function submitted(h: ReturnType<typeof preferenceHarness>): Promise<string> {
  const { rowId } = await h.application.submit(
    { kind: 'text', category: 'mlcc', text: '100nF 0603 X7R' },
    {} as Record<string, unknown>
  )
  return rowId
}
describe('候选偏好承接（每次提交捕获快照，标签/默认选择/自动应用一致）', () => {
  it('自定义空系列或空介质不参与自动推荐，且不改变候选集合与人工选择资格', async () => {
    const resistor = bundledEntry()
    const mlcc = bundledEntry({
      category: 'mlcc',
      manufacturer: 'CCTC',
      series: 'TCC',
      specs: { dielectric: 'X7R' }
    })
    const decisions = [catalogDecision('r', resistor), catalogDecision('m', mlcc)]
    const rId = autoRecommendationIdentityForEntry(decisions[0].fact.entry, catalogNamespace)
    const mId = autoRecommendationIdentityForEntry(decisions[1].fact.entry, catalogNamespace)
    // 电阻自定义空系列；MLCC 选中系列但介质集合为空。
    const config = canonicalizeAutoRecommendationConfig({
      ...defaultAutoRecommendationConfig(),
      resistor: {
        [rId.manufacturerKey!]: { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
      },
      mlcc: {
        [mId.manufacturerKey!]: {
          mode: 'selected',
          seriesKeys: [mId.seriesKey!],
          seriesDielectricKeys: {}
        }
      }
    })!
    const h = preferenceHarness({ decisions, recommendation: { revision: 7, config }, namespace: catalogNamespace })
    const rowId = await submitted(h)
    expect(h.application.recommendationFor(rowId, decisions[0]).allowed).toBe(false)
    expect(h.application.recommendationFor(rowId, decisions[1]).allowed).toBe(false)
    // 候选集合/顺序不变（偏好不进入 evaluator、不只降格为排序）。
    expect((await h.application.page(rowId, 0, 20)).map((d) => d.fact.identity)).toEqual(
      decisions.map((d) => d.fact.identity)
    )
    // 自动应用不选中任何候选。
    expect(await h.application.autoApply(rowId)).toEqual({ outcome: 'exhausted', checked: 2 })
    expect(h.workspace.current.rows[0].selection).toBeNull()
    // 人工选入被偏好排除的候选仍可用（人工资格不变）。
    await h.application.saveDraft(rowId, decisions[0], '用户手工选入')
    expect(h.workspace.current.rows[0].selection).toMatchObject({
      userSelection: 'selected',
      trust: 'unverified',
      manual: true,
      recommended: false
    })
    expect(h.workspace.current.rows[0].selection?.autoRecommendation).toBeUndefined()
    expect(h.workspace.current.rows[0].selection?.fact.identity).toBe(decisions[0].fact.identity)
  })
  it('MLCC 按 namespace/厂家/系列与逐系列介质匹配，自动应用与标签共用本次捕获', async () => {
    const x7r = catalogEntry()
    const x5r = catalogEntry({
      partNumber: 'PN-X5R',
      specs: { dielectric: 'X5R' },
      catalogFacts: {
        dielectric: { code: 'X5R', standard: 'EIA' }
      } as unknown as PartDatabaseEntry['catalogFacts']
    })
    const otherSeries = catalogEntry({
      partNumber: 'PN-OTHER',
      series: 'OTHER',
      localCatalog: {
        partKey: 'cctc:PN-OTHER',
        manufacturerSlug: 'cctc',
        sourceId: 'src-cctc',
        series: 'other',
        seriesName: 'OTHER',
        manufacturerConflict: false
      }
    })
    const decisions = [catalogDecision('x5r', x5r), catalogDecision('x7r', x7r)]
    const identity = autoRecommendationIdentityForEntry(decisions[1].fact.entry, catalogNamespace)
    // namespace 被纳入身份：catalog 键与 bundled 键不同。
    expect(identity.manufacturerKey).toContain('catalog')
    expect(identity.manufacturerKey).not.toBe(
      autoRecommendationIdentityForEntry(
        bundledEntry({ category: 'mlcc', manufacturer: 'CCTC', series: 'TCC', specs: { dielectric: 'X7R' } }),
        { kind: 'bundled' }
      ).manufacturerKey
    )
    const config = selectedConfig('mlcc', identity, [identity.seriesKey!], {
      [identity.seriesKey!]: [identity.dielectricKey!]
    })
    const h = preferenceHarness({ decisions, recommendation: config, namespace: catalogNamespace })
    const rowId = await submitted(h)
    expect(h.application.recommendationFor(rowId, decisions[0]).allowed).toBe(false)
    expect(h.application.recommendationFor(rowId, decisions[1]).allowed).toBe(true)
    expect(
      h.application.recommendationFor(rowId, catalogDecision('other', otherSeries)).allowed
    ).toBe(false)
    // 自动应用按完整池原顺序跳过不匹配的介质，选中 X7R（不只是排序）。
    expect(await h.application.autoApply(rowId)).toEqual({ outcome: 'selected', checked: 2 })
    expect(h.workspace.current.rows[0].selection?.fact.identity).toBe(decisions[1].fact.identity)
    expect(h.workspace.current.rows[0].selection?.autoRecommendation).toMatchObject({
      revision: 7,
      allowed: true
    })
  })
  it('偏好 revision 变化只取消尚未发布的旧自动决定，不追溯重算历史结果', async () => {
    const decisions = [catalogDecision('x7r', catalogEntry())]
    const identity = autoRecommendationIdentityForEntry(decisions[0].fact.entry, catalogNamespace)
    const config = selectedConfig('mlcc', identity, [identity.seriesKey!], {
      [identity.seriesKey!]: [identity.dielectricKey!]
    })
    const h = preferenceHarness({ decisions, recommendation: config, namespace: catalogNamespace })
    const rowId = await submitted(h)
    // 设置变更后，已捕获的标签仍按提交时偏好展示，历史不重算。
    h.setRecommendation({ revision: 8, config: config.config })
    expect(h.application.recommendationFor(rowId, decisions[0]).allowed).toBe(true)
    expect(h.application.recommendationRevision(rowId)).toBe(7)
    // 但旧的未发布自动决定被取消；重新查询可采用新偏好。
    await expect(h.application.autoApply(rowId)).rejects.toThrow(
      'preference-changed-rerun-required'
    )
  })
})

// ── 正式界面恢复：多目标追加 / 活动选型退出 / 历史保全 ──
describe('Workspace selection rows support restored multi-target and removal', () => {
  const decisions = (count = 2) =>
    Array.from({ length: count }, (_, i) =>
      catalogDecision('d' + i, catalogEntry({ partNumber: 'PN-' + i }))
    )
  it('adds multiple checked targets as independent rows without changing the source query row', async () => {
    const list = decisions()
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const source = await submitted(h)
    const first = await h.application.addSelection(source, list[0], '加入第一条')
    const second = await h.application.addSelection(source, list[1], '加入第二条')
    const rows = h.workspace.current.rows
    expect(rows).toHaveLength(3)
    expect(rows.find((row) => row.id === source)?.selection).toBeNull()
    const derived = rows.filter((row) => typeof row.source.selectionOf === 'string')
    expect(derived.map((row) => row.id)).toEqual([first, second])
    expect(derived.map((row) => row.source.selectionOf)).toEqual([source, source])
    expect(derived.map((row) => row.selection?.trust)).toEqual(['unverified', 'unverified'])
    expect(derived.every((row) => !('receiptId' in (row.selection??{})))).toBe(true)
    expect(derived.map((row) => row.selection?.fact.identity)).toEqual(list.map((d) => d.fact.identity))
  })
  it('protects confirmation history even after the pasted selection is removed', async () => {
    const list = decisions(1)
    const { application, workspace } = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const { rowIds: [id] } = await application.runBomBatch('10kΩ 0603', null, [])
    await application.saveDraft(id, list[0], '人工选择')
    await application.applyVerified(id, list[0])
    await application.removeSelection(id)
    const result = await application.runBomBatch('47kΩ 0603', null, [], { replacePasteBatch: true })
    expect(result.cancelled).toBe(true)
    expect(workspace.row(id)?.selectionHistory).toHaveLength(1)
  })
  it('removes a draft selection row but keeps the source query and a verified selection history', async () => {
    const list = decisions(1)
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const source = await submitted(h)
    const derived = await h.application.addSelection(source, list[0], '加入')
    await h.application.removeSelection(derived)
    expect(h.workspace.current.rows.map((row) => row.id)).toEqual([source])
    await h.application.saveDraft(source, list[0], '人工选择')
    await h.application.applyVerified(source, list[0])
    expect(h.workspace.current.rows[0].selection?.trust).toBe('catalog-verified')
    const receipt = h.workspace.current.rows[0].selection
    expect(receipt?.trust).toBe('catalog-verified')
    await h.application.removeSelection(source)
    const row = h.workspace.current.rows[0]
    expect(row.selection).toBeNull()
    expect(row.selectionHistory).toHaveLength(1)
    expect(row.selectionHistory?.[0].trust).toBe('catalog-verified')
    expect(row.selectionHistory?.[0]).toEqual(receipt)
    expect(row.source.input).toBeTruthy()
  })
  it('clearSelections only exits active targets and preserves rows, jobs and confirmed history', async () => {
    const list = decisions()
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const first = await submitted(h)
    const second = await submitted(h)
    // 第一条确认为当前目标，第二条保持草稿。
    await h.application.saveDraft(first, list[0], '人工选择')
    await h.application.applyVerified(first, list[0])
    await h.application.saveDraft(second, list[1], '人工选择')
    const before = h.workspace.current
    const result = await h.application.clearSelections()
    expect(result).toEqual({ removed: 2, retained: 1 })
    const after = h.workspace.current
    expect(after.rows.map((row) => row.id)).toEqual(before.rows.map((row) => row.id))
    expect(after.sources).toEqual(before.sources)
    expect(after.jobs).toEqual(before.jobs)
    expect(after.rows.every((row) => row.selection === null)).toBe(true)
    const confirmedRow = after.rows.find((row) => row.id === first)!
    expect(confirmedRow.selectionHistory?.[0].fact.identity).toBe(list[0].fact.identity)
    expect(after.rows.find((row) => row.id === second)?.selectionHistory).toBeUndefined()
  })
  it('fails explicitly when a confirmed removal would exceed the 16-entry history budget', async () => {
    const list = decisions(1)
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const source = await submitted(h)
    // 16 次替换已确认目标，恰好填满 history；当前目标仍为 confirmed。
    for (let i = 0; i < 17; i++) {
      await h.application.saveDraft(source, list[0], '人工选择 ' + i)
      await h.application.applyVerified(source, list[0])
    }
    const before = h.workspace.current
    expect(before.rows[0].selectionHistory).toHaveLength(16)
    await expect(h.application.removeSelection(source)).rejects.toThrow('selection-history-limit')
    expect(h.workspace.current).toEqual(before)
    await expect(h.application.clearSelections()).rejects.toThrow('selection-history-limit')
    expect(h.workspace.current).toEqual(before)
  })
  it('verifies a manual target against the target pool and keeps its source/request snapshot', async () => {
    const list = decisions(1)
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const target = await submitted(h)
    const targetBefore = h.workspace.current.rows.find((row) => row.id === target)!
    const found = await h.application.verifyAndApplySelection(target, 'PN-0', '人工料号验证并应用')
    const targetAfter = h.workspace.current.rows.find((row) => row.id === target)!
    expect(found.fact.identity).toBe(list[0].fact.identity)
    expect(targetAfter.source).toEqual(targetBefore.source)
    expect(targetAfter.request).toEqual(targetBefore.request)
    expect(targetAfter.lastRun).toEqual(targetBefore.lastRun)
    expect(targetAfter.selection?.trust).toBe('unverified')
    expect(targetAfter.selection?.fact.identity).toBe(list[0].fact.identity)
    expect(targetAfter.selection?.recommended).toBe(true)
  })
  it('does not promote an ineligible generated candidate through caller-provided preference', async () => {
    const generated = {
      ...catalogDecision('gen', catalogEntry({ partNumber: 'GEN' })),
      eligibleForVerifiedSelection: false
    }
    generated.fact = { ...generated.fact, source: 'rule-generated' }
    const h = preferenceHarness({ decisions: [generated], namespace: catalogNamespace })
    const rowId = await submitted(h)
    await h.application.saveDraft(rowId, generated, '人工选择', {
      revision: 0,
      allowed: true,
      key: 'k',
      reason: 'included'
    })
    expect(h.workspace.current.rows[0].selection?.recommended).toBe(false)
    expect(h.workspace.current.rows[0].selection?.autoRecommendation).toBeUndefined()
  })
})

describe('derived selection confirmation and manual target hard gate', () => {
  it.each(['remove', 'clear'] as const)(
    'retains existing confirmation history when %s exits a replaced derived draft',
    async (operation) => {
      const list = [catalogDecision('d0', catalogEntry({ partNumber: 'PN-0' }))]
      const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
      const source = await submitted(h)
      const derived = await h.application.addSelection(source, list[0], '加入')
      await h.application.applyStoredVerifiedSelection(derived)
      const confirmed = h.workspace.current.rows.find((row) => row.id === derived)!.selection!
      const draft = {...confirmed}
      // A new target decision may replace the active selection while the prior receipt is retained.
      await h.workspace.update((doc) => ({
        ...doc,
        rows: doc.rows.map((row) =>
          row.id === derived
            ? {
                ...row,
                selectionHistory: [confirmed],
                selection: { ...draft, userSelection: 'selected', trust: 'unverified' }
              }
            : row
        )
      }))
      if (operation === 'remove') await h.application.removeSelection(derived)
      else await h.application.clearSelections()
      const retained = h.workspace.current.rows.find((row) => row.id === derived)!
      expect(retained).toBeTruthy()
      expect(retained.selection).toBeNull()
      expect(retained.selectionHistory).toEqual([confirmed])
      expect(retained.source.selectionOf).toBe(source)
    }
  )
  it('confirms a derived draft through its source run and rejects once that run is replaced/released', async () => {
    const list = [
      catalogDecision('d0', catalogEntry({ partNumber: 'PN-0' })),
      catalogDecision('d1', catalogEntry({ partNumber: 'PN-1' })),
      catalogDecision('d2', catalogEntry({ partNumber: 'PN-2' }))
    ]
    const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
    const source = await submitted(h)
    const derived = await h.application.addSelection(source, list[0], '加入')
    expect(h.workspace.current.rows.find((row) => row.id === derived)?.selection?.trust).toBe(
      'unverified'
    )
    await h.application.applyStoredVerifiedSelection(derived)
    const confirmed = h.workspace.current.rows.find((row) => row.id === derived)
    expect(confirmed?.selection?.trust).toBe('catalog-verified')
    const next = await h.application.addSelection(source, list[1], '加入第二条')
    await h.application.runRow(source)
    await expect(h.application.applyStoredVerifiedSelection(next)).rejects.toThrow(
      'selection-source-run-unavailable'
    )
    const another = await h.application.addSelection(source, list[2], '加入第三条')
    await h.application.release(source)
    await expect(h.application.applyStoredVerifiedSelection(another)).rejects.toThrow(
      'selection-source-run-unavailable'
    )
  })
  it('rejects a 10k PN against a 1k BOM target instead of borrowing the source request', async () => {
    const { workspace, application } = harness()
    const target = await application.submit({
      kind: 'bom',
      input: { context: 'FULL_BOM_ROW', text: '1kΩ 0603 ±1%' }
    })
    const other = await application.submit({
      kind: 'bom',
      input: { context: 'FULL_BOM_ROW', text: '10kΩ 0603 ±1%' }
    })
    const tenK = (await application.page(other.rowId, 0, 1000)).find(
      (candidate) => candidate.compatible
    )!
    expect(tenK).toBeTruthy()
    await expect(
      application.verifyAndApplySelection(target.rowId, tenK.fact.entry.partNumber, '人工料号验证')
    ).rejects.toThrow('target-request-mismatch')
    const row = workspace.current.rows.find((item) => item.id === target.rowId)!
    expect(row.selection).toBeNull()
    expect(row.request?.coreValue).toBe(1000)
  })
  it('matches Catalog 1.0 PN identity exactly while rules keep case-insensitive matching', async () => {
    const signed = catalogDecision('signed-case', catalogEntry({ partNumber: 'CaseSensitivePN' }))
    const h = preferenceHarness({ decisions: [signed], namespace: catalogNamespace })
    const target = await submitted(h)
    await expect(
      h.application.verifyAndApplySelection(target, '\uFEFFCaseSensitivePN', '人工料号验证')
    ).rejects.toThrow('target-rule-unsupported')
    await expect(
      h.application.verifyAndApplySelection(target, 'casesensitivepn', '人工料号验证')
    ).rejects.toThrow('target-rule-unsupported')
    expect(h.workspace.current.rows[0].selection).toBeNull()
    const found = await h.application.verifyAndApplySelection(
      target,
      'CaseSensitivePN',
      '人工料号验证'
    )
    expect(found.fact.entry.partNumber).toBe('CaseSensitivePN')
    expect(h.workspace.current.rows[0].selection?.fact.identity).toBe(signed.fact.identity)

    const generated = {
      ...catalogDecision('rule-case', catalogEntry({ partNumber: 'RulePN' })),
      eligibleForVerifiedSelection: false
    }
    generated.fact = { ...generated.fact, source: 'rule-generated' }
    const rules = preferenceHarness({ decisions: [generated], namespace: catalogNamespace })
    const ruleTarget = await submitted(rules)
    const ruleFound = await rules.application.verifyAndApplySelection(
      ruleTarget,
      'rulepn',
      '人工料号验证'
    )
    expect(ruleFound.fact.identity).toBe(generated.fact.identity)
    expect(rules.workspace.current.rows[0].selection?.trust).toBe('unverified')
  })
})

describe('confirmation and context capture', () => {
  it('pins every row of one BOM run to its captured snapshot while later submissions use the replacement', async () => {
    const first = [catalogFactFixture('resistor').fact]
    const next = [catalogFactFixture('mlcc').fact]
    const options: { decisions: BusinessDecision[]; facts: readonly BusinessFact[] } = { decisions: [], facts: first }
    const h = preferenceHarness(options), original = h.computation.run
    const captured: Array<readonly BusinessFact[]> = []
    h.computation.run = async request => { captured.push(request.facts); options.facts = next; return original(request) }
    const ids = await h.application.importSheet(source, await sheet(), 'resistor')
    await h.application.runRows(ids)
    expect(captured).toHaveLength(3)
    expect(captured.every(facts => facts === first)).toBe(true)
    await submitted(h)
    expect(captured[3]).toBe(next)
  })
  it('reuses the readonly facts identity when preferences change without serializing catalog rows', async () => {
    const facts: readonly BusinessFact[] = [catalogDecision('fact', catalogEntry()).fact]
    const serialize = vi.fn(() => { throw new Error('full-catalog-serialization') })
    Object.defineProperty(facts, 'toJSON', { value: serialize })
    const h = preferenceHarness({ decisions: [], facts })
    const run = vi.spyOn(h.computation, 'run')
    await submitted(h)
    h.setRecommendation({ revision: 1, config: defaultAutoRecommendationConfig() })
    await submitted(h)
    expect(run.mock.calls.map(([request]) => request.facts)).toEqual([facts, facts])
    expect(run.mock.calls[0][0].facts).toBe(facts)
    expect(run.mock.calls[1][0].facts).toBe(facts)
    expect(serialize).not.toHaveBeenCalled()
  })

  it.each(['empty', 'draft', 'catalog-verified'] as const)('leaves the %s selection and history untouched when manual Catalog verified publication rejects', async state => {
    const decisions = [catalogDecision('old', catalogEntry()), catalogDecision('target', catalogEntry())]
    let reject = false
    const h = preferenceHarness({ decisions, beforeApply: async () => { if (reject) throw new Error('selection-rejected') } })
    const rowId = await submitted(h)
    if (state === 'draft') await h.application.saveDraft(rowId, decisions[0], 'previous choice')
    if (state === 'catalog-verified') await h.application.applyVerified(rowId, decisions[0])
    const before = h.workspace.current
    reject = true
    await expect(h.application.applyVerified(rowId, decisions[1])).rejects.toThrow('selection-rejected')
    expect(h.workspace.current).toEqual(before)
  })

  it('fences Catalog 1.0 parse autoApply when preferences change during paging and publishes when unchanged', async () => {
    const decisions = [catalogDecision('target', catalogEntry())]
    const h = preferenceHarness({ decisions, namespace: catalogNamespace })
    const { rowId } = await h.application.submit({ kind: 'parse', partNumber: decisions[0].fact.entry.partNumber })
    const page = h.computation.page
    h.computation.page = async (...args) => {
      h.setRecommendation({ revision: 1, config: defaultAutoRecommendationConfig() })
      return page(...args)
    }
    await expect(h.application.autoApply(rowId)).rejects.toThrow('preference-changed-rerun-required')
    expect(h.workspace.current.rows[0].selection).toBeNull()

    h.computation.page = page
    const { rowId: stableRowId } = await h.application.submit({ kind: 'parse', partNumber: decisions[0].fact.entry.partNumber })
    expect((await h.application.autoApply(stableRowId)).outcome).toBe('selected')
    expect(h.workspace.current.rows.find((row) => row.id === stableRowId)?.selection?.trust).toBe('catalog-verified')
  })
})

describe('automatic confirmation publication fencing', () => {
  it('does not publish after recommendation changes while verified publication is pending',async()=>{
    let release!:()=>void
    const waiting=new Promise<void>(resolve=>{release=resolve})
    const decisions=[catalogDecision('target',catalogEntry())]
    const h=preferenceHarness({decisions,namespace:catalogNamespace,beforeApply:()=>waiting})
    const rowId=await submitted(h),pending=h.application.autoApply(rowId)
    const rejected=expect(pending).rejects.toThrow('preference-changed-rerun-required')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(h.workspace.current.rows[0].selection).toBeNull()
    h.setRecommendation({revision:1,config:defaultAutoRecommendationConfig()});release()
    await rejected
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })

  it('keeps a manual choice without entering automatic publication', async () => {
    const decisions = [catalogDecision('target', catalogEntry())]
    const h = preferenceHarness({
      decisions,
      namespace: catalogNamespace,
      beforeApply: async () => {
        throw new Error('selection-rejected')
      }
    })
    const rowId = await submitted(h)
    await h.application.saveDraft(rowId, decisions[0], 'manual choice')
    const before = h.workspace.current.rows[0].selection
    expect(await h.application.autoApply(rowId)).toEqual({ outcome: 'retained', checked: 0 })
    expect(h.workspace.current.rows[0].selection).toEqual(before)
  })
})

describe('manual selection commits keep the later user choice', () => {
  it('rejects an older saveDraft after its delayed page resolves behind a newer choice', async () => {
    const a = catalogDecision('A', catalogEntry({ partNumber: 'A' })),
      b = catalogDecision('B', catalogEntry({ partNumber: 'B' }))
    const h = preferenceHarness({ decisions: [a, b], namespace: catalogNamespace })
    const rowId = await submitted(h)
    let resolve!: (value: readonly BusinessDecision[]) => void
    let pages = 0
    h.computation.page = async () =>
      ++pages === 1
        ? new Promise((done) => {
            resolve = done
          })
        : [a, b]
    const older = h.application.saveDraft(rowId, b, 'older choice')
    const rejected = expect(older).rejects.toThrow('session-selection-superseded')
    await h.application.saveDraft(rowId, a, 'new user choice')
    resolve([a, b])
    await rejected
    expect(h.workspace.current.rows[0].selection?.reason).toBe('new user choice')
  })
  it('rejects a target verification overtaken by a manual choice and performs no second pool lookup', async () => {
    const a = catalogDecision('A', catalogEntry({ partNumber: 'A' })),
      b = catalogDecision('B', catalogEntry({ partNumber: 'B' }))
    const h = preferenceHarness({ decisions: [a, b], namespace: catalogNamespace })
    const rowId = await submitted(h)
    let resolve!: (value: BusinessDecision) => void
    h.computation.verifyTarget = async () =>
      new Promise((done) => {
        resolve = done
      })
    let pages = 0
    h.computation.page = async () => {
      pages++
      return [a, b]
    }
    const older = h.application.verifyAndApplySelection(rowId, 'B', 'older target')
    const rejected = expect(older).rejects.toThrow('session-selection-superseded')
    await h.application.saveDraft(rowId, a, 'new user choice')
    resolve(b)
    await rejected
    expect(h.workspace.current.rows[0].selection?.reason).toBe('new user choice')
    expect(pages).toBe(1)
  })
})

describe('candidate pool ownership and delayed selections', () => {
  const target = () => catalogDecision('late-target', catalogEntry({ partNumber: 'LATE-TARGET' }))

  it.each(['release', 'replacement'] as const)(
    'rejects a delayed verified target after pool %s without restoring the retired run',
    async (action) => {
      const decision = target()
      const h = preferenceHarness({ decisions: [decision], namespace: catalogNamespace })
      const rowId = await submitted(h)
      const old = h.application.view(rowId)!
      let resolve!: (value: BusinessDecision) => void
      h.computation.verifyTarget = async () => new Promise((done) => { resolve = done })
      const pending = h.application.verifyAndApplySelection(rowId, 'LATE-TARGET', 'stale manual target')
      const settled = pending.then(
        () => ({ applied: true, reason: undefined }),
        (reason: unknown) => ({ applied: false, reason })
      )
      if (action === 'release') await h.application.release(rowId)
      else await h.application.runRow(rowId)
      const replacement = h.application.view(rowId)
      resolve(decision)
      const outcome = await settled
      expect(outcome.applied).toBe(false)
      expect(outcome.reason).toEqual(new Error('session-selection-superseded'))
      expect(h.application.view(rowId)).toBe(replacement)
      expect(replacement?.id).not.toBe(old.id)
      expect(h.workspace.current.rows[0].selection).toBeNull()
    }
  )

  it('rejects a delayed candidate lookup from modifying a row after its pool is released', async () => {
    const decision = target()
    const h = preferenceHarness({ decisions: [decision], namespace: catalogNamespace })
    const rowId = await submitted(h)
    let resolve!: (value: readonly BusinessDecision[]) => void
    h.computation.page = async () => new Promise((done) => { resolve = done })
    const pending = h.application.saveDraft(rowId, decision, 'stale candidate page')
    const settled = pending.then(
      () => ({ applied: true, reason: undefined }),
      (reason: unknown) => ({ applied: false, reason })
    )
    await h.application.release(rowId)
    resolve([decision])
    const outcome = await settled
    expect(outcome.applied).toBe(false)
    expect(outcome.reason).toEqual(new Error('session-selection-superseded'))
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })

  it('does not confirm a derived row from a delayed page after its source pool was replaced', async () => {
    const decision = target()
    const h = preferenceHarness({ decisions: [decision], namespace: catalogNamespace })
    const source = await submitted(h)
    const derived = await h.application.addSelection(source, decision, 'derived candidate')
    let resolve!: (value: readonly BusinessDecision[]) => void
    h.computation.page = async () => new Promise((done) => { resolve = done })
    const pending = h.application.applyStoredVerifiedSelection(derived)
    const settled = pending.then(() => null, (reason: unknown) => reason)
    await h.application.runRow(source)
    resolve([decision])
    expect(await settled).toMatchObject({
      message: expect.stringMatching(/session-selection-superseded|selection-source-run-unavailable/)
    })
    expect(h.workspace.current.rows.find((row) => row.id === derived)?.selection?.trust).toBe('unverified')
  })

  it('rechecks pool ownership immediately before publishing a derived confirmation', async () => {
    const decision = target()
    let allowPublish!: () => void
    let reachedPublish!: () => void
    const publishing = new Promise<void>((resolve) => { reachedPublish = resolve })
    const publishGate = new Promise<void>((resolve) => { allowPublish = resolve })
    const h = preferenceHarness({
      decisions: [decision], namespace: catalogNamespace,
      beforeApply: async () => { reachedPublish(); await publishGate }
    })
    const source = await submitted(h)
    const derived = await h.application.addSelection(source, decision, 'derived candidate')
    const pending = h.application.applyStoredVerifiedSelection(derived)
    const settled = pending.then(() => null, (reason: unknown) => reason)
    await publishing
    await h.application.release(source)
    allowPublish()
    expect(await settled).toMatchObject({
      message: expect.stringMatching(/session-selection-superseded|selection-source-run-unavailable/)
    })
    expect(h.workspace.current.rows.find((row) => row.id === derived)?.selection?.trust).toBe('unverified')
  })

  it('retains the verified target only while a failed or successful rerun leaves its pool current', async () => {
    const decision = target()
    const h = preferenceHarness({ decisions: [], facts: [decision.fact], namespace: catalogNamespace })
    h.computation.verifyTarget = async () => decision
    const failedRow = await submitted(h)
    const replacedRow = await submitted(h)
    for (const rowId of [failedRow, replacedRow])
      await h.application.verifyAndApplySelection(rowId, 'LATE-TARGET', 'off-page target')

    const old = h.application.view(failedRow)
    const fail = vi.spyOn(h.computation, 'run').mockRejectedValueOnce(new Error('worker-replacement-failed'))
    await expect(h.application.runRow(failedRow)).rejects.toThrow('worker-replacement-failed')
    fail.mockRestore()
    expect(h.application.view(failedRow)).toBe(old)
    await h.application.applyStoredVerifiedSelection(failedRow)
    expect(h.workspace.current.rows.find((row) => row.id === failedRow)?.selection?.trust).toBe('catalog-verified')

    await h.application.runRow(replacedRow)
    await expect(h.application.applyStoredVerifiedSelection(replacedRow)).rejects.toThrow('candidate-not-in-pool')
    expect(h.workspace.current.rows.find((row) => row.id === replacedRow)?.selection?.trust).toBe('unverified')
  })

  it('does not authorize a BOM draft against the retained pool after a failed replacement', async () => {
    const decision=target()
    const h=preferenceHarness({decisions:[decision],facts:[decision.fact],namespace:catalogNamespace})
    const {rowId}=await h.application.submit({kind:'bom',input:{context:'FULL_BOM_ROW',category:'resistor',text:'10kΩ 0603'}})
    const derived=await h.application.addSelection(rowId,decision,'derived BOM candidate')
    const old=h.application.view(rowId)
    let rejectRun!: (reason: Error)=>void
    const held=new Promise<BusinessRunView>((_,reject)=>{rejectRun=reject})
    const fail=vi.spyOn(h.computation,'run').mockImplementationOnce(()=>held)
    const replacement=h.application.runRow(rowId)
    const failed=expect(replacement).rejects.toThrow('worker-replacement-failed')
    await vi.waitFor(()=>expect(h.workspace.runningJobs(rowId)).toHaveLength(1))
    expect(await h.application.defaultIdentity(rowId)).toBeUndefined()
    expect(await h.application.autoApply(rowId)).toMatchObject({outcome:'blocked'})
    await expect(h.application.applyStoredVerifiedSelection(derived)).rejects.toThrow('session-selection-superseded')
    rejectRun(new Error('worker-replacement-failed'))
    await failed
    fail.mockRestore()
    expect(h.application.view(rowId)).toBe(old)
    expect(await h.application.page(rowId,0,8)).toContainEqual(decision) // historical explanation remains
    expect(await h.application.defaultIdentity(rowId)).toBeUndefined()
    expect(await h.application.autoApply(rowId)).toMatchObject({outcome:'blocked'})
    await expect(h.application.applyStoredVerifiedSelection(derived)).rejects.toThrow('session-selection-superseded')
    await expect(h.application.saveDraft(rowId,decision,'old target')).rejects.toThrow('session-selection-superseded')
    expect(h.workspace.row(derived)?.selection?.trust).toBe('unverified')
    expect(h.workspace.row(rowId)?.selection).toBeNull()
    await h.application.runRow(rowId)
    await expect(h.application.applyStoredVerifiedSelection(derived)).rejects.toThrow('selection-source-run-unavailable')
    await h.application.applyVerified(rowId,decision)
    expect(h.workspace.row(rowId)?.selection?.trust).toBe('catalog-verified')
  })

  it('releases retained results on disposal and rejects late target verification', async () => {
    const decision = target()
    const h = preferenceHarness({ decisions: [decision], namespace: catalogNamespace })
    const rowId = await submitted(h)
    const old = h.application.view(rowId)!
    const release = vi.spyOn(h.computation, 'release')
    let resolve!: (value: BusinessDecision) => void
    h.computation.verifyTarget = async () => new Promise((done) => { resolve = done })
    const pending = h.application.verifyAndApplySelection(rowId, 'LATE-TARGET', 'closed application target')
    const settled = pending.then(
      () => ({ applied: true, reason: undefined }),
      (reason: unknown) => ({ applied: false, reason })
    )
    await h.application.dispose()
    resolve(decision)
    const outcome = await settled
    expect(outcome.applied).toBe(false)
    expect(outcome.reason).toEqual(new Error('session-selection-superseded'))
    expect(release.mock.calls).toEqual([[old.id]])
    expect(h.application.view(rowId)).toBeNull()
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })
})

it('commits a verified explicit target without a second asynchronous pool lookup', async () => {
  const decision = catalogDecision('B', catalogEntry({ partNumber: 'B' }))
  const h = preferenceHarness({ decisions: [decision], namespace: catalogNamespace })
  const rowId = await submitted(h)
  h.computation.verifyTarget = async () => decision
  h.computation.page = async () => {
    throw new Error('unexpected-second-pool-lookup')
  }
  await h.application.verifyAndApplySelection(rowId, 'B', 'verified explicit target')
  expect(h.workspace.current.rows[0].selection?.fact.identity).toBe(decision.fact.identity)
})

it('cancels automatic scanning before it can publish a later eligible candidate', async () => {
  const entry = catalogEntry()
  const list = [
    ...Array.from({ length: 100 }, (_, index) => ({
      ...catalogDecision('reference-' + index, entry),
      eligibleForVerifiedSelection: false
    })),
    catalogDecision('eligible', entry)
  ]
  const h = preferenceHarness({ decisions: list, namespace: catalogNamespace })
  const rowId = await submitted(h)
  const pending = h.application.autoApply(rowId)
  const rejected = expect(pending).rejects.toThrow('cancelled')
  h.application.cancel(rowId)
  await rejected
  expect(h.workspace.current.rows[0].selection).toBeNull()
})


describe('BOM automatic draft keeps recommendation and trusted confirmation independent', () => {
  const generated = (identity = 'generated', score = 1): BusinessDecision => {
    const decision = catalogDecision(identity, bundledEntry())
    return { ...decision, eligibleForVerifiedSelection: false,
      fact: { ...decision.fact, source: 'rule-generated', entry: { ...decision.fact.entry, localCatalog: undefined } },
      comparison: { ...decision.comparison, specMatch: { ...decision.comparison.specMatch!, score } } }
  }
  const bom = async (h: ReturnType<typeof preferenceHarness>) => (await h.application.submitBomText('1kΩ 0603 ±1%', 'resistor'))[0]
  it('continues after a short page to find a verified candidate before drafting', async () => {
    const verified = catalogDecision('later', catalogEntry())
    const h = preferenceHarness({ decisions: [generated(), verified], namespace: catalogNamespace })
    const id = await bom(h)
    const page = h.computation.page
    h.computation.page = (run, offset) => page(run, offset, 1)
    expect(await h.application.autoApply(id, 'bom-default')).toEqual({ outcome: 'selected', checked: 2 })
    expect(h.workspace.row(id)?.selection?.fact.identity).toBe(verified.fact.identity)
  })
  it('never publishes a remembered draft if the pool ends before the advertised count', async () => {
    const decisions = Array.from({ length: 65 }, (_, index) => generated(String(index)))
    const h = preferenceHarness({ decisions })
    const id = await bom(h)
    const page = h.computation.page
    h.computation.page = async (run, offset, limit) => offset ? [] : page(run, offset, limit)
    await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow('page-invalid')
    expect(h.workspace.row(id)?.selection).toBeNull()
  })
  it('rejects a page larger than the remaining pool before publishing', async () => {
    const h = preferenceHarness({ decisions: [generated()] })
    const id = await bom(h)
    h.computation.page = async () => [generated(), generated('unexpected')]
    await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow('page-invalid')
    expect(h.workspace.row(id)?.selection).toBeNull()
  })
  it('does not break ties by order or score, and never issues a signature receipt for a rule draft', async () => {
    const decisions = [generated('partial', 0.99), generated('first'), generated('second')]
    const h = preferenceHarness({ decisions, beforeApply: async () => { throw new Error('must-not-confirm-rule') } })
    const id = await bom(h)
    expect(await h.application.autoApply(id)).toEqual({ outcome: 'exhausted', checked: 3 })
    expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'blocked', checked: 3 })
    expect(h.workspace.row(id)?.selection).toBeNull()
    expect((await h.application.page(id, 0, 10)).map(d => d.fact.identity)).toEqual(decisions.map((d) => d.fact.identity))
    const single = preferenceHarness({ decisions: [decisions[0]], request: {
      category: 'resistor', coreValue: 100, capability: {}, textTokens: [] } })
    const only = await bom(single)
    expect(await single.application.autoApply(only, 'bom-default')).toEqual({ outcome: 'drafted', checked: 1 })
    expect(single.workspace.row(only)?.selection).toMatchObject({ manual: false, trust: 'unverified',
      recommended: false, fact: { identity: decisions[0].fact.identity } })
    await expect(single.application.applyStoredVerifiedSelection(only)).rejects.toThrow('candidate-confirmation-ineligible')
  })
  it.each(['incompatible', 'hard', 'opaque', 'parsed', 'nrnd', 'incomplete'] as const)('does not fill %s candidates/pools', async (kind) => {
    let decision = generated()
    if (kind === 'incompatible') decision = { ...decision, compatible: false }
    if (kind === 'hard') decision = { ...decision, comparison: { ...decision.comparison, hardMatched: false } }
    if (kind === 'opaque') decision = { ...decision, fact: { ...decision.fact, parameterSupport: 'opaque' } }
    if (kind === 'parsed') decision = { ...decision, fact: { ...decision.fact, source: 'rule-parsed' } }
    if (kind === 'nrnd') decision = { ...decision, fact: { ...decision.fact, entry: { ...decision.fact.entry, catalogLifecycle: { status: 'nrnd', sourceText: null } } } }
    const h = preferenceHarness({ decisions: [decision] })
    if (kind === 'incomplete') { const run = h.computation.run; h.computation.run = async (...args) => ({ ...await run(...args), complete: false }) }
    const id = await bom(h)
    expect((await h.application.autoApply(id, 'bom-default')).outcome).toBe(kind === 'incomplete' ? 'blocked' : 'exhausted')
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })
  it('honors captured manufacturer preferences and rejects a stale preference revision', async () => {
    const decision = generated()
    const identity = autoRecommendationIdentityForEntry(decision.fact.entry, { kind: 'rules' })
    const config = selectedConfig('resistor', identity, [])
    const h = preferenceHarness({ decisions: [decision], recommendation: config })
    const id = await bom(h)
    expect((await h.application.autoApply(id, 'bom-default')).outcome).toBe('exhausted')
    h.setRecommendation({ ...config, revision: config.revision + 1 })
    await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow('preference-changed-rerun-required')
  })
  it('preserves a later manual choice while automatic candidate paging is pending', async () => {
    const decisions = [generated('first'), generated('manual')]
    const h = preferenceHarness({ decisions })
    const id = await bom(h)
    const originalPage = h.computation.page
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    h.computation.page = async (...args) => { h.computation.page = originalPage; await held; return originalPage(...args) }
    const pending = h.application.autoApply(id, 'bom-default')
    const rejected = expect(pending).rejects.toThrow('session-selection-superseded')
    await h.application.saveDraft(id, decisions[1], 'manual while paging')
    release()
    await rejected
    expect(h.workspace.current.rows[0].selection).toMatchObject({ manual: true, fact: { identity: decisions[1].fact.identity } })
  })
  it('continues to require Catalog verified publication for Catalog candidates in BOM default mode', async () => {
    const h = preferenceHarness({ decisions: [catalogDecision('signed', catalogEntry())], namespace: catalogNamespace, beforeApply: async () => { throw new Error('selection-rejected') } })
    const id = await bom(h)
    await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow('selection-rejected')
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })
})

describe('BOM whole-pool publication', () => {
  it('does not infer unspecified operating voltage even at a full submitted hit rate', async () => {
    const decision = catalogDecision('threshold', catalogEntry())
    const h = preferenceHarness({
      request: { category: 'mlcc', coreValue: 1e-7, capability: {}, textTokens: [] },
      decisions: [
        {
          ...decision,
          comparison: {
            ...decision.comparison,
            specMatch: {
              ...decision.comparison.specMatch!,
              basis: 'mlcc-fixed-100-v1',
              score: 0.7,
              submittedScore: 1
            }
          }
        }
      ]
    })
    const id = (await h.application.submitBomText('100nF 0603 X7R', 'mlcc'))[0]
    expect(await h.application.autoApply(id, 'bom-default')).toEqual({
      outcome: 'blocked',
      reason: 'voltage-required',
      checked: 1
    })
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })

  // Exercise the publisher independently of public ranking with the verified record on the last page.
  function verifiedLast(h: ReturnType<typeof harness>, total: number) {
    const page = h.computation.page
    h.computation.page = async (id, offset, limit) => {
      const result = await page(id, offset + 1, limit)
      if (offset + limit < total) return result
      return [...result, ...await page(id, 0, 1)]
    }
  }

  it.each([0, 100, 1100])(
    'scans across pages and verifies ZZZ10000 before any rule draft with %i intervening catalog drafts',
    async (count) => {
      const pairs = Array.from({ length: count + 1 }, (_, index) =>
        catalogPairFixture('resistor', 0, {
          mpn: index === count ? 'ZZZ10000' : 'Y' + index.toString().padStart(4, '0'),
          packageCode: '0402',
          status: index === count ? 'verified' : 'draft',
          specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
        })
      )
      const verifiedPair = pairs[count]
      const detailKey = `${verifiedPair.item.partKey}:${verifiedPair.item.packageId}:${verifiedPair.item.version}:${verifiedPair.item.archiveSha256}`
      nativeDetails.set(detailKey, verifiedPair.detail)
      try {
        const { facts } = catalogFactsFromPairs(pairs)
        const h = harness(undefined, undefined, undefined, facts)
        const id = (await h.application.submitBomText('10kΩ 0402 ±1% 1/16W', 'resistor'))[0]
        expect((await h.application.page(id, 0, 1))[0].fact.entry.partNumber).toBe('ZZZ10000')
        verifiedLast(h, h.application.view(id)!.availableCount)
        const firstPage = await h.application.page(id, 0, 20)
        expect(firstPage[0].fact.entry.partNumber).toBe('GR0402F10KTAG00')
        const result = await h.application.autoApply(id, 'bom-default')
        expect(result.outcome).toBe('selected')
        expect(result.checked).toBeGreaterThanOrEqual(count + 2)
        expect(h.workspace.current.rows[0].selection).toMatchObject({
          trust: 'catalog-verified',
          manual: false,
          recommended: true,
          fact: { entry: { partNumber: 'ZZZ10000' } }
        })
      } finally {
        nativeDetails.delete(detailKey)
      }
    }
  )

  it('does not downgrade to an earlier rule draft when native detail verification fails across pages', async () => {
    const pairs = Array.from({ length: 101 }, (_, index) =>
      catalogPairFixture('resistor', 0, {
        mpn: index === 100 ? 'ZZZ10000' : 'Y' + index.toString().padStart(3, '0'),
        packageCode: '0402',
        status: index === 100 ? 'verified' : 'draft',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
      })
    )
    const { facts } = catalogFactsFromPairs(pairs)
    const h = harness(undefined, undefined, undefined, facts)
    const id = (await h.application.submitBomText('10kΩ 0402 ±1% 1/16W', 'resistor'))[0]
    expect((await h.application.page(id, 0, 1))[0].fact.entry.partNumber).toBe('ZZZ10000')
    verifiedLast(h, h.application.view(id)!.availableCount)
    const firstPage = await h.application.page(id, 0, 10)
    expect(firstPage[0].fact.entry.partNumber).toBe('GR0402F10KTAG00')
    await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow(
      'catalog-part-not-found'
    )
    expect(h.workspace.current.rows[0].selection).toBeNull()
  })

  it('uses the known equivalent GR preference despite the historical 80/90 score', async () => {
    const h = harness()
    const id = (await h.application.submitBomText('10kΩ 0402 ±1%', 'resistor'))[0]
    const rows = await h.application.page(id, 0, 10)
    expect(rows.map((row) => row.comparison.specMatch?.score)).toEqual([80 / 90, 80 / 90])
    expect(await h.application.autoApply(id, 'bom-default')).toEqual({
      outcome: 'drafted',
      checked: 2
    })
    expect(h.workspace.current.rows[0].selection).toMatchObject({
      trust: 'unverified', recommended: false, fact: { entry: { series: 'GR' } }
    })
  })

  it('auto-selects a unique verified catalog resistor on an 80/90 BOM row without power', async () => {
    const pair = catalogPairFixture('resistor', 0, {
      mpn: 'RC0402FR-0710KL',
      packageCode: '0402',
      status: 'verified',
      specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
    })
    const detailKey = `${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`
    nativeDetails.set(detailKey, pair.detail)
    try {
      const { facts } = catalogFactsFromPairs([pair])
      const h = harness(undefined, undefined, undefined, facts)
      const id = (await h.application.submitBomText('10kΩ 0402 ±1%', 'resistor'))[0]
      const rows = await h.application.page(id, 0, 10)
      expect(rows[0].comparison.specMatch).toMatchObject({ score: 80 / 90, submittedScore: 1 })
      expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'selected' })
      expect(h.workspace.current.rows[0].selection).toMatchObject({
        trust: 'catalog-verified',
        manual: false,
        recommended: true,
        fact: { entry: { partNumber: 'RC0402FR-0710KL' } }
      })
    } finally {
      nativeDetails.delete(detailKey)
    }
  })

  it('keeps a missing catalog power separate from the independent AG draft', async () => {
    const fact = catalogFactFixture('resistor', 0, {
      overrides: {
        mpn: 'GR0402F10KTAG00',
        packageCode: '0402',
        specs: { resistanceOhm: 10000, tolerancePercent: 1 }
      }
    }).fact
    const h = harness(undefined, undefined, undefined, [fact])
    const id = (await h.application.submitBomText('10kΩ 0402 ±1% 1/16W', 'resistor'))[0]
    const rows = await h.application.page(id, 0, 10)
    const same = rows.filter((row) => row.fact.entry.partNumber === 'GR0402F10KTAG00')
    expect(same).toHaveLength(1)
    expect(same[0]).toMatchObject({
      fact: { source: 'catalog-local' },
      compatible: false,
      eligibleForVerifiedSelection: false
    })
    expect(
      same[0].comparison.specMatch?.breakdown.find((item) => item.field === 'power')?.status
    ).toBe('unknown')
    expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'drafted' })
    expect(h.workspace.current.rows[0].selection).toMatchObject({
      trust: 'unverified',
      recommended: false,
      fact: { entry: { series: 'AG' } }
    })
  })

  it.each([
    ['', undefined, 'drafted'],
    [' 49V', 'satisfied', 'drafted'],
    [' 50V', 'satisfied', 'drafted'],
    [' 60V', 'unsatisfied', 'blocked']
  ] as const)(
    'gates automatic BOM draft against resistor MWV reference for working voltage "%s"',
    async (suffix, status, expectedOutcome) => {
      const h = harness()
      const id = (await h.application.submitBomText('10kΩ 0402 ±1% 1/16W' + suffix, 'resistor'))[0]
      const page = await h.application.page(id, 0, 10)
      const [gr, ag] = status === 'unsatisfied' ? [...page].reverse() : page
      expect(ag.fact.entry.partNumber).toBe('AG0402F10KTAG00')
      expect(gr.fact.entry.partNumber).toBe('GR0402F10KTAG00')
      expect(gr.comparison.specMatch?.score).toBe(1)
      expect(gr.comparison.voltageReference?.status).toBe(status)
      expect(ag.comparison.voltageReference?.status).toBe(status ? 'unverified' : undefined)
      expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({
        outcome: expectedOutcome,
        checked: 2
      })
      if (expectedOutcome === 'drafted') {
        expect(h.workspace.current.rows[0].selection).toMatchObject({
          trust: 'unverified',
          recommended: false,
          fact: { identity: gr.fact.identity }
        })
      } else {
        expect(h.workspace.current.rows[0].selection).toBeNull()
        // Manual draft remains possible without upgrading trust or recommendation
        await h.application.saveDraft(id, gr, '人工复核后暂存草稿')
        expect(h.workspace.current.rows[0].selection).toMatchObject({
          trust: 'unverified',
          manual: true,
          recommended: false,
          fact: { identity: gr.fact.identity }
        })
      }
    }
  )

  it.each([
    ['ag', 'GR', 'unverified'],
    [undefined, 'GR', 'unverified'],
    ['gr', 'General purpose', 'satisfied']
  ] as const)('checks MWV against catalog series %s independently of display name %s', async (series, seriesName, status) => {
    const pair = catalogPairFixture('resistor', 0, {
      mpn: 'GR0402F10KTAG00', packageCode: '0402', status: 'verified', series, seriesName,
      specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
    })
    const h = harness(undefined, undefined, undefined, catalogFactsFromPairs([pair]).facts)
    const [id] = await h.application.submitBomText('10kΩ 0402 ±1% 1/16W 50V', 'resistor')
    const rows = await h.application.page(id, 0, 10)
    const record = rows.find((row) => row.fact.source === 'catalog-local')
    expect(record?.comparison.voltageReference?.status).toBe(status)
    if (status === 'unverified') {
      expect((await h.application.autoApply(id, 'bom-default')).outcome).toBe('blocked')
      expect(h.workspace.row(id)?.selection).toBeNull()
    }
  })

  it('blocks automatic verified confirmation when MWV is exceeded or unverified while allowing satisfied MWV', async () => {
    const grPair = catalogPairFixture('resistor', 0, {
      mpn: 'GR0402F10KTAG00',
      packageCode: '0402',
      status: 'verified',
      specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
    })
    const unverifiedPair = catalogPairFixture('resistor', 0, {
      mpn: 'ZZZ10000',
      packageCode: '0402',
      status: 'verified',
      specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.0625 }
    })
    const grKey = `${grPair.item.partKey}:${grPair.item.packageId}:${grPair.item.version}:${grPair.item.archiveSha256}`
    const unverifiedKey = `${unverifiedPair.item.partKey}:${unverifiedPair.item.packageId}:${unverifiedPair.item.version}:${unverifiedPair.item.archiveSha256}`
    nativeDetails.set(grKey, grPair.detail)
    nativeDetails.set(unverifiedKey, unverifiedPair.detail)
    try {
      const grVerified = catalogFactsFromPairs([grPair]).facts[0]
      const unverifiedMwvCatalog = catalogFactsFromPairs([unverifiedPair]).facts[0]

      // 50V satisfies GR 0402 MWV (50V) -> auto-selects verified GR record
      const okHarness = harness(undefined, undefined, undefined, [grVerified])
      const okId = (await okHarness.application.submitBomText('10kΩ 0402 ±1% 1/16W 50V', 'resistor'))[0]
      expect(await okHarness.application.autoApply(okId, 'bom-default')).toMatchObject({
        outcome: 'selected'
      })
      expect(okHarness.workspace.current.rows[0].selection).toMatchObject({
        trust: 'catalog-verified',
        recommended: true,
        fact: { entry: { partNumber: 'GR0402F10KTAG00' } }
      })

      // 60V exceeds GR 0402 MWV -> neither verified GR nor unverified AG/ZZZ is auto-selected or drafted
      const overHarness = harness(undefined, undefined, undefined, [grVerified, unverifiedMwvCatalog])
      const overId = (await overHarness.application.submitBomText('10kΩ 0402 ±1% 1/16W 60V', 'resistor'))[0]
      const overRows = await overHarness.application.page(overId, 0, 10)
      expect(overRows.find((r) => r.fact.entry.partNumber === 'GR0402F10KTAG00')?.comparison.voltageReference?.status).toBe('unsatisfied')
      expect(overRows.find((r) => r.fact.entry.partNumber === 'ZZZ10000')?.comparison.voltageReference?.status).toBe('unverified')
      expect(await overHarness.application.autoApply(overId, 'catalog-verified')).toMatchObject({
        outcome: 'blocked'
      })
      expect(await overHarness.application.autoApply(overId, 'bom-default')).toMatchObject({
        outcome: 'blocked'
      })
      expect(overHarness.workspace.current.rows[0].selection).toBeNull()

      // 50V with only unverified-MWV catalog record (ZZZ10000) -> does not auto-confirm ZZZ10000
      const unverifiedOnly = harness(undefined, undefined, undefined, [unverifiedMwvCatalog])
      const unverifiedId = (
        await unverifiedOnly.application.submitBomText('10kΩ 0402 ±1% 1/16W 50V', 'resistor')
      )[0]
      expect(await unverifiedOnly.application.autoApply(unverifiedId, 'catalog-verified')).toMatchObject({
        outcome: 'blocked'
      })
      expect(unverifiedOnly.workspace.current.rows[0].selection).toBeNull()
    } finally {
      nativeDetails.delete(grKey)
      nativeDetails.delete(unverifiedKey)
    }
  })
})

describe('automatic choices from the complete permitted pool', () => {
  function rated(mpn: string, ratedPowerW?: number) {
    const { fact, pair } = catalogFactFixture('resistor', 0, { hydrated: false, overrides: {
      mpn, specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW }
    } })
    nativeDetails.set(`${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`, pair.detail)
    return fact
  }
  it.each([0.25, 0.1, undefined])('checks the final alternative before publication at %s W', async (power) => {
    const first = rated('FIRST', 0.1)
    const last = rated('LAST', power)
    const h = harness(undefined, undefined, undefined, [first, last])
    const [id] = await h.application.submitBomText('10kΩ 0603 ±1%', 'resistor')
    const page = h.computation.page
    const rows = await page(h.application.view(id)!.id, 0, 20)
    const ordered = [...rows.filter((row) => row.fact.identity !== last.identity),
      rows.find((row) => row.fact.identity === last.identity)!]
    h.computation.page = async (_, start) => ordered.slice(start, start + 1)
    const identity = await h.application.defaultIdentity(id)
    const result = await h.application.autoApply(id, 'bom-default')
    expect(result.checked).toBe(rows.length)
    if (power === 0.25) {
      expect(identity).toBe(last.identity)
      expect(result.outcome).toBe('selected')
      expect(h.workspace.row(id)?.selection?.fact.identity).toBe(last.identity)
    } else {
      expect(identity).toBeUndefined()
      expect(result).toMatchObject({ outcome: 'blocked', reason: power ? 'equivalent' : 'missing-evidence' })
      expect(h.workspace.row(id)?.selection).toBeNull()
    }
  })
  it('returns one verified decision without transferring pool pages to the application', async () => {
    const record = rated('ONLY', 0.1)
    const h = harness(undefined, undefined, undefined, [record])
    h.computation.automaticChoice = async (...args) => h.engine.automaticChoice(...args)
    h.computation.page = async () => { throw new Error('unexpected-page') }
    const [id] = await h.application.submitBomText('10kΩ 0603 ±1%', 'resistor')
    expect(await h.application.defaultIdentity(id)).toBe(record.identity)
    expect((await h.application.autoApply(id, 'bom-default')).outcome).toBe('selected')
    expect(h.workspace.row(id)?.selection?.trust).toBe('catalog-verified')
  })
  it('keeps zero DCR visible for manual review and blocks automatic publication under a limit', async () => {
    const { fact } = catalogFactFixture('inductor', 0, { overrides: {
      mpn: 'COIL-ZERO', specs: { inductanceH: 1e-6, dcrOhm: 0 }
    } })
    const h = harness(undefined, undefined, undefined, [fact])
    const [id] = await h.application.submitBomText('1uH DCR 100mΩ', 'inductor')
    const [row] = await h.application.page(id, 0, 10)
    expect(row.compatible).toBe(true)
    expect(await h.application.defaultIdentity(id)).toBeUndefined()
    expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'blocked', reason: 'zero-dcr' })
    await h.application.saveDraft(id, row, 'manual review', h.application.recommendationFor(id, row))
    expect(h.workspace.row(id)?.selection).toMatchObject({ manual: true, trust: 'unverified', recommended: false })
  })
  it('publishes 97 completed rows while preserving two invalid rows and one ambiguous source', async () => {
    const h = harness(undefined, undefined, undefined, [], materialRules)
    const text = [...Array<string>(97).fill('10kΩ 0603 ±1%'), 'invalid', 'invalid', 'LQH32PN100MGR0'].join('\n')
    const batch = await h.application.runBomBatch(text, null, [])
    expect(batch.summary).toMatchObject({ completed: 97, blocked: 3 })
    expect(h.application.view(batch.rowIds[99])?.ruleEvidence).toMatchObject([{ status: 'ambiguous' }])
    const counts = await h.application.applyBomRows(batch.rowIds, batch)
    expect(counts).toMatchObject({ drafted: 97, blocked: 3, unprocessed: 0, stopped: null })
    expect(h.workspace.current.rows.slice(97).map((row) => [row.source.rowNumber, row.selection]))
      .toEqual([[98, null], [99, null], [100, null]])
  })
  it('stops before the next write on a changed recommendation revision', async () => {
    const h = harness()
    const batch = await h.application.runBomBatch('10kΩ 0603 ±1%\n20kΩ 0603 ±1%', 'resistor', [])
    const apply = h.application.autoApply.bind(h.application)
    vi.spyOn(h.application, 'autoApply').mockImplementationOnce(async (...args) => {
      const result = await apply(...args)
      h.setRecommendation({ revision: 5, config: defaultAutoRecommendationConfig() })
      return result
    })
    expect(await h.application.applyBomRows(batch.rowIds, batch)).toMatchObject({
      stopped: 'context-changed-rerun-required', drafted: 1, unprocessed: 1 })
    expect(h.workspace.row(batch.rowIds[1])?.selection).toBeNull()
  })
})

it('stops between completed BOM writes when the batch is cancelled', async () => {
  const h = harness()
  const batch = await h.application.runBomBatch('10kΩ 0603 ±1%\n20kΩ 0603 ±1%', 'resistor', [])
  const apply = h.application.autoApply.bind(h.application)
  vi.spyOn(h.application, 'autoApply').mockImplementationOnce(async (...args) => {
    const result = await apply(...args)
    h.application.cancelAll()
    return result
  })
  expect(await h.application.applyBomRows(batch.rowIds, batch)).toMatchObject({
    drafted: 1, unprocessed: 1, stopped: 'cancelled' })
  expect(h.workspace.row(batch.rowIds[1])?.selection).toBeNull()
})

it('withholds all automatic writes when a zero DCR is the only checked record under a limit across pages', async () => {
  const { fact } = catalogFactFixture('inductor', 0, { overrides: {
    mpn: 'COIL-ZERO-LAST', specs: { inductanceH: 1e-6, dcrOhm: 0 }
  } })
  const h = harness(undefined, undefined, undefined, [fact])
  const [id] = await h.application.submitBomText('1uH DCR 100mΩ', 'inductor')
  const [zero] = await h.application.page(id, 0, 1)
  const refs = Array.from({ length: 65 }, (_, index) => ({ ...zero, eligibleForVerifiedSelection: false,
    fact: { ...zero.fact, identity: 'reference-' + index, source: 'history-only' as const } }))
  const list = [...refs, zero]
  const port = preferenceHarness({ decisions: list, request: h.application.view(id)!.request! })
  const [target] = await port.application.submitBomText('1uH DCR 100mΩ', 'inductor')
  expect(await port.application.autoApply(target, 'bom-default')).toMatchObject({
    outcome: 'blocked', reason: 'zero-dcr', checked: 66 })
  expect(port.workspace.row(target)?.selection).toBeNull()
})

it('does not check or publish a unitless resistance resolved only by package preference', async () => {
  const facts = [10, 10000].map((resistanceOhm, i) => catalogFactFixture('resistor', 0, { overrides: {
    mpn: 'TEST-' + resistanceOhm, packageCode: i ? '0402' : '0603',
    specs: { resistanceOhm, tolerancePercent: 1, ratedPowerW: 0.1 }
  } }).fact)
  const h = harness(undefined, undefined, undefined, facts, materialRules)
  const [id] = await h.application.submitBomText('resistor 10 1%', 'resistor')
  expect(h.application.view(id)?.request?.coreValueBranches).toContain(10000)
  expect(await h.application.defaultIdentity(id)).toBeUndefined()
  for (const mode of ['catalog-verified', 'bom-default'] as const) {
    expect(await h.application.autoApply(id, mode)).toMatchObject({ outcome: 'blocked', reason: 'ambiguous-core' })
  }
  expect(h.workspace.row(id)?.selection).toBeNull()
})

it('keeps a rules-only BOM target empty when generated candidates span resistance units', async () => {
  const h = harness(undefined, undefined, undefined, [], materialRules)
  const [id] = await h.application.submitBomText('resistor 10 1%', 'resistor')
  const rows = await h.application.page(id, 0, 100)
  expect(rows.every(row => row.fact.source === 'rule-generated')).toBe(true)
  const values = rows.map(row => row.comparison.specMatch?.breakdown.find(item => item.field === 'value')?.actual)
  expect(values).toEqual(expect.arrayContaining(['10', '10000']))
  expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'blocked', reason: 'ambiguous-core' })
  expect(h.workspace.row(id)?.selection).toBeNull()
})

it('preserves the missing comparison field for both the first notice and the BOM row', async () => {
  const facts = [0.1, undefined].map((ratedPowerW, i) => catalogFactFixture('resistor', 0, { overrides: {
    mpn: 'R-' + i, specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW }
  } }).fact)
  const h = harness(undefined, undefined, undefined, facts, materialRules)
  const batch = await h.application.runBomBatch('10kΩ 0603 1%', 'resistor', [])
  const result = await h.application.applyBomRows(batch.rowIds, batch)
  const issue = { reason: 'missing-evidence', field: 'power' }
  expect(result.firstReason).toEqual(issue)
  expect(result.rowReasons).toEqual({ [batch.rowIds[0]]: issue })
  expect(h.workspace.row(batch.rowIds[0])?.selection).toBeNull()
})

it('reports per-row pending reasons from applyBomRows without mutating persisted row snapshots', async () => {
  const { fact: zeroCoil } = catalogFactFixture('inductor', 0, { overrides: {
    mpn: 'COIL-ZERO-ENTRY', specs: { inductanceH: 1e-6, dcrOhm: 0 }
  } })
  const { fact: capNoV } = catalogFactFixture('mlcc', 0, { overrides: {
    mpn: 'CAP-NOV-ENTRY', packageCode: '0603', specs: { capacitanceF: 1e-7, dielectric: 'X7R', ratedVoltageV: 16, tolerancePercent: 10 }
  } })
  const h = harness(undefined, undefined, undefined, [zeroCoil, capNoV], materialRules)
  const batch = await h.application.runBomBatch('1uH DCR 100mΩ\n100nF 0603 X7R', null, [])
  const result = await h.application.applyBomRows(batch.rowIds, batch)
  expect(result.blocked).toBe(2)
  expect(result.firstReason).toEqual({ reason: 'zero-dcr' })
  expect(result.rowReasons).toEqual({
    [batch.rowIds[0]]: { reason: 'zero-dcr' },
    [batch.rowIds[1]]: { reason: 'voltage-required' }
  })
  expect(h.workspace.row(batch.rowIds[0])?.selection).toBeNull()
  expect(h.workspace.row(batch.rowIds[1])?.selection).toBeNull()
})

describe('BOM source discrepancy and resistor TCR publication boundaries', () => {
  it.each(['rules-only', 'with-catalog'] as const)(
    'retains explicit specifications and blocks automatic replacement when source evidence conflicts across %s',
    async (mode) => {
      const pair0603 = catalogPairFixture('resistor', 0, {
        mpn: 'CAT-2K-0603-F-16W',
        packageCode: '0603',
        specs: { resistanceOhm: 2000, tolerancePercent: 1, ratedPowerW: 0.0625 }
      })
      const pair0402 = catalogPairFixture('resistor', 1, {
        mpn: 'CAT-2K-0402-F-16W',
        packageCode: '0402',
        specs: { resistanceOhm: 2000, tolerancePercent: 1, ratedPowerW: 0.0625 }
      })
      const pairs = mode === 'with-catalog' ? [pair0603, pair0402] : []
      const keys = pairs.map((pair) => {
        const key = `${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`
        nativeDetails.set(key, pair.detail)
        return key
      })
      try {
        const { facts } = catalogFactsFromPairs(pairs)
        const h = harness(undefined, undefined, undefined, facts, materialRules)

        // Conflicting source cannot fill fields or publish a replacement, even when a matching alternative exists.
        const [idDiffOk] = await h.application.submitBomText('2kΩ 0603 GR0402F10KTAG00', 'resistor')
        const viewDiffOk = h.application.view(idDiffOk)!
        expect(viewDiffOk.request?.coreValue).toBe(2000)
        expect(viewDiffOk.request?.package).toBe('0603')
        expect(viewDiffOk.request?.capability.tolerance).toBeUndefined()
        expect(viewDiffOk.request?.capability.power).toBeUndefined()
        expect(viewDiffOk.diagnostics).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'value' }),
          expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'package' })
        ]))
        expect(viewDiffOk.inputEvidence.fieldOrigins).not.toEqual(expect.arrayContaining([
          expect.objectContaining({ source: 'pn-fallback' })
        ]))
        expect(await h.application.autoApply(idDiffOk, 'bom-default')).toMatchObject({ outcome: 'blocked', reason: 'source-review-required' })
        expect(h.workspace.row(idDiffOk)?.selection).toBeNull()

        // 2) Preserve the written value/package, not the conflicting source's power.
        const [idDiffUnmet] = await h.application.submitBomText('2kΩ 0402 GR0603F1KT5G00', 'resistor')
        const viewDiffUnmet = h.application.view(idDiffUnmet)!
        expect(viewDiffUnmet.request?.coreValue).toBe(2000)
        expect(viewDiffUnmet.request?.package).toBe('0402')
        expect(viewDiffUnmet.request?.capability.power).toBeUndefined()
        expect(viewDiffUnmet.diagnostics).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'value' }),
          expect.objectContaining({ kind: 'FIELD_SOURCE_DIFF', field: 'package' })
        ]))
        expect(await h.application.autoApply(idDiffUnmet, 'bom-default')).toMatchObject({
          outcome: 'blocked',
          reason: 'source-review-required'
        })
        expect(h.workspace.row(idDiffUnmet)?.selection).toBeNull()

        // 3) 2kΩ 0402 ±1% (no source power) -> same 1/16W candidates succeed cleanly.
        const [idNoSource] = await h.application.submitBomText('2kΩ 0402 ±1%', 'resistor')
        expect(h.application.view(idNoSource)?.request?.capability.power).toBeUndefined()
        const resNoSource = await h.application.autoApply(idNoSource, 'bom-default')
        expect(resNoSource.outcome).toBe(mode === 'with-catalog' ? 'selected' : 'drafted')
        expect(h.workspace.row(idNoSource)?.selection).toMatchObject(
          mode === 'with-catalog'
            ? { trust: 'catalog-verified', recommended: true, fact: { entry: { partNumber: 'CAT-2K-0402-F-16W' } } }
            : { trust: 'unverified', recommended: false, fact: { source: 'rule-generated' } }
        )

        // 4) 2kΩ 0402 ±1% 1/16W GR0603F1KT5G00 -> all whitelist fields complete, skips supplementation and emits no diff.
        const [idComplete] = await h.application.submitBomText('2kΩ 0402 ±1% 1/16W GR0603F1KT5G00', 'resistor')
        const viewComplete = h.application.view(idComplete)!
        expect(viewComplete.inputEvidence.supplementation).toMatchObject({ stage: 'initial', requestVersion: 1 })
        expect(viewComplete.diagnostics.some((d) => typeof d === 'object' && d !== null && (d as { kind?: unknown }).kind === 'FIELD_SOURCE_DIFF')).toBe(false)
        const resComplete = await h.application.autoApply(idComplete, 'bom-default')
        expect(resComplete.outcome).toBe(mode === 'with-catalog' ? 'selected' : 'drafted')
        expect(h.workspace.row(idComplete)?.selection).not.toBeNull()
      } finally {
        for (const key of keys) nativeDetails.delete(key)
      }
    }
  )

  it.each(['rules-only', 'with-catalog'] as const)(
    'retains TCR_NOT_APPLIED on resistor BOM without altering ranking, score, or trust boundary (%s)',
    async (mode) => {
      const pair = catalogPairFixture('resistor', 0, {
        mpn: 'CAT-2K-0603-TCR',
        packageCode: '0603',
        specs: { resistanceOhm: 2000, tolerancePercent: 1, ratedPowerW: 0.1 }
      })
      const detailKey = `${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`
      if (mode === 'with-catalog') nativeDetails.set(detailKey, pair.detail)
      try {
        const { facts } = catalogFactsFromPairs(mode === 'with-catalog' ? [pair] : [])
        const h = harness(undefined, undefined, undefined, facts, materialRules)

        const [idBase] = await h.application.submitBomText('2kΩ 0603 ±1%', 'resistor')
        const [idDescTcr] = await h.application.submitBomText('2kΩ 0603 ±1% ±25ppm/℃', 'resistor')
        const structuredIds = await h.application.importSheet(
          { id: 'tcr-sheet-' + mode, name: 'tcr.csv', sha256: 'e'.repeat(64), format: 'csv', evidence: {} },
          {
            header: ['描述', 'TCR'],
            columnCount: 2,
            diagnostics: [],
            rows: [{
              rowNumber: 2,
              cells: [
                { column: 0, name: '描述', rawValue: '2kΩ 0603 ±1%', display: '2kΩ 0603 ±1%', empty: false },
                { column: 1, name: 'TCR', rawValue: '±25ppm/℃', display: '±25ppm/℃', empty: false }
              ]
            }]
          },
          'resistor'
        )
        const idStructTcr = structuredIds[0]
        await h.application.runRow(idStructTcr)

        const basePage = await h.application.page(idBase, 0, 20)
        for (const idTcr of [idDescTcr, idStructTcr]) {
          const viewTcr = h.application.view(idTcr)!
          expect(viewTcr.diagnostics).toContainEqual(expect.objectContaining({ kind: 'TCR_NOT_APPLIED' }))
          const tcrPage = await h.application.page(idTcr, 0, 20)
          expect(tcrPage.map((r) => r.fact.entry.partNumber)).toEqual(basePage.map((r) => r.fact.entry.partNumber))
          expect(tcrPage.map((r) => r.comparison.specMatch?.score)).toEqual(basePage.map((r) => r.comparison.specMatch?.score))
          expect(tcrPage.map((r) => r.eligibleForVerifiedSelection)).toEqual(basePage.map((r) => r.eligibleForVerifiedSelection))
          const applied = await h.application.autoApply(idTcr, 'bom-default')
          expect(applied.outcome).toBe(mode === 'with-catalog' ? 'selected' : 'drafted')
          expect(h.workspace.row(idTcr)?.selection).toMatchObject(
            mode === 'with-catalog'
              ? { trust: 'catalog-verified', recommended: true, fact: { entry: { partNumber: 'CAT-2K-0603-TCR' } } }
              : { trust: 'unverified', recommended: false, fact: { source: 'rule-generated' } }
          )
        }

        // Inductor TCR follows inductor capability semantics and does not emit resistor TCR_NOT_APPLIED.
        const [idInductor] = await h.application.submitBomText('10uH 4x4 ±100ppm/℃', 'inductor')
        expect(
          (h.application.view(idInductor)?.diagnostics ?? []).some(
            (d) => typeof d === 'object' && d !== null && (d as { kind?: unknown }).kind === 'TCR_NOT_APPLIED'
          )
        ).toBe(false)
      } finally {
        nativeDetails.delete(detailKey)
      }
    }
  )
})

describe('explicit BOM source authorization', () => {
  it.each([
    ['10kΩ', 'XYZ10000', 'selected'],
    ['10000Ω', 'XYZ10000', 'selected'],
    ['1kΩ', 'XYZ10000', 'blocked'],
    ['10kΩ', 'UNKNOWN-1234', 'blocked'],
    ['10kΩ', 'GR0603F10KT5G00', 'blocked']
  ] as const)('applies the original explicit target only (%s / %s)', async (value, mpn, outcome) => {
    const pairs = [
      catalogPairFixture('resistor', 0, { mpn: 'XYZ10000', packageCode: '0603', specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } }),
      catalogPairFixture('resistor', 2, { mpn: 'XYZ1000', packageCode: '0603', specs: { resistanceOhm: 1000, tolerancePercent: 1, ratedPowerW: 0.25 } })
    ]
    const keys = pairs.map(pair => {
      const key = `${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`
      nativeDetails.set(key, pair.detail)
      return key
    })
    try {
      const { facts } = catalogFactsFromPairs(pairs)
      const h = harness(undefined, undefined, undefined, facts, materialRules)
      // Actual import adapter + application + real engine; native detail retrieval is synthetic.
      const imported = await parseImport(new TextEncoder().encode(`MPN,Value,Package,Tolerance,Power\n${mpn},${value},0603,±1%,0.1W`), 'csv')
      const [id] = await h.application.importSheet(source, imported, 'resistor')
      expect(bomRowReviewIssues(h.workspace.row(id)!)).toContain('manufacturer-value-review-required')
      await h.application.runRow(id)
      expect(bomRowReviewIssues(h.workspace.row(id)!).includes('manufacturer-value-review-required')).toBe(outcome !== 'selected')
      expect(await h.application.defaultIdentity(id)).toBe(outcome === 'selected' ? facts[0].identity : undefined)
      expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome })
      if (outcome === 'selected')
        expect(h.workspace.row(id)?.selection).toMatchObject({ trust: 'catalog-verified', manual: false, fact: { identity: facts[0].identity } })
      else {
        expect(h.workspace.row(id)?.selection).toBeNull()
        expect(await h.application.autoApply(id)).toMatchObject({ outcome: 'blocked' })
        expect(h.workspace.row(id)?.selection).toBeNull()
      }
    } finally { keys.forEach(key => nativeDetails.delete(key)) }
  })

  it('keeps a user-supplied MPN and an unresolved footprint independently reviewable', async () => {
    const pair = catalogPairFixture('resistor', 0, { mpn: 'XYZ10000', packageCode: '0603', specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 } })
    const h = harness(undefined, undefined, undefined, catalogFactsFromPairs([pair]).facts, materialRules)
    const imported = await parseImport(new TextEncoder().encode('MPN,Value,Footprint\nXYZ10000,10kΩ,R_0603_1005Metric'), 'csv')
    const [id] = await h.application.importSheet(source, imported, 'resistor', undefined, 'kicad')
    const view = await h.application.runRow(id)
    expect(view.blocked).toBe(false)
    expect(view.availableCount).toBeGreaterThan(0)
    expect(await h.application.defaultIdentity(id)).toBeUndefined()
    expect(await h.application.autoApply(id, 'bom-default')).toMatchObject({ outcome: 'blocked', reason: 'footprint-unresolved' })
    expect(h.workspace.row(id)?.source.cells).toEqual(expect.arrayContaining([expect.objectContaining({ display: 'R_0603_1005Metric' })]))
  })
})


it('invalidates a candidate run when the Catalog changes from unmounted to mounted', async () => {
  const h = harness()
  const [id] = await h.application.submitBomText('10kΩ 0603 ±1%', 'resistor')
  const { projection } = catalogFactsFromPairs([catalogPairFixture('resistor')])
  h.setCatalogRules(projection.rules)
  await expect(h.application.defaultIdentity(id)).rejects.toThrow('catalog-local-refresh-required')
  await expect(h.application.autoApply(id, 'bom-default')).rejects.toThrow('catalog-local-refresh-required')
  expect(h.workspace.row(id)?.selection).toBeNull()
})

it('rechecks live context and replacement state even after a successful cached default choice', async () => {
  const { fact } = catalogFactFixture('resistor', 0, { overrides: {
    mpn: 'CACHE-VERIFIED', packageCode: '0603',
    specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 }
  } })
  const h = harness(undefined, undefined, undefined, [fact])
  h.computation.automaticChoice = async (...args) => h.engine.automaticChoice(...args)
  const [id] = await h.application.submitBomText('10kΩ 0603 ±1%', 'resistor')
  expect(await h.application.defaultIdentity(id)).toBe(fact.identity)
  const evaluate = vi.spyOn(h.engine, 'assessPool')
  expect(await h.application.defaultIdentity(id)).toBe(fact.identity)
  expect(evaluate).not.toHaveBeenCalled()

  h.setRecommendation({ revision: 1, config: defaultAutoRecommendationConfig() })
  expect(await h.application.defaultIdentity(id)).toBeUndefined()
  await expect(h.application.autoApply(id)).rejects.toThrow('preference-changed-rerun-required')
  expect(h.workspace.row(id)?.selection).toBeNull()

  await h.application.runRow(id)
  expect(await h.application.defaultIdentity(id)).toBe(fact.identity)
  const choose = h.computation.automaticChoice
  let release!: () => void
  let reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { reached = resolve })
  h.computation.automaticChoice = async (...args) => {
    const result = await choose(...args)
    reached()
    await gate
    return result
  }
  const pending = h.application.defaultIdentity(id)
  await started
  await h.workspace.update(doc => ({ ...doc, rows: doc.rows.map(row => row.id === id && row.lastRun
    ? { ...row, lastRun: { ...row.lastRun, summary: { ...row.lastRun.summary, replacementOutcome: 'failed' } } }
    : row)
  }))
  release()
  expect(await pending).toBeUndefined()
  expect(await h.application.autoApply(id)).toMatchObject({ outcome: 'blocked' })
  expect(h.workspace.row(id)?.selection).toBeNull()
})

it('preserves candidate review but blocks both automatic modes and batch output when designators repeat or cannot be counted', async()=>{
  const h=harness(undefined,undefined,undefined,[],materialRules)
  const sheet=await parseImport(new TextEncoder().encode('Reference,Qty,Value,Footprint,Comment\n"R1-R3,R3",3,10kΩ,0603,check\n"R01,R1",2,10kΩ,0603,check\nR4-R6,2,10kΩ,0603,check'), 'csv')
  const original=await h.application.importSheet({...source,id:'designators-comment'},sheet,'resistor',undefined,'kicad')
  const ids=await h.application.importSheet({...source,id:'designators-confirmed'},sheet,'resistor',{4:'remark'},'kicad')
  expect(bomRowReviewIssues(h.workspace.row(original[0])!)).toEqual(['comment-role-ambiguous','reference-designator-duplicate'])
  expect(ids.map(id=>bomRowReviewIssues(h.workspace.row(id)!))).toEqual([['reference-designator-duplicate'],['reference-designator-unresolved'],['quantity-reference-conflict']])
  for(const id of ids){
    const view=await h.application.runRow(id)
    expect(view.blocked).toBe(false)
    expect(view.availableCount).toBeGreaterThan(0)
    expect(await h.application.defaultIdentity(id)).toBeUndefined()
    for(const mode of ['catalog-verified','bom-default'] as const) expect(await h.application.autoApply(id,mode)).toMatchObject({outcome:'blocked',reason:bomRowReviewIssues(h.workspace.row(id)!)[0]})
    expect(h.workspace.row(id)?.selection).toBeNull()
  }
  const result=await h.application.applyBomRows(ids)
  expect(result.blocked).toBe(ids.length)
  expect(result.rowReasons).toEqual(Object.fromEntries(ids.map(id=>[id,{reason:bomRowReviewIssues(h.workspace.row(id)!)[0]}])))
  expect(ids.map(id=>h.workspace.row(id)?.source.cells)).toEqual(sheet.rows.map(row=>row.cells))
})


describe('structured group application remains atomic and explicitly scoped', () => {
  async function groupFixture() {
    const { fact, pair } = catalogFactFixture('resistor', 0, {
      hydrated: false,
      overrides: {
        mpn: 'GROUP-SYNTHETIC-10000',
        packageCode: '0603',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 }
      }
    })
    const detailKey = `${pair.item.partKey}:${pair.item.packageId}:${pair.item.version}:${pair.item.archiveSha256}`
    nativeDetails.set(detailKey, pair.detail)
    const h = harness(undefined, undefined, undefined, [fact])
    const imported = await parseImport(
      new TextEncoder().encode(
        'Reference,Qty,Value,Footprint,Tolerance,Power\nR1,1,10kΩ,0603,±1%,1/10W\nR2,1,10kΩ,0603,±1%,1/10W\nR3,1,10kΩ,0603,±1%,1/10W\nR4,1,10kΩ,0603,±1%,1/4W\nR5,1,10kΩ,0603,±1%,'
      ), 'csv'
    )
    const ids = await h.application.importSheet(source, imported, 'resistor')
    await h.application.runRows(ids)
    return { ...h, ids, detailKey, detail: pair.detail }
  }

  it('publishes only explicitly previewed empty targets and undo does not overwrite a later edit', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0, 2), 'GROUP-SYNTHETIC-10000', signal, () => {})
    expect(preview.rows).toEqual(h.ids.slice(0,2).map(id => ({id, status:'ready'})))
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
    expect(await h.application.confirmBomGroup(preview.token, signal)).toBe(2)
    expect(h.workspace.current.rows.map(row => row.selection?.trust ?? null)).toEqual(['catalog-verified','catalog-verified',null,null,null])
    await h.application.removeSelection(h.ids[1])
    const later = (await h.application.page(h.ids[1],0,100))[0]
    await h.application.saveDraft(h.ids[1], later, 'later independent choice')
    expect(await h.application.undoBomGroup()).toBe(1)
    expect(h.workspace.row(h.ids[0])?.selection).toBeNull()
    expect(h.workspace.row(h.ids[1])?.selection?.reason).toBe('later independent choice')
    expect(h.workspace.row(h.ids[0])?.selectionHistory).toHaveLength(1)
  })

  it('rejects mismatched or missing critical constraints and retains existing drafts', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    await expect(h.application.previewBomGroup([h.ids[0],h.ids[3]], 'GROUP-SYNTHETIC-10000', signal, () => {})).rejects.toThrow('candidate-confirmation-ineligible')
    await expect(h.application.previewBomGroup([h.ids[0],h.ids[4]], 'GROUP-SYNTHETIC-10000', signal, () => {})).rejects.toThrow('candidate-confirmation-ineligible')
    const candidate = (await h.application.page(h.ids[1],0,100))[0]
    await h.application.saveDraft(h.ids[1], candidate, 'existing draft')
    const preview = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    expect(preview.rows.map(row=>row.status)).toEqual(['ready','selected'])
    await h.application.confirmBomGroup(preview.token,signal)
    expect(h.workspace.row(h.ids[1])?.selection?.reason).toBe('existing draft')
    expect(h.workspace.row(h.ids[1])?.selection?.trust).toBe('unverified')
  })

  it('refuses stale, cancelled and failed authorizations with no partial publication', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    await h.application.runRow(h.ids[1])
    await expect(h.application.confirmBomGroup(preview.token,signal)).rejects.toThrow('session-selection-superseded')
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
    const next = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    const controller = new AbortController()
    controller.abort()
    await expect(h.application.confirmBomGroup(next.token,controller.signal)).rejects.toThrow('cancelled')
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
    const latest = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    h.setRecommendation({ revision: 7, config: defaultAutoRecommendationConfig() })
    await expect(h.application.confirmBomGroup(latest.token,signal)).rejects.toThrow()
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
  })

  it('cancels preview after first checked row and rechecks existing selections before atomic publish', async () => {
    const h = await groupFixture()
    const controller = new AbortController()
    await expect(h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',controller.signal,() => controller.abort())).rejects.toThrow('cancelled')
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    const candidate = (await h.application.page(h.ids[1],0,100))[0]
    await h.application.saveDraft(h.ids[1],candidate,'later choice')
    await expect(h.application.confirmBomGroup(preview.token,signal)).rejects.toThrow('session-selection-superseded')
    expect(h.workspace.row(h.ids[0])?.selection).toBeNull()
    expect(h.workspace.row(h.ids[1])?.selection?.reason).toBe('later choice')
  })

  it('fails closed when current Catalog changes or atomic publication fails', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    const {projection} = catalogFactsFromPairs([catalogPairFixture('resistor')])
    h.setCatalogRules(projection.rules)
    await expect(h.application.confirmBomGroup(preview.token,signal)).rejects.toThrow('catalog-local-refresh-required')
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
    h.setCatalogRules(undefined)
    const latest = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    vi.spyOn(h.workspace, 'applyVerifiedGroup').mockRejectedValueOnce(new Error('session-limit'))
    await expect(h.application.confirmBomGroup(latest.token,signal)).rejects.toThrow('session-limit')
    expect(h.workspace.current.rows.every(row => row.selection === null)).toBe(true)
  })


  it('captures undo receipt before listener microtasks can independently replace a published target', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,()=>{})
    let later: Promise<void> | undefined
    const dispose = h.workspace.subscribe(() => {
      if (later || !h.workspace.row(h.ids[1])?.selection) return
      later = h.workspace.update(doc => ({
        ...doc,
        rows: doc.rows.map(row => row.id !== h.ids[1] || !row.selection ? row : ({
          ...row,
          selectionHistory: [...(row.selectionHistory ?? []), row.selection],
          selection: {...row.selection, trust: 'unverified', manual: true, recommended: false, reason: 'listener later edit'}
        }))
      }))
    })
    expect(await h.application.confirmBomGroup(preview.token,signal)).toBe(2)
    await later
    dispose()
    expect(h.workspace.row(h.ids[1])?.selection?.reason).toBe('listener later edit')
    expect(await h.application.undoBomGroup()).toBe(1)
    expect(h.workspace.row(h.ids[1])?.selection?.reason).toBe('listener later edit')
  })

  it('invalidates overlapping and explicitly cancelled previews', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    let latest: ReturnType<typeof h.application.previewBomGroup> | undefined
    const first = h.application.previewBomGroup(h.ids.slice(0,2),'GROUP-SYNTHETIC-10000',signal,() => {
      latest ??= h.application.previewBomGroup(h.ids.slice(0,1),'GROUP-SYNTHETIC-10000',signal,()=>{})
    })
    await expect(first).rejects.toThrow('cancelled')
    const result = await latest!
    h.application.cancelBomGroupPreview()
    await expect(h.application.confirmBomGroup(result.token,signal)).rejects.toThrow('session-selection-superseded')
    expect(h.workspace.current.rows.every(row=>row.selection === null)).toBe(true)
  })

  it('separates rows with different Grade (AEC-Q200 vs Commercial) or Manufacturer even under EDA presets and column overrides', async () => {
    const { fact } = catalogFactFixture('resistor', 0, {
      hydrated: false,
      overrides: {
        mpn: 'GROUP-SYNTHETIC-10000',
        packageCode: '0603',
        specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 }
      }
    })
    const h = harness(undefined, undefined, undefined, [fact])
    const sheet = await parseImport(
      new TextEncoder().encode(
        'Reference,Qty,Value,Footprint,Tolerance,Power,Grade,Manufacturer\n' +
          'R1,1,10kΩ,0603,±1%,1/10W,AEC-Q200,Yageo\n' +
          '"R2,R3",2,10kΩ,0603,±1%,1/10W,AEC-Q200,Yageo\n' +
          'R4,1,10kΩ,0603,±1%,1/10W,Commercial,Yageo\n' +
          'R5,1,10kΩ,0603,±1%,1/10W,AEC-Q200,Vishay'
      ),
      'csv'
    )
    // EDA preset drops unknown Grade column from structured fields; column override keeps explicit mapping.
    const ids = await h.application.importSheet(source, sheet, 'resistor', { 6: 'unknown' }, 'kicad')
    await h.application.runRows(ids)
    const keys = ids.map((id) => structuredReviewKey(h.workspace.row(id)!))
    expect(keys[0]).toBeTruthy()
    expect(keys[0]).toBe(keys[1])
    expect(keys[2]).not.toBe(keys[0])
    expect(keys[3]).not.toBe(keys[0])
    const signal = new AbortController().signal
    await expect(
      h.application.previewBomGroup([ids[0], ids[2]], 'GROUP-SYNTHETIC-10000', signal, () => {})
    ).rejects.toThrow('candidate-confirmation-ineligible')
    await expect(
      h.application.previewBomGroup([ids[0], ids[3]], 'GROUP-SYNTHETIC-10000', signal, () => {})
    ).rejects.toThrow('candidate-confirmation-ineligible')
  })

  it('clears group undo availability when workspace is cleared', async () => {
    const h = await groupFixture()
    const signal = new AbortController().signal
    const preview = await h.application.previewBomGroup(h.ids.slice(0, 2), 'GROUP-SYNTHETIC-10000', signal, () => {})
    expect(await h.application.confirmBomGroup(preview.token, signal)).toBe(2)
    expect(h.application.hasGroupUndo).toBe(true)
    await h.application.clear()
    expect(h.application.hasGroupUndo).toBe(false)
  })

  it('replaces the previous paste batch instead of appending duplicates when edited BOM text is re-matched', async () => {
    const { workspace, application } = harness()
    const imported = (await application.importSheet(source, await sheet(), 'resistor')).slice(0, 1)
    const first = await application.runBomBatch(
      '电阻 0402 10k 1%\n电阻 0402 4.7k 1%',
      null,
      imported,
      { replacePasteBatch: true }
    )
    expect(first.textCount).toBe(2)
    expect(workspace.current.rows.filter((row) => row.entry === 'bom')).toHaveLength(2)
    expect(workspace.current.rows.filter((row) => row.entry === 'import')).toHaveLength(3)

    const second = await application.runBomBatch(
      '电阻 0402 10k 1%\n电阻 0402 4.7k 1%\n100nF 0603 X7R 50V ±10%',
      null,
      imported,
      { replacePasteBatch: true }
    )
    expect(second.textCount).toBe(3)
    const bomRows = workspace.current.rows.filter((row) => row.entry === 'bom')
    expect(bomRows).toHaveLength(3)
    expect(bomRows.map((row) => row.source.rowNumber)).toEqual([1, 2, 3])
    expect(workspace.current.rows.filter((row) => row.entry === 'import')).toHaveLength(3)

    // Clearing text to run only imported rows keeps prior rows intact
    const importedOnly = await application.runBomBatch('', null, imported, { replacePasteBatch: true })
    expect(importedOnly.textCount).toBe(0)
    expect(workspace.current.rows.filter((row) => row.entry === 'bom')).toHaveLength(3)
  })

  it('replaces inline drafts silently but requires consent for adopted rows and rejects stale consent', async () => {
    const { workspace, application } = harness()
    const text = '电阻 0402 10k 1%\n电阻 0402 4.7k 1%'
    const edited = text + '\n100nF 0603 X7R 50V ±10%'
    const prompts: number[][] = []
    const run = (input: string, consent: () => Promise<boolean>) =>
      application.runBomBatch(input, null, [], {
        replacePasteBatch: true,
        async confirmReplacement(total, affected) {
          prompts.push([total, affected])
          return consent()
        }
      })
    const cancel = async () => false
    const initial = await run(edited, cancel)
    await application.applyBomRows(initial.rowIds, initial)
    const batch = await run(text, cancel)
    expect(batch.textCount).toBe(2)
    await application.applyBomRows(batch.rowIds, batch)
    expect(await application.adoptBomDrafts([batch.rowIds[0]])).toBe(1)
    expect((await run(text, cancel)).rowIds).toEqual(batch.rowIds)
    expect(prompts).toEqual([])
    const before = workspace.current
    expect((await run(edited, cancel)).cancelled).toBe(true)
    expect(workspace.current).toEqual(before)
    expect(prompts).toEqual([[2, 1]])
    await expect(run(edited, async () => {
      await application.adoptBomDrafts([batch.rowIds[1]])
      return true
    })).rejects.toThrow('session-selection-superseded')
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(2)
    const replaced = await run(edited, async () => true)
    expect(prompts).toEqual([[2, 1], [2, 1], [2, 2]])
    expect(replaced.textCount).toBe(3)
    expect(workspace.current.rows.map(row => row.id)).toEqual(replaced.rowIds)
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(0)
  })

  it('keeps automatic BOM drafts out of selection results until adopted, and clearSelections leaves unadopted drafts untouched', async () => {
    const { workspace, application } = harness()
    const batch = await application.runBomBatch(
      '电阻 0402 10k 1%\n电阻 0402 4.7k 1%',
      null,
      [],
      { replacePasteBatch: true }
    )
    const applied = await application.applyBomRows(batch.rowIds, batch)
    expect(applied.drafted).toBe(2)
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(0)

    const [firstId, secondId] = batch.rowIds
    expect(await application.adoptBomDrafts([firstId])).toBe(1)
    expect(workspace.row(firstId)?.selection).toMatchObject({
      trust: 'unverified',
      manual: true,
      recommended: false
    })
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(1)

    // Clearing Selection Results clears only the adopted row, preserving the second row's inline draft
    const cleared = await application.clearSelections()
    expect(cleared).toEqual({ removed: 1, retained: 0 })
    expect(workspace.row(firstId)?.selection).toBeNull()
    expect(workspace.row(secondId)?.selection).toMatchObject({
      trust: 'unverified',
      manual: false
    })
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(0)

    // Re-adopting the remaining draft promotes it cleanly; repeating is a no-op
    expect(await application.adoptBomDrafts([firstId, secondId])).toBe(1)
    expect(await application.adoptBomDrafts([secondId])).toBe(0)
    expect(businessSelectionOutput(workspace.current).rows).toHaveLength(1)
  })

})
