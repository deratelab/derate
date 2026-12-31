import { describe, expect, it } from 'vitest'
import {
  isDerivedResistorPowerFact,
  partDescription
} from '@/features/materials/part-number/part-summary'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { inductorSemantics } from '@/domain/part-number/categories/inductor/semantics'
import {
  candidateDetailsView,
  parsedIdentityFromMatch
} from '@/views/tools/part-number/panels/businessCandidateDisplay'
import { setLocale } from '@/composables/useLocale'
import type { PartDatabaseEntry } from '@/domain/part-number'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'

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
    expect(
      partDescription(
        entry({
          category: 'inductor',
          specs: {
            size: '4020',
            inductance: '4.7uH',
            dcr: '0.035Ω',
            saturationCurrent: '4.5A',
            rmsCurrent: '3.2A'
          }
        })
      )
    ).toBe('4020 4.7μH 35mΩ Isat 4.5A Irms 3.2A')
    expect(
      inductorSemantics.matchedItems(
        entry({
          category: 'inductor',
          specs: {
            size: '4020',
            inductance: '4.7uH',
            dcr: '0.035Ω',
            saturationCurrent: '4.5A',
            rmsCurrent: '3.2A'
          }
        })
      )
    ).toEqual(['感值:4.7uH', '尺寸:4020', 'DCR:0.035Ω', '饱和电流:4.5A', '温升电流:3.2A'])
  })
  it('uses an unambiguous matching manufacturer rule only as a missing-description fallback', () => {
    expect(partDescription(entry())).toBe('PN: 0603 10kΩ ±1% 1/10W')
    expect(partDescription(entry({ description: '?' }))).toBe('PN: 0603 10kΩ ±1% 1/10W')
    expect(
      partDescription(
        entry({
          category: 'mlcc',
          manufacturer: 'CCTC',
          partNumber: 'TCC0603X7R104K500CT',
          series: 'TCC'
        })
      )
    ).toBe('PN: 0603 100nF ±10% 50V X7R')
    expect(partDescription(entry({ description: '   ', partNumber: 'UNKNOWN' }))).toBe('')
    expect(partDescription(entry({ description: '?' }), 'history-only')).toBe('?')
    expect(
      partDescription(entry({ specs: { resistance: '10kΩ', power: '1/10W' } }), 'rule-generated')
    ).toBe('10kΩ 1/10W')
  })
  it('builds compact engineering summaries for IC and power entries when specsSummary is empty', () => {
    expect(
      partDescription(
        entry({
          category: 'dcdc',
          manufacturer: 'TI',
          partNumber: 'TPS54302',
          specs: {
            size: 'JEDEC-SOT-23-6',
            topology: 'buck',
            inputVoltageMaxV: '28',
            outputVoltageMinV: '0.6',
            outputVoltageMaxV: '22',
            outputCurrentMaxA: '3'
          }
        })
      )
    ).toBe('SOT-23-6 Buck Vin≤28V Vout 600mV~22V 3A')
    expect(
      partDescription(
        entry({
          category: 'mcu',
          manufacturer: 'ST',
          partNumber: 'STM32F103C8T6',
          specs: {
            size: 'LQFP-48',
            coreArchitecture: 'ARM Cortex-M3',
            flashBytes: '65536',
            sramBytes: '20480',
            maxFrequencyHz: '72000000'
          }
        })
      )
    ).toBe('LQFP-48 ARM Cortex-M3 64KB Flash 20KB RAM 72MHz')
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
  it('projects real rule-parsed facts into clean specs including resistor power without raw dumps', () => {
    for (const [partNumber, category, expected] of [
      ['GR0603F10KT5G00', 'resistor', '0603 10kΩ ±1% 1/10W'],
      ['0805W8J0103T5E', 'resistor', '0805 10kΩ ±5% 1/8W'],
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

  it('flags package-derived resistor power in candidate details while excluding encoded or catalog power', () => {
    setLocale('zh-CN')
    const grParsed = parseBusinessPartNumber({
      kind: 'parse',
      partNumber: 'GR0603F10KT5G00',
      category: 'resistor'
    })
    const uniohmParsed = parseBusinessPartNumber({
      kind: 'parse',
      partNumber: '0805W8J0103T5E',
      category: 'resistor'
    })
    expect(grParsed.status).toBe('matched')
    expect(uniohmParsed.status).toBe('matched')
    if (grParsed.status !== 'matched' || uniohmParsed.status !== 'matched') return

    const grFact = parsedBusinessFact(grParsed.matches[0])
    const uniohmFact = parsedBusinessFact(uniohmParsed.matches[0])
    expect(isDerivedResistorPowerFact(grFact)).toBe(true)
    expect(isDerivedResistorPowerFact(uniohmFact)).toBe(false)

    const wrap = (fact: typeof grFact): BusinessDecision => ({
      fact,
      comparison: { hardMatched: true, capabilityReasons: [], specMatch: null, matchedItems: [] },
      compatible: true,
      relevance: 'strong',
      textScore: 1,
      eligibleForVerifiedSelection: false,
      automaticApplication: false
    })

    const grDetails = candidateDetailsView(wrap(grFact), null)!
    expect(grDetails.summary).toBe('0603 10kΩ ±1% 1/10W')
    expect(grDetails.powerReferenceNote).toContain('1/10W')
    expect(grDetails.powerReferenceNote).toContain('封装表推导')
    expect(grDetails.specs.find((s) => s.name === '功率（封装参考）')?.value).toBe('1/10W')
    expect(grDetails.specs.find((s) => s.name === '阻值')?.value).toBe('10kΩ')
    expect(grDetails.description).toBe('')

    const uniohmDetails = candidateDetailsView(wrap(uniohmFact), null)!
    expect(uniohmDetails.summary).toBe('0805 10kΩ ±5% 1/8W')
    expect(uniohmDetails.powerReferenceNote).toBe('')
    expect(uniohmDetails.specs.find((s) => s.name === '功率')?.value).toBe('1/8W')

    const catalogFact = {
      ...grFact,
      source: 'catalog-local' as const,
      entry: {
        ...grFact.entry,
        description: 'Vendor datasheet original text',
        specs: { ...grFact.entry.specs, resistanceOhm: '10000', ratedPowerW: '0.1' }
      }
    }
    expect(isDerivedResistorPowerFact(catalogFact)).toBe(false)
    const catalogDetails = candidateDetailsView(wrap(catalogFact), null)!
    expect(catalogDetails.powerReferenceNote).toBe('')
    expect(catalogDetails.specs.filter((s) => s.name === '阻值')).toHaveLength(1)
    expect(catalogDetails.description).toBe('')

    setLocale('en-US')
    const grDetailsEn = candidateDetailsView(wrap(grFact), null)!
    expect(grDetailsEn.powerReferenceNote).toContain('package-table reference')
    expect(grDetailsEn.specs.find((s) => s.name === 'Power (package ref.)')?.value).toBe('1/10W')
    setLocale('zh-CN')
  })

  it('provides top-level parsed summaries for MLCC and inductor matches as well', () => {
    const mlcc = parseBusinessPartNumber({
      kind: 'parse',
      partNumber: 'TCC0603X7R104K500CT',
      category: 'mlcc'
    })
    const inductor = parseBusinessPartNumber({
      kind: 'parse',
      partNumber: 'SKFB160808PB2R2M',
      category: 'inductor'
    })
    expect(mlcc.status).toBe('matched')
    expect(inductor.status).toBe('matched')
    if (mlcc.status !== 'matched' || inductor.status !== 'matched') return
    expect(parsedIdentityFromMatch(mlcc.matches[0])?.summary).toBe('0603 100nF ±10% 50V X7R')
    expect(parsedIdentityFromMatch(inductor.matches[0])?.summary).toBe('1.6×0.8mm 2.2μH ±20%')
  })
})
