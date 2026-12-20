import { describe, expect, it } from 'vitest'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { buildAudit, loadRawRecords, type AuditTextSource } from './data-audit'
import { createCorpusContext } from '../corpus/context'
import { buildCorpusRegistry } from '../corpus/registry'
import { DEFAULT_CORPUS_PROVIDERS } from '../corpus/providers'
import { runExecutionInstance } from '../corpus/runner'
import { generateResistorRule, runMaterialBusiness } from '../support/material-business'
import { parseMaterialPartNumberOrNull } from '../support/parsed-part'
import { buildCoverageReport } from './coverage-report'

/**
 * Authored examples, not transformations of the spreadsheets. Logical source
 * roles match the audit reader so JSON, CSV and correction handling use the
 * same code as private replay. The values and expectations below are literal.
 */
const authoredShapes = [
  '贴片电阻 0805 82Ω ±2% 1/8W',
  '贴片电阻 68 OHM ±2% 1/8W 0805',
  '普通电阻;12K;±2%;0805;1/8W;贴片;',
  'RES,0805,47Ω,±2%,1/8W',
  'RES,0805,56Ω,±2%,1/8W,16V',
  'RES-0805,12KΩ,2%,1/8W,16V',
  'RES 0805 33ohm +/-2% LEAD-FREE - Y87',
  'RES 0805 39ohm +/-2% 1/8W LEAD-FREE - Y89',
  'SMD陶瓷电阻 36Ω,±2%,0805',
  '33Ω 0201 ±2% SMD ROHS',
  '"SMD合金电阻 0.04Ω,±2%,0805 0.125W"'
]
const fixture: AuditTextSource = source => {
  switch (source) {
    case 'gaintOhm.json': return JSON.stringify([
      { rownum: 1, pn: 'GR0402J4K7TAG00', desc: 'RES,0402,4.7kΩ,±5%,1/16W' },
      { rownum: 2, pn: 'GR0603F10KT5G00', desc: '0603 4.7kΩ ±1% GR' },
      { rownum: 3, pn: 'GR0603F10KT5G00 / GR0402J4K7TAG00', desc: 'fixture with two identities' }
    ])
    case 'other.json': return JSON.stringify(authoredShapes.map((desc, i) => ({ pn: 'LAB-NO-MPN-' + i, desc })))
    case 'gaintOhm.csv': return 'pn,desc\nGR0603F10KT5G00,0603, 10kΩ, ±1%, 1/10W\n'
    case 'ag_codes.json': return JSON.stringify([
      { rownum: 3, pn: 'AG0603F6K8T5G00', desc: 'AG 电阻 0603 6.8kΩ ±1% 1/10W' }
    ])
    case 'bclass_regen.json': return JSON.stringify([
      { rownum: 4, pn: 'GR0603F6K8T5G00', desc: '电阻 6.8kΩ 0603 ±1% 1/10W', field: 'tolerance' },
      { rownum: 5, pn: 'GR0603F10KT5G00', desc: '电阻 10kΩ 0603 ±0.1% 1/10W', field: 'tolerance' }
    ])
  }
}

const raw = loadRawRecords(fixture)
const audit = buildAudit(raw)

