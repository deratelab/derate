// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import PowerSpecPanel from '@/views/tools/part-number/panels/PowerSpecPanel.vue'
import { candidateDetailsView, sourceLabelOf, statusLabelOf } from '@/views/tools/part-number/panels/businessCandidateDisplay'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'

afterEach(() => setLocale('zh-CN'))

it.each(['dcdc', 'ldo'] as const)('invalidates actionable %s matches when requirements change', async category => {
  setLocale('en-US')
  const item = {
    partKey: 'test:P1', packageId: 'test', version: '1', archiveSha256: 'a'.repeat(64),
    usage: 'selection', origin: 'external',
    record: { mfr: 'test', mpn: 'P1', schemaKey: category, status: 'verified', specs: { outputCurrentMaxA: 1 } }
  } as const
  const wrapper = mount(PowerSpecPanel, { props: { category, items: [item] } })
  const current = wrapper.get('[data-testid="power-field-outputCurrent"]')
  await current.setValue('1000mA')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.get('[data-match="match"]').text()).toContain('Unverified')
  await wrapper.get('[data-testid="power-detail-btn"]').trigger('click')
  expect(wrapper.emitted('detail')).toEqual([[item]])
  setLocale('zh-CN')
  await wrapper.vm.$nextTick()
  expect(wrapper.get('[data-match="match"]').text()).toContain('未核验')
  await current.setValue('2A')
  expect(wrapper.find('[data-testid="power-select-btn"]').exists()).toBe(false)
  expect(wrapper.find('[data-match]').exists()).toBe(false)
  await wrapper.get('form').trigger('submit')
  expect(wrapper.find('[data-match]').exists()).toBe(false)
  expect(wrapper.emitted('select')).toBeUndefined()
  wrapper.unmount()
})

it('localizes candidate trust/source/status displays cleanly in en-US without leaking Chinese', () => {
  const decision = {
    compatible: false,
    eligibleForVerifiedSelection: false,
    automaticApplication: false,
    fact: {
      identity: 'rule:GR0603F10KT5G00',
      source: 'rule-generated',
      parameterSupport: 'supported',
      entry: {
        partNumber: 'GR0603F10KT5G00',
        manufacturer: 'giantohm',
        category: 'resistor',
        series: 'GR',
        description: '',
        keywords: [],
        specs: {}
      },
      evidence: {}
    },
    comparison: {
      hardMatched: false,
      matchedItems: [],
      capabilityReasons: [],
      specMatch: null
    }
  } as unknown as BusinessDecision
  setLocale('zh-CN')
  expect(sourceLabelOf(decision)).toBe('本地规则生成')
  expect(statusLabelOf(decision)).toBe('参数待确认')
  expect(candidateDetailsView(decision, null)?.disposition).toBe('参考')
  setLocale('en-US')
  expect(sourceLabelOf(decision)).toBe('Local rule-generated')
  expect(statusLabelOf(decision)).toBe('Parameters need confirmation')
  const enView = candidateDetailsView(decision, null)
  expect(enView?.category).toBe('Resistor')
  expect(enView?.recommended).toBe('Not recommended')
  expect(enView?.disposition).toBe('Reference')
  expect(enView?.specMatchScore).toBe('Not evaluated')
  expect(/[\u4e00-\u9fff]/.test(JSON.stringify({
    category: enView?.category,
    recommended: enView?.recommended,
    disposition: enView?.disposition,
    source: enView?.source,
    evidence: enView?.evidence,
    specMatchScore: enView?.specMatchScore,
    specMatchScoreLabel: enView?.specMatchScoreLabel,
    specMatchCoverage: enView?.specMatchCoverage,
    specMatchModel: enView?.specMatchModel
  }))).toBe(false)
})

it('changes power filter display language without clearing input, changing protocol values or granting trust', async () => {
  setLocale('zh-CN')
  const wrapper = mount(PowerSpecPanel, { props: { category: 'dcdc', items: [] } })
  expect(wrapper.get('[data-testid="power-submit"]').text()).toBe('筛选器件库')
  await wrapper.get('[data-testid="power-field-inputMin"]').setValue('2500mV')
  await wrapper.get('[data-testid="power-field-outputMode"]').setValue('fixed')
  setLocale('en-US')
  await wrapper.vm.$nextTick()
  expect(wrapper.get('[data-testid="power-submit"]').text()).toBe('Filter catalog')
  expect(wrapper.get('[data-testid="power-spec-panel"]').attributes('aria-label')).toBe('DC-DC specification filter')
  expect(wrapper.text()).toContain('Minimum input voltage (V)')
  expect(wrapper.text()).toContain('no automatic recommendations')
  expect((wrapper.get('[data-testid="power-field-inputMin"]').element as HTMLInputElement).value).toBe('2500mV')
  expect((wrapper.get('[data-testid="power-field-outputMode"]').element as HTMLSelectElement).value).toBe('fixed')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.find('[data-testid="power-results"]').exists()).toBe(true)
  setLocale('zh-CN')
  await wrapper.vm.$nextTick()
  expect(wrapper.get('[data-testid="power-submit"]').text()).toBe('筛选器件库')
  expect(wrapper.find('[data-testid="power-results"]').exists()).toBe(true)
  wrapper.unmount()
})
