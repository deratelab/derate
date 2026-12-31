import { describe, expect, it } from 'vitest'
import {
  businessSelectionOutput,
  selectionSourceField,
  selectionSourceRaw
} from '@/features/materials/selection-output'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import {
  emptyWorkbenchSnapshot,
  validateSessionSnapshot
} from '@/features/materials/workbench-session'
import { evaluateBusinessPool, type BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'

const pn = 'GR0603F10KT5G00'
const outputColumns = [
  'rowNumber',
  'category',
  'partNumber',
  'partDescription',
  'raw',
  'score',
  'manufacturer',
  'spec',
  'qty',
  'recommended',
  'source',
  'remark',
  'bomSourceRow'
] as const

function workspaceWithParsedSelection(hasSourceRow = true) {
  const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: pn, category: 'resistor' })
  if (parsed.status !== 'matched')
    throw new Error(`fixture PN must have one V2 interpretation: ${parsed.status}`)
  const base = emptyWorkbenchSnapshot()
  return validateSessionSnapshot({
    ...base,
    settings: { ...base.settings, columns: [...outputColumns] },
    rows: [
      {
        id: 'bom-row-12',
        entry: 'import',
        source: {
          ...(hasSourceRow ? { rowNumber: 12 } : {}),
          originalRaw: '原始中文描述 10kΩ ±1%',
          cells: [
            { column: 0, name: '数量', rawValue: '007', display: '007', empty: false },
            { column: 1, name: '备注', rawValue: '人工备注 Ω', display: '人工备注 Ω', empty: false }
          ]
        },
        request: null,
        ruleEvidence: [],
        selection: {
          userSelection: 'selected',
          trust: 'unverified',
          manual: true,
          fact: parsedBusinessFact(parsed.matches[0]),
          reason: '等待用户确认',
          recommended: false
        }
      }
    ]
  })
}

