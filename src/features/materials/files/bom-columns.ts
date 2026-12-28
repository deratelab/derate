import { edaColumnRole, type EdaBomPreset } from './eda-bom'
import { resolveBomFieldRole, type BomFieldRole } from '../part-number/bom-field-roles'
import type { ImportedSheet } from './contract'

export interface BomColumn {
  readonly index: number
  readonly header: string
  readonly role: BomFieldRole
  readonly sample: string
  readonly ambiguous: boolean
}
export type BomColumnOverrides = Readonly<Record<number, BomFieldRole>>

/** Review metadata only; the physical header/cells in the imported artifact stay immutable. */
export function previewBomColumns(
  sheet: ImportedSheet,
  preset?: EdaBomPreset
): readonly BomColumn[] {
  const inferred = sheet.header.map((name) => edaColumnRole(name, preset))
  const counts = new Map<BomFieldRole, number>()
  for (const role of inferred) counts.set(role, (counts.get(role) ?? 0) + 1)
  return sheet.header.map((header, index) => ({
    index,
    header,
    role: inferred[index],
    sample:
      sheet.rows.slice(0, 12).find((row) => !row.cells[index]?.empty)?.cells[index]?.display ?? '',
    ambiguous: inferred[index] !== 'unknown' && (counts.get(inferred[index]) ?? 0) > 1
  }))
}

export function validateBomOverrides(
  sheet: ImportedSheet,
  overrides: BomColumnOverrides,
  preset?: EdaBomPreset
): void {
  const seen = new Set<BomFieldRole>()
  for (const column of previewBomColumns(sheet, preset)) {
    const role = overrides[column.index] ?? column.role
    if (role !== 'unknown' && seen.has(role)) throw new Error('file-column-role-ambiguous')
    seen.add(role)
  }
}

/** Keep the historical first row unless bounded inspection can identify a header after a title. */
export function inferBomHeader(rows: readonly (readonly string[])[]): number {
  const known = (cells: readonly string[]) =>
    new Set(cells.map(resolveBomFieldRole).filter((role) => role !== 'unknown')).size
  if (!rows.length || known(rows[0]) > 0) return 0
  const candidates = rows
    .slice(1, 16)
    .flatMap((cells, index) => (known(cells) >= 2 ? [index + 1] : []))
  if (candidates.length > 1) throw new Error('file-header-ambiguous')
  return candidates[0] ?? 0
}
