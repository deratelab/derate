import type { CoreValueApproximation } from './editable-input'
import { collectShardItems, expectNonEmptyArray, fail } from './editable-source'
import { asObject, assertNumber, expectCategory, expectExactKeys, expectNonEmptyString, expectString, expectStringArray, registerCaseId, seenShardCaseIds, validateCoreValueApproximation, validateRequestShape } from './editable-shape'
import { factSets } from './editable-context'
import type { Json } from './editable-shape'

export interface CandidatePoolCandidateExpectation {
  partNumber: string
  manufacturer?: string
  source: string
  compatible: boolean
  disposition: string
  automaticApplication: boolean
  referenceFields?: string[]
}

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
    candidates?: CandidatePoolCandidateExpectation[]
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
