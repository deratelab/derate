import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, type TaskContext } from 'vitest'
import { historicalCatalogPath, partDatabase } from '../../support/historical-reference-catalog'
import { scienticAllSeriesSourceAdapter } from '../../../../tools/part-number-series-import/adapters/scientic-all-series-source'
import { loadSupplement, parseSupplement, type JsonRecord, type SupplementalSource } from '../../../../tools/part-number-series-import/field-defaults-override'
import { buildScienticCatalogProposal, SCIENTIC_PROFILE_ID } from '../../../../tools/part-number-series-import/scientic-catalog-proposal'
import {
  frontendRoot,
  SUPPLEMENT_FILE,
  supplement,
  expected,
  rawSupplement,
  PILOT,
  baseline,
  augmented,
  report,
  recordOf,
  syntheticRecord,
  numericOf,
  brochureDcrMax,
  entryOf,
  resolveEffectiveFields,
  factIdOf,
  supplementWith
} from './proposal'

/** 数值感知比较：手册 `26.0` 与单品书 `26` 视为同值。 */
function numericEqual(left: string, right: string): boolean {
  const a = Number(left.replace(/[^0-9.]/g, ''))
  const b = Number(right.replace(/[^0-9.]/g, ''))
  return Number.isFinite(a) && Number.isFinite(b) && a === b
}

