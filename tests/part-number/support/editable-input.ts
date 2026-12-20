import { collectShardItems, expectNonEmptyArray, fail } from './editable-source'
import { asObject, assertNumber, expectCategory, expectExactKeys, expectNonEmptyString, expectString, expectStringArray, registerCaseId, seenShardCaseIds, validateCoreValueApproximation, validateRequestShape } from './editable-shape'
import type { Json } from './editable-shape'

export type ExpectedSpecFields = {
  package_?: string
  resistance?: number
  tolerance?: string
}

export type ParserCorrectnessExpectation =
  | { kind: 'PARSED_FIELDS'; expected: ExpectedSpecFields }
  | {
      kind: 'EXACT_PN'
      pn: string
      spec: { package_: string; resistance: number; tolerance: string }
    }

export interface ParserCorrectnessCase {
  slug: string
  group: string
  input: string
  expectation: ParserCorrectnessExpectation
  locator: string
  source: string
  note: string
  tags: string[]
  /** 实际分片路径（仅失败定位；历史 `source` 不重绑）。 */
  sourceFile: string
}

export interface TextParseCase {
  caseId: string
  text: string
  expected: { package: string; resistance: number; tolerance: string }
  sourceFile: string
}

export interface TextGenerationCase {
  caseId: string
  text: string
  expected: { partNumber: string; ohmText: string; size: string }
  sourceFile: string
}

export interface BomUnderstandCase {
  caseId: string
  source: string
  note: string
  input: Json
  expected: {
    blocked: boolean
    request?: Json | null
    absentRequestFields?: string[]
    diagnosticsContaining?: Json[]
    fieldOriginsContaining?: Json[]
    unknownColumnsContaining?: string[]
    sourcePns?: string[]
    sourceContext?: string
    ruleEvidenceNonEmpty?: boolean
  }
  sourceFile: string
}

export interface TextUnderstandOptions {
  fixedCategory?: 'resistor' | 'mlcc' | 'inductor'
  factSet?: string
}

export interface CoreValueApproximation {
  /** 人工预期值（不从 SUT 输出回填）。 */
  value: number
  /** 传递给 `toBeCloseTo(value, precision)` 的十进制精度。 */
  precision: number
}

export interface TextUnderstandCase {
  caseId: string
  source: string
  note: string
  input: string
  options?: TextUnderstandOptions
  expected: {
    understanding: Json
    requestCoreValue?: CoreValueApproximation
    normalizedTokens?: string[]
    diagnosticsContaining?: Json[]
    absentRequestFields?: string[]
    absentRequestCapabilityFields?: string[]
    originsAllFromDescription?: boolean
    sourcePnsContaining?: string[]
    ruleEvidenceHashLength?: number
  }
  sourceFile: string
}

export interface FormCase {
  caseId: string
  source: string
  note: string
  input: Json
  expected: {
    source?: Json
    request?: Json | null
    requestCoreValue?: CoreValueApproximation
    absentRequestFields?: string[]
    absentRequestCapabilityFields?: string[]
    requestErrors?: Json[]
    missingCore?: boolean
    poolComplete?: boolean
    decisionsEmpty?: boolean
  }
  sourceFile: string
}

