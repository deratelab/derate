import type { PartDatabaseEntry } from '../../types'
import { parseDcrValue } from '@/shared/units'

// Keep one label when a structured column already identifies the DCR value.
export function dcrFieldAtom(text: string): string {
  return text
    .trim()
    .replace(/^(?:DCR|直流电阻)\s*[:：=]?\s*/i, '')
    .replace(/\s+(m?Ω)$/i, '$1')
}

export function parseDcrField(text: string): number | null {
  const value = parseDcrValue(dcrFieldAtom(text))
  return value > 0 ? value : null
}

/** Shared source diagnostic; a text zero or a missing DCR is not a catalog zero. */
export function inductorDcrWarning(
  entry: PartDatabaseEntry,
  invalidDcr = false
): 'zero-dcr' | 'invalid-dcr' | null {
  if (entry.category !== 'inductor') return null
  const value = entry.catalogInductorFacts?.dcrOhm
  if (
    invalidDcr ||
    (value !== undefined &&
      value !== null &&
      (typeof value !== 'number' || !Number.isFinite(value) || value < 0))
  )
    return 'invalid-dcr'
  return value === 0 ? 'zero-dcr' : null
}
export function readInductorDcr(entry: PartDatabaseEntry): number | null {
  if (entry.catalogInductorFacts !== undefined) {
    const value = entry.catalogInductorFacts.dcrOhm
    return value !== null && Number.isFinite(value) && value >= 0 ? value : null
  }
  if (entry.localCatalog) return null
  if (entry.numeric) return entry.numeric.dcrOhm ?? null
  return parseDcrField(entry.specs.dcr ?? '')
}
