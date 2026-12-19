/**
 * Owner 可编辑测试数据：固定形状与最小结构校验。
 *
 * 边界（`docs/architecture.md#testing-contract`）：
 * - 只校验 fixture 外壳（文件/数组/必填字段/未知字段/重复身份/空数组），不校验业务输入；
 *   故意脏的业务值（boolean/数组/null/非法字符串）必须原样传给真实 SUT。
 * - 不生成 expected、不复制生产判定、不提供通用 path/operator DSL。
 * - JSON 无法表达的 NaN/Infinity/undefined/函数/RegExp 仍留在 TS 测试中。
 *
 * 分片（见 tests/fixtures/part-number/editable/README.md）：
 * - 阶段由固定目录决定（input/<stage>、matching/<stage>），目录下递归收集全部 JSON，
 *   按相对路径排序后合并为原有数组；品类目录只便于人维护，不参与业务输入。
 * - 只创建有案例的分片；阶段聚合为空、阶段外 JSON、未知阶段目录、空分片、
 *   跨分片重复身份、失效 factSet 引用都会直接失败，不静默跳过。
 * - 每个案例附加 `sourceFile`（实际分片路径）仅供失败定位；历史 `source` 原样保留。
 */
import { freezeInput } from './readonly-input'
import { collectShardItems, CONTEXT_FILES, describe, expectNonEmptyArray, fail, readFixture } from './editable-source'

type Json = Record<string, unknown>

function asObject(value: unknown, file: string, where: string): Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(file, where, `必须为对象，实际为 ${describe(value)}`)
  }
  return value as Json
}

function expectExactKeys(
  object: Json,
  allowed: readonly string[],
  required: readonly string[],
  file: string,
  where: string
): void {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      fail(file, where, `未知字段 "${key}"（允许：${allowed.join(', ')}）`)
    }
  }
  for (const key of required) {
    if (!(key in object)) fail(file, where, `缺少必填字段 "${key}"`)
  }
}

function expectNonEmptyString(value: unknown, file: string, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(file, where, `必须为非空字符串，实际为 ${describe(value)}`)
  }
  return value
}

/** 允许显式空串（受控条目的 series/description 等字段，空值合法）。 */
function expectString(value: unknown, file: string, where: string): string {
  if (typeof value !== 'string') fail(file, where, `必须为字符串，实际为 ${describe(value)}`)
  return value
}

function expectStringArray(value: unknown, file: string, where: string, allowEmpty = false): string[] {
  if (!Array.isArray(value)) fail(file, where, `必须为字符串数组，实际为 ${describe(value)}`)
  if (!allowEmpty && value.length === 0) fail(file, where, '数组不得为空')
  for (const item of value) {
    if (typeof item !== 'string') fail(file, where, `数组项必须为字符串，实际为 ${describe(item)}`)
  }
  return value as string[]
}

function registerCaseId(seen: Set<string>, value: unknown, file: string, where: string): string {
  const caseId = expectNonEmptyString(value, file, where)
  if (seen.has(caseId)) fail(file, where, `重复身份 caseId="${caseId}"（跨分片/跨阶段同样拒绝）`)
  seen.add(caseId)
  return caseId
}

function assertNumber(value: unknown, file: string, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(file, where, `必须为有限数字，实际为 ${describe(value)}`)
  }
  return value
}

// ── 阶段数组 ────────────────────────────────────────────────────────────────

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
/** input 与 matching 共用同一分片 caseId namespace；parser slug、pn-parse、generation 各自独立。 */
const seenShardCaseIds = new Set<string>()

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

function validateCoreValueApproximation(value: unknown, file: string, where: string): void {
  const approximation = asObject(value, file, where)
  expectExactKeys(approximation, ['value', 'precision'], ['value', 'precision'], file, where)
  const expectedValue = assertNumber(approximation.value, file, `${where}.value`)
  if (!Number.isFinite(expectedValue)) fail(file, `${where}.value`, '必须为有限数值')
  const precision = assertNumber(approximation.precision, file, `${where}.precision`)
  if (!Number.isInteger(precision) || precision < 1 || precision > 15) {
    fail(file, `${where}.precision`, '必须为 1..15 的整数')
  }
}