describe('synthetic workbook audit and independent corpus', () => {
  it('reads every row; keeps its locator, evidence role and full comma-containing description', () => {
    expect(audit.summary.rowsBySource).toEqual({
      'gaintOhm.json': 3, 'other.json': 11, 'gaintOhm.csv': 1, 'ag_codes.json': 1, 'bclass_regen.json': 2
    })
    expect(audit.summary.totalRows).toBe(18)
    expect(audit.byCaseId.get('gaintOhm.csv#2')?.desc).toBe('0603, 10kΩ, ±1%, 1/10W')
    expect(audit.byCaseId.get('bclass_regen.json#4')).toMatchObject({
      isCorrection: true, correctionField: 'tolerance', expectedPn: null
    })
    expect(new Set(raw.map(row => row.caseId)).size).toBe(raw.length)
  })

  it.each([
    ['gaintOhm.json#1', 'CONFIRMED_NORMAL', 'CONFIRMED_TEST_EXPECTATION', 'GR0402J4K7TAG00'],
    ['gaintOhm.json#2', 'PN_DESC_CONFLICT', 'UNRESOLVED', null],
    ['gaintOhm.json#3', 'DESC_MULTI_PN', 'UNRESOLVED', null],
    ['gaintOhm.csv#2', 'CONFIRMED_NORMAL', 'CONFIRMED_TEST_EXPECTATION', 'GR0603F10KT5G00'],
    ['ag_codes.json#3', 'CONFIRMED_NORMAL', 'FROZEN_ENCODING_RULES', 'AG0603F6K8T5G00'],
    ['bclass_regen.json#4', 'UNRESOLVED_EXPECTATION', 'UNRESOLVED', null],
    ['bclass_regen.json#5', 'NO_RELIABLE_EXPECTED_PN', 'UNRESOLVED', null]
  ] as const)('adjudicates %s without promoting raw PN to authority', (id, classification, basis, expectedPn) => {
    expect(audit.byCaseId.get(id)).toMatchObject({ classification, basis, expectedPn })
  })

  it('checks all description shape families, representative coverage and independent path execution', () => {
    const context = createCorpusContext(audit)
    expect(context.templates).toHaveLength(11)
    expect(context.templates.filter(template => !template.sourceCaseIds.length).map(template => template.templateId)).toEqual([])
    const covered = new Set(context.selection.selected.flatMap(selected => selected.dimensionKeys))
    expect(context.selection.dimensionTargets.filter(target => !covered.has(target.key))).toEqual([])
    const registry = buildCorpusRegistry({ context, providers: DEFAULT_CORPUS_PROVIDERS })
    const again = buildCorpusRegistry({ context: createCorpusContext(buildAudit(loadRawRecords(fixture))), providers: DEFAULT_CORPUS_PROVIDERS })
    expect(registry.issues).toEqual([])
    expect(registry.deterministicKey).toBe(again.deterministicKey)
    expect(registry.unresolved).toHaveLength(audit.summary.unresolved)
    expect(registry.generated.length).toBeGreaterThan(0)
    expect(registry.cases.some(row => row.caseId === 'raw:bclass_regen.json#4')).toBe(false)
    const instance = registry.executionInstances.filter(row => row.caseId === 'raw:gaintOhm.json#1')
    expect(instance.map(row => row.executionPath).sort()).toEqual(['PART_NUMBER_RULES', 'RESISTOR_SPEC_MATCH'])
    expect(registry.executionInstances.map(row => runExecutionInstance(row, registry)).filter(row => row.status !== 'PASS')).toEqual([])
    const report = buildCoverageReport({ audit, templates: context.templates, selection: context.selection, groups: context.groups })
    expect(report.audit.totalRows).toBe(18)
    expect(report.execution.normal + report.execution.abnormal).toBe(report.caseTotals.total)
  })

  it('tests both workbook directions with independent values, and treats power as a separate rejection', async () => {
    const parsed = parseMaterialPartNumberOrNull('GR0402J4K7TAG00', 'resistor')
    expect(parsed?.params.map(row => [row.name,row.value])).toEqual(expect.arrayContaining([['阻值','4.70 kΩ'],['精度','±5%']]))
    expect(extractResistorSpec('RES,0402,4.7kΩ,±5%,1/16W'))
      .toMatchObject({ package_: '0402', resistance: 4700, tolerance: '±5%' })
    const accepted = await runMaterialBusiness({kind:'text', text:'电阻 0402 4.7kΩ ±5% 1/16W'}, [])
    const rejected = await runMaterialBusiness({kind:'text', text:'电阻 0402 4.7kΩ ±5% 1/2W'}, [])
    expect(accepted.decisions.map(row => row.fact.entry.partNumber)).toContain('GR0402J4K7TAG00')
    expect(rejected.decisions.filter(row => row.compatible).map(row => row.fact.entry.partNumber))
      .not.toContain('GR0402J4K7TAG00')
  })

  it('parses an AG code and validates the generated candidate without using that code as input', async () => {
    const expected = 'AG0603F6K8T5G00'
    expect(parseMaterialPartNumberOrNull(expected, 'resistor')).not.toBeNull()
    const desc = 'AG 电阻 0603 6.8kΩ ±1% 1/10W'
    const result = await runMaterialBusiness({ kind:'text', text:desc }, [])
    expect(result.view.inputEvidence.inputIntent).toMatchObject({ raw:desc })
    expect(result.view.inputEvidence.sourcePartNumbers).toEqual([])
    expect(result.decisions.map(row => row.fact.entry.partNumber)).toContain(expected)
    expect(generateResistorRule('GR', { package:'0603', resistanceOhm:6800, tolerance:'±1%' }).candidates.map(row => row.partNumber))
      .toContain('GR0603F6K8T5G00')
    expect(generateResistorRule('GR', { package:'0603', resistanceOhm:6800, tolerance:'±0.1%' }).candidates).toEqual([])
  })
})
