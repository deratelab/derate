/**
 * SI-3：Series Import confirmed set → catalog 差分与 match 接入验收。
 *
 * 独立性口径：
 * - **只提案，不写源码**：`proposal.applied === false`，调用方 catalog 内容与总数不变；
 * - 差分输入只来自 SI-1 import result 的 confirmed 记录，不从 parser / 码表 / generator 合成；
 * - 匹配验证**复用现有 evaluator**（`evaluateSearch` / `evaluateSpec` / `evaluateContext`），
 *   对「真实库 ∪ 提案条目」执行，不建第二套 evaluator；`partDatabase` 本身不被修改；
 * - 覆盖新增 / 已存在 / 重复 / 冲突 / 无直接来源 SKU 五类，并验证确定性。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { historicalCatalogPath, partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryBom, evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, generateResistorRule, evaluateMaterialLibraryRequest } from '../support/historical-material-business'
import type { InductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { SERIES_ADAPTERS } from '../../../tools/part-number-series-import/adapters'
import {
  buildCatalogProposal,
  buildProposedEntry
} from '../../../tools/part-number-series-import/catalog-proposal'
import { prepareSeriesImport } from '../../../tools/part-number-series-import/prepare'
import { readReplayFile, resolveReplayPath } from '../../../tools/part-number-series-import/evidence-paths'
import type { SeriesImportManifest, SeriesImportReport } from '../../../tools/part-number-series-import/types'

const frontendRoot = path.resolve(__dirname, '../../..')
const manifestDirectory = 'docs/maintenance/evidence/part-number/series-import'
const cliPath = path.resolve(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')
const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'series-import-catalog-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})
const MANIFEST_FILES: Readonly<Record<string, string>> = {
  'cctc-tcc': 'cctc-tcc.source-manifest.v1.json',
  'scientic-skfb': 'scientic-skfb.source-manifest.v1.json',
  'giantohm-gr': 'giantohm-gr.source-manifest.v1.json',
  'samsung-cl': 'samsung-cl.source-manifest.v1.json'
}

/** SI-1/2 的三家原始样本；Samsung CL 是后续维护侧接入，不计入旧三家计数。 */
const LEGACY_SERIES_KEYS = ['cctc-tcc', 'scientic-skfb', 'giantohm-gr'] as const

function loadManifest(seriesKey: string): SeriesImportManifest {
  const file = MANIFEST_FILES[seriesKey]
  if (!file) throw new Error(`unknown seriesKey ${seriesKey}`)
  return JSON.parse(readReplayFile(manifestDirectory + '/' + file, process.env, frontendRoot).toString('utf8')) as SeriesImportManifest
}

// 报告从真实 manifest 装配一次。变异与重排只作用于每次取出的数据副本。
const prepared = SERIES_ADAPTERS.map(adapter => ({
  adapter,
  report: prepareSeriesImport(loadManifest(adapter.seriesKey), frontendRoot).report
}))

function realInputs() {
  return prepared.map(({ adapter, report }) => ({
    adapter,
    report: structuredClone(report),
    existingEntries: partDatabase
  }))
}

const proposal = buildCatalogProposal(realInputs())
const entryOf = (partNumber: string) => proposal.entries.find((entry) => entry.normalizedPartNumber === partNumber)

const ADD_PN = 'SKFB252010PL2R2M'
const addEntry = entryOf(ADD_PN)
const proposedEntry = addEntry?.proposedSpecs
  ? buildProposedEntry(
      SERIES_ADAPTERS.find((adapter) => adapter.seriesKey === 'scientic-skfb')!,
      ADD_PN,
      addEntry.proposedSpecs
    )
  : null

/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
function evaluateExact(category: 'resistor' | 'mlcc' | 'inductor', pn: string, entries = partDatabase) {
  const request = { category, exactPartNumber: pn, textTokens: [], capability: {} }
  const pool = evaluateMaterialLibraryRequest(request, entries, 'identity')
  return {
    request,
    blocked: false,
    pool,
    requestErrors: pool.requestErrors,
    missingCore: pool.missingCore,
    complete: pool.complete,
    totalCount: pool.totalCount,
    decisions: pool.page(0, 100)
  }
}

