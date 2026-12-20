/**
 * 规格表单字段直构：字段身份、raw 不回填、零值、电流冲突、MLCC 归一化。
 *
 * 输入/判定全部走 understandBusinessForm + 真实 pool / RuleCore；不再以旧
 * desc→extract→raw 二次解析作为 oracle。数据：`editable/input/form/`。
 */
import { describe, expect, it } from 'vitest'
import { understandBusinessForm } from '@/features/materials/part-number/input-understanding'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { partDatabase } from '../../part-number/support/reference-catalog'
import { runMaterialBusiness } from '../../part-number/support/material-business'
import { formCases, type FormCase } from '../../part-number/support/editable-fixtures'

const facts = bundledBusinessFacts(partDatabase, {
  module: 'tests/domain/part-number/spec-form-structured-request.spec.ts',
  sha256: 'D'.repeat(64)
})

function poolOf(input: Parameters<typeof understandBusinessForm>[0]) {
  const understood = understandBusinessForm(input)
  const pool = understood.request && understood.requestErrors.length === 0
    ? evaluateBusinessPool({
        request: understood.request,
        mode: 'spec',
        facts,
        policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [],
        enumerationComplete: true
      })
    : null
  return { understood, pool, decisions: pool?.page(0, 1000) ?? [] }
}

function assertFormCase(item: FormCase): void {
  const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
  const { understood, pool, decisions } = poolOf(item.input as unknown as Parameters<typeof understandBusinessForm>[0])
  const expected = item.expected

  if (expected.source !== undefined) {
    expect(understood.source, `${label} | field=source`).toMatchObject(expected.source)
  }
  if (expected.request === null) {
    expect(understood.request, `${label} | field=request | expected=null`).toBeNull()
  } else if (expected.request !== undefined) {
    expect(understood.request, `${label} | field=request | actual=null`).toMatchObject(expected.request)
  }
  if (expected.requestCoreValue !== undefined) {
    expect(understood.request, `${label} | field=request | required for requestCoreValue`).not.toBeNull()
    expect(
      (understood.request as unknown as { coreValue: number }).coreValue,
      `${label} | field=request.coreValue | approximation=${JSON.stringify(expected.requestCoreValue)}`
    ).toBeCloseTo(expected.requestCoreValue.value, expected.requestCoreValue.precision)
  }
  if (understood.request) {
    const request = understood.request as unknown as Record<string, unknown>
    for (const field of expected.absentRequestFields ?? []) {
      expect(request[field], `${label} | field=request.${field} | expected=undefined | actual=${JSON.stringify(request[field])}`).toBeUndefined()
    }
    const capability = request.capability as Record<string, unknown>
    for (const field of expected.absentRequestCapabilityFields ?? []) {
      expect(
        capability[field],
        `${label} | field=request.capability.${field} | expected=undefined | actual=${JSON.stringify(capability[field])}`
      ).toBeUndefined()
    }
  }
  if (expected.requestErrors !== undefined) {
    expect(understood.requestErrors, `${label} | field=requestErrors`).toEqual(expected.requestErrors)
  }
  if (expected.missingCore !== undefined) {
    expect(pool?.missingCore, `${label} | field=missingCore`).toBe(expected.missingCore)
  }
  if (expected.poolComplete !== undefined) {
    expect(pool?.complete, `${label} | field=pool.complete`).toBe(expected.poolComplete)
  }
  if (expected.decisionsEmpty !== undefined) {
    expect(decisions.length === 0, `${label} | field=decisions | expected empty=${expected.decisionsEmpty}`).toBe(
      expected.decisionsEmpty
    )
  }
}

describe('表单字段直构（editable/input/form/）', () => {
  for (const item of formCases) {
    it(`${item.caseId} ${item.note}`, () => assertFormCase(item))
  }
})

describe('表单：raw 仅来源快照，不参与请求', () => {
  it('raw 仅作来源快照，不参与请求或回填字段', () => {
    const fields = { resistance: '10k', package: '0603', tolerance: '±1%', power: '', voltage: '', raw: '4.7k 0402' }
    const a = poolOf({ category: 'resistor', fields }).understood.request
    const b = poolOf({ category: 'resistor', fields: { ...fields, raw: '完全不同' } }).understood.request
    expect(a).toEqual(b)
    expect(a?.coreValue).toBe(10000)
    expect(a?.package).toBe('0603')
  })

  it('raw 仅来源快照，不进入跨品类请求', () => {
    const resistor = poolOf({
      category: 'resistor',
      fields: { resistance: '10k', package: '0603', tolerance: '±1%', power: '', voltage: '', raw: '4.7k 0402' }
    })
    const resistorSame = poolOf({
      category: 'resistor',
      fields: { resistance: '10k', package: '0603', tolerance: '±1%', power: '', voltage: '', raw: '完全不同' }
    })
    expect(resistor.understood.request).toEqual(resistorSame.understood.request)
    expect(resistor.understood.source.fields.raw).toBe('4.7k 0402')

    const mlcc = poolOf({
      category: 'mlcc',
      fields: { capacitance: '100nF', package: '0603', dielectric: 'X7R', voltage: '50V', tolerance: '±10%', raw: '10k 0402' }
    })
    expect(mlcc.understood.request?.category).toBe('mlcc')
    expect(mlcc.understood.request?.coreValue).toBeCloseTo(100e-9, 15)
    expect(mlcc.understood.source.fields.raw).toBe('10k 0402')
  })

  it('0R 是显式零值，并由真实 RuleCore 生成 GR/AG 0R', async () => {
    const { understood } = poolOf({
      category: 'resistor',
      fields: { resistance: '0R', package: '0402', tolerance: '±1%', power: '1/16W', voltage: '', raw: '' }
    })
    expect(understood.request?.coreValue).toBe(0)
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '0R', package: '0402', tolerance: '±1%', power: '1/16W', voltage: '', raw: '' }
      }
    })
    expect(
      decisions
        .filter((decision) => decision.fact.source === 'rule-generated')
        .map((decision) => decision.fact.entry.partNumber)
    ).toEqual(['GR0402F0RTAG00', 'AG0402F0RTAG00'])
  })
})
