// @vitest-environment jsdom
import { clickButtonStub } from '../../support/element-stubs'
import { describe, expect, it } from 'vitest'
import { mount, shallowMount } from '@vue/test-utils'
import ElementPlus, { ElSelect } from 'element-plus'
import CategorySelectionPanel from '@/views/tools/part-number/panels/CategorySelectionPanel.vue'
import PowerSpecPanel from '@/views/tools/part-number/panels/PowerSpecPanel.vue'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import SmartSelectionPanel from '@/views/tools/part-number/panels/SmartSelectionPanel.vue'
import { parsedIdentityFromMatch } from '@/views/tools/part-number/panels/businessCandidateDisplay'
import type { CategoryRecentQuery } from '@/views/tools/part-number/sessionView'
import type { SpecFormState } from '@/views/tools/part-number/panels/spec-form-state'
import {
  decodeMaterialWorkspaceRoute,
  projectMaterialWorkspaceMode
} from '@/views/tools/part-number/materialWorkspaceNavigation'
import { createCandidateGroupView, type UiRun } from '@/views/tools/part-number/panels/ui-run'

const componentStubs = {
  SegmentedRadioGroup: false,
  ElButton: clickButtonStub(['text']),
  ElAutocomplete: true,
  ElInput: true,
  ElIcon: true,
  ElTooltip: {
    props: ['content'],
    template: '<span class="el-tooltip-stub" :data-tooltip-content="content"><slot /></span>'
  },
  ElEmpty: {
    props: ['description'],
    template: '<div class="el-empty-stub"><p>{{ description }}</p><slot /></div>'
  }
}

const emptyForm = (): SpecFormState => ({
  resistance: '',
  power: '',
  inductance: '',
  dcr: '',
  current: '',
  capacitance: '',
  voltage: '',
  dielectric: '',
  pkg: '',
  tolerance: '',
  series: ''
})

const completedRun = (overrides: Partial<UiRun['view']> = {}): UiRun => ({
  rowId: 'query',
  view: {
    id: 'run',
    inputEvidence: {},
    request: null,
    blocked: false,
    complete: true,
    totalCount: 0,
    availableCount: 0,
    opaqueCount: 0,
    evaluatedCount: 0,
    diagnostics: [],
    ruleEvidence: [],
    ...overrides
  },
  rows: [],
  offset: 0,
  totalCount: overrides.totalCount ?? 0,
  hasMore: false,
  hasPrevious: false,
  groupView: createCandidateGroupView(),
  manualChecks: new Map(),
  pageRevision: 0
})

describe('materialWorkspaceNavigation three-mode projection', () => {
  it('projects legacy and current URL queries with BOM priority and safe fallbacks', () => {
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({}))).toEqual({
      mainMode: 'smart'
    })
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'smart' }))).toEqual({
      mainMode: 'smart'
    })
    expect(
      projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'resistor' }))
    ).toEqual({
      mainMode: 'spec',
      specCategory: 'resistor'
    })
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'mlcc' }))).toEqual({
      mainMode: 'spec',
      specCategory: 'mlcc'
    })
    expect(
      projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'inductor' }))
    ).toEqual({
      mainMode: 'spec',
      specCategory: 'inductor'
    })
    expect(
      projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'inductor', fn: 'parse' }))
    ).toEqual({
      mainMode: 'smart',
      smartParseCategory: 'inductor'
    })
    // BOM 保持最高优先级
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ fn: 'bom' }))).toEqual({
      mainMode: 'bom'
    })
    expect(
      projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'resistor', fn: 'bom' }))
    ).toEqual({
      mainMode: 'bom'
    })
    // 非法、无上下文 parse、四类 IC、重复 query 安全回退
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ fn: 'parse' }))).toEqual({
      mainMode: 'smart'
    })
    expect(projectMaterialWorkspaceMode(decodeMaterialWorkspaceRoute({ view: 'mcu' }))).toEqual({
      mainMode: 'smart'
    })
    expect(
      projectMaterialWorkspaceMode(
        decodeMaterialWorkspaceRoute({ view: ['resistor', 'mlcc'] as unknown as string })
      )
    ).toEqual({
      mainMode: 'smart'
    })
    expect(
      projectMaterialWorkspaceMode(
        decodeMaterialWorkspaceRoute({
          view: 'resistor',
          fn: ['parse', 'parse'] as unknown as string
        })
      )
    ).toEqual({
      mainMode: 'spec',
      specCategory: 'resistor'
    })
  })
})