describe('SI-3 来源边界与差分结构', () => {
  it('confirmed 边界：旧三家 TCC 2 / SKFB 4 / GR 0，Samsung CL 追加 5', () => {
    const counts = SERIES_ADAPTERS.map((adapter) => [adapter.seriesKey, adapter.confirmedPartNumbers.length])
    expect(counts).toEqual([
      ['cctc-tcc', 2],
      ['scientic-skfb', 4],
      ['giantohm-gr', 0],
      ['samsung-cl', 5]
    ])
    expect(counts.slice(0, 3)).toEqual([
      ['cctc-tcc', 2],
      ['scientic-skfb', 4],
      ['giantohm-gr', 0]
    ])
  })

  it('只提案不写源码：applied=false 且 catalog 未被修改', () => {
    expect(proposal.applied).toBe(false)
    expect(partDatabase).toHaveLength(101)
    expect(partDatabase.some((entry) => entry.partNumber === ADD_PN)).toBe(false)
  })

  it('条目按 PN 排序、每个 PN 仅一条，counts 与条目数自洽', () => {
    const partNumbers = proposal.entries.map((entry) => entry.normalizedPartNumber)
    expect(partNumbers).toEqual([...partNumbers].sort())
    expect(new Set(partNumbers).size).toBe(partNumbers.length)
    expect(proposal.counts.ADD + proposal.counts.UNCHANGED + proposal.counts.CONFLICT + proposal.counts.DEFERRED).toBe(
      proposal.entries.length
    )
    // 旧三家合计不变（ADD 1 / UNCHANGED 5）；Samsung CL 追加 5 条 UNCHANGED
    expect(proposal.counts).toEqual({ ADD: 1, UNCHANGED: 10, CONFLICT: 0, DEFERRED: 0 })
    const legacyOnly = buildCatalogProposal(
      realInputs().filter((input) => (LEGACY_SERIES_KEYS as readonly string[]).includes(input.adapter.seriesKey))
    )
    expect(legacyOnly.counts).toEqual({ ADD: 1, UNCHANGED: 5, CONFLICT: 0, DEFERRED: 0 })
    const samsungOnly = buildCatalogProposal(
      realInputs().filter((input) => input.adapter.seriesKey === 'samsung-cl')
    )
    expect(samsungOnly.counts).toEqual({ ADD: 0, UNCHANGED: 5, CONFLICT: 0, DEFERRED: 0 })
  })

  it('重复执行与输入顺序无关：输出字节一致', () => {
    const first = buildCatalogProposal(realInputs())
    const second = buildCatalogProposal([...realInputs()].reverse())
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  })
})

describe('SI-3 已存在：UNCHANGED', () => {
  const unchanged = [
    ['cctc-tcc', 'TCC0603X5R106M6R3CT'],
    ['cctc-tcc', 'TCC0603X7R104K500CT'],
    ['scientic-skfb', 'SKFB160808PB2R2M'],
    ['scientic-skfb', 'SKFB201210PL1R0MH01'],
    ['scientic-skfb', 'SKFB322512-2R2M']
  ] as const

  for (const [seriesKey, partNumber] of unchanged) {
    it(`${partNumber} 与库内既有条目逐字段一致（无差异、不产生变更）`, () => {
      const entry = entryOf(partNumber)
      expect(entry, `${partNumber} 应有条目`).toBeDefined()
      expect(entry?.seriesKey).toBe(seriesKey)
      expect(entry?.disposition).toBe('UNCHANGED')
      expect(entry?.fieldDiffs).toEqual([])
      expect(entry?.proposedSpecs).toEqual(entry?.existingSpecs)
      expect(entry?.evidenceIds.length).toBeGreaterThan(0)
    })
  }
})