const seenParserSlugs = new Set<string>()
export const parserCorrectness: readonly ParserCorrectnessCase[] = collectShardItems(
  'input/parser-correctness',
  (raw, file, index): ParserCorrectnessCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['slug', 'group', 'input', 'expectation', 'locator', 'source', 'note', 'tags'],
      ['slug', 'group', 'input', 'expectation', 'locator', 'source', 'note', 'tags'],
      file,
      where
    )
    const slug = expectNonEmptyString(item.slug, file, `${where}.slug`)
    if (seenParserSlugs.has(slug)) fail(file, `${where}.slug`, `重复 slug "${slug}"（跨分片同样拒绝）`)
    seenParserSlugs.add(slug)
    const expectation = asObject(item.expectation, file, `${where}.expectation`)
    if (expectation.kind === 'PARSED_FIELDS') {
      expectExactKeys(expectation, ['kind', 'expected'], ['kind', 'expected'], file, `${where}.expectation`)
      const expected = asObject(expectation.expected, file, `${where}.expectation.expected`)
      expectExactKeys(expected, ['package_', 'resistance', 'tolerance'], [], file, `${where}.expectation.expected`)
      if (Object.keys(expected).length === 0) {
        fail(file, `${where}.expectation.expected`, '至少需要一个字段')
      }
      if ('package_' in expected) {
        if (typeof expected.package_ !== 'string') {
          fail(file, `${where}.expectation.expected.package_`, '必须为字符串')
        }
      }
      if ('resistance' in expected) assertNumber(expected.resistance, file, `${where}.expectation.expected.resistance`)
      if ('tolerance' in expected) {
        if (typeof expected.tolerance !== 'string') {
          fail(file, `${where}.expectation.expected.tolerance`, '必须为字符串')
        }
      }
      return {
        slug,
        group: expectNonEmptyString(item.group, file, `${where}.group`),
        input: expectNonEmptyString(item.input, file, `${where}.input`),
        expectation: expectation as unknown as ParserCorrectnessExpectation,
        locator: expectNonEmptyString(item.locator, file, `${where}.locator`),
        source: expectNonEmptyString(item.source, file, `${where}.source`),
        note: expectNonEmptyString(item.note, file, `${where}.note`),
        tags: expectStringArray(item.tags, file, `${where}.tags`),
        sourceFile: file
      }
    }
    if (expectation.kind === 'EXACT_PN') {
      expectExactKeys(expectation, ['kind', 'pn', 'spec'], ['kind', 'pn', 'spec'], file, `${where}.expectation`)
      const spec = asObject(expectation.spec, file, `${where}.expectation.spec`)
      expectExactKeys(
        spec,
        ['package_', 'resistance', 'tolerance'],
        ['package_', 'resistance', 'tolerance'],
        file,
        `${where}.expectation.spec`
      )
      return {
        slug,
        group: expectNonEmptyString(item.group, file, `${where}.group`),
        input: expectNonEmptyString(item.input, file, `${where}.input`),
        expectation: {
          kind: 'EXACT_PN',
          pn: expectNonEmptyString(expectation.pn, file, `${where}.expectation.pn`),
          spec: {
            package_: expectNonEmptyString(spec.package_, file, `${where}.expectation.spec.package_`),
            resistance: assertNumber(spec.resistance, file, `${where}.expectation.spec.resistance`),
            tolerance: expectNonEmptyString(spec.tolerance, file, `${where}.expectation.spec.tolerance`)
          }
        },
        locator: expectNonEmptyString(item.locator, file, `${where}.locator`),
        source: expectNonEmptyString(item.source, file, `${where}.source`),
        note: expectNonEmptyString(item.note, file, `${where}.note`),
        tags: expectStringArray(item.tags, file, `${where}.tags`),
        sourceFile: file
      }
    }
    return fail(file, `${where}.expectation.kind`, `未知期望类型 "${String(expectation.kind)}"`)
  }
)

export const textParseCases: readonly TextParseCase[] = collectShardItems(
  'input/text-parse',
  (raw, file, index): TextParseCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(item, ['caseId', 'text', 'expected'], ['caseId', 'text', 'expected'], file, where)
    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      ['package', 'resistance', 'tolerance'],
      ['package', 'resistance', 'tolerance'],
      file,
      `${where}.expected`
    )
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      text: expectNonEmptyString(item.text, file, `${where}.text`),
      expected: {
        package: expectNonEmptyString(expected.package, file, `${where}.expected.package`),
        resistance: assertNumber(expected.resistance, file, `${where}.expected.resistance`),
        tolerance:
          typeof expected.tolerance === 'string'
            ? expected.tolerance
            : fail(file, `${where}.expected.tolerance`, '必须为字符串')
      },
      sourceFile: file
    }
  }
)

export const textGenerationCases: readonly TextGenerationCase[] = collectShardItems(
  'input/text-generation',
  (raw, file, index): TextGenerationCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(item, ['caseId', 'text', 'expected'], ['caseId', 'text', 'expected'], file, where)
    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      ['partNumber', 'ohmText', 'size'],
      ['partNumber', 'ohmText', 'size'],
      file,
      `${where}.expected`
    )
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      text: expectNonEmptyString(item.text, file, `${where}.text`),
      expected: {
        partNumber: expectNonEmptyString(expected.partNumber, file, `${where}.expected.partNumber`),
        ohmText: expectNonEmptyString(expected.ohmText, file, `${where}.expected.ohmText`),
        size: expectNonEmptyString(expected.size, file, `${where}.expected.size`)
      },
      sourceFile: file
    }
  }
)

