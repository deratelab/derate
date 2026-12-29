import type { BomFieldRole } from './bom-field-roles'

export type AssemblyColumnRole = 'assemblyInclude' | 'assemblyExclude'
export type BomColumnRole = BomFieldRole | AssemblyColumnRole
export function assemblyColumnRole(name: string): AssemblyColumnRole | undefined {
  // Keep qualifiers such as 非DNP and DNP(原因) distinct from a placement flag.
  const key = name.toLowerCase().replace(/[\s_.:：-]/g, '')
  if (['fitted', 'populate', 'populated'].includes(key)) return 'assemblyInclude'
  if (['dnp', 'dnf', 'donotpopulate', 'donotfit', 'notfitted', 'notpopulated'].includes(key))
    return 'assemblyExclude'
}
export function isAssemblyRole(role: BomColumnRole): role is AssemblyColumnRole {
  return role === 'assemblyInclude' || role === 'assemblyExclude'
}
export function assessPlacement(fields: readonly { role: AssemblyColumnRole; value: string }[]) {
  let included = false
  let excluded = false
  let unknown = false
  for (const { role, value } of fields) {
    const text = value
      .trim()
      .toLowerCase()
      .replace(/[-_\s]+/g, ' ')
    if (!text) continue
    if (/^(dnp|dnf|do not populate|do not fit|not fitted|not populated)$/.test(text))
      excluded = true
    else if (/^(fitted|populated)$/.test(text)) included = true
    else if (/^(true|yes|1|y|false|no|0|n)$/.test(text)) {
      const yes = /^(true|yes|1|y)$/.test(text)
      if ((role === 'assemblyInclude') === yes) included = true
      else excluded = true
    } else unknown = true
  }
  const ambiguous = unknown || (included && excluded)
  return { excluded: !ambiguous && excluded, ambiguous }
}
export function placementPreventsSelection(source: Readonly<Record<string, unknown>>): boolean {
  const placement = source.eda
  if (!placement || typeof placement !== 'object') return false
  if ('excluded' in placement && placement.excluded === true) return true
  return (
    'issues' in placement &&
    Array.isArray(placement.issues) &&
    placement.issues.includes('placement-state-ambiguous')
  )
}
