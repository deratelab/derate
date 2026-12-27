import { expect, it } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import * as fixtures from './editable-fixtures'
import {
  EDITABLE_POOL_CONSUMERS,
  assertEditablePoolCase,
  collectAllPoolDecisions,
  editablePoolCasesFor
} from './pool-fixture-runner'

it('所有公开的可编辑案例、上下文与嵌套预期均为只读输入', () => {
  function check(value: unknown, path: string): void {
    if (value === null || typeof value !== 'object') return
    if (!Object.isFrozen(value)) throw new Error('可变共享输入：' + path)
    for (const [key, child] of Object.entries(value)) check(child, path + '.' + key)
  }
  for (const [key, value] of Object.entries(fixtures)) check(value, key)
  expect(fixtures.parserCorrectnessCases).toBe(fixtures.parserCorrectness)
})

it('事实集的变异副本各自拥有关键词与规格，不污染原始输入', () => {
  const original = fixtures.factSets.matchRecommendation[0]
  const a = structuredClone(original)
  const b = structuredClone(original)
  a.keywords.push('isolated-keyword')
  a.specs.isolationProbe = 'changed'
  expect(b).toEqual(original)
  expect(b.keywords).not.toContain('isolated-keyword')
  expect(b.specs).not.toHaveProperty('isolationProbe')
  expect(() => original.keywords.push('forbidden')).toThrow(TypeError)
})

it('可编辑候选池夹具按 consumer 完整对账，每个 caseId 恰好分配一次且不遗漏新增分片', () => {
  const seenCaseIds: string[] = []
  const byConsumer = new Map<string, string[]>()

  for (const consumer of EDITABLE_POOL_CONSUMERS) {
    const ids = editablePoolCasesFor(consumer).map((item) => item.caseId)
    byConsumer.set(consumer, ids)
    seenCaseIds.push(...ids)
  }

  expect(new Set(seenCaseIds).size).toBe(seenCaseIds.length)
  expect([...seenCaseIds].sort()).toEqual(fixtures.poolCases.map((item) => item.caseId).sort())
  expect(byConsumer.get('match-recommendation')).toEqual(
    expect.arrayContaining(['pool-series-ag-conflict'])
  )
  expect(byConsumer.get('search-semantics')).toEqual(
    expect.arrayContaining([
      'pool-resistor-10k-0603-tolerance',
      'pool-resistor-unsupported-tolerance',
      'pool-resistor-missing-core',
      'pool-same-pn-different-manufacturers',
      'pool-exact-pn-cross-category'
    ])
  )
})

it('共享候选池运行器的全池断言读取全部页（超过前 100 条），不会漏检尾页违例', () => {
  const entries: PartDatabaseEntry[] = Array.from({ length: 125 }, (_, index) => ({
    partNumber: `RS-10K-0603-${String(index).padStart(3, '0')}`,
    manufacturer: 'Yageo (国巨)',
    category: 'resistor',
    series: '',
    description: index === 120 ? '10kΩ 0603 ±5% 1/10W' : '10kΩ 0603 ±1% 1/10W',
    keywords: [],
    specs: {
      resistance: '10kΩ',
      size: '0603',
      tolerance: index === 120 ? '±5%' : '±1%',
      power: '1/10W'
    }
  }))

  const facts = bundledBusinessFacts(entries, {
    module: 'editable-fixtures-full-pool-range',
    sha256: 'D'.repeat(64)
  })
  const pool = evaluateBusinessPool({
    request: {
      category: 'resistor',
      coreValue: 10000,
      package: '0603',
      textTokens: [],
      capability: { tolerance: '±1%' }
    },
    mode: 'spec',
    facts,
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    enumerationComplete: true
  })

  expect(pool.availableCount).toBe(125)
  const allDecisions = collectAllPoolDecisions(pool)
  expect(allDecisions).toHaveLength(125)
  expect(allDecisions.findIndex((d) => d.fact.entry.partNumber === 'RS-10K-0603-120')).toBeGreaterThanOrEqual(100)

  const syntheticCase = {
    caseId: 'synthetic-tail-page-violation',
    source: 'tests/part-number/support/editable-fixtures.spec.ts',
    note: '验证超过前 100 条之后的尾页违例会被全池断言检出',
    consumer: 'search-semantics' as const,
    factSet: 'synthetic',
    request: {
      category: 'resistor',
      coreValue: 10000,
      package: '0603',
      textTokens: [],
      capability: { tolerance: '±1%' }
    },
    sourceFile: 'synthetic/pool-range.json'
  }

  expect(() =>
    assertEditablePoolCase(
      {
        ...syntheticCase,
        expected: { absentPartNumbers: ['RS-10K-0603-120'] }
      },
      { sha256: 'D'.repeat(64), resolveEntries: () => entries }
    )
  ).toThrow(/unexpectedCandidate=RS-10K-0603-120/)

  expect(() =>
    assertEditablePoolCase(
      {
        ...syntheticCase,
        expected: { allDispositions: 'compatible' }
      },
      { sha256: 'D'.repeat(64), resolveEntries: () => entries }
    )
  ).toThrow(/field=allDispositions/)
})
