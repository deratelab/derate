/**
 * 料号解析正确性（PART_NUMBER_PARSER_CORRECTNESS）
 *
 * 覆盖三类已确认的解析缺陷，并验证「解析 / 模糊搜索 / 规格匹配 / BOM」四条路径共享同一解析语义：
 * - RKM 小数记法：4K7 / 4M7 / 10K5（K/M 夹在数字之间作小数点）
 * - 厂商名称（YAGEO 等）不得成为精度来源
 * - 数量 / 编号等 4 位数字字段不得被当作封装
 *
 * 数据：`tests/fixtures/part-number/editable/input/parser-correctness/`（与 corpus
 * `PARSER_CORRECTNESS_CASES` 共源，Owner 增行即自动执行）。
 * 本文件保留原逐字段断言与真实规则入口；人工 expected 不是 Dawn 事实批准。
 */
import { describe, expect, it } from 'vitest'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import type { ManufacturerRule } from '@/domain/part-number/types'
import { evaluateMaterialLibraryText, evaluateMaterialLibraryBom, evaluateMaterialLibrarySpec, generateResistorRule, runMaterialBusiness } from '../../part-number/support/material-business'
import { formatOhm } from '@/shared/units/component-units'
import {
  parserCorrectnessCases,
  textGenerationCases,
  textParseCases,
  type ParserCorrectnessCase
} from '../../part-number/support/editable-fixtures'

function caseLabel(file: string, item: ParserCorrectnessCase): string {
  return `fixture=${file} | caseId=${item.slug} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expectation)}`
}

describe('解析正确性（editable/input/parser-correctness）', () => {
  for (const item of parserCorrectnessCases) {
    it(`${item.slug} ${item.note}`, () => {
      const label = caseLabel(item.sourceFile, item)
      const spec = extractResistorSpec(item.input)
      expect(spec, `${label} | actual=null`).not.toBeNull()
      if (!spec) return

      if (item.expectation.kind === 'PARSED_FIELDS') {
        const expected = item.expectation.expected
        if (expected.package_ !== undefined) {
          expect(spec.package_, `${label} | field=package_ | actual=${JSON.stringify(spec.package_)}`).toBe(expected.package_)
        }
        if (expected.resistance !== undefined) {
          expect(spec.resistance, `${label} | field=resistance | actual=${spec.resistance}`).toBe(expected.resistance)
        }
        if (expected.tolerance !== undefined) {
          expect(spec.tolerance, `${label} | field=tolerance | actual=${JSON.stringify(spec.tolerance)}`).toBe(expected.tolerance)
        }
        return
      }

      const expected = item.expectation
      expect(spec.package_, `${label} | field=package_ | actual=${JSON.stringify(spec.package_)}`).toBe(expected.spec.package_)
      expect(spec.resistance, `${label} | field=resistance | actual=${spec.resistance}`).toBe(expected.spec.resistance)
      expect(spec.tolerance, `${label} | field=tolerance | actual=${JSON.stringify(spec.tolerance)}`).toBe(expected.spec.tolerance)

      const generated = generateResistorRule('GR', {
        package: spec.package_ || expected.spec.package_,
        resistanceOhm: spec.resistance,
        tolerance: spec.tolerance
      }).candidates[0]?.partNumber
      expect(generated, `${label} | field=generatedPartNumber | actual=${JSON.stringify(generated)}`).toBe(expected.pn)

      const fromPn = extractResistorSpec(expected.pn)
      expect(
        fromPn?.resistance,
        `${label} | field=roundtripResistance | actual=${JSON.stringify(fromPn?.resistance)}`
      ).toBe(expected.spec.resistance)
    })
  }
})

describe('公共 parser 有界模式拒绝契约', () => {
  it('V2 的显式静态资产注入可继续后续 pattern，null-only 规则保持 unknown', () => {
    const assets: readonly ManufacturerRule[] = [
      {
        id: 'test-null-then-valid-pattern', manufacturer: 'Parser contract test', category: 'mlcc', series: 'TEST',
        patterns: [
          { regex: /^TESTMATRIX42$/, parse: () => null },
          { regex: /^TESTMATRIX42$/, parse: () => [{ name: '状态', value: '后续有效', description: '' }] }
        ]
      },
      {
        id: 'test-null-only-pattern', manufacturer: 'Parser contract test', category: 'mlcc', series: 'TEST',
        patterns: [{ regex: /^TESTMATRIX43$/, parse: () => null }]
      }
    ]
    const identities = {
      'test-null-then-valid-pattern': { ruleVersion: 'fixture-v1', contentHash: '0'.repeat(64), sourceModule: 'fixture' },
      'test-null-only-pattern': { ruleVersion: 'fixture-v1', contentHash: '0'.repeat(64), sourceModule: 'fixture' }
    }

    const matched = parseBusinessPartNumber({ kind: 'parse', partNumber: 'TESTMATRIX42', category: 'mlcc' }, assets, identities)
    const unknown = parseBusinessPartNumber({ kind: 'parse', partNumber: 'TESTMATRIX43', category: 'mlcc' }, assets, identities)
    expect(matched.status).toBe('matched')
    expect(matched.matches[0]?.parameters).toEqual([{ name: '状态', value: '后续有效', description: '' }])
    expect(unknown.status).toBe('unknown')
    expect(unknown.matches).toEqual([])
  })
})

