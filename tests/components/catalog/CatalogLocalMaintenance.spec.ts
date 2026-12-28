// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CatalogLocalMaintenance from '@/features/settings/CatalogLocalMaintenance.vue'
import CatalogMaintenance from '@/features/settings/CatalogMaintenance.vue'

const api = vi.hoisted(() => ({ invoke: vi.fn(), refreshCatalog: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: api.invoke }))
vi.mock('@/features/catalog', () => ({
  hasNativeCatalog: () => '__TAURI_INTERNALS__' in window,
  getCatalogApplication: () => ({
    state: { busy: false },
    subscribe: () => () => undefined,
    refreshSummary: api.refreshCatalog
  })
}))

const stub = {
  ElButton: {
    props: ['disabled', 'nativeType'],
    template: '<button :disabled="disabled" :type="nativeType || \x27button\x27"><slot /></button>'
  }
}
const local = () => mount(CatalogLocalMaintenance, { global: { stubs: stub } })
const wrappers: { unmount: () => void }[] = []
const track = <T extends { unmount: () => void }>(wrapper: T) => {
  wrappers.push(wrapper)
  return wrapper
}
const getButton = (wrapper: ReturnType<typeof local>, label: string) =>
  wrapper.findAll('button').find((button) => button.text() === label)!
const GEN = '2025-04-02T08:00:00Z'
const HASH = 'a'.repeat(64)
const mountFixture = (packageId: string, priority: number) => ({
  packageId,
  priority,
  version: 'v1',
  archiveSha256: HASH,
  sourceId: 'source-' + packageId,
  usage: 'reference',
  enabled: true,
  generatedAt: GEN,
  partCount: 3,
  origin: packageId === 'deratereference-seed' ? 'embedded' : 'external',
  shadowedCount: 1
})
const history = {
  packageId: 'old-library',
  sourceId: 'source-old-library',
  generatedAt: GEN,
  versions: ['v1', 'v2']
}
const nativeSummary = (
  generation = 7,
  mounts = [mountFixture('second', 1), mountFixture('first', 0)]
) => ({
  protocolVersion: 'derate.catalog/1.0',
  snapshotKey: 'snapshot-' + generation,
  generation,
  mounts,
  history: [{ ...history, versions: history.versions.length, versionIds: history.versions }],
  counts: { draft: 2, verified: 1, tombstone: 1 }
})
const importPreview = (sourceChanged = true) => ({
  token: 'owned-import',
  expectedGeneration: 7,
  packageId: 'library',
  version: 'v2',
  archiveSha256: HASH,
  generatedAt: GEN,
  partCount: 8,
  sourceChanged,
  impact: { added: 2, overridden: 3, shadowed: 4, draft: 5, tombstone: 6 }
})
const pending = <T>() => {
  let resolve!: (result: T) => void
  const promise = new Promise<T>((accept) => (resolve = accept))
  return { resolve, promise }
}
const stubIPC = (replies: Record<string, () => unknown>) => {
  api.invoke.mockImplementation(async (command: string) => {
    if (replies[command]) return replies[command]()
    throw new Error('Unexpected IPC: ' + command)
  })
}

beforeEach(() => {
  api.invoke.mockReset()
  api.refreshCatalog.mockReset()
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  vi.unstubAllEnvs()
})

