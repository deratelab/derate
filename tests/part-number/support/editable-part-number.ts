import { expectNonEmptyArray, fail, readFixture } from './editable-source'
import { asObject, assertNumber, expectExactKeys, expectNonEmptyString, expectStringArray, registerCaseId } from './editable-shape'
import type { Json } from './editable-shape'

export interface PnParamExpectation {
  category?: string
  manufacturerContains?: string
  manufacturerExact?: string
  seriesContains?: string
  seriesExact?: string
  params?: Record<string, string>
  paramsContaining?: Record<string, string[]>
  paramsMissingOrEmpty?: string[]
  businessStatus?: 'matched' | 'ambiguous' | 'unknown' | 'rejected'
  ruleId?: string
  ruleParams?: Record<string, string>
  allMatchesParamAgree?: { name: string; value: string }
  matchesSeriesContaining?: string[]
}

export interface PnParamCase {
  caseId: string
  source: string
  note: string
  category: 'resistor' | 'mlcc' | 'inductor'
  partNumber: string
  expected: PnParamExpectation
}

export interface PnBusinessParseCase {
  caseId: string
  source: string
  note: string
  consumer: 'business-parser' | 'parser'
  input: { partNumber: string; category?: 'resistor' | 'mlcc' | 'inductor' }
  expected: {
    status: 'matched' | 'ambiguous' | 'unknown' | 'rejected'
    patternIndexes?: number[]
    firstMatch?: Json
    parametersContaining?: Json[]
    ruleIds?: string[]
    diagnostics?: string[]
    complete?: boolean
    matchCount?: number
    matchByRuleId?: {
      ruleId: string
      category?: string
      manufacturerContains?: string
      parametersContaining?: Json[]
    }
    matchesSeriesContaining?: string[]
  }
}

export interface PnForcedCategoryCase {
  caseId: string
  source: string
  note: string
  consumer: 'parser' | 'mlcc-corpus' | 'inductor-corpus'
  context: 'forced-category' | 'auto-detect'
  partNumber: string
  category?: 'resistor' | 'mlcc' | 'inductor'
  expectedNull: boolean
  expectedCategory?: string
}

const PN_FILE = 'pn-parse.json'
const pnRoot = asObject(readFixture(PN_FILE), PN_FILE, '(root)')
expectExactKeys(
  pnRoot,
  ['paramCases', 'businessParseCases', 'forcedCategoryCases'],
  ['paramCases', 'businessParseCases', 'forcedCategoryCases'],
  PN_FILE,
  '(root)'
)

const seenPnIds = new Set<string>()