describe('SI-3 新增：ADD（仅提案）', () => {
  it(`唯一 ADD 是 ${ADD_PN}，specs 与来源字段一致`, () => {
    const adds = proposal.entries.filter((entry) => entry.disposition === 'ADD')
    expect(adds.map((entry) => entry.normalizedPartNumber)).toEqual([ADD_PN])
    expect(addEntry?.category).toBe('inductor')
    expect(addEntry?.manufacturer).toBe('Scientic')
    expect(addEntry?.existingSpecs).toBeNull()
    // 来源字段：Part No. Definition 第 ②/④/⑤ 项 + 物理页 6 DCR Max.
    expect(addEntry?.proposedSpecs).toEqual({
      inductance: '2.2μH',
      tolerance: '±20%',
      size: '2.5×2.0mm',
      dcr: '109mΩ'
    })
    expect(addEntry?.provenance.some((item) => item.includes('skfb-252010-spec'))).toBe(true)
  })

  it('ADD 才构造拟写入条目；UNCHANGED 不产生拟写入条目', () => {
    expect(proposedEntry).not.toBeNull()
    expect(proposedEntry?.partNumber).toBe(ADD_PN)
    expect(proposedEntry?.category).toBe('inductor')
    expect(proposedEntry?.specs).toEqual(addEntry?.proposedSpecs)
    expect(proposedEntry?.keywords).toContain('252010')
    for (const entry of proposal.entries.filter((item) => item.disposition === 'UNCHANGED')) {
      expect(entry.existingSpecs, entry.normalizedPartNumber).not.toBeNull()
    }
  })

  it('SKFB252010PL2R2M 的 corpus-only 状态未被本阶段改变', () => {
    expect(partDatabase.some((entry) => entry.partNumber === ADD_PN)).toBe(false)
    expect(proposal.notes.some((note) => note.includes('corpus-only'))).toBe(true)
  })
})

describe('SI-3 无直接来源 SKU：GR', () => {
  it('GR confirmed=0，不产生任何条目（不合成、不补位）', () => {
    expect(proposal.entries.filter((entry) => entry.seriesKey === 'giantohm-gr')).toEqual([])
    expect(proposal.seriesKeys).toContain('giantohm-gr')
  })

  it('GR 产生补资料请求，且不宣称三家 catalog 全覆盖', () => {
    expect(proposal.acquisitionRequests).toEqual([
      expect.objectContaining({ seriesKey: 'giantohm-gr', reason: 'NO_DIRECT_CONFIRMED_SKU_EVIDENCE' })
    ])
    expect(proposal.counts.ADD).toBe(1)
  })

  it('GR 库内既有条目与 generator 未被批量移除（回归）', () => {
    expect(partDatabase.some((entry) => entry.partNumber === 'GR0603F10KT5G00')).toBe(true)
    const generated = generateResistorRule('GR', { resistanceOhm: 10_000, package: '0603', tolerance: '±1%' })
    expect(generated.candidates.some((candidate) => candidate.partNumber === 'GR0603F10KT5G00')).toBe(true)
  })
})

