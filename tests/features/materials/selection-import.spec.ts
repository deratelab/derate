import { describe, it, expect } from 'vitest'
import { readSelectionImport } from '@/features/materials/selection-import'
import { parseImport, exportTable } from '@/features/materials/files/parser'
import {
  emptyWorkbenchSnapshot,
  validateSessionSnapshot
} from '@/features/materials/workbench-session'
import { SELECTION_COLUMN_DEFS } from '@/features/materials/part-number/selection-columns'
import { businessSelectionOutput } from '@/features/materials/selection-output'
const source = {
  id: 'history-file',
  name: '旧选型.csv',
  sha256: 'a'.repeat(64),
  format: 'csv',
  evidence: {}
}
const headers = [
  '类别',
  '料号',
  '厂商',
  '规格',
  '匹配度',
  '推荐',
  '数量',
  '来源',
  '原始描述',
  '备注'
]
describe('historical Selection content compatibility', () => {
  it.each(['csv', 'xlsx'] as const)(
    'keeps literal scores, recommendation, quantity, raw and unknown evidence in %s without recomputing',
    async (format) => {
      const sourceFile = { ...source, format, name: '旧选型.' + format }
      const original = [
        '电阻',
        'GR0603F1KT5G00',
        'GaintOhm (鼎声)',
        '阻值=1000 Ω;封装=0603',
        '0.88',
        '是',
        '007',
        '规格匹配',
        '原文 1kΩ',
        '旧手工备注, "引用"\n下一行'
      ]
      const sheet = await parseImport(
        (await exportTable(headers, [original], format)).bytes,
        format
      )
      const report = readSelectionImport(sourceFile, sheet)
      expect(report).toMatchObject({
        status: 'history-only',
        supportedCount: 1,
        unsupportedCount: 0
      })
      expect(report.rows[0].selection).toMatchObject({
        userSelection: 'selected',
        trust: 'history-only',
        recommended: false,
        fact: { source: 'history-only', parameterSupport: 'opaque' }
      })
      const document = validateSessionSnapshot({
        ...emptyWorkbenchSnapshot(),
        settings: {
          ...emptyWorkbenchSnapshot().settings,
          columns: SELECTION_COLUMN_DEFS.map((column) => column.key)
        },
        sources: [sourceFile],
        rows: report.rows
      })
      const output = businessSelectionOutput(document)
      const serialized = await exportTable(output.headers, output.rows, format)
      const reimported = await parseImport(serialized.bytes, format)
      expect(reimported.header).toEqual([
        '行号',
        '类别',
        '料号',
        '料号描述',
        '原始描述',
        '匹配度',
        '厂商',
        '结构规格',
        '数量',
        '推荐',
        '来源',
        '备注',
        '来源行号'
      ])
      const record = Object.fromEntries(
        reimported.header.map((header, index) => [header, reimported.rows[0].cells[index].rawValue])
      )
      for (const [label, value] of headers.map((label, index) => [label, original[index]]))
        expect(record[label === '规格' ? '结构规格' : label]).toBe(value)
    }
  )
  it('retains unsupported rows and refuses duplicate or unfamiliar output schemas explicitly', async () => {
    const sheet = await parseImport(
      (await exportTable(headers, [['未知品类', 'X', 'M', '', '', '', '', '', '', '']], 'csv'))
        .bytes,
      'csv'
    )
    const report = readSelectionImport(source, sheet)
    expect(report.unsupportedCount).toBe(1)
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0].selection).toBeNull()
    expect(readSelectionImport(source, { ...sheet, header: ['类别', '料号', '料号'] }).status).toBe(
      'unsupported'
    )
  })
})

it('maps stable English aliases without elevating trust and rejects mixed duplicate roles', async () => {
  const bytes = (await exportTable(['category', 'Part Number', 'quantity'], [['resistor', '0001', '0']], 'csv')).bytes
  const valid = readSelectionImport(source, await parseImport(bytes, 'csv'))
  expect(valid.rows[0].selection).toMatchObject({
    trust: 'history-only', fact: { entry: { partNumber: '0001' } }
  })
  expect(valid.rows[0].source.originalExportRow).toMatchObject({ '数量': '0' })
  const duplicate = (await exportTable([SELECTION_COLUMN_DEFS.find(c => c.key === 'category')!.label, '料号', 'mpn'], [['电阻', 'A', 'B']], 'csv')).bytes
  expect(readSelectionImport(source, await parseImport(duplicate, 'csv'))).toMatchObject({ status: 'unsupported', rows: [] })
})

it.each(['csv', 'xlsx'] as const)('reads localized display categories in %s without changing historical authority', async format => {
  const rows = [
    ['Capacitor', '0002', '0'],
    ['Capacitor (MLCC)', '0005', '3'],
    ['DC/DC', '0003', '1'],
    ['DC-DC', '0006', '4'],
    ['Charge management', '0004', '2'],
    ['Battery charging', '0007', '5']
  ]
  const bytes = (await exportTable(['category', 'Part Number', 'quantity'], rows, format)).bytes
  const report = readSelectionImport({ ...source, format }, await parseImport(bytes, format))
  expect(report.supportedCount).toBe(6)
  expect(report.rows.map(row => row.selection?.fact.entry.category)).toEqual(['mlcc', 'mlcc', 'dcdc', 'dcdc', 'charger', 'charger'])
  expect(report.rows.every(row => row.selection?.trust === 'history-only' && !row.selection.recommended)).toBe(true)
  expect(report.rows[0].source.originalExportRow).toMatchObject({ '类别': 'Capacitor', '数量': '0' })
})

it('accepts all English UI column headers during re-import as history-only', async () => {
  const englishHeaders = [
    'Row', 'Category', 'Part number', 'Part description', 'Original description',
    'Match score', 'Manufacturer', 'Structured specifications', 'Quantity',
    'Recommended', 'Source', 'Notes', 'Source row'
  ]
  const row = [
    '1', 'Capacitor (MLCC)', 'CL10B104KB8NNNC', '100nF 50V', '100nF 0603 X7R',
    '95%', 'Samsung', '100nF', '10', 'Yes', 'Imported', 'Note', '2'
  ]
  const bytes = (await exportTable(englishHeaders, [row], 'csv')).bytes
  const report = readSelectionImport(source, await parseImport(bytes, 'csv'))
  expect(report).toMatchObject({ status: 'history-only', supportedCount: 1, unsupportedCount: 0 })
  expect(report.rows[0].selection).toMatchObject({
    trust: 'history-only',
    recommended: false,
    fact: { entry: { category: 'mlcc', partNumber: 'CL10B104KB8NNNC' } }
  })
  expect(report.rows[0].source.originalExportRow).toMatchObject({
    '原始描述': '100nF 0603 X7R',
    '匹配度': '95%',
    '结构规格': '100nF',
    '来源行号': '2'
  })
})