function expectCategory(value: unknown, file: string, where: string): 'resistor' | 'mlcc' | 'inductor' {
  const category = expectNonEmptyString(value, file, where)
  if (!['resistor', 'mlcc', 'inductor'].includes(category)) {
    fail(file, where, `未知品类 "${category}"`)
  }
  return category as 'resistor' | 'mlcc' | 'inductor'
}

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

function validateRequestShape(file: string, request: Json, where: string): void {
  expectExactKeys(
    request,
    [
      'category',
      'coreValue',
      'coreValueBranches',
      'package',
      'series',
      'dielectric',
      'textTokens',
      'capability',
      'exactPartNumber'
    ],
    [],
    file,
    where
  )
  if ('capability' in request) {
    const capability = asObject(request.capability, file, `${where}.capability`)
    expectExactKeys(
      capability,
      ['tolerance', 'power', 'voltage', 'current', 'temperature', 'tcr', 'dcrLimit'],
      [],
      file,
      `${where}.capability`
    )
    if ('current' in capability) {
      const current = asObject(capability.current, file, `${where}.capability.current`)
      expectExactKeys(current, ['effective', 'rated', 'saturation', 'rms'], [], file, `${where}.capability.current`)
    }
    if ('temperature' in capability) {
      const temperature = asObject(capability.temperature, file, `${where}.capability.temperature`)
      expectExactKeys(temperature, ['point', 'min', 'max'], [], file, `${where}.capability.temperature`)
    }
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

// ── pn-parse.json ───────────────────────────────────────────────────────────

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

// ── generation.json ─────────────────────────────────────────────────────────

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

// ── context/fact-sets.json + context/representative-pns.json ────────────────

export interface ControlledEntry {
  partNumber: string
  manufacturer: string
  category: 'resistor' | 'mlcc' | 'inductor'
  series: string
  description: string
  keywords: string[]
  specs: Record<string, string>
}

const FACT_SETS_FILE = CONTEXT_FILES.factSets
const factSetsRoot = asObject(readFixture(CONTEXT_FILES.factSets), FACT_SETS_FILE, '(root)')
expectExactKeys(factSetsRoot, ['factSets'], ['factSets'], FACT_SETS_FILE, '(root)')
const factSetsObject = asObject(factSetsRoot.factSets, FACT_SETS_FILE, 'factSets')
if (Object.keys(factSetsObject).length === 0) fail(FACT_SETS_FILE, 'factSets', '至少需要一个事实集')

export const factSets: Readonly<Record<string, readonly ControlledEntry[]>> = Object.fromEntries(
  Object.entries(factSetsObject).map(([setName, value]) => {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(setName)) {
      fail(FACT_SETS_FILE, `factSets.${setName}`, '事实集名称必须为字母开头的驼峰标识')
    }
    const entries = expectNonEmptyArray(value, FACT_SETS_FILE, `factSets.${setName}`).map((raw, index) => {
      const where = `factSets.${setName}[${index}]`
      const item = asObject(raw, FACT_SETS_FILE, where)
      expectExactKeys(
        item,
        ['partNumber', 'manufacturer', 'category', 'series', 'description', 'keywords', 'specs'],
        ['partNumber', 'manufacturer', 'category', 'specs'],
        FACT_SETS_FILE,
        where
      )
      const category = expectNonEmptyString(item.category, FACT_SETS_FILE, `${where}.category`)
      if (!['resistor', 'mlcc', 'inductor'].includes(category)) {
        fail(FACT_SETS_FILE, `${where}.category`, `未知品类 "${category}"`)
      }
      const specs = asObject(item.specs, FACT_SETS_FILE, `${where}.specs`)
      for (const [name, specValue] of Object.entries(specs)) {
        if (typeof specValue !== 'string') {
          fail(FACT_SETS_FILE, `${where}.specs.${name}`, '必须为字符串')
        }
      }
      const partNumber = expectNonEmptyString(item.partNumber, FACT_SETS_FILE, `${where}.partNumber`)
      return {
        partNumber,
        manufacturer: expectNonEmptyString(item.manufacturer, FACT_SETS_FILE, `${where}.manufacturer`),
        category: category as ControlledEntry['category'],
        series: 'series' in item ? expectString(item.series, FACT_SETS_FILE, `${where}.series`) : '',
        description: 'description' in item ? expectString(item.description, FACT_SETS_FILE, `${where}.description`) : partNumber,
        keywords: 'keywords' in item ? expectStringArray(item.keywords, FACT_SETS_FILE, `${where}.keywords`, true) : [],
        specs: specs as Record<string, string>
      }
    })
    return [setName, entries]
  })
)

const REPRESENTATIVE_FILE = CONTEXT_FILES.representativePns
const representativeRoot = asObject(
  readFixture(CONTEXT_FILES.representativePns),
  REPRESENTATIVE_FILE,
  '(root)'
)
expectExactKeys(representativeRoot, ['representativePns'], ['representativePns'], REPRESENTATIVE_FILE, '(root)')
const representativeObject = asObject(representativeRoot.representativePns, REPRESENTATIVE_FILE, 'representativePns')
expectExactKeys(representativeObject, ['R3', 'L3', 'L3B', 'M3'], ['R3', 'L3', 'L3B', 'M3'], REPRESENTATIVE_FILE, 'representativePns')
export const representativePns: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(representativeObject).map(
    ([key, value]) => [key, expectNonEmptyString(value, REPRESENTATIVE_FILE, `representativePns.${key}`)]
  )
)

