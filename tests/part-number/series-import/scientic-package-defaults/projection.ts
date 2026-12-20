import { describe, expect, it } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { partDatabase } from '../../support/historical-reference-catalog'
import { evaluateMaterialLibraryBom, evaluateMaterialLibrarySpec, evaluateMaterialLibraryRequest } from '../../support/historical-material-business'
import { buildScienticCatalogProposal } from '../../../../tools/part-number-series-import/scientic-catalog-proposal'
import {
  frontendRoot,
  supplement,
  PILOT,
  baseline,
  augmented,
  report,
  entryOf,
  factIdOf,
  supplementWith
} from './proposal'

/**
 * 内存合并验证用条目：SWAI 系列无展示模板，`buildProposedEntry` 返回 null，
 * 因此这里按既有 `PartDatabaseEntry` 形状显式构造（仅测试内存，不写 catalog）。
 */
const swaiProposedEntries: PartDatabaseEntry[] = augmented.entries
  .filter((entry) => PILOT.includes(entry.normalizedPartNumber))
  .map((entry) => ({
    partNumber: entry.normalizedPartNumber,
    manufacturer: entry.manufacturer,
    category: entry.category,
    series: entry.seriesKeys[0] ?? 'SWAI',
    description: `Scientic 模压功率电感 ${entry.proposedSpecs.inductance ?? ''}`,
    keywords: [entry.proposedSpecs.inductance ?? '', 'Scientic', 'SWAI', '模压', '功率'],
    specs: { ...entry.proposedSpecs }
  }))
const withProposed: PartDatabaseEntry[] = [...partDatabase, ...swaiProposedEntries]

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

