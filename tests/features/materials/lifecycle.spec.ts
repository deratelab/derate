// @vitest-environment jsdom
// 真实选型页面与服务共享文件级 mock 边界，各例独立重建会话。
import { clearStoredRecentInputs, readRecentInputs, recordRecentInput, RECENT_INPUT_KEY } from '@/views/tools/part-number/recentInputs'
import { describe, expect, it, vi } from 'vitest'
import { mocks, completedView, mountPage } from './workbench-lifecycle/workbench'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { getMaterialService } from '@/features/materials/application-service'
import { type BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { type BusinessRunView } from '@/features/materials/engine'
import { materialSessionView } from '@/views/tools/part-number/sessionView'
import { installPagedCandidates, openMlccQuery } from './workbench-lifecycle/candidate-pages'
import { sessionNavigationCases } from './workbench-lifecycle/session-navigation'
import { catalogRecoveryCases } from './workbench-lifecycle/catalog-recovery'
import { bomImportCases } from './workbench-lifecycle/bom-import'
import { exportFeedbackCases } from './workbench-lifecycle/export-feedback'
import { selectionModesCases } from './workbench-lifecycle/selection-modes'

describe('session-navigation', sessionNavigationCases)
describe('catalog-recovery', catalogRecoveryCases)
describe('bom-import', bomImportCases)
describe('export-feedback', exportFeedbackCases)
describe('selection-modes', selectionModesCases)

describe('candidate-selection', () => {
  function installGroupedCandidates(defaultChecked = false) {
    const decisions = installPagedCandidates(defaultChecked)
    decisions.forEach((decision, i) => {
      Object.assign(decision, {
        compatible: i % 3 !== 2,
        eligibleForVerifiedSelection: defaultChecked && i % 3 !== 2
      })
      decision.comparison.specMatch = {
        score: 1,
        breakdown: [
          {
            field: 'voltage',
            weight: 10,
            requested: true,
            explicitlySubmitted: true,
            relation: i % 3 === 0 ? 'equal' : i % 3 === 1 ? 'satisfied-different' : 'unknown',
            status: i % 3 === 2 ? 'unknown' : 'met',
            required: '25V',
            actual: i % 3 === 0 ? '25V' : i % 3 === 1 ? '50V' : 'unknown'
          }
        ]
      }
    })
    return decisions
  }
  async function groupPage(
    category: ReturnType<VueWrapper['find']>,
    direction: 'next' | 'previous',
    expectedRange: string
  ) {
    await category
      .find('[data-group="compatible"]')
      .findAll('button')
      .find((button) => button.text() === (direction === 'next' ? '下一页' : '上一页'))!
      .trigger('click')
    await vi.waitFor(() =>
      expect(category.find('[data-testid="candidate-pagination"]').text()).toContain(expectedRange)
    )
  }


  it('retains the opaque page on ordinary candidate paging while rechecking the current run', async () => {
    const decisions = installPagedCandidates(true)
    const original = mocks.computation.run.getMockImplementation()!
    mocks.computation.run.mockImplementation(async (run) => ({
      ...await original(run), opaqueCount: decisions.length
    }))
    mocks.computation.opaquePage.mockImplementation(async (_id, offset, limit) =>
      decisions.slice(offset, offset + limit).map(({fact}) => fact)
    )
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const service = getMaterialService()
    const session = materialSessionView(service.workspace)
    const current = () => session.categoryRuns.mlcc.fuzzy!
    expect(current().opaqueFacts).toHaveLength(20)
    const initial = current().opaqueFacts
    expect(mocks.computation.opaquePage).toHaveBeenCalledTimes(1)
    await groupPage(category, 'next', '9–16')
    await groupPage(category, 'previous', '1–8')
    expect(current().opaqueFacts).toEqual(initial)
    expect(mocks.computation.opaquePage).toHaveBeenCalledTimes(1)
    const firstId = current().view.id
    await category.findAll('button').find(button => button.text() === '搜索')!.trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => {
      expect(current().view.id).not.toBe(firstId)
      expect(current().opaqueFacts).toHaveLength(20)
    })
    expect(mocks.computation.opaquePage).toHaveBeenCalledTimes(2)
    await service.application.clear()
    await flushPromises()
    expect(session.categoryRuns.mlcc.fuzzy).toBeNull()
  })

  it('disables 加入选型结果 when there are zero candidates or no checked rows across smart and category panels', async () => {
    mocks.computation.run.mockImplementationOnce(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id,
      request: { category: 'inductor', textTokens: [], capability: {} } as BusinessRunView['request']
    }))
    const page = await mountPage()
    const smart = page.find('[data-testid="material-view-smart"]')
    await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
    await smart.get('[data-testid="smart-fuzzy-cat-inductor"]').trigger('click')
    await smart.find('textarea[aria-label="智能选型输入"]').setValue('不存在的电感')
    await smart.findAll('button').find((button) => button.text() === '搜索')!.trigger('click')
    await vi.waitFor(() => expect(smart.text()).toContain('共 0 条候选'))
    const emptyAddBtn = smart.find('.fuzzy-mode .smart-results-header button')
    expect(emptyAddBtn.text()).toBe('加入选型结果')
    expect(emptyAddBtn.attributes('disabled')).toBeDefined()

    installPagedCandidates()
    const mlcc = await openMlccQuery(page)
    const mlccAddBtn = () => mlcc.find('.fuzzy-mode .smart-results-header button')
    expect(mlccAddBtn().attributes('disabled')).toBeDefined()
    const firstCheckbox = mlcc.find('[data-testid="candidate-results"] input[type="checkbox"]')
    await firstCheckbox.setValue(true)
    expect(mlccAddBtn().attributes('disabled')).toBeUndefined()
    await groupPage(mlcc, 'next', '9–16')
    // Checked item on page 1 keeps the button enabled while browsing page 2.
    expect(mlccAddBtn().attributes('disabled')).toBeUndefined()
    await groupPage(mlcc, 'previous', '1–8')
    await mlcc.find('[data-testid="candidate-results"] input[type="checkbox"]').setValue(false)
    expect(mlccAddBtn().attributes('disabled')).toBeDefined()

    await smart.get('[data-testid="smart-intent-auto"]').trigger('click')
    await flushPromises()
    await smart.find('textarea[aria-label="智能选型输入"]').setValue('100nF 0603')
    await smart.findAll('button').find((button) => button.text() === '查询')!.trigger('click')
    await vi.waitFor(() => expect(smart.find('[data-testid="candidate-results"]').exists()).toBe(true))
    const smartAddBtn = () => smart.find('.smart-results-header button')
    expect(smartAddBtn().attributes('disabled')).toBeDefined()
    await smart.find('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    expect(smartAddBtn().attributes('disabled')).toBeUndefined()
  })

  it('retains full-identity manual checks across Worker pages and navigation, without regenerating the pool', async () => {
    const decisions = installPagedCandidates()
    const first = await mountPage()
    let category = await openMlccQuery(first)
    await category.find('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    await groupPage(category, 'next', '9–16')
    await groupPage(category, 'next', '17–24')
    await groupPage(category, 'next', '25–32')
    expect(category.find('[data-testid="candidate-results"]').text()).toContain('DUPLICATE-PN')
    const secondIdentity = category.find('[data-testid="candidate-results"] input[type="checkbox"]')
    expect((secondIdentity.element as HTMLInputElement).checked).toBe(false)
    await secondIdentity.setValue(true)
    first.unmount()
    const returned = await mountPage()
    await flushPromises()
    category = returned.find('[data-testid="material-view-smart"]')
    expect(category.find('[data-testid="candidate-pagination"]').text()).toContain('25–32')
    expect(
      (
        category.find('[data-testid="candidate-results"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked
    ).toBe(true)
    await groupPage(category, 'previous', '17–24')
    await groupPage(category, 'previous', '9–16')
    await groupPage(category, 'previous', '1–8')
    expect(
      (
        category.find('[data-testid="candidate-results"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked
    ).toBe(true)
    await category
      .findAll('button')
      .find((button) => button.text() === '加入选型结果')!
      .trigger('click')
    const selected = () => getMaterialService().workspace.current.rows.filter((row) => row.selection)
    await vi.waitFor(() => expect(selected()).toHaveLength(2))
    expect(new Set(selected().map((row) => row.selection!.fact.identity))).toEqual(
      new Set([decisions[0].fact.identity, decisions[24].fact.identity])
    )
    expect(selected().every((row) => row.selection!.fact.entry.partNumber === 'DUPLICATE-PN')).toBe(
      true
    )
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    expect(
      mocks.computation.displayPage.mock.calls.some(
        ([, , , offsets, size]) => offsets.compatible === 24 && size === 8
      )
    ).toBe(true)
  })

  it('keeps an explicit false override for a default-checked trusted candidate, then resets on a new run and clear', async () => {
    installPagedCandidates(true)
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const checked = () =>
      (
        category.find('[data-testid="candidate-results"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked
    expect(checked()).toBe(true)
    await category.find('[data-testid="candidate-results"] input[type="checkbox"]').setValue(false)
    await groupPage(category, 'next', '9–16')
    await groupPage(category, 'previous', '1–8')
    expect(checked()).toBe(false)
    await category
      .findAll('button')
      .find((button) => button.text() === '搜索')!
      .trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(checked()).toBe(true))
    await getMaterialService().application.clear()
    await flushPromises()
    expect(category.find('[data-testid="candidate-results"]').exists()).toBe(false)
    page.unmount()
    const empty = await mountPage()
    expect(empty.find('[data-testid="pool-pagination"]').exists()).toBe(false)
  })

  it('uses whole-pool group counts and bounded group pages across original index 20, preserving identities and navigation', async () => {
    const decisions = installGroupedCandidates()
    const first = await mountPage()
    const category = await openMlccQuery(first)
    for (const key of ['exact', 'compatible', 'reference'])
      expect(category.find(`[data-group="${key}"] .candidate-result-group-toggle`).text()).toContain(
        '（14）'
      )
    const exact = () => category.find('[data-group="exact"]')
    await exact().find('input[type="checkbox"]').setValue(true)
    await exact()
      .findAll('button')
      .find((button) => button.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(exact().find('[data-testid="candidate-pagination"]').text()).toContain('9–14')
    )
    expect(
      exact()
        .findAll('tbody tr')
        .map((row) => row.text())
        .join(' ')
    ).toContain('DUPLICATE-PN')
    expect((exact().find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false)
    await exact().find('input[type="checkbox"]').setValue(true)
    await category.find('[data-group="reference"] .candidate-result-group-toggle').trigger('click')
    await category.find('[data-group="reference"] input[type="checkbox"]').setValue(true)
    const service = getMaterialService()
    const cached = materialSessionView(service.workspace).categoryRuns.mlcc.fuzzy!
    expect(cached.rows).toHaveLength(22)
    expect(cached.rows.length).toBeLessThan(decisions.length)
    expect(cached.groups?.map((group) => [group.key, group.count, group.offset])).toEqual([
      ['exact', 14, 8],
      ['compatible', 14, 0],
      ['reference', 14, 0]
    ])
    first.unmount()
    const returned = await mountPage()
    await flushPromises()
    const restored = returned.find('[data-testid="material-view-smart"]')
    expect(
      restored.find('[data-group="exact"] [data-testid="candidate-pagination"]').text()
    ).toContain('9–14')
    expect(
      restored
        .find('[data-group="reference"] .candidate-result-group-toggle')
        .attributes('aria-expanded')
    ).toBe('true')
    await restored
      .findAll('button')
      .find((button) => button.text() === '加入选型结果')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(service.workspace.current.rows.filter((row) => row.selection)).toHaveLength(3)
    )
    expect(
      new Set(
        service.workspace.current.rows
          .filter((row) => row.selection)
          .map((row) => row.selection!.fact.identity)
      )
    ).toEqual(
      new Set([decisions[0].fact.identity, decisions[24].fact.identity, decisions[2].fact.identity])
    )
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
  })

  it('defaults only the whole-pool winner and retains explicit choices in secondary groups across group pages', async () => {
    const decisions = installGroupedCandidates(true)
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const service = getMaterialService()
    const run = () => materialSessionView(service.workspace).categoryRuns.mlcc.fuzzy!
    expect(
      run()
        .groups!.find((group) => group.key === 'exact')!
        .rows.every((row, index) => row.checked === (index === 0))
    ).toBe(true)
    const compatible = run().groups!.find((group) => group.key === 'compatible')!
    expect(
      compatible.rows.every(
        (row) => row.decision.eligibleForVerifiedSelection && row.recommendation.allowed && !row.checked
      )
    ).toBe(true)
    await category
      .findAll('button')
      .find((button) => button.text() === '加入选型结果')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(service.workspace.current.rows.filter((row) => row.selection)).toHaveLength(1)
    )
    expect(
      service.workspace.current.rows
        .filter((row) => row.selection)
        .every(
          (row) =>
            decisions.findIndex(
              (decision) => decision.fact.identity === row.selection!.fact.identity
            ) %
              3 ===
            0
        )
    ).toBe(true)
    await category.find('[data-group="compatible"] .candidate-result-group-toggle').trigger('click')
    const secondary = () => category.find('[data-group="compatible"]')
    expect((secondary().find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(
      false
    )
    await secondary().find('input[type="checkbox"]').setValue(true)
    await secondary()
      .findAll('button')
      .find((button) => button.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(secondary().find('[data-testid="candidate-pagination"]').text()).toContain('9–14')
    )
    expect(
      secondary()
        .findAll('input[type="checkbox"]')
        .every((input) => !(input.element as HTMLInputElement).checked)
    ).toBe(true)
    await secondary()
      .findAll('button')
      .find((button) => button.text() === '上一页')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(secondary().find('[data-testid="candidate-pagination"]').text()).toContain('1–8')
    )
    expect((secondary().find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(
      true
    )
    await category
      .findAll('button')
      .find((button) => button.text() === '加入选型结果')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(service.workspace.current.rows.filter((row) => row.selection)).toHaveLength(2)
    )
    expect(
      service.workspace.current.rows.some(
        (row) => row.selection?.fact.identity === decisions[1].fact.identity
      )
    ).toBe(true)
  })

  it('keeps partial totals unknown while navigating every available Worker page', async () => {
    installPagedCandidates()
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id,
      request: { category: 'mlcc', coreValue: 1e-7, textTokens: [], capability: {} },
      complete: false,
      availableCount: 42,
      totalCount: null,
      inputEvidence: { intent: 'DESCRIPTION_SPEC' }
    }))
    const page = await mountPage()
    const category = await openMlccQuery(page)
    expect(category.text()).toContain('已可用 42 条候选，总数未知')
    expect(category.text()).not.toContain('共 42 条候选')
    await groupPage(category, 'next', '9–16')
    await groupPage(category, 'next', '17–24')
    await groupPage(category, 'next', '25–32')
    await groupPage(category, 'next', '33–40')
    await groupPage(category, 'next', '41–42')
    expect(category.find('[data-testid="candidate-pagination"]').text()).toContain('总数未知')
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
  })

  it('rejects a delayed next Worker page after clear instead of reviving old checks or results', async () => {
    installPagedCandidates()
    let resolve!: () => void
    const displayPage = mocks.computation.displayPage.getMockImplementation()!
    mocks.computation.displayPage.mockImplementation(async (...args) => {
      if (args[3].compatible === 8)
        await new Promise<void>((done) => {
          resolve = done
        })
      return displayPage(...args)
    })
    const page = await mountPage()
    const category = await openMlccQuery(page)
    await category.find('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    await category
      .find('[data-group="compatible"]')
      .findAll('button')
      .find((button) => button.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await getMaterialService().application.clear()
    resolve()
    await flushPromises()
    expect(page.find('[data-testid="candidate-results"]').exists()).toBe(false)
    expect(getMaterialService().workspace.current.rows).toEqual([])
    page.unmount()
    const returned = await mountPage()
    expect(returned.find('[data-testid="pool-pagination"]').exists()).toBe(false)
  })

  it('preserves a later group collapse while a group page reply is in flight', async () => {
    installPagedCandidates()
    const displayPage = mocks.computation.displayPage.getMockImplementation()!
    let resolve!: () => void
    mocks.computation.displayPage.mockImplementation(async (...args) => {
      if (args[3].compatible === 8)
        await new Promise<void>((done) => {
          resolve = done
        })
      return displayPage(...args)
    })
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const group = () => category.find('[data-group="compatible"]')
    await group()
      .findAll('button')
      .find((button) => button.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await group().find('.candidate-result-group-toggle').trigger('click')
    expect(group().find('.candidate-result-group-toggle').attributes('aria-expanded')).toBe('false')
    resolve()
    await flushPromises()
    expect(
      materialSessionView(getMaterialService().workspace).categoryRuns.mlcc.fuzzy!.groupView
        .pageByGroup.compatible
    ).toBe(1)
    expect(group().find('.candidate-result-group-toggle').attributes('aria-expanded')).toBe('false')
    await group().find('.candidate-result-group-toggle').trigger('click')
    expect(group().find('[data-testid="candidate-pagination"]').text()).toContain('9–16')
  })

  it('does not publish a held page after the displayed run is replaced by a check, and can retry paging', async () => {
    installPagedCandidates()
    const display = mocks.computation.displayPage.getMockImplementation()!
    let release!: () => void
    let hold = true
    mocks.computation.displayPage.mockImplementation(async (...args) => {
      if (hold && args[3].compatible === 8)
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return display(...args)
    })
    const page = await mountPage()
    const smart = await openMlccQuery(page)
    const checkbox = () =>
      smart.get<HTMLInputElement>('[data-testid="candidate-results"] input[type="checkbox"]')
    await smart
      .find('[data-group="compatible"]')
      .findAll('button')
      .find((b) => b.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await checkbox().setValue(true)
    hold = false
    release()
    await flushPromises()
    expect(smart.get('[data-testid="candidate-pagination"]').text()).toContain('1–8')
    expect(checkbox().element.checked).toBe(true)
    await groupPage(smart, 'next', '9–16')
    await groupPage(smart, 'previous', '1–8')
    expect(checkbox().element.checked).toBe(true)
  })

  it.each(['cancel and reselect', 'replace the displayed page'] as const)(
    'vetoes an old final-selection intent when the user %s while the Worker page is held',
    async (action) => {
      const decisions = installPagedCandidates()
      let release!: (value: readonly BusinessDecision[]) => void
      let hold = false
      mocks.computation.page.mockImplementation(async (_id, offset, limit) =>
        hold && offset === 0 && limit === decisions.length && !release
          ? new Promise<readonly BusinessDecision[]>((resolve) => {
              release = resolve
            })
          : decisions.slice(offset, offset + limit)
      )
      const page = await mountPage()
      const smart = await openMlccQuery(page)
      const check = () =>
        smart.get<HTMLInputElement>('[data-testid="candidate-results"] input[type="checkbox"]')
      await check().setValue(true)
      const session = materialSessionView(getMaterialService().workspace)
      const before = session.categoryRuns.mlcc.fuzzy!
      hold = true
      await smart
        .findAll('button')
        .find((b) => b.text() === '加入选型结果')!
        .trigger('click')
      await vi.waitFor(() => expect(release).toBeTypeOf('function'))
      if (action === 'cancel and reselect') {
        await check().setValue(false)
        await check().setValue(true)
        expect([...session.categoryRuns.mlcc.fuzzy!.manualChecks]).toEqual([...before.manualChecks])
      } else {
        await groupPage(smart, 'next', '9–16')
        expect(session.categoryRuns.mlcc.fuzzy?.view.id).toBe(before.view.id)
        expect([...session.categoryRuns.mlcc.fuzzy!.manualChecks]).toEqual([...before.manualChecks])
      }
      expect(session.categoryRuns.mlcc.fuzzy).not.toBe(before)
      hold = false
      release(decisions)
      await flushPromises()
      expect(
        getMaterialService().workspace.current.rows.filter((row) => row.selection)
      ).toHaveLength(0)
      expect(session.notice.value).not.toContain('已加入')
      if (action === 'cancel and reselect')
        expect(page.text()).toContain('候选或会话已变化。请刷新匹配后重试。')
    }
  )

  it('preserves a held selection intent when an independent displayed run changes its checks', async () => {
    const decisions = installPagedCandidates()
    const page = await mountPage()
    await page.get('[data-testid="material-tab-spec"]').trigger('click')
    await flushPromises()
    const spec = page.get('[data-testid="material-view-spec"]')
    await spec.get('[data-testid="spec-category-mlcc"]').trigger('click')
    await flushPromises()
    await spec.get('input[placeholder="如 100nF / 10uF / 100pF"]').setValue('100nF')
    await spec
      .findAll('button')
      .find((b) => b.text() === '匹配选型')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(spec.find('[data-testid="candidate-results"]').exists()).toBe(true)
    )
    const smart = await openMlccQuery(page)
    await smart.get('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    const service = getMaterialService()
    const session = materialSessionView(service.workspace)
    const fuzzy = session.categoryRuns.mlcc.fuzzy!
    const match = session.categoryRuns.mlcc.match!
    let release!: (value: readonly BusinessDecision[]) => void
    mocks.computation.page.mockImplementation(async (_id, offset, limit) =>
      offset === 0 && limit === decisions.length && !release
        ? new Promise<readonly BusinessDecision[]>((resolve) => {
            release = resolve
          })
        : decisions.slice(offset, offset + limit)
    )
    await smart
      .findAll('button')
      .find((b) => b.text() === '加入选型结果')!
      .trigger('click')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await page.get('[data-testid="material-tab-spec"]').trigger('click')
    await flushPromises()
    await spec.get('[data-testid="candidate-results"] input[type="checkbox"]').setValue(true)
    expect(session.categoryRuns.mlcc.match).not.toBe(match)
    expect(session.categoryRuns.mlcc.fuzzy).toBe(fuzzy)
    release(decisions)
    await vi.waitFor(() =>
      expect(service.workspace.current.rows.filter((row) => row.selection)).toHaveLength(1)
    )
    const selected = service.workspace.current.rows.find((row) => row.selection)!
    expect(selected.source.selectionOf).toBe(fuzzy.rowId)
    await vi.waitFor(() => expect(session.notice.value).toBe('已加入 1 条选型结果'))
  })

  it.each(['bulk', 'single'] as const)(
    'does not announce success from a superseded %s acknowledgement after preserving a valid committed row',
    async (kind) => {
      installPagedCandidates()
      const page = await mountPage()
      const smart = await openMlccQuery(page)
      const check = () =>
        smart.get<HTMLInputElement>('[data-testid="candidate-results"] input[type="checkbox"]')
      await check().setValue(true)
      const service = getMaterialService()
      const session = materialSessionView(service.workspace)
      const original = service.application.addSelection.bind(service.application)
      let release!: () => void
      const spy = vi
        .spyOn(service.application, 'addSelection')
        .mockImplementation(async (...args) => {
          const id = await original(...args)
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return id
        })
      try {
        const label = kind === 'bulk' ? '加入选型结果' : '加入结果'
        await smart
          .findAll('button')
          .find((b) => b.text() === label)!
          .trigger('click')
        await vi.waitFor(() => expect(release).toBeTypeOf('function'))
        const alreadyCommitted = service.workspace.current.rows.filter((row) => row.selection)
        expect(alreadyCommitted).toHaveLength(1)
        await check().setValue(false)
        release()
        await flushPromises()
        expect(service.workspace.current.rows.filter((row) => row.selection)).toEqual(
          alreadyCommitted
        )
        expect(session.notice.value).not.toContain('已加入')
        expect(page.text()).toContain('候选或会话已变化。请刷新匹配后重试。')
      } finally {
        release?.()
        spy.mockRestore()
      }
    }
  )

  it('vetoes an in-flight bulk selection when the user changes a check before final publication', async () => {
    const decisions = installPagedCandidates()
    let resolve!: (value: readonly BusinessDecision[]) => void
    let holdNextPage = false
    mocks.computation.page.mockImplementation(async (_id: string, offset: number, limit: number) =>
      holdNextPage && offset === 0 && !resolve
        ? new Promise<readonly BusinessDecision[]>((done) => {
            resolve = done
          })
        : decisions.slice(offset, offset + limit)
    )
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const checkbox = category.find('[data-testid="candidate-results"] input[type="checkbox"]')
    await checkbox.setValue(true)
    holdNextPage = true
    await category
      .findAll('button')
      .find((button) => button.text() === '加入选型结果')!
      .trigger('click')
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await checkbox.setValue(false)
    resolve(decisions)
    await vi.waitFor(() => expect(page.text()).toContain('候选或会话已变化。请刷新匹配后重试。'))
    expect(page.text()).not.toContain('session-checks-superseded')
    expect(getMaterialService().workspace.current.rows.every((row) => row.selection === null)).toBe(
      true
    )
  })

  it('binds single-add to the explicit fuzzy run when the same fact also appeared in the form run', async () => {
    installPagedCandidates()
    mocks.computation.run.mockImplementation(
      async (run: { id: string; input: { kind: string } }) => ({
        ...completedView(),
        id: run.id,
        request: {
          category: 'mlcc',
          coreValue: 1e-7,
          textTokens: [],
          capability: {},
          ...(run.input.kind === 'text' ? { dielectric: 'X7R' } : {})
        },
        availableCount: 42,
        totalCount: 42,
        inputEvidence: { intent: 'DESCRIPTION_SPEC' }
      })
    )
    const page = await mountPage()
    await page.get('[data-testid="material-tab-spec"]').trigger('click')
    await flushPromises()
    const spec = page.find('[data-testid="material-view-spec"]')
    await spec.get('[data-testid="spec-category-mlcc"]').trigger('click')
    await flushPromises()
    await spec.find('input[placeholder="如 100nF / 10uF / 100pF"]').setValue('100nF')
    await spec
      .findAll('button')
      .find((button) => button.text() === '匹配选型')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(spec.find('[data-testid="candidate-results"]').exists()).toBe(true)
    )
    await page.get('[data-testid="material-tab-smart"]').trigger('click')
    await flushPromises()
    const smart = page.find('[data-testid="material-view-smart"]')
    await smart.get('[data-testid="smart-intent-fuzzy"]').trigger('click')
    await smart.get('[data-testid="smart-fuzzy-cat-mlcc"]').trigger('click')
    await smart.find('textarea[aria-label="智能选型输入"]').setValue('100nF 0603 X7R')
    await smart
      .findAll('button')
      .find((button) => button.text() === '搜索')!
      .trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(smart.get('[data-testid="fuzzy-source"] button').attributes('aria-label')).toContain('100nF 0603 X7R')
    )
    const source = getMaterialService().workspace.current.rows.find(
      (row) => row.entry === 'text' && !row.selection
    )!
    await smart
      .find('.fuzzy-mode')
      .findAll('button')
      .find((button) => button.text() === '加入结果')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(getMaterialService().workspace.current.rows.filter((row) => row.selection)).toHaveLength(
        1
      )
    )
    const selected = getMaterialService().workspace.current.rows.find((row) => row.selection)!
    expect(selected.source.selectionOf).toBe(source.id)
    expect(selected.selection!.request).toMatchObject({ dielectric: 'X7R' })
  })
})


describe('bounded input-only history', () => {
  it('deduplicates, caps all buckets, and explicitly clears without touching other keys', () => {
    localStorage.setItem('unrelated-setting', 'unchanged')
    for (let i = 0; i < 7; i++) recordRecentInput('parse/auto', `part-${i}`)
    recordRecentInput('parse/auto', 'part-4')
    expect(readRecentInputs()['parse/auto']).toEqual(['part-4', 'part-6', 'part-5', 'part-3', 'part-2'])
    for (let i = 0; i < 5; i++) recordRecentInput('fuzzy/mlcc', String(i).repeat(2100))
    expect(new TextEncoder().encode(localStorage.getItem(RECENT_INPUT_KEY)!).byteLength).toBeLessThanOrEqual(8192)
    clearStoredRecentInputs()
    expect(readRecentInputs()).toEqual({})
    expect(localStorage.getItem('unrelated-setting')).toBe('unchanged')
    localStorage.removeItem('unrelated-setting')
  })
  it('preserves malformed original text and handles unavailable storage without throwing', () => {
    for (const raw of ['{broken', '', 'null', '{"auto":[42]}', JSON.stringify({ auto: ['测'.repeat(3000)] })]) {
      localStorage.setItem(RECENT_INPUT_KEY, raw)
      expect(readRecentInputs()).toEqual({})
      recordRecentInput('auto', 'test')
      expect(localStorage.getItem(RECENT_INPUT_KEY)).toBe(raw)
    }
    clearStoredRecentInputs()
    recordRecentInput('auto', 'valid')
    expect(readRecentInputs()).toEqual({ auto: ['valid'] })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    try {
      expect(() => recordRecentInput('auto', 'test')).not.toThrow()
      expect(setItem).toHaveBeenCalled()
    } finally { setItem.mockRestore() }
    expect(readRecentInputs()).toEqual({ auto: ['valid'] })
  })
})
