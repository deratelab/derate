// @vitest-environment jsdom
import { tagStub } from '../../support/element-stubs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import DesktopSettings from '@/features/settings/DesktopSettings.vue'
import CandidateDetails from '@/views/tools/part-number/panels/CandidateDetails.vue'
import CatalogRecordDetails from '@/views/tools/part-number/panels/CatalogRecordDetails.vue'
import { disposeCatalogApplication } from '@/features/catalog'
import type { CatalogSchemaKey } from '@/features/catalog-records/local-catalog'
import type { CatalogApplicationDetails } from '@/features/materials/material-application'
import { isIcSchemaKey } from '@/features/catalog-records/catalog-display'
import { catalogPairFixture, type CatalogPair } from '../../features/catalog/record-fixture'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  confirm: vi.fn(),
  replace: vi.fn(),
  copy: vi.fn(),
  query: { catalog: '1', internal: '1', section: 'unknown-section' } as Record<string, string>
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => mocks.invoke(...args) }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.0' }))
vi.mock('@/infrastructure/desktop/diagnostics', () => ({
  refreshDiagnosticsStatus: async () => false,
  diagnosticState: () => ({ dropped: 0 })
}))
vi.mock('@/infrastructure/desktop/clipboard', () => ({
  writeTextToClipboard: (...args: unknown[]) => mocks.copy(...args)
}))
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  useRoute: () => ({ path: '/tools/settings', query: mocks.query }),
  useRouter: () => ({ replace: mocks.replace }),
  onBeforeRouteLeave: vi.fn()
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: (...args: unknown[]) => mocks.confirm(...args) }
}))
vi.mock('@/features/settings/desktopSettings', () => ({
  useDesktopSettingsStoreWithOut: () => ({
    revision: 0,
    config: { resistor: [], mlcc: [], inductor: [] },
    storageStatus: 'persisted',
    isSessionOnly: false
  })
}))

const stubs = {
  ManufacturerPreferences: true,

  ShortcutSettings: true,
  ElSwitch: {
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue', 'change'],
    template: `<input type="checkbox" role="switch" :checked="modelValue" :disabled="disabled"
      @change="$emit('update:modelValue', $event.target.checked); $emit('change', $event.target.checked)" />`
  },
  ElInput: {
    props: ['modelValue', 'disabled', 'type'],
    emits: ['update:modelValue', 'input', 'change'],
    template: `<textarea :value="modelValue" :disabled="disabled"
      @input="$emit('update:modelValue', $event.target.value); $emit('input', $event.target.value)"
      @change="$emit('change', $event.target.value)" />`
  },
  ElDialog: {
    props: ['modelValue', 'title'],
    emits: ['update:modelValue', 'close'],
    template: `<div v-if="modelValue" role="dialog" :aria-label="title">
      <button type="button" aria-label="关闭" @click="$emit('update:modelValue', false); $emit('close')" />
      <slot /><slot name="footer" />
    </div>`
  },
  ElButton: { props: ['disabled'], template: '<button :disabled="disabled"><slot/></button>' },
  ElTag: tagStub,
  ElDescriptions: { template: '<div class="el-descriptions"><slot/></div>' },
  ElDescriptionsItem: {
    props: ['label'],
    template: '<div class="el-descriptions-item"><span>{{ label }}</span><span><slot/></span></div>'
  },
  ElEmpty: { props: ['description'], template: '<div>{{ description }}</div>' },
  ElCheckboxGroup: true,
  ElCheckbox: {
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue', 'change'],
    template: `<label><input type="checkbox" :checked="modelValue" :disabled="disabled"
      @change="$emit('update:modelValue', $event.target.checked); $emit('change', $event.target.checked)" />
      <slot /></label>`
  },
  ElTable: { props: ['data'], template: '<div><slot/><pre>{{ JSON.stringify(data) }}</pre></div>' },
  ElTableColumn: true
}


beforeEach(() => {
  disposeCatalogApplication()
  vi.clearAllMocks()
  mocks.query = { catalog: '1', internal: '1', section: 'unknown-section' }
  mocks.confirm.mockResolvedValue(true)
  mocks.copy.mockResolvedValue({ ok: true })

})

afterEach(() => {
  disposeCatalogApplication()
})

describe('public Catalog Settings section', () => {
  it('exposes a typed settings route without opening a native bridge in a browser', async () => {
    const wrapper = mount(DesktopSettings, { global: { stubs } })
    const entry = wrapper.get('[data-testid="settings-nav-catalog-maintenance"]')
    expect(entry.text()).toBe('本地器件库')
    expect(wrapper.find('[data-testid="catalog-maintenance"]').exists()).toBe(false)
    await entry.trigger('click')
    await flushPromises()
    expect(entry.attributes('aria-current')).toBe('page')
    expect(mocks.replace).toHaveBeenLastCalledWith(expect.objectContaining({
      query: expect.objectContaining({ section: 'catalog-maintenance' })
    }))
    expect(wrapper.get('[data-testid="catalog-maintenance"]').text()).toContain('桌面应用')
    expect(mocks.invoke.mock.calls.some(([command]) => String(command).startsWith('catalog_'))).toBe(false)
    wrapper.unmount()
  })
})
function detailPage(pair: CatalogPair): CatalogApplicationDetails {
  return {
    runId: 'test-run',
    candidateIdentity: pair.item.partKey,
    recommendations: [null],
    items: [
      {
        runId: 'test-run',
        candidateIdentity: pair.item.partKey,
        catalogIdentity: pair.item.partKey,
        localCatalogItem: pair.item,
        detail: pair.detail,
        rule: null,
        state: isIcSchemaKey(pair.item.record.schemaKey) ? 'opaque' : 'matched',
        fields: [],
        decision: null
      }
    ],
    totalCount: 1,
    offset: 0,
    catalogIdentityCount: 1
  }
}