function validateBomExpected(value: unknown, file: string, where: string): BomUnderstandCase['expected'] {
  const expected = asObject(value, file, where)
  expectExactKeys(
    expected,
    [
      'blocked',
      'request',
      'absentRequestFields',
      'diagnosticsContaining',
      'fieldOriginsContaining',
      'unknownColumnsContaining',
      'sourcePns',
      'sourceContext',
      'ruleEvidenceNonEmpty'
    ],
    ['blocked'],
    file,
    where
  )
  if (typeof expected.blocked !== 'boolean') fail(file, `${where}.blocked`, '必须为 boolean')
  if ('request' in expected && expected.request !== null) {
    const request = asObject(expected.request, file, `${where}.request`)
    validateRequestShape(file, request, `${where}.request`)
  }
  for (const key of ['diagnosticsContaining', 'fieldOriginsContaining'] as const) {
    if (!(key in expected)) continue
    const list = expectNonEmptyArray(expected[key], file, `${where}.${key}`)
    list.forEach((item, index) => asObject(item, file, `${where}.${key}[${index}]`))
  }
  for (const key of ['absentRequestFields', 'unknownColumnsContaining', 'sourcePns'] as const) {
    if (key in expected) expectStringArray(expected[key], file, `${where}.${key}`)
  }
  if ('sourceContext' in expected) expectNonEmptyString(expected.sourceContext, file, `${where}.sourceContext`)
  if ('ruleEvidenceNonEmpty' in expected && typeof expected.ruleEvidenceNonEmpty !== 'boolean') {
    fail(file, `${where}.ruleEvidenceNonEmpty`, '必须为 boolean')
  }
  return expected as unknown as BomUnderstandCase['expected']
}

export const bomUnderstandCases: readonly BomUnderstandCase[] = collectShardItems(
  'input/bom',
  (raw, file, index): BomUnderstandCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'input', 'expected'],
      ['caseId', 'source', 'note', 'input', 'expected'],
      file,
      where
    )
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      source: expectNonEmptyString(item.source, file, `${where}.source`),
      note: expectNonEmptyString(item.note, file, `${where}.note`),
      input: asObject(item.input, file, `${where}.input`),
      expected: validateBomExpected(item.expected, file, `${where}.expected`),
      sourceFile: file
    }
  }
)

export const textUnderstandCases: readonly TextUnderstandCase[] = collectShardItems(
  'input/text-understanding',
  (raw, file, index): TextUnderstandCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'input', 'options', 'expected'],
      ['caseId', 'source', 'note', 'input', 'expected'],
      file,
      where
    )
    let options: TextUnderstandOptions | undefined
    if ('options' in item) {
      const rawOptions = asObject(item.options, file, `${where}.options`)
      expectExactKeys(rawOptions, ['fixedCategory', 'factSet'], [], file, `${where}.options`)
      if (Object.keys(rawOptions).length === 0) fail(file, `${where}.options`, '不得为空对象（无消费者）')
      options = {}
      if ('fixedCategory' in rawOptions) {
        options.fixedCategory = expectCategory(rawOptions.fixedCategory, file, `${where}.options.fixedCategory`)
      }
      if ('factSet' in rawOptions) {
        options.factSet = expectNonEmptyString(rawOptions.factSet, file, `${where}.options.factSet`)
      }
    }
    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      [
        'understanding',
        'requestCoreValue',
        'normalizedTokens',
        'diagnosticsContaining',
        'absentRequestFields',
        'absentRequestCapabilityFields',
        'originsAllFromDescription',
        'sourcePnsContaining',
        'ruleEvidenceHashLength'
      ],
      ['understanding'],
      file,
      `${where}.expected`
    )
    validateUnderstanding(file, expected.understanding, `${where}.expected.understanding`)
    const understandingExpected = asObject(expected.understanding, file, `${where}.expected.understanding`)
    if (understandingExpected.request === null) {
      for (const key of ['absentRequestFields', 'absentRequestCapabilityFields', 'requestCoreValue'] as const) {
        if (key in expected) {
          fail(file, `${where}.expected.${key}`, 'request=null 时该字段不会被执行，必须移除')
        }
      }
    }
    if ('requestCoreValue' in expected) {
      validateCoreValueApproximation(expected.requestCoreValue, file, `${where}.expected.requestCoreValue`)
    }
    if ('normalizedTokens' in expected) {
      expectStringArray(expected.normalizedTokens, file, `${where}.expected.normalizedTokens`, true)
    }
    if ('diagnosticsContaining' in expected) {
      const list = expectNonEmptyArray(expected.diagnosticsContaining, file, `${where}.expected.diagnosticsContaining`)
      list.forEach((entry, entryIndex) => asObject(entry, file, `${where}.expected.diagnosticsContaining[${entryIndex}]`))
    }
    for (const key of ['absentRequestFields', 'absentRequestCapabilityFields'] as const) {
      if (key in expected) expectStringArray(expected[key], file, `${where}.expected.${key}`)
    }
    if ('originsAllFromDescription' in expected && typeof expected.originsAllFromDescription !== 'boolean') {
      fail(file, `${where}.expected.originsAllFromDescription`, '必须为 boolean')
    }
    if ('sourcePnsContaining' in expected) {
      expectStringArray(expected.sourcePnsContaining, file, `${where}.expected.sourcePnsContaining`)
    }
    if ('ruleEvidenceHashLength' in expected) {
      assertNumber(expected.ruleEvidenceHashLength, file, `${where}.expected.ruleEvidenceHashLength`)
    }
    // 空白/空串是合法输入；loader 不清洗，原样交给 SUT。
    const input = expectString(item.input, file, `${where}.input`)
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      source: expectNonEmptyString(item.source, file, `${where}.source`),
      note: expectNonEmptyString(item.note, file, `${where}.note`),
      input,
      ...(options === undefined ? {} : { options }),
      expected: expected as unknown as TextUnderstandCase['expected'],
      sourceFile: file
    }
  }
)

