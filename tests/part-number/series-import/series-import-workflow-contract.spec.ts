import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { classifyLevel } from '../../../tools/part-number-series-import/workflow/levels'
import { compareParserFields, decideWorkflowStatus, parserComparisonCompleted, runEvaluatorCheck } from '../../../tools/part-number-series-import/workflow/run'
import { discoverOracleCorpora, parseOracleCorpus, runOracleVerification } from '../../../tools/part-number-series-import/workflow/oracle'

// The public workflow contract uses invented identifiers and values, never
// manufacturer files, the private replay repository, or parser-generated expected values.
const BASE = 'ISOLATED_WORKFLOW_BASELINE'
const FICTITIOUS_ORACLE = {
  schemaVersion: 1, oracleId: 'synthetic-workflow', seriesKey: 'synthetic-series',
  provenance: { method: 'AUTHORED_TEST_DATA', reviewer: 'test', note: 'Not a manufacturer record' },
  expectations: [
    { caseId: 'one', partNumber: 'FICTIONAL-ORACLE-A', expectMembership: 'CONFIRMED', fields: { resistance: '370ohm', tolerance: null }, locator: 'invented-row-1' },
    { caseId: 'two', partNumber: 'FICTIONAL-ORACLE-B', expectMembership: 'UNCONFIRMED', fields: {}, locator: 'invented-row-2' }
  ]
}

it('discovers only authored oracle fixture files in deterministic order', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'derate-synthetic-oracle-'))
  try {
    writeFileSync(path.join(dir, 'z.oracle-corpus.json'), JSON.stringify(FICTITIOUS_ORACLE))
    writeFileSync(path.join(dir, 'a.oracle-corpus.json'), JSON.stringify(FICTITIOUS_ORACLE))
    writeFileSync(path.join(dir, 'candidate-corpus.json'), 'not an independent oracle')
    expect(discoverOracleCorpora(dir).map(({ file }) => file)).toEqual(['a.oracle-corpus.json', 'z.oracle-corpus.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('independent in-memory oracle detects membership, field mismatches, and undeclared entries', () => {
  const oracle = parseOracleCorpus(FICTITIOUS_ORACLE)
  const actual = { partNumber: 'FICTIONAL-ORACLE-A', membership: 'CONFIRMED' as const, fields: { resistance: '370ohm' }, evidenceIds: ['synthetic-proof'] }
  expect(runOracleVerification(oracle, [actual], 'synthetic-series').counts).toEqual({ MATCH: 2, MISMATCH: 0, MISSING: 0, UNEXPECTED: 0 })
  const incorrect = runOracleVerification(oracle, [
    { ...actual, fields: { resistance: '990ohm' } },
    { ...actual, partNumber: 'FICTIONAL-ORACLE-C' }
  ], 'synthetic-series')
  expect(incorrect.passed).toBe(false)
  expect(incorrect.counts).toEqual({ MATCH: 1, MISMATCH: 1, MISSING: 0, UNEXPECTED: 1 })
  expect(runOracleVerification(oracle, [], 'synthetic-series').counts.MISSING).toBe(1)
  expect(() => runOracleVerification(oracle, [actual], 'different-series')).toThrow(/seriesKey.*不一致/)
})

it('evaluator records a missing synthetic target without stopping subsequent checks', () => {
  const entries = ['FIRST', 'LAST'].map((suffix) => ({
    partNumber: 'FICTIONAL-EVAL-' + suffix, manufacturer: 'Murata', category: 'inductor' as const,
    series: 'FICTIONAL', description: 'Authored test input', keywords: [],
    specs: { inductance: '3.7μH', tolerance: '±20%', size: '3225 (1210)', dcr: '85mΩ' },
    inProposal: true as const
  }))
  const targets = ['FIRST', 'MISSING', 'LAST'].map((suffix) => ({ partNumber: 'FICTIONAL-EVAL-' + suffix, category: 'inductor' }))
  expect(runEvaluatorCheck(entries, targets)).toEqual({
    checked: 3, matched: 2, misses: ['FICTIONAL-EVAL-MISSING(inductor)'], unavailable: []
  })
})

it('未分类的实现文件不得默认 Level 1', () => {
  const decision = classifyLevel({
    base: BASE,
    changedFiles: ['tools/part-number-series-import/workflow/run.ts'],
  })
  expect(decision.level).toBe(3)
  expect(decision.exitLightweightFlow).toBe(true)
})

it('任意未识别代码文件都不得默认 Level 1（未知代码变更 fail-closed）', () => {
  const decision = classifyLevel({
    base: BASE,
    // 既不在 CORE_PATTERNS 也不在 DATA_PATTERNS 的代码路径
    changedFiles: ['scripts/unofficial-helper.ts'],
  })
  expect(decision.level).toBe(3)
  expect(decision.unclassifiedCodeFiles).toContain('scripts/unofficial-helper.ts')
  expect(decision.coreFiles).not.toContain('scripts/unofficial-helper.ts')
})

it('未分类代码不得因「看起来像数据」而放行：仅 .json 数据面才算数据', () => {
  const decision = classifyLevel({
    base: BASE,
    changedFiles: ['docs/maintenance/evidence/x/tool.py'],
  })
  expect(decision.level).toBe(3)
  expect(decision.unclassifiedCodeFiles).toContain('docs/maintenance/evidence/x/tool.py')
})

it('用户 scope 声明不能降低风险：仅出现在**依赖**里的代码变更仍判 Level 3', () => {
  const decision = classifyLevel({
    base: BASE,
    // 用户只声明数据目录；实现变更只出现在依赖集合里
    changedFiles: ['docs/maintenance/evidence/x/samsung-cl.source-manifest.v1.json'],
    dependencyChangedFiles: ['src/domain/part-number/rules/mlcc/samsung.definitions.ts'],
  })
  expect(decision.level).toBe(3)
  expect(decision.coreFiles).toContain('src/domain/part-number/rules/mlcc/samsung.definitions.ts')
})

it('未变动的依赖不升级：依赖存在但未改动时仍按声明范围判级', () => {
  const decision = classifyLevel({
    base: BASE,
    changedFiles: ['docs/maintenance/evidence/x/samsung-cl.source-manifest.v1.json'],
    dependencyChangedFiles: [],
  })
  expect(decision.level).toBe(1)
})

it('判定函数隔离：来源 BLOCKED 单独即可判定不通过', () => {
  const decision = decideWorkflowStatus({
    exitLightweightFlow: false,
    sourceStatus: 'BLOCKED',
    oraclePassed: true,
    proposalPresent: true,
    evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] }
  })
  expect(decision.status).toBe('FAIL')
  expect(decision.failures.join()).toMatch(/BLOCKED/)
})

