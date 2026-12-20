import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { pnParamCases, type PnParamCase } from '../../part-number/support/editable-fixtures'

// 数据：tests/fixtures/part-number/editable/pn-parse.json#category=resistor
// 用例来自规格书与 validate-resistors 曾验证的真实料号；人工 expected 不是 Dawn 事实批准。
const resistorCases = pnParamCases.filter((item) => item.category === 'resistor')

function assertResistor(item: PnParamCase): void {
  const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.partNumber)} | expected=${JSON.stringify(item.expected)}`
  const result = parsePartNumber(item.partNumber)
  expect(result, `${label} | actual=null`).not.toBeNull()
  if (!result) return
  const expected = item.expected
  if (expected.category !== undefined) {
    expect(result.category, `${label} | field=category | actual=${JSON.stringify(result.category)}`).toBe(expected.category)
  }
  if (expected.manufacturerContains !== undefined) {
    expect(result.manufacturer, `${label} | field=manufacturer | actual=${JSON.stringify(result.manufacturer)}`).toContain(
      expected.manufacturerContains
    )
  }
  if (expected.manufacturerExact !== undefined) {
    expect(result.manufacturer, `${label} | field=manufacturer | actual=${JSON.stringify(result.manufacturer)}`).toBe(
      expected.manufacturerExact
    )
  }
  if (expected.seriesContains !== undefined) {
    expect(result.series, `${label} | field=series | actual=${JSON.stringify(result.series)}`).toContain(expected.seriesContains)
  }
  if (expected.seriesExact !== undefined) {
    expect(result.series, `${label} | field=series | actual=${JSON.stringify(result.series)}`).toBe(expected.seriesExact)
  }
  for (const [name, value] of Object.entries(expected.params ?? {})) {
    expect(
      result.params.find((param) => param.name === name)?.value,
      `${label} | field=params.${name} | actual=${JSON.stringify(result.params.find((param) => param.name === name)?.value)}`
    ).toBe(value)
  }
  for (const [name, substrings] of Object.entries(expected.paramsContaining ?? {})) {
    const actual = result.params.find((param) => param.name === name)?.value ?? ''
    for (const substring of substrings) {
      expect(actual, `${label} | field=params.${name} | missing=${JSON.stringify(substring)} | actual=${JSON.stringify(actual)}`).toContain(
        substring
      )
    }
  }
  for (const name of expected.paramsMissingOrEmpty ?? []) {
    const actual = result.params.find((param) => param.name === name)?.value
    expect(actual ?? '', `${label} | field=params.${name} | expected='' | actual=${JSON.stringify(actual)}`).toBe('')
  }
}

describe('电阻厂商规则回归（替代 validate-resistors.mjs，editable/pn-parse.json）', () => {
  for (const item of resistorCases) {
    it(`${item.caseId} ${item.note}`, () => assertResistor(item))
  }
})
