// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setLocale } from '@/composables/useLocale'
import SpecUnderstandingDetails from '@/views/tools/part-number/panels/SpecUnderstandingDetails.vue'

it('renders structured diagnostics in the active language without exposing unknown payloads or removing source evidence', async () => {
  setLocale('zh-CN')
  const evidence = {
    fieldOrigins: [{ field: 'value', source: 'description' as const, display: '10kΩ' }],
    residualTokens: ['engineering-note'],
    blockReason: 'PRIVATE-REASON /home/synthetic/private.xlsx'
  }
  const diagnostics = [
    { kind: 'FIELD_CONFLICT', field: 'value', description: '10kΩ', partNumber: '1kΩ' },
    {
      kind: 'INVALID_FIELD',
      field: 'power',
      detail: 'PRIVATE-DETAIL /home/synthetic/private.xlsx'
    },
    { message: 'PRIVATE-UNKNOWN C:\\private\\data.xlsx' }
  ]
  const wrapper = mount(SpecUnderstandingDetails, {
    props: { evidence, diagnostics, blocked: true }
  })
  try {
    expect(wrapper.text()).toContain('描述与料号规格冲突')
    expect(wrapper.text()).toContain('规格字段无效')
    expect(wrapper.text()).toContain('10kΩ')
    expect(wrapper.text()).toContain('1kΩ')
    expect(wrapper.text()).not.toContain('PRIVATE-')
    setLocale('en-US')
    await flushPromises()
    expect(wrapper.text()).toContain('Description and part number specifications conflict')
    expect(wrapper.text()).toContain('Specification field is invalid')
    expect(wrapper.text()).toContain('10kΩ versus 1kΩ')
    expect(wrapper.text()).toContain('engineering-note')
    expect(wrapper.text()).not.toContain('PRIVATE-')
    expect(wrapper.text()).not.toContain('描述与料号规格冲突')
    expect(wrapper.props()).toMatchObject({ evidence })
  } finally {
    wrapper.unmount()
    setLocale('zh-CN')
  }
})

it('renders the real structured form rejection without leaking raw text', async () => {
  setLocale('zh-CN')
  const wrapper = mount(SpecUnderstandingDetails, {
    props: {
      evidence: {},
      blocked: true,
      mode: 'alerts',
      diagnostics: [{ code: 'INVALID_FORM_FIELD', field: 'package', raw: 'PRIVATE-SENTINEL' }]
    }
  })
  try {
    expect(wrapper.text()).toContain('封装: 规格字段无效')
    expect(wrapper.text()).not.toContain('PRIVATE-SENTINEL')
    setLocale('en-US')
    await flushPromises()
    expect(wrapper.text()).toContain('Package: Specification field is invalid')
    expect(wrapper.text()).not.toContain('PRIVATE-SENTINEL')
  } finally {
    wrapper.unmount()
    setLocale('zh-CN')
  }
})

it('formats bare SI numeric conflict pairs into engineering units when category is resolved', () => {
  setLocale('zh-CN')
  const wrapper = mount(SpecUnderstandingDetails, {
    props: {
      evidence: { categoryEvidence: { resolvedCategory: 'resistor' } },
      blocked: true,
      mode: 'alerts',
      diagnostics: [{ kind: 'FIELD_CONFLICT', field: 'value', description: '4.7k', partNumber: '10000' }]
    }
  })
  try {
    expect(wrapper.text()).toContain('4.7k')
    expect(wrapper.text()).toContain('10kΩ')
    expect(wrapper.text()).not.toContain('10000')
  } finally {
    wrapper.unmount()
  }
})