describe('CategorySelectionPanel unified spec match strip & guards', () => {
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    it.each(['fuzzy', 'parse'] as const)(
      'keeps ' + category + ' %s history usable across results',
      async (intent) => {
        const wrapper = shallowMount(SmartSelectionPanel, {
          global: { plugins: [ElementPlus], stubs: componentStubs },
          props: {
            intent,
            category,
            fuzzyCategory: category,
            parseCategory: category,
            run: null,
            submitted: '',
            rows: [],
            recentQueries: [{ label: 'Saved input', text: 'saved query' }]
          }
        })
        const history = () => wrapper.get('[data-testid="smart-recent-queries"]')
        expect(history().isVisible()).toBe(true)
        expect(wrapper.get('[data-testid="smart-empty-guide"]').isVisible()).toBe(true)
        await wrapper.setProps({ run: completedRun().view, submitted: 'different query' })
        expect(history().isVisible()).toBe(true)
        expect(wrapper.find('[data-testid="smart-empty-guide"]').exists()).toBe(false)
        await history().get('[data-testid="smart-clear-recent"]').trigger('click')
        expect(wrapper.emitted('clear-recent')).toEqual([[]])
        expect(wrapper.emitted('submit')).toBeUndefined()
        await history().get('.recent-query-chip').trigger('click')
        expect(wrapper.emitted('update:draft')).toEqual([['saved query']])
        expect(wrapper.emitted('submit')).toEqual([['saved query']])
        await wrapper.setProps({ busy: true })
        expect(history().get('.recent-query-chip').attributes('disabled')).toBeDefined()
        expect(
          history().get('[data-testid="smart-clear-recent"]').attributes('disabled')
        ).toBeDefined()
        wrapper.unmount()
      }
    )

    it(`keeps ${category} spec recent queries visible before and after results and reuses fields`, async () => {
      const fields = { ...emptyForm(), pkg: '0603', resistance: '10kΩ' }
      const recent: CategoryRecentQuery = {
        mode: 'match',
        label: '10kΩ 0603',
        fields
      }
      const wrapper = shallowMount(CategorySelectionPanel, {
        global: { plugins: [ElementPlus], stubs: componentStubs },
        props: {
          category,
          form: emptyForm(),
          run: null,
          submitted: '',
          recentQueries: [recent, { mode: 'fuzzy', label: 'Other mode', text: '10k' }]
        }
      })
      const history = () => wrapper.get('[data-testid="category-recent-queries"]')
      expect(history().isVisible()).toBe(true)
      expect(history().text()).not.toContain('Other mode')
      expect(wrapper.find('[data-testid="category-empty-guide"]').exists()).toBe(true)

      await wrapper.setProps({ run: completedRun(), submitted: '10kΩ 0603' })
      expect(history().isVisible()).toBe(true)
      expect(wrapper.find('[data-testid="category-empty-guide"]').exists()).toBe(false)
      await history().get('button').trigger('click')
      expect(wrapper.emitted('run-recent-spec')).toEqual([[fields]])
      await wrapper.setProps({ busy: true })
      expect(history().get('button').attributes('disabled')).toBeDefined()
      wrapper.unmount()
    })
  }

  it('renders single-row unified category strip with 3 interactive passives and 4 disabled reserved ICs', async () => {
    const wrapper = shallowMount(CategorySelectionPanel, {
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: {
        category: 'resistor',
        form: emptyForm(),
        run: null,
        submitted: ''
      }
    })
    expect(wrapper.find('[data-testid="category-recent-queries"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="spec-category-resistor"]').attributes('aria-checked')).toBe(
      'true'
    )
    await wrapper.get('[data-testid="spec-category-mlcc"]').trigger('click')
    expect(wrapper.emitted('select-category')).toEqual([['mlcc']])

    const reserved = wrapper.get('[data-testid="spec-category-reserved-ics"]')
    expect(reserved.text()).toContain('IC')
    for (const ic of ['mcu', 'charger'] as const) {
      const btn = wrapper.get(`[data-testid="spec-category-reserved-${ic}"]`)
      expect(btn.element.tagName).toBe('SPAN')
      expect(btn.attributes('aria-disabled')).toBe('true')
      await btn.trigger('click')
    }
    for (const category of ['dcdc', 'ldo'] as const) {
      const button = wrapper.get(`[data-testid="spec-category-reserved-${category}"]`)
      expect(button.attributes('disabled')).toBeUndefined()
      await button.trigger('click')
      expect(button.attributes('aria-pressed')).toBe('true')
    }
    expect(wrapper.emitted('select-category')).toEqual([['mlcc']])
    wrapper.unmount()
  })

  it('hides spec missing-spec feedback on blocked input, system error, catalog degradation, or opaque hit', async () => {
    const wrapper = shallowMount(CategorySelectionPanel, {
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: {
        category: 'mlcc',
        form: emptyForm(),
        run: completedRun(),
        submitted: '100nF 9999V'
      }
    })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(true)
    await wrapper.setProps({ run: completedRun({ complete: false, totalCount: null }) })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(false)
    await wrapper.setProps({ run: completedRun() })

    await wrapper.setProps({ run: completedRun({ blocked: true }) })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(false)

    await wrapper.setProps({ run: completedRun(), error: '系统错误' })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(false)

    await wrapper.setProps({ error: '', catalogDegraded: true })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(false)

    await wrapper.setProps({ catalogDegraded: false, run: completedRun({ opaqueCount: 1 }) })
    expect(wrapper.find('[data-testid="spec-feedback-missing-spec"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('SmartSelectionPanel three intents & missing-spec feedback guards', () => {
  it('switches intent and category scope cleanly without leaking feedback on parse/ambiguity/catalog failure', async () => {
    const wrapper = shallowMount(SmartSelectionPanel, {
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: {
        intent: 'auto',
        fuzzyCategory: 'inductor',
        parseCategory: 'auto',
        run: completedRun({ inputEvidence: { intent: 'DESCRIPTION_SPEC' } }).view,
        submitted: '不存在的器件',
        rows: [],
        category: 'inductor'
      }
    })
    expect(wrapper.find('[data-testid="smart-fuzzy-category-group"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="smart-parse-category-group"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(true)
    await wrapper.setProps({ run: completedRun({ complete: false, totalCount: null }).view })
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)
    await wrapper.setProps({ run: completedRun().view })

    // 库读取失败或系统错误时绝不误显反馈缺失规格
    await wrapper.setProps({ catalogDegraded: true })
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)
    await wrapper.setProps({ catalogDegraded: false, error: 'worker-failed' })
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)

    // 身份歧义或 PN_ONLY 绝不误显反馈缺失规格
    await wrapper.setProps({
      error: '',
      run: completedRun({
        blocked: true,
        inputEvidence: { intent: 'PN_ONLY' },
        ruleEvidence: [
          { status: 'ambiguous', partNumber: 'LQH32PN100MGR0', matches: [], diagnostics: [] }
        ] as never
      }).view
    })
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)

    // 切至指定品类模糊检索 -> 展示品类范围与未阻断 0 候选反馈入口
    await wrapper.setProps({
      intent: 'fuzzy',
      fuzzyCategory: 'inductor',
      run: completedRun({ inputEvidence: { intent: 'KEYWORD_SEARCH' } }).view,
      submitted: '10uH 999A'
    })
    expect(wrapper.find('[data-testid="smart-fuzzy-category-group"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="fuzzy-feedback-missing-spec"]').exists()).toBe(true)

    // 切至显式料号解析 -> 展示解析范围，永不渲染反馈缺失规格按钮
    await wrapper.setProps({
      intent: 'parse',
      parseCategory: 'inductor',
      run: completedRun({ blocked: false }).view,
      submitted: 'UNKNOWN-PN'
    })
    expect(wrapper.find('[data-testid="smart-parse-category-group"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="fuzzy-feedback-missing-spec"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('normalizes manufacturer display in parsedIdentityFromMatch without modifying frozen rule data', () => {
    const view = parsedIdentityFromMatch({
      partNumber: 'GR0603F10KT5G00',
      manufacturer: 'GaintOhm (鼎声)',
      category: 'resistor',
      series: 'GR 厚膜电阻',
      parameters: [
        { name: '厂商', value: 'GaintOhm (鼎声)', description: '' },
        { name: '阻值', value: '10kΩ', description: '' }
      ]
    } as never)
    expect(view?.manufacturer).toBe('GiantOhm（鼎声微电）')
    expect(view?.params.find((p) => p.name === '厂商')?.value).toBe('GiantOhm（鼎声微电）')
  })
})

it('filters synthetic power records without treating a matching specification as trust', async () => {
  const item = (
    mpn: string,
    maximum: number,
    status: 'verified' | 'tombstone'
  ): LocalCatalogItem => ({
    partKey: mpn,
    packageId: 'synthetic',
    version: '1.0',
    archiveSha256: '0'.repeat(64),
    usage: 'selection',
    origin: 'external',
    record: {
      mfr: 'synthetic',
      mpn,
      schemaKey: 'dcdc',
      status,
      specs: { inputVoltageMinV: 1, inputVoltageMaxV: maximum }
    }
  })
  const items = [
    item('DEMO-MATCH', 5, 'verified'),
    item('DEMO-TOO-SMALL', 2, 'verified'),
    item('DEMO-REMOVED', 5, 'tombstone')
  ]
  const wrapper = mount(PowerSpecPanel, { props: { category: 'dcdc', items } })
  await wrapper.get('[data-testid="power-field-inputMax"]').setValue('3000mV')
  await wrapper.get('form').trigger('submit')
  const results = wrapper.get('[data-testid="power-results"]')
  expect(results.text()).toContain('DEMO-MATCH')
  expect(results.text()).toContain('仅供参考')
  expect(results.text()).toContain('未核验')
  expect(results.text()).not.toContain('DEMO-TOO-SMALL')
  expect(results.text()).not.toContain('DEMO-REMOVED')
  await results.get('[data-testid="power-detail-btn"]').trigger('click')
  expect(wrapper.emitted('detail')).toHaveLength(1)
  await results.get('[data-testid="power-select-btn"]').trigger('click')
  expect(wrapper.emitted('select')).toHaveLength(1)
  await wrapper.setProps({ items: [] })
  expect(wrapper.find('[data-testid="power-results"]').exists()).toBe(false)
  wrapper.unmount()
})

it('hides passive paging and error beneath power filter and resets activePower on external category navigation', async () => {
  const wrapper = shallowMount(CategorySelectionPanel, {
    global: { plugins: [ElementPlus], stubs: componentStubs },
    props: {
      category: 'resistor',
      form: emptyForm(),
      run: { ...completedRun({ totalCount: 40, availableCount: 40 }), hasMore: true },
      submitted: '10kΩ',
      error: 'passive-error'
    }
  })
  expect(wrapper.find('.panel-error').exists()).toBe(true)
  expect(wrapper.findComponent({ name: 'CandidatePoolPaging' }).exists()).toBe(true)
  await wrapper.get('[data-testid="spec-category-reserved-dcdc"]').trigger('click')
  expect(
    wrapper.get('[data-testid="spec-category-reserved-dcdc"]').attributes('aria-pressed')
  ).toBe('true')
  expect(wrapper.attributes('data-category')).toBe('dcdc')
  expect(wrapper.find('.panel-error').exists()).toBe(false)
  expect(wrapper.findComponent({ name: 'CandidatePoolPaging' }).exists()).toBe(false)
  await wrapper.setProps({ category: 'mlcc' })
  expect(wrapper.attributes('data-category')).toBe('mlcc')
  expect(
    wrapper.get('[data-testid="spec-category-reserved-dcdc"]').attributes('aria-pressed')
  ).toBe('false')
  expect(wrapper.find('.panel-error').exists()).toBe(true)
  wrapper.unmount()
})

it('suggests a package only for a completed empty capacitance-only MLCC query without mutating the draft', async () => {
  const request = { category: 'mlcc' as const, coreValue: 100e-9, capability: {}, textTokens: [] }
  const form = emptyForm()
  const wrapper = shallowMount(CategorySelectionPanel, {
    global: { plugins: [ElementPlus], stubs: componentStubs },
    props: { category: 'mlcc', form, run: completedRun({ request }), submitted: '100nF' }
  })
  expect(wrapper.get('[data-testid="mlcc-package-suggestion"]').text()).toContain('0603')
  expect(wrapper.emitted('field')).toBeUndefined()
  expect(form.pkg).toBe('')
  await wrapper.setProps({ run: completedRun({ request: { ...request, dielectric: 'X7R' } }) })
  expect(wrapper.find('[data-testid="mlcc-package-suggestion"]').exists()).toBe(false)
  await wrapper.setProps({ run: completedRun({ request, complete: false, totalCount: null }) })
  expect(wrapper.find('[data-testid="mlcc-package-suggestion"]').exists()).toBe(false)
  wrapper.unmount()
})

describe('Smart selection stable input and keyboard groups', () => {
  it('exposes one tab stop per Smart radio group and follows keyboard selection without mixing intents', async () => {
    const wrapper = mount(SmartSelectionPanel, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: {
        intent: 'auto',
        fuzzyCategory: 'mlcc',
        parseCategory: 'auto',
        category: null,
        run: null,
        submitted: '',
        rows: []
      }
    })
    try {
      const intent = () =>
        wrapper.get('[data-testid="smart-intent-group"]').findAll('[role="radio"]')
      expect(intent().map((button) => button.attributes('tabindex'))).toEqual(['0', '-1', '-1'])
      const auto = intent()[0]
      await auto.trigger('keydown', { key: 'ArrowRight', isComposing: true })
      expect(wrapper.emitted('update:intent')).toBeUndefined()
      await auto.trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.emitted('update:intent')).toEqual([['fuzzy']])
      expect(document.activeElement).toBe(intent()[1].element)
      await wrapper.setProps({ intent: 'fuzzy' })
      const fuzzy = () =>
        wrapper.get('[data-testid="smart-fuzzy-category-group"]').findAll('[role="radio"]')
      expect(fuzzy().map((button) => button.attributes('tabindex'))).toEqual(['-1', '0', '-1'])
      await fuzzy()[1].trigger('keydown', { key: 'End' })
      expect(wrapper.emitted('update:fuzzy-category')).toEqual([['inductor']])
      expect(document.activeElement).toBe(fuzzy()[2].element)
      await wrapper.setProps({ intent: 'parse' })
      const scope = wrapper
        .get('[data-testid="smart-parse-category-group"]')
        .findAll('[role="radio"]')
      expect(scope.map((button) => button.attributes('tabindex'))).toEqual(['0', '-1', '-1', '-1'])
      await scope[0].trigger('keydown', { key: 'ArrowLeft' })
      expect(wrapper.emitted('update:parse-category')).toEqual([['inductor']])
    } finally {
      wrapper.unmount()
    }
  })
  it('supports a one-stop specification category group and arrow navigation', async () => {
    const wrapper = mount(CategorySelectionPanel, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: { category: 'resistor', form: emptyForm(), run: null, submitted: '' }
    })
    try {
      const buttons = wrapper.findAll('[role="radiogroup"] [role="radio"]')
      expect(buttons.map((button) => button.attributes('tabindex'))).toEqual(['0', '-1', '-1'])
      await buttons[0].trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.emitted('select-category')).toEqual([['mlcc']])
      expect(document.activeElement).toBe(buttons[1].element)
    } finally {
      wrapper.unmount()
    }
  })
  it('places the read-only result flow after the input and hides only the duplicate visible query while keeping copy', async () => {
    const query = '10kΩ 0603'
    const wrapper = mount(SmartSelectionPanel, {
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: {
        intent: 'auto',
        draft: query,
        category: 'resistor',
        run: completedRun().view,
        submitted: query,
        rows: []
      },
      slots: { 'after-input': '<div data-testid="read-only-slot">Readonly synthetic record</div>' }
    })
    try {
      const input = wrapper.get('.smart-input')
      const after = wrapper.get('[data-testid="read-only-slot"]')
      expect(
        input.element.compareDocumentPosition(after.element) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      const source = wrapper.get('[data-testid="smart-request-source"]')
      expect(source.text()).not.toContain(query)
      expect(source.find('button').attributes('aria-label')).toContain(query)
      await wrapper.setProps({ draft: query + ' ' })
      const whitespaceChanged = wrapper.get('[data-testid="smart-committed-source"]')
      expect(whitespaceChanged.get('.smart-request-text').element.textContent).toBe(query)
      expect(whitespaceChanged.get('button').attributes('aria-label')).toContain(query)
      await wrapper.setProps({ draft: query })
      expect(
        wrapper.get('[data-testid="smart-request-source"]').find('.smart-request-text').exists()
      ).toBe(false)
      await wrapper.setProps({ draft: 'different unsubmitted query' })
      const committed = wrapper.get('[data-testid="smart-committed-source"]')
      expect(committed.text()).toContain(query)
      expect(committed.text()).not.toContain('different unsubmitted query')
    } finally {
      wrapper.unmount()
    }
  })
})