export const pnParamCases: readonly PnParamCase[] = expectNonEmptyArray(pnRoot.paramCases, PN_FILE, 'paramCases').map(
  (raw, index) => {
    const where = `paramCases[${index}]`
    const item = asObject(raw, PN_FILE, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'category', 'partNumber', 'expected'],
      ['caseId', 'source', 'note', 'category', 'partNumber', 'expected'],
      PN_FILE,
      where
    )
    const category = expectNonEmptyString(item.category, PN_FILE, `${where}.category`)
    if (!['resistor', 'mlcc', 'inductor'].includes(category)) {
      fail(PN_FILE, `${where}.category`, `未知品类 "${category}"`)
    }
    const expected = asObject(item.expected, PN_FILE, `${where}.expected`)
    const commonExpected = [
      'category',
      'manufacturerContains',
      'manufacturerExact',
      'seriesContains',
      'seriesExact',
      'params',
      'paramsContaining',
      'paramsMissingOrEmpty'
    ] as const
    const businessExpected = ['businessStatus', 'ruleId', 'ruleParams', 'allMatchesParamAgree', 'matchesSeriesContaining'] as const
    const hasBusiness = 'businessStatus' in expected
    if (hasBusiness && category !== 'inductor') {
      fail(PN_FILE, `${where}.expected`, 'businessStatus 仅适用于 inductor 参数案例')
    }
    if (!hasBusiness) {
      for (const key of businessExpected) {
        if (key in expected) {
          fail(PN_FILE, `${where}.expected.${key}`, 'business 专用字段必须与 businessStatus 同时出现')
        }
      }
    }
    expectExactKeys(
      expected,
      hasBusiness ? [...commonExpected, ...businessExpected] : [...commonExpected],
      hasBusiness ? ['businessStatus', 'ruleId'] : [],
      PN_FILE,
      `${where}.expected`
    )
    if (Object.keys(expected).length === 0) fail(PN_FILE, `${where}.expected`, '至少需要一个断言字段')
    for (const key of ['manufacturerContains', 'manufacturerExact', 'seriesContains', 'seriesExact', 'category', 'ruleId'] as const) {
      if (key in expected) expectNonEmptyString(expected[key], PN_FILE, `${where}.expected.${key}`)
    }
    if ('businessStatus' in expected) {
      if (!['matched', 'ambiguous', 'unknown', 'rejected'].includes(String(expected.businessStatus))) {
        fail(PN_FILE, `${where}.expected.businessStatus`, `未知状态 "${String(expected.businessStatus)}"`)
      }
    }
    for (const key of ['params', 'paramsContaining', 'ruleParams'] as const) {
      if (!(key in expected)) continue
      const map = asObject(expected[key], PN_FILE, `${where}.expected.${key}`)
      if (Object.keys(map).length === 0) fail(PN_FILE, `${where}.expected.${key}`, '不得为空')
      for (const [name, value] of Object.entries(map)) {
        if (key === 'paramsContaining') {
          expectStringArray(value, PN_FILE, `${where}.expected.paramsContaining.${name}`)
        } else if (typeof value !== 'string') {
          fail(PN_FILE, `${where}.expected.${key}.${name}`, '必须为字符串')
        }
      }
    }
    if ('allMatchesParamAgree' in expected) {
      const agree = asObject(expected.allMatchesParamAgree, PN_FILE, `${where}.expected.allMatchesParamAgree`)
      expectExactKeys(agree, ['name', 'value'], ['name', 'value'], PN_FILE, `${where}.expected.allMatchesParamAgree`)
      expectNonEmptyString(agree.name, PN_FILE, `${where}.expected.allMatchesParamAgree.name`)
      if (typeof agree.value !== 'string') fail(PN_FILE, `${where}.expected.allMatchesParamAgree.value`, '必须为字符串')
    }
    if ('paramsMissingOrEmpty' in expected) {
      expectStringArray(expected.paramsMissingOrEmpty, PN_FILE, `${where}.expected.paramsMissingOrEmpty`)
    }
    if ('matchesSeriesContaining' in expected) {
      expectStringArray(expected.matchesSeriesContaining, PN_FILE, `${where}.expected.matchesSeriesContaining`)
    }
    return {
      caseId: registerCaseId(seenPnIds, item.caseId, PN_FILE, `${where}.caseId`),
      source: expectNonEmptyString(item.source, PN_FILE, `${where}.source`),
      note: expectNonEmptyString(item.note, PN_FILE, `${where}.note`),
      category: category as PnParamCase['category'],
      partNumber: expectNonEmptyString(item.partNumber, PN_FILE, `${where}.partNumber`),
      expected: expected as unknown as PnParamExpectation
    }
  }
)

