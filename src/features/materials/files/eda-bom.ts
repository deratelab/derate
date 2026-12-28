import { resolveBomFieldRole, type BomFieldRole } from '../part-number/bom-field-roles'
import type { SourceRow } from './contract'

export type EdaBomPreset = 'kicad' | 'altium' | 'easyeda'
const common: Readonly<Record<string, BomFieldRole>> = {
  designators: 'referenceDesignator',
  references: 'referenceDesignator',
  reference: 'referenceDesignator',
  manufacturername: 'manufacturer',
  manufacturerpn: 'manufacturerPartNumber',
  manufacturerpart: 'manufacturerPartNumber',
  manufacturerpartnumber: 'manufacturerPartNumber'
}
const presets: Readonly<Record<EdaBomPreset, Readonly<Record<string, BomFieldRole>>>> = {
  kicad: { ...common, footprint: 'package', mfrpn: 'manufacturerPartNumber' },
  altium: {
    ...common,
    footprint: 'package',
    pattern: 'package',
    mfrpartnumber: 'manufacturerPartNumber'
  },
  easyeda: {
    ...common,
    footprint: 'package',
    package: 'package',
    manufacturerpart: 'manufacturerPartNumber'
  }
}
const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')
export function edaColumnRole(name: string, preset?: EdaBomPreset): BomFieldRole {
  return (preset ? presets[preset][key(name)] : undefined) ?? resolveBomFieldRole(name)
}
const inchToMetric = new Map([
  ['01005', '0402'],
  ['0201', '0603'],
  ['0402', '1005'],
  ['0603', '1608'],
  ['0805', '2012'],
  ['1206', '3216'],
  ['1210', '3225'],
  ['1812', '4532'],
  ['2010', '5025'],
  ['2220', '5750'],
  ['2512', '6432']
])
const PLAIN_EIA_FOOTPRINT =
  /^(?:(?:[^:]+:)?(?:EIA[-\s]*|[RCL][-_]?)?)?(01005|0201|0402|0603|0805|1206|1210|1812|2010|2220|2512)(?:[-_]?[RCL])?$/i
function sizedFootprint(value: string): string | undefined {
  const paired = /(?:^|:)[RCL]_(\d{4,5})_(\d{4})Metric(?:$|_)/i.exec(value)
  if (paired) return inchToMetric.get(paired[1]) === paired[2] ? paired[1] : undefined
  const metric = /^(?:CAPC|RESC)(\d{4})X\d+N$/i.exec(value)
  if (metric) return [...inchToMetric].find(([, code]) => code === metric[1])?.[0]
  const inductor = /^([0-9]+(?:\.[0-9]+)?)\s*[x×]\s*([0-9]+(?:\.[0-9]+)?)\s*mm$/i.exec(value)
  if (inductor) return `${inductor[1]}x${inductor[2]}mm`
  const plainEia = PLAIN_EIA_FOOTPRINT.exec(value)
  if (plainEia) return plainEia[1]
  return undefined
}
export function prepareEdaBomRow(
  row: SourceRow,
  preset: EdaBomPreset,
  overrides?: Readonly<Record<number, BomFieldRole>>
) {
  const fields: { name: string; value: string }[] = []
  const issues = new Set<string>()
  let excluded = false
  let references = ''
  let quantity = ''
  let hasValue = false
  let hasMpn = false
  for (const cell of row.cells) {
    if (cell.empty) continue
    const header = key(cell.name)
    const text = cell.display.trim()
    if (['dnp', 'dnf', 'donotpopulate', 'fitted', 'populate'].includes(header)) {
      const selected = /^(true|yes|1|y|dnp|dnf|fitted)$/i.test(text)
      const negative = /^(false|no|0|n|not fitted)$/i.test(text)
      if (!selected && !negative) issues.add('placement-state-ambiguous')
      else if (header === 'fitted' || header === 'populate' ? negative : selected) excluded = true
      continue
    }
    const role = overrides?.[cell.column] ?? edaColumnRole(cell.name, preset)
    if (header === 'comment' && overrides?.[cell.column] === undefined) {
      // Comment may mean a value, a vendor number, or free text. Never guess.
      issues.add('comment-role-ambiguous')
      fields.push({ name: 'remark', value: cell.display })
      continue
    }
    if (role === 'unknown') continue
    if (role === 'referenceDesignator') references = text
    if (role === 'quantity') quantity = text
    if (role === 'manufacturerPartNumber') hasMpn = true
    if (role === 'value') hasValue = true
    if (role === 'package') {
      const footprint = sizedFootprint(text)
      if (footprint) fields.push({ name: role, value: footprint })
      else {
        issues.add('footprint-unresolved')
        fields.push({ name: 'remark', value: cell.display })
      }
    } else fields.push({ name: role, value: cell.display })
  }
  if (references && quantity) {
    const parts = references.split(/[\s,;]+/).filter(Boolean)
    if (
      !/^\d+$/.test(quantity) ||
      parts.some((part) => !/^[A-Z]+\d+$/i.test(part)) ||
      new Set(parts.map((part) => part.toLowerCase())).size !== Number(quantity)
    )
      issues.add('quantity-reference-conflict')
  }
  // This adapter cannot verify an independent vendor MPN/value pair. Keep both, but do
  // not auto-apply any selection until the user explicitly reviews the imported row.
  if (hasMpn && hasValue) issues.add('manufacturer-value-review-required')
  return { fields, issues: [...issues], excluded, allowAutomatic: !excluded && issues.size === 0 }
}

export interface AuditedEdaRow {
  readonly rowNumber: number
  readonly cells: SourceRow['cells']
  readonly artifactId: string
  readonly preset: EdaBomPreset
  readonly excluded: boolean
  readonly issues: readonly string[]
  readonly selectedPartNumber: string
  readonly columnRoles?: Readonly<Record<number, BomFieldRole>>
}

/** Separate review output: no trust flags, no hidden native paths and no changes to selection-list format. */
export function edaReviewTable(source: readonly AuditedEdaRow[]) {
  const headers = [
    'Designator',
    'Quantity',
    'Manufacturer',
    'MPN',
    'Value',
    'Footprint',
    'DNP',
    'Notes',
    'EDA Preset',
    'Physical Source Row',
    'Source Artifact',
    'Review Reasons',
    'Selected Part',
    'Source Cells'
  ]
  const rows = source.map((row) => {
    const field = (role: BomFieldRole) =>
      row.cells
        .filter(
          (cell) =>
            (row.columnRoles?.[cell.column] ?? edaColumnRole(cell.name, row.preset)) === role
        )
        .map((cell) => cell.display)
        .join(' ')
    return [
      field('referenceDesignator'),
      field('quantity'),
      field('manufacturer'),
      field('manufacturerPartNumber'),
      field('value'),
      field('package'),
      row.excluded ? 'yes' : 'no',
      field('remark'),
      row.preset,
      String(row.rowNumber),
      row.artifactId,
      row.issues.join('; '),
      row.selectedPartNumber,
      JSON.stringify(row.cells)
    ]
  })
  return { headers, rows }
}