it.each(['0603', '1808', '2220', '01005'])(
  'submits the real MLCC package control %s without unresolved components',
  async (pkg) => {
    const { default: SpecForm } = await import('@/views/tools/part-number/panels/SpecForm.vue')
    const { understandBusinessForm } = await import(
      '@/features/materials/part-number/input-understanding'
    )
    const warnings: string[] = []
    const wrapper = mount(SpecForm, {
      attachTo: document.body,
      global: {
        plugins: [ElementPlus],
        config: { warnHandler: (message) => warnings.push(message) }
      },
      props: { category: 'mlcc', form: { ...emptyForm(), capacitance: '100nF' } }
    })
    try {
      const control = wrapper
        .findAllComponents(ElSelect)
        .find((c) => c.props('placeholder')?.includes('0603'))
      expect(control).toBeDefined()
      await control!.get('.el-select__wrapper').trigger('click')
      const option = Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(
        (el) => el.textContent?.trim() === pkg
      )
      expect(option).toBeDefined()
      ;(option as HTMLElement).click()
      await wrapper.vm.$nextTick()
      expect(wrapper.emitted('field')).toContainEqual(['pkg', pkg])
      const result = understandBusinessForm({
        category: 'mlcc',
        fields: {
          capacitance: '100nF',
          package: pkg,
          voltage: '',
          dielectric: '',
          tolerance: '',
          raw: ''
        }
      })
      expect(result.request?.package).toBe(pkg)
      expect(result.requestErrors).toEqual([])
      expect(warnings.filter((w) => w.includes('Failed to resolve component'))).toEqual([])
    } finally {
      wrapper.unmount()
    }
  }
)