// ── matching/pool、matching/engine ──────────────────────────────────────────

export interface CandidatePoolCase {
  caseId: string
  source: string
  note: string
  consumer: 'search-semantics' | 'match-recommendation'
  factSet: string
  request: Json
  expected: {
    missingCore?: boolean
    totalCount?: number | null
    complete?: boolean
    candidates?: Json[]
    absentPartNumbers?: string[]
    allDispositions?: 'compatible' | 'reference'
    allAutomaticApplication?: boolean
  }
  sourceFile: string
}

export interface EngineViewExpectation {
  request?: Json | null
  blocked?: boolean
  complete?: boolean
  totalCount?: number | null
  availableCount?: number
  opaqueCount?: number
  evaluatedCount?: number
  diagnostics?: Json[]
  inputEvidence?: Json
}

export interface EngineDecisionExpectation {
  partNumber: string
  source: string
  compatible: boolean
  disposition: string
  automaticApplication: boolean
  manufacturer?: string
  relevance?: 'strong' | 'partial'
  category?: 'resistor' | 'mlcc' | 'inductor'
  eligibleForVerifiedSelection?: boolean
  entrySpecs?: Record<string, string>
  capabilityReasons?: Json[]
  fieldSources?: Record<string, string>
  assumptions?: string[]
}

export interface EngineOrderSelector {
  partNumber: string
  manufacturer?: string
  source?: string
  category?: 'resistor' | 'mlcc' | 'inductor'
  identity?: string
}

export interface EngineRuleEvidenceExpectation {
  status?: 'matched' | 'ambiguous' | 'unknown' | 'rejected'
  complete?: boolean
  ruleId?: string
  patternIndex?: number
  parametersContaining?: Json[]
  skuVerified?: boolean
}

export interface CandidateEngineCase {
  caseId: string
  source: string
  note: string
  consumer: 'search-semantics'
  input: Json
  factSet: string | 'none'
  expected: {
    blocked?: boolean
    generatedPartNumbersContaining?: string[]
    generatedAllAutomaticApplication?: boolean
    decisions?: EngineDecisionExpectation[]
    absentPartNumbers?: string[]
    view?: EngineViewExpectation
    requestCoreValue?: CoreValueApproximation
    normalizedTokens?: string[]
    diagnosticsContaining?: Json[]
    ruleEvidenceContaining?: EngineRuleEvidenceExpectation[]
    order?: EngineOrderSelector[]
    expectedError?: string
  }
  sourceFile: string
}

