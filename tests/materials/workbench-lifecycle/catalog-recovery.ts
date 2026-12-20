import { it, expect, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { getMaterialService } from '@/features/materials/application-service'
import { getCatalogApplication } from '@/data/catalog/application'
import { catalogPairFixture } from '../../catalog/record-fixture'
import { catalogNativeFixture } from '../../catalog/native-fixture'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { exportTable } from '@/features/materials/files/parser'
import { materialSessionView } from '@/views/tools/part-number/sessionView'
import { mocks, mountPage, deferred } from './workbench'
import { installPagedCandidates, openMlccQuery } from './candidate-pages'
import { importHistoryForOutput, openOutput } from './output-drawer'

export function catalogRecoveryCases(): void {
  it('revokes native authority on corruption without changing the workspace', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    try {
      const fixture = catalogNativeFixture()
      mocks.invoke.mockImplementation(async (command: string) =>
        command === 'catalog_local_summary' ? fixture.summary : fixture.page)
      const service = getMaterialService(), owner = getCatalogApplication()
      const before = structuredClone(service.workspace.current)
      expect((await owner.loadFacts(true))?.facts.map(f => f.source)).toEqual(['catalog-local'])
      mocks.invoke.mockRejectedValueOnce({code:'database-recovery-required'})
      await expect(owner.loadFacts(true)).rejects.toMatchObject({code:'database-recovery-required'})
      expect(owner.localFactsProjection).toBeNull()
      expect(owner.state.summary?.state).toBe('recovery-required')
      expect(service.workspace.current).toEqual(before)
    } finally { vi.unstubAllGlobals() }
  })

  it('rejects late Catalog detail pages after another identity is opened or the detail closes', async () => {
    const decisions = installPagedCandidates()
    const page = await mountPage()
    const category = await openMlccQuery(page)
    const rowButtons = category.findAll('[data-testid="candidate-results"] tbody tr')
    const detailPage = (id: string, identity: string, description: string) => {
      const pair = catalogPairFixture('mlcc', 0, { specsSummary: description })
      return {
        runId: id,
        candidateIdentity: identity,
        offset: 0,
        totalCount: 1,
        catalogIdentityCount: 1,
        items: [
          {
            runId: id,
            candidateIdentity: identity,
            catalogIdentity: identity,
            localCatalogItem: pair.item,
            detail: pair.detail,
            rule: null,
            state: 'unknown',
            fields: [],
            decision: null
          }
        ]
      }
    }
    let resolveOld!: (page: unknown) => void
    let oldArgs!: [string, string]
    mocks.computation.catalogDetails.mockImplementationOnce((id: string, identity: string) => {
      oldArgs = [id, identity]
      return new Promise((resolve) => { resolveOld = resolve })
    }).mockImplementation(async (id: string, identity: string) => detailPage(id, identity, 'second identity detail'))
    await rowButtons[0].findAll('button').find((button) => button.text() === '详情/证据')!.trigger('click')
    await rowButtons[1].findAll('button').find((button) => button.text() === '详情/证据')!.trigger('click')
    await flushPromises()
    expect(page.find('[data-testid="catalog-details"]').text()).toContain('second identity detail')
    resolveOld(detailPage(oldArgs[0], oldArgs[1], 'late first identity detail'))
    await flushPromises()
    expect(page.find('[data-testid="catalog-details"]').text()).not.toContain('late first identity detail')
    expect(mocks.computation.catalogDetails.mock.calls[0][1]).toBe(decisions[0].fact.identity)
    let finishClosed!: (page: unknown) => void
    mocks.computation.catalogDetails.mockImplementationOnce((id: string, identity: string) => {
      oldArgs = [id, identity]
      return new Promise((resolve) => { finishClosed = resolve })
    })
    await rowButtons[0].findAll('button').find((button) => button.text() === '详情/证据')!.trigger('click')
    await page.find('button[aria-label="关闭详情"]').trigger('click')
    finishClosed(detailPage(oldArgs[0], oldArgs[1], 'late closed detail'))
    await flushPromises()
    expect(page.find('[data-testid="details-aside"]').exists()).toBe(false)
  })

  it('shows persistent display storage failures with no selections and retries without changing revisions', async () => {
    const settings = useDesktopSettingsStoreWithOut()
    settings.resetForTests()
    const key = 'tool-material-display-settings:v1'
    const bad = '{"schemaVersion":99,"columns":["raw"]}'
    localStorage.setItem(key, bad)
    const page = await mountPage()
    expect(page.find('[data-testid="display-settings-status"]').text()).toContain('原存储内容未被覆盖')
    expect(localStorage.getItem(key)).toBe(bad)
    expect(getMaterialService().workspace.current.rows).toHaveLength(0)
    page.unmount()
    const returned = await mountPage()
    expect(returned.find('[data-testid="display-settings-status"]').text()).toContain('无法识别')
    const revision = [settings.revision, settings.recommendationRevision]
    const fail = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await returned.find('[data-testid="display-settings-retry"]').trigger('click')
    expect(returned.find('[data-testid="display-settings-status"]').text()).toContain('仅本次会话有效')
    fail.mockRestore()
    await returned.find('[data-testid="display-settings-retry"]').trigger('click')
    expect(returned.find('[data-testid="display-settings-status"]').exists()).toBe(false)
    expect(returned.find('[data-testid="display-settings-retry"]').exists()).toBe(false)
    expect([settings.revision, settings.recommendationRevision]).toEqual(revision)
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ schemaVersion: 1, preferred: settings.preferredManufacturers, columns: settings.selectionColumns })
  })

  it('still handles a late Catalog recovery error after another operation owns the feedback', async () => {
    const { service } = await importHistoryForOutput()
    const page = await mountPage()
    const panel = await openOutput(page)
    const old = deferred<Awaited<ReturnType<typeof exportTable>>>()
    const codec = vi.spyOn(service.files, 'export').mockReturnValueOnce(old.promise)
    const catalog = getCatalogApplication()
    const requireRecovery = vi.spyOn(catalog, 'requireRecovery')
    const loadFacts = vi.spyOn(catalog, 'loadFacts').mockResolvedValue(null)
    panel.vm.$emit('export', 'csv')
    await flushPromises()
    panel.vm.$emit('update:visibleColumns', ['rowNumber', 'partNumber', 'actions'])
    await flushPromises()
    old.reject(new Error('catalog-recovery-required: late read'))
    await flushPromises()
    expect(requireRecovery).toHaveBeenCalledWith('Error: catalog-recovery-required: late read')
    expect(loadFacts).toHaveBeenCalledWith(true)
    expect(materialSessionView(service.workspace).error.value).toBe('')
    codec.mockRestore(); requireRecovery.mockRestore(); loadFacts.mockRestore()
  })

  it('maps profile lock and recovery to single friendly Chinese alerts', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    mocks.invoke.mockRejectedValue({ code: 'catalog-profile-in-use', message: 'profile locked' })
    const page = await mountPage()
    await flushPromises()
    expect(page.findAll('[data-testid="catalog-health-warning"], [data-testid="catalog-error"]')).toHaveLength(1)
    expect(page.get('[data-testid="catalog-error"]').text()).toContain('另一个工作台实例占用')
    expect(page.text()).not.toContain('catalog-profile-in-use')
    expect(getCatalogApplication().state.error).toBe('catalog-profile-in-use')
    // 数据库需要恢复时只渲染单条 catalog-health-warning，不重复渲染 catalog-error，不暴露原始英文码
    mocks.invoke.mockRejectedValue({ code: 'database-recovery-required', message: 'corrupt' })
    await getCatalogApplication().loadFacts(true).catch(() => {})
    await flushPromises()
    expect(page.findAll('[data-testid="catalog-health-warning"], [data-testid="catalog-error"]')).toHaveLength(1)
    expect(page.find('[data-testid="catalog-error"]').exists()).toBe(false)
    expect(page.get('[data-testid="catalog-health-warning"]').text()).toContain('需要恢复')
    expect(page.text()).not.toContain('database-recovery-required')
    expect(getCatalogApplication().state.error).toBe('database-recovery-required')
    vi.unstubAllGlobals()
  })

  it('projects catalog errors in the query panel and output drawer without hiding distinct failures', async () => {
    const { service } = await importHistoryForOutput()
    const page = await mountPage()
    const view = materialSessionView(service.workspace)
    view.smartError.value = 'Error: catalog-profile-in-use'
    await flushPromises()
    expect(page.text()).toContain('另一个工作台实例占用')
    expect(page.text()).not.toContain('catalog-profile-in-use')
    view.smartError.value = ''
    await openOutput(page)
    view.error.value = 'Error: catalog-profile-in-use'
    await flushPromises()
    const drawerError = () => document.querySelector('[data-testid="selection-output-error"]')?.textContent
    expect(drawerError()).toContain('另一个工作台实例占用')
    expect(drawerError()).not.toContain('catalog-profile-in-use')
    expect(view.error.value).toBe('Error: catalog-profile-in-use')
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    mocks.invoke.mockRejectedValue({ code: 'catalog-profile-in-use' })
    await getCatalogApplication().loadFacts(true).catch(() => {})
    await flushPromises()
    expect(drawerError()).toBeUndefined()
    view.error.value = 'generation-conflict'
    await flushPromises()
    expect(drawerError()).toContain('元器件库正在更新中')
    vi.unstubAllGlobals()
  })
}