describe('SI-3 冲突与重复', () => {
  it('来源事实与库内不一致 → CONFLICT，且不覆盖既有条目', () => {
    const conflicting: PartDatabaseEntry[] = partDatabase.map((entry) =>
      entry.partNumber === 'TCC0603X7R104K500CT'
        ? { ...entry, specs: { ...entry.specs, voltage: '25V' } }
        : entry
    )
    const result = buildCatalogProposal(
      realInputs().map((input) => ({ ...input, existingEntries: conflicting }))
    )
    const conflict = result.entries.find((entry) => entry.normalizedPartNumber === 'TCC0603X7R104K500CT')
    expect(conflict?.disposition).toBe('CONFLICT')
    expect(conflict?.fieldDiffs).toEqual([{ field: 'voltage', proposed: '50V', existing: '25V' }])
    expect(conflict?.existingSpecs?.voltage).toBe('25V')
    // 既有条目未被改写
    expect(conflicting.find((entry) => entry.partNumber === 'TCC0603X7R104K500CT')?.specs.voltage).toBe('25V')
    expect(result.counts.CONFLICT).toBe(1)
  })

  it('身份不一致（category / manufacturer）同样判 CONFLICT', () => {
    const renamed: PartDatabaseEntry[] = partDatabase.map((entry) =>
      entry.partNumber === 'SKFB322512-2R2M' ? { ...entry, manufacturer: 'OtherBrand' } : entry
    )
    const result = buildCatalogProposal(realInputs().map((input) => ({ ...input, existingEntries: renamed })))
    const conflict = result.entries.find((entry) => entry.normalizedPartNumber === 'SKFB322512-2R2M')
    expect(conflict?.disposition).toBe('CONFLICT')
    expect(conflict?.fieldDiffs).toEqual([{ field: 'manufacturer', proposed: 'Scientic', existing: 'OtherBrand' }])
  })

  it('身份与字段完全一致：正常去重，不产生虚假冲突', () => {
    const inputs = realInputs()
    const doubled = [...inputs, ...inputs]
    const result = buildCatalogProposal(doubled)
    expect(result.entries).toHaveLength(proposal.entries.length)
    expect(result.counts).toEqual(proposal.counts)
    expect(result.counts.CONFLICT).toBe(0)
    expect(result.entries.every((entry) => entry.variants === undefined)).toBe(true)
    // 旧三家 6 条去重不变；Samsung CL 五条同样一致去重（追加而非替换）
    expect(result.duplicates.map((item) => item.normalizedPartNumber)).toEqual([
      'CL05B104KA5NNNC',
      'CL10B104KA8NNNC',
      'CL10B104KB8NNNC',
      'CL21B105KBFNNNE',
      'CL31B106KLHNNNE',
      'SKFB160808PB2R2M',
      'SKFB201210PL1R0MH01',
      'SKFB252010PL2R2M',
      'SKFB322512-2R2M',
      'TCC0603X5R106M6R3CT',
      'TCC0603X7R104K500CT'
    ])
    expect(result.duplicates.every((item) => item.confirmations === 2)).toBe(true)
    expect(result.duplicates.every((item) => item.seriesKeys.length >= 1)).toBe(true)
    // 去重后证据集合为两处输入的并集（同内容，去重后仍为该 PN 的证据集）
    for (const duplicate of result.duplicates) {
      const entry = result.entries.find((item) => item.normalizedPartNumber === duplicate.normalizedPartNumber)
      expect(entry?.evidenceIds).toEqual(duplicate.evidenceIds)
    }
  })

  it('缺必需字段 → DEFERRED，不猜测补位、不提案', () => {
    const inputs = realInputs()
    const skfbIndex = inputs.findIndex((input) => input.adapter.seriesKey === 'scientic-skfb')
    const original = inputs[skfbIndex]
    const stripped = structuredClone(original.report)
    const record = stripped.confirmedSkuEvidence.records.find(
      (item) => item.normalizedPartNumber === 'SKFB160808PB2R2M'
    )
    if (!record) throw new Error('fixture must contain SKFB160808PB2R2M confirmation')
    record.fields = record.fields.filter((field) => field.field !== 'dcr')

    const result = buildCatalogProposal(
      inputs.map((input, index) => (index === skfbIndex ? { ...input, report: stripped } : input))
    )
    const deferred = result.entries.find((entry) => entry.normalizedPartNumber === 'SKFB160808PB2R2M')
    expect(deferred?.disposition).toBe('DEFERRED')
    expect(deferred?.reasons.join(' ')).toContain('dcr')
    expect(result.counts.DEFERRED).toBe(1)
  })
})