function validateCandidateExpectation(value: unknown, file: string, where: string, allowed: readonly string[]): void {
  const candidate = asObject(value, file, where)
  expectExactKeys(
    candidate,
    allowed,
    ['partNumber', 'source', 'compatible', 'disposition', 'automaticApplication'],
    file,
    where
  )
  expectNonEmptyString(candidate.partNumber, file, `${where}.partNumber`)
  expectNonEmptyString(candidate.source, file, `${where}.source`)
  expectNonEmptyString(candidate.disposition, file, `${where}.disposition`)
  for (const key of ['compatible', 'automaticApplication'] as const) {
    if (typeof candidate[key] !== 'boolean') fail(file, `${where}.${key}`, '必须为 boolean')
  }
  if ('manufacturer' in candidate) expectNonEmptyString(candidate.manufacturer, file, `${where}.manufacturer`)
  if ('relevance' in candidate) {
    const relevance = expectNonEmptyString(candidate.relevance, file, `${where}.relevance`)
    if (!['strong', 'partial'].includes(relevance)) fail(file, `${where}.relevance`, `未知相关度 "${relevance}"`)
  }
  if ('referenceFields' in candidate) {
    expectStringArray(candidate.referenceFields, file, `${where}.referenceFields`, true)
  }
}

export const poolCases: readonly CandidatePoolCase[] = collectShardItems(
  'matching/pool',
  (raw, file, index): CandidatePoolCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'consumer', 'factSet', 'request', 'expected'],
      ['caseId', 'source', 'note', 'consumer', 'factSet', 'request', 'expected'],
      file,
      where
    )
    const consumer = expectNonEmptyString(item.consumer, file, `${where}.consumer`)
    if (!['search-semantics', 'match-recommendation'].includes(consumer)) {
      fail(file, `${where}.consumer`, `未知执行入口 "${consumer}"`)
    }
    const factSet = expectNonEmptyString(item.factSet, file, `${where}.factSet`)
    if (!factSets[factSet]) fail(file, `${where}.factSet`, `未知事实集 "${factSet}"（不静默回退空库）`)
    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      ['missingCore', 'totalCount', 'complete', 'candidates', 'absentPartNumbers', 'allDispositions', 'allAutomaticApplication'],
      [],
      file,
      `${where}.expected`
    )
    if (Object.keys(expected).length === 0) fail(file, `${where}.expected`, '至少需要一个断言字段')
    if ('candidates' in expected) {
      const list = expectNonEmptyArray(expected.candidates, file, `${where}.expected.candidates`)
      list.forEach((value, valueIndex) =>
        validateCandidateExpectation(
          value,
          file,
          `${where}.expected.candidates[${valueIndex}]`,
          ['partNumber', 'manufacturer', 'source', 'compatible', 'disposition', 'automaticApplication', 'referenceFields']
        )
      )
    }
    if ('absentPartNumbers' in expected) expectStringArray(expected.absentPartNumbers, file, `${where}.expected.absentPartNumbers`)
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      source: expectNonEmptyString(item.source, file, `${where}.source`),
      note: expectNonEmptyString(item.note, file, `${where}.note`),
      consumer: consumer as CandidatePoolCase['consumer'],
      factSet,
      request: asObject(item.request, file, `${where}.request`),
      expected: expected as unknown as CandidatePoolCase['expected'],
      sourceFile: file
    }
  }
)