export function sourceReplayCases(): void {
  const cliPath = path.resolve(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')

  function temporaryDirectory({ onTestFinished }: TaskContext, drift = false): string {
    // loadSupplement 仅接受仓内路径，变异副本放入忽略目录，与只读来源隔离。
    const root = drift ? path.join(frontendRoot, '.agent') : tmpdir()
    if (drift) mkdirSync(root, { recursive: true })
    const directory = mkdtempSync(path.join(root, drift ? 'scientic-drift-' : 'scientic-package-defaults-'))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    return directory
  }

  describe('十条逐 PN 处置与来源账单', () => {
    it('试点范围恰为页 4 印出的 10 条 M 尾段 exact PN', () => {
      expect(PILOT).toEqual(expected.pilotPartNumbers)
      expect(PILOT).toHaveLength(10)
      for (const partNumber of PILOT) expect(partNumber.startsWith('SWAI252012H')).toBe(true)
    })

    it('十条均有可追溯处置：全部仍 DEFERRED（缺展示模板 / 跨版本 DCR 冲突）', () => {
      expect(report.pilot).toHaveLength(10)
      for (const entry of report.pilot) {
        expect(entry.inScope, entry.partNumber).toBe(true)
        expect(entry.scopeBasis).toBe('DECLARED_APPLICABLE_SET_AND_IDENTITY')
        expect(entry.disposition, entry.partNumber).toBe('DEFERRED')
        expect(entry.deferredReasons.length).toBeGreaterThan(0)
      }
    })

    it('十条逐 PN 处置：size/tolerance 补齐，inductance/dcr 因一致性不成立保持冲突', () => {
      for (const entry of report.pilot) {
        expect(entry.stillMissing, entry.partNumber).toEqual(['inductance', 'dcr'])
        expect(entry.newlyFilledFields, entry.partNumber).toEqual(['tolerance', 'size'])
        expect(entry.conflictFields, entry.partNumber).toEqual(['DCR Max', 'DCR Typ', 'Inductance'])
        expect(entry.deferredReasons.join(' ')).toContain('CONFLICT')
      }
      // 5 条 DCR 数值本身不同；另 5 条数值相同、仅条件不同 —— 两类都不得判 CONCORDANT
      const valueDiffering = report.pilot.filter((entry) =>
        (entry.fieldConflictDimensions['DCR Max'] ?? []).includes('value')
      )
      const conditionOnly = report.pilot.filter((entry) => {
        const dimensions = entry.fieldConflictDimensions['DCR Max'] ?? []
        return !dimensions.includes('value') && dimensions.includes('conditions')
      })
      expect(valueDiffering).toHaveLength(5)
      expect(conditionOnly).toHaveLength(5)
    })

    it('补齐字段独立口径：20 个字段（10 × size/tolerance），全部来自默认/编码规则', () => {
      expect(report.totals.partNumbersInScope).toBe(10)
      expect(report.totals.fieldsNewlyFilled).toBe(20)
      expect(report.totals.fieldsFilledByDefault).toBe(20)
      expect(report.totals.fieldsConflictRetained).toBe(30)
      expect(report.totals.stillDeferred).toBe(10)
      expect(report.totals.add).toBe(0)
      expect(report.totals.unchanged).toBe(0)
      expect(report.totals.conflict).toBe(0)
    })

    it('DCR Typ 为独立 TYPICAL 事实，绝不顶替 catalog `dcr`（取 Max）', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const dcrTyp = resolution.fields.find((field) => field.field === 'DCR Typ')
        // Typ 事实保留但同样因条件不一致而不成立；无论如何都不得顶替 dcr
        expect(['AVAILABLE', 'CONFLICT'], partNumber).toContain(dcrTyp?.status)
        expect(dcrTyp?.candidates.every((fact) => fact.valueKind === 'TYPICAL'), partNumber).toBe(true)
        // DCR Max 未裁决 → dcr 缺失；绝不用 Typ 顶替
        expect(entryOf(partNumber)?.proposedSpecs.dcr, partNumber).toBeUndefined()
        const pilotEntry = report.pilot.find((item) => item.partNumber === partNumber)
        expect(pilotEntry?.stillMissing, partNumber).toContain('dcr')
        expect(
          pilotEntry?.unprojectedCompanions.some((item) => item.field === 'DCR Typ') ||
            pilotEntry?.conflictFields.includes('DCR Typ')
        ).toBe(true)
      }
    })
  })

  describe('期望语料独立对账', () => {
    it('size / tolerance / inductance / height 与来源独立 expected 一致', () => {
      for (const partNumber of PILOT) {
        const expectedFields = expected.expectedFields[partNumber]
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const size = resolution.fields.find((field) => field.field === 'size')
        const tolerance = resolution.fields.find((field) => field.field === 'Tolerance')
        const inductance = resolution.fields.find((field) => field.field === 'Inductance')
        expect(size?.status, partNumber).toBe(expectedFields.size.status)
        expect(`${size?.effectiveValue}${size?.unit ?? ''}`, partNumber).toBe(expectedFields.size.value)
        expect(tolerance?.status, partNumber).toBe(expectedFields.tolerance.status)
        expect(tolerance?.effectiveValue, partNumber).toBe(expectedFields.tolerance.value)
        // 数值一致、但 membership 条件为哨兵 UNKNOWN 而单品书为真实条件 → 不得判 CONCORDANT
        expect(expectedFields.inductance.status).toBe('CONFLICT')
        expect(inductance?.status, partNumber).toBe('CONFLICT')
        expect(inductance?.conflictDimensions, partNumber).toEqual(['conditions'])
        expect(new Set(inductance?.facts.map((fact) => numericOf(fact.normalizedValue))).size, partNumber).toBe(1)
      }
    })

    it('DCR Max 按五维一致性独立复算：数值相同也因条件不同而全部不得 CONCORDANT', () => {
      let valueDiffering = 0
      let conditionOnly = 0
      for (const partNumber of PILOT) {
        const brochure = brochureDcrMax(partNumber)
        expect(brochure, partNumber).not.toBeNull()
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
        expect(dcr?.status, partNumber).toBe('CONFLICT')
        expect(dcr?.selectedFactId, partNumber).toBeNull()
        const dimensions = dcr?.conflictDimensions ?? []
        if (dimensions.includes('value')) {
          valueDiffering += 1
          expect(numericEqual(brochure as string, expected.datasheetDcrMax[partNumber])).toBe(false)
        } else {
          conditionOnly += 1
          expect(dimensions).toEqual(['conditions'])
          expect(numericEqual(brochure as string, expected.datasheetDcrMax[partNumber])).toBe(true)
        }
      }
      expect(valueDiffering).toBe(5)
      expect(conditionOnly).toBe(5)
    })

    it('expected 中登记的范围拒绝探针全部被拒绝', () => {
      for (const probe of expected.expectedScopeRejections) {
        const resolution = resolveEffectiveFields(syntheticRecord(probe.probe, { seriesKey: 'SWAI' }), supplement)
        expect(resolution.inScope, probe.probe).toBe(false)
        expect(probe.reason.length).toBeGreaterThan(0)
      }
    })
  })

  describe('确定性与 hash 漂移', () => {
    it('重复构建逐字节一致', () => {
      const second = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
      expect(JSON.stringify(second)).toBe(JSON.stringify(augmented))
    })

    it('补充事实换序不影响输出（内部按事实 id 全序）', () => {
      const shuffled: SupplementalSource = supplementWith([...supplement.facts].reverse())
      const out = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [shuffled] })
      expect(JSON.stringify(out)).toBe(JSON.stringify(augmented))
    })

    it('重复事实 id 在解析层 fail-closed', () => {
      const duplicated = { ...rawSupplement, facts: [...(rawSupplement.facts as unknown[]), (rawSupplement.facts as unknown[])[0]] }
      expect(() => parseSupplement(duplicated)).toThrow(/duplicate factId/)
    })

    it('来源 hash 漂移拒绝消费', (context) => {
      const drifted = {
        ...rawSupplement,
        source: { ...(rawSupplement.source as JsonRecord), sha256: '0'.repeat(64) }
      }
      const sandbox = temporaryDirectory(context, true)
      const driftProbePath = path.join(sandbox, 'swai252012h-defaults.drift-probe.json')
      writeFileSync(driftProbePath, `${JSON.stringify(drifted, null, 2)}\n`, 'utf8')
      try {
        expect(() =>
          loadSupplement(frontendRoot, path.relative(frontendRoot, driftProbePath))
        ).toThrow(/SHA-256 drift/)
      } finally {
        rmSync(driftProbePath, { force: true })
      }
    })

    it('CLI 双次回放一致；不带 --supplements 时无 packageDefaults', (context) => {
      const firstDirectory = temporaryDirectory(context)
      const secondDirectory = temporaryDirectory(context)
      const baselineDirectory = temporaryDirectory(context)
      const catalogArgs = ['--catalog', historicalCatalogPath()]
      const args = [cliPath, 'catalog-batch', '--profile', SCIENTIC_PROFILE_ID, '--supplements', SUPPLEMENT_FILE, ...catalogArgs]
      execFileSync(process.execPath, [...args, '--out', firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
      execFileSync(process.execPath, [...args, '--out', secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })
      execFileSync(
        process.execPath,
        [cliPath, 'catalog-batch', '--profile', SCIENTIC_PROFILE_ID, '--out', baselineDirectory, ...catalogArgs],
        { cwd: frontendRoot, encoding: 'utf8' }
      )
      const first = readFileSync(path.join(firstDirectory, 'catalog-proposal.json'), 'utf8')
      const second = readFileSync(path.join(secondDirectory, 'catalog-proposal.json'), 'utf8')
      expect(second).toBe(first)
      const baselineJson = JSON.parse(readFileSync(path.join(baselineDirectory, 'catalog-proposal.json'), 'utf8')) as JsonRecord
      expect(Object.prototype.hasOwnProperty.call(baselineJson, 'packageDefaults')).toBe(false)
      expect(JSON.stringify(baselineJson.counts)).toBe(JSON.stringify(baseline.counts))
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('不变式与指纹', () => {
    it('反例：必须存在从最终裁决生成的 resolutionFingerprint', () => {
      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
      const fingerprint = (proposal as unknown as { resolutionFingerprint?: string }).resolutionFingerprint
      expect(typeof fingerprint).toBe('string')
      expect((fingerprint ?? '').length).toBe(64)
    })

    it('反例：resolutionFingerprint 对换序/重复不敏感，但对取值变化敏感', () => {
      const first = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
      const shuffled = buildScienticCatalogProposal(frontendRoot, partDatabase, {
        supplements: [supplementWith([...supplement.facts].reverse())]
      })
      const fp = (proposal: unknown) => (proposal as { resolutionFingerprint?: string }).resolutionFingerprint
      expect(fp(shuffled)).toBe(fp(first))

      const changed = buildScienticCatalogProposal(frontendRoot, partDatabase, {
        supplements: [
          supplementWith(
            supplement.facts.map((fact) =>
              fact.factId === factIdOf(PN, 'Inductance') ? { ...fact, normalizedValue: '9.9' } : fact
            )
          )
        ]
      })
      expect(fp(changed)).not.toBe(fp(first))
    })

    it('原批次指纹语义保留：sourceFingerprint 仍等于 source batch fingerprint', () => {
      const batch = scienticAllSeriesSourceAdapter.prepare(frontendRoot)
      expect(augmented.sourceFingerprint).toBe(batch.fingerprint)
      expect(baseline.sourceFingerprint).toBe(batch.fingerprint)
    })

    it('不变式：AVAILABLE 必须存在有效选中事实', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        for (const field of resolution.fields) {
          if (field.status !== 'AVAILABLE') continue
          expect(field.selectedFactId, `${partNumber}:${field.field}`).not.toBeNull()
          expect(field.effectiveValue, `${partNumber}:${field.field}`).not.toBeNull()
        }
      }
    })
  })
}