describe('SI-3 同 PN 聚合：只有一致才去重，否则整组 CONFLICT', () => {
  type RealInput = ReturnType<typeof realInputs>[number]

  function inputOf(seriesKey: string): RealInput {
    const input = realInputs().find((item) => item.adapter.seriesKey === seriesKey)
    if (!input) throw new Error(`missing input ${seriesKey}`)
    return input
  }

  /** 只克隆纯数据 report，adapter（含函数）按引用保留 */
  function mutatedInput(seriesKey: string, mutate: (report: SeriesImportReport) => void): RealInput {
    const base = inputOf(seriesKey)
    const report = structuredClone(base.report) as SeriesImportReport
    mutate(report)
    return { adapter: base.adapter, report, existingEntries: base.existingEntries }
  }

  function renamedInput(seriesKey: string, fromPn: string, toPn: string): RealInput {
    return mutatedInput(seriesKey, (report) => {
      const record = report.confirmedSkuEvidence.records.find((item) => item.normalizedPartNumber === fromPn)
      if (!record) throw new Error(`missing record ${fromPn}`)
      record.normalizedPartNumber = toPn
    })
  }

  function fieldMutatedInput(seriesKey: string, pn: string, field: string, value: string): RealInput {
    return mutatedInput(seriesKey, (report) => {
      const record = report.confirmedSkuEvidence.records.find((item) => item.normalizedPartNumber === pn)
      const fact = record?.fields.find((item) => item.field === field)?.facts[0]
      if (!fact) throw new Error(`missing field ${field} in ${pn}`)
      fact.normalizedValue = value
    })
  }

  it('跨厂商同 PN 碰撞 → CONFLICT，且该 PN 不产生 ADD', () => {
    const tcc = inputOf('cctc-tcc')
    const skfbRenamed = renamedInput('scientic-skfb', 'SKFB160808PB2R2M', 'TCC0603X7R104K500CT')
    const result = buildCatalogProposal([tcc, skfbRenamed])

    const conflict = result.entries.find((entry) => entry.normalizedPartNumber === 'TCC0603X7R104K500CT')
    expect(conflict?.disposition).toBe('CONFLICT')
    expect(conflict?.seriesKeys).toEqual(['cctc-tcc', 'scientic-skfb'])
    expect(conflict?.variants?.map((variant) => variant.manufacturer).sort()).toEqual(['CCTC (三环)', 'Scientic'])
    expect(conflict?.variants).toHaveLength(2)
    // 整个分组暂停：不 ADD，也不把任一变体当代表去重
    expect(result.entries.filter((entry) => entry.disposition === 'ADD').map((entry) => entry.normalizedPartNumber)).toEqual([
      ADD_PN
    ])
    expect(result.duplicates.some((item) => item.normalizedPartNumber === 'TCC0603X7R104K500CT')).toBe(false)
  })

  it('同系列同 PN 的 DCR 109mΩ / 999mΩ → CONFLICT，ADD=0', () => {
    // 同一系列的**两处**确认（真实输入 + 改过 dcr 的输入），构成同 PN 同系列字段分歧
    const mutated = fieldMutatedInput('scientic-skfb', ADD_PN, 'dcr', '999')
    const result = buildCatalogProposal([...realInputs(), mutated])

    const conflict = result.entries.find((entry) => entry.normalizedPartNumber === ADD_PN)
    expect(conflict?.disposition).toBe('CONFLICT')
    expect(conflict?.variants).toHaveLength(2)
    expect([...(conflict?.variants ?? [])].map((variant) => variant.specs.dcr).sort()).toEqual(['109mΩ', '999mΩ'])
    expect(conflict?.seriesKeys).toEqual(['scientic-skfb'])
    expect(result.counts.ADD).toBe(0)
    expect(result.counts.CONFLICT).toBe(1)
    // 冲突 PN 不进入 duplicates（不是一致去重）；其余一致 PN 仍正常去重
    expect(result.duplicates.map((item) => item.normalizedPartNumber)).toEqual([
      'SKFB160808PB2R2M',
      'SKFB201210PL1R0MH01',
      'SKFB322512-2R2M'
    ])
    expect(result.duplicates.every((item) => item.confirmations === 2)).toBe(true)
  })

  it('冲突输入换序 → 结果与证据集合一致、输出字节确定', () => {
    const tcc = inputOf('cctc-tcc')
    const skfbRenamed = renamedInput('scientic-skfb', 'SKFB160808PB2R2M', 'TCC0603X7R104K500CT')
    const forward = buildCatalogProposal([tcc, skfbRenamed])
    const backward = buildCatalogProposal([skfbRenamed, tcc])

    expect(JSON.stringify(backward)).toBe(JSON.stringify(forward))
    const forwardConflict = forward.entries.find((entry) => entry.normalizedPartNumber === 'TCC0603X7R104K500CT')
    const backwardConflict = backward.entries.find((entry) => entry.normalizedPartNumber === 'TCC0603X7R104K500CT')
    expect(backwardConflict?.variants).toEqual(forwardConflict?.variants)
    expect(backwardConflict?.evidenceIds).toEqual(forwardConflict?.evidenceIds)
    expect(backwardConflict?.provenance).toEqual(forwardConflict?.provenance)
    // 证据集合覆盖两个来源，不因顺序丢失
    expect(forwardConflict?.provenance.some((item) => item.includes('cctc-approval-sheet'))).toBe(true)
    expect(forwardConflict?.provenance.some((item) => item.includes('skfb-160808-spec'))).toBe(true)
  })

  it('同 PN 三次确认（A/B 同字段不同证据 + C 字段冲突）：variants 全序稳定，任意排列逐字节一致', () => {
    const inputA = inputOf('scientic-skfb')
    const inputB = mutatedInput('scientic-skfb', (report) => {
      const record = report.confirmedSkuEvidence.records.find((item) => item.normalizedPartNumber === ADD_PN)
      if (!record) throw new Error(`missing record ${ADD_PN}`)
      // 身份与字段不变，仅追加一条 corroboration 证据，且**故意保持未排序**顺序
      // （'…pl-2r2-m' 在前）——验证参与排序的数组会先规范化去重再排序
      record.evidenceIds = [...record.evidenceIds, 'skfb-252010-corrob-2']
    })
    const inputC = fieldMutatedInput('scientic-skfb', ADD_PN, 'dcr', '999')

    const permutations = [
      buildCatalogProposal([inputA, inputB, inputC]),
      buildCatalogProposal([inputB, inputA, inputC]),
      buildCatalogProposal([inputC, inputB, inputA])
    ]

    // 逐字节一致
    expect(JSON.stringify(permutations[1])).toBe(JSON.stringify(permutations[0]))
    expect(JSON.stringify(permutations[2])).toBe(JSON.stringify(permutations[0]))

    for (const result of permutations) {
      const conflict = result.entries.find((entry) => entry.normalizedPartNumber === ADD_PN)
      expect(conflict?.disposition).toBe('CONFLICT')
      expect(result.counts.ADD).toBe(0)
      // 两个变体（109mΩ / 999mΩ），同 key 下 A、B 的兜底顺序由 evidenceIds 决定
      expect(conflict?.variants).toHaveLength(3)
      expect(conflict?.variants?.map((variant) => variant.specs.dcr)).toEqual(['109mΩ', '109mΩ', '999mΩ'])
      // 同 variantKey 下按 evidenceIds 字典序兜底：含 corroboration 证据的 B 排在 A 之前；
      // C 的 variantKey（dcr=999mΩ）不同，排在两个 109mΩ 变体之后。顺序由全序规则决定，与输入排列无关。
      expect(conflict?.variants?.map((variant) => variant.evidenceIds)).toEqual([
        ['skfb-252010-corrob-2', 'skfb-252010-pl-2r2-m'],
        ['skfb-252010-pl-2r2-m'],
        ['skfb-252010-pl-2r2-m']
      ])
      // 证据并集完整覆盖三处确认
      expect(conflict?.evidenceIds).toEqual([
        'skfb-252010-corrob-2',
        'skfb-252010-pl-2r2-m'
      ])
      expect(conflict?.provenance.length).toBeGreaterThan(0)
      expect(conflict?.seriesKeys).toEqual(['scientic-skfb'])
      expect(result.duplicates.some((item) => item.normalizedPartNumber === ADD_PN)).toBe(false)
    }
  })

  it('同系列同 PN 字段冲突换序同样确定', () => {
    const skfb = inputOf('scientic-skfb')
    const others = realInputs().filter((input) => input.adapter.seriesKey !== 'scientic-skfb')
    const mutated = fieldMutatedInput('scientic-skfb', ADD_PN, 'dcr', '999')
    const forward = buildCatalogProposal([skfb, mutated, ...others])
    const backward = buildCatalogProposal([...others, mutated, skfb])

    expect(JSON.stringify(backward)).toBe(JSON.stringify(forward))
    expect(forward.counts.ADD).toBe(0)
    expect(forward.entries.find((entry) => entry.normalizedPartNumber === ADD_PN)?.disposition).toBe('CONFLICT')
    expect(forward.duplicates.some((item) => item.normalizedPartNumber === ADD_PN)).toBe(false)
  })
})