export const engineCases: readonly CandidateEngineCase[] = collectShardItems(
  'matching/engine',
  (raw, file, index): CandidateEngineCase => {
    const where = `[${index}]`
    const item = asObject(raw, file, where)
    expectExactKeys(
      item,
      ['caseId', 'source', 'note', 'consumer', 'input', 'factSet', 'expected'],
      ['caseId', 'source', 'note', 'consumer', 'input', 'factSet', 'expected'],
      file,
      where
    )
    const consumer = expectNonEmptyString(item.consumer, file, `${where}.consumer`)
    if (consumer !== 'search-semantics') {
      fail(
        file,
        `${where}.consumer`,
        `engineCases 当前仅接线 search-semantics，未接线入口 "${consumer}" 不得新增（否则新增行会全跳过）`
      )
    }
    const factSet = expectNonEmptyString(item.factSet, file, `${where}.factSet`)
    if (factSet !== 'none' && !factSets[factSet]) {
      fail(file, `${where}.factSet`, `未知事实集 "${factSet}"（不静默回退空库）`)
    }
    const input = asObject(item.input, file, `${where}.input`)
    const inputKind = expectNonEmptyString(input.kind, file, `${where}.input.kind`)
    if (!['parse', 'manual', 'form', 'text', 'smart', 'bom'].includes(inputKind)) {
      fail(file, `${where}.input.kind`, `未知 BusinessInput kind "${inputKind}"（不新增生产 kind）`)
    }
    if (inputKind === 'text' || inputKind === 'smart') {
      // 空白/空串原样到达 SUT（Engine 自行判定 blocked 与检索 tokens）。
      expectString(input.text, file, `${where}.input.text`)
      if ('category' in input) expectCategory(input.category, file, `${where}.input.category`)
    } else if (inputKind === 'form') {
      const formInput = asObject(input.input, file, `${where}.input.input`)
      expectExactKeys(formInput, ['category', 'fields'], ['category', 'fields'], file, `${where}.input.input`)
      expectCategory(formInput.category, file, `${where}.input.input.category`)
      asObject(formInput.fields, file, `${where}.input.input.fields`)
    } else if (inputKind === 'parse') {
      expectNonEmptyString(input.partNumber, file, `${where}.input.partNumber`)
      if ('category' in input) expectCategory(input.category, file, `${where}.input.category`)
    } else if (inputKind === 'manual') {
      expectNonEmptyString(input.partNumber, file, `${where}.input.partNumber`)
      expectNonEmptyString(input.manufacturer, file, `${where}.input.manufacturer`)
      expectCategory(input.category, file, `${where}.input.category`)
    } else {
      asObject(input.input, file, `${where}.input.input`)
    }
    const expected = asObject(item.expected, file, `${where}.expected`)
    expectExactKeys(
      expected,
      [
        'blocked',
        'generatedPartNumbersContaining',
        'generatedAllAutomaticApplication',
        'decisions',
        'absentPartNumbers',
        'view',
        'requestCoreValue',
        'normalizedTokens',
        'diagnosticsContaining',
        'ruleEvidenceContaining',
        'order',
        'expectedError'
      ],
      [],
      file,
      `${where}.expected`
    )
    if (Object.keys(expected).length === 0) fail(file, `${where}.expected`, '至少需要一个断言字段')
    if ('expectedError' in expected) {
      if (Object.keys(expected).length !== 1) {
        fail(file, `${where}.expected`, 'expectedError 与正常 expected 互斥')
      }
      expectNonEmptyString(expected.expectedError, file, `${where}.expected.expectedError`)
    }
    if ('requestCoreValue' in expected) {
      validateCoreValueApproximation(expected.requestCoreValue, file, `${where}.expected.requestCoreValue`)
      const viewExpected = 'view' in expected ? asObject(expected.view, file, `${where}.expected.view`) : null
      if (viewExpected && viewExpected.request === null) {
        fail(file, `${where}.expected.requestCoreValue`, 'view.request=null 时该字段不会被执行，必须移除')
      }
    }
    if ('view' in expected) validateEngineView(file, expected.view, `${where}.expected.view`)
    if ('normalizedTokens' in expected) {
      if (inputKind !== 'text' && inputKind !== 'smart') {
        fail(file, `${where}.expected.normalizedTokens`, '仅适用于 text/smart 输入')
      }
      expectStringArray(expected.normalizedTokens, file, `${where}.expected.normalizedTokens`, true)
    }
    if ('diagnosticsContaining' in expected) {
      const list = expectNonEmptyArray(expected.diagnosticsContaining, file, `${where}.expected.diagnosticsContaining`)
      list.forEach((entry, entryIndex) => asObject(entry, file, `${where}.expected.diagnosticsContaining[${entryIndex}]`))
    }
    if ('ruleEvidenceContaining' in expected) {
      const list = expectNonEmptyArray(expected.ruleEvidenceContaining, file, `${where}.expected.ruleEvidenceContaining`)
      list.forEach((entry, entryIndex) =>
        validateRuleEvidenceExpectation(entry, file, `${where}.expected.ruleEvidenceContaining[${entryIndex}]`)
      )
    }
    if ('order' in expected) {
      const list = expectNonEmptyArray(expected.order, file, `${where}.expected.order`)
      list.forEach((entry, entryIndex) => validateOrderSelector(entry, file, `${where}.expected.order[${entryIndex}]`))
    }
    if ('decisions' in expected) {
      const list = expectNonEmptyArray(expected.decisions, file, `${where}.expected.decisions`)
      list.forEach((value, valueIndex) => {
        const decisionWhere = `${where}.expected.decisions[${valueIndex}]`
        validateCandidateExpectation(
          value,
          file,
          decisionWhere,
          [
            'partNumber',
            'manufacturer',
            'source',
            'compatible',
            'disposition',
            'automaticApplication',
            'relevance',
            'category',
            'eligibleForVerifiedSelection',
            'entrySpecs',
            'capabilityReasons',
            'fieldSources',
            'assumptions'
          ]
        )
        const decision = asObject(value, file, decisionWhere)
        if ('category' in decision) expectCategory(decision.category, file, `${decisionWhere}.category`)
        if ('eligibleForVerifiedSelection' in decision && typeof decision.eligibleForVerifiedSelection !== 'boolean') {
          fail(file, `${decisionWhere}.eligibleForVerifiedSelection`, '必须为 boolean')
        }
        if ('entrySpecs' in decision) {
          const specs = asObject(decision.entrySpecs, file, `${decisionWhere}.entrySpecs`)
          for (const [name, specValue] of Object.entries(specs)) {
            if (typeof specValue !== 'string') {
              fail(file, `${decisionWhere}.entrySpecs.${name}`, '必须为字符串')
            }
          }
        }
        if ('capabilityReasons' in decision) {
          const reasons = expectNonEmptyArray(decision.capabilityReasons, file, `${decisionWhere}.capabilityReasons`)
          reasons.forEach((reason, reasonIndex) => {
            const reasonWhere = `${decisionWhere}.capabilityReasons[${reasonIndex}]`
            const entry = asObject(reason, file, reasonWhere)
            expectExactKeys(entry, ['field', 'actual', 'required', 'text', 'code'], ['field'], file, reasonWhere)
            expectNonEmptyString(entry.field, file, `${reasonWhere}.field`)
            for (const key of ['actual', 'required', 'text', 'code'] as const) {
              if (key in entry) expectString(entry[key], file, `${reasonWhere}.${key}`)
            }
          })
        }
        for (const key of ['fieldSources', 'assumptions'] as const) {
          if (!(key in decision)) continue
          if (decision.source !== 'rule-generated') {
            fail(file, `${decisionWhere}.${key}`, '生成证据字段仅适用于 source=rule-generated 的候选')
          }
          if (key === 'fieldSources') {
            const sources = asObject(decision.fieldSources, file, `${decisionWhere}.fieldSources`)
            for (const [field, source] of Object.entries(sources)) {
              if (typeof source !== 'string') {
                fail(file, `${decisionWhere}.fieldSources.${field}`, '必须为字符串')
              }
            }
          } else {
            expectStringArray(decision.assumptions, file, `${decisionWhere}.assumptions`)
          }
        }
      })
    }
    if ('generatedPartNumbersContaining' in expected) {
      expectStringArray(expected.generatedPartNumbersContaining, file, `${where}.expected.generatedPartNumbersContaining`)
    }
    if ('absentPartNumbers' in expected) expectStringArray(expected.absentPartNumbers, file, `${where}.expected.absentPartNumbers`)
    return {
      caseId: registerCaseId(seenShardCaseIds, item.caseId, file, `${where}.caseId`),
      source: expectNonEmptyString(item.source, file, `${where}.source`),
      note: expectNonEmptyString(item.note, file, `${where}.note`),
      consumer: consumer as CandidateEngineCase['consumer'],
      input,
      factSet,
      expected: expected as unknown as CandidateEngineCase['expected'],
      sourceFile: file
    }
  }
)

