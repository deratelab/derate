import { describe, expect, it } from 'vitest'
import { createManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { partDatabase } from '../../part-number/support/reference-catalog'
import {
  evaluateMaterialLibrarySpec,
  evaluateMaterialLibraryText,
  runMaterialLibraryInput
} from '../../part-number/support/material-business'

const byPn = <T extends { fact: { entry: { partNumber: string } } }>(
  decisions: readonly T[], pn: string
): T | undefined => decisions.find((item) => item.fact.entry.partNumber === pn)

describe('Public synthetic material catalog', () => {
  it('contains only deliberately invented IDs, with all three category shapes and no source authority', () => {
    expect(partDatabase.map(({ partNumber }) => partNumber)).toEqual([
      'TEST-ORBIT-R-A', 'TEST-ORBIT-R-B', 'TEST-ORBIT-R-ZERO',
      'TEST-ORBIT-C-A', 'TEST-ORBIT-C-B', 'TEST-ORBIT-L-A', 'TEST-ORBIT-L-B'
    ])
    expect(new Set(partDatabase.map(({ category }) => category))).toEqual(new Set(['resistor', 'mlcc', 'inductor']))
    expect(partDatabase.every((item) => !item.localCatalog && !item.catalogFacts && !item.catalogResistorFacts)).toBe(true)
  })

  it('keeps exact identifier and keyword recall scoped to the selected category and unverified', async () => {
    const exact = await runMaterialLibraryInput({ kind: 'text', category: 'resistor', text: 'TEST-ORBIT-R-A' })
    expect(exact.view.complete).toBe(true)
    expect(byPn(exact.decisions, 'TEST-ORBIT-R-A')).toMatchObject({
      fact: { source: 'bundled-unverified' },
      automaticApplication: false,
      eligibleForVerifiedSelection: false
    })
    const keyword = await runMaterialLibraryInput({ kind: 'text', category: 'resistor', text: 'test precision' })
    expect(byPn(keyword.decisions, 'TEST-ORBIT-R-A')).toBeDefined()
    expect(byPn(keyword.decisions, 'TEST-ORBIT-C-A')).toBeUndefined()
  })

  it('matches the correct resistor footprint and excludes bundled matches when its manufacturer is disabled', () => {
    const spec = { resistance: 10_000, package_: '0603', tolerance: '±1%' }
    const result = evaluateMaterialLibrarySpec('resistor', spec)
    expect(byPn(result.decisions, 'TEST-ORBIT-R-A')?.compatible).toBe(true)
    expect(byPn(result.decisions, 'TEST-ORBIT-R-B')?.compatible ?? false).toBe(false)
    const disabled = evaluateMaterialLibrarySpec('resistor', spec, partDatabase,
      createManufacturerPolicySnapshot({ resistor: [], mlcc: [], inductor: [] }, 0))
    expect(disabled.decisions).toEqual([])
  })

  it('distinguishes the MLCC voltage match and the out-of-range reference', () => {
    const result = evaluateMaterialLibraryText('47nF 0603 X7R 35V', 'mlcc')
    expect(byPn(result.decisions, 'TEST-ORBIT-C-A')?.compatible).toBe(true)
    expect(byPn(result.decisions, 'TEST-ORBIT-C-B')?.compatible).toBe(false)
    expect(byPn(result.decisions, 'TEST-ORBIT-C-B')?.eligibleForVerifiedSelection).toBe(false)
  })

  it('does not infer current or DCR for a same-size inductor with missing measurements', () => {
    const result = evaluateMaterialLibraryText('10uH DCR 500mΩ Isat 1A Irms 1A', 'inductor')
    expect(byPn(result.decisions, 'TEST-ORBIT-L-A')?.compatible).toBe(true)
    const noLimits = byPn(result.decisions, 'TEST-ORBIT-L-B')
    expect(noLimits?.compatible).toBe(false)
    expect(noLimits?.fact.entry.specs).not.toHaveProperty('dcr')
    expect(noLimits?.fact.entry.specs).not.toHaveProperty('ratedCurrent')
    expect(noLimits?.fact.entry.specs).not.toHaveProperty('saturationCurrent')
    expect(noLimits?.fact.entry.specs).not.toHaveProperty('rmsCurrent')
  })
})