describe('SI-3 V2 内存提案校验（事实保持 unverified，不改变 active Catalog）', () => {
  const withProposed: PartDatabaseEntry[] = proposedEntry ? [...partDatabase, proposedEntry] : [...partDatabase]

  it('exact 搜索：仅显式加入的 proposal fact 可命中，且不获得签名资格', () => {
    const withEntry = evaluateExact('inductor', ADD_PN, withProposed)
    const hit = withEntry.decisions.find((decision) => decision.fact.entry.partNumber === ADD_PN)
    expect(hit, '提案条目应出现在完整判定池').toBeDefined()
    expect(hit?.fact.source).toBe('bundled-unverified')
    expect(hit?.compatible).toBe(true)
    expect(hit?.eligibleForVerifiedSelection).toBe(false)

    const realLibrary = evaluateExact('inductor', ADD_PN)
    expect(realLibrary.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('free-text：参数文本命中提案条目', () => {
    const out = evaluateMaterialLibraryText('2.2μH 2.5×2.0mm', 'inductor', withProposed)
    expect(out.requestErrors).toEqual([])
    expect(out.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(true)
  })

  it('规格匹配：evaluateSpec 以数值电感 + 封装命中提案条目', () => {
    const spec: InductorSpec = {
      inductance: 2.2e-6,
      package_: '2.5×2.0mm',
      tolerance: '±20%',
      raw: '2.2μH 2.5×2.0mm'
    }
    const out = evaluateMaterialLibrarySpec('inductor', spec, withProposed)
    const candidate = out.decisions.find((item) => item.fact.entry.partNumber === ADD_PN)
    expect(candidate, '规格匹配应命中提案条目').toBeDefined()
    expect(candidate?.compatible).toBe(true)
    expect(candidate?.fact.source).toBe('bundled-unverified')
    expect(candidate?.eligibleForVerifiedSelection).toBe(false)
  })

  it('FULL_BOM_ROW：整行命中提案条目', () => {
    const out = evaluateMaterialLibraryBom(
      { context: 'FULL_BOM_ROW', category: 'inductor', text: `${ADD_PN},2.2uH,252010` },
      withProposed
    )
    expect(out.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(true)
  })

  it('STRUCTURED_BOM_FIELDS：提案条目是命中差异的唯一来源', () => {
    const input = {
      context: 'STRUCTURED_BOM_FIELDS' as const,
      category: 'inductor' as const,
      fields: [
        { name: '厂商料号', value: ADD_PN },
        { name: 'inductance', value: '2.2μH' }
      ]
    }
    const withEntry = evaluateMaterialLibraryBom(input, withProposed)
    const withoutEntry = evaluateMaterialLibraryBom(input)
    expect(withEntry.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(true)
    expect(withoutEntry.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('hard 冲突被 filtered：电感量或尺寸不符时不返回该条目', () => {
    const inductanceConflict = evaluateMaterialLibraryText('1.0μH 2.5×2.0mm', 'inductor', withProposed)
    expect(inductanceConflict.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(false)
    const sizeConflict = evaluateMaterialLibraryText('2.2μH 3.2×2.5', 'inductor', withProposed)
    expect(sizeConflict.request?.package).toBe('3.2×2.5')
    expect(sizeConflict.decisions.some((decision) => decision.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('能力未知：带电流要求时仅 reference，不推荐', () => {
    const out = evaluateMaterialLibraryText('2.2μH 2.5×2.0mm 1A', 'inductor', withProposed)
    const candidate = out.decisions.find((item) => item.fact.entry.partNumber === ADD_PN)
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.comparison.capabilityReasons.length).toBeGreaterThan(0)
    expect(candidate?.fact.source).toBe('bundled-unverified')
    expect(candidate?.eligibleForVerifiedSelection).toBe(false)
  })

  it('已入库的 TCC / SKFB 条目匹配语义无回归', () => {
    const tcc = evaluateExact('mlcc', 'TCC0603X7R104K500CT')
    const tccHit = tcc.decisions.find((item) => item.fact.entry.partNumber === 'TCC0603X7R104K500CT')
    expect(tccHit?.fact.source).toBe('bundled-unverified')
    expect(tccHit?.compatible).toBe(true)
    const skfb = evaluateExact('inductor', 'SKFB160808PB2R2M')
    const skfbHit = skfb.decisions.find((item) => item.fact.entry.partNumber === 'SKFB160808PB2R2M')
    expect(skfbHit?.fact.source).toBe('bundled-unverified')
    expect(skfbHit?.compatible).toBe(true)
  })
})

describe('SI-3 CLI：catalog proposal 可重复执行且逐字节确定', () => {
  const expected: Readonly<Record<string, { ADD: number; UNCHANGED: number }>> = {
    'cctc-tcc': { ADD: 0, UNCHANGED: 2 },
    'scientic-skfb': { ADD: 1, UNCHANGED: 3 },
    'giantohm-gr': { ADD: 0, UNCHANGED: 0 },
    // Samsung CL：五条已闭合 exact PN 均已在库，预期零新增、零冲突、零 deferred
    'samsung-cl': { ADD: 0, UNCHANGED: 5 }
  }

  for (const [seriesKey, file] of Object.entries(MANIFEST_FILES)) {
    it(`${seriesKey}：两次运行 catalog-proposal.json 字节一致，且计数符合来源边界`, () => {
      const manifest = resolveReplayPath(manifestDirectory + '/' + file, process.env, frontendRoot)
      const firstDirectory = temporaryDirectory()
      const secondDirectory = temporaryDirectory()
      const args = [cliPath, 'prepare', '--manifest', manifest, '--catalog', historicalCatalogPath()]
      execFileSync(process.execPath, [...args, '--out', firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
      execFileSync(process.execPath, [...args, '--out', secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })

      const first = readFileSync(path.join(firstDirectory, 'catalog-proposal.json'), 'utf8')
      expect(first).toBe(readFileSync(path.join(secondDirectory, 'catalog-proposal.json'), 'utf8'))
      const parsed = JSON.parse(first) as { applied: boolean; counts: Record<string, number> }
      expect(parsed.applied).toBe(false)
      expect(parsed.counts.ADD).toBe(expected[seriesKey].ADD)
      expect(parsed.counts.UNCHANGED).toBe(expected[seriesKey].UNCHANGED)
      // catalog 未被写：每次运行都读到同一份 101 条库
      expect(partDatabase).toHaveLength(101)
    })
  }
})
