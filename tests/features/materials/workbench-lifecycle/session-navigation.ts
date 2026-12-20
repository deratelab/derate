import { it, expect, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { getMaterialService, disposeMaterialService } from '@/features/materials/application-service'
import { disposeCatalogApplication } from '@/features/catalog'
import { catalogFactFixture } from '../../catalog/record-fixture'
import { type BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { mocks, completedView, mountPage } from './workbench'

export function sessionNavigationCases(): void {
  it('实际页面导航不销毁共享 Worker/任务，返回后工作区一致', async () => {
    const service = getMaterialService()
    const applicationDispose = vi.spyOn(service.application, 'dispose')
    const first = await mountPage()
    expect(first.text()).toContain('电子物料选型')

    // 页面内发起的运行任务：computation.run 在途，尚未写回 :finish。
    const running = service.application.submit({ kind: 'text', category: 'resistor', text: '1k' })
    await flushPromises()

    // 普通导航：页面被驱逐，只解绑订阅；不取消/释放共享 Worker 与运行任务。
    first.unmount()
    expect(mocks.disposeSpy).not.toHaveBeenCalled()
    expect(applicationDispose).not.toHaveBeenCalled()
    expect(getMaterialService()).toBe(service)

    // 任务在页面离开期间继续完成并写回共享工作区。
    mocks.resolveGate(completedView() as unknown as Record<string, unknown>)
    await running
    expect(service.workspace.current.rows).toHaveLength(1)
    expect(service.workspace.current.rows[0].lastRun?.state).toBe('completed')

    // 返回后重新挂载：复用同一 owner，工作区内容一致（1 行、已完成任务）。
    const second = await mountPage()
    expect(getMaterialService()).toBe(service)
    expect(service.workspace.current.rows).toHaveLength(1)
    expect(second.text()).not.toContain('当前会话 · 1 行')
    expect(service.workspace.current.rows[0].lastRun?.state).toBe('completed')
    expect(mocks.disposeSpy).not.toHaveBeenCalled()
  })

  it('明确清空后迟到写仍被拒绝（epoch/cancellations 围栏）', async () => {
    const service = getMaterialService()
    await mountPage()
    const running = service.application.submit({ kind: 'text', category: 'resistor', text: '1k' })
    await flushPromises()
    const rejected = expect(running).rejects.toThrow()
    await service.application.clear()
    mocks.resolveGate(completedView() as unknown as Record<string, unknown>)
    await rejected
    // 迟到 :finish / :error 均不能复活被清空的数据，也不截断候选池写入。
    expect(service.workspace.current.rows).toEqual([])
  })

  it('应用退出 dispose 取消在途任务并保留迟到写保护', async () => {
    const service = getMaterialService()
    await mountPage()
    const running = service.application.submit({ kind: 'text', category: 'resistor', text: '1k' })
    await flushPromises()
    service.dispose()
    expect(mocks.disposeSpy).toHaveBeenCalled()
    mocks.resolveGate(completedView() as unknown as Record<string, unknown>)
    await expect(running).rejects.toThrow()
    // 应用退出后迟到结果不写回工作区。
    expect(service.workspace.current.rows.every((row) => !row.lastRun)).toBe(true)
    expect(service.workspace.current.rows.every((row) => row.selection === null)).toBe(true)
  })

  it('restores the same visible Smart pool and manual checks after page eviction during an in-flight query', async () => {
    const first = await mountPage()
    const fact = catalogFactFixture('resistor').fact
    const decision: BusinessDecision = {
      fact,
      comparison: {
        entry: fact.entry,
        grPn: fact.entry.partNumber,
        hardMatched: true,
        capabilityReasons: [],
        specMatch: null,
        matchedItems: []
      },
      compatible: true,
      relevance: 'strong',
      textScore: 1,
      eligibleForVerifiedSelection: false,
      automaticApplication: false
    }
    mocks.computation.page.mockResolvedValue([decision])
    await first.find('textarea[aria-label="智能选型输入"]').setValue('10kΩ 0603')
    await first
      .findAll('button')
      .find((button) => button.text() === '辨识并查询')!
      .trigger('click')
    await flushPromises()
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    first.unmount()
    const returned = await mountPage()
    expect(
      (returned.find('textarea[aria-label="智能选型输入"]').element as HTMLTextAreaElement).value
    ).toBe('10kΩ 0603')
    mocks.resolveGate({
      ...completedView(),
      availableCount: 1,
      totalCount: 1,
      inputEvidence: { intent: 'DESCRIPTION_SPEC' }
    } as unknown as Record<string, unknown>)
    await vi.waitFor(() =>
      expect(returned.find('[data-testid="candidate-results"]').text()).toContain(
        fact.entry.partNumber
      )
    )
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    const checkbox = returned.find('[data-testid="candidate-results"] input[type="checkbox"]')
    await checkbox.setValue(true)
    returned.unmount()
    const again = await mountPage()
    await vi.waitFor(() =>
      expect(
        again.find('[data-testid="candidate-results"] input[type="checkbox"]').element
      ).toHaveProperty('checked', true)
    )
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    disposeMaterialService()
    disposeCatalogApplication()
    const fresh = await mountPage()
    expect(
      (fresh.find('textarea[aria-label="智能选型输入"]').element as HTMLTextAreaElement).value
    ).toBe('')
    expect(fresh.find('[data-testid="candidate-results"]').exists()).toBe(false)
  })

  it('keeps group page two across navigation and invalidates displayed results on session clear', async () => {
    const fact = catalogFactFixture('resistor').fact
    const decisions = Array.from(
      { length: 10 },
      (_, index): BusinessDecision => ({
        fact: {
          ...fact,
          identity: 'item-' + index,
          entry: { ...fact.entry, partNumber: 'PN-' + index }
        },
        comparison: {
          entry: fact.entry,
          grPn: fact.entry.partNumber,
          hardMatched: true,
          capabilityReasons: [],
          specMatch: null,
          matchedItems: []
        },
        compatible: true,
        relevance: 'strong',
        textScore: 1,
        eligibleForVerifiedSelection: false,
        automaticApplication: false
      })
    )
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id,
      availableCount: 10,
      totalCount: 10,
      inputEvidence: { intent: 'DESCRIPTION_SPEC' }
    }))
    mocks.computation.page.mockResolvedValue(decisions)
    const first = await mountPage()
    await first.find('textarea[aria-label="智能选型输入"]').setValue('10kΩ 0603')
    await first
      .findAll('button')
      .find((button) => button.text() === '辨识并查询')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(first.find('[data-testid="candidate-results"]').exists()).toBe(true)
    )
    await first
      .find('[data-group="compatible"]')
      .findAll('button')
      .find((button) => button.text() === '下一页')!
      .trigger('click')
    await vi.waitFor(() =>
      expect(first.find('[data-testid="candidate-results"]').text()).toContain('PN-8')
    )
    first.unmount()
    const returned = await mountPage()
    expect(returned.find('[data-testid="candidate-results"]').text()).toContain('PN-8')
    expect(returned.find('[data-testid="candidate-results"]').text()).not.toContain('PN-0')
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    await getMaterialService().application.clear()
    await flushPromises()
    expect(returned.find('[data-testid="candidate-results"]').exists()).toBe(false)
    returned.unmount()
    const empty = await mountPage()
    expect(empty.find('[data-testid="candidate-results"]').exists()).toBe(false)
    expect(
      (empty.find('textarea[aria-label="智能选型输入"]').element as HTMLTextAreaElement).value
    ).toBe('')
  })

  it('does not publish a delayed UI page after the session was cleared', async () => {
    const fact = catalogFactFixture('resistor').fact
    const decision: BusinessDecision = {
      fact,
      comparison: {
        entry: fact.entry,
        grPn: fact.entry.partNumber,
        hardMatched: true,
        capabilityReasons: [],
        specMatch: null,
        matchedItems: []
      },
      compatible: true,
      relevance: 'strong',
      textScore: 1,
      eligibleForVerifiedSelection: false,
      automaticApplication: false
    }
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id,
      availableCount: 1,
      totalCount: 1,
      inputEvidence: { intent: 'DESCRIPTION_SPEC' }
    }))
    let resolve!: (value: readonly BusinessDecision[]) => void
    mocks.computation.page.mockImplementation(
      async () =>
        new Promise<readonly BusinessDecision[]>((done) => {
          resolve = done
        })
    )
    const page = await mountPage()
    await page.find('textarea[aria-label="智能选型输入"]').setValue('10kΩ 0603')
    await page
      .findAll('button')
      .find((button) => button.text() === '辨识并查询')!
      .trigger('click')
    await vi.waitFor(() => expect(mocks.computation.page).toHaveBeenCalledTimes(1))
    await getMaterialService().application.clear()
    resolve([decision])
    await flushPromises()
    expect(getMaterialService().workspace.current.rows).toEqual([])
    expect(page.find('[data-testid="candidate-results"]').exists()).toBe(false)
    page.unmount()
    const remounted = await mountPage()
    expect(remounted.find('[data-testid="candidate-results"]').exists()).toBe(false)
  })
}
