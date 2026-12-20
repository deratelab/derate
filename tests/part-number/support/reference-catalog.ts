/** Invented, unverified test rows. No history is consulted by the public test lane. */
import entries from '../../fixtures/part-number/synthetic-catalog/parts.json'
import type { PartDatabaseEntry } from '@/domain/part-number/types'

export const partDatabase: PartDatabaseEntry[] = entries.map((entry) => {
  const { category } = entry
  if (category !== 'resistor' && category !== 'mlcc' && category !== 'inductor') {
    throw new Error('Invalid synthetic catalog category: ' + category)
  }
  const specs = Object.fromEntries(Object.entries(entry.specs).map(([key, value]) => {
    if (typeof value !== 'string') throw new Error('Invalid synthetic catalog spec: ' + key)
    return [key, value] as const
  }))
  return { ...entry, category, specs }
})