it.each(['resistor', 'mlcc', 'inductor'] as const)(
  'submits each rendered %s package, tolerance and dielectric option as a real request',
  async (category) => {
    const { default: SpecForm } = await import('@/views/tools/part-number/panels/SpecForm.vue')
    const { ElOption } = await import('element-plus')
    const { understandBusinessForm } = await import(
      '@/features/materials/part-number/input-understanding'
    )
    const form = {
      ...emptyForm(),
      resistance: category === 'resistor' ? '10kΩ' : '',
      capacitance: category === 'mlcc' ? '100nF' : '',
      inductance: category === 'inductor' ? '10uH' : ''
    }
    const wrapper = mount(SpecForm, {
      attachTo: document.body,
      global: { plugins: [ElementPlus] },
      props: { category, form }
    })
    try {
      const selectFields = wrapper.findAllComponents(ElSelect).flatMap((control) => {
        const label = control.element
          .closest('.el-form-item')
          ?.querySelector('.el-form-item__label')
          ?.textContent?.trim()
        const field =
          label === '封装'
            ? 'pkg'
            : label === '精度'
              ? 'tolerance'
              : label === '介质'
                ? 'dielectric'
                : undefined
        return field ? [{ control, field }] : []
      })
      expect(selectFields.map((item) => item.field)).toEqual(
        category === 'mlcc' ? ['pkg', 'tolerance', 'dielectric'] : ['pkg', 'tolerance']
      )
      for (const { control, field } of selectFields) {
        if (field === 'pkg' && category === 'inductor') continue // its editable metric input is tested independently
        const options = control.findAllComponents(ElOption).filter((o) => o.props('value') !== '')
        const values = options.map((o) => String(o.props('value')))
        expect(values.length).toBe(
          field === 'pkg'
            ? category === 'mlcc'
              ? 12
              : 9
            : field === 'dielectric'
              ? 13
              : category === 'mlcc'
                ? 9
                : category === 'resistor'
                  ? 4
                  : 2
        )
        if (field === 'pkg' && category === 'resistor')
          expect(values).toEqual([
            '0201',
            '0402',
            '0603',
            '0805',
            '1206',
            '1210',
            '1812',
            '2010',
            '2512'
          ])
        if (field === 'pkg' && category === 'mlcc')
          expect(values).toEqual(expect.arrayContaining(['01005', '1808', '2220']))
        if (field === 'tolerance' && category === 'resistor') expect(values).not.toContain('±2%')
        for (const option of options) {
          const value = String(option.props('value'))
          await control.get('.el-select__wrapper').trigger('click')
          await option.trigger('click')
          expect(wrapper.emitted('field')?.at(-1)).toEqual([field, value])
          const next = { ...form, [field]: value }
          await wrapper.setProps({ form: next })
          await wrapper.get('button.el-button--primary').trigger('click')
          expect(wrapper.emitted('match')?.at(-1)).toEqual([])
          const common = { package: next.pkg, tolerance: next.tolerance, raw: '' }
          const result =
            category === 'resistor'
              ? understandBusinessForm({
                  category,
                  fields: {
                    ...common,
                    resistance: next.resistance,
                    power: '',
                    voltage: '',
                    series: ''
                  }
                })
              : category === 'mlcc'
                ? understandBusinessForm({
                    category,
                    fields: {
                      ...common,
                      capacitance: next.capacitance,
                      dielectric: next.dielectric,
                      voltage: ''
                    }
                  })
                : understandBusinessForm({
                    category,
                    fields: { ...common, inductance: next.inductance, current: '', dcr: '' }
                  })
          expect(result.requestErrors).toEqual([])
          expect(
            field === 'pkg'
              ? result.request?.package
              : field === 'dielectric'
                ? result.request?.dielectric
                : result.request?.capability.tolerance
          ).toBe(value)
          await wrapper.setProps({ form })
        }
      }
    } finally {
      wrapper.unmount()
    }
  }
)