describe('Catalog 1.0 maintenance through renderer IPC', () => {
  it('reports a safe member and physical row after a failed preview without attempting a write', async () => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_preview: () => {
        throw {
          code: 'json-invalid',
          message: 'D:/test-data/synthetic-only.zip',
          member: 'parts.jsonl',
          row: 12
        }
      }
    })
    const wrapper = track(local())
    await flushPromises()
    await getButton(wrapper, '选择 ZIP 并预览').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('parts.jsonl 第 12 行')
    expect(wrapper.text()).not.toContain('synthetic-only.zip')
    expect(api.invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      'catalog_local_summary',
      'catalog_local_preview'
    ])
    expect(wrapper.get('[data-testid="catalog-local-generation"]').text()).toContain('代数 7')
  })

  it('keeps replacement and optional new-source selection as separate confirmed intents', async () => {
    let generation = 7
    const current = { version: 'v1', generatedAt: GEN, archiveSha256: 'b'.repeat(64) }
    stubIPC({
      catalog_local_summary: () => nativeSummary(generation),
      catalog_local_preview: () => ({ ...importPreview(), current, canReauthorizeSelection: true }),
      catalog_local_confirm: () => ++generation
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    const form = wrapper.get('[data-testid="catalog-local-preview"]')
    const [replace, selection] = form.findAll('input')
    expect((selection.element as HTMLInputElement).checked).toBe(false)
    expect(selection.attributes('disabled')).toBeDefined()
    expect(form.text()).toContain(current.archiveSha256)
    expect(form.text()).toContain(HASH)
    await replace.setValue(true)
    await selection.setValue(true)
    await getButton(wrapper, '确认导入').trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_confirm', {
      token: 'owned-import',
      replaceSource: true,
      reauthorizeSelection: true
    })
  })
  it('orders mounts by effective precedence and sends a generation-fenced full reorder', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () => nativeSummary(generation),
      catalog_local_change: () => ++generation
    })
    const wrapper = track(local())
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-counts"]').text()).toContain('屏蔽 1')
    expect(wrapper.findAll('ol li').map((item) => item.attributes('data-testid'))).toEqual([
      'catalog-local-mount-first',
      'catalog-local-mount-second'
    ])
    const buttons = wrapper.get('[data-testid="catalog-local-mount-first"]').findAll('button')
    await buttons.find((button) => button.text() === '下移')!.trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_change', {
      expectedGeneration: 7,
      change: { kind: 'reorder', packageIds: ['second', 'first'] }
    })
    expect(wrapper.get('[data-testid="catalog-local-generation"]').text()).toContain('代数 8')
  })

  it.each(['backward', 'forward'] as const)(
    'gates an older history target (%s) with separate consent and resets on cancel',
    async (olderDirection) => {
      let generation = 7
      const older = {
        ...importPreview(),
        current: { version: 'current', generatedAt: GEN, archiveSha256: HASH },
        highest: { version: 'maximum', generatedAt: GEN, archiveSha256: HASH },
        olderDirection
      }
      stubIPC({
        catalog_local_summary: () => nativeSummary(generation),
        catalog_local_preview: () => older,
        catalog_local_discard: () => undefined,
        catalog_local_confirm: () => ++generation
      })
      const wrapper = track(local())
      const pick = async () => {
        await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
        await flushPromises()
      }
      await flushPromises()
      await pick()
      const warning = wrapper.get('[data-testid="catalog-local-older-version"]')
      expect(warning.text()).toContain('maximum')
      expect(warning.text()).toContain('current')
      expect(warning.text()).toContain(olderDirection === 'forward' ? '比当前版本更新' : '向后切换')
      const confirm = () => getButton(wrapper, '确认切换至所选版本')
      const source = () => wrapper.findAll('input[type="checkbox"]')[1]
      await source().setValue(true)
      expect(confirm().attributes()).toHaveProperty('disabled')
      await warning.get('input').setValue(true)
      expect(confirm().attributes()).not.toHaveProperty('disabled')
      await getButton(wrapper, '取消预览').trigger('click')
      await flushPromises()
      expect(api.invoke).toHaveBeenCalledWith('catalog_local_discard', { token: 'owned-import' })
      expect(api.invoke.mock.calls.some(([command]) => command === 'catalog_local_confirm')).toBe(
        false
      )
      await pick()
      expect(confirm().attributes()).toHaveProperty('disabled')
      await wrapper.get('[data-testid="catalog-local-older-version"] input').setValue(true)
      expect(confirm().attributes()).toHaveProperty('disabled')
      await source().setValue(true)
      await confirm().trigger('click')
      await flushPromises()
      expect(api.invoke).toHaveBeenCalledWith('catalog_local_confirm', {
        token: 'owned-import',
        replaceSource: true,
        useOlderVersion: true
      })
    }
  )

  it('shows impact and sends explicit replacement consent only after checkbox confirmation', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () => nativeSummary(generation),
      catalog_local_preview: () => importPreview(),
      catalog_local_confirm: () => ++generation
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-preview-impact"]').text()).toContain('被遮蔽 4')
    expect(wrapper.get('[data-testid="catalog-local-preview"]').text()).toContain('撤销旧来源')
    expect(getButton(wrapper, '确认导入').attributes()).toHaveProperty('disabled')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await getButton(wrapper, '确认导入').trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_preview', { expectedGeneration: 7 })
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_confirm', {
      token: 'owned-import',
      replaceSource: true
    })
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
  })

  it('discards the native token when cancellation or unmount owns a pending preview', async () => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_preview: () => importPreview(false),
      catalog_local_discard: () => undefined
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    await getButton(wrapper, '取消预览').trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: 'owned-import' })
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    const late = pending<ReturnType<typeof importPreview>>()
    stubIPC({
      catalog_local_preview: () => late.promise,
      catalog_local_discard: () => undefined
    })
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    wrappers.pop()
    wrapper.unmount()
    late.resolve({ ...importPreview(false), token: 'late-import' })
    await flushPromises()
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: 'late-import' })
  })

  it('guards history clear behind an exact package ID and surfaces lost rollback protection', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () => nativeSummary(generation),
      catalog_local_history_preview: () => ({
        ...history,
        token: 'owned-recovery',
        expectedGeneration: 7
      }),
      catalog_local_history_confirm: () => ++generation
    })
    const wrapper = track(local())
    await flushPromises()
    await getButton(wrapper, '查看清除历史影响').trigger('click')
    await flushPromises()
    const dialog = wrapper.get('[data-testid="catalog-local-recovery"]')
    expect(dialog.text()).toContain('失去这些版本的回滚保护')
    expect(dialog.text()).toContain('v1、v2')
    await dialog.get('input').setValue('OLD-LIBRARY')
    expect(getButton(wrapper, '确认清除历史').attributes()).toHaveProperty('disabled')
    await dialog.get('input').setValue('old-library')
    await getButton(wrapper, '确认清除历史').trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_history_preview', {
      expectedGeneration: 7,
      packageId: 'old-library'
    })
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_history_confirm', {
      token: 'owned-recovery'
    })
  })

  it('fences a real write synchronously and settles on stale rejection without retry', async () => {
    const events: string[] = []
    const changing = () => events.push('changing')
    const changed = () => events.push('changed')
    window.addEventListener('derate-local-catalog-changing', changing)
    window.addEventListener('derate-local-catalog-changed', changed)
    try {
      stubIPC({
        catalog_local_summary: () => nativeSummary(),
        catalog_local_preview: () => importPreview(false),
        catalog_local_confirm: () => {
          events.push('native-write')
          throw { code: 'stale-generation' }
        }
      })
      const wrapper = track(local())
      await flushPromises()
      await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
      await flushPromises()
      expect(events).toEqual([])
      await getButton(wrapper, '确认导入').trigger('click')
      await flushPromises()
      expect(events).toEqual(['changing', 'native-write', 'changed'])
      expect(wrapper.get('[role="alert"]').text()).toContain('重新预览')
      expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
      expect(
        api.invoke.mock.calls.filter(([command]) => command === 'catalog_local_confirm')
      ).toHaveLength(1)
    } finally {
      window.removeEventListener('derate-local-catalog-changing', changing)
      window.removeEventListener('derate-local-catalog-changed', changed)
    }
  })

  it('keeps the exact case and package suffix, shows a tombstone source, and separates name-only series', async () => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_lookup: () => ({
        partKey: 'samsung:AbC-01+T:2',
        packageId: 'masked-by',
        version: 'v3',
        record: { status: 'tombstone' }
      })
    })
    const wrapper = track(local())
    await flushPromises()
    const form = wrapper.get('form')
    await form.findAll('input')[0].setValue('samsung')
    await form.findAll('input')[1].setValue(' AbC-01+T:2 ')
    await form.trigger('submit')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_lookup', {
      expectedGeneration: 7,
      partKey: 'samsung:AbC-01+T:2'
    })
    expect(wrapper.get('[data-testid="catalog-local-lookup"]').text()).toContain('masked-by / v3')
    expect(wrapper.get('[data-testid="catalog-local-lookup"]').text()).toContain(
      '屏蔽，不可用于推荐'
    )
    stubIPC({
      catalog_local_lookup: () => ({
        partKey: 'samsung:Named-only',
        packageId: 'example',
        version: 'v4',
        record: { status: 'verified', seriesName: 'Display Series' }
      })
    })
    await form.findAll('input')[1].setValue('Named-only')
    await form.trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-lookup"]').text()).toMatch(
      /Display Series\s*（未标注系列组）/
    )
  })

  it('does not offer to grant selection to the embedded non-purchasable reference seed', async () => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(7, [mountFixture('deratereference-seed', 0)])
    })
    const wrapper = track(local())
    await flushPromises()
    const seed = wrapper.get('[data-testid="catalog-local-mount-deratereference-seed"]')
    expect(seed.text()).toContain('虚拟参考，不可采购')
    expect(seed.text()).not.toContain('授权选用')
  })
  it('restores only the embedded Seed through explicit generation-fenced IPC', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () =>
        nativeSummary(generation, [
          mountFixture('first', 0),
          ...(generation > 7 ? [mountFixture('deratereference-seed', 1)] : [])
        ]),
      catalog_local_seed_restore: () => ++generation
    })
    const wrapper = track(local())
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-mount-deratereference-seed"]').exists()).toBe(
      false
    )
    expect(
      api.invoke.mock.calls.filter(([name]) => name === 'catalog_local_seed_restore')
    ).toHaveLength(0)
    await getButton(wrapper, '恢复内置 Seed').trigger('click')
    await flushPromises()
    expect(api.invoke).toHaveBeenCalledWith('catalog_local_seed_restore', { expectedGeneration: 7 })
    expect(wrapper.find('[data-testid="catalog-local-mount-first"]').exists()).toBe(true)
    expect(
      wrapper.get('[data-testid="catalog-local-mount-deratereference-seed"]').text()
    ).toContain('虚拟参考，不可采购')
    expect(getButton(wrapper, '恢复内置 Seed').attributes()).toHaveProperty('disabled')
  })
})

