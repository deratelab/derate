import { expectNonEmptyArray, fail, readFixture } from './editable-source'
import { asObject, assertNumber, expectExactKeys, expectNonEmptyString, expectStringArray, registerCaseId } from './editable-shape'
import type { Json } from './editable-shape'

export interface GenerationCase {
  caseId: string
  source: string
  note: string
  consumer: 'gr-core' | 'gr-ag-api' | 'pn-cases-rule-core'
  series: 'GR' | 'AG'
  input: Json
  expected: {
    firstPartNumber?: string
    candidatesExactly?: string[]
    firstCandidateMatch?: Json
    resistanceCode?: string
    candidatesEmpty?: boolean
    rejectedCodes?: string[]
    firstRejectedCode?: string
    parsedResistance?: number
    parsedResistancePrecision?: number
    parseOk?: boolean
  }
}

const GENERATION_FILE = 'generation.json'
const generationRoot = asObject(readFixture(GENERATION_FILE), GENERATION_FILE, '(root)')
expectExactKeys(generationRoot, ['cases'], ['cases'], GENERATION_FILE, '(root)')
const seenGenerationIds = new Set<string>()

export const generationCases: readonly GenerationCase[] = expectNonEmptyArray(
  generationRoot.cases,
  GENERATION_FILE,
  'cases'
).map((raw, index) => {
  const where = `cases[${index}]`
  const item = asObject(raw, GENERATION_FILE, where)
  expectExactKeys(
    item,
    ['caseId', 'source', 'note', 'consumer', 'series', 'input', 'expected'],
    ['caseId', 'source', 'note', 'consumer', 'series', 'input', 'expected'],
    GENERATION_FILE,
    where
  )
  const consumer = expectNonEmptyString(item.consumer, GENERATION_FILE, `${where}.consumer`)
  if (!['gr-core', 'gr-ag-api', 'pn-cases-rule-core'].includes(consumer)) {
    fail(GENERATION_FILE, `${where}.consumer`, `未知执行入口 "${consumer}"`)
  }
  const series = expectNonEmptyString(item.series, GENERATION_FILE, `${where}.series`)
  if (series !== 'GR' && series !== 'AG') fail(GENERATION_FILE, `${where}.series`, `未知系列 "${series}"`)
  const input = asObject(item.input, GENERATION_FILE, `${where}.input`)
  if (!('resistanceOhm' in input)) fail(GENERATION_FILE, `${where}.input`, '缺少必填字段 "resistanceOhm"')
  // 不校验 resistanceOhm 类型：boolean/null/数组/对象/脏字符串必须原样到达 SUT。
  const expected = asObject(item.expected, GENERATION_FILE, `${where}.expected`)
  expectExactKeys(
    expected,
    [
      'firstPartNumber',
      'candidatesExactly',
      'firstCandidateMatch',
      'resistanceCode',
      'candidatesEmpty',
      'rejectedCodes',
      'firstRejectedCode',
      'parsedResistance',
      'parsedResistancePrecision',
      'parseOk'
    ],
    [],
    GENERATION_FILE,
    `${where}.expected`
  )
  if (Object.keys(expected).length === 0) fail(GENERATION_FILE, `${where}.expected`, '至少需要一个断言字段')
  const allowedByConsumer: Record<GenerationCase['consumer'], readonly string[]> = {
    'gr-core': [
      'firstPartNumber',
      'candidatesExactly',
      'resistanceCode',
      'candidatesEmpty',
      'rejectedCodes',
      'firstRejectedCode',
      'parsedResistance',
      'parsedResistancePrecision',
      'parseOk'
    ],
    'gr-ag-api': ['firstPartNumber', 'candidatesExactly', 'firstCandidateMatch', 'candidatesEmpty', 'firstRejectedCode'],
    'pn-cases-rule-core': ['firstPartNumber', 'candidatesEmpty']
  }
  for (const key of Object.keys(expected)) {
    if (!allowedByConsumer[consumer as GenerationCase['consumer']].includes(key)) {
      fail(GENERATION_FILE, `${where}.expected.${key}`, `consumer=${consumer} 不支持该 expected 字段`)
    }
  }
  if ('candidatesExactly' in expected) expectStringArray(expected.candidatesExactly, GENERATION_FILE, `${where}.expected.candidatesExactly`, true)
  if ('firstPartNumber' in expected) expectNonEmptyString(expected.firstPartNumber, GENERATION_FILE, `${where}.expected.firstPartNumber`)
  if ('candidatesEmpty' in expected && typeof expected.candidatesEmpty !== 'boolean') {
    fail(GENERATION_FILE, `${where}.expected.candidatesEmpty`, '必须为 boolean')
  }
  if ('rejectedCodes' in expected) expectStringArray(expected.rejectedCodes, GENERATION_FILE, `${where}.expected.rejectedCodes`, true)
  if ('firstCandidateMatch' in expected) asObject(expected.firstCandidateMatch, GENERATION_FILE, `${where}.expected.firstCandidateMatch`)
  for (const key of ['parseOk'] as const) {
    if (key in expected && typeof expected[key] !== 'boolean') {
      fail(GENERATION_FILE, `${where}.expected.${key}`, '必须为 boolean')
    }
  }
  for (const key of ['parsedResistance', 'parsedResistancePrecision'] as const) {
    if (key in expected) assertNumber(expected[key], GENERATION_FILE, `${where}.expected.${key}`)
  }
  const pnBearing = ('candidatesExactly' in expected && (expected.candidatesExactly as string[]).length > 0) || 'firstPartNumber' in expected
  for (const key of ['resistanceCode', 'parseOk', 'parsedResistance', 'parsedResistancePrecision', 'firstCandidateMatch'] as const) {
    if (key in expected && !pnBearing) {
      fail(GENERATION_FILE, `${where}.expected.${key}`, '该字段需要 firstPartNumber 或非空 candidatesExactly 提供目标料号')
    }
  }
  for (const key of ['rejectedCodes', 'firstRejectedCode'] as const) {
    if (key in expected && expected.candidatesEmpty !== true) {
      fail(GENERATION_FILE, `${where}.expected`, 'rejectedCodes/firstRejectedCode 必须与 candidatesEmpty=true 同时出现')
    }
  }
  if (expected.candidatesEmpty === true) {
    for (const key of ['firstPartNumber', 'firstCandidateMatch', 'resistanceCode', 'parseOk', 'parsedResistance', 'parsedResistancePrecision'] as const) {
      if (key in expected) {
        fail(GENERATION_FILE, `${where}.expected.${key}`, 'candidatesEmpty=true 时该字段不会被执行，必须移除')
      }
    }
    if (Array.isArray(expected.candidatesExactly) && expected.candidatesExactly.length > 0) {
      fail(GENERATION_FILE, `${where}.expected.candidatesExactly`, 'candidatesEmpty=true 时不得声明非空 candidatesExactly')
    }
  }
  if (
    'candidatesExactly' in expected &&
    Array.isArray(expected.candidatesExactly) &&
    expected.candidatesExactly.length === 0 &&
    expected.candidatesEmpty !== true
  ) {
    fail(GENERATION_FILE, `${where}.expected.candidatesExactly`, '空 candidatesExactly 必须与 candidatesEmpty=true 同时出现')
  }
  return {
    caseId: registerCaseId(seenGenerationIds, item.caseId, GENERATION_FILE, `${where}.caseId`),
    source: expectNonEmptyString(item.source, GENERATION_FILE, `${where}.source`),
    note: expectNonEmptyString(item.note, GENERATION_FILE, `${where}.note`),
    consumer: consumer as GenerationCase['consumer'],
    series,
    input,
    expected: expected as unknown as GenerationCase['expected']
  }
})