function validateEngineView(file: string, value: unknown, where: string): void {
  const view = asObject(value, file, where)
  expectExactKeys(
    view,
    ['request', 'blocked', 'complete', 'totalCount', 'availableCount', 'opaqueCount', 'evaluatedCount', 'diagnostics', 'inputEvidence'],
    [],
    file,
    where
  )
  if (Object.keys(view).length === 0) fail(file, where, 'view 至少需要一个断言字段')
  if ('request' in view && view.request !== null) {
    validateRequestShape(file, asObject(view.request, file, `${where}.request`), `${where}.request`)
  }
  for (const key of ['blocked', 'complete'] as const) {
    if (key in view && typeof view[key] !== 'boolean') fail(file, `${where}.${key}`, '必须为 boolean')
  }
  if ('totalCount' in view && view.totalCount !== null) {
    const totalCount = assertNumber(view.totalCount, file, `${where}.totalCount`)
    if (!Number.isInteger(totalCount) || totalCount < 0) fail(file, `${where}.totalCount`, '必须为非负整数')
  }
  for (const key of ['availableCount', 'opaqueCount', 'evaluatedCount'] as const) {
    if (!(key in view)) continue
    const count = assertNumber(view[key], file, `${where}.${key}`)
    if (!Number.isInteger(count) || count < 0) fail(file, `${where}.${key}`, '必须为非负整数')
  }
  if ('diagnostics' in view) {
    if (!Array.isArray(view.diagnostics)) fail(file, `${where}.diagnostics`, '必须为数组')
    view.diagnostics.forEach((entry, entryIndex) => asObject(entry, file, `${where}.diagnostics[${entryIndex}]`))
  }
  if ('inputEvidence' in view) asObject(view.inputEvidence, file, `${where}.inputEvidence`)
}

