import { expect, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { catalogFactFixture } from '../../catalog/record-fixture'
import { defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { type BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { mocks, completedView } from './workbench'

export function installPagedCandidates(defaultChecked = false) {
  useDesktopSettingsStoreWithOut().applyRecommendationConfig(defaultAutoRecommendationConfig())
  const decisions = Array.from({ length: 42 }, (_, index): BusinessDecision => {
    const partNumber = index === 0 || index === 24 ? 'DUPLICATE-PN' : `PAGE-PN-${index}`
    const { fact } = catalogFactFixture('mlcc', 0, {
      overrides: {
        mpn: partNumber,
        packageId: `page-${index}`,
        ...(defaultChecked ? { specs: { capacitanceF: 1e-7, tolerancePercent: index ? 10 : 5,
          ratedVoltageV: 25, dielectric: 'X7R' } } : {}),
        mfr: index === 24 ? 'samsung' : 'cctc',
        manufacturerName: index === 24 ? 'Samsung' : 'CCTC'
      }
    })
    return {
      fact,
      comparison: {
        hardMatched: true,
        capabilityReasons: [],
        specMatch: null,
        matchedItems: []
      },
      compatible: true,
      relevance: 'strong',
      textScore: 1,
      eligibleForVerifiedSelection: defaultChecked,
      automaticApplication: false
    }
  })
  mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
    ...completedView(),
    id: run.id,
    request: { category: 'mlcc', coreValue: 1e-7, textTokens: [], capability: defaultChecked ? { voltage: 25 } : {} },
    availableCount: 42,
    totalCount: 42,
    inputEvidence: { intent: 'DESCRIPTION_SPEC' }
  }))
  mocks.computation.page.mockImplementation(async (_id: string, offset: number, limit: number) =>
    decisions.slice(offset, offset + limit)
  )
  return decisions
}
export async function openMlccQuery(page: VueWrapper) {
  await page.get('[data-testid="material-tab-smart"]').trigger('click')
  await flushPromises()
  const smart = page.find('[data-testid="material-view-smart"]')
  await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
  await smart.get('[data-testid="smart-fuzzy-cat-mlcc"]').trigger('click')
  await smart.find('textarea[aria-label="智能选型输入"]').setValue('100nF 0603')
  await smart
    .findAll('button')
    .find((button) => button.text() === '搜索')!
    .trigger('click')
  await vi.waitFor(() =>
    expect(smart.find('[data-testid="candidate-pagination"]').text()).toContain('1–8')
  )
  return smart
}
