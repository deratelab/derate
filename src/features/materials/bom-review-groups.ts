import type { BusinessRow } from './workbench-session'
import type { BusinessInput } from './engine'
import { bomRowReviewIssues, isBomInputRow } from './bom-row-review'
import { resolveBomFieldRole } from './part-number/bom-field-roles'
import { edaColumnRole, type AuditedEdaRow } from './files/eda-bom'
import type { SourceCell } from './files/parser'

/** Review grouping is a display projection. Never merge or rewrite physical rows. */
const metadata = new Set(['quantity', 'lineNumber', 'referenceDesignator'])
const cached = new WeakMap<BusinessRow, string | null>()

function sortedPairs(pairs: readonly [string, string][]): [string, string][] {
  return [...pairs].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  )
}

/** Only complete, identical structured requirements can be applied together.
 * Unknown columns, manufacturer constraints, and comments from both structured
 * fields and original source cells remain in the signature; no inferred equivalence.
 */
export function structuredReviewKey(row: BusinessRow): string | null {
  if (cached.has(row)) return cached.get(row) ?? null
  const input = row.source.input as BusinessInput | undefined
  const request = row.request
  const complete = row.lastRun?.state === 'completed' && row.lastRun.summary.complete === true
  let key: string | null = null
  if (
    input?.kind === 'bom' &&
    input.input.context === 'STRUCTURED_BOM_FIELDS' &&
    isBomInputRow(row) &&
    complete &&
    !row.lastRun?.summary.replacementOutcome &&
    !bomRowReviewIssues(row).length &&
    request &&
    request.coreValue !== undefined &&
    request.package &&
    request.capability.tolerance &&
    !request.coreValueBranches?.length
  ) {
    // Require the critical electrical capability; do not silently read missing values as defaults.
    const capability = request.capability
    const sufficient =
      request.category === 'resistor'
        ? capability.power !== undefined
        : request.category === 'mlcc'
          ? capability.voltage !== undefined && Boolean(request.dielectric)
          : request.category === 'inductor'
            ? capability.current !== undefined && capability.dcrLimit !== undefined
            : false
    const evidence = row.lastRun?.summary.inputEvidence as
      | { inputIntent?: { fields?: Record<string, string> } }
      | undefined
    const unresolved = Object.values(evidence?.inputIntent?.fields ?? {}).some((value) =>
      ['invalid', 'conflict', 'unresolved'].includes(value)
    )
    if (sufficient && !unresolved) {
      const fields = input.input.fields.filter(
        (field) => !metadata.has(resolveBomFieldRole(field.name))
      )
      // Sort a copy by original field name/value. Preserve duplicates and original bytes.
      const fieldSignature = sortedPairs(fields.map(({ name, value }) => [name, value]))
      // Also preserve all non-metadata original source cells (including unknown/unmapped
      // columns such as Grade=AEC-Q200 that EDA presets or column overrides omit from fields).
      const cells = (
        Array.isArray(row.source.cells) ? row.source.cells : []
      ) as readonly SourceCell[]
      const roles = row.source.columnRoles as AuditedEdaRow['columnRoles'] | undefined
      const preset = (row.source.eda as AuditedEdaRow | undefined)?.preset
      const cellSignature = sortedPairs(
        cells
          .filter((cell) => {
            if (!cell || cell.empty || !cell.display.trim()) return false
            const role = roles?.[cell.column] ?? edaColumnRole(cell.name, preset)
            return !metadata.has(role)
          })
          .map((cell) => [cell.name, cell.display])
      )
      key = JSON.stringify([request, fieldSignature, cellSignature])
    }
  }
  cached.set(row, key)
  return key
}
