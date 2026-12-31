// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CatalogLocalMaintenance from '@/features/settings/CatalogLocalMaintenance.vue'
import CatalogMaintenance from '@/features/settings/CatalogMaintenance.vue'
import { setLocale } from '@/composables/useLocale'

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
const OLD_GEN = '2025-04-01T08:00:00Z'
const NEXT_GEN = '2025-04-03T08:00:00Z'
const IMPORT_TOKEN = '00000000-0000-4000-8000-000000000001'
const HISTORY_TOKEN = '00000000-0000-4000-8000-000000000002'
const LATE_TOKEN = '00000000-0000-4000-8000-000000000003'
const oldPoint = { version: 'v1', generatedAt: OLD_GEN, archiveSha256: 'b'.repeat(64) }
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
  shadowedCount: 1 as number | undefined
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
  projectionBytes: 1024,
  counts: { draft: 2, verified: 1, tombstone: 1 }
})
const mountedImportSummary = (
  generation = 7,
  point = oldPoint,
  usage = 'reference',
  enabled = true
) =>
  nativeSummary(generation, [
    {
      ...mountFixture('library', 0),
      ...point,
      usage,
      enabled,
      sourceId: 'external:archive:' + point.archiveSha256
    }
  ])
const importPreview = (sourceChanged = true) => ({
  token: IMPORT_TOKEN,
  expectedGeneration: 7,
  packageId: 'library',
  version: 'v2',
  archiveSha256: HASH,
  generatedAt: GEN,
  partCount: 8,
  sourceChanged,
  canReauthorizeSelection: false,
  current: sourceChanged ? oldPoint : null,
  highest: sourceChanged ? oldPoint : null,
  olderDirection: null,
  impact: { added: 2, overridden: 2, shadowed: 4, draft: 5, tombstone: 3, retiredWinners: 0 }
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
  it('keeps recovery controls available and submits selected source IDs as one atomic disable request', async () => {
    let generation = 7
    let bytes = 18 * 1024 * 1024
    const mounts = [mountFixture('second', 1), mountFixture('first', 0)]
    api.invoke.mockImplementation(async (command: string, args: any) => {
      if (command === 'catalog_local_summary') return { ...nativeSummary(generation, mounts), projectionBytes: bytes }
      if (command === 'catalog_local_change') {
        expect(args).toEqual({ expectedGeneration: 7, change: { kind: 'disableBatch', packageIds: ['first', 'second'] } })
        generation++
        bytes = 16 * 1024 * 1024
        return generation
      }
      throw new Error('Unexpected IPC: ' + command)
    })
    const wrapper = track(local())
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-read-restricted"]').text()).toContain('读取受限')
    expect(wrapper.get('[data-testid="catalog-local-projection-bytes"]').text()).toContain('18874368 / 16777216')
    expect(wrapper.get('[data-testid="catalog-local-choose"]').attributes('disabled')).toBeDefined()
    const batch = wrapper.get('[data-testid="catalog-local-disable-batch"]')
    expect(batch.attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="catalog-local-mount-first"] input[type="checkbox"]').setValue(true)
    await wrapper.get('[data-testid="catalog-local-mount-second"] input[type="checkbox"]').setValue(true)
    expect(batch.attributes('disabled')).toBeUndefined()
    await batch.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-read-restricted"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="catalog-local-choose"]').attributes('disabled')).toBeUndefined()
    expect(api.invoke.mock.calls.filter(([cmd]) => cmd === 'catalog_local_change')).toHaveLength(1)
  })

  it('keeps the reduced-but-still-over-limit state and failed batch selection without reporting success', async () => {
    let generation = 7
    let bytes = 18 * 1024 * 1024
    let refuse = true
    const mounts = [mountFixture('first', 0), mountFixture('second', 1)]
    api.invoke.mockImplementation(async (command: string, args: { expectedGeneration: number; change: { kind: string; packageIds?: string[] } }) => {
      if (command === 'catalog_local_summary') return { ...nativeSummary(generation, mounts), projectionBytes: bytes }
      if (command === 'catalog_local_change') {
        expect(args.expectedGeneration).toBe(generation)
        if (refuse) throw { code: 'catalog-local-budget' }
        if (args.change.kind === 'enabled') { bytes = 16.5 * 1024 * 1024; mounts[0].enabled = false }
        else { expect(args.change.packageIds).toEqual(['second']); bytes = 16 * 1024 * 1024; mounts[1].enabled = false }
        return ++generation
      }
      throw new Error('Unexpected IPC: ' + command)
    })
    const wrapper = track(local())
    await flushPromises()
    const notice = () => wrapper.get('[data-testid="catalog-local-read-restricted"]')
    const second = () => wrapper.get('[data-testid="catalog-local-mount-second"] input[type="checkbox"]')
    await second().setValue(true)
    await wrapper.get('[data-testid="catalog-local-disable-batch"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect((second().element as HTMLInputElement).checked).toBe(true)
    expect(notice().text()).toContain('读取受限')
    refuse = false
    await wrapper.get('[data-testid="catalog-local-mount-first"]').findAll('button').find(button => button.text() === '停用')!.trigger('click')
    await flushPromises()
    expect(notice().text()).toContain('读取受限')
    expect((second().element as HTMLInputElement).checked).toBe(false)
    try {
      setLocale('en-US')
      await flushPromises()
      expect(notice().text()).toContain('Mounted, but reading is restricted')
      expect(wrapper.get('[data-testid="catalog-local-disable-batch"]').text()).toBe('Disable selected sources')
      await second().setValue(true)
      await wrapper.get('[data-testid="catalog-local-disable-batch"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-read-restricted"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="catalog-local-choose"]').attributes('disabled')).toBeUndefined()
    } finally { setLocale('zh-CN') }
  })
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
    const current = oldPoint
    stubIPC({
      catalog_local_summary: () => mountedImportSummary(generation, current, 'selection'),
      catalog_local_preview: () => ({
        ...importPreview(),
        current,
        highest: current,
        canReauthorizeSelection: true
      }),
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
      token: IMPORT_TOKEN,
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
        current: {
          version: 'current',
          generatedAt: olderDirection === 'forward' ? OLD_GEN : NEXT_GEN,
          archiveSha256: 'b'.repeat(64)
        },
        highest: {
          version: 'maximum',
          generatedAt: '2025-04-04T08:00:00Z',
          archiveSha256: 'c'.repeat(64)
        },
        olderDirection
      }
      stubIPC({
        catalog_local_summary: () => mountedImportSummary(generation, older.current),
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
      expect(api.invoke).toHaveBeenCalledWith('catalog_local_discard', { token: IMPORT_TOKEN })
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
        token: IMPORT_TOKEN,
        replaceSource: true,
        useOlderVersion: true
      })
    }
  )

  it('shows impact and sends explicit replacement consent only after checkbox confirmation', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () => mountedImportSummary(generation),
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
      token: IMPORT_TOKEN,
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
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: IMPORT_TOKEN })
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    const late = pending<ReturnType<typeof importPreview>>()
    stubIPC({
      catalog_local_preview: () => late.promise,
      catalog_local_discard: () => undefined
    })
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    wrappers.pop()
    wrapper.unmount()
    late.resolve({ ...importPreview(false), token: LATE_TOKEN })
    await flushPromises()
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: LATE_TOKEN })
  })

  it('guards history clear behind an exact package ID and surfaces lost rollback protection', async () => {
    let generation = 7
    stubIPC({
      catalog_local_summary: () => nativeSummary(generation),
      catalog_local_history_preview: () => ({
        ...history,
        token: HISTORY_TOKEN,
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
      token: HISTORY_TOKEN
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
      catalog_local_summary: () =>
        nativeSummary(7, [
          { ...mountFixture('masked-by', 0), version: 'v3' },
          { ...mountFixture('example', 1), version: 'v4' }
        ]),
      catalog_local_lookup: () => ({
        partKey: 'samsung:AbC-01+T:2',
        packageId: 'masked-by',
        version: 'v3',
        archiveSha256: HASH,
        usage: 'reference',
        origin: 'external',
        record: { mfr: 'samsung', mpn: 'AbC-01+T:2', schemaKey: 'mlcc', status: 'tombstone' }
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
        archiveSha256: HASH,
        usage: 'reference',
        origin: 'external',
        record: {
          mfr: 'samsung',
          mpn: 'Named-only',
          schemaKey: 'mlcc',
          status: 'verified',
          seriesName: 'Display Series'
        }
      })
    })
    await form.findAll('input')[1].setValue('Named-only')
    await form.trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-lookup"]').text()).toMatch(
      /Display Series\s*（未标注系列组）/
    )
  })

  const previewToken = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
  const actualPreview = (token = previewToken(1)) => ({
    ...importPreview(false),
    token,
    canReauthorizeSelection: false,
    current: null,
    highest: null,
    olderDirection: null,
    impact: { added: 8, overridden: 0, shadowed: 0, draft: 0, tombstone: 0, retiredWinners: 0 }
  })

  it('releases four malformed preview tokens immediately so a fifth legal preview fits the native four-slot budget', async () => {
    const malformed = [
      { canReauthorizeSelection: undefined },
      { impact: { ...actualPreview().impact, shadowed: -1 } },
      { generatedAt: '2025-02-30T08:00:00Z' },
      { olderDirection: 'backward', current: null, highest: null }
    ]
    const tokens = new Set<string>()
    let attempts = 0
    api.invoke.mockImplementation(async (command, args) => {
      if (command === 'catalog_local_summary') return nativeSummary()
      if (command === 'catalog_local_preview') {
        if (tokens.size === 4) throw { code: 'preview-unavailable' }
        const token = previewToken(++attempts)
        tokens.add(token)
        return { ...actualPreview(token), ...malformed[attempts - 1] }
      }
      if (command === 'catalog_local_discard') {
        tokens.delete(args.token)
        return
      }
      throw new Error('Unexpected write: ' + command)
    })
    const wrapper = track(local())
    await flushPromises()
    for (let i = 1; i <= 4; i++) {
      await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', {
        token: previewToken(i)
      })
      expect(tokens.size).toBe(0)
    }
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(attempts).toBe(5)
    expect(wrapper.get('[data-testid="catalog-local-preview-impact"]').text()).toContain('被遮蔽 0')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(tokens.size).toBe(1)
    await getButton(wrapper, '取消预览').trigger('click')
    await flushPromises()
    expect(tokens.size).toBe(0)
  })

  it.each([
    ['stale generation', { expectedGeneration: 6 }],
    ['invalid package identity', { packageId: 'Invalid/name' }],
    ['invalid version', { version: 'v 2' }],
    ['invalid digest', { archiveSha256: 'x'.repeat(64) }],
    ['zero records', { partCount: 0 }],
    ['year zero', { generatedAt: '0000-01-01T00:00:00Z' }],
    ['midnight rollover', { generatedAt: '2025-04-02T24:00:00Z' }],
    ['non-leap century', { generatedAt: '2100-02-29T08:00:00Z' }],
    ['excess timestamp precision', { generatedAt: '2025-04-02T08:00:00.1234567890Z' }],
    ['non-boolean source change', { sourceChanged: 'false' }],
    ['unauthorized reauthorization', { canReauthorizeSelection: true }],
    ['malformed current version', { current: { ...oldPoint, archiveSha256: 'wrong' } }],
    ['malformed highest version', { highest: { ...oldPoint, generatedAt: 'yesterday' } }],
    ['fabricated mounted identity', { current: oldPoint, highest: oldPoint }],
    ['false source binding claim', { sourceChanged: true }],
    ['reserved package identity', { packageId: 'deratereference-seed-subset' }],
    ['impossible impact sum', { impact: { ...actualPreview().impact, added: 9 } }],
    ['incomplete impact classification', { impact: { ...actualPreview().impact, added: 7 } }],
    ['impossible status sum', { impact: { ...actualPreview().impact, draft: 5, tombstone: 4 } }],
    [
      'retired winners without a mount',
      { impact: { ...actualPreview().impact, retiredWinners: 1 } }
    ],
    ['missing native direction', { olderDirection: undefined }],
    [
      'missing affected-record count',
      { impact: { ...actualPreview().impact, retiredWinners: undefined } }
    ]
  ])(
    'rejects %s in an import preview, discards its native token and never confirms',
    async (_, patch) => {
      const token = previewToken(6)
      stubIPC({
        catalog_local_summary: () => nativeSummary(),
        catalog_local_preview: () => ({ ...actualPreview(token), ...patch }),
        catalog_local_discard: () => undefined
      })
      const wrapper = track(local())
      await flushPromises()
      await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token })
      expect(api.invoke.mock.calls.some(([command]) => command === 'catalog_local_confirm')).toBe(
        false
      )
    }
  )

  it('rejects an unknown equal-time version when the unmounted history enumerates all accepted versions', async () => {
    stubIPC({
      catalog_local_summary: () => ({
        ...nativeSummary(),
        history: [
          {
            packageId: 'library',
            sourceId: 'external:archive:' + oldPoint.archiveSha256,
            generatedAt: GEN,
            versions: 1,
            versionIds: ['v1']
          }
        ]
      }),
      catalog_local_preview: () => ({
        ...actualPreview(),
        sourceChanged: true,
        highest: { ...oldPoint, generatedAt: GEN }
      }),
      catalog_local_discard: () => undefined
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: IMPORT_TOKEN })
  })

  it('rejects contradictory same-version archive identity and accepts the exact no-op with zero impact', async () => {
    const point = { version: 'v2', generatedAt: GEN, archiveSha256: HASH }
    let valid = false
    stubIPC({
      catalog_local_summary: () => mountedImportSummary(7, point),
      catalog_local_preview: () => ({
        ...actualPreview(),
        current: point,
        highest: point,
        sourceChanged: !valid,
        archiveSha256: valid ? HASH : oldPoint.archiveSha256,
        impact: { ...actualPreview().impact, added: 0 }
      }),
      catalog_local_discard: () => undefined
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: IMPORT_TOKEN })
    valid = true
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-preview-impact"]').text()).toContain('被遮蔽 0')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it.each(['reference', 'disabled', 'missing current'] as const)(
    'rejects reauthorization not justified by the validated mount (%s)',
    async (condition) => {
      stubIPC({
        catalog_local_summary: () =>
          mountedImportSummary(
            7,
            oldPoint,
            condition === 'reference' ? 'reference' : 'selection',
            condition !== 'disabled'
          ),
        catalog_local_preview: () => ({
          ...importPreview(),
          canReauthorizeSelection: true,
          current: condition === 'missing current' ? null : oldPoint
        }),
        catalog_local_discard: () => undefined
      })
      const wrapper = track(local())
      await flushPromises()
      await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
      expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: IMPORT_TOKEN })
    }
  )

  it.each(['same-time', 'unmounted'] as const)(
    'keeps the legal %s rollback direction and exact fractional UTC ordering',
    async (olderDirection) => {
      const at = '2025-04-02T08:00:00.000000001Z'
      const high = {
        ...oldPoint,
        version: 'highest',
        generatedAt: '2025-04-02T08:00:00.000000002Z'
      }
      stubIPC({
        catalog_local_summary: () =>
          olderDirection === 'same-time'
            ? mountedImportSummary(7, { ...oldPoint, generatedAt: at })
            : {
                ...nativeSummary(),
                history: [
                  {
                    packageId: 'library',
                    sourceId: 'external:archive:' + high.archiveSha256,
                    generatedAt: high.generatedAt,
                    versions: 2,
                    versionIds: ['highest', 'v2']
                  }
                ]
              },
        catalog_local_preview: () => ({
          ...actualPreview(),
          generatedAt: at,
          sourceChanged: true,
          current: olderDirection === 'unmounted' ? null : { ...oldPoint, generatedAt: at },
          highest: high,
          olderDirection
        }),
        catalog_local_discard: () => undefined
      })
      const wrapper = track(local())
      await flushPromises()
      await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="catalog-local-older-version"]').text()).toContain('highest')
      expect(getButton(wrapper, '确认切换至所选版本').attributes()).toHaveProperty('disabled')
      await getButton(wrapper, '取消预览').trigger('click')
      await flushPromises()
      expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', {
        token: previewToken(1)
      })
    }
  )

  it.each([
    ['missing', undefined],
    ['non-UUID', 'not-a-native-token'],
    ['wrong type', 123]
  ])('does not synthesize a discard for a %s token or display its preview', async (_, token) => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_preview: () => ({ ...actualPreview(), token })
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(api.invoke.mock.calls.map(([command]) => command)).toEqual([
      'catalog_local_summary',
      'catalog_local_preview'
    ])
  })

  it('retains a safe error if discarding a malformed result fails and treats null file selection as cancellation', async () => {
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_preview: () => null
    })
    const wrapper = track(local())
    await flushPromises()
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    stubIPC({
      catalog_local_preview: () => ({ ...actualPreview(), archiveSha256: 'invalid' }),
      catalog_local_discard: () => {
        throw new Error('C:/synthetic/path/secret.zip')
      }
    })
    await wrapper.get('[data-testid="catalog-local-choose"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="catalog-local-preview"]').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('secret.zip')
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token: previewToken(1) })
  })

  it.each([
    ['stale generation', { expectedGeneration: 6 }],
    ['wrong package', { packageId: 'different-package' }],
    ['changed source', { sourceId: 'another-source' }],
    ['duplicate history versions', { versions: ['v1', 'v1'] }],
    ['wrong history versions', { versions: ['v1', 'v3'] }],
    ['malformed time', { generatedAt: 'not-a-time' }]
  ])(
    'rejects a %s history preview and releases its real token without a write',
    async (_, patch) => {
      const token = previewToken(8)
      stubIPC({
        catalog_local_summary: () => nativeSummary(),
        catalog_local_history_preview: () => ({
          ...history,
          token,
          expectedGeneration: 7,
          ...patch
        }),
        catalog_local_discard: () => undefined
      })
      const wrapper = track(local())
      await flushPromises()
      await getButton(wrapper, '查看清除历史影响').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-recovery"]').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token })
      expect(
        api.invoke.mock.calls.some(([command]) => command === 'catalog_local_history_confirm')
      ).toBe(false)
    }
  )

  it('discards a late history preview after its owning view unmounts', async () => {
    const late = pending<unknown>()
    const token = previewToken(9)
    stubIPC({
      catalog_local_summary: () => nativeSummary(),
      catalog_local_history_preview: () => late.promise,
      catalog_local_discard: () => undefined
    })
    const wrapper = track(local())
    await flushPromises()
    await getButton(wrapper, '查看清除历史影响').trigger('click')
    wrappers.pop()
    wrapper.unmount()
    late.resolve({ ...history, token, expectedGeneration: 7 })
    await flushPromises()
    expect(api.invoke).toHaveBeenLastCalledWith('catalog_local_discard', { token })
  })

  it('validates the full summary and shows an explicit missing shadow count instead of undefined or zero', async () => {
    const missing = { ...mountFixture('first', 0), shadowedCount: undefined }
    const zero = { ...mountFixture('second', 1), shadowedCount: 0 }
    stubIPC({ catalog_local_summary: () => nativeSummary(7, [missing, zero]) })
    const wrapper = track(local())
    await flushPromises()
    expect(wrapper.get('[data-testid="catalog-local-mount-first"]').text()).toContain('被遮蔽 —')
    expect(wrapper.get('[data-testid="catalog-local-mount-second"]').text()).toContain('被遮蔽 0')
    stubIPC({ catalog_local_summary: () => nativeSummary(8, [{ ...missing, shadowedCount: -1 }]) })
    await getButton(wrapper, '刷新状态').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).not.toContain('undefined')
    expect(wrapper.get('[data-testid="catalog-local-generation"]').text()).toContain('代数 7')
  })

  it.each([
    ['unknown record status', { status: 'unsupported' }, {}],
    ['non-text series', { series: 42 }, {}],
    ['non-text series name', { seriesName: [] }, {}],
    ['wrong part identity', { mpn: 'Another' }, {}],
    ['wrong mount version', {}, { version: 'v9' }],
    ['wrong mount digest', {}, { archiveSha256: 'b'.repeat(64) }],
    ['unauthorized mount usage', {}, { usage: 'selection' }]
  ])(
    'rejects exact lookup with %s and accepts normal not-found null',
    async (_, patch, responsePatch) => {
      stubIPC({
        catalog_local_summary: () => nativeSummary(),
        catalog_local_lookup: () => ({
          partKey: 'samsung:Exact-01+T',
          packageId: 'first',
          version: 'v1',
          archiveSha256: HASH,
          usage: 'reference',
          origin: 'external',
          record: {
            mfr: 'samsung',
            mpn: 'Exact-01+T',
            schemaKey: 'mlcc',
            status: 'draft',
            ...patch
          },
          ...responsePatch
        })
      })
      const wrapper = track(local())
      await flushPromises()
      const form = wrapper.get('form')
      await form.findAll('input')[0].setValue('samsung')
      await form.findAll('input')[1].setValue('Exact-01+T')
      await form.trigger('submit')
      await flushPromises()
      expect(wrapper.find('[data-testid="catalog-local-lookup"]').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      stubIPC({ catalog_local_lookup: () => null })
      await form.trigger('submit')
      await flushPromises()
      expect(wrapper.text()).toContain('当前快照没有该身份')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    }
  )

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
