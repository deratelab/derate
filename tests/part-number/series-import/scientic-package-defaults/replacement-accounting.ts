import { describe, expect, it } from 'vitest'
import {
  resolvePartFields,
  type MembershipRecordInput,
  type SupplementFact,
  type SupplementalSource
} from '../../../../tools/part-number-series-import/field-defaults-override'
import {
  frontendRoot,
  supplement,
  PILOT,
  report,
  recordOf,
  buildSourceBindings,
  resolveEffectiveFields,
  fixtureFact,
  supplementWith,
  withSyntheticSizeEvidence,
  resolveOf
} from './proposal'

export function replacementAccountingCases(): void {
  const PN = 'SWAI252012HR33M'
  const DCR_FIELD = 'DCR Max'
  const WINNER_ID = `${PN}:DCR-max:exact`
  const THIRD_ID = `${PN}:DCR-max:third-same-value`
  const DEFAULT_SIZE_ID = 'swai252012h:size:body-nominal-b01'

  /** 真实 membership 侧 DCR Max 的 factId（格式为 `<evidenceId>:<field>`，不得手写）。 */
  function membershipDcrFactId(supp: SupplementalSource = supplement): string {
    const found = resolveOf(supp, PN)
      .fields.find((field) => field.field === DCR_FIELD)!
      .facts.find((fact) => fact.origin === 'MEMBERSHIP_EXACT')
    if (!found) throw new Error('membership DCR Max fact not found')
    return found.factId
  }

  /** 构造一条与胜出者**同值同条件**（同一 consistencyKey）但 factId/locator 不同的第三条 fixture。 */
  function thirdSameValueFact(): SupplementFact {
    return {
      ...fixtureFact(PN, DCR_FIELD, { factId: THIRD_ID }),
      // 只改证据身份（locator），取值/单位/条件/bounds 与胜出者完全一致 → 必须被覆盖清单包含
      locator: 'physical page 4 §4 table, row `' + PN + '`, DC Resistance Max 列（fixture 第三条）'
    }
  }

  describe('Override 只能由具资格的 exact-PN 事实声明', () => {
    it('反例：系列/package 默认事实自行声明 overrideOf 覆盖有效 exact → 不得获胜', () => {
      const withSizeEvidence = withSyntheticSizeEvidence(
        {
          ...recordOf(PN),
          fields: [
            ...recordOf(PN).fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        },
        { rawValue: '9.9×9.9', normalizedValue: '9.9×9.9', unit: 'mm', conditions: '本体图（fixture）' }
      )
      const membershipSizeId = resolveEffectiveFields(withSizeEvidence, supplement)
        .fields.find((item) => item.field === 'size')!
        .candidates.find((item) => item.origin === 'MEMBERSHIP_EXACT')!.factId

      // 默认事实自己声明覆盖该 exact
      const defaultDeclares = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === DEFAULT_SIZE_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipSizeId], basis: '默认事实自行声明' } }
            : fact
        )
      )
      const size = resolveEffectiveFields(withSizeEvidence, defaultDeclares)
        .fields.find((item) => item.field === 'size')!

      // 默认事实不得凭自身声明覆盖有效 exact
      expect(size.status).not.toBe('AVAILABLE')
      expect(size.selectedFactId).toBeNull()
      expect(size.replacedFactIds).toEqual([])
      expect(size.selectionBasis).not.toBe('EXPLICIT_REPLACEMENT_DECISION')
      // 裁决原因必须指出声明方不合格，而不是含糊地"未裁决差异"
      expect(size.decisionReason).toContain('exact')
      // 有效 exact 仍在候选中，不得被静默丢弃
      expect(size.candidates.some((item) => item.factId === membershipSizeId)).toBe(true)
    })

    it('对照：具资格的 exact 事实声明完整覆盖 → 可获胜', () => {
      const membershipDcrId = membershipDcrFactId()
      const exactDeclares = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === WINNER_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipDcrId], basis: 'fixture：exact 裁决依据' } }
            : fact
        )
      )
      const dcr = resolveOf(exactDeclares, PN).fields.find((field) => field.field === DCR_FIELD)!
      expect(dcr.status).toBe('AVAILABLE')
      expect(dcr.selectedFactId).toBe(WINNER_ID)
      expect(dcr.selectionBasis).toBe('EXPLICIT_REPLACEMENT_DECISION')
      expect(dcr.replacedFactIds).toEqual([membershipDcrId])
    })
  })

  describe('replacedFactIds 必须完整覆盖所有被替代候选', () => {
    it('反例：第三条与胜出者数值一致但证据身份不同，胜出者只覆盖一条 → 不得择胜', () => {
      const membershipDcrId = membershipDcrFactId()
      const partial = supplementWith([
        ...supplement.facts.map((fact) =>
          fact.factId === WINNER_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipDcrId], basis: '只覆盖 membership' } }
            : fact
        ),
        thirdSameValueFact()
      ])
      const dcr = resolveOf(partial, PN).fields.find((field) => field.field === DCR_FIELD)!

      // 覆盖不全 → 不得择胜
      expect(dcr.status).toBe('CONFLICT')
      expect(dcr.selectedFactId).toBeNull()
      expect(dcr.replacedFactIds).toEqual([])
      // 关键：未被覆盖的第三条不得被错误标记为"已替代"
      const third = dcr.candidates.find((item) => item.factId === THIRD_ID)!
      expect(third.disposition).toBe('REJECTED')
      expect(third.reason).not.toContain('被显式替代')
      // 三条候选原值全部保留
      expect(dcr.candidates).toHaveLength(3)
    })

    it('对照：完整覆盖全部候选（含同值不同身份第三条）→ 可获胜且清单完整', () => {
      const membershipDcrId = membershipDcrFactId()
      const full = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === WINNER_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipDcrId], basis: '覆盖全部' } }
            : fact
        ).concat([thirdSameValueFact()])
      )
      // 第一步：只覆盖一条时不得择胜（证明覆盖校验真实承重）
      const partialView = resolveOf(full, PN).fields.find((field) => field.field === DCR_FIELD)!
      expect(partialView.status).toBe('CONFLICT')

      // 第二步：把第三条也列入覆盖清单 → 允许择胜，且清单与实际被替代者逐条一致
      const complete = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === WINNER_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipDcrId, THIRD_ID], basis: '覆盖全部' } }
            : fact
        ).concat([thirdSameValueFact()])
      )
      const dcr = resolveOf(complete, PN).fields.find((field) => field.field === DCR_FIELD)!
      expect(dcr.status).toBe('AVAILABLE')
      expect(dcr.selectedFactId).toBe(WINNER_ID)
      expect(dcr.replacedFactIds).toEqual([membershipDcrId, THIRD_ID].sort())
      // 被替代者逐条登记为"被显式替代"，胜出者不被标记
      for (const replacedId of dcr.replacedFactIds) {
        const candidate = dcr.candidates.find((item) => item.factId === replacedId)!
        expect(candidate.disposition, replacedId).toBe('REJECTED')
        expect(candidate.reason, replacedId).toContain('被显式替代')
      }
      expect(dcr.candidates.find((item) => item.factId === WINNER_ID)!.disposition).toBe('SELECTED')
    })
  })

  describe('fields* 统一按最终 (PN, FieldResolution.key) 派生', () => {
    it('反例：阻断分支保留的 CONFLICT 必须计入 fieldsConflictRetained', () => {
      // 构造重复冲突的 membership 字段 → 走 BLOCKING 分支但最终状态为 CONFLICT
      const base = recordOf(PN)
      const duplicated: MembershipRecordInput = {
        ...base,
        fields: [...base.fields, { field: DCR_FIELD, status: 'AVAILABLE', usableValue: '999', evidence: [] }]
      }
      const resolution = resolvePartFields(duplicated, supplement, {
        frontendRoot,
        sourceBindings: buildSourceBindings([supplement])
      })
      const dcrTarget = resolution.resolutions.find((item) => item.key === 'dcr')!
      expect(dcrTarget.decision.stage).toBe('BLOCKING')
      expect(dcrTarget.status).toBe('CONFLICT')

      // 独立复算：fields* 全部从最终 resolution 派生
      const finalConflict = resolution.resolutions.filter((item) => item.status === 'CONFLICT').length
      expect(resolution.gate.fieldsConflictRetained).toBe(finalConflict)
      expect(resolution.gate.fieldsResolved).toBe(resolution.resolutions.length)
      expect(resolution.gate.fieldsAvailable).toBe(
        resolution.resolutions.filter((item) => item.status === 'AVAILABLE').length
      )
      // 阻断数依据最终决策阶段派生
      expect(resolution.gate.fieldsBlockedByApplicableFact).toBe(
        resolution.resolutions.filter((item) => item.decision.stage === 'BLOCKING').length
      )
      expect(resolution.gate.fieldsBlockedNotBypassed).toBe(resolution.gate.fieldsBlockedByApplicableFact)
    })

    it('条件/bounds 冲突数只计最终 CONFLICT、无 value 差异者；成功 Override 不算留存冲突', () => {
      const recomputed = PILOT.reduce((total, partNumber) => {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        return (
          total +
          resolution.resolutions.filter(
            (item) =>
              item.status === 'CONFLICT' &&
              !item.conflictDimensions.includes('value') &&
              item.conflictDimensions.some((dimension) =>
                ['conditions', 'bounds', 'role'].includes(dimension)
              )
          ).length
        )
      }, 0)
      expect(report.eligibility.fieldsConditionOrBoundsConflict).toBe(recomputed)
      expect(recomputed).toBeGreaterThan(0)

      // 成功 Override 的字段：状态 AVAILABLE，不计入留存冲突
      const membershipDcrId = membershipDcrFactId()
      const overridden = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === WINNER_ID
            ? { ...fact, overrideOf: { replacedFactIds: [membershipDcrId], basis: 'fixture：exact 裁决依据' } }
            : fact
        )
      )
      const resolution = resolveEffectiveFields(recordOf(PN), overridden)
      const dcr = resolution.fields.find((field) => field.field === DCR_FIELD)!
      expect(dcr.status).toBe('AVAILABLE')
      expect(resolution.gate.overridesApplied).toBe(1)
      expect(
        resolution.resolutions.filter((item) => item.status === 'CONFLICT').length
      ).toBe(resolution.gate.fieldsConflictRetained)
    })

    it('facts* 仍按候选事实统计，不混入 fields* 口径', () => {
      const resolution = resolveEffectiveFields(recordOf(PN), supplement)
      const dcr = resolution.fields.find((field) => field.field === DCR_FIELD)!
      // facts* 计候选事实条数（可 > 1），fields* 计目标数（恒为 1）
      expect(resolution.gate.factsConsidered).toBeGreaterThanOrEqual(dcr.candidates.length)
      expect(resolution.gate.fieldsResolved).toBe(resolution.resolutions.length)
      // 每个字段目标恰好一条 resolution（基本单位是 (PN, key)，不是展开的来源字段视图）
      expect(resolution.resolutions.map((item) => item.key).sort()).toEqual(
        [...new Set(resolution.resolutions.map((item) => item.key))].sort()
      )
    })
  })
}