describe('seven-category Catalog details and folded candidate drawer', () => {
  const categories: CatalogSchemaKey[] = [
    'resistor',
    'mlcc',
    'inductor',
    'mcu',
    'dcdc',
    'ldo',
    'charger'
  ]
  it.each(categories)(
    'shows canonical %s parameters and evidence without granting signature trust',
    (category) => {
      const pair = catalogPairFixture(category)
      const record = pair.detail.record
      const specs = (record.specs ?? {}) as Record<string, unknown>
      const evidence = (record.evidence ?? []) as Array<{ coveredFields: string[] }>
      const wrapper = mount(CatalogRecordDetails, {
        props: { page: detailPage(pair), loading: false, error: '' },
        global: { stubs }
      })
      expect(wrapper.text()).toContain(record.mpn)
      expect(wrapper.text()).toContain('已核验记录')
      expect(wrapper.text()).toContain(Object.keys(specs)[0])
      expect(wrapper.findAll('[data-testid="catalog-evidence"]')).toHaveLength(evidence.length)
      expect(wrapper.text()).toContain(evidence[0].coveredFields[0])
      expect(wrapper.find('[data-testid="catalog-advanced-details"]').attributes('open')).toBeUndefined()
      wrapper.unmount()
    }
  )

  it('renders IC specsSummary and displayFields in declared order with readonly boundary', () => {
    const mcu = catalogPairFixture('mcu', 0, {
      specsSummary: 'LQFP48 Cortex-M4F 256KB 72MHz',
      packageCode: 'LQFP48',
      displayFields: ['specs.coreArchitecture', 'specs.flashBytes', 'part.packageCode']
    })
    const wrapper = mount(CatalogRecordDetails, {
      props: { page: detailPage(mcu), loading: false, error: '' },
      global: { stubs }
    })
    expect(wrapper.find('[data-testid="ic-readonly-boundary"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="catalog-specs-summary"]').text()).toBe(
      'LQFP48 Cortex-M4F 256KB 72MHz'
    )
    const items = wrapper.find('[data-testid="ic-display-fields"]').findAll('.el-descriptions-item')
    expect(items.map((el) => el.text())).toEqual([
      '内核架构Cortex-M4F',
      'Flash 容量256KB',
      '封装LQFP48'
    ])
    wrapper.unmount()
  })

  it('omits trailing separators when document revision is null and collapses advanced drawer sections by default', () => {
    const pair = catalogPairFixture('resistor')
    const docs = pair.detail.documents as Array<Record<string, unknown>>
    docs[0].docNo = 'GR_QA-SP-001'
    docs[0].revision = null
    const wrapper = mount(CandidateDetails, {
      props: {
        decision: null,
        catalogDetails: {
          items: [
            {
              runId: 'test-run',
              candidateIdentity: pair.item.partKey,
              catalogIdentity: pair.item.partKey,
              localCatalogItem: pair.item,
              detail: pair.detail,
              rule: null,
              state: 'matched',
              fields: [{ field: 'resistanceOhm', rule: '100', fact: 100, state: 'matched' }],
              decision: null
            }
          ],
          totalCount: 1,
          offset: 0,
          catalogIdentityCount: 1
        }
      },
      global: { stubs }
    })
    const docMeta = wrapper.find('[data-testid="document-meta"]')
    expect(docMeta.text()).toBe('GR_QA-SP-001')
    expect(docMeta.text()).not.toContain('/')
    expect(docMeta.text()).not.toContain('·')
    expect(
      wrapper.find('[data-testid="catalog-advanced-details"]').attributes('open')
    ).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps exact custom keys and formatted custom parameter values from dynamic evidence', () => {
    const base = catalogPairFixture('resistor')
    const baseSpecs = (base.detail.record.specs ?? {}) as Record<string, unknown>
    const pair = catalogPairFixture('resistor', 0, {
      specs: {
        ...baseSpecs,
        customParams: [{ key: 'pulse_rating_10us', label: '脉冲额定', value: '3.5', unit: 'W' }]
      }
    })
    const wrapper = mount(CatalogRecordDetails, {
      props: { page: detailPage(pair), loading: false, error: '' },
      global: { stubs }
    })
    expect(wrapper.get('[data-testid="catalog-evidence"]').text()).toContain(
      'specs.customParams.pulse_rating_10us'
    )
    expect(wrapper.text()).toContain('脉冲额定 · 3.5 W')
    wrapper.unmount()
  })

  it('renders hostile document/locator text without opening or embedding it', () => {
    const pair = catalogPairFixture('resistor')
    const docs = pair.detail.documents as Array<Record<string, unknown>>
    const evidence = pair.detail.record.evidence as Array<Record<string, unknown>>
    docs[0].sourceUrl = 'javascript:alert(1)'
    evidence[0].locatorText = '<img src=x onerror=alert(1)>'
    const wrapper = mount(CatalogRecordDetails, {
      props: { page: detailPage(pair), loading: false, error: '' },
      global: { stubs }
    })
    expect(wrapper.find('img,iframe,script,a').exists()).toBe(false)
    expect(wrapper.text()).toContain('<img src=x onerror=alert(1)>')
    expect(wrapper.findAll('button')).toHaveLength(0)
    wrapper.unmount()
  })
})