export const pnBusinessParseCases: readonly PnBusinessParseCase[] = expectNonEmptyArray(
  pnRoot.businessParseCases,
  PN_FILE,
  'businessParseCases'
).map((raw, index) => {
  const where = `businessParseCases[${index}]`
  const item = asObject(raw, PN_FILE, where)
  expectExactKeys(
    item,
    ['caseId', 'source', 'note', 'consumer', 'input', 'expected'],
    ['caseId', 'source', 'note', 'consumer', 'input', 'expected'],
    PN_FILE,
    where
  )
  const consumer = expectNonEmptyString(item.consumer, PN_FILE, `${where}.consumer`)
  if (!['business-parser', 'parser'].includes(consumer)) {
    fail(PN_FILE, `${where}.consumer`, `未知执行入口 "${consumer}"`)
  }
  const input = asObject(item.input, PN_FILE, `${where}.input`)
  expectExactKeys(input, ['partNumber', 'category'], ['partNumber'], PN_FILE, `${where}.input`)
  const expected = asObject(item.expected, PN_FILE, `${where}.expected`)
  expectExactKeys(
    expected,
    [
      'status',
      'patternIndexes',
      'firstMatch',
      'parametersContaining',
      'ruleIds',
      'diagnostics',
      'complete',
      'matchCount',
      'matchByRuleId',
      'matchesSeriesContaining'
    ],
    ['status'],
    PN_FILE,
    `${where}.expected`
  )
  const allowedByConsumer: Record<PnBusinessParseCase['consumer'], readonly string[]> = {
    'business-parser': [
      'status',
      'patternIndexes',
      'firstMatch',
      'parametersContaining',
      'ruleIds',
      'diagnostics',
      'complete',
      'matchCount',
      'matchByRuleId',
      'matchesSeriesContaining'
    ],
    parser: ['status', 'matchByRuleId', 'matchesSeriesContaining']
  }
  for (const key of Object.keys(expected)) {
    if (!allowedByConsumer[consumer as PnBusinessParseCase['consumer']].includes(key)) {
      fail(PN_FILE, `${where}.expected.${key}`, `consumer=${consumer} 不支持该 expected 字段`)
    }
  }
  for (const key of ['patternIndexes'] as const) {
    if (key in expected) {
      const list = expectNonEmptyArray(expected[key], PN_FILE, `${where}.expected.${key}`)
      list.forEach((value, valueIndex) => assertNumber(value, PN_FILE, `${where}.expected.${key}[${valueIndex}]`))
    }
  }
  for (const key of ['ruleIds', 'diagnostics'] as const) {
    if (key in expected) expectStringArray(expected[key], PN_FILE, `${where}.expected.${key}`, true)
  }
  if ('parametersContaining' in expected) {
    const list = expectNonEmptyArray(expected.parametersContaining, PN_FILE, `${where}.expected.parametersContaining`)
    list.forEach((value, valueIndex) => asObject(value, PN_FILE, `${where}.expected.parametersContaining[${valueIndex}]`))
  }
  if ('firstMatch' in expected) asObject(expected.firstMatch, PN_FILE, `${where}.expected.firstMatch`)
  if ('matchByRuleId' in expected) {
    const match = asObject(expected.matchByRuleId, PN_FILE, `${where}.expected.matchByRuleId`)
    expectExactKeys(
      match,
      ['ruleId', 'category', 'manufacturerContains', 'parametersContaining'],
      ['ruleId'],
      PN_FILE,
      `${where}.expected.matchByRuleId`
    )
    expectNonEmptyString(match.ruleId, PN_FILE, `${where}.expected.matchByRuleId.ruleId`)
    if ('manufacturerContains' in match) {
      expectNonEmptyString(match.manufacturerContains, PN_FILE, `${where}.expected.matchByRuleId.manufacturerContains`)
    }
    if ('parametersContaining' in match) {
      const list = expectNonEmptyArray(match.parametersContaining, PN_FILE, `${where}.expected.matchByRuleId.parametersContaining`)
      list.forEach((value, valueIndex) =>
        asObject(value, PN_FILE, `${where}.expected.matchByRuleId.parametersContaining[${valueIndex}]`)
      )
    }
  }
  if ('matchesSeriesContaining' in expected) {
    expectStringArray(expected.matchesSeriesContaining, PN_FILE, `${where}.expected.matchesSeriesContaining`)
  }
  return {
    caseId: registerCaseId(seenPnIds, item.caseId, PN_FILE, `${where}.caseId`),
    source: expectNonEmptyString(item.source, PN_FILE, `${where}.source`),
    note: expectNonEmptyString(item.note, PN_FILE, `${where}.note`),
    consumer: consumer as PnBusinessParseCase['consumer'],
    input: input as unknown as PnBusinessParseCase['input'],
    expected: expected as unknown as PnBusinessParseCase['expected']
  }
})

