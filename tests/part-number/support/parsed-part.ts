import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import type { ParsedPart, PartCategory } from '@/domain/part-number/types'

/** Test adapter for formatter APIs that still accept the shared ParsedPart shape. */
export function parseMaterialPartNumberOrNull(partNumber: string, category?: PartCategory): ParsedPart | null {
  const outcome = parseBusinessPartNumber({ kind: 'parse', partNumber, ...(category ? { category } : {}) })
  if (outcome.status !== 'matched' || !outcome.complete || !outcome.matches.length) return null
  const interpretations = new Set(outcome.matches.map(match => JSON.stringify([
    match.ruleId,
    match.manufacturer,
    match.category,
    match.series,
    match.parameters.map(({ name, value }) => [name, value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  ])))
  if (interpretations.size !== 1) return null
  const match = outcome.matches[0]
  return {
    partNumber: match.partNumber,
    manufacturer: match.manufacturer,
    category: match.category,
    series: match.series,
    params: match.parameters.map(({ name, value, description }) => ({ name, value, description }))
  }
}

export function parseMaterialPartNumber(partNumber: string, category?: PartCategory): ParsedPart {
  const parsed = parseMaterialPartNumberOrNull(partNumber, category)
  if (!parsed) throw new Error(`V2 parser did not uniquely match ${partNumber}`)
  return parsed
}
