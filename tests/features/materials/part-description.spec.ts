import { describe, expect, it } from 'vitest'
import { partDescription } from '@/features/materials/part-number/part-summary'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import type { PartDatabaseEntry } from '@/domain/part-number'

function entry(overrides: Partial<PartDatabaseEntry> = {}): PartDatabaseEntry {
  return {
    partNumber: 'GR0603F10KT5G00',
    manufacturer: 'GaintOhm (鼎声)',
    category: 'resistor',
    series: 'GR',
    description: '',
    keywords: [],
    specs: {},
    ...overrides
  }
}

describe('part description projection', () => {
  it('prefers the real original text, without changing candidate facts', () => {
    const record = entry({ description: 'Original description', specs: { resistance: '0Ω' } })
    const original = structuredClone(record)
    expect(partDescription(record)).toBe('Original description')
    expect(record).toEqual(original)
  })
  it('preserves a known zero-ohm resistor and skips unknown fields', () => {
    expect(partDescription(entry({ specs: { size: '0603', resistance: '0Ω', power: '?' } }))).toBe(
      '0603 0Ω'
    )
  })
  it('projects only actual category-specific capacitance and inductance facts', () => {
    expect(
      partDescription(
        entry({
          category: 'mlcc',
          specs: { size: '0603', capacitance: '100nF', voltage: '50V', dielectric: 'X7R' }
        })
      )
    ).toBe('0603 100nF 50V X7R')
    expect(
      partDescription(
        entry({ category: 'inductor', specs: { size: '3225', inductance: '10uH', dcr: '240mΩ' } })
      )
    ).toBe('3225 10μH 240mΩ')
  })
  it('uses an unambiguous matching manufacturer rule only as a missing-description fallback', () => {
    expect(partDescription(entry())).toBe('PN: 0603 10kΩ ±1%')
    expect(partDescription(entry({ description: '?' }))).toBe('PN: 0603 10kΩ ±1%')
    expect(partDescription(entry({ description: '   ', partNumber: 'UNKNOWN' }))).toBe('')
    expect(partDescription(entry({ description: '?' }), 'history-only')).toBe('?')
    expect(
      partDescription(entry({ specs: { resistance: '10kΩ', power: '1/10W' } }), 'rule-generated')
    ).toBe('10kΩ')
  })
  it('does not infer from a manufacturer conflict or unknown manual number', () => {
    expect(partDescription(entry({ manufacturer: 'unrelated manufacturer' }))).toBe('')
    expect(partDescription(entry({ partNumber: 'NOT-A-REAL-PART' }))).toBe('')
  })
  it('retains historical text including genuinely empty history', () => {
    expect(
      partDescription(
        entry({ description: 'historical original', specs: { resistance: '0Ω' } }),
        'history-only'
      )
    ).toBe('historical original')
    expect(partDescription(entry({ specs: { resistance: '0Ω' } }), 'history-only')).toBe('')
  })
  it('projects real rule-parsed facts into clean specs without raw dumps or derived power', () => {
    for (const [partNumber, category, expected] of [
      ['GR0603F10KT5G00', 'resistor', '0603 10kΩ ±1%'],
      ['TCC0603X7R104K500CT', 'mlcc', '0603 100nF ±10% 50V X7R'],
      ['SKFB160808PB2R2M', 'inductor', '1.6×0.8mm 2.2μH ±20%']
    ] as const) {
      const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber, category })
      expect(parsed.status).toBe('matched')
      if (parsed.status !== 'matched') continue
      const fact = parsedBusinessFact(parsed.matches[0])
      expect(fact.entry.description).toContain('=')
      expect(partDescription(fact.entry, fact.source)).toBe(expected)
    }
  })
})
