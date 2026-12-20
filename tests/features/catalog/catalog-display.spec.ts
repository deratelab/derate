import { describe, expect, it } from 'vitest'
import { projectLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import {
  formatDocumentMeta,
  formatLocalDateTime,
  rawCatalogParameters,
  resolveCatalogDisplayFields
} from '@/features/catalog-records/catalog-display'
import { buildEntrySummary, formatPowerSummary, formatReactiveSummary } from '@/features/materials/part-number/part-summary'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import {
  syntheticCatalogPair,
  syntheticCatalogSnapshot,
  syntheticSevenCategoryPairs,
  syntheticVerifiedResistorCohort
} from './native-fixture'

describe('Catalog 1.0 summary display and unit equivalence', () => {
  it('uses the same summary for EIA decimal-power records and rule entries without mutating export values', () => {
    const cohort = syntheticVerifiedResistorCohort()
    const { snapshot } = syntheticCatalogSnapshot(cohort)
    const facts = projectLocalCatalog(snapshot).facts
    const record = facts.find((fact) => fact.entry.specs.power === '0.0625W' && fact.entry.specs.resistance === '5100 Ω')
    expect(record).toBeDefined()
    if (!record) throw new Error('expected synthetic 0.0625W 5.1kΩ resistor')

    const before = JSON.stringify(record)
    const ruleLike = {
      ...record.entry,
      specs: { ...record.entry.specs, size: '0402', power: '1/16W' }
    }
    expect(buildEntrySummary(record.entry)).toBe(buildEntrySummary(ruleLike))
    expect(buildEntrySummary(record.entry)).toBe('0402 5.1kΩ ±5% 1/16W')
    expect(buildEntrySummary(record.entry, 'export')).toContain('0.0625W')
    expect(JSON.stringify(record)).toBe(before)

    expect(formatPowerSummary('0.07W')).toBe('0.07W')
    expect(formatReactiveSummary('0.0000001F')).toBe(formatReactiveSummary('100nF'))
    expect(formatReactiveSummary('0.00001H')).toBe(formatReactiveSummary('10uH'))
  })
})

describe('catalog-display formatting helpers', () => {
  it('formats UTC ISO timestamps into readable local time with timezone offset', () => {
    const formatted = formatLocalDateTime('2026-12-01T10:00:00Z')
    expect(formatted).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-]\d{2}(?::\d{2})?\)$/)
    expect(formatLocalDateTime('')).toBe('')
    expect(formatLocalDateTime('not-a-date')).toBe('not-a-date')
  })

  it('joins document number and revision without trailing separators when revision is empty', () => {
    expect(formatDocumentMeta({ docNo: 'GR_QA-SP-001', revision: 'Rev A' })).toBe(
      'GR_QA-SP-001 / Rev A'
    )
    expect(formatDocumentMeta({ docNo: 'GR_QA-SP-001', revision: null })).toBe('GR_QA-SP-001')
    expect(formatDocumentMeta({ docNo: 'GR_QA-SP-001', revision: '   ' })).toBe('GR_QA-SP-001')
    expect(formatDocumentMeta({ docNo: null, revision: 'V2' })).toBe('V2')
    expect(formatDocumentMeta({ docNo: null, revision: null })).toBe('')
  })

  it('preserves user custom parameter key spelling in display and raw parameters', () => {
    const { item } = syntheticCatalogPair({
      mfr: 'giantohm',
      mpn: 'SYN-CUSTOM-01',
      schemaKey: 'resistor',
      status: 'verified',
      displayFields: ['specs.customParams.pulse_rating_10us'],
      specs: {
        resistanceOhm: 100,
        customParams: [{ key: 'pulse_rating_10us', label: '脉冲额定', value: '3.5', unit: 'W' }]
      }
    })
    expect(resolveCatalogDisplayFields(item.record)).toContainEqual({
      key: 'specs.customParams.pulse_rating_10us',
      label: '脉冲额定',
      value: '3.5 W'
    })
    expect(rawCatalogParameters(item.record)).toContainEqual({
      field: 'specs.customParams.pulse_rating_10us',
      value: '脉冲额定 · 3.5 W'
    })
  })

  it('resolves IC displayFields strictly in declared order and formats engineering units', () => {
    const base = syntheticSevenCategoryPairs().mcu.verified.item.record
    const mcu = {
      ...base,
      packageCode: 'JEDEC-LQFP48',
      displayFields: [
        'specs.maxFrequencyHz',
        'specs.flashBytes',
        'part.packageCode',
        'specs.coreArchitecture',
        'specs.customParams.fixture_note'
      ]
    }
    const rows = resolveCatalogDisplayFields(mcu)
    expect(rows.map((r) => r.key)).toEqual([
      'specs.maxFrequencyHz',
      'specs.flashBytes',
      'part.packageCode',
      'specs.coreArchitecture',
      'specs.customParams.fixture_note'
    ])
    expect(rows).toEqual([
      { key: 'specs.maxFrequencyHz', label: '最高主频', value: '72MHz' },
      { key: 'specs.flashBytes', label: 'Flash 容量', value: '256KB' },
      { key: 'part.packageCode', label: '封装', value: 'LQFP48' },
      { key: 'specs.coreArchitecture', label: '内核架构', value: 'Cortex-M4F' },
      { key: 'specs.customParams.fixture_note', label: '样例标记', value: '合成只读 IC' }
    ])
  })

  it('falls back to category defaults when IC displayFields is omitted and skips missing fields', () => {
    const dcdc = syntheticSevenCategoryPairs().dcdc.verified.item.record
    const rows = resolveCatalogDisplayFields(dcdc)
    expect(rows.map((r) => r.label)).toEqual([
      '封装',
      '拓扑结构',
      '输入电压上限',
      '可调输出电压下限',
      '可调输出电压上限',
      '输出电流上限'
    ])
    expect(rows[1].value).toBe('降压 (Buck)')
  })
})

describe('buildEntrySummary category boundaries', () => {
  it.each(['mcu', 'dcdc', 'ldo', 'charger'] as const)(
    'consumes specsSummary directly for %s even when package size exists',
    (category) => {
      const entry: PartDatabaseEntry = {
        partNumber: `TEST-${category.toUpperCase()}-001`,
        manufacturer: 'TestMfr',
        category,
        series: 'S1',
        description: 'LQFP48 Cortex-M4F 256KB 72MHz',
        keywords: [],
        specs: { size: 'LQFP48' }
      }
      expect(buildEntrySummary(entry)).toBe('LQFP48 Cortex-M4F 256KB 72MHz')
    }
  )

  it('keeps structured summary generation for passive categories and falls back only when all structured fields are absent', () => {
    const structuredResistor: PartDatabaseEntry = {
      partNumber: 'GR0603F100RT5G00',
      manufacturer: 'GiantOhm（鼎声微电）',
      category: 'resistor',
      series: 'GR',
      description: '包内自定义摘要文本',
      keywords: [],
      specs: { size: 'EIA-0603', resistance: '100 Ω', tolerance: '±1%', power: '0.1W' }
    }
    expect(buildEntrySummary(structuredResistor)).toBe('0603 100Ω ±1% 1/10W')

    const emptySpecsResistor: PartDatabaseEntry = {
      ...structuredResistor,
      specs: {}
    }
    expect(buildEntrySummary(emptySpecsResistor)).toBe('包内自定义摘要文本')
  })
})
