import { describe, expect, it } from 'vitest'
import { parseSupplement, verifySupplementSource, type SupplementalSource } from '../../../../tools/part-number-series-import/field-defaults-override'
import {
  frontendRoot,
  supplement,
  expected,
  rawSupplement,
  PILOT,
  report,
  recordOf,
  numericOf,
  brochureDcrMax,
  resolveEffectiveFields,
  factIdOf,
  fixtureFact,
  supplementWith,
  withSyntheticSizeEvidence,
  resolveOf
} from './proposal'

export function overrideCases(): void {
  describe('Override 裁决', () => {
    it('双来源 exact 事实：原值与条件全部保留；条件不一致时不得判 CONCORDANT', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const dcr = resolution.fields.find((field) => field.field === 'DCR Max')!
        const origins = new Set(dcr.facts.map((fact) => fact.origin))
        expect(origins).toEqual(new Set(['MEMBERSHIP_EXACT', 'SUPPLEMENT_EXACT']))
        // 数值可能相同，但条件一侧未取证、一侧有真实条件 → 不是同一事实
        expect(dcr.selectionBasis).toBe('UNRESOLVED_SEMANTIC_DIFFERENCE')
        expect(dcr.facts.some((fact) => fact.conditions === 'UNKNOWN')).toBe(true)
        expect(dcr.facts.some((fact) => (fact.conditions ?? '').includes('25℃'))).toBe(true)
      }
    })

    it('exact 与 default 不同值：必须有完整替代依据，否则保持冲突', () => {
      const record = recordOf('SWAI252012H2R2M')
      const membershipFactId = 'SC1-P049-0031:size'
      void membershipFactId
      const withExactSize = withSyntheticSizeEvidence(
        {
          ...record,
          fields: [
            ...record.fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        },
        { rawValue: '9.9×9.9', normalizedValue: '9.9×9.9', unit: 'mm', conditions: '本体图（fixture）' }
      )
      const sizeView = (res: ReturnType<typeof resolveEffectiveFields>) =>
        res.fields.find((field) => field.field === 'size')!
      const defaultFactId = 'swai252012h:size:body-nominal-b01'

      // 无替代依据：双方各只有一条事实也不得择胜
      const withoutBasis = resolveEffectiveFields(withExactSize, supplement)
      expect(sizeView(withoutBasis).status).toBe('CONFLICT')
      expect(sizeView(withoutBasis).effectiveValue).toBeNull()
      expect(sizeView(withoutBasis).selectionBasis).toBe('CROSS_ORIGIN_VALUE_DIFFERENCE_WITHOUT_BASIS')

      // 默认事实自行声明覆盖有效 exact → **声明方不合格**，不得据此择胜
      const membershipSizeId = sizeView(withoutBasis).candidates.find(
        (item) => item.origin === 'MEMBERSHIP_EXACT'
      )!.factId
      const defaultDeclares = resolveEffectiveFields(
        withExactSize,
        supplementWith([
          ...supplement.facts.map((fact) =>
            fact.factId === defaultFactId
              ? {
                  ...fact,
                  overrideOf: {
                    replacedFactIds: [membershipSizeId],
                    basis: '反例 fixture：默认事实自行声明覆盖 exact'
                  }
                }
              : fact
          )
        ])
      )
      const size = sizeView(defaultDeclares)
      expect(size.status).toBe('CONFLICT')
      expect(size.selectedFactId).toBeNull()
      expect(size.replacedFactIds).toEqual([])
      // 有效 exact 仍完整保留在候选中（不静默丢弃）
      expect(size.candidates.some((item) => item.factId === membershipSizeId)).toBe(true)
      // 具资格 exact 声明完整覆盖的正例见replacement-accounting。
    })

    it('更晚的来源日期不能自动获胜（同日/更新版本仍是同级默认，不覆盖 exact）', () => {
      const record = recordOf('SWAI252012H2R2M')
      const withExactSize = withSyntheticSizeEvidence(
        {
          ...record,
          fields: [
            ...record.fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        },
        { rawValue: '9.9×9.9', normalizedValue: '9.9×9.9', unit: 'mm', conditions: '本体图（fixture）' }
      )
      const newer: SupplementalSource = verifySupplementSource(
        {
          ...supplement,
          source: { ...supplement.source, revision: 'V9.9', effectiveDate: '2031-01-01' },
          facts: supplement.facts.map((fact) =>
            fact.field === 'size' ? { ...fact, normalizedValue: '1.1×1.1', rawValue: '1.10 ± 0.05 mm' } : fact
          )
        },
        frontendRoot
      )
      const resolution = resolveEffectiveFields(withExactSize, newer)
      const size = resolution.fields.find((field) => field.field === 'size')
      // 更晚的日期不构成替代依据：既不选中 exact，也不选中默认
      expect(size?.selectedFactId).toBeNull()
      expect(size?.effectiveValue).toBeNull()
      expect(size?.candidates.some((fact) => fact.origin === 'MEMBERSHIP_EXACT')).toBe(true)
    })

    it('同级两个 exact 在任一维度不同 → 保持 CONFLICT，两候选原值均保留、无胜者', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
        expect(dcr?.status, partNumber).toBe('CONFLICT')
        expect(dcr?.effectiveValue, partNumber).toBeNull()
        expect(dcr?.selectedFactId, partNumber).toBeNull()
        expect(dcr?.selectionBasis).toBe('UNRESOLVED_SEMANTIC_DIFFERENCE')
        // 两来源候选都在，且来自不同 sourceId
        expect(new Set(dcr?.facts.map((fact) => fact.sourceId)).size, partNumber).toBe(2)
        expect(dcr?.decisionReason).toContain('不择新、不择旧、不择小')
        expect(dcr?.decisionReason).toContain('参与事实')
      }
    })

    it('冲突详情给出两侧原值（手册 2025 vs 单品书 V0.4），不静默择胜', () => {
      for (const probe of ['SWAI252012HR33M', 'SWAI252012H3R3M']) {
        const entry = report.pilot.find((item) => item.partNumber === probe)
        const detail = entry!.conflictDetails.find((item) => item.field === 'DCR Max')!
        expect(detail).toBeDefined()
        const numericValues = detail.candidates.map((candidate) => numericOf(candidate.normalizedValue))
        expect(numericValues).toContain(numericOf(expected.datasheetDcrMax[probe]))
        expect(numericValues).toContain(numericOf(brochureDcrMax(probe)))
        expect(numericValues).toHaveLength(2)
        expect(new Set(detail.candidates.map((candidate) => candidate.sourceId)).size).toBe(2)
        expect(detail.reason).toContain('不择新、不择旧、不择小')
      }
    })

    it('任何被选中的事实都必须带可核验来源定位（无来源的后端值不可能获胜）', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        for (const field of resolution.fields) {
          if (field.selectedFactId === null) continue
          const selected = field.facts.find((fact) => fact.factId === field.selectedFactId)
          expect(selected, `${partNumber}:${field.field}`).toBeDefined()
          expect(selected!.locator.length).toBeGreaterThan(0)
          expect(selected!.sourceId.length).toBeGreaterThan(0)
          expect(['scientic-brochure-2025-v1.01', supplement.source.sourceId]).toContain(selected!.sourceId)
        }
      }
    })
  })

  describe('Override 资格', () => {
    it('反例：overrideOf 指向不存在的事实 → 不获胜，保持 CONFLICT', () => {
      const broken = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012HR33M', 'DCR Max')
            ? { ...fact, overrideOf: { replacedFactIds: ['does-not-exist:fact'], basis: '无依据的伪裁决' } }
            : fact
        )
      )
      const resolution = resolveOf(broken, 'SWAI252012HR33M')
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
      expect(dcr?.status).toBe('CONFLICT')
      expect(dcr?.effectiveValue).toBeNull()
      expect(resolution.gate.overridesApplied).toBe(0)
    })

    it('反例：overrideOf 未覆盖其余全部候选（缺项）→ 不获胜，保持 CONFLICT', () => {
      const incomplete = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012HR33M', 'DCR Max')
            ? { ...fact, overrideOf: { replacedFactIds: [], basis: '覆盖不全的裁决' } }
            : fact
        )
      )
      const resolution = resolveOf(incomplete, 'SWAI252012HR33M')
      expect(resolution.fields.find((field) => field.field === 'DCR Max')?.status).toBe('CONFLICT')
      expect(resolution.gate.overridesApplied).toBe(0)
    })

    it('反例：存在第三个 exact 候选时，只覆盖一条的裁决不得获胜', () => {
      const partNumber = 'SWAI252012HR33M'
      const membershipFactId = resolveOf(supplement, partNumber).fields
        .find((field) => field.field === 'DCR Max')!
        .facts.find((fact) => fact.origin === 'MEMBERSHIP_EXACT')!.factId
      const third = fixtureFact(partNumber, 'DCR Max', {
        factId: `${partNumber}:DCR-max:third-party-fixture`,
        normalizedValue: '77',
        rawValue: '77',
        bounds: { lower: null, upper: '77' }
      })
      const partial = supplementWith(
        [...supplement.facts, third].map((fact) =>
          fact.factId === factIdOf(partNumber, 'DCR Max')
            ? { ...fact, overrideOf: { replacedFactIds: [membershipFactId], basis: '只覆盖其中一条' } }
            : fact
        )
      )
      const resolution = resolveOf(partial, partNumber)
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
      expect(dcr?.status).toBe('CONFLICT')
      expect(dcr?.effectiveValue).toBeNull()
      expect(resolution.gate.overridesApplied).toBe(0)
      // 三个候选原值全部保留
      expect(dcr?.facts).toHaveLength(3)
    })

    it('反例：basis 为空在解析层直接拒绝（不存在「无依据的 Override」）', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as {
        facts: Array<Record<string, unknown>>
      }
      const target = raw.facts.find((fact) => fact.factId === factIdOf('SWAI252012HR33M', 'DCR Max'))
      expect(target).toBeDefined()
      target!.overrideOf = { replacedFactIds: ['x'], basis: '' }
      expect(() => parseSupplement(raw)).toThrow(/overrideOf\.basis/)
    })

    it('正例：唯一且覆盖全部其他候选的显式裁决可生效，被替代事实逐条登记', () => {
      const baseResolution = resolveOf(supplement, 'SWAI252012HR33M')
      const membershipFactId = baseResolution.fields
        .find((field) => field.field === 'DCR Max')!
        .facts.find((fact) => fact.origin === 'MEMBERSHIP_EXACT')!.factId
      const adjudicated = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012HR33M', 'DCR Max')
            ? { ...fact, overrideOf: { replacedFactIds: [membershipFactId], basis: '用户裁决示例：以 V0.4 单品书为准' } }
            : fact
        )
      )
      const resolution = resolveOf(adjudicated, 'SWAI252012HR33M')
      const dcr = resolution.fields.find((field) => field.field === 'DCR Max')
      expect(dcr?.status).toBe('AVAILABLE')
      expect(dcr?.selectionBasis).toBe('EXPLICIT_REPLACEMENT_DECISION')
      expect(dcr?.replacedFactIds).toEqual([membershipFactId])
      expect(resolution.gate.overridesApplied).toBe(1)
      // 被替代事实仍完整保留在 facts 里
      expect(dcr?.facts.map((fact) => fact.factId)).toContain(membershipFactId)
      // 未裁决的其余冲突字段仍保持 CONFLICT（确认只授权 size/tolerance，不授权 DCR）
      expect(report.totals.fieldsConflictRetained).toBe(30)
    })

    it('反例：per-fact reviewState / usableForDownstream 不满足即无资格', () => {
      const notReviewed = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012H2R2M', 'Inductance')
            ? { ...fact, reviewState: 'BLOCKED' as const }
            : fact
        )
      )
      const reviewed = resolveOf(notReviewed, 'SWAI252012H2R2M')
      const inductance = reviewed.fields.find((field) => field.field === 'Inductance')
      // 声明 BLOCKED / REVIEW_REQUIRED 的事实进入**阻断聚合**：整字段阻断，不得由其他事实回填
      expect(inductance?.status).toBe('BLOCKED')
      expect(inductance?.effectiveValue).toBeNull()
      expect(reviewed.gate.fieldsBlockedByApplicableFact).toBeGreaterThanOrEqual(1)

      const notUsable = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === factIdOf('SWAI252012H2R2M', 'size')
            ? { ...fact, usableForDownstream: false }
            : fact
        )
      )
      const unusable = resolveOf(notUsable, 'SWAI252012H2R2M')
      expect(unusable.fields.find((field) => field.field === 'size')?.status).toBe('UNKNOWN')
      expect(unusable.gate.factsIneligibleExcluded).toBe(1)
    })

    it('确定性：同一份候选事实的排列顺序不影响裁决结果', () => {
      const shuffled = supplementWith([...supplement.facts].reverse())
      for (const partNumber of PILOT) {
        expect(JSON.stringify(resolveOf(shuffled, partNumber))).toBe(JSON.stringify(resolveOf(supplement, partNumber)))
      }
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('Override', () => {
    it('反例：exact 与 default 不同值、双方各一条且无替代依据时不得择胜', () => {
      const record = recordOf(PN)
      const withExactSize = withSyntheticSizeEvidence(
        {
          ...record,
          fields: [
            ...record.fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        },
        { rawValue: '9.9×9.9', normalizedValue: '9.9×9.9', unit: 'mm', conditions: '本体图（fixture）' }
      )
      const resolution = resolveEffectiveFields(withExactSize, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')!
      // 双方各只有一条事实：无替代依据同样不得择胜
      expect(size.status).toBe('CONFLICT')
      expect(size.effectiveValue).toBeNull()
      expect(size.candidates.filter((item) => item.origin === 'MEMBERSHIP_EXACT')).toHaveLength(1)
      expect(size.candidates.filter((item) => item.origin === 'SUPPLEMENT_DEFAULT')).toHaveLength(1)
    })
  })
}