it('判定函数隔离：evaluator 未命中单独即可判定不通过', () => {
  const decision = decideWorkflowStatus({
    exitLightweightFlow: false,
    sourceStatus: 'PARTIAL',
    oraclePassed: true,
    proposalPresent: true,
    evaluator: { checked: 5, matched: 0, misses: ['A', 'B'], unavailable: [] }
  })
  expect(decision.status).toBe('FAIL')
  expect(decision.failures.join()).toMatch(/应命中却未命中/)
})

it('判定函数隔离：全部环节完成且无未命中才 PASS；缺 proposal 即不通过', () => {
  const clean = decideWorkflowStatus({
    exitLightweightFlow: false,
    sourceStatus: 'PARTIAL',
    oraclePassed: true,
    proposalPresent: true,
    evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] }
  })
  expect(clean.status).toBe('PASS')
  expect(clean.failures).toEqual([])

  const noProposal = decideWorkflowStatus({
    exitLightweightFlow: false,
    sourceStatus: 'PARTIAL',
    oraclePassed: true,
    proposalPresent: false,
    evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] }
  })
  expect(noProposal.status).toBe('FAIL')
  expect(noProposal.failures.join()).toMatch(/proposal 环节缺失/)
})

it('判定函数隔离：退出轻量流程时一律 BLOCKED（即使各环节正常）', () => {
  const decision = decideWorkflowStatus({
    exitLightweightFlow: true,
    sourceStatus: 'PARTIAL',
    oraclePassed: true,
    proposalPresent: true,
    evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] }
  })
  expect(decision.status).toBe('BLOCKED')
})

it('parser 字段对照规则：无独立 expected 不得登记为完成', () => {
  const parsed = { checked: 4, parsed: 4, unsupported: [], mismatches: [], notApplicable: null }
  expect(parserComparisonCompleted(parsed, false)).toBe(false)
  expect(parserComparisonCompleted(parsed, true)).toBe(true)
  // 执行异常不成立（即便声称有独立 expected）
  expect(parserComparisonCompleted({ ...parsed, notApplicable: 'PARSER_UNAVAILABLE:boom' }, true)).toBe(false)
  expect(parserComparisonCompleted(null, true)).toBe(false)
})

it('checks missing parser fields and unit dimensions', () => {
  const expected = { size: '0603', dielectric: 'X7R', voltage: '50VDC', capacitance: '100nF' }
  const correct = [{ name: '\u5c01\u88c5', value: '0603' }, { name: '\u4ecb\u8d28', value: 'X7R' }, { name: '\u8010\u538b', value: '50V' }, { name: '\u5bb9\u503c', value: '0.1\u03bcF' }]
  expect(compareParserFields('PN', correct, expected)).toEqual([])
  expect(compareParserFields('PN', [], expected)).toHaveLength(4)
  expect(compareParserFields('PN', correct.map((param) => param.name === '\u4ecb\u8d28' ? { ...param, value: 'X5R' } : param), expected)).not.toEqual([])
  expect(compareParserFields('PN', [{ name: '\u5bb9\u503c', value: '100\u03bcF' }], { capacitance: '100nF' })).not.toEqual([])
  expect(compareParserFields('PN', [{ name: '\u5c3a\u5bf8', value: '0603' }], { size: '603' })).not.toEqual([])
})
