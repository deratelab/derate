import { resolveBomFieldRole, type BomFieldRole } from '../part-number/bom-field-roles'
import { normalizeLabelKey } from '@/shared/labels'
import type { SourceRow } from './contract'
import {
  assemblyColumnRole,
  assessPlacement,
  isAssemblyRole,
  type AssemblyColumnRole,
  type BomColumnRole
} from '../part-number/bom-placement'
import { sizedFootprint } from '../part-number/bom-footprint'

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
export function requiresCommentConfirmation(name: string): boolean {
  return normalizeLabelKey(name) === 'comment'
}
export function edaColumnRole(name: string, preset?: EdaBomPreset): BomColumnRole {
  const aliases = preset ? presets[preset] : undefined
  const header = normalizeLabelKey(name)
  const mapped =
    aliases && Object.prototype.hasOwnProperty.call(aliases, header) ? aliases[header] : undefined
  return assemblyColumnRole(name) ?? mapped ?? resolveBomFieldRole(name)
}
export function prepareEdaBomRow(
  row: SourceRow,
  preset?: EdaBomPreset,
  overrides?: Readonly<Record<number, BomColumnRole>>,
  effectiveRoles?: Readonly<Record<number, BomColumnRole>>
) {
  const fields: { name: string; value: string }[] = []
  const issues = new Set<string>()
  const assembly: { role: AssemblyColumnRole; value: string }[] = []
  let references = ''
  let quantity = ''
  let hasValue = false
  let hasMpn = false
  for (const cell of row.cells) {
    const text = cell.display.trim()
    const role =
      effectiveRoles?.[cell.column] ?? overrides?.[cell.column] ?? edaColumnRole(cell.name, preset)
    if (isAssemblyRole(role)) {
      assembly.push({ role, value: cell.display })
      continue
    }
    if (cell.empty) continue
    if (overrides?.[cell.column] === undefined && requiresCommentConfirmation(cell.name)) {
      // Comment may mean a value, a vendor number, or free text. Never guess.
      issues.add('comment-role-ambiguous')
      fields.push({ name: 'remark', value: cell.display })
      continue
    }
    if (role === 'unknown') {
      if (!preset && overrides?.[cell.column] === undefined)
        fields.push({ name: cell.name, value: cell.display })
      continue
    }
    if (role === 'referenceDesignator') references = text
    if (role === 'quantity') quantity = text
    if (role === 'manufacturerPartNumber') hasMpn = true
    if (role === 'value') hasValue = true
    if (role === 'package') {
      const footprint = sizedFootprint(text)
      if (footprint) fields.push({ name: role, value: footprint })
      else {
        // Source cells already retain the exact physical footprint. Do not feed
        // an unresolved size string into any specification/description parser.
        issues.add('footprint-unresolved')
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
  // Neither ordinary nor EDA imports can verify an independent MPN/value pair. A
  // settled trusted run may resolve this issue; the original cells remain immutable.
  if (hasMpn && hasValue) issues.add('manufacturer-value-review-required')
  const { excluded, ambiguous } = assessPlacement(assembly)
  if (ambiguous) issues.add('placement-state-ambiguous')
  return {
    fields,
    issues: [...issues],
    excluded,
    allowAutomatic: !excluded && issues.size === 0,
    hasPlacement: assembly.length > 0,
    hasMpn
  }
}

export interface AuditedEdaRow {
  readonly rowNumber: number
  readonly cells: SourceRow['cells']
  readonly artifactId: string
  readonly preset?: EdaBomPreset
  readonly excluded: boolean
  readonly issues: readonly string[]
  readonly selectedPartNumber: string
  readonly columnRoles?: Readonly<Record<number, BomColumnRole>>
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
        .join(role === 'remark' || role === 'description' ? '\n' : ' ')
    return [
      field('referenceDesignator'),
      field('quantity'),
      field('manufacturer'),
      field('manufacturerPartNumber'),
      field('value'),
      field('package'),
      row.issues.includes('placement-state-ambiguous') ? 'review' : row.excluded ? 'yes' : 'no',
      [field('remark'), field('description')].filter(Boolean).join('\n'),
      row.preset ?? 'generic',
      String(row.rowNumber),
      row.artifactId,
      row.issues.join('; '),
      row.selectedPartNumber,
      JSON.stringify(row.cells)
    ]
  })
  return { headers, rows }
}