describe('controlled segmented radios emit only real changes', () => {
  it('does not emit repeated intent, fuzzy or parse updates on selected clicks and Home/End', async () => {
    const wrapper = mount(SmartSelectionPanel, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: { intent: 'auto', fuzzyCategory: 'resistor', parseCategory: 'auto',
        category: null, run: null, submitted: '', rows: [] }
    })
    try {
      const auto = wrapper.get('[data-testid=smart-intent-auto]')
      await auto.trigger('click')
      await auto.trigger('keydown', { key: 'Home' })
      expect(wrapper.emitted('update:intent')).toBeUndefined()
      await auto.trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.emitted('update:intent')).toEqual([['fuzzy']])
      await wrapper.setProps({ intent: 'fuzzy' })
      const resistor = wrapper.get('[data-testid=smart-fuzzy-cat-resistor]')
      await resistor.trigger('click')
      await resistor.trigger('keydown', { key: 'Home' })
      expect(wrapper.emitted('update:fuzzy-category')).toBeUndefined()
      await resistor.trigger('keydown', { key: 'End' })
      expect(wrapper.emitted('update:fuzzy-category')).toEqual([['inductor']])
      await wrapper.setProps({ fuzzyCategory: 'inductor', intent: 'parse', parseCategory: 'inductor' })
      const inductor = wrapper.get('[data-testid=smart-parse-cat-inductor]')
      await inductor.trigger('click')
      await inductor.trigger('keydown', { key: 'End' })
      expect(wrapper.emitted('update:parse-category')).toBeUndefined()
      await inductor.trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.emitted('update:parse-category')).toEqual([['auto']])
      expect(wrapper.emitted('update:fuzzy-category')).toEqual([['inductor']])
    } finally { wrapper.unmount() }
  })

  it('keeps the previous passive as a single unchecked tab stop during power filtering and permits its actual re-selection', async () => {
    const wrapper = mount(CategorySelectionPanel, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: componentStubs },
      props: { category: 'resistor', form: emptyForm(), run: null, submitted: '' }
    })
    try {
      const resistor = wrapper.get('[data-testid=spec-category-resistor]')
      await resistor.trigger('click')
      expect(wrapper.emitted('select-category')).toBeUndefined()
      await wrapper.get('[data-testid=spec-category-reserved-dcdc]').trigger('click')
      expect(wrapper.get('[data-testid=spec-category-reserved-dcdc]').attributes('aria-pressed')).toBe('true')
      const group = wrapper.get('[role=radiogroup]')
      expect(group.findAll('[role=radio]').map((b) => b.attributes('aria-checked'))).toEqual(['false','false','false'])
      expect(group.findAll('[role=radio]').map((b) => b.attributes('tabindex'))).toEqual(['0','-1','-1'])
      await resistor.trigger('keydown', { key: 'Home' })
      expect(wrapper.emitted('select-category')).toEqual([['resistor']])
      expect(resistor.attributes('aria-checked')).toBe('true')
      expect(wrapper.get('[data-testid=spec-category-reserved-dcdc]').attributes('aria-pressed')).toBe('false')
      await resistor.trigger('keydown', { key: 'Home' })
      expect(wrapper.emitted('select-category')).toEqual([['resistor']])
      expect(wrapper.get('[data-testid=spec-category-reserved-mcu]').attributes('aria-disabled')).toBe('true')
    } finally { wrapper.unmount() }
  })
})