function validateRuleEvidenceExpectation(value: unknown, file: string, where: string): void {
  const entry = asObject(value, file, where)
  expectExactKeys(
    entry,
    ['status', 'complete', 'ruleId', 'patternIndex', 'parametersContaining', 'skuVerified'],
    [],
    file,
    where
  )
  if (Object.keys(entry).length === 0) fail(file, where, '至少需要一个断言字段')
  if ('status' in entry) {
    const status = expectNonEmptyString(entry.status, file, `${where}.status`)
    if (!['matched', 'ambiguous', 'unknown', 'rejected'].includes(status)) {
      fail(file, `${where}.status`, `未知状态 "${status}"`)
    }
  }
  if ('complete' in entry && typeof entry.complete !== 'boolean') {
    fail(file, `${where}.complete`, '必须为 boolean')
  }
  if ('ruleId' in entry) expectNonEmptyString(entry.ruleId, file, `${where}.ruleId`)
  if ('patternIndex' in entry) assertNumber(entry.patternIndex, file, `${where}.patternIndex`)
  if ('skuVerified' in entry && typeof entry.skuVerified !== 'boolean') {
    fail(file, `${where}.skuVerified`, '必须为 boolean')
  }
  if ('parametersContaining' in entry) {
    const list = expectNonEmptyArray(entry.parametersContaining, file, `${where}.parametersContaining`)
    list.forEach((parameter, parameterIndex) => {
      const parameterWhere = `${where}.parametersContaining[${parameterIndex}]`
      const item = asObject(parameter, file, parameterWhere)
      expectExactKeys(item, ['name', 'value'], ['name', 'value'], file, parameterWhere)
      expectNonEmptyString(item.name, file, `${parameterWhere}.name`)
      expectString(item.value, file, `${parameterWhere}.value`)
    })
  }
}

function validateOrderSelector(value: unknown, file: string, where: string): void {
  const selector = asObject(value, file, where)
  expectExactKeys(
    selector,
    ['partNumber', 'manufacturer', 'source', 'category', 'identity'],
    ['partNumber'],
    file,
    where
  )
  expectNonEmptyString(selector.partNumber, file, `${where}.partNumber`)
  if ('manufacturer' in selector) expectNonEmptyString(selector.manufacturer, file, `${where}.manufacturer`)
  if ('source' in selector) expectNonEmptyString(selector.source, file, `${where}.source`)
  if ('category' in selector) expectCategory(selector.category, file, `${where}.category`)
  if ('identity' in selector) expectNonEmptyString(selector.identity, file, `${where}.identity`)
}

// ── 跨文件引用校验（模块末尾执行，factSets 已解析） ─────────────────────────

for (const item of textUnderstandCases) {
  const factSet = item.options?.factSet
  if (factSet === undefined || factSet === 'none') continue
  if (!factSets[factSet]) {
    fail(
      item.sourceFile,
      `caseId=${item.caseId}.options.factSet`,
      `未知事实集 "${factSet}"（不静默回退空库）`
    )
  }
}

freezeInput({
  parserCorrectness, textParseCases, textGenerationCases, bomUnderstandCases, textUnderstandCases,
  formCases, pnParamCases, pnBusinessParseCases, pnForcedCategoryCases, generationCases,
  factSets, representativePns, poolCases, engineCases
})