describe('V2 workspace export projection', () => {
  it('projects the actual selected workspace row with source text, quantity, remark, and no invented score', () => {
    const output = businessSelectionOutput(workspaceWithParsedSelection())

    expect(output.headers).toEqual([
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
    expect(output.rows).toEqual([
      [
        '1',
        '电阻',
        pn,
        '0603 10kΩ ±1% 1/10W',
        '原始中文描述 10kΩ ±1%',
        '',
        'GaintOhm (鼎声)',
        'resistance=10 kΩ;size=0603;tolerance=±1%;power=1/10W',
        '007',
        '否',
        '规则解析 · 未评估 · 已选用 · 未核验（入口：文件）',
        '人工备注 Ω',
        '12'
      ]
    ])
  })

  it('numbers mixed selections continuously without renumbering their physical BOM rows', () => {
    const base = workspaceWithParsedSelection()
    const first = base.rows[0]
    const mixed = validateSessionSnapshot({
      ...base,
      settings: { ...base.settings, columns: ['rowNumber', 'partNumber', 'bomSourceRow'] },
      rows: [
        first,
        { ...workspaceWithParsedSelection(false).rows[0], id: 'manual', entry: 'smart' },
        { ...first, id: 'bom-row-3', source: { ...first.source, rowNumber: 3 } }
      ]
    })
    expect(businessSelectionOutput(mixed).rows).toEqual([
      ['1', 'GR0603F10KT5G00', '12'],
      ['2', 'GR0603F10KT5G00', ''],
      ['3', 'GR0603F10KT5G00', '3']
    ])
  })

  it('omits the physical source-row column when the selected workspace row has no source row', () => {
    const output = businessSelectionOutput(workspaceWithParsedSelection(false))
    expect(output.headers).not.toContain('来源行号')
    expect(output.rows[0]).not.toContain('12')
  })

  it('keeps a source-only workspace row but exports no fabricated selection or score', () => {
    const base = emptyWorkbenchSnapshot()
    const sourceOnly = validateSessionSnapshot({
      ...base,
      settings: { ...base.settings, columns: [...outputColumns] },
      rows: [
        {
          id: 'source-only-13',
          entry: 'import',
          source: { rowNumber: 13, originalRaw: '原始 source-only PN' },
          request: null,
          ruleEvidence: [],
          selection: null
        }
      ]
    })
    const output = businessSelectionOutput(sourceOnly)

    expect(sourceOnly.rows).toHaveLength(1)
    expect(sourceOnly.rows[0].selection).toBeNull()
    expect(output.rows).toEqual([])
    expect(output.headers).not.toContain('来源行号')
  })

  it('formats a real V2 evaluator score to two decimals without inferring recommendation', () => {
    const fact: BusinessFact = {
      identity: 'bundled:test:1000-ohm-0603',
      source: 'bundled-unverified',
      parameterSupport: 'supported',
      evidence: { fixture: 'independent-evaluation-score' },
      entry: {
        partNumber: 'TEST-1000-0603',
        manufacturer: 'GaintOhm (鼎声)',
        category: 'resistor',
        series: 'GR',
        description: '1000Ω 0603 ±1%',
        keywords: [],
        specs: { resistance: '1000 Ω', size: '0603', tolerance: '±1%', power: '1/10W' }
      }
    }
    const evaluation = evaluateBusinessPool({
      request: {
        category: 'resistor',
        coreValue: 1000,
        package: '0603',
        textTokens: [],
        capability: { tolerance: '±1%' }
      },
      mode: 'spec',
      facts: [fact],
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    })
    const decision = evaluation.page(0, 1)[0]
    expect(decision.comparison.specMatch).toMatchObject({
      score: 80 / 90,
      basis: 'resistor-fixed-90-v1'
    })

    const base = emptyWorkbenchSnapshot()
    const document = validateSessionSnapshot({
      ...base,
      settings: {
        ...base.settings,
        columns: ['rowNumber', 'category', 'partNumber', 'score', 'recommended']
      },
      rows: [
        {
          id: 'evaluated-row',
          entry: 'text',
          source: { originalRaw: '1000Ω 0603 ±1%' },
          request: null,
          ruleEvidence: [],
          selection: {
            userSelection: 'selected',
            trust: 'unverified',
            manual: true,
            fact: decision.fact,
            reason: '等待用户确认',
            comparison: {
              hardMatched: decision.comparison.hardMatched,
              capabilityReasons: decision.comparison.capabilityReasons,
              specMatch: decision.comparison.specMatch
            },
            recommended: false
          }
        }
      ]
    })
    const output = businessSelectionOutput(document)

    expect(output.headers).toEqual(['行号', '类别', '料号', '匹配度', '推荐'])
    expect(output.rows).toEqual([['1', '电阻', 'TEST-1000-0603', '0.89', '否']])
  })

  it('keeps empty selected workspaces exportable as a header-only matrix', () => {
    const output = businessSelectionOutput(emptyWorkbenchSnapshot())
    expect(output.rows).toEqual([])
    expect(output.headers).toEqual(['行号', '类别', '料号', '料号描述', '原始描述', '匹配度'])
  })

  it('preserves explicitly persisted columns and raw FULL_BOM_ROW text', () => {
    const base = workspaceWithParsedSelection()
    const document = validateSessionSnapshot({
      ...base,
      rows: [
        {
          ...base.rows[0],
          source: {
            rowNumber: 3,
            input: { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: '  10kΩ 0603 ±1%  ' } }
          }
        }
      ]
    })
    expect(document.settings.columns).toEqual(outputColumns)
    const output = businessSelectionOutput(document)
    expect(output.rows[0][output.headers.indexOf('原始描述')]).toBe('  10kΩ 0603 ±1%  ')
    expect(output.rows[0][output.headers.indexOf('来源行号')]).toBe('3')
  })

  it('replays missing comparison, explicit null specMatch, and valid zero score/resistance distinctly', () => {
    const base = emptyWorkbenchSnapshot()
    const makeRow = (
      id: string,
      resistance: string,
      selection: Parameters<typeof validateSessionSnapshot>[0] extends never ? never : Record<string, unknown>
    ) => ({
      id,
      entry: 'text' as const,
      source: { originalRaw: resistance },
      request: null,
      ruleEvidence: [],
      selection: {
        userSelection: 'selected' as const,
        trust: 'unverified' as const,
        manual: true,
        fact: {
          identity: `fact:${id}`,
          source: 'rule-generated' as const,
          parameterSupport: 'supported' as const,
          entry: {
            partNumber: `PN-${id}`,
            manufacturer: 'GaintOhm (鼎声)',
            category: 'resistor' as const,
            series: 'GR',
            description: '',
            keywords: [],
            specs: { resistance, size: '0603' }
          },
          evidence: {}
        },
        reason: 'replay check',
        ...selection
      }
    })

    const document = validateSessionSnapshot({
      ...base,
      settings: {
        ...base.settings,
        columns: ['partNumber', 'spec', 'score', 'recommended', 'source']
      },
      rows: [
        // Missing comparison & missing recommended
        makeRow('missing', '100 Ω', {}),
        // Explicit null specMatch & reference comparison (hardMatched: false)
        makeRow('null-score', '100 Ω', {
          comparison: { hardMatched: false, capabilityReasons: [], specMatch: null },
          recommended: false
        }),
        // Valid zero score & valid 0Ω resistance & compatible comparison
        makeRow('zero-valid', '0 Ω', {
          comparison: {
            hardMatched: true,
            capabilityReasons: [],
            specMatch: { score: 0, breakdown: [] }
          },
          recommended: false
        })
      ]
    })

    const output = businessSelectionOutput(document)
    expect(output.headers).toEqual(['行号', '料号', '匹配度', '结构规格', '推荐', '来源'])
    expect(output.rows).toEqual([
      ['1', 'PN-missing', '', 'resistance=100 Ω;size=0603', '否', '规则生成 · 未评估 · 已选用 · 未核验（入口：描述）'],
      ['2', 'PN-null-score', '', 'resistance=100 Ω;size=0603', '否', '规则生成 · 参考 · 已选用 · 未核验（入口：描述）'],
      ['3', 'PN-zero-valid', '0.00', 'resistance=0 Ω;size=0603', '否', '规则生成 · 兼容 · 已选用 · 未核验（入口：描述）']
    ])
  })
})

it('exports zero and invalid catalog DCR diagnostics in existing remarks without mutating the chosen row', () => {
  const base = workspaceWithParsedSelection()
  const row = base.rows[0]
  const selection = row.selection!
  for (const [dcrOhm, invalid, warning] of [
    [0, false, '器件库记录的直流电阻为 0 Ω，请核对原厂资料及测量条件。'],
    [null, true, '器件库直流电阻数据无效，请核对原厂资料。'],
    [null, false, '']
  ] as const) {
    const document = {
      ...base,
      rows: [{
        ...row,
        selection: {
          ...selection, manual: true,
          fact: {
            ...selection.fact,
            entry: { ...selection.fact.entry, category: 'inductor' as const, catalogInductorFacts: { dcrOhm } },
            evidence: { ...selection.fact.evidence, invalidDcr: invalid }
          }
        }
      }]
    }
    const before = JSON.stringify(document)
    const matrix = businessSelectionOutput(document)
    expect(matrix.headers).toEqual(businessSelectionOutput(base).headers)
    const remark = matrix.rows[0][matrix.headers.indexOf('备注')]
    const original = businessSelectionOutput(base).rows[0][matrix.headers.indexOf('备注')]; expect(remark).toBe(warning ? original + '；' + warning : original)
    expect(JSON.stringify(document)).toBe(before)
  }
})

it('selection page projection preserves complete output, stable ordinals and duplicate PN source identity', () => {
  const base = workspaceWithParsedSelection()
  const first = base.rows[0]
  const rows = Array.from({length: 101}, (_, i) => ({
    ...first, id: 'selection-' + i,
    source: { ...first.source, rowNumber: i + 2, originalRaw: ' R' + i + ' "0007"\nΩ ' }
  }))
  const doc = { ...base, rows }
  const complete = businessSelectionOutput(doc)
  const page = businessSelectionOutput(doc, new Set(['selection-50', 'selection-100']))
  expect(complete.rows).toHaveLength(101)
  expect(page.headers).toEqual(complete.headers)
  expect(page.rows).toEqual([complete.rows[50], complete.rows[100]])
  expect(page.rows.map(row => row[0])).toEqual(['51','101'])
  expect(page.rows.map(row => row[page.headers.indexOf('来源行号')])).toEqual(['52','102'])
  expect(page.rows.map(row => row[page.headers.indexOf('数量')])).toEqual(['007','007'])
  expect(page.rows.map(row => row[page.headers.indexOf('原始描述')])).toEqual([' R50 "0007"\nΩ ', ' R100 "0007"\nΩ '])
  expect(businessSelectionOutput(doc)).toEqual(complete)
})

it('retains explicitly mapped nonstandard BOM headers instead of guessing a role from their text', () => {
  const base = workspaceWithParsedSelection()
  const row = { ...base.rows[0], source: { ...base.rows[0].source,
    columnRoles: {0:'quantity', 1:'referenceDesignator'},
    cells: [
      {column:0,name:'A',rawValue:'0007',display:'0007',empty:false},
      {column:1,name:'B',rawValue:'R101',display:'R101',empty:false}
    ]
  }}
  expect(selectionSourceField(row,'referenceDesignator')).toBe('R101')
  const output = businessSelectionOutput({...base,rows:[row]})
  expect(output.rows[0][output.headers.indexOf('数量')]).toBe('0007')
})

it('preserves structured CSV/XLSX source cells in raw export when Description column is absent and never exports UI empty placeholder', () => {
  const base = workspaceWithParsedSelection()
  const baseRow = base.rows[0]
  const noDescriptionRow = {
    ...baseRow,
    source: {
      rowNumber: 2,
      input: {
        kind: 'bom',
        input: {
          context: 'STRUCTURED_BOM_FIELDS',
          fields: [
            { name: 'referenceDesignator', value: 'R1' },
            { name: 'value', value: '10kΩ' },
            { name: 'package', value: '0603' }
          ]
        }
      },
      cells: [
        { column: 0, name: 'Reference', rawValue: 'R1', display: 'R1', empty: false },
        { column: 1, name: 'Qty', rawValue: '2', display: '2', empty: false },
        { column: 2, name: 'Value', rawValue: '10kΩ', display: '10kΩ', empty: false },
        { column: 3, name: 'Footprint', rawValue: '0603', display: '0603', empty: false }
      ]
    },
    selection: {
      ...baseRow.selection!,
      fact: {
        ...baseRow.selection!.fact,
        source: 'manual-unverified' as const,
        entry: {
          ...baseRow.selection!.fact.entry,
          partNumber: 'CUSTOM-UNPARSED-001',
          description: '',
          specs: {}
        },
        evidence: {
          kind: 'manual-input',
          original: {
            kind: 'manual',
            partNumber: 'CUSTOM-UNPARSED-001',
            manufacturer: baseRow.selection!.fact.entry.manufacturer,
            category: baseRow.selection!.fact.entry.category
          },
          skuVerified: false
        }
      }
    }
  }
  expect(selectionSourceRaw(noDescriptionRow)).toBe('R1\t2\t10kΩ\t0603')
  const output = businessSelectionOutput({ ...base, rows: [noDescriptionRow] })
  expect(output.rows[0][output.headers.indexOf('原始描述')]).toBe('R1\t2\t10kΩ\t0603')
  const desc = output.rows[0][output.headers.indexOf('料号描述')]
  expect(desc).toBe('')
  expect(desc).not.toContain('暂无描述')
  expect(desc).not.toContain('No description')
})

it('excludes automatic unverified BOM drafts from selection output while keeping manual, verified, and history selections', () => {
  const base = workspaceWithParsedSelection()
  const baseRow = base.rows[0]
  const autoDraftRow = {
    ...baseRow,
    id: 'bom-auto-draft',
    entry: 'bom' as const,
    selection: {
      ...baseRow.selection!,
      trust: 'unverified' as const,
      manual: false,
      fact: {
        ...baseRow.selection!.fact,
        source: 'rule-generated' as const,
        entry: { ...baseRow.selection!.fact.entry, partNumber: 'AUTO-UNVERIFIED-PN' }
      }
    }
  }
  const manualDraftRow = {
    ...baseRow,
    id: 'bom-manual-draft',
    entry: 'bom' as const,
    selection: {
      ...baseRow.selection!,
      trust: 'unverified' as const,
      manual: true,
      fact: {
        ...baseRow.selection!.fact,
        source: 'rule-generated' as const,
        entry: { ...baseRow.selection!.fact.entry, partNumber: 'MANUAL-ADOPTED-PN' }
      }
    }
  }
  const historyRow = {
    ...baseRow,
    id: 'history-import',
    entry: 'import' as const,
    selection: {
      ...baseRow.selection!,
      trust: 'history-only' as const,
      manual: false,
      fact: {
        ...baseRow.selection!.fact,
        source: 'history-only' as const,
        entry: { ...baseRow.selection!.fact.entry, partNumber: 'HISTORY-PN' }
      }
    }
  }
  const output = businessSelectionOutput({
    ...base,
    rows: [autoDraftRow, manualDraftRow, historyRow]
  })
  const pns = output.rows.map((row) => row[output.headers.indexOf('料号')])
  expect(pns).toEqual(['MANUAL-ADOPTED-PN', 'HISTORY-PN'])
})
