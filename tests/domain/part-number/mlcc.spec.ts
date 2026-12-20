import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { extractMlccSpec } from '@/features/materials/part-number/categories/mlcc/spec'
import { pnParamCases, type PnParamCase } from '../../part-number/support/editable-fixtures'

// 数据：tests/fixtures/part-number/editable/pn-parse.json#category=mlcc
const mlccCases = pnParamCases.filter((item) => item.category === 'mlcc')

function assertMlcc(item: PnParamCase): void {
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
    const actual = result.params.find((param) => param.name === name)?.value
    expect(actual, `${label} | field=params.${name} | actual=${JSON.stringify(actual)}`).toBe(value)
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

describe('MLCC 料号解析（四家厂商，editable/pn-parse.json）', () => {
  for (const item of mlccCases) {
    it(`${item.caseId} ${item.note}`, () => assertMlcc(item))
  }
})

describe('MLCC 规格提取（料号内 metric 尺寸）', () => {
  it('TDK 料号中的 1608 识别为 EIA 0603', () => {
    const spec = extractMlccSpec('C1608X7R1H104K080AA')
    expect(spec).not.toBeNull()
    expect(spec?.package_).toBe('0603')
    expect(spec?.dielectric).toBe('X7R')
  })
})

describe('MLCC 描述提取 extractMlccSpec', () => {
  it('提取容值/耐压/封装/介质/精度', () => {
    const spec = extractMlccSpec('100nF 0603 X7R 50V ±10%')
    expect(spec).not.toBeNull()
    expect(spec?.capacitance).toBeCloseTo(1e-7, 12)
    expect(spec?.voltage).toBe(50)
    expect(spec?.package_).toBe('0603')
    expect(spec?.dielectric).toBe('X7R')
    expect(spec?.tolerance).toBe('±10%')
  })

  it('空描述返回 null', () => {
    expect(extractMlccSpec('')).toBeNull()
  })
})

// 已退役的旧扫描器 matchMlcc 及其评分断言（0.6+4×0.1 / recommended 恒 false）不再保留：
// useMlccMatch.ts 一并退役；MLCC 检索行为由正式 evaluator 覆盖
// （见 mlcc-category-module.spec.ts / match-generation-coverage.spec.ts）。
