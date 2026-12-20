import { expect } from 'vitest'
import type { PartDatabaseEntry } from '@/domain/part-number/types'

/** 只共享断言，不从 Catalog 或 parser 推导 expected/SKU。 */
export function expectExactQueryFirst(pns: readonly string[], partNumber: string): void {
  expect(pns.length).toBeGreaterThan(0)
  expect(pns[0]).toBe(partNumber)
}

export function expectUniqueCatalogEntries(
  entries: readonly PartDatabaseEntry[],
  cases: readonly { partNumber: string }[]
): void {
  for (const { partNumber } of cases) {
    const normalized = partNumber.trim().toLowerCase()
    const hits = entries.filter(entry => entry.partNumber.trim().toLowerCase() === normalized)
    expect(hits, `${partNumber} 在 catalog 中出现 ${hits.length} 次`).toHaveLength(1)
  }
}
