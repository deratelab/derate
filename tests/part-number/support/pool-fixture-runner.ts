import { expect, it } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import {
  evaluateBusinessPool,
  type BusinessDecision
} from '@/features/materials/part-number/candidate-evaluation'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { poolCases, type CandidatePoolCase } from './editable-fixtures'

export const EDITABLE_POOL_CONSUMERS = ['match-recommendation', 'search-semantics'] as const
export type EditablePoolConsumer = (typeof EDITABLE_POOL_CONSUMERS)[number]
type EvaluatedBusinessPool = ReturnType<typeof evaluateBusinessPool>

const POOL_PAGE_SIZE = 1000

/**
 * 读取候选池全部分页结果，避免全池断言（absentPartNumbers / allDispositions / allAutomaticApplication）
 * 只读取前 100 条而遗漏尾页违例。
 */
export function collectAllPoolDecisions(pool: EvaluatedBusinessPool): BusinessDecision[] {
  const decisions: BusinessDecision[] = []
  for (let offset = 0; offset < pool.availableCount; offset += POOL_PAGE_SIZE) {
    const pageSize = Math.min(POOL_PAGE_SIZE, pool.availableCount - offset)
    decisions.push(...pool.page(offset, pageSize))
  }
  return decisions
}

export interface EditablePoolAssertionOptions {
  readonly sha256: string
  readonly resolveEntries: (factSet: string) => readonly PartDatabaseEntry[]
}

export interface EditablePoolSuiteOptions extends EditablePoolAssertionOptions {
  readonly consumer: EditablePoolConsumer
  readonly cases?: readonly CandidatePoolCase[]
}

export function editablePoolCasesFor(
  consumer: EditablePoolConsumer,
  cases: readonly CandidatePoolCase[] = poolCases
): readonly CandidatePoolCase[] {
  return cases.filter((entry) => entry.consumer === consumer)
}

export function assertEditablePoolCase(
  item: CandidatePoolCase,
  options: EditablePoolAssertionOptions
): void {
  const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | request=${JSON.stringify(item.request)} | expected=${JSON.stringify(item.expected)}`
  const entries = options.resolveEntries(item.factSet)
  const facts = bundledBusinessFacts(entries, {
    module: item.sourceFile,
    sha256: options.sha256
  })
  const requestRecord = item.request as Record<string, unknown>
  const pool = evaluateBusinessPool({
    request: item.request as unknown as Parameters<typeof evaluateBusinessPool>[0]['request'],
    mode: requestRecord.exactPartNumber ? 'identity' : 'spec',
    facts,
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    enumerationComplete: true
  })
  const decisions = collectAllPoolDecisions(pool)
  expect(decisions.length, `${label} | field=readRange`).toBe(pool.availableCount)
  if (pool.complete && pool.totalCount !== null) {
    expect(decisions.length, `${label} | field=completeReadRange`).toBe(pool.totalCount)
  }

  const expected = item.expected
  if (expected.missingCore !== undefined) {
    expect(pool.missingCore, `${label} | field=missingCore`).toBe(expected.missingCore)
  }
  if (expected.complete !== undefined) {
    expect(pool.complete, `${label} | field=complete`).toBe(expected.complete)
  }
  if (expected.totalCount !== undefined) {
    expect(pool.totalCount, `${label} | field=totalCount`).toBe(expected.totalCount)
  }

  for (const candidate of expected.candidates ?? []) {
    const pn = String(candidate.partNumber)
    const expectedManufacturer = candidate.manufacturer === undefined ? undefined : String(candidate.manufacturer)
    const found = decisions.find(
      (decision) =>
        decision.fact.entry.partNumber === pn &&
        (expectedManufacturer === undefined || decision.fact.entry.manufacturer === expectedManufacturer)
    )
    expect(
      found,
      `${label} | missingCandidate=${pn}${expectedManufacturer ? `@${expectedManufacturer}` : ''} | actual=${decisions.map((d) => `${d.fact.entry.partNumber}@${d.fact.entry.manufacturer}`).join(',')}`
    ).toBeDefined()
    if (!found) continue
    if (expectedManufacturer !== undefined) {
      expect(found.fact.entry.manufacturer, `${label} | field=${pn}.manufacturer`).toBe(expectedManufacturer)
    }
    expect(found.fact.source, `${label} | field=${pn}.source`).toBe(
      candidate.source === 'generated' ? 'rule-generated' : 'bundled-unverified'
    )
    expect(found.compatible, `${label} | field=${pn}.compatible`).toBe(candidate.compatible)
    expect(found.compatible ? 'compatible' : 'reference', `${label} | field=${pn}.disposition`).toBe(candidate.disposition)
    expect(found.automaticApplication, `${label} | field=${pn}.automaticApplication`).toBe(candidate.automaticApplication)
    if (candidate.referenceFields !== undefined) {
      expect(
        found.comparison.capabilityReasons.map((reason) => reason.field),
        `${label} | field=${pn}.referenceFields`
      ).toEqual(candidate.referenceFields)
    }
  }

  for (const pn of expected.absentPartNumbers ?? []) {
    expect(
      decisions.some((decision) => decision.fact.entry.partNumber === pn),
      `${label} | unexpectedCandidate=${pn}`
    ).toBe(false)
  }

  if (expected.allDispositions !== undefined) {
    expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
    expect(
      decisions.every((decision) => (decision.compatible ? 'compatible' : 'reference') === expected.allDispositions),
      `${label} | field=allDispositions`
    ).toBe(true)
  }

  if (expected.allAutomaticApplication !== undefined) {
    expect(decisions.length, `${label} | decisions 为空`).toBeGreaterThan(0)
    expect(
      decisions.every((decision) => decision.automaticApplication === expected.allAutomaticApplication),
      `${label} | field=allAutomaticApplication`
    ).toBe(true)
  }
}

export function registerEditablePoolCases(options: EditablePoolSuiteOptions): readonly CandidatePoolCase[] {
  const cases = options.cases ?? editablePoolCasesFor(options.consumer)
  for (const item of cases) {
    it(`pool ${item.caseId} ${item.note}`, () => {
      assertEditablePoolCase(item, options)
    })
  }
  return cases
}
