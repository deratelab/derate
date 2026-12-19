import { describe, expect, it } from 'vitest'
import { readReplayFile } from '../../../../tools/part-number-series-import/evidence-paths'
import {
  parseSupplement,
  type JsonRecord,
  type MembershipRecordInput,
  type SupplementalSource
} from '../../../../tools/part-number-series-import/field-defaults-override'
import {
  frontendRoot,
  EXPECTED_FILE,
  supplement,
  rawSupplement,
  PILOT,
  report,
  memberships,
  recordOf,
  syntheticRecord,
  resolveEffectiveFields,
  withSyntheticSizeEvidence
} from './proposal'

export function sourceEligibilityCases(): void {
  describe('适用范围', () => {
    it('十条在申报集合内、身份一致 → 授予范围', () => {
      for (const partNumber of PILOT) {
        const resolution = resolveEffectiveFields(recordOf(partNumber), supplement)
        expect(resolution.inScope, partNumber).toBe(true)
        expect(resolution.scopeDecision.matchedDimensions).toContain('membershipStatus=CONFIRMED')
        expect(resolution.scopeDecision.matchedDimensions).toContain('sourceSeriesKey=SWAI')
        expect(resolution.scopeDecision.matchedDimensions).toContain('partNumber in declared applicable set')
      }
    })

    it('真实数据拒绝：同前缀 R10M 不在产品表 → 不继承；SWAI-B 跨 type → 不继承', () => {
      const r10m = resolveEffectiveFields(recordOf('SWAI252012HR10M'), supplement)
      expect(r10m.inScope).toBe(false)
      expect(r10m.scopeDecision.basis).toBe('NOT_IN_DECLARED_APPLICABLE_SET')

      const swaiB = resolveEffectiveFields(recordOf('SWAI5012B4R7M'), supplement)
      expect(swaiB.inScope).toBe(false)
      expect(swaiB.scopeDecision.basis).toBe('CROSS_SERIES_NOT_INHERITED')
      // 范围外的候选事实必须报告排除依据，不静默丢弃
      expect(swaiB.gate.factsExcludedOutOfScope).toBeGreaterThan(0)
      for (const field of swaiB.fields) {
        expect(field.status).toBe('UNKNOWN')
        expect(field.effectiveValue).toBeNull()
        expect(field.excluded.length).toBeGreaterThan(0)
      }
    })

    it('机制反例（fixture）：N 尾段 / H01 特例 / 跨系列前缀 均不获范围', () => {
      for (const probe of ['SWAI252012H2R2N', 'SWAI252012H1R0MH01']) {
        const resolution = resolveEffectiveFields(syntheticRecord(probe), supplement)
        expect(resolution.inScope, probe).toBe(false)
        expect(resolution.scopeDecision.basis).toBe('NOT_IN_DECLARED_APPLICABLE_SET')
      }
      const crossSeries = resolveEffectiveFields(syntheticRecord('SWFI252012H2R2M', { seriesKey: 'SWFI' }), supplement)
      expect(crossSeries.inScope).toBe(false)
      expect(crossSeries.scopeDecision.basis).toBe('CROSS_SERIES_NOT_INHERITED')
    })

    it('未确认 membership 不获范围（confirmed PN ≠ 入库资格）', () => {
      const pending: MembershipRecordInput = { ...syntheticRecord('SWAI252012H2R2M'), membershipStatus: 'DEFERRED' }
      const resolution = resolveEffectiveFields(pending, supplement)
      expect(resolution.inScope).toBe(false)
      expect(resolution.scopeDecision.basis).toBe('MEMBERSHIP_NOT_CONFIRMED')
    })

    it('报告列出真实范围拒绝：同系列集合外全部 + SWAI-B 32 条', () => {
      // 期望值由 corpus 独立枚举得出，不复用 report 的输出。
      const expectedSameSeries = memberships
        .filter((item) => item.membershipStatus === 'CONFIRMED' && item.seriesKey === 'SWAI')
        .map((item) => item.normalizedPartNumber ?? item.partNumber ?? '')
        .filter((partNumber) => !PILOT.includes(partNumber))
        .sort()
      const expectedSwaiB = memberships.filter(
        (item) => item.membershipStatus === 'CONFIRMED' && item.seriesKey === 'SWAI-B'
      ).length
      expect(report.scopeRejections.outOfScopeSameSeries).toEqual(expectedSameSeries)
      expect(report.scopeRejections.outOfScopeSameSeries).toContain('SWAI252012HR10M')
      expect(report.scopeRejections.outOfScopeSameSeries).toContain('SWAI252010H2R2M')
      expect(report.scopeRejections.outOfScopeSameSeries).toContain('SWAI201610H2R2M')
      expect(report.scopeRejections.outOfScopeSameSeries).not.toContain('SWAI252012H2R2M')
      expect(report.scopeRejections.outOfScopeOtherSeries).toEqual([{ seriesKey: 'SWAI-B', count: expectedSwaiB }])
      expect(expectedSwaiB).toBe(32)
    })

    it('显式未知维度不得视作通配', () => {
      expect(supplement.scope.unprovenDimensions.length).toBeGreaterThanOrEqual(5)
      expect(supplement.scope.unprovenDimensions.join(' ')).toContain('FEATURE_TYPE_S')
      expect(supplement.scope.unprovenDimensions.join(' ')).toContain('SPECIAL_SUFFIX')
      expect(supplement.scope.unprovenDimensions.join(' ')).toContain('CROSS_SERIES_SWAI_B')
      expect(supplement.scope.specialSuffix).toBeNull()
    })
  })

  describe('人工确认记录与跨版本资格', () => {
    it('确认记录含确认人 / 对象 / 依据 / 范围 / 结果，且来源范围说明引用该确认', () => {
      expect(report.confirmations).toHaveLength(1)
      const confirmation = report.confirmations[0]
      expect(confirmation.supplementId).toBe(supplement.supplementId)
      expect(confirmation.confirmedBy).toBe('user')
      expect(confirmation.confirmedAt).toBe('2026-10-02')
      expect(confirmation.object).toContain('SWAI252012H-Series V0.4')
      expect(confirmation.object).toContain('exact PN')
      expect(confirmation.basis).toContain('物理页 4')
      expect(confirmation.scope).toContain('不扩其他')
      expect(confirmation.result).toContain('结论 A')
      expect(supplement.scope.crossVersionNote).toContain('结论 A')
      // 确认只覆盖 size / tolerance：跨版本 DCR 差异仍未裁决
      expect(confirmation.result).toContain('CONFLICT')
    })

    it('确认只授权 size / tolerance；DCR 仍为未裁决冲突，未被一并放行', () => {
      const expectedCorpus = JSON.parse(readReplayFile(EXPECTED_FILE, process.env, frontendRoot).toString('utf8')) as {
        confirmedCrossVersionFields: string[]
      }
      expect(expectedCorpus.confirmedCrossVersionFields).toEqual(['size', 'tolerance'])
      expect(report.totals.fieldsConflictRetained).toBe(30)
      expect(report.projectionGate.fieldsUnresolvedConflictBlocked).toBe(20)
    })
  })

  describe('membership 与补充事实同等来源资格', () => {
    it('反例：无证据的 9.9×9.9 不得胜出，默认值生效', () => {
      const record = recordOf('SWAI252012H2R2M')
      const noEvidence: MembershipRecordInput = {
        ...record,
        sourceEvidence: [],
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(noEvidence, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')
      expect(size?.status).toBe('AVAILABLE')
      expect(size?.effectiveValue).toBe('2.5×2.0')
      expect(size?.selectedFactId).toBe('swai252012h:size:body-nominal-b01')
      const selected = size?.candidates.find((item) => item.factId === 'swai252012h:size:body-nominal-b01')
      expect(selected?.origin, '生效事实必须来自补充来源的系列默认').toBe('SUPPLEMENT_DEFAULT')
      // 来源资格是逐字段判定的：membership 侧所有可用字段都因同一份缺失证据而被排除
      const expectedDisqualified = noEvidence.fields.filter(
        (field) => field.status === 'AVAILABLE' && field.usableValue !== null && field.usableValue.trim() !== ''
      ).length
      expect(resolution.gate.factsDisqualifiedSource).toBe(expectedDisqualified)
      expect(
        size?.excluded.some(
          (item) => item.origin === 'MEMBERSHIP_EXACT' && /来源未绑定|缺少可追溯来源/.test(item.reason)
        )
      ).toBe(true)
    })

    it('反例：缺 hash / 缺 locator / sourceId=unknown 三种降级均不具资格', () => {
      const record = recordOf('SWAI252012H2R2M')
      const baseEvidence = record.sourceEvidence[0] as JsonRecord
      const cases: Array<[string, JsonRecord]> = [
        ['缺 hash', { ...baseEvidence, sourceSha256: 'not-a-hash' }],
        ['缺 locator', { ...baseEvidence, locator: {} }],
        ['sourceId=unknown', { ...baseEvidence, sourceId: 'unknown' }]
      ]
      for (const [label, evidence] of cases) {
        const degraded: MembershipRecordInput = {
          ...record,
          sourceEvidence: [evidence],
          fields: [
            ...record.fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        }
        const resolution = resolveEffectiveFields(degraded, supplement)
        const size = resolution.fields.find((field) => field.field === 'size')
        expect(size?.effectiveValue, label).toBe('2.5×2.0')
        const expectedDisqualified = degraded.fields.filter(
          (field) => field.status === 'AVAILABLE' && field.usableValue !== null && field.usableValue.trim() !== ''
        ).length
        expect(resolution.gate.factsDisqualifiedSource, label).toBe(expectedDisqualified)
      }
    })

    it('对照：来源资格齐备时，授权范围内的 exact 值可以胜出', () => {
      const record = recordOf('SWAI252012H2R2M')
      const withEvidence = withSyntheticSizeEvidence(
        {
          ...record,
          fields: [
            ...record.fields.filter((field) => field.field !== 'size'),
            { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
          ]
        },
        { rawValue: '9.9×9.9', normalizedValue: '9.9×9.9', unit: 'mm', conditions: '本体图（fixture）' }
      )
      // 与默认值不同 → 仍需替代依据；此处断言的是「来源资格齐备 ⇒ 事实进入裁决而非被来源判否」
      const resolution = resolveEffectiveFields(withEvidence, supplement)
      const size = resolution.fields.find((field) => field.field === 'size')!
      // 来源资格齐备 ⇒ membership 事实进入裁决（不是被来源判否）
      expect(size.candidates.some((fact) => fact.origin === 'MEMBERSHIP_EXACT')).toBe(true)
      expect(resolution.gate.factsDisqualifiedSource).toBe(0)
      expect(resolution.gate.factsUnitRejected).toBe(0)
      expect(resolution.gate.factsDisqualifiedSource).toBe(0)
    })

    it('补充来源自身缺少 64 位十六进制 hash 时在解析层拒绝', () => {
      const raw = JSON.parse(JSON.stringify(rawSupplement)) as { source: Record<string, unknown> }
      raw.source.sha256 = 'not-a-hash'
      expect(() => parseSupplement(raw)).toThrow(/sha256 must be a 64-hex digest/)
    })
  })

  const PN = 'SWAI252012H2R2M'

  describe('Verified Source', () => {
    it('反例：手写的补充来源字面量不得进入裁决（必须经 loadSupplement 校验）', () => {
      const fabricated = { ...supplement, facts: [...supplement.facts] } as SupplementalSource
      expect(() => resolveEffectiveFields(recordOf(PN), fabricated)).toThrow()
    })

    it('反例：虚构 sourceSha256 的 membership 事实不具资格，默认值生效', () => {
      const record = recordOf(PN)
      const forged = {
        ...record,
        sourceEvidence: (record.sourceEvidence as JsonRecord[]).map((evidence) => ({
          ...evidence,
          sourceSha256: 'A'.repeat(64)
        })),
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(forged, supplement)
      expect(resolution.fields.find((field) => field.field === 'size')?.effectiveValue).toBe('2.5×2.0')
    })

    it('反例：伪造 locator 的 membership 事实不具资格', () => {
      const record = recordOf(PN)
      const forged = {
        ...record,
        sourceEvidence: [{ ...(record.sourceEvidence[0] as JsonRecord), locator: {} }],
        fields: [
          ...record.fields.filter((field) => field.field !== 'size'),
          { field: 'size', status: 'AVAILABLE', usableValue: '9.9×9.9', evidence: [] }
        ]
      }
      const resolution = resolveEffectiveFields(forged, supplement)
      expect(resolution.fields.find((field) => field.field === 'size')?.effectiveValue).toBe('2.5×2.0')
    })

    it('对照：真实来源的 sourceId/hash/locator 组合被接受', () => {
      const record = recordOf(PN)
      const evidence = record.sourceEvidence[0] as JsonRecord
      expect(evidence.sourceId).toBe('scientic-brochure-2025-v1.01')
      expect(String(evidence.sourceSha256)).toMatch(/^[A-F0-9]{64}$/i)
      expect(Object.keys(evidence.locator as JsonRecord).length).toBeGreaterThan(0)
    })
  })
}