/**
 * 只允许 SpecUnderstanding 的现有公开字段；未知/拼错字段 fail closed。
 * 数组与对象只校验外壳，元素原样比较（不在此生成 expected）。
 */
function validateUnderstanding(file: string, value: unknown, where: string): void {
  const understanding = asObject(value, file, where)
  expectExactKeys(
    understanding,
    [
      'raw',
      'intent',
      'category',
      'categoryEvidence',
      'request',
      'requestErrors',
      'blocked',
      'blockReason',
      'textTokens',
      'residualTokens',
      'fieldOrigins',
      'diagnostics',
      'sourcePartNumbers',
      'allSourcePartNumbers',
      'unverifiedSourcePns',
      'sourceIdentity',
      'sourceManufacturer',
      'attributes'
    ],
    [],
    file,
    where
  )
  if ('raw' in understanding) expectString(understanding.raw, file, `${where}.raw`)
  if ('intent' in understanding) {
    const intent = expectNonEmptyString(understanding.intent, file, `${where}.intent`)
    if (!['PN_ONLY', 'DESCRIPTION_SPEC', 'KEYWORD_SEARCH'].includes(intent)) {
      fail(file, `${where}.intent`, `未知 intent "${intent}"`)
    }
  }
  if ('category' in understanding && understanding.category !== null) {
    expectCategory(understanding.category, file, `${where}.category`)
  }
  if ('categoryEvidence' in understanding) {
    const evidence = asObject(understanding.categoryEvidence, file, `${where}.categoryEvidence`)
    expectExactKeys(evidence, ['from', 'detail'], [], file, `${where}.categoryEvidence`)
    if ('from' in evidence) {
      const from = expectNonEmptyString(evidence.from, file, `${where}.categoryEvidence.from`)
      if (!['description', 'partNumber', 'fixed', 'none'].includes(from)) {
        fail(file, `${where}.categoryEvidence.from`, `未知来源 "${from}"`)
      }
    }
    if ('detail' in evidence) expectString(evidence.detail, file, `${where}.categoryEvidence.detail`)
  }
  if ('request' in understanding && understanding.request !== null) {
    validateRequestShape(file, asObject(understanding.request, file, `${where}.request`), `${where}.request`)
  }
  if ('blocked' in understanding && typeof understanding.blocked !== 'boolean') {
    fail(file, `${where}.blocked`, '必须为 boolean')
  }
  if ('blockReason' in understanding && understanding.blockReason !== null) {
    expectString(understanding.blockReason, file, `${where}.blockReason`)
  }
  for (const key of ['textTokens', 'residualTokens', 'sourcePartNumbers', 'allSourcePartNumbers'] as const) {
    if (key in understanding) expectStringArray(understanding[key], file, `${where}.${key}`, true)
  }
  for (const key of ['fieldOrigins', 'diagnostics', 'unverifiedSourcePns', 'attributes'] as const) {
    if (!(key in understanding)) continue
    const list = understanding[key]
    if (!Array.isArray(list)) fail(file, `${where}.${key}`, '必须为数组')
    list.forEach((entry, entryIndex) => asObject(entry, file, `${where}.${key}[${entryIndex}]`))
  }
  if ('requestErrors' in understanding) {
    const list = understanding.requestErrors
    if (!Array.isArray(list)) fail(file, `${where}.requestErrors`, '必须为数组')
    list.forEach((entry, entryIndex) => {
      const error = asObject(entry, file, `${where}.requestErrors[${entryIndex}]`)
      expectNonEmptyString(error.code, file, `${where}.requestErrors[${entryIndex}].code`)
    })
  }
  for (const key of ['sourceIdentity', 'sourceManufacturer'] as const) {
    if (!(key in understanding) || understanding[key] === null) continue
    asObject(understanding[key], file, `${where}.${key}`)
  }
}