export function projectionCases(): void {
  describe('共享链路（四分类 / 模板 / evaluator）', () => {
    it('补充来源不改变四分类：baseline 与 augmented 计数一致、catalog 恒 101', () => {
      expect(baseline.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
      expect(augmented.counts).toEqual(baseline.counts)
      expect(report.baselineCounts).toEqual(baseline.counts)
      expect(report.counts).toEqual(augmented.counts)
      expect(report.delta).toEqual({ ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 })
      expect(partDatabase).toHaveLength(101)
      expect(partDatabase.some((entry) => entry.partNumber.startsWith('SWAI'))).toBe(false)
      expect(augmented.applied).toBe(false)
    })

    it('无补充输入时 packageDefaults 不出现（缺省行为与基线一致）', () => {
      expect(Object.prototype.hasOwnProperty.call(baseline, 'packageDefaults')).toBe(false)
      expect(JSON.stringify(buildScienticCatalogProposal(frontendRoot, partDatabase))).toBe(JSON.stringify(baseline))
    })

    it('主归属计数与四分类逐项对账，不重复不漏计', () => {
      const totals = { ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 }
      let attributed = 0
      for (const disposition of augmented.seriesDispositions) {
        for (const key of Object.keys(totals) as Array<keyof typeof totals>) {
          totals[key] += disposition.outcome[key]
        }
        attributed += Object.values(disposition.outcome).reduce((sum, value) => sum + value, 0)
      }
      expect(totals).toEqual(augmented.counts)
      expect(attributed).toBe(augmented.entries.length)
    })

    it('模板与 source-only 系列不被补充来源晋升', () => {
      const sourceOnlyKeys = new Set(augmented.sourceOnlySeries.map((item) => item.seriesKey))
      expect(sourceOnlyKeys.size).toBeGreaterThan(0)
      for (const entry of augmented.entries) {
        for (const key of entry.seriesKeys) expect(sourceOnlyKeys.has(key)).toBe(false)
      }
      expect(augmented.entries.some((entry) => entry.normalizedPartNumber.includes('\u25a1'))).toBe(false)
      expect(augmented.fieldGate.templateCandidatesExcluded).toBe(452)
    })

    it('补充来源已进入条目 provenance（选用/排除可追溯）', () => {
      const entry = entryOf('SWAI252012HR24M')
      expect(entry?.evidenceIds).toContain(supplement.supplementId + ':source')
      expect(entry?.provenance.some((item) => item.includes(supplement.source.sourceId))).toBe(true)
      expect(report.supplementIds).toEqual([supplement.supplementId])
      expect(report.sourceSha256).toEqual([supplement.source.sha256])
      expect(report.sourceReviewLevels).toEqual(['AUTO_CHECK'])
      expect(report.humanVerified).toBe(false)
      expect(report.excludedFromProjection.length).toBeGreaterThan(0)
    })

    it('V2 内存验证：提案仅作为 bundled-unverified fact，独立于当前 Catalog', () => {
      const realLibrary = evaluateExact('inductor', 'SWAI252012HR24M')
      expect(realLibrary.decisions.some((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')).toBe(false)
      const union = evaluateExact('inductor', 'SWAI252012HR24M', withProposed)
      const hit = union.decisions.find((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')
      expect(hit?.fact.source).toBe('bundled-unverified')
      expect(hit?.eligibleForVerifiedSelection).toBe(false)
    })

    it('evaluator 规格匹配：inductance 未解决的提案条目不得被规格匹配命中', () => {
      const spec = {
        inductance: 0.24e-6,
        package_: '2.5×2.0mm',
        tolerance: '±20%',
        raw: '0.24μH 2.5×2.0mm'
      }
      const realLibrary = evaluateMaterialLibrarySpec('inductor', spec)
      expect(realLibrary.decisions.some((item) => item.fact.entry.partNumber.startsWith('SWAI'))).toBe(false)
      const union = evaluateMaterialLibrarySpec('inductor', spec, withProposed)
      // SWAI 提案条目在本轮缺 inductance（一致性冲突）→ 即使内存合入也不应被规格匹配选出
      expect(union.decisions.some((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')).toBe(false)
      // 对照：exact 料号搜索仍能在内存合集中定位到该提案条目（另见「内存验证」用例）
      const exact = evaluateExact('inductor', 'SWAI252012HR24M', withProposed)
      expect(exact.decisions.some((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')).toBe(true)
    })

    it('evaluator 未合并不推荐语义保持：FULL_BOM_ROW 与 STRUCTURED_BOM_FIELDS', () => {
      // PN 内部 R24 保持来源原子；唯一明确核心 0.24uH 不被子串污染为跨类。
      const bom = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'inductor', text: 'SWAI252012HR24M,0.24uH,252012' })
      expect(bom.blocked).toBe(false)
      expect(bom.request?.category).toBe('inductor')
      expect(bom.request?.coreValue).toBeCloseTo(0.24e-6, 12)
      const cross = evaluateMaterialLibraryBom({ context: 'FULL_BOM_ROW', category: 'inductor', text: 'SWAI252012HR24M,0.24Ω,0.24uH,252012' })
      expect(cross.blocked).toBe(true)
      expect(cross.decisions).toEqual([])
      expect(bom.decisions.some((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')).toBe(false)
      const structured = evaluateMaterialLibraryBom(
        {
          context: 'STRUCTURED_BOM_FIELDS',
          category: 'inductor',
          fields: [
            { name: '厂商料号', value: 'SWAI252012HR24M' },
            { name: 'inductance', value: '0.24μH' }
          ]
        }
      )
      expect(structured.understanding.unverifiedSourcePns.some((item) => item.value === 'SWAI252012HR24M')).toBe(true)
      expect(structured.decisions.some((item) => item.fact.entry.partNumber === 'SWAI252012HR24M')).toBe(false)
    })

    it('既有 SI-3 计数与 catalog 语义不变（无补充输入时）', () => {
      expect(baseline.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
      expect(baseline.fieldGate.confirmedRecordsProjected).toBe(1689)
      // 一致性收紧后：size/tolerance 各 10 个进入投影，inductance/dcr 各 10 个被阻断
      expect(augmented.fieldGate.catalogFieldsProjected - baseline.fieldGate.catalogFieldsProjected).toBe(0)
      expect(augmented.fieldGate.fieldsSkippedNotAvailable - baseline.fieldGate.fieldsSkippedNotAvailable).toBe(20)
    })
  })

  describe('投影门禁与统计', () => {
    it('报告暴露投影门禁计数：阻断不回退、无数值语义误用', () => {
      // dcr 与 inductance 各 10 次因冲突而阻断
      expect(report.projectionGate.fieldsUnresolvedConflictBlocked).toBe(20)
      expect(report.projectionGate.fieldsBlockedNoFallback).toBe(518)
      expect(report.projectionGate.fieldsValueKindRejected).toBe(0)
      expect(augmented.fieldGate.fieldsBlockedNoFallback - baseline.fieldGate.fieldsBlockedNoFallback).toBe(20)
      expect(baseline.fieldGate.fieldsSkippedNotAvailable).toBe(498)
      expect(augmented.fieldGate.fieldsSkippedNotAvailable).toBe(518)
    })

    it('逐 spec 裁决可复核：10 条 PN 的 inductance / dcr 均记为 BLOCKED_NO_FALLBACK', () => {
      for (const partNumber of PILOT) {
        const decisions = report.pilot.find((item) => item.partNumber === partNumber)?.fieldDecisions ?? []
        expect(decisions.map((item) => item.specField), partNumber).toEqual(['dcr', 'inductance', 'size', 'tolerance'])
        for (const specField of ['inductance', 'dcr']) {
          const decision = decisions.find((item) => item.specField === specField)
          expect(decision?.decision, `${partNumber}:${specField}`).toBe('BLOCKED_NO_FALLBACK')
        }
        expect(decisions.find((item) => item.specField === 'tolerance')?.decision).toBe('PROJECTED')
        expect(decisions.find((item) => item.specField === 'size')?.decision).toBe('PROJECTED')
        expect(decisions.find((item) => item.specField === 'dcr')?.requiredValueKind).toBe('MAX')
      }
    })

    it('补齐 / 仍 DEFERRED / 四分类统计（一致性收紧导致补齐字段下降，属允许结果）', () => {
      expect(report.totals.partNumbersInScope).toBe(10)
      expect(report.totals.fieldsNewlyFilled).toBe(20)
      expect(report.totals.fieldsFilledByDefault).toBe(20)
      expect(report.totals.fieldsConflictRetained).toBe(30)
      expect(report.totals.stillDeferred).toBe(10)
      expect(report.totals.add).toBe(0)
      expect(report.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
      expect(report.delta).toEqual({ ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 })
      expect(augmented.applied).toBe(false)
      expect(partDatabase).toHaveLength(101)
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('Projection/Report', () => {
    it('反例：1.2 ohm 绝不可变成 1.2mΩ（单位不得换算或重标记）', () => {
      const ohmFact = supplementWith([
        ...supplement.facts.map((fact) =>
          fact.factId === factIdOf(PN, 'DCR Max')
            // bounds 与取值保持自洽，否则会先被 bounds 门禁拒掉，测不到单位语义门禁
            ? { ...fact, normalizedValue: '1.2', rawValue: '1.2', unit: 'ohm', bounds: { lower: null, upper: '1.2' } }
            : fact
        )
      ])
      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [ohmFact] })
      const entry = proposal.packageDefaults?.pilot.find((item) => item.partNumber === PN)
      const dcr = entry?.effectiveSpecs.dcr
      // ohm 事实因单位语义不符被拒；生效值只能是手册侧的 mΩ 取值，绝不出现 1.2mΩ / 1.2ohm
      expect(dcr).not.toBe('1.2mΩ')
      expect(dcr).not.toBe('1.2ohm')
      expect(dcr).toBe('120mΩ')
    })

    it('反例：投影值必须逐字等于裁决产出的 specString（不得二次选值/换单位）', () => {
      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
      const pilot = proposal.packageDefaults?.pilot ?? []
      const entry = pilot.find((item) => item.partNumber === PN)
      expect(entry, `${PN} 应在试点报告内`).toBeDefined()
      const resolutions = (
        entry as unknown as {
          fieldResolutions?: Array<{ key: string; specField: string | null; specString: string | null; status: string }>
        }
      ).fieldResolutions
      expect(resolutions, '报告需暴露逐 specField 的裁决结果').toBeDefined()
      for (const resolution of resolutions ?? []) {
        if (resolution.specField === null) continue
        if (resolution.status !== 'AVAILABLE') continue
        expect(entry?.effectiveSpecs[resolution.specField], resolution.key).toBe(resolution.specString)
      }
      // 至少覆盖两个真正投影的 spec 字段，避免「循环空转」也算通过
      const projected = (resolutions ?? []).filter((item) => item.specField !== null && item.status === 'AVAILABLE')
      expect(projected.map((item) => item.key).sort()).toEqual(['size', 'tolerance'])
    })
  })
}