describe('native Catalog and browser informational view', () => {
  const setupNative = () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
  }
  it('does not query any Catalog IPC in a browser without a native bridge', async () => {
    const wrapper = track(mount(CatalogMaintenance, { global: { stubs: stub } }))
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-maintenance"]').exists()).toBe(true)
    expect(api.invoke).not.toHaveBeenCalled()
  })
  it('fails closed for unavailable or denied native Catalog', async () => {
    setupNative()
    stubIPC({
      catalog_local_summary: () => {
        throw { code: 'catalog-local-disabled' }
      }
    })
    const disabled = track(mount(CatalogMaintenance, { global: { stubs: stub } }))
    await vi.waitFor(() => expect(disabled.find('[role="alert"]').exists()).toBe(true))
    expect(disabled.find('[data-testid="catalog-maintenance"]').exists()).toBe(false)
    expect(api.refreshCatalog).not.toHaveBeenCalled()
    stubIPC({
      catalog_local_summary: () => {
        throw { code: 'window-denied' }
      }
    })
    const denied = track(mount(CatalogMaintenance, { global: { stubs: stub } }))
    await vi.waitFor(() => expect(denied.get('[role="alert"]').text()).toContain('无权'))
    expect(denied.find('[data-testid="catalog-maintenance"]').exists()).toBe(false)
    expect(api.refreshCatalog).not.toHaveBeenCalled()
  })

  it('displays non-blocking legacy backup coexistence notice without exposing authorization for legacy-lite-file', async () => {
    setupNative()
    stubIPC({
      catalog_local_summary: () => ({
        ...nativeSummary(1, [
          mountFixture('legacy-lite-file', 0),
          mountFixture('deratereference-seed', 1)
        ]),
        legacyDetected: true
      })
    })
    const wrapper = track(mount(CatalogLocalMaintenance, { global: { stubs: stub } }))
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="catalog-local-legacy-notice"]').exists()).toBe(true)
    )
    expect(wrapper.get('[data-testid="catalog-local-legacy-notice"]').text()).toContain(
      '未自动接入'
    )
    expect(wrapper.findAll('button').some((button) => button.text().includes('用于选型'))).toBe(
      false
    )
  })
})