export const formCases: readonly FormCase[] = collectShardItems(
  'input/form',
  (raw, file, index): FormCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'input', 'expected'],
      ['caseId', 'source', 'note', 'input', 'expected'],
      file,
      where
    )
    const input = asObject(item.input, file, `${where}.input`)
    expectExactKeys(input, ['category', 'fields'], ['category', 'fields'], file, `${where}.input`)
    expectNonEmptyString(input.category, file, `${where}.input.category`)
    asObject(input.fields, file, `${where}.input.fields`)

    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      [
        'source',
        'request',
        'requestCoreValue',
        'absentRequestFields',
        'absentRequestCapabilityFields',
        'requestErrors',
        'missingCore',
        'poolComplete',
        'decisionsEmpty'
      ],
      [],
      file,
      `${where}.expected`
    )
    if ('source' in expected) {
      const source = asObject(expected.source, file, `${where}.expected.source`)
      expectExactKeys(
        source,
        ['kind', 'category', 'fields'],
        ['kind', 'category', 'fields'],
        file,
        `${where}.expected.source`
      )
      if (source.kind !== 'structured-form') {
        fail(file, `${where}.expected.source.kind`, `必须为 "structured-form"，实际为 ${String(source.kind)}`)
      }
      expectNonEmptyString(source.category, file, `${where}.expected.source.category`)
      asObject(source.fields, file, `${where}.expected.source.fields`)
    }
    if ('request' in expected && expected.request !== null) {
      validateRequestShape(file, asObject(expected.request, file, `${where}.expected.request`), `${where}.expected.request`)
    }
    if (expected.request === null && 'absentRequestFields' in expected) {
      fail(file, `${where}.expected.absentRequestFields`, 'request=null 时该字段不会被执行，必须移除')
    }
    if (expected.request === null && 'absentRequestCapabilityFields' in expected) {
      fail(file, `${where}.expected.absentRequestCapabilityFields`, 'request=null 时该字段不会被执行，必须移除')
    }
    if (expected.request === null && 'requestCoreValue' in expected) {
      fail(file, `${where}.expected.requestCoreValue`, 'request=null 时该字段不会被执行，必须移除')
    }
    if ('requestCoreValue' in expected) {
      validateCoreValueApproximation(expected.requestCoreValue, file, `${where}.expected.requestCoreValue`)
    }
    for (const key of ['absentRequestFields', 'absentRequestCapabilityFields'] as const) {
      if (key in expected) expectStringArray(expected[key], file, `${where}.expected.${key}`)
    }
    if ('requestErrors' in expected) {
      if (!Array.isArray(expected.requestErrors)) {
        fail(file, `${where}.expected.requestErrors`, '必须为数组')
      }
      expected.requestErrors.forEach((error, errorIndex) => {
        const entry = asObject(error, file, `${where}.expected.requestErrors[${errorIndex}]`)
        expectExactKeys(entry, ['code', 'field', 'raw'], ['code'], file, `${where}.expected.requestErrors[${errorIndex}]`)
        expectNonEmptyString(entry.code, file, `${where}.expected.requestErrors[${errorIndex}].code`)
      })
    }
    for (const key of ['missingCore', 'poolComplete', 'decisionsEmpty'] as const) {
      if (key in expected && typeof expected[key] !== 'boolean') {
        fail(file, `${where}.expected.${key}`, '必须为 boolean')
      }
    }
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      source: expectNonEmptyString(item.source, file, `${where}.source`),
      note: expectNonEmptyString(item.note, file, `${where}.note`),
      input,
      expected: expected as unknown as FormCase['expected'],
      sourceFile: file
    }
  }
)

export { parserCorrectness as parserCorrectnessCases }