export const pnForcedCategoryCases: readonly PnForcedCategoryCase[] = expectNonEmptyArray(
  pnRoot.forcedCategoryCases,
  PN_FILE,
  'forcedCategoryCases'
).map((raw, index) => {
  const where = `forcedCategoryCases[${index}]`
  const item = asObject(raw, PN_FILE, where)
  expectExactKeys(
    item,
    ['caseId', 'source', 'note', 'consumer', 'context', 'partNumber', 'category', 'expectedNull', 'expectedCategory'],
    ['caseId', 'source', 'note', 'consumer', 'context', 'partNumber', 'expectedNull'],
    PN_FILE,
    where
  )
  const context = expectNonEmptyString(item.context, PN_FILE, `${where}.context`)
  if (!['forced-category', 'auto-detect'].includes(context)) {
    fail(PN_FILE, `${where}.context`, `未知解析上下文 "${context}"`)
  }
  let category: PnForcedCategoryCase['category']
  if ('category' in item) {
    const value = expectNonEmptyString(item.category, PN_FILE, `${where}.category`)
    if (!['resistor', 'mlcc', 'inductor'].includes(value)) {
      fail(PN_FILE, `${where}.category`, `未知品类 "${value}"`)
    }
    category = value as PnForcedCategoryCase['category']
  }
  if (context === 'auto-detect' && category !== undefined) {
    fail(PN_FILE, `${where}.category`, 'auto-detect 案例不得携带 category')
  }
  if (context === 'forced-category' && category === undefined) {
    fail(PN_FILE, `${where}.category`, 'forced-category 案例必须携带 category')
  }
  const consumer = expectNonEmptyString(item.consumer, PN_FILE, `${where}.consumer`)
  if (!['parser', 'mlcc-corpus', 'inductor-corpus'].includes(consumer)) {
    fail(PN_FILE, `${where}.consumer`, `未知执行入口 "${consumer}"`)
  }
  if (typeof item.expectedNull !== 'boolean') fail(PN_FILE, `${where}.expectedNull`, '必须为 boolean')
  if (item.expectedNull && 'expectedCategory' in item) {
    fail(PN_FILE, `${where}.expectedCategory`, 'expectedNull=true 时不得声明 expectedCategory')
  }
  if (!item.expectedNull && !('expectedCategory' in item)) {
    fail(PN_FILE, `${where}.expectedCategory`, 'expectedNull=false 时必须声明 expectedCategory')
  }
  const base: PnForcedCategoryCase = {
    caseId: registerCaseId(seenPnIds, item.caseId, PN_FILE, `${where}.caseId`),
    source: expectNonEmptyString(item.source, PN_FILE, `${where}.source`),
    note: expectNonEmptyString(item.note, PN_FILE, `${where}.note`),
    consumer: consumer as PnForcedCategoryCase['consumer'],
    context: context as PnForcedCategoryCase['context'],
    partNumber: typeof item.partNumber === 'string' ? item.partNumber : fail(PN_FILE, `${where}.partNumber`, '必须为字符串'),
    expectedNull: item.expectedNull,
    expectedCategory: 'expectedCategory' in item ? expectNonEmptyString(item.expectedCategory, PN_FILE, `${where}.expectedCategory`) : undefined
  }
  // 不写 category 时保持字段缺失（undefined），不得注入默认类别。
  return category === undefined ? base : { ...base, category }
})