describe('解析 / 规格表单 / BOM / RuleCore 共享同一字段语义', () => {
  it('结构化结果一致：extractResistorSpec ≡ parseSearchQuery 约束（含 BOM 行与厂商字段）', () => {
    for (const c of textParseCases) {
      const label = `fixture=${c.sourceFile} | caseId=${c.caseId} | input=${JSON.stringify(c.text)} | expected=${JSON.stringify(c.expected)}`
      const spec = extractResistorSpec(c.text)
      expect(spec?.package_, `${label} | field=package | actual=${JSON.stringify(spec?.package_)}`).toBe(c.expected.package)
      expect(spec?.resistance, `${label} | field=resistance | actual=${JSON.stringify(spec?.resistance)}`).toBe(c.expected.resistance)
      expect(spec?.tolerance, `${label} | field=tolerance | actual=${JSON.stringify(spec?.tolerance)}`).toBe(c.expected.tolerance)

      const request = c.text.startsWith('Resistor,')
        ? evaluateMaterialLibraryBom({
            context: 'STRUCTURED_BOM_FIELDS',
            category: 'resistor',
            fields: [
              { name: 'quantity', value: '1000' },
              { name: 'package', value: '0402' },
              { name: 'value', value: '4K7' },
              { name: 'tolerance', value: '±5%' },
              { name: 'power', value: '1/16W' }
            ]
          }).request
        : evaluateMaterialLibraryText(c.text, 'resistor').request
      expect(request?.package, `${label} | field=request.package | actual=${JSON.stringify(request?.package)}`).toBe(c.expected.package)
      expect(request?.coreValue, `${label} | field=request.coreValue | actual=${JSON.stringify(request?.coreValue)}`).toBe(c.expected.resistance)
      expect(
        request?.capability.tolerance,
        `${label} | field=request.capability.tolerance | actual=${JSON.stringify(request?.capability.tolerance)}`
      ).toBe(c.expected.tolerance === '' ? undefined : c.expected.tolerance)
    }
  })

  it('文本入口与规格表单生成相同料号，AG 同编码始终并列', async () => {
    for (const c of textGenerationCases) {
      const label = `fixture=${c.sourceFile} | caseId=${c.caseId} | input=${JSON.stringify(c.text)} | expected=${JSON.stringify(c.expected)}`
      expect(evaluateMaterialLibraryText(c.text).understanding.category, `${label} | field=category`).toBe('resistor')
      const spec = extractResistorSpec(c.text)!
      const text = await runMaterialBusiness({ kind: 'text', text: c.text })
      const form = await runMaterialBusiness({
        kind: 'form',
        input: {
          category: 'resistor',
          fields: {
            resistance: formatOhm(spec.resistance),
            package: spec.package_,
            tolerance: spec.tolerance,
            power: '',
            voltage: '',
            raw: ''
          }
        }
      })
      for (const result of [text, form]) {
        const generated = result.decisions.filter((decision) => decision.fact.source === 'rule-generated')
        const pns = generated.map((decision) => decision.fact.entry.partNumber)
        expect(pns, `${label} | missing=${c.expected.partNumber} | actual=${pns.join(',')}`).toContain(c.expected.partNumber)
        expect(pns, `${label} | missing=${c.expected.partNumber.replace(/^GR/, 'AG')} | actual=${pns.join(',')}`).toContain(
          c.expected.partNumber.replace(/^GR/, 'AG')
        )
        expect(generated.every((decision) => !decision.automaticApplication), `${label} | automaticApplication`).toBe(true)
        const gr = generated.find((decision) => decision.fact.entry.partNumber === c.expected.partNumber)
        expect(gr?.fact.evidence.candidate, `${label} | candidate.fields`).toMatchObject({ fields: { resistanceOhm: String(spec.resistance) } })
        expect(
          formatOhm(Number((gr?.fact.evidence.candidate as { fields: { resistanceOhm: string } }).fields.resistanceOhm)),
          `${label} | field=displayedOhm`
        ).toBe(c.expected.ohmText)
        expect(gr?.fact.entry.specs.size, `${label} | field=size`).toBe(c.expected.size)
      }
    }
  })

  it('RuleCore 直接生成与文本/表单入口一致（独立字面 expected）', () => {
    for (const c of textGenerationCases) {
      const label = `fixture=${c.sourceFile} | caseId=${c.caseId} | input=${JSON.stringify(c.text)}`
      const spec = extractResistorSpec(c.text)!
      expect(
        generateResistorRule('GR', {
          package: spec.package_,
          resistanceOhm: spec.resistance,
          tolerance: spec.tolerance
        }).candidates[0]?.partNumber,
        `${label} | expected=${c.expected.partNumber}`
      ).toBe(c.expected.partNumber)
    }
  })

  it('库内可见性不受生成链退役影响（非鼎声可信条目不因白名单被过滤）', () => {
    const specResults = evaluateMaterialLibrarySpec('resistor', extractResistorSpec('0603,10K,±1%')!)
    expect(
      specResults.decisions.some(
        (decision) => decision.fact.source === 'bundled-unverified' && !/GAINTOHM|DINGSHENG|鼎声/i.test(decision.fact.entry.manufacturer)
      )
    ).toBe(true)
  })

  it('含描述性文本 token 的 BOM 行：V2 结构化 BOM 入口生成相同料号', async () => {
    const bom = await runMaterialBusiness({
      kind: 'bom',
      input: {
        context: 'STRUCTURED_BOM_FIELDS',
        category: 'resistor',
        fields: [
          { name: 'value', value: '4K7' },
          { name: 'package', value: '0402' },
          { name: 'tolerance', value: '±5%' }
        ]
      }
    })
    const gr = bom.decisions.find(
      (decision) =>
        decision.fact.source === 'rule-generated' &&
        decision.fact.entry.partNumber === 'GR0402J4K7TAG00'
    )
    expect(gr).toBeDefined()
    expect(gr?.fact.entry.specs.size).toBe('0402')
    expect(formatOhm(Number((gr?.fact.evidence.candidate as { fields: { resistanceOhm: string } }).fields.resistanceOhm))).toBe(
      '4.7kΩ'
    )
  })
})
