import { ElMessageBox } from 'element-plus'
import { clearCalculatorLinkage, startCalculatorToSelectionLinkage } from '@/features/materials/calculator-linkage'
import { it, expect, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { getMaterialService } from '@/features/materials/application-service'
import { getCatalogApplication } from '@/features/catalog'
import { catalogFactsFromPairs, catalogPairFixture } from '../../catalog/record-fixture'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { type BusinessRunView } from '@/features/materials/engine'
import { materialSessionView } from '@/views/tools/part-number/sessionView'
import { mocks, completedView, mountPage, deferred } from './workbench'
import { installPagedCandidates, openMlccQuery } from './candidate-pages'

export function selectionModesCases(): void {
  it('roves the main navigation focus without changing the deep link or draft until explicit activation', async () => {
    const page = await mountPage('/?view=smart')
    const views = ['smart', 'spec', 'bom'] as const
    const tabs = views.map((name) =>
      page.get<HTMLButtonElement>(`[data-testid="material-tab-${name}"]`)
    )
    const input = page.get<HTMLTextAreaElement>('[data-testid="material-view-smart"] textarea')
    await input.setValue('retain this draft')
    const route = () => page.vm.$router.currentRoute.value.fullPath
    const initial = route()
    const selected = (index: number) =>
      expect(tabs.map((tab) => tab.attributes('aria-selected'))).toEqual(
        tabs.map((_, i) => String(i === index))
      )
    const focused = (index: number) => {
      expect(document.activeElement).toBe(tabs[index].element)
      expect(tabs.map((tab) => tab.element.tabIndex)).toEqual(
        tabs.map((_, i) => (i === index ? 0 : -1))
      )
    }
    selected(0)
    tabs[0].element.focus()
    await tabs[0].trigger('keydown', { key: 'ArrowLeft' })
    focused(2)
    selected(0)
    expect(route()).toBe(initial)
    for (const ignored of [{ ctrlKey: true }, { shiftKey: true }, { isComposing: true }]) {
      await tabs[2].trigger('keydown', { key: 'ArrowRight', ...ignored })
      focused(2)
      expect(route()).toBe(initial)
    }
    await tabs[2].trigger('keydown', { key: 'Home' })
    focused(0)
    await tabs[0].trigger('keydown', { key: 'ArrowRight' })
    focused(1)
    selected(0)
    expect(route()).toBe(initial)
    expect(input.element.value).toBe('retain this draft')
    expect(page.find('[data-testid="material-view-spec"]').exists()).toBe(false)
    input.element.focus()
    await flushPromises()
    expect(tabs.map((tab) => tab.element.tabIndex)).toEqual([0, -1, -1])
    tabs[1].element.focus()
    await tabs[1].trigger('click')
    await flushPromises()
    selected(1)
    expect(route()).not.toBe(initial)
    expect(page.get('#material-panel-spec').attributes('aria-labelledby')).toBe('material-tab-spec')
    await tabs[0].trigger('click')
    await flushPromises()
    selected(0)
    expect(input.element.value).toBe('retain this draft')
    expect(mocks.computation.run).not.toHaveBeenCalled()
  })

  it('智能料号和显式解析只复制已提交电阻的四字段，保留零阻且不带车规后缀', async () => {
    const pn = 'AG0603F0RT5G00'
    const rule = parseBusinessPartNumber({ kind: 'parse', partNumber: pn })
    expect(rule.status).toBe('matched')
    mocks.computation.run.mockImplementation(async ({ id }) => ({
      ...completedView(), id, inputEvidence: { intent: 'PN_ONLY' }, ruleEvidence: [rule]
    }))
    const page = await mountPage()
    const smart = page.get('[data-testid="material-view-smart"]')
    for (const label of ['查询', '解析']) {
      if (label === '解析') await smart.get('[data-testid="smart-intent-parse"]').trigger('click')
      const input = smart.get('textarea[aria-label="智能选型输入"]')
      await input.setValue(pn)
      await smart.findAll('button').find(b => b.text() === label)!.trigger('click')
      const description = '[data-testid="resistor-parse-description"]'
      await vi.waitFor(() => expect(smart.get(description).text()).toBe('0603 0Ω ±1% 1/10W'))
      expect(smart.find('[data-testid="resistor-parse-missing"]').exists()).toBe(false)
      await input.setValue('未提交的新草稿')
      await smart.get('[aria-label="复制标准描述"]').trigger('click')
      await smart.get(description).trigger('dblclick')
    }
    expect(mocks.clipboard.mock.calls).toEqual(Array(4).fill(['0603 0Ω ±1% 1/10W']))
  })

  it('电阻缺项仅作提示，四项全缺时禁止回退到其他参数或显示复制按钮', async () => {
    const pn = 'GR0603F10KT5G00'
    const rule = parseBusinessPartNumber({ kind: 'parse', partNumber: pn })
    const match = rule.matches[0]
    const partial = [
      { name: '包装', value: '卷装', description: '' },
      { name: '阻值', value: '10.00 kΩ', description: '' },
      { name: '功率', value: '?', description: '' }
    ]
    let parameters = partial
    mocks.computation.run.mockImplementation(async ({ id }) => ({
      ...completedView(), id, inputEvidence: { intent: 'PN_ONLY' },
      ruleEvidence: [{ ...rule, matches: [{ ...match, parameters }] }]
    }))
    const page = await mountPage()
    const smart = page.get('[data-testid="material-view-smart"]')
    const submit = async () => {
      await smart.get('textarea[aria-label="智能选型输入"]').setValue(pn)
      await smart.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    }
    const missing = '[data-testid="resistor-parse-missing"]'
    const copy = '[aria-label="复制标准描述"]'
    await submit()
    await vi.waitFor(() => expect(smart.get(missing).text()).toBe('未提供：封装、精度、功率'))
    await smart.get(copy).trigger('click')
    expect(mocks.clipboard).toHaveBeenCalledWith('10kΩ')
    parameters = [partial[0]]
    await submit()
    await vi.waitFor(() => expect(smart.get(missing).text()).toBe('未提供：封装、阻值、精度、功率'))
    expect(smart.find('[data-testid="resistor-parse-description"]').exists()).toBe(false)
    expect(smart.find(copy).exists()).toBe(false)
  })

  it('publishes an in-flight smart result and its history to the original intent', async () => {
    const page = await mountPage()
    const view = materialSessionView(getMaterialService().workspace)
    const smart = page.get('[data-testid="material-view-smart"]')
    await smart.get('textarea[aria-label="智能选型输入"]').setValue('10kΩ')
    await smart.findAll('button').find((button) => button.text() === '查询')!.trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(1))
    view.smartMode.intent = 'parse'
    view.smartParseDraft.value = 'untouched'
    mocks.resolveGate({ ...completedView() })
    await vi.waitFor(() => expect(view.smartRun.value).not.toBeNull())
    expect(view.smartRecentQueries.value).toEqual([{ label: '10kΩ', text: '10kΩ' }])
    expect(view.smartParseRun.value).toBeNull()
    expect(view.smartParseRecentQueries.value).toEqual([])
    expect(view.smartParseDraft.value).toBe('untouched')
  })

  it('keeps the five most recent distinct smart queries in replay order', async () => {
    mocks.computation.run.mockImplementation(async ({ id }) => ({ ...completedView(), id }))
    const page = await mountPage()
    const view = materialSessionView(getMaterialService().workspace)
    const smart = page.get('[data-testid="material-view-smart"]')
    const submit = smart.findAll('button').find((button) => button.text() === '查询')!
    for (const value of [1, 2, 3, 4, 5, 6, 3]) {
      await smart.get('textarea[aria-label="智能选型输入"]').setValue(value + 'kΩ')
      await submit.trigger('click')
      await flushPromises()
    }
    expect(view.smartRecentQueries.value.map((entry) => entry.label))
      .toEqual(['3kΩ', '6kΩ', '5kΩ', '4kΩ', '2kΩ'])
    expect(view.smartParseRecentQueries.value).toEqual([])
    page.unmount()
  })

  it.each(['cancel', 'confirm'])('consumes a conflicting calculator handoff once on %s', async choice => {
    mocks.computation.run.mockImplementation(async ({ id }) => ({ ...completedView(), id }))
    const page = await mountPage()
    const view = materialSessionView(getMaterialService().workspace)
    Object.assign(view.forms.inductor, { inductance: '22uH', pkg: '0603' })
    const original = { ...view.forms.inductor }
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
    if (choice === 'cancel') confirm.mockRejectedValueOnce('cancel')
    else confirm.mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>)
    try {
      const handoff = await startCalculatorToSelectionLinkage({
        calculatorId: 'buck-calculator',
        calculatorName: 'Buck',
        calculatorRoute: '/tools/circuit-calc/buck',
        slotKey: 'l',
        slotLabel: '电感 L',
        category: 'inductor',
        formFields: { inductance: '10uH' },
        expectedReverseFields: ['inductance'],
        summaryNote: '10uH',
        snapshot: {
          calculatorId: 'buck-calculator', savedAt: 1, conditions: {}, chip: {}, parts: {}, boundParts: {}
        },
        navigator: vi.fn()
      })
      await flushPromises()
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(handoff.consumed).toBe(true)
      expect(view.categoryDrafts.inductor.recentQueries).toEqual([])
      if (choice === 'cancel') {
        expect(view.forms.inductor).toEqual(original)
        expect(mocks.computation.run).not.toHaveBeenCalled()
      } else {
        // The selection consumer canonicalizes the submitted unit, never the calculator handoff.
        expect(handoff.formFields.inductance).toBe('10uH')
        expect(view.forms.inductor).toEqual({ ...original, inductance: '10μH', pkg: '' })
        expect(mocks.computation.run).toHaveBeenCalledTimes(1)
        expect(mocks.computation.run.mock.calls[0][0].input).toMatchObject({
          kind: 'form', input: { category: 'inductor', fields: { inductance: '10μH', package: '' } }
        })
      }
    } finally {
      confirm.mockRestore()
      clearCalculatorLinkage(true)
      page.unmount()
    }
  })

  it('converges top-level tabs to 3 items and keeps underlying engine intents, drafts, runs and recent queries strictly isolated', async () => {
    mocks.computation.run.mockImplementation(async (run: { id: string; input: { kind: string; category?: string } }) => ({
      ...completedView(),
      id: run.id,
      request: {
        category: run.input.category ?? 'resistor',
        textTokens: [],
        capability: {}
      } as BusinessRunView['request'],
      inputEvidence: { kind: run.input.kind, intent: 'DESCRIPTION_SPEC' }
    }))

    const page = await mountPage()
    const navTabs = page.findAll('.ps-workspace-nav [role="tab"]')
    expect(navTabs.map((tab) => tab.text())).toEqual(['智能选型', '规格匹配', 'BOM 批量匹配'])

    const smart = page.get('[data-testid="material-view-smart"]')
    const textarea = () => smart.get('textarea[aria-label="智能选型输入"]')

    // 1. 智能选型自动识别 -> kind: 'smart'
    await textarea().setValue('0402 56kΩ ±5% 1/16W')
    await smart.findAll('button').find((b) => b.text() === '查询')!.trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(1))
    expect(mocks.computation.run.mock.calls[0][0].input).toEqual({
      kind: 'smart',
      text: '0402 56kΩ ±5% 1/16W'
    })

    // 2. 切至电感固定品类模糊检索 -> kind: 'text' + category: 'inductor'，草稿独立且不污染自动识别
    await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
    await smart.get('[data-testid="smart-fuzzy-cat-inductor"]').trigger('click')
    expect((textarea().element as HTMLTextAreaElement).value).toBe('')
    await textarea().setValue('10uH 999A')
    await smart.findAll('button').find((b) => b.text() === '搜索')!.trigger('click')
    await vi.waitFor(() => expect(smart.find('[data-testid="fuzzy-source"]').exists()).toBe(true))
    expect(mocks.computation.run).toHaveBeenCalledTimes(2)
    expect(mocks.computation.run.mock.calls[1][0].input).toEqual({
      kind: 'text',
      text: '10uH 999A',
      category: 'inductor'
    })
    expect(smart.get('[data-testid="smart-recent-queries"]').text()).toContain('10uH 999A')

    // 3. 切至显式料号解析（不限品类 & 指定电阻）-> 走 kind: 'parse'，草稿/结果各自独立
    await smart.get('[data-testid="smart-intent-parse"]').trigger('click')
    expect((textarea().element as HTMLTextAreaElement).value).toBe('')
    // 点选默认快捷示例不写入最近查询
    await smart.get('[data-testid="smart-empty-guide"] button').trigger('click')
    await vi.waitFor(() => expect(smart.find('[data-testid="parse-source"]').exists()).toBe(true))
    expect(mocks.computation.run).toHaveBeenCalledTimes(3)
    expect(mocks.computation.run.mock.calls[2][0].input).toEqual({
      kind: 'parse',
      partNumber: 'GR0603F10KT5G00'
    })
    expect(smart.find('[data-testid="smart-recent-queries"]').exists()).toBe(false)

    // 切至指定电阻解析并手工提交 -> 走 kind: 'parse' + category: 'resistor' 并记录最近解析
    await smart.get('[data-testid="smart-parse-cat-resistor"]').trigger('click')
    expect((textarea().element as HTMLTextAreaElement).value).toBe('')
    await textarea().setValue('RC0603FR-0710KL')
    await smart.findAll('button').find((b) => b.text() === '解析')!.trigger('click')
    await vi.waitFor(() =>
      expect(smart.get('[data-testid="parse-source"] button').attributes('aria-label')).toContain('RC0603FR-0710KL')
    )
    expect(mocks.computation.run).toHaveBeenCalledTimes(4)
    expect(mocks.computation.run.mock.calls[3][0].input).toEqual({
      kind: 'parse',
      partNumber: 'RC0603FR-0710KL',
      category: 'resistor'
    })
    expect(smart.get('[data-testid="smart-recent-queries"]').text()).toContain('RC0603FR-0710KL')

    // 4. 切回自动识别与电感模糊 -> 各自完整恢复独立草稿与结果
    await smart.get('[data-testid="smart-intent-auto"]').trigger('click')
    expect((textarea().element as HTMLTextAreaElement).value).toBe('0402 56kΩ ±5% 1/16W')
    expect(smart.get('[data-testid="smart-request-source"] button').attributes('aria-label')).toContain('0402 56kΩ ±5% 1/16W')

    await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
    expect((textarea().element as HTMLTextAreaElement).value).toBe('10uH 999A')
    expect(smart.get('[data-testid="fuzzy-source"] button').attributes('aria-label')).toContain('10uH 999A')
  })

  it('distinguishes specification draft fields even when their joined display text collides', async () => {
    mocks.computation.run.mockImplementation(async ({ id }) => ({ ...completedView(), id }))
    const page = await mountPage('/?view=resistor')
    const service = getMaterialService()
    const view = materialSessionView(service.workspace)
    const spec = page.get('[data-testid="material-view-spec"]')
    Object.assign(view.forms.resistor, { resistance: '10kΩ', pkg: '0603' })
    await spec.findAll('button').find(button => button.text() === '匹配选型')!.trigger('click')
    await vi.waitFor(() => expect(view.categoryRuns.resistor.match).toBeTruthy())
    const oldRun = view.categoryRuns.resistor.match!
    const source = () => spec.get('[data-testid="spec-source"]')
    expect(view.categorySubmitted.resistor.match).toBe('10kΩ 0603')
    expect(service.workspace.row(oldRun.rowId)?.source.input).toMatchObject({
      kind: 'form', input: { category: 'resistor', fields: { resistance: '10kΩ', package: '0603' } }
    })
    expect(source().text()).toContain('当前输入的结果')
    expect(source().find('.smart-request-text').exists()).toBe(false)
    Object.assign(view.forms.resistor, { resistance: '10kΩ 0603', pkg: '' })
    await flushPromises()
    expect([view.forms.resistor.resistance, view.forms.resistor.pkg].filter(Boolean).join(' ')).toBe(
      view.categorySubmitted.resistor.match
    )
    expect(source().text()).toContain('结果对应已提交输入')
    expect(source().get('.smart-request-text').element.textContent).toBe('10kΩ 0603')
    expect(view.categoryRuns.resistor.match).toBe(oldRun)
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    await source().get('button').trigger('click')
    expect(mocks.clipboard).toHaveBeenCalledWith('10kΩ 0603')
    Object.assign(view.forms.resistor, { resistance: '10kΩ', pkg: '0603' })
    await flushPromises()
    expect(source().find('.smart-request-text').exists()).toBe(false)
  })

  it.each(['smart', 'fuzzy', 'parse-auto', 'parse-category', 'spec'] as const)(
    'keeps the previous %s submitted criteria and result through a held or failing initial page; publishes the next only on success',
    async mode => {
      installPagedCandidates()
      const page = await mountPage(mode === 'spec' ? '/?view=mlcc' : '/')
      const service = getMaterialService()
      const view = materialSessionView(service.workspace)
      const host = page.get(mode === 'spec' ? '[data-testid="material-view-spec"]' : '[data-testid="material-view-smart"]')
      if (mode === 'fuzzy') {
        await host.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
        await host.get('[data-testid="smart-fuzzy-cat-mlcc"]').trigger('click')
      } else if (mode === 'parse-auto' || mode === 'parse-category') {
        await host.get('[data-testid="smart-intent-parse"]').trigger('click')
        if (mode === 'parse-category') await host.get('[data-testid="smart-parse-cat-mlcc"]').trigger('click')
      }
      const label = mode === 'spec' ? '匹配选型' : mode === 'fuzzy' ? '搜索' : mode.startsWith('parse') ? '解析' : '查询'
      const submit = async (text: string) => {
        if (mode === 'spec') view.forms.mlcc.capacitance = text
        else await host.get('textarea[aria-label="智能选型输入"]').setValue(text)
        await host.findAll('button').find(button => button.text() === label)!.trigger('click')
      }
      const first = mode.startsWith('parse') ? 'OLD-PN' : '100nF'
      const next = mode.startsWith('parse') ? 'NEW-PN' : '220nF'
      const current = () => mode === 'smart'
        ? { run: view.smartRun.value, submitted: view.smartSubmitted.value, recent: view.smartRecentQueries.value }
        : mode === 'parse-auto'
          ? { run: view.smartParseRun.value, submitted: view.smartParseSubmitted.value, recent: view.smartParseRecentQueries.value }
          : { run: view.categoryRuns.mlcc[mode === 'spec' ? 'match' : mode === 'fuzzy' ? 'fuzzy' : 'parse'],
              submitted: view.categorySubmitted.mlcc[mode === 'spec' ? 'match' : mode === 'fuzzy' ? 'fuzzy' : 'parse'],
              recent: view.categoryDrafts.mlcc.recentQueries }
      const criteria = () => host.get(mode === 'smart'
        ? '[data-testid="smart-committed-source"]'
        : mode === 'spec' ? '[data-testid="spec-source"]'
          : mode === 'fuzzy' ? '[data-testid="fuzzy-source"]' : '[data-testid="parse-source"]')
      await submit(first)
      await vi.waitFor(() => expect(current().run).toBeTruthy())
      const old = current()
      expect(old.submitted).toBe(first)
      expect(old.recent.map(item => item.label)).toEqual([first])
      const held = deferred<never>()
      const originalPageCalls = mocks.computation.page.mock.calls.length
      mocks.computation.page.mockImplementationOnce(() => held.promise)
      await submit(next)
      await vi.waitFor(() => expect(mocks.computation.page.mock.calls.length).toBeGreaterThan(originalPageCalls))
      expect(current().run).toBe(old.run)
      expect(current().submitted).toBe(first)
      expect(current().recent.map(item => item.label)).toEqual([first])
      expect(criteria().get('.smart-request-text').element.textContent).toBe(first)
      held.reject(new Error('business-worker-run-unavailable'))
      await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
      expect(host.text()).toContain('当前计算已失效或未完成。请重新匹配。')
      expect(current().run).toBe(old.run)
      expect(current().submitted).toBe(first)
      expect(current().recent.map(item => item.label)).toEqual([first])
      expect(criteria().get('.smart-request-text').element.textContent).toBe(first)
      await criteria().get('button').trigger('click')
      expect(mocks.clipboard).toHaveBeenLastCalledWith(first)
      await submit(next)
      await vi.waitFor(() => expect(current().submitted).toBe(next))
      expect(current().run?.rowId).not.toBe(old.run?.rowId)
      expect(current().recent.map(item => item.label)).toEqual([next, first])
    }
  )

  it('derives active result row explicitly so prior fuzzy run never hijacks subsequent spec match details', async () => {
    installPagedCandidates()
    mocks.computation.catalogDetails.mockResolvedValue({
      runId: 'r',
      candidateIdentity: 'c',
      offset: 0,
      totalCount: 0,
      catalogIdentityCount: 0,
      items: []
    })
    const page = await mountPage()
    // 1. 先执行 MLCC 模糊搜索（rowFuzzy）
    await openMlccQuery(page)
    const service = getMaterialService()
    const fuzzyRowId = service.workspace.current.rows.find((r) => r.entry === 'text')!.id

    // 2. 再切到「规格匹配 → 电容 (MLCC)」执行规格匹配（rowSpec）
    await page.get('[data-testid="material-tab-spec"]').trigger('click')
    await flushPromises()
    const spec = page.get('[data-testid="material-view-spec"]')
    await spec.get('[data-testid="spec-category-mlcc"]').trigger('click')
    await flushPromises()
    await spec.find('input[placeholder="如 100nF / 10uF / 100pF"]').setValue('100nF')
    await spec.findAll('button').find((b) => b.text() === '匹配选型')!.trigger('click')
    await vi.waitFor(() =>
      expect(spec.find('[data-testid="candidate-results"]').exists()).toBe(true)
    )
    const specRowId = service.workspace.current.rows.find((r) => r.entry === 'form')!.id
    expect(specRowId).not.toBe(fuzzyRowId)

    // 3. 在规格匹配结果点击「详情/证据」-> 必须以本次 specRowId 查询详情，绝不误用历史 fuzzyRowId
    const detailBtn = spec
      .findAll('[data-testid="candidate-results"] tbody tr button')
      .find((b) => b.text() === '详情/证据')!
    await detailBtn.trigger('click')
    await flushPromises()
    expect(mocks.computation.catalogDetails).toHaveBeenCalled()
    expect(mocks.computation.catalogDetails.mock.calls.at(-1)?.[0]).toBe(
      service.workspace.current.rows.find((r) => r.id === specRowId)!.lastRun!.id
    )
  })

  it('paginates read-only IC facts in smart results without enabling candidate actions', async () => {
    const facts = catalogFactsFromPairs(
      Array.from({ length: 21 }, (_, i) => catalogPairFixture('mcu', 0, { mpn: 'MCU-PAGE-' + (i + 1) }))
    ).facts
    mocks.computation.run.mockImplementationOnce(async run => ({
      ...completedView(), id: run.id, request: null, opaqueCount: facts.length
    }))
    mocks.computation.opaquePage.mockImplementation(async (_, offset, size) => facts.slice(offset, offset + size))
    const page = await mountPage()
    await page.get('textarea[aria-label="智能选型输入"]').setValue('MCU-PAGE')
    await page.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    const items = () => page.findAll('[data-testid="opaque-catalog-item"]')
    await vi.waitFor(() => expect(items()).toHaveLength(20))
    mocks.computation.opaquePage.mockRejectedValueOnce(new Error('business-worker-failed'))
    const next = () => page.findAll('button').find(b => b.text() === '下一页参考资料')!.trigger('click')
    await next()
    await flushPromises()
    expect(items()).toHaveLength(20)
    expect(page.text()).toContain('当前计算已失效或未完成')
    await next()
    await flushPromises()
    expect(page.text()).not.toContain('当前计算已失效或未完成')
    expect(items()).toHaveLength(1)
    expect(items()[0].text()).toContain('MCU-PAGE-21')
    expect(items()[0].findAll('button').map(b => b.text())).toEqual(['查看只读资料'])
    expect(page.find('[data-testid="smart-feedback-missing-spec"]').exists()).toBe(false)
    await page.findAll('button').find(b => b.text() === '上一页参考资料')!.trigger('click')
    await flushPromises()
    expect(items()).toHaveLength(20)
  })

  it('projects legacy URLs without auto-querying or overwriting drafts and keeps catalog-failure feedback hidden', async () => {
    // 1. 无源品类 + fn=parse -> 落至智能选型显式解析且零自动查询
    const parsePage = await mountPage('/?view=inductor&fn=parse')
    expect(parsePage.get('[data-testid="material-tab-smart"]').attributes('aria-selected')).toBe('true')
    expect(parsePage.get('[data-testid="smart-intent-parse"]').attributes('aria-checked')).toBe('true')
    expect(parsePage.get('[data-testid="smart-parse-cat-inductor"]').attributes('aria-checked')).toBe('true')
    expect(mocks.computation.run).not.toHaveBeenCalled()
    parsePage.unmount()

    // 2. fn=bom 最高优先级 -> 落至 BOM 批量匹配且零自动查询
    const bomPage = await mountPage('/?view=resistor&fn=bom')
    expect(bomPage.get('[data-testid="material-tab-bom"]').attributes('aria-selected')).toBe('true')
    expect(mocks.computation.run).not.toHaveBeenCalled()
    bomPage.unmount()

    // 3. 重复/四类 IC 非法 query -> 安全回退智能选型、零自动查询且不覆写草稿
    const view = materialSessionView(getMaterialService().workspace)
    view.smartDraft.value = '保留草稿'
    const fallbackPage = await mountPage('/?view=mcu')
    expect(fallbackPage.get('[data-testid="material-tab-smart"]').attributes('aria-selected')).toBe('true')
    expect(fallbackPage.get('[data-testid="smart-intent-auto"]').attributes('aria-checked')).toBe('true')
    expect(view.smartDraft.value).toBe('保留草稿')
    expect(mocks.computation.run).not.toHaveBeenCalled()

    // 原生库读取失败时，不复用旧事实或误显示缺失规格反馈。
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    try {
      mocks.invoke.mockRejectedValue({ code: 'catalog-profile-in-use', message: 'locked' })
      await getCatalogApplication().loadFacts(true).catch(() => {})
      await flushPromises()
      expect(fallbackPage.get('[data-testid="catalog-error"]').text()).toContain('另一个工作台实例占用')
      expect(fallbackPage.find('[data-testid="fuzzy-feedback-missing-spec"]').exists()).toBe(false)
      expect(mocks.computation.run).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('toggles smart-auto candidate checkbox visually on direct click, keeps submitted input, and isolates checked state across queries', async () => {
    installPagedCandidates()
    const page = await mountPage()
    const smart = page.get('[data-testid="material-view-smart"]')
    const textarea = smart.get('textarea[aria-label="智能选型输入"]')
    await textarea.setValue('0402 1% 12k')
    await smart.findAll('button').find((b) => b.text() === '查询')!.trigger('click')
    await vi.waitFor(() => expect(smart.find('[data-testid="candidate-results"]').exists()).toBe(true))

    // 自动识别提交后输入框保留原文
    expect((textarea.element as HTMLTextAreaElement).value).toBe('0402 1% 12k')

    // 初始 0 勾选时：复选框未勾选且「加入选型结果」明确禁用
    const firstLabel = () => smart.get('[data-testid="candidate-results"] label.el-checkbox')
    const firstInput = () =>
      smart.get('[data-testid="candidate-results"] input[type="checkbox"]').element as HTMLInputElement
    const addCheckedBtn = () =>
      smart.findAll('.smart-results-header button').find((b) => b.text() === '加入选型结果')!
    expect(firstInput().checked).toBe(false)
    expect(firstLabel().classes()).not.toContain('is-checked')
    expect(addCheckedBtn().attributes('disabled')).toBeDefined()

    // 直接触发复选框勾选 -> 视觉与 DOM checked 同步选中，且「加入选型结果」启用
    await smart.get('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(firstInput().checked).toBe(true)
    expect(firstLabel().classes()).toContain('is-checked')
    expect(addCheckedBtn().attributes('disabled')).toBeUndefined()

    // 再次取消勾选 -> 视觉与 DOM checked 同步取消，且「加入选型结果」重新禁用
    await smart.get('[data-testid="candidate-results"] input[type="checkbox"]').setValue(false)
    await flushPromises()
    expect(firstInput().checked).toBe(false)
    expect(firstLabel().classes()).not.toContain('is-checked')
    expect(addCheckedBtn().attributes('disabled')).toBeDefined()

    // 重新勾选后点击「加入选型结果」-> 写入选型结果抽屉并更新计数
    await smart.get('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    await flushPromises()
    await addCheckedBtn().trigger('click')
    await vi.waitFor(() =>
      expect(page.get('[data-testid="selection-drawer-count"]').text()).toBe('1')
    )

    // 切至品类模糊查询新结果 -> 不串用自动识别的勾选状态
    await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
    await smart.get('[data-testid="smart-fuzzy-cat-mlcc"]').trigger('click')
    await smart.get('textarea[aria-label="智能选型输入"]').setValue('100nF 0603')
    await smart.findAll('button').find((b) => b.text() === '搜索')!.trigger('click')
    await vi.waitFor(() => expect(smart.find('[data-testid="fuzzy-source"]').exists()).toBe(true))
    expect((smart.get('textarea[aria-label="智能选型输入"]').element as HTMLTextAreaElement).value).toBe('100nF 0603')
    expect(
      smart.findAll('.fuzzy-mode .smart-results-header button').find((b) => b.text() === '加入选型结果')!.attributes('disabled')
    ).toBeDefined()
  })
}
