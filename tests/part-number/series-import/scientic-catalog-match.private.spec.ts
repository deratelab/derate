/**
 * SC-3 `PART_NUMBER_SCIENTIC_ALL_SERIES_CATALOG_MATCH_IMPLEMENTATION` 定向验证。
 *
 * 覆盖：
 * - 只提案不落库：`applied: false`、`partDatabase` 仍为 101 条；
 * - confirmed PN ≠ 入库资格：`membershipStatus !== CONFIRMED` 不产生 ADD，
 *   缺必需字段（手册未印刷的 size / tolerance）一律 `DEFERRED`，不推断补全；
 * - REVIEW_REQUIRED / BLOCKED 字段不绕过阻断：复合 DCR（`0.9+7%`）等被阻断的字段
 *   **不得**出现在任何 `proposedSpecs` 里；
 * - 452 个含 `□` 模板与磁珠 / 共模系列不进入 proposal；
 * - 22 个系列都有来源处置与映射状态；
 * - 确定性：重复构建与 CLI 两次运行均逐字节一致；
 * - 匹配验证**复用现有 evaluator**：exact / free-text / spec / FULL_BOM_ROW /
 *   STRUCTURED_BOM_FIELDS，hard 冲突 filtered、能力未知 reference；
 * - 回归：既有 SI-3 提案计数与已入库条目匹配语义不变。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { historicalCatalogPath, partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryBom, evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryRequest } from '../support/historical-material-business'
import type { InductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import type { PartDatabaseEntry, PartCategory } from '@/domain/part-number/types'
import { buildProposedEntry, type CatalogSeriesIdentity } from '../../../tools/part-number-series-import/catalog-proposal'
import {
  buildScienticCatalogProposal,
  SCIENTIC_PROFILE_ID
} from '../../../tools/part-number-series-import/scientic-catalog-proposal'

const frontendRoot = path.resolve(__dirname, '../../..')
const cliPath = path.resolve(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')
const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'scientic-catalog-match-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const ADD_PN = 'SKFB252010PL2R2M'
const SKFB_IDENTITY: CatalogSeriesIdentity = {
  seriesKey: 'scientic-skfb',
  manufacturer: 'Scientic',
  category: 'inductor' as PartCategory,
  series: 'SKFB'
}

const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase)
// 两次独立构建的输出只读复用，分别检查来源、系列归属与完整字节。
const replay = buildScienticCatalogProposal(frontendRoot, partDatabase)
const entryOf = (partNumber: string) =>
  proposal.entries.find((entry) => entry.normalizedPartNumber === partNumber) ?? null

const addEntry = entryOf(ADD_PN)
const proposedEntry: PartDatabaseEntry | null = addEntry
  ? buildProposedEntry(SKFB_IDENTITY, ADD_PN, addEntry.proposedSpecs)
  : null
const withProposed: PartDatabaseEntry[] = proposedEntry ? [...partDatabase, proposedEntry] : [...partDatabase]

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

describe('SC-3 提案结构与只提案边界', () => {
  it('applied=false 且 catalog 未被改写（101 条，ADD 未入库）', () => {
    expect(proposal.applied).toBe(false)
    expect(proposal.proposalVersion).toBe(1)
    expect(partDatabase).toHaveLength(101)
    expect(partDatabase.some((entry) => entry.partNumber === ADD_PN)).toBe(false)
    expect(proposedEntry).not.toBeNull()
  })

  it('四分类计数与条目数自洽，条目按 PN 排序且每 PN 仅一条', () => {
    expect(proposal.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
    const partNumbers = proposal.entries.map((entry) => entry.normalizedPartNumber)
    expect(partNumbers).toEqual([...partNumbers].sort())
    expect(new Set(partNumbers).size).toBe(partNumbers.length)
    expect(
      proposal.counts.ADD + proposal.counts.UNCHANGED + proposal.counts.CONFLICT + proposal.counts.DEFERRED
    ).toBe(proposal.entries.length)
  })

  it('来源批次指纹绑定：来源换版必然漂移', () => {
    expect(proposal.sourceProfileId).toBe(SCIENTIC_PROFILE_ID)
    expect(proposal.sourceFingerprint).toMatch(/^[A-F\d]{64}$/)
    expect(replay.sourceFingerprint).toBe(proposal.sourceFingerprint)
  })

  it('22 个系列都有来源处置与映射状态，无空白', () => {
    expect(proposal.seriesDispositions).toHaveLength(22)
    for (const disposition of proposal.seriesDispositions) {
      expect(disposition.runtimeMappingStatus).toBeTruthy()
      expect(disposition.catalogDisposition === 'PROPOSED_INPUT' || disposition.catalogDisposition === 'SOURCE_ONLY_NOT_PROPOSED').toBe(true)
      expect(disposition.reasons.length).toBeGreaterThan(0)
    }
    // 15 个可映射电感系列进入四分类；其余 7 个保持 source-only
    expect(proposal.seriesDispositions.filter((item) => item.catalogDisposition === 'PROPOSED_INPUT')).toHaveLength(15)
    expect(proposal.sourceOnlySeries).toHaveLength(7)
  })

  it('磁珠 / 共模保持 source-only，不伪装成普通电感', () => {
    const keys = proposal.sourceOnlySeries.map((item) => item.seriesKey).sort()
    expect(keys).toEqual(['SHCB', 'SHCI', 'SHDB', 'SWCM', 'SWPC', 'SZCC', 'SZFC'])
    for (const series of proposal.sourceOnlySeries) {
      expect(series.disposition).toBe('SOURCE_ONLY_NOT_PROPOSED')
      expect(series.runtimeMappingStatus === 'UNSUPPORTED_RUNTIME_MODEL' || series.runtimeMappingStatus === 'TEMPLATE_ONLY_NO_EXACT_SKU').toBe(true)
    }
    const sourceOnlyKeys = new Set(proposal.sourceOnlySeries.map((item) => item.seriesKey))
    expect(proposal.entries.some((entry) => entry.seriesKeys.some((key) => sourceOnlyKeys.has(key)))).toBe(false)
    // 磁珠 / 共模的 PN 前缀不出现在条目里
    for (const prefix of ['SHCB', 'SHDB', 'SWCM', 'SWPC']) {
      expect(proposal.entries.some((entry) => entry.normalizedPartNumber.startsWith(prefix))).toBe(false)
    }
  })

  it('452 个含 □ 模板不进入 proposal', () => {
    expect(proposal.fieldGate.templateCandidatesExcluded).toBe(452)
    expect(proposal.entries.some((entry) => entry.normalizedPartNumber.includes('\u25a1'))).toBe(false)
    for (const prefix of ['SHCI', 'SZCC', 'SZFC']) {
      expect(proposal.entries.some((entry) => entry.normalizedPartNumber.startsWith(prefix))).toBe(false)
    }
  })
})

describe('SC-3 字段门禁：阻断不得绕过，UNKNOWN 不补全', () => {
  it('唯一 ADD 有完整 PN 与四个必需字段来源', () => {
    expect(addEntry?.disposition).toBe('ADD')
    expect(addEntry?.proposedSpecs).toEqual({
      inductance: '2.2μH',
      tolerance: '±20%',
      size: '2.5×2.0mm',
      dcr: '109mΩ'
    })
    expect(addEntry?.evidenceIds.length).toBeGreaterThan(0)
    expect(addEntry?.provenance.length).toBeGreaterThan(0)
  })

  it('手册未印刷 size / tolerance：相关 confirmed PN 全部 DEFERRED，不推断补全', () => {
    const deferred = proposal.entries.filter((entry) => entry.disposition === 'DEFERRED')
    expect(deferred.length).toBe(1692)
    const fieldDeferred = deferred.filter((entry) => entry.reasons.join(' ').includes('缺必需字段'))
    expect(fieldDeferred).toHaveLength(1685)
    for (const entry of fieldDeferred) {
      expect(entry.reasons.join(' ')).toContain('size')
      expect(entry.reasons.join(' ')).toContain('tolerance')
      expect(entry.proposedSpecs.size).toBeUndefined()
      expect(entry.proposedSpecs.tolerance).toBeUndefined()
    }
  })

  it('复合 DCR（0.9+7%）被阻断：不进入 proposedSpecs，该 PN 判 DEFERRED', () => {
    const composite = entryOf('SCCB0630PAR15M')
    expect(composite?.disposition).toBe('DEFERRED')
    expect(composite?.proposedSpecs.dcr).toBeUndefined()
    expect(composite?.reasons.join(' ')).toContain('dcr')
    // 原值仍留在来源侧，不因阻断而丢失
    expect(proposal.fieldGate.fieldsSkippedNotAvailable).toBe(498)
  })

  it('DEFERRED membership（印刷 PN 含空格）不晋升为 exact PN', () => {
    const spaced = entryOf('SCCB0620-1R0M')
    expect(spaced?.disposition).toBe('DEFERRED')
    expect(spaced?.proposedSpecs).toEqual({})
    expect(spaced?.reasons.join(' ')).toContain('SOURCE_PRINTED_PART_NUMBER_VARIANCE')
  })

  it('跨段冲突 SCHT0640-R15M 保留两处出现，CONFLICT 且不产生 ADD', () => {
    const conflict = entryOf('SCHT0640-R15M')
    expect(conflict?.disposition).toBe('CONFLICT')
    expect(conflict?.proposedSpecs).toEqual({})
    expect(conflict?.seriesKeys.sort()).toEqual(['SCCB', 'SCHT'])
    expect(conflict?.reasons.join(' ')).toContain('CROSS_SERIES_CONTEXT_CONFLICT')
    expect(conflict?.evidenceIds.length).toBeGreaterThanOrEqual(2)
  })

  it('已入库的 3 条 SKFB 单品 PN 逐字段一致 → UNCHANGED，不被覆盖', () => {
    for (const pn of ['SKFB160808PB2R2M', 'SKFB201210PL1R0MH01', 'SKFB322512-2R2M']) {
      const entry = entryOf(pn)
      expect(entry?.disposition, pn).toBe('UNCHANGED')
      const existing = partDatabase.find((item) => item.partNumber === pn)
      expect(entry?.existingSpecs).toEqual(existing?.specs)
      expect(entry?.fieldDiffs).toEqual([])
    }
  })
})

describe('SC-3 系列归属回填（adapter 键 ↔ 来源系列键）', () => {
  const sourceSeriesKeys = proposal.seriesKeys

  it('SKFB outcome：ADD=1 / UNCHANGED=3 / CONFLICT=0 / DEFERRED=83，合计 87', () => {
    const skfb = proposal.seriesDispositions.find((item) => item.seriesKey === 'SKFB')
    expect(skfb).toBeDefined()
    // SKFB 的 adapter 键沿用 SI-3 的 `scientic-skfb`；回填必须经 adapter→来源键映射落到 `SKFB`
    expect(skfb?.outcome).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 0, DEFERRED: 83 })
    const total = Object.values(skfb?.outcome ?? {}).reduce((sum, value) => sum + value, 0)
    expect(total).toBe(87)
  })

  it('条目 seriesKeys 一律为来源系列键，不留 adapter 键', () => {
    expect(sourceSeriesKeys).toHaveLength(22)
    const known = new Set(sourceSeriesKeys)
    for (const entry of proposal.entries) {
      expect(entry.seriesKeys.length).toBeGreaterThan(0)
      for (const key of entry.seriesKeys) {
        expect(known.has(key), `${entry.normalizedPartNumber} 的 seriesKey ${key} 不是来源系列键`).toBe(true)
      }
      expect(known.has(entry.seriesKey)).toBe(true)
    }
    // 不引入第二套系列身份：条目里不得出现 `scientic-*` adapter 键
    expect(
      proposal.entries.some((entry) => entry.seriesKeys.some((key) => key.startsWith('scientic-')))
    ).toBe(false)
  })

  it('逐系列 outcome 之和等于四分类总数，不重复也不漏计', () => {
    const totals = { ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 }
    for (const item of proposal.seriesDispositions) {
      totals.ADD += item.outcome.ADD
      totals.UNCHANGED += item.outcome.UNCHANGED
      totals.CONFLICT += item.outcome.CONFLICT
      totals.DEFERRED += item.outcome.DEFERRED
    }
    expect(totals).toEqual(proposal.counts)
    // 每一条都被计入且只计入一次主系列
    const attributed = proposal.seriesDispositions.reduce(
      (sum, item) => sum + Object.values(item.outcome).reduce((inner, value) => inner + value, 0),
      0
    )
    expect(attributed).toBe(proposal.entries.length)
  })

  it('跨系列条目只计主系列一次，参与方登记在 crossSeriesSharedCount', () => {
    const conflict = entryOf('SCHT0640-R15M')
    expect(conflict?.seriesKeys).toEqual(['SCCB', 'SCHT'])
    const sccb = proposal.seriesDispositions.find((item) => item.seriesKey === 'SCCB')
    const scht = proposal.seriesDispositions.find((item) => item.seriesKey === 'SCHT')
    expect(sccb?.outcome.CONFLICT).toBe(1)
    expect(scht?.outcome.CONFLICT).toBe(0)
    expect(scht?.crossSeriesSharedCount).toBe(1)
    expect(sccb?.crossSeriesSharedCount).toBe(0)
  })

  it('重复构建的系列归属完全一致', () => {
    const second = replay
    expect(second.seriesDispositions).toEqual(proposal.seriesDispositions)
    expect(second.seriesDispositions.find((item) => item.seriesKey === 'SKFB')?.outcome).toEqual({
      ADD: 1,
      UNCHANGED: 3,
      CONFLICT: 0,
      DEFERRED: 83
    })
  })
})

describe('SC-3 确定性：重复构建与 CLI 回放', () => {
  it('重复构建输出逐字节一致', () => {
    expect(JSON.stringify(replay)).toBe(JSON.stringify(proposal))
  })

  it('CLI catalog-batch 两次运行 catalog-proposal.json 字节一致', () => {
    const firstDirectory = temporaryDirectory()
    const secondDirectory = temporaryDirectory()
    const args = [cliPath, 'catalog-batch', '--profile', SCIENTIC_PROFILE_ID, '--catalog', historicalCatalogPath(), '--out']
    execFileSync(process.execPath, [...args, firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    execFileSync(process.execPath, [...args, secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    expect(readFileSync(path.join(secondDirectory, 'catalog-proposal.json'), 'utf8')).toBe(
      readFileSync(path.join(firstDirectory, 'catalog-proposal.json'), 'utf8')
    )
    const parsed = JSON.parse(readFileSync(path.join(firstDirectory, 'catalog-proposal.json'), 'utf8')) as {
      applied: boolean
      counts: Record<string, number>
    }
    expect(parsed.applied).toBe(false)
    expect(parsed.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
    expect(partDatabase).toHaveLength(101)
  })

  it('catalog-batch 不产出 source 侧文件；source-batch 仍不产出 catalog proposal', () => {
    const catalogDirectory = temporaryDirectory()
    execFileSync(
      process.execPath,
      [cliPath, 'catalog-batch', '--profile', SCIENTIC_PROFILE_ID, '--catalog', historicalCatalogPath(), '--out', catalogDirectory],
      { cwd: frontendRoot, encoding: 'utf8' }
    )
    expect(() => readFileSync(path.join(catalogDirectory, 'source-corpus.json'))).toThrow()

    const sourceDirectory = temporaryDirectory()
    execFileSync(
      process.execPath,
      [cliPath, 'source-batch', '--profile', SCIENTIC_PROFILE_ID, '--out', sourceDirectory],
      { cwd: frontendRoot, encoding: 'utf8' }
    )
    expect(() => readFileSync(path.join(sourceDirectory, 'catalog-proposal.json'))).toThrow()
  })
})

describe('SC-3 V2 内存提案校验（保留未验证来源资格）', () => {
  it('exact 搜索：提案条目仅以显式未验证 fact 命中，不取得签名确认资格', () => {
    const withEntry = evaluateExact('inductor', ADD_PN, withProposed)
    const candidate = withEntry.decisions.find((item) => item.fact.entry.partNumber === ADD_PN)
    expect(candidate?.compatible).toBe(true)
    expect(candidate?.fact.source).toBe('bundled-unverified')
    expect(candidate?.eligibleForVerifiedSelection).toBe(false)

    const realLibrary = evaluateExact('inductor', ADD_PN)
    expect(realLibrary.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('free-text：参数文本命中提案条目', () => {
    const out = evaluateMaterialLibraryText('2.2μH 2.5×2.0mm', 'inductor', withProposed)
    expect(out.requestErrors).toEqual([])
    expect(out.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(true)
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
    expect(candidate?.compatible).toBe(true)
    expect(candidate?.fact.source).toBe('bundled-unverified')
    expect(candidate?.eligibleForVerifiedSelection).toBe(false)
  })

  it('FULL_BOM_ROW：整行命中提案条目', () => {
    const out = evaluateMaterialLibraryBom(
      { context: 'FULL_BOM_ROW', category: 'inductor', text: `${ADD_PN},2.2uH,252010` },
      withProposed
    )
    expect(out.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(true)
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
    expect(withEntry.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(true)
    expect(withoutEntry.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('hard 冲突被 filtered：电感量或尺寸不符时不返回该条目', () => {
    const inductanceConflict = evaluateMaterialLibraryText('1.0μH 2.5×2.0mm', 'inductor', withProposed)
    expect(inductanceConflict.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(false)
    const sizeConflict = evaluateMaterialLibraryText('2.2μH 3.2×2.5', 'inductor', withProposed)
    expect(sizeConflict.request?.package).toBe('3.2×2.5')
    expect(sizeConflict.decisions.some((item) => item.fact.entry.partNumber === ADD_PN)).toBe(false)
  })

  it('能力未知：带电流要求时仅 reference，不推荐', () => {
    const out = evaluateMaterialLibraryText('2.2μH 2.5×2.0mm 1A', 'inductor', withProposed)
    const candidate = out.decisions.find((item) => item.fact.entry.partNumber === ADD_PN)
    expect(candidate?.compatible).toBe(false)
    expect(candidate?.comparison.capabilityReasons.length).toBeGreaterThan(0)
    expect(candidate?.fact.source).toBe('bundled-unverified')
    expect(candidate?.eligibleForVerifiedSelection).toBe(false)
  })

  it('DEFERRED 的电感系列不产生任何推荐：库内没有这些 PN 时搜索无结果', () => {
    const out = evaluateExact('inductor', 'SCCB0320-1R0M', withProposed)
    expect(out.decisions.some((item) => item.fact.entry.partNumber === 'SCCB0320-1R0M')).toBe(false)
  })
})

describe('SC-3 兼容性回归（既有行为不变）', () => {
  it('已入库的 SKFB 条目匹配语义无回归', () => {
    const skfb = evaluateExact('inductor', 'SKFB160808PB2R2M')
    const skfbHit = skfb.decisions.find((item) => item.fact.entry.partNumber === 'SKFB160808PB2R2M')
    expect(skfbHit?.fact.source).toBe('bundled-unverified')
    expect(skfbHit?.compatible).toBe(true)
  })

  it('既有 SI-3 三家提案计数不因本阶段改变', async () => {
    const { buildCatalogProposal } = await import('../../../tools/part-number-series-import/catalog-proposal')
    const { prepareSeriesImport } = await import('../../../tools/part-number-series-import/prepare')
    const { SERIES_ADAPTERS } = await import('../../../tools/part-number-series-import/adapters')
    const { readReplayFile } = await import('../../../tools/part-number-series-import/evidence-paths')
    const manifestDirectory = 'docs/maintenance/evidence/part-number/series-import'
    const files: Record<string, string> = {
      'cctc-tcc': 'cctc-tcc.source-manifest.v1.json',
      'scientic-skfb': 'scientic-skfb.source-manifest.v1.json',
      'giantohm-gr': 'giantohm-gr.source-manifest.v1.json'
    }
    // 只取 SI-1/2 的三家：Samsung CL 是后续独立接入，不计入本条回归的原始计数
    const inputs = SERIES_ADAPTERS.filter((adapter) => adapter.seriesKey in files).map((adapter) => ({
      adapter,
      report: prepareSeriesImport(
        JSON.parse(readReplayFile(manifestDirectory + '/' + (files[adapter.seriesKey] ?? ''), process.env, frontendRoot).toString('utf8')),
        frontendRoot
      ).report,
      existingEntries: partDatabase
    }))
    const legacy = buildCatalogProposal(inputs)
    expect(legacy.applied).toBe(false)
    expect(legacy.counts).toEqual({ ADD: 1, UNCHANGED: 5, CONFLICT: 0, DEFERRED: 0 })
  })
})
