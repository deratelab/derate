import { edaColumnRole, requiresCommentConfirmation, type EdaBomPreset } from './eda-bom'
import { isAssemblyRole, type BomColumnRole } from '../part-number/bom-placement'
export type { BomColumnRole } from '../part-number/bom-placement'
import type { ImportedSheet } from './contract'

export interface BomColumn {
  readonly index: number
  readonly sourceColumn: number
  readonly header: string
  readonly role: BomColumnRole
  readonly sample: string
  readonly ambiguous: boolean
  readonly requiresConfirmation: boolean
}
export type BomColumnOverrides = Readonly<Record<number, BomColumnRole>>

/** Review metadata only; the physical header/cells in the imported artifact stay immutable. */
export function previewBomColumns(
  sheet: ImportedSheet,
  preset?: EdaBomPreset
): readonly BomColumn[] {
  const inferred = sheet.header.map((name) => edaColumnRole(name, preset))
  const counts = new Map<BomColumnRole, number>()
  for (const role of inferred) counts.set(role, (counts.get(role) ?? 0) + 1)
  return sheet.header.map((header, index) => ({
    index,
    sourceColumn: sheet.rows[0]?.cells[index]?.sourceColumn ?? index + 1,
    header,
    role: inferred[index],
    sample:
      sheet.rows.slice(0, 12).find((row) => !row.cells[index]?.empty)?.cells[index]?.display ?? '',
    ambiguous: uniqueColumnRole(inferred[index]) && (counts.get(inferred[index]) ?? 0) > 1,
    requiresConfirmation: requiresCommentConfirmation(header)
  }))
}

function uniqueColumnRole(role: BomColumnRole): boolean {
  return role !== 'unknown' && role !== 'remark' && role !== 'description' && !isAssemblyRole(role)
}

export function conflictingBomColumns(
  columns: readonly BomColumn[],
  overrides: BomColumnOverrides
): readonly BomColumn[] {
  const groups = new Map<BomColumnRole, BomColumn[]>()
  for (const column of columns) {
    const role = overrides[column.index] ?? column.role
    if (!uniqueColumnRole(role)) continue
    const group = groups.get(role) ?? []
    group.push(column)
    groups.set(role, group)
  }
  return [...groups.values()].filter((group) => group.length > 1).flat()
}

export function validateBomOverrides(
  sheet: ImportedSheet,
  overrides: BomColumnOverrides,
  preset?: EdaBomPreset
): BomColumnOverrides {
  const columns = previewBomColumns(sheet, preset)
  if (conflictingBomColumns(columns, overrides).length)
    throw new Error('file-column-role-ambiguous')
  return Object.fromEntries(
    columns.map((column) => [column.index, overrides[column.index] ?? column.role])
  )
}

/** Header evidence is shared by format detection and final import. */
export function inspectBomHeader(rows: readonly (readonly string[])[]) {
  const known = (cells: readonly string[]) =>
    new Set(cells.map((name) => edaColumnRole(name)).filter((role) => role !== 'unknown')).size
  const firstKnown = rows.length ? known(rows[0]) : 0
  if (!rows.length || firstKnown > 0) return { index: 0, known: firstKnown, ambiguous: false }
  const candidates = rows
    .slice(1, 16)
    .flatMap((cells, index) => (known(cells) >= 2 ? [index + 1] : []))
  const index = candidates[0] ?? 0
  return { index, known: known(rows[index]), ambiguous: candidates.length > 1 }
}

/** Keep the historical first row unless bounded inspection can identify a header after a title. */
export function inferBomHeader(rows: readonly (readonly string[])[]): number {
  const result = inspectBomHeader(rows)
  if (result.ambiguous) throw new Error('file-header-ambiguous')
  return result.index
}
