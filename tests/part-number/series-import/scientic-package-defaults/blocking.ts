import { describe, expect, it } from 'vitest'
import { partDatabase } from '../../support/historical-reference-catalog'
import {
  SOURCE_FIELD_VALUE_KIND,
  verifySupplementSource,
  type JsonRecord,
  type MembershipRecordInput,
  type SupplementalSource
} from '../../../../tools/part-number-series-import/field-defaults-override'
import { buildScienticCatalogProposal, CATALOG_SPEC_SOURCE_RULES } from '../../../../tools/part-number-series-import/scientic-catalog-proposal'
import {
  frontendRoot,
  supplement,
  PILOT,
  recordOf,
  entryOf,
  resolveEffectiveFields,
  factIdOf,
  fixtureFact,
  supplementWith,
  resolveOf,
  report
} from './proposal'

function fieldStatusOf(partNumber: string, field: string): string | undefined {
  return report.pilot.find((entry) => entry.partNumber === partNumber)?.fieldStatus[field]
}

export function blockingCases(): void {
  describe('阻断不得被绕过', () => {
    it('REVIEW_REQUIRED 即使已回填 usableValue 仍拒绝，且默认值不得补位', () => {
      const record = recordOf('SWAI252012H2R2M')
      const blocked: MembershipRecordInput = {
        ...record,
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'REVIEW_REQUIRED', usableValue: '2.5×2.0', evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(blocked, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('REVIEW_REQUIRED')
      expect(size?.effectiveValue).toBeNull()
      expect(size?.projectable).toBe(false)
      expect(size?.decisionReason).toContain('REVIEW_REQUIRED')
      expect(size?.candidates.some((item) => item.reason.includes('REVIEW_REQUIRED'))).toBe(true)
      expect(resolution.gate.fieldsBlockedNotBypassed).toBe(1)
    })

    it('BLOCKED 同样不被默认值或 exact Override 绕过', () => {
      const record = recordOf('SWAI252012H2R2M')
      const blocked: MembershipRecordInput = {
        ...record,
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'BLOCKED', usableValue: '2.5×2.0', evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(blocked, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('BLOCKED')
      expect(size?.effectiveValue).toBeNull()
      expect(size?.candidates.every((item) => item.disposition === 'REJECTED')).toBe(true)
    })

    it('DCR Max 冲突时不回退 Typ：dcr 缺失而非取 DCR Typ', () => {
      for (const probe of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(probe), supplement)
        expect(resolution.fields.find((field) => field.field === 'DCR Max')?.status, probe).toBe('CONFLICT')
        const entry = entryOf(probe)
        expect(entry?.proposedSpecs.dcr, probe).toBeUndefined()
      }
    })

    it('来源自身不可用（reviewState 非 OK）时 fail-closed 拒绝消费', () => {
      const unusable: SupplementalSource = { ...supplement, reviewState: 'REVIEW_REQUIRED' }
      // 未登记来源先在 Verified Source 阶段 fail-closed
      expect(() => resolveEffectiveFields(recordOf('SWAI252012H2R2M'), unusable)).toThrow(/not verified/)
      // 受控登记后仍在可用性门禁 fail-closed
      expect(() =>
        resolveEffectiveFields(recordOf('SWAI252012H2R2M'), verifySupplementSource(unusable, frontendRoot))
      ).toThrow(/not usable for downstream/)
    })
  })

  describe('CONFLICT 不得回退到更低优先级来源', () => {
    it('投影链契约：dcr 要求 MAX，且链上先出现的字段即决定', () => {
      expect(CATALOG_SPEC_SOURCE_RULES.dcr.requiredValueKind).toBe('MAX')
      expect(CATALOG_SPEC_SOURCE_RULES.dcr.sources).toEqual(['DCR Max', 'DCR', 'dcr'])
      expect(CATALOG_SPEC_SOURCE_RULES.inductance.requiredValueKind).toBe('NOMINAL')
      expect(CATALOG_SPEC_SOURCE_RULES.size.requiredValueKind).toBe('NOMINAL')
      // DCR Typ 是 TYPICAL：就算被加进链，也永远无法满足 dcr 的 MAX 要求
      expect(SOURCE_FIELD_VALUE_KIND['DCR Typ']).toBe('TYPICAL')
      expect(SOURCE_FIELD_VALUE_KIND['DCR Typ']).not.toBe(CATALOG_SPEC_SOURCE_RULES.dcr.requiredValueKind)
    })

    it('反例：链上出现可用的更低优先级 `DCR` 时，DCR Max 冲突仍阻断 dcr', () => {
      const conflicted = PILOT
      const withLowerPriority = supplementWith([
        ...supplement.facts,
        ...conflicted.map((partNumber) =>
          fixtureFact(partNumber, 'DCR Typ', {
            factId: `${partNumber}:DCR:exact-fixture`,
            field: 'DCR',
            role: 'dcr_fixture',
            valueKind: 'MAX',
            normalizedValue: '99',
            rawValue: '99',
            bounds: { lower: null, upper: '99' },
            conditions: '测试 fixture 条件',
            projectableToCatalog: true
          })
        )
      ])
      // 解析层确实拿到了可用的更低优先级事实
      for (const partNumber of conflicted) {
        const resolution = resolveOf(withLowerPriority, partNumber)
        expect(resolution.fields.find((field) => field.field === 'DCR Max')?.status, partNumber).toBe('CONFLICT')
        // 链上低优先级 `DCR` 事实确实进入了裁决（未被静默丢弃）
        const dcrTarget = resolution.resolutions.find((item) => item.key === 'dcr')!
        const lower = dcrTarget.candidates.filter((item) => item.sourceField === 'DCR')
        expect(lower.length, partNumber).toBeGreaterThan(0)
        expect(dcrTarget.selected?.sourceField, partNumber).not.toBe('DCR')
        expect(dcrTarget.status, partNumber).toBe('CONFLICT')
      }
      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [withLowerPriority] })
      const pilot = proposal.packageDefaults?.pilot ?? []
      for (const partNumber of conflicted) {
        const entry = pilot.find((item) => item.partNumber === partNumber)
        const decision = entry?.fieldDecisions.find((item) => item.specField === 'dcr')
        expect(decision?.decision, partNumber).toBe('BLOCKED_NO_FALLBACK')
        expect(decision?.sourceField, partNumber).toBe('DCR Max')
        expect(entry?.effectiveSpecs.dcr, partNumber).toBeUndefined()
        expect(entry?.stillMissing, partNumber).toContain('dcr')
      }
      // 对照：没有更高优先级冲突时，同一 fixture 事实可以正常生效
      const single = supplementWith([
        ...supplement.facts.filter((fact) => fact.factId !== factIdOf('SWAI252012HR24M', 'DCR Max')),
        fixtureFact('SWAI252012HR24M', 'DCR Typ', {
          factId: 'SWAI252012HR24M:DCR:exact-fixture',
          field: 'DCR',
          role: 'dcr_fixture',
          valueKind: 'MAX',
          normalizedValue: '99',
          rawValue: '99',
          bounds: { lower: null, upper: '99' },
          conditions: '测试 fixture 条件',
          projectableToCatalog: true
        })
      ])
      const fallback = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [single] })
      const fallbackEntry = fallback.packageDefaults?.pilot.find((item) => item.partNumber === 'SWAI252012HR24M')
      // 手册侧 DCR Max 仍然存在且与 fixture 的 `DCR` 取值不同、无替代依据 → 整条 spec 不生效，
      // 低优先级事实同样不得补位（两条反例方向一致）
      expect(fallbackEntry?.fieldDecisions.find((item) => item.specField === 'dcr')?.decision).toBe('BLOCKED_NO_FALLBACK')
      expect(fallbackEntry?.effectiveSpecs.dcr).toBeUndefined()
      expect(fallbackEntry?.stillMissing).toContain('dcr')
    })

    it('反例：DCR Max 阻断时不得回退 Typ（Typ 独立保留、不投影）', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        const typ = resolution.fields.find((field) => field.field === 'DCR Typ')
        expect(['AVAILABLE', 'CONFLICT'], partNumber).toContain(typ?.status)
        expect(typ?.candidates.every((fact) => fact.valueKind === 'TYPICAL'), partNumber).toBe(true)
      }
      for (const partNumber of PILOT) {
        // 10 条 DCR Max 全部未裁决；Typ 同样因条件不一致不成立，且**任何情况下都不投影**
        expect(fieldStatusOf(partNumber, 'DCR Max'), partNumber).toBe('CONFLICT')
        expect(entryOf(partNumber)?.proposedSpecs.dcr, partNumber).toBeUndefined()
      }
    })
  })

  describe('阻断先于选择（聚合全部适用事实）', () => {
    it('反例：size=CONFLICT 时补充默认值不得回填', () => {
      const record = recordOf('SWAI252012H2R2M')
      const withConflict: MembershipRecordInput = {
        ...record,
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'CONFLICT', usableValue: null, evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(withConflict, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('CONFLICT')
      expect(size?.effectiveValue).toBeNull()
      expect(size?.selectionBasis).toBe('BLOCKED_BY_APPLICABLE_FACT')
      expect(resolution.gate.fieldsBlockedByApplicableFact).toBe(1)
      // 默认值被登记为排除事实，且不得成为有效值
      expect(size?.excluded.some((item) => item.factId === 'swai252012h:size:body-nominal-b01')).toBe(true)

      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [supplement] })
      expect(proposal.packageDefaults).toBeDefined()
    })

    it('反例：exact size=BLOCKED 时补充默认值同样不得回填', () => {
      // (a) membership 侧 size 阻断
      const record = recordOf('SWAI252012H2R2M')
      const membershipBlocked: MembershipRecordInput = {
        ...record,
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'BLOCKED', usableValue: '2.5×2.0', evidence: [] }
        ]
      }
      const blockedSide = resolveEffectiveFields(membershipBlocked, supplement)
      const blockedSize = blockedSide.fields.find((field) => field.field === 'size')
      expect(blockedSize?.status).toBe('BLOCKED')
      expect(blockedSize?.effectiveValue).toBeNull()
      expect(blockedSide.gate.fieldsBlockedByApplicableFact).toBe(1)

      // (b) 补充侧 exact size 声明 BLOCKED
      const blockedExact = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === 'swai252012h:size:body-nominal-b01'
            ? {
                ...fact,
                applicability: 'EXACT_PN_FACT' as const,
                applicablePartNumbers: PILOT,
                reviewState: 'BLOCKED' as const
              }
            : fact
        )
      )
      const resolution = resolveOf(blockedExact, 'SWAI252012H2R2M')
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('BLOCKED')
      expect(size?.effectiveValue).toBeNull()
      expect(resolution.gate.fieldsBlockedByApplicableFact).toBe(1)

      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [blockedExact] })
      const entry = proposal.packageDefaults?.pilot.find((item) => item.partNumber === 'SWAI252012H2R2M')
      expect(entry?.effectiveSpecs.size).toBeUndefined()
      expect(entry?.stillMissing).toContain('size')
    })

    it('反例：可用 exact 存在时，阻断的适用事实仍先生效（聚合先行）', () => {
      const record = recordOf('SWAI252012H2R2M')
      const withExactSize: MembershipRecordInput = {
        ...record,
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'AVAILABLE', usableValue: '2.5×2.0', evidence: [] }
        ]
      }
      const blockedDefault = supplementWith(
        supplement.facts.map((fact) =>
          fact.factId === 'swai252012h:size:body-nominal-b01'
            ? { ...fact, reviewState: 'REVIEW_REQUIRED' as const }
            : fact
        )
      )
      const resolution = resolveEffectiveFields(withExactSize, blockedDefault)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('REVIEW_REQUIRED')
      expect(size?.effectiveValue).toBeNull()
      expect(resolution.gate.fieldsBlockedByApplicableFact).toBe(1)
    })

    it('投影侧同样聚合：链上阻断成员被一并登记，不只看先出现者', () => {
      // 补充来源额外提供两条相互冲突的 `DCR`（链上低优先级）事实 → 解析层产出 `DCR` = CONFLICT
      const withConflictingDcr = supplementWith([
        ...supplement.facts,
        ...PILOT.flatMap((partNumber) => [
          fixtureFact(partNumber, 'DCR Typ', {
            factId: `${partNumber}:DCR:exact-fixture-a`,
            field: 'DCR',
            role: 'dcr_fixture',
            valueKind: 'MAX',
            normalizedValue: '99',
            rawValue: '99',
            bounds: { lower: null, upper: '99' },
            conditions: '测试 fixture 条件 A',
            projectableToCatalog: true
          }),
          fixtureFact(partNumber, 'DCR Typ', {
            factId: `${partNumber}:DCR:exact-fixture-b`,
            field: 'DCR',
            role: 'dcr_fixture',
            valueKind: 'MAX',
            normalizedValue: '88',
            rawValue: '88',
            bounds: { lower: null, upper: '88' },
            conditions: '测试 fixture 条件 B',
            projectableToCatalog: true
          })
        ])
      ])
      const resolution = resolveOf(withConflictingDcr, 'SWAI252012H2R2M')
      expect(resolution.fields.find((field) => field.field === 'DCR')?.status).toBe('CONFLICT')

      const proposal = buildScienticCatalogProposal(frontendRoot, partDatabase, { supplements: [withConflictingDcr] })
      const entry = proposal.packageDefaults?.pilot.find((item) => item.partNumber === 'SWAI252012H2R2M')
      const decision = entry?.fieldDecisions.find((item) => item.specField === 'dcr')
      expect(decision?.decision).toBe('BLOCKED_NO_FALLBACK')
      // 聚合体现在裁决原因里：链上参与事实全部列出，而不是只报先出现者
      expect(decision?.reason).toContain('参与事实')
      expect(decision?.reason).toContain('DCR Max')
      const dcrResolution = resolution.resolutions.find((item) => item.key === 'dcr')!
      expect(dcrResolution.sourceFields).toEqual(['DCR Max', 'DCR', 'dcr'])
      expect(dcrResolution.candidates.map((item) => item.sourceField)).toContain('DCR')
      expect(entry?.effectiveSpecs.dcr).toBeUndefined()
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('Applicable Facts', () => {
    it('反例：不可投影（projectableToCatalog=false）的阻断事实也必须参与阻断聚合', () => {
      const blockedNonProjectable = supplementWith([
        ...supplement.facts.map((fact) =>
          fact.factId === factIdOf(PN, 'Inductance')
            ? { ...fact, projectableToCatalog: false, reviewState: 'BLOCKED' as const }
            : fact
        )
      ])
      const resolution = resolveOf(blockedNonProjectable, PN)
      expect(resolution.fields.find((field) => field.field === 'Inductance')?.status).toBe('BLOCKED')
    })

    it('反例：来源证据换序不得改变裁决结果（不得 first-wins）', () => {
      const record = recordOf(PN)
      const base = resolveEffectiveFields(record, supplement)
      const withDuplicate = {
        ...record,
        sourceEvidence: [
          ...(record.sourceEvidence as JsonRecord[]),
          {
            ...(record.sourceEvidence[0] as JsonRecord),
            evidenceId: 'SC1-P049-DUP',
            fieldEvidence: (((record.sourceEvidence[0] as JsonRecord).fieldEvidence as JsonRecord[]) ?? []).map(
              (fact) => (String(fact.field) === 'DCR Max' ? { ...fact, conditions: 'DIFFERENT CONDITIONS' } : fact)
            )
          }
        ]
      }
      const forward = resolveEffectiveFields(withDuplicate, supplement)
      const reversed = resolveEffectiveFields(
        { ...withDuplicate, sourceEvidence: [...(withDuplicate.sourceEvidence as JsonRecord[])].reverse() },
        supplement
      )
      expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward))
      // 重复且取值不同 → 判为属性歧义（该事实不具来源属性），而不是按 first-wins 取其中一条
      expect(JSON.stringify(forward)).not.toBe(JSON.stringify(base))
      expect(JSON.stringify(forward)).toContain('UNKNOWN')
    })

    it('反例：同名 membership 字段重复且取值不同时不得 last-wins', () => {
      const record = recordOf(PN)
      const duplicated = {
        ...record,
        fields: [...record.fields, { field: 'Inductance', status: 'AVAILABLE', usableValue: '9.9', evidence: [] }]
      }
      const resolution = resolveEffectiveFields(duplicated, supplement)
      expect(resolution.fields.find((field) => field.field === 'Inductance')?.status).toBe('CONFLICT')
    })
  })
}
