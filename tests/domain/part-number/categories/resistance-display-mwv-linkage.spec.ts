/**
 * 历史阻值展示返工：两颗有界候选的 MWV 派生参考 literal 验收。
 *
 * 现行边界见[数值与输入](../../docs/architecture.md#resistor-input-boundaries)及
 * [能力判定](../../docs/architecture.md#candidate-contract)；它们不替代原始业务证据。
 * 期望值全部是**独立 literal**，保留自既有 Owner 有界授权表
 * （候选 PN / 精确阻值 / requestedV / mwvV / status / reason）及既有封装 MWV 表
 * （0805=150V、1206=200V）；只读比较语义为未输入不检查、
 * 超限保留候选、身份无法确认→unverified、MWV 不代表实际额定/安全选型。
 *
 * 生成入口已迁到 V2 BusinessEngine：`voltageReference` 直接来自共享判定事实，
 * 不再经旧 `evaluateSpec/evaluateFreeText` 生成分支。
 */
import { describe, expect, it } from 'vitest'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { formatOhm } from '@/shared/units/component-units'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { runMaterialBusiness } from '../../../part-number/support/material-business'

/** §10.1 有界授权表的 literal 期望（非生产输出反推） */
interface BoundedCase {
  input: string
  pn: string
  resistance: string
  requestedV: number
  mwvV: number
  /** B 卡冻结来源标识（QA-SP-001 GR Version N） */
  sourceContains: string
}
const BOUNDED_CASES: readonly BoundedCase[] = [
  {
    input: 'RES,0805,1.65MΩ,±1%,1/8W,150V',
    pn: 'GR0805F1M65T5G00',
    resistance: '1.65MΩ',
    requestedV: 150,
    mwvV: 150, // B 卡冻结表：0805 = 150V
    sourceContains: 'QA-SP-001 GR Version N'
  },
  {
    input: 'RES,1206,1.47MΩ,±1%,1/4W,200V',
    pn: 'GR1206F1M47T5G00',
    resistance: '1.47MΩ',
    requestedV: 200,
    mwvV: 200, // B 卡冻结表：1206 = 200V
    sourceContains: 'QA-SP-001 GR Version N'
  }
]

function findCandidate(decisions: readonly BusinessDecision[], pn: string): BusinessDecision | undefined {
  return decisions.find(
    (decision) => decision.fact.source === 'rule-generated' && decision.fact.entry.partNumber === pn
  )
}

function formOf(item: BoundedCase, voltage: string) {
  const spec = extractResistorSpec(item.input)
  expect(spec, item.input).not.toBeNull()
  return {
    kind: 'form' as const,
    input: {
      category: 'resistor' as const,
      fields: {
        resistance: formatOhm(spec!.resistance),
        package: spec!.package_,
        tolerance: spec!.tolerance,
        power: '',
        voltage,
        raw: ''
      }
    }
  }
}

describe('§10.1 有界 MWV 派生参考：V2 文本入口', () => {
  for (const item of BOUNDED_CASES) {
    it(`${item.pn}（${item.input}）：登记阻值 '${item.resistance}'，MWV=${item.mwvV}V satisfied`, async () => {
      const { decisions } = await runMaterialBusiness({ kind: 'text', text: item.input })
      const candidate = findCandidate(decisions, item.pn)
      expect(candidate, item.pn).toBeDefined()
      expect(candidate!.fact.source).toBe('rule-generated')
      expect(candidate!.automaticApplication).toBe(false)
      expect(candidate!.eligibleForVerifiedSelection).toBe(false)
      const fields = (candidate!.fact.evidence.candidate as { fields: { resistanceOhm: string } }).fields
      expect(formatOhm(Number(fields.resistanceOhm))).toBe(item.resistance)
      const reference = candidate!.comparison.voltageReference
      expect(reference, item.pn).toBeDefined()
      expect(reference!.requestedV).toBe(item.requestedV)
      expect(reference!.mwvV).toBe(item.mwvV)
      expect(reference!.status).toBe('satisfied')
      expect(reference!.reason).toBe('')
      expect(reference!.source).toContain(item.sourceContains)
    })
  }

  it('AG 对应候选仍未验证（例外不推广到 AG）', async () => {
    for (const item of BOUNDED_CASES) {
      const { decisions } = await runMaterialBusiness({ kind: 'text', text: item.input })
      const agPn = item.pn.replace(/^GR/, 'AG')
      const ag = findCandidate(decisions, agPn)
      expect(ag, agPn).toBeDefined()
      expect(ag!.comparison.voltageReference?.status).toBe('unverified')
      expect(ag!.comparison.voltageReference?.mwvV).toBeNull()
    }
  })
})

describe('§10.1 有界 MWV 派生参考：V2 规格表单入口', () => {
  for (const item of BOUNDED_CASES) {
    it(`${item.pn}（typed）：同文本入口的有界派生参考`, async () => {
      const { decisions } = await runMaterialBusiness(formOf(item, `${item.requestedV}V`))
      const candidate = findCandidate(decisions, item.pn)
      expect(candidate, item.pn).toBeDefined()
      expect(candidate!.fact.source).toBe('rule-generated')
      expect(candidate!.automaticApplication).toBe(false)
      const fields = (candidate!.fact.evidence.candidate as { fields: { resistanceOhm: string } }).fields
      expect(formatOhm(Number(fields.resistanceOhm))).toBe(item.resistance)
      const reference = candidate!.comparison.voltageReference
      expect(reference!.requestedV).toBe(item.requestedV)
      expect(reference!.mwvV).toBe(item.mwvV)
      expect(reference!.status).toBe('satisfied')
      expect(reference!.reason).toBe('')
      expect(reference!.source).toContain(item.sourceContains)
    })
  }
})

describe('§10.1 例外边界保护（B 卡原规则不被本节放宽）', () => {
  it('请求未输入电压 → 不产生 voltageReference', async () => {
    const { decisions } = await runMaterialBusiness(formOf(BOUNDED_CASES[0], ''))
    const candidate = findCandidate(decisions, 'GR0805F1M65T5G00')
    expect(candidate).toBeDefined()
    expect(candidate!.comparison.voltageReference).toBeUndefined()
  })

  it('资格成立后显式超限电压仍按 B 卡只读比较：unsatisfied 且候选保留', async () => {
    const { decisions } = await runMaterialBusiness(formOf(BOUNDED_CASES[0], '200V'))
    const candidate = findCandidate(decisions, 'GR0805F1M65T5G00')
    expect(candidate, '候选不得因超限被删除').toBeDefined()
    expect(candidate!.comparison.voltageReference?.status).toBe('unsatisfied')
    expect(candidate!.comparison.voltageReference?.mwvV).toBe(150)
  })
})
