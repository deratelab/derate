import { describe, expect, it } from 'vitest'
import { partDatabase } from '../../support/historical-reference-catalog'
import { parseSupplement, type JsonRecord, type MembershipRecordInput } from '../../../../tools/part-number-series-import/field-defaults-override'
import { buildScienticCatalogProposal } from '../../../../tools/part-number-series-import/scientic-catalog-proposal'
import {
  frontendRoot,
  supplement,
  rawSupplement,
  PILOT,
  report,
  recordOf,
  numericOf,
  entryOf,
  resolveEffectiveFields,
  factIdOf,
  fixtureFact,
  supplementWith,
  resolveOf
} from './proposal'

export function fieldSemanticsCases(): void {
  describe('字段语义', () => {
    it('M/N 分离：生效公差只取 M = ±20%，N = ±30% 保留原文不参与', () => {
      const toleranceFact = supplement.facts.find((fact) => fact.field === 'Tolerance')
      expect(toleranceFact?.rawValue).toContain('±20%')
      expect(toleranceFact?.rawValue).toContain('±30%')
      expect(toleranceFact?.normalizedValue).toBe('±20%')
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const tolerance = resolution.fields.find((field) => field.field === 'Tolerance')
        expect(tolerance?.status, partNumber).toBe('AVAILABLE')
        expect(tolerance?.effectiveValue, partNumber).toBe('±20%')
      }
    })

    it('电感公差不按 package 继承：不同 dimension 的 SWAI PN 不获公差', () => {
      const other = resolveEffectiveFields(recordOf('SWAI201610H2R2M'), supplement)
      expect(other.inScope).toBe(false)
      // 范围外：补充来源不参与该 PN 的任何字段裁决
      expect(other.fields.find((field) => field.field === 'Tolerance')).toBeUndefined()
      expect(other.resolutions).toEqual([])
    })

    it('本体/焊盘分离：size 取本体图 A/B，明确排除焊盘与载带尺寸', () => {
      const sizeFact = supplement.facts.find((fact) => fact.field === 'size')
      expect(sizeFact?.role).toBe('body_dimension_nominal')
      expect(sizeFact?.conditions ?? '').toContain('不含焊盘')
      expect(sizeFact?.locator).toContain('§2 Dimensions')
      // 载带/焊盘尺寸出现在页 5 封装章，不得进入本字段事实
      expect(supplement.facts.some((fact) => fact.field === 'size' && fact.rawValue.includes('2.4±0.10'))).toBe(false)
      expect(JSON.stringify(supplement.facts)).not.toContain('EIA-481')
    })

    it('Max/nominal 不混用：height 为独立 Max 角色，不折叠进 size、不投影', () => {
      const heightFact = supplement.facts.find((fact) => fact.field === 'height')
      expect(heightFact?.role).toBe('body_height_max')
      expect(heightFact?.projectableToCatalog).toBe(false)
      expect(heightFact?.rawValue).toContain('Max')
      for (const partNumber of PILOT) {
        const specs = entryOf(partNumber)?.proposedSpecs ?? {}
        expect(specs.size, partNumber).toBe('2.5×2.0mm')
        expect(specs.size).not.toContain('1.2')
        expect(Object.keys(specs)).not.toContain('height')
      }
    })

    it('单位归一后仍保留 role 与 conditions（不丢测试条件）', () => {
      const resolution = resolveEffectiveFields(recordOf('SWAI252012HR24M'), supplement)
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
      const supplementCandidate = dcr?.facts.find((fact) => fact.origin === 'SUPPLEMENT_EXACT')
      expect(supplementCandidate?.unit).toBe('mΩ')
      expect(supplementCandidate?.conditions ?? '').toContain('25℃')
      expect(supplementCandidate?.role).toBe('dcr_max')
      // 手册侧原值/单位/条件同样保留在 facts 里（未取证条件为哨兵 UNKNOWN）
      const membershipCandidate = dcr?.facts.find((fact) => fact.origin === 'MEMBERSHIP_EXACT')
      expect(membershipCandidate?.unit).toBe('mΩ')
      expect(membershipCandidate?.conditions).toBe('UNKNOWN')
      const inductance = resolution.fields.find((field) => field.field === 'Inductance')
      const inductanceFact = inductance?.facts.find((fact) => fact.origin === 'SUPPLEMENT_EXACT')
      expect(inductanceFact?.unit, '单位逐字保留，不换算').toBe('uH')
      expect(inductanceFact?.conditions ?? '').toContain('1MHz')
      expect(inductance?.status, '条件不一致 → 不生成生效值').toBe('CONFLICT')
    })
  })

  describe('null 取值门禁', () => {
    it('反例：null 取值事实被排除，不成为有效值也不制造冲突', () => {
      const nulled = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012HR24M', 'DCR Max') ? { ...fact, normalizedValue: null } : fact
        )
      )
      const resolution = resolveOf(nulled, 'SWAI252012HR24M')
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')!
      // null 事实被拒、保留在候选里带原因，且**不参与一致性分组**（不制造假冲突）
      expect(resolution.gate.factsNullValueRejected).toBe(1)
      const nulledCandidate = dcr.candidates.find(
        (item) => item.factId === factIdOf('SWAI252012HR24M', 'DCR Max')
      )!
      expect(nulledCandidate.disposition).toBe('REJECTED')
      expect(nulledCandidate.reason).toContain('null 门禁')
      // 唯一合格事实（手册侧）生效，且不因被排除的 null 事实产生冲突
      expect(dcr.status).toBe('AVAILABLE')
      const winner = dcr.candidates.find((item) => item.factId === dcr.selectedFactId)!
      expect(winner.origin, '唯一合格事实来自手册侧 exact 行').toBe('MEMBERSHIP_EXACT')
      // 剩余冲突来自 Inductance 与 DCR Typ（均数值相同、条件不同），与被排除的 null 事实无关
      expect(resolution.gate.fieldsConflictRetained).toBe(2)
      const conflictedFields = resolution.resolutions
        .filter((item) => item.status === 'CONFLICT')
        .map((item) => item.key)
        .sort()
      expect(conflictedFields).toEqual(['DCR Typ', 'inductance'])
    })

    it('反例：只有 null 取值的字段保持不可用（补齐数下降是允许结果）', () => {
      const nulledSize = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === 'swai252012h:size:body-nominal-b01' ? { ...fact, normalizedValue: null } : fact
        )
      )
      const resolution = resolveOf(nulledSize, 'SWAI252012H2R2M')
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('UNKNOWN')
      expect(size?.effectiveValue).toBeNull()
      expect(size?.selectionBasis).toBe('NO_QUALIFIED_FACT')
      // 资格阶段落选的事实仍保留在裁决结果中并附原因
      expect(size?.candidates.some((item) => item.reason.includes('null 门禁'))).toBe(true)
      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [nulledSize] })
      const entry = proposal.packageDefaults?.pilot.find((item) => item.partNumber === 'SWAI252012H2R2M')
      expect(entry?.effectiveSpecs.size).toBeUndefined()
      expect(entry?.stillMissing).toContain('size')
      // 该 size 事实在整个范围内被置 null → 10 条全部不再补齐 size，补齐降为 10（仅 tolerance）
      expect(proposal.packageDefaults?.totals.fieldsNewlyFilled).toBe(10)
      expect(entry?.filledFields).toEqual(['tolerance'])
    })

    it('反例：空串取值同样不合格', () => {
      const empty = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === 'swai252012h:tolerance:code-m01' ? { ...fact, normalizedValue: '' } : fact
        )
      )
      const resolution = resolveOf(empty, 'SWAI252012H2R2M')
      // 唯一来源被 null 门禁拒绝 → 无合格事实（UNKNOWN），不得回填
      expect(resolution.fields.find((field) => field.field === 'Tolerance')?.status).toBe('UNKNOWN')
      expect(resolution.gate.factsNullValueRejected).toBe(1)
    })
  })

  describe('Max / nominal 不混用', () => {
    it('size 为 NOMINAL 且不带界；height 为 MAX 且带上界、不投影', () => {
      const sizeFact = supplement.facts.find((fact) => fact.field === 'size')
      expect(sizeFact?.valueKind).toBe('NOMINAL')
      expect(sizeFact?.bounds).toBeNull()
      const heightFact = supplement.facts.find((fact) => fact.field === 'height')
      expect(heightFact?.valueKind).toBe('MAX')
      expect(heightFact?.bounds).toEqual({ lower: null, upper: '1.20' })
      expect(heightFact?.projectableToCatalog).toBe(false)
      const sizeTolerance = supplement.facts.find((fact) => fact.field === 'sizeTolerance')
      expect(sizeTolerance?.normalizedValue).toBe('±0.20')
      expect(sizeTolerance?.bounds).toEqual({ lower: '-0.20', upper: '+0.20' })
      expect(sizeTolerance?.projectableToCatalog).toBe(false)
    })

    it('反例：Max 事实不得充当 nominal 字段（解析层直接拒绝）', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const size = raw.facts.find((fact) => fact.field === 'size')!
      size.valueKind = 'MAX'
      size.bounds = { lower: null, upper: '2.5×2.0' }
      expect(() => parseSupplement(raw)).toThrow(/valueKind=MAX 与字段 size 要求的 NOMINAL 不一致/)
    })

    it('反例：MAX 取值缺少上界、或 NOMINAL 只给单侧界 → 拒绝', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const height = raw.facts.find((fact) => fact.field === 'height')!
      height.bounds = null
      expect(() => parseSupplement(raw)).toThrow(/MAX 取值必须声明上界/)

      const raw2 = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const sizeTolerance = raw2.facts.find((fact) => fact.field === 'sizeTolerance')!
      sizeTolerance.bounds = { lower: '-0.20', upper: null }
      expect(() => parseSupplement(raw2)).toThrow(/bounds 必须两侧同时给出或同时缺省/)
    })

    it('伴随事实全部保留并登记为「未投影」，证明没有静默丢弃', () => {
      for (const partNumber of PILOT) {
        const entry = report.pilot.find((item) => item.partNumber === partNumber)
        const fields = (entry?.unprojectedCompanions ?? []).map((companion) => companion.field)
        // height / sizeTolerance 已裁决可用但不投影；DCR Typ 因条件不一致不成立
        expect(fields, partNumber).toEqual(expect.arrayContaining(['height', 'sizeTolerance']))
        expect(entry?.conflictFields, partNumber).toContain('DCR Typ')
      }
      // 名义 size 不带高度、不吞公差
      for (const partNumber of PILOT) {
        expect(entryOf(partNumber)?.proposedSpecs.size, partNumber).toBe('2.5×2.0mm')
        expect(entryOf(partNumber)?.proposedSpecs.size).not.toContain('1.2')
        expect(Object.keys(entryOf(partNumber)?.proposedSpecs ?? {})).not.toContain('sizeTolerance')
      }
    })
  })

  describe('测试条件门禁与条件保留', () => {
    it('membership 侧真实条件被原样读取（不再是硬编码 null）', () => {
      const entry = report.pilot.find((item) => item.partNumber === 'SWAI252012HR24M')
      // 手册侧未取证，条件为哨兵值；必须原样保留为 'UNKNOWN'，而不是被抹成 null
      const resolution = resolveEffectiveFields(recordOf('SWAI252012HR24M'), supplement)
      for (const field of ['Inductance', 'DCR Max']) {
        const membershipFact = resolution.fields
          .find((item) => item.field === field)!
          .facts.find((fact) => fact.origin === 'MEMBERSHIP_EXACT')
        expect(membershipFact?.conditions, field).toBe('UNKNOWN')
      }
      // 补充来源侧条件为真实测试条件
      expect(entry?.fieldConditions.size).toContain('本体图')
      expect(entry?.fieldConditions.Tolerance).toContain('仅 M 尾段')
    })

    it('值一致但条件不同必须显式登记为不一致，不静默忽略', () => {
      for (const partNumber of PILOT) {
        const entry = report.pilot.find((item) => item.partNumber === partNumber)
        expect(entry?.conditionMismatchFields, partNumber).toEqual(
          expect.arrayContaining(['DCR Max', 'Inductance'])
        )
      }
      // 独立复算：按裁决结果统计「有条件不一致标记」的字段数，不硬编码
      const recomputedMismatch = PILOT.reduce((total, partNumber) => {
        const entry = report.pilot.find((item) => item.partNumber === partNumber)
        return total + (entry?.conditionMismatchFields.length ?? 0)
      }, 0)
      expect(report.eligibility.fieldsConditionMismatch).toBe(recomputedMismatch)
      expect(report.eligibility.fieldsConditionMismatch).toBeGreaterThanOrEqual(20)
      expect(report.eligibility.fieldsConditionsUnknown).toBeGreaterThan(0)
    })

    it('反例：条件相关字段缺少真实条件（哨兵 UNKNOWN）的补充事实被解析层拒绝', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const inductance = raw.facts.find((fact) => fact.field === 'Inductance')!
      inductance.conditions = 'UNKNOWN'
      expect(() => parseSupplement(raw)).toThrow(/必须声明真实条件/)

      const raw2 = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const dcrMax = raw2.facts.find((fact) => fact.field === 'DCR Max')!
      dcrMax.conditions = ''
      expect(() => parseSupplement(raw2)).toThrow(/必须声明真实条件/)
    })

    it('反例：非条件相关字段（size / Tolerance）不因缺条件被拒', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as { facts: Array<Record<string, unknown>> }
      const size = raw.facts.find((fact) => fact.field === 'size')!
      size.conditions = null
      const parsed = parseSupplement(raw)
      expect(parsed.facts.find((fact) => fact.field === 'size')?.conditions).toBeNull()
    })
  })

  describe('一致性五维比较', () => {
    it('反例：数值相同但条件不同 → 不得 CONCORDANT，也不得 AVAILABLE', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const inductance = resolution.fields.find((field) => field.field === 'Inductance')
        expect(inductance?.status, partNumber).toBe('CONFLICT')
        expect(inductance?.conflictDimensions, partNumber).toEqual(['conditions'])
        expect(inductance?.selectionBasis, partNumber).toBe('UNRESOLVED_SEMANTIC_DIFFERENCE')
        expect(inductance?.selectedFactId, partNumber).toBeNull()
        // 两侧数值确实相同 —— 冲突只来自条件维度
        expect(new Set(inductance?.facts.map((fact) => numericOf(fact.normalizedValue))).size, partNumber).toBe(1)
      }
    })

    it('反例：数值相同但 bounds 不同 → 同样不得 CONCORDANT', () => {
      const partNumber = 'SWAI252012H2R2M'
      // 两条同值、但公差带不同的 **NOMINAL** 默认事实（Max/Min 的界由值推导，不适用于此维度）
      const shifted = supplementWith([
        ...supplement.facts,
        fixtureFact(partNumber, 'sizeTolerance', {
          factId: 'fixture:size:alt-band',
          field: 'size',
          role: 'body_dimension_nominal',
          valueKind: 'NOMINAL',
          normalizedValue: '2.5×2.0',
          rawValue: '2.50±0.30 × 2.00±0.30 mm',
          unit: 'mm',
          bounds: { lower: '-0.30', upper: '+0.30' },
          applicability: 'SERIES_PACKAGE_DEFAULT',
          applicablePartNumbers: PILOT,
          conditions: '本体图 A/B 列；不含高度、不含焊盘/载带尺寸',
          projectableToCatalog: true
        })
      ])
      const resolution = resolveOf(shifted, partNumber)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('CONFLICT')
      expect(size?.conflictDimensions).toContain('bounds')
      expect(size?.effectiveValue).toBeNull()
    })

    it('对照：五维全等才判 CONCORDANT_EXACT_FACTS', () => {
      const partNumber = 'SWAI252012H2R2M'
      const record = recordOf(partNumber)
      // 把手册侧条件对齐到单品书侧（fixture：仅验证机制，不冒充官方事实）
      const alignedEvidence = (record.sourceEvidence as JsonRecord[]).map((evidence) => {
        const list = evidence.fieldEvidence
        if (!Array.isArray(list)) return evidence
        return {
          ...evidence,
          fieldEvidence: (list as JsonRecord[]).map((fact) =>
            String(fact.field) === 'DCR Max'
              ? { ...fact, conditions: '25℃ ambient（页 4 ※）；DCR 设备 TH2515 或等效' }
              : fact
          )
        }
      })
      // 只替换同一行的条件：不得追加第二份证据（会被判为属性歧义）
      const aligned: MembershipRecordInput = { ...record, sourceEvidence: alignedEvidence }
      const resolution = resolveEffectiveFields(aligned, supplement)
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
      expect(dcr?.status).toBe('AVAILABLE')
      expect(dcr?.selectionBasis).toBe('CONCORDANT_FACTS')
      expect(dcr?.conflictDimensions).toEqual([])
    })

    it('投影：一致性不成立的字段一律不得进入 catalog specs', () => {
      for (const partNumber of PILOT) {
        const pilotEntry = report.pilot.find((item) => item.partNumber === partNumber)
        expect(pilotEntry?.effectiveSpecs.inductance, partNumber).toBeUndefined()
        expect(pilotEntry?.effectiveSpecs.dcr, partNumber).toBeUndefined()
        expect(pilotEntry?.filledFields, partNumber).toEqual(['tolerance', 'size'])
      }
      // 独立复算：由裁决结果统计「数值相同但条件/bounds/角色不同」的目标，不硬编码
      const recomputed = PILOT.reduce((total, partNumber) => {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        return total + resolution.gate.fieldsConditionOrBoundsConflict
      }, 0)
      expect(report.eligibility.fieldsConditionOrBoundsConflict).toBe(recomputed)
      expect(recomputed).toBeGreaterThan(0)
      expect(report.eligibility.fieldsBlockedByApplicableFact).toBe(0)
      expect(report.eligibility.factsDisqualifiedSource).toBe(0)
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('Semantic Consistency', () => {
    it('反例：焊盘/载带尺寸不得充当本体尺寸（body vs pad）', () => {
      const padFact = supplementWith([
        ...supplement.facts.filter((fact) => fact.factId !== 'swai252012h:size:body-nominal-b01'),
        fixtureFact(PN, 'sizeTolerance', {
          factId: 'fixture:size:pad',
          field: 'size',
          role: 'pad_dimension',
          valueKind: 'NOMINAL',
          normalizedValue: '1.20×0.90',
          rawValue: '1.20×0.90 mm',
          unit: 'mm',
          bounds: null,
          applicability: 'SERIES_PACKAGE_DEFAULT',
          applicablePartNumbers: PILOT,
          conditions: '焊盘图',
          projectableToCatalog: true
        })
      ])
      const resolution = resolveOf(padFact, PN)
      expect(resolution.fields.find((field) => field.field === 'size')?.status).not.toBe('AVAILABLE')
    })

    it('反例：MAX 取值与其上界不自洽时必须拒绝', () => {
      const inconsistent = supplementWith([
        ...supplement.facts.map((fact) =>
          fact.factId === factIdOf(PN, 'DCR Max')
            ? { ...fact, normalizedValue: '1.2', bounds: { lower: null, upper: '999' } }
            : fact
        )
      ])
      const resolution = resolveOf(inconsistent, PN)
      // 不自洽事实被拒，但必须保留在裁决结果里并附原因（不静默丢弃）
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')!
      const badFact = dcr.candidates.find((fact) => fact.normalizedValue === '1.2')!
      expect(badFact.disposition).toBe('REJECTED')
      expect(badFact.reason).toContain('bounds 与取值不自洽')
      expect(dcr.selectedFactId).not.toBe(badFact.factId)
      expect(resolution.gate.factsBoundsInconsistentRejected).toBe(1)
    })
  })
}
