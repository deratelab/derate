import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { BusinessEngine } from '@/features/materials/engine'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { RuleRegistry } from '@/domain/part-number/rule-core/types'
import { readEvidenceFile } from '../../tools/part-number-series-import/evidence-paths'

const historicalBom = JSON.parse(readEvidenceFile(
  'tests/fixtures/part-number/workbench-anomalies-20261020.json'
).toString('utf8')) as { cases: Array<{ caseId: string; raw: string; rawSha256: string }> }
const base = {
  facts: [],
  policy: createAllEnabledPolicySnapshot(),
  preferredManufacturers: [],
  budgetMs: 30000
}
function observed() {
  const parse = vi.fn(materialRules.parse!)
  return { parse, registry: { ...materialRules, parse } as RuleRegistry }
}

describe('original percent-suffixed source model through the input pipeline', () => {
  const partNumber = 'HOLRT1206-1/2W-220mR-1%'

  it('uses the untouched historical row through smart, text and BOM without source decoding', async () => {
    const rows = historicalBom.cases.filter(row => row.caseId === 'tm-bom-20261020-L1433')
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(createHash('sha256').update(row.raw, 'utf8').digest('hex')).toBe(row.rawSha256)
    for (const kind of ['smart', 'text', 'bom'] as const) {
      const {registry, parse} = observed()
      const engine = new BusinessEngine(registry)
      const view = await engine.run({...base, id:kind, input:kind === 'bom'
        ? {kind, input:{context:'FULL_BOM_ROW', text:row.raw}} : {kind, text:row.raw}}, {aborted:false})
      expect(view.blocked, kind).toBe(false)
      expect(view.request).toMatchObject({category:'resistor', coreValue:0.22, package:'1206', capability:{tolerance:'±1%', power:0.5}})
      expect(view.inputEvidence.inputIntent).toMatchObject({kind:'SpecificationIntent', raw:row.raw, sourcePartNumbers:[partNumber]})
      expect(view.availableCount, kind).toBeGreaterThan(0)
      expect(parse).not.toHaveBeenCalled()
    }
  })
})
