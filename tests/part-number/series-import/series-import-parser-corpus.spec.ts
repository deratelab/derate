/**
 * SI-2：三个系列的 Series Import parser / corpus 验收。
 *
 * 独立性口径：
 * - **expected 全部来自 adapter（来源侧声明）**，不从 `parsePartNumber` / generation 的
 *   实际输出回填；adapter 的取值可回溯到原厂页码与 manifest evidenceId。
 * - 「grammar 可读」与「membership 已确认」**分层断言**：`adapter.readGrammar()` 按官方
 *   码表解码（与 parser 实现无关），`confirmedPartNumbers` 来自 manifest 直接证据。
 * - confirmed set **不由 parser 生成**、**不允许码表笛卡尔生成**：有定向反例。
 * - 未证实的布局不得被宽 regex 吞入。
 *
 * 不扩 catalog / match，不进入 SI-3；三种 Input Context 的回归在
 * `tests/part-number/input/input-context.spec.ts` 中保持，不由本文件覆盖。
 */
import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { extractResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import { tolToGRCode } from '@/domain/part-number/categories/resistor/encoding'
import {
  GR_TOLERANCE_LEGACY_COMPAT,
  GR_TOLERANCE_OFFICIAL,
  GR_TOLERANCE_OFFICIAL_CLASS,
  GR_TOLERANCE_RUNTIME,
  GR_TOLERANCE_RUNTIME_CLASS,
  grToleranceText
} from '@/domain/part-number/rules/resistor/gr-tolerance'
import { SERIES_ADAPTERS } from '../../../tools/part-number-series-import/adapters'
import type { AdapterNegativeKind, SeriesAdapter } from '../../../tools/part-number-series-import/adapters/types'

/** 该 PN 是否被本系列规则识别（同 category 且 series 以 adapter.series 开头） */
function recognizedAs(partNumber: string, adapter: SeriesAdapter) {
  const parsed = parsePartNumber(partNumber)
  if (!parsed) return null
  return parsed.category === adapter.category && parsed.series.startsWith(adapter.series) ? parsed : null
}

function paramValue(parsed: ReturnType<typeof parsePartNumber>, name: string): string | undefined {
  return parsed?.params.find((param) => param.name === name)?.value
}

/** 由 grammar 各段 observedCodes 做笛卡尔积（只取纯字母数字码，避免生成含空格/括号的非法串） */
function cartesianPartNumbers(adapter: SeriesAdapter): string[] {
  const prefixCodes = adapter.grammar.find((segment) => segment.position === 1)?.observedCodes ?? []
  const rest = adapter.grammar
    .filter((segment) => segment.position > 1)
    .map((segment) => segment.observedCodes.filter((code) => /^[A-Za-z0-9]+$/.test(code)))
  let combos: string[] = [...prefixCodes]
  for (const codes of rest) {
    const next: string[] = []
    for (const combo of combos) for (const code of codes) next.push(`${combo}${code}`)
    combos = next
  }
  return combos
}

describe('SI-2 adapter 契约自检', () => {
  it('SI-1/2 三家保持原顺序，Samsung CL 追加在末尾，seriesKey 唯一', () => {
    // 旧三家的顺序与集合不变；新增注册项追加在末尾，不把新增集合误当旧三家集合
    expect(SERIES_ADAPTERS.map((adapter) => adapter.seriesKey)).toEqual([
      'cctc-tcc',
      'scientic-skfb',
      'giantohm-gr',
      'samsung-cl'
    ])
    expect(SERIES_ADAPTERS.slice(0, 3).map((adapter) => adapter.seriesKey)).toEqual([
      'cctc-tcc',
      'scientic-skfb',
      'giantohm-gr'
    ])
    expect(new Set(SERIES_ADAPTERS.map((adapter) => adapter.seriesKey)).size).toBe(SERIES_ADAPTERS.length)
  })

  it('负例覆盖缺段 / 多段 / 未知码 / 类别隔离，以及未证实组合或来源不支持码', () => {
    const required: AdapterNegativeKind[] = ['MISSING_SEGMENT', 'EXTRA_SEGMENT', 'UNKNOWN_CODE', 'CATEGORY_ISOLATION']
    for (const adapter of SERIES_ADAPTERS) {
      const kinds = adapter.negativeCases.map((item) => item.kind)
      for (const kind of required) {
        expect(kinds, `${adapter.seriesKey} 缺少 ${kind} 反例`).toContain(kind)
      }
      expect(
        kinds.includes('UNPROVEN_COMBINATION') ||
          kinds.includes('MATRIX_DERIVED_UNCONFIRMED') ||
          kinds.includes('UNSUPPORTED_CODE') ||
          kinds.includes('NON_OFFICIAL_COMPAT'),
        `${adapter.seriesKey} 需覆盖未证实组合 / 来源不支持码 / 非官方但兼容解析的码`
      ).toBe(true)
    }
  })
})

describe('SI-2 正例：expected 取自 adapter（来源），对真实注册规则断言', () => {
  for (const adapter of SERIES_ADAPTERS) {
    describe(adapter.seriesKey, () => {
      for (const testCase of adapter.positiveCases) {
        it(`${testCase.caseId}: ${testCase.partNumber} 逐字段等于来源值`, () => {
          const parsed = parsePartNumber(testCase.partNumber)
          expect(parsed, `${testCase.partNumber} 应可解析`).not.toBeNull()
          expect(parsed?.category).toBe(testCase.expected.category)
          expect(parsed?.series).toBe(testCase.expected.series)
          expect(parsed?.manufacturer).toBe(testCase.expected.manufacturer)
          for (const [name, value] of Object.entries(testCase.expected.params)) {
            expect(paramValue(parsed, name), `${testCase.partNumber} 字段 ${name}`).toBe(value)
          }
        })
      }
    })
  }
})

describe('SI-2 负例：未证实布局不得被宽 regex 吞入', () => {
  for (const adapter of SERIES_ADAPTERS) {
    describe(adapter.seriesKey, () => {
      // NON_OFFICIAL_COMPAT 不在此断言：那些码只「非官方」，运行时仍兼容解析（见下一节）
      for (const testCase of adapter.negativeCases.filter((item) =>
        item.kind !== 'NON_OFFICIAL_COMPAT' && item.kind !== 'MATRIX_DERIVED_UNCONFIRMED'
      )) {
        it(`${testCase.caseId}: ${testCase.partNumber} 不被识别为本系列（${testCase.kind}）`, () => {
          expect(recognizedAs(testCase.partNumber, adapter), testCase.reason).toBeNull()
        })
      }
    })
  }
})

describe('SI-2 grammar 与 membership 分层', () => {
  const adapter = SERIES_ADAPTERS.find((item) => item.seriesKey === 'cctc-tcc')
  if (!adapter) throw new Error('cctc-tcc adapter missing')

  const cctcMatrixCases = [
    {
      partNumber: 'TCC0805X5R105M500FT',
      expected: { 封装: '0805', 容值: '1μF', 耐压: '50V', 介质: 'X5R', 精度: '±20%' }
    },
    {
      partNumber: 'TCC0603X7R104K6R3CT',
      expected: { 封装: '0603', 容值: '100nF', 耐压: '6.3V', 介质: 'X7R', 精度: '±10%' }
    }
  ] as const

  it.each(cctcMatrixCases)('$partNumber 联合矩阵成员可解析，但不提升为 manifest 直接 SKU membership', (testCase) => {
    expect(adapter.negativeCases.some((item) =>
      item.kind === 'MATRIX_DERIVED_UNCONFIRMED' && item.partNumber === testCase.partNumber
    )).toBe(true)
    expect(adapter.readGrammar(testCase.partNumber)).not.toBeNull()
    expect(adapter.confirmedPartNumbers).not.toContain(testCase.partNumber)

    const parsed = recognizedAs(testCase.partNumber, adapter)
    expect(parsed).not.toBeNull()
    for (const [name, value] of Object.entries(testCase.expected)) {
      expect(paramValue(parsed, name), `${testCase.partNumber} ${name}`).toBe(value)
    }
  })

  it('未证实组合：grammar 可解码，但 membership 未确认且不被本系列规则认可', () => {
    for (const adapter of SERIES_ADAPTERS) {
      for (const testCase of adapter.negativeCases.filter((item) => item.kind === 'UNPROVEN_COMBINATION')) {
        const reads = adapter.readGrammar(testCase.partNumber)
        expect(reads, `${testCase.partNumber} 应可被官方码表解码`).not.toBeNull()
        expect(adapter.confirmedPartNumbers, testCase.reason).not.toContain(testCase.partNumber.toUpperCase())
        expect(recognizedAs(testCase.partNumber, adapter), testCase.reason).toBeNull()
      }
    }
  })

  it('GR：官方命名示例 grammar 可读、parser 可解析，但 membership 仍未确认', () => {
    const adapter = SERIES_ADAPTERS.find((item) => item.seriesKey === 'giantohm-gr')
    if (!adapter) throw new Error('giantohm-gr adapter missing')
    const example = 'GR1206J100KT5G00'

    // 官方 For example 行 → 码表可解码
    const reads = adapter.readGrammar(example)
    expect(reads).not.toBeNull()
    expect(reads?.map((read) => read.code)).toEqual(['GR', '1206', 'J', '100K', 'T', '5', 'G', '00'])
    // parser 也能解析（GR 是 SOURCE_GRAMMAR 模式）
    expect(recognizedAs(example, adapter)).not.toBeNull()
    // 但该资料没有逐行 SKU 清单 → membership 未确认
    expect(adapter.confirmedPartNumbers).toEqual([])
    expect(adapter.confirmedPartNumbers).not.toContain(example)
  })

  it('已确认 PN 必然 grammar 可读；未确认 PN 不得反向推断已确认', () => {
    for (const adapter of SERIES_ADAPTERS) {
      for (const partNumber of adapter.confirmedPartNumbers) {
        expect(adapter.readGrammar(partNumber), `${partNumber} 应可被官方码表解码`).not.toBeNull()
      }
    }
  })
})

describe('SI-2 GR：官方 grammar 与运行时兼容集合分层', () => {
  const gr = SERIES_ADAPTERS.find((item) => item.seriesKey === 'giantohm-gr')
  if (!gr) throw new Error('giantohm-gr adapter missing')

  /** 非官方 Tol. 码：官方 grammar 不接受，但运行时兼容解析保持 SI-1 基线行为 */
  const compatCases: Array<[string, string]> = [
    ['GR0603G10KT5G00', '±2%'],
    ['GR0603K10KT5G00', '±10%'],
    ['AG0603G10KT5G00', '±2%'],
    ['AG0603K10KT5G00', '±10%']
  ]

  /** 鼎声 GR/AG 运行时识别（AG 与 GR 由同一规则工厂覆盖，系列前缀不同） */
  function recognizedAsDingshengResistor(partNumber: string) {
    const parsed = parsePartNumber(partNumber)
    return parsed && parsed.category === 'resistor' && /^(GR|AG)/.test(parsed.series) ? parsed : null
  }

  for (const [partNumber, expected] of compatCases) {
    it(`${partNumber}：官方 grammar 不接受，运行时仍解析为 ${expected}`, () => {
      // 官方 grammar 层：不接受（不把 G/K 伪装成官方支持）
      expect(gr.readGrammar(partNumber), `${partNumber} 不应被视为官方 grammar`).toBeNull()
      // 运行时兼容层：保持既有解析行为（parser 与 consumer 一致）
      const parsed = recognizedAsDingshengResistor(partNumber)
      expect(parsed, `${partNumber} 运行时兼容解析不得被破坏`).not.toBeNull()
      expect(paramValue(parsed, '精度')).toBe(expected)
      const spec = extractResistorSpec(partNumber)
      expect(spec?.tolerance, `${partNumber} consumer 精度`).toBe(expected)
    })
  }

  it('官方已确认的 B(±0.1%) 在官方 grammar 与运行时两层都成立（仅 GR 有官方取证）', () => {
    expect(gr.readGrammar('GR0603B10KT5G00')).not.toBeNull()
    expect(gr.readGrammar('GR0603B10KT5G00')?.find((read) => read.position === 3)?.code).toBe('B')
    // 运行时系列身份（adapter 记录的是原厂来源拼写 GiantOhm；运行时沿用既有兼容拼写，不做统一）
    expect(recognizedAsDingshengResistor('GR0603B10KT5G00')?.series).toContain('GR')
  })

  it('AG 未单独取证：仍是运行时兼容解析，不被 GR 官方资料追认为官方 grammar', () => {
    // AG 不在 GR 官方来源范围内 → readGrammar 不接受（不得由 GR 资料外推）
    expect(gr.readGrammar('AG0603B10KT5G00')).toBeNull()
    expect(gr.readGrammar('AG0603G10KT5G00')).toBeNull()
    // 共用 runtime 支持 B；原有 G/K 兼容继续保留，均不构成 AG 官方取证
    for (const [partNumber, expected] of [['AG0603B10KT5G00', '±0.1%'], ...compatCases.filter(([pn]) => pn.startsWith('AG'))]) {
      expect(paramValue(parsePartNumber(partNumber), '精度'), partNumber).toBe(expected)
      expect(extractResistorSpec(partNumber)?.series, partNumber).toBe('AG')
    }
  })
})

describe('SI-2 GR：B 精度消费路径（parser 与 consumer 共用同一映射）', () => {
  it('GR0603B10KT5G00 在 parser 与 consumer 两条路径都稳定得到 ±0.1%', () => {
    const parsed = parsePartNumber('GR0603B10KT5G00')
    expect(parsed?.category).toBe('resistor')
    expect(paramValue(parsed, '精度')).toBe('±0.1%')

    const spec = extractResistorSpec('GR0603B10KT5G00')
    expect(spec, 'consumer 必须走 GR/AG 编码分支而不是通用文本分支').not.toBeNull()
    expect(spec?.tolerance).toBe('±0.1%')
    // 走编码分支的证据：series 与阻值均被编码段还原
    expect(spec?.series).toBe('GR')
    expect(spec?.resistance).toBe(10000)
  })

  it('码→文本映射为单一共享定义：parser 与 consumer 对同一码给出相同文本', () => {
    for (const code of ['B', 'D', 'F', 'G', 'J', 'K']) {
      const partNumber = `GR0603${code}10KT5G00`
      const fromParser = paramValue(parsePartNumber(partNumber), '精度')
      const fromConsumer = extractResistorSpec(partNumber)?.tolerance
      expect(fromParser, `${partNumber} parser 精度`).toBeDefined()
      expect(fromConsumer, `${partNumber} consumer 精度`).toBe(fromParser)
    }
  })

  it('生成集合未被放宽：±0.1% 仍不生成料号（B 只进入解析路径）', () => {
    expect(tolToGRCode('±0.1%')).toBeNull()
    expect(tolToGRCode('±0.5%')).toBe('D')
    expect(tolToGRCode('±1%')).toBe('F')
    expect(tolToGRCode('±2%')).toBe('G')
    expect(tolToGRCode('±5%')).toBe('J')
    expect(tolToGRCode('±10%')).toBe('K')
  })

  it('共享映射自检：官方 ∪ 兼容 = 运行时；官方集合不含 G/K', () => {
    expect(Object.keys(GR_TOLERANCE_OFFICIAL).sort()).toEqual(['B', 'D', 'F', 'J'])
    expect(Object.keys(GR_TOLERANCE_LEGACY_COMPAT).sort()).toEqual(['G', 'K'])
    expect(Object.keys(GR_TOLERANCE_RUNTIME).sort()).toEqual(['B', 'D', 'F', 'G', 'J', 'K'])
    expect(grToleranceText('b')).toBe('±0.1%')
    expect(GR_TOLERANCE_OFFICIAL_CLASS).toBe('BDFJ')
    expect(GR_TOLERANCE_RUNTIME_CLASS).toBe('BDFJGK')
  })
})

describe('SI-2 禁止由码表笛卡尔生成 confirmed SKU', () => {

  it('exact-only 系列：笛卡尔积中未确认的 PN 全部不被本系列规则识别', () => {
    for (const adapter of SERIES_ADAPTERS.filter((item) => item.parserCoverage.mode === 'EXACT_ONLY')) {
      const confirmed = new Set(adapter.confirmedPartNumbers)
      for (const partNumber of cartesianPartNumbers(adapter)) {
        if (confirmed.has(partNumber.toUpperCase())) continue
        expect(recognizedAs(partNumber, adapter), `${adapter.seriesKey}: ${partNumber} 未证实却可解析`).toBeNull()
      }
    }
  })
})

describe('SI-2 类别隔离', () => {
  it('反例中的类别隔离项保持原有归属，不被本系列吞入', () => {
    for (const adapter of SERIES_ADAPTERS) {
      for (const testCase of adapter.negativeCases.filter((item) => item.kind === 'CATEGORY_ISOLATION')) {
        // 不被本系列吞入
        expect(recognizedAs(testCase.partNumber, adapter), testCase.reason).toBeNull()
        // 且仍保持自己的原身份（未因本系列规则而失去归属）
        const parsed = parsePartNumber(testCase.partNumber)
        if (!parsed) continue
        expect(parsed.series, `${testCase.partNumber} 应保留原有系列归属`).not.toBe(adapter.series)
      }
    }
  })
})
