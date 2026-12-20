/** Catalog rule comparison types and decimal normalization. */
export interface FieldComparison {
  readonly field: string
  readonly rule: unknown
  readonly fact: unknown
  readonly state: 'matched' | 'conflict' | 'unknown'
}

/** Canonical decimal equality, including the bounded exponents emitted by rule assets. */
export function decimalKey(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 256) return null
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value)
  if (!match) return null
  const exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return null
  let digits = (match[2] + (match[3] ?? '')).replace(/^0+/, '')
  if (!digits) return '0'
  let power = exponent
  while (digits.endsWith('0')) {
    digits = digits.slice(0, -1)
    power += 1
  }
  return `${match[1]}${digits}e${power}`
}
