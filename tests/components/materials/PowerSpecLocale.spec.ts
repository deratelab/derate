// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import PowerSpecPanel from '@/views/tools/part-number/panels/PowerSpecPanel.vue'

afterEach(() => setLocale('zh-CN'))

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
