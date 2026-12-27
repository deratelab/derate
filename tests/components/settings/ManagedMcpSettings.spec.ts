// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale, t } from '@/composables/useLocale'
import type { ManagedMcpStatus } from '@/infrastructure/desktop/managedMcp'
import { managedMcpGuideCopy } from '@/features/settings/managedMcpGuide'

const native = vi.hoisted(() => ({ invoke: vi.fn(), clipboard: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => native.invoke(...args) }))
vi.mock('@/infrastructure/desktop/clipboard', () => ({
  writeTextToClipboard: (...args: unknown[]) => native.clipboard(...args)
}))
import ManagedMcpSettings from '@/features/settings/ManagedMcpSettings.vue'

const defaults: ManagedMcpStatus = {
  supported: true,
  state: 'unconfigured',
  nodeSelected: false,
  canEnable: false,
  minNodeMajor: 20,
  observedSessions: 0,
  catalogAvailable: false,
  catalogMode: 'off',
  canEnableCatalog: false
}
const ready: ManagedMcpStatus = {
  ...defaults,
  state: 'disabled',
  nodeSelected: true,
  canEnable: true,
  nodePath: 'D:\\Program Files\\nodejs\\node.exe',
  version: '20.19.4',
  architecture: 'x64',
  source: 'user-selected'
}
const enabled: ManagedMcpStatus = { ...ready, state: 'enabled', canEnable: false }
const enabledCatalogReady: ManagedMcpStatus = {
  ...enabled,
  catalogAvailable: true,
  catalogMode: 'off',
  canEnableCatalog: true
}
const enabledCatalogActive: ManagedMcpStatus = {
  ...enabled,
  catalogAvailable: true,
  catalogMode: 'active',
  canEnableCatalog: false
}
const stopping: ManagedMcpStatus = {
  ...enabled,
  state: 'stopping',
  observedSessions: 1,
  code: 'managed-child-stop-incomplete'
}
const by = (name: string) => '[data-testid="managed-mcp-' + name + '"]'

describe('managed MCP settings native authority', () => {
  beforeEach(() => {
    native.invoke.mockReset()
    native.clipboard.mockReset()
    setLocale('en-US')
  })
  afterEach(() => {
    setLocale('zh-CN')
  })

  it('loads status only, defaults off and never authorizes Catalog', async () => {
    native.invoke.mockResolvedValue(defaults)
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(native.invoke.mock.calls).toEqual([['managed_mcp_status']])
      expect(wrapper.get(by('status')).text()).toBe('Not configured')
      expect(wrapper.get(by('choose')).attributes('disabled')).toBeUndefined()
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.get(by('copy')).attributes()).toHaveProperty('disabled')
      expect(wrapper.findAll('input[type=checkbox]')).toHaveLength(0)
      expect(wrapper.findAll('[role=switch]')).toHaveLength(2)
      expect(wrapper.get(by('enable')).attributes('aria-checked')).toBe('false')
      expect(wrapper.get(by('catalog-toggle')).attributes('aria-checked')).toBe('false')
      expect(wrapper.get(by('catalog-toggle')).attributes()).toHaveProperty('disabled')
      expect(wrapper.find('details').attributes('open')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('uses native picker with no JS path, cancellation preserves unchanged status, duplicate action suppressed', async () => {
    let settle: (value: ManagedMcpStatus) => void = () => {}
    native.invoke.mockImplementation((cmd: string) =>
      cmd === 'managed_mcp_choose_node'
        ? new Promise<ManagedMcpStatus>((resolve) => {
            settle = resolve
          })
        : Promise.resolve(defaults)
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('choose')).trigger('click')
      expect(wrapper.get(by('choose')).attributes()).toHaveProperty('disabled')
      await wrapper.get(by('choose')).trigger('click')
      expect(native.invoke.mock.calls).toEqual([
        ['managed_mcp_status'],
        ['managed_mcp_choose_node']
      ])
      settle({ ...defaults, cancelled: true })
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toBe('Not configured')
      expect(wrapper.get(by('notice')).text()).toContain('unchanged')
      await wrapper.get(by('choose')).trigger('click')
      settle(ready)
      await flushPromises()
      expect(wrapper.get(by('enable')).attributes('disabled')).toBeUndefined()
      expect(wrapper.text()).toContain('20.19.4')
      expect(wrapper.text()).toContain('Turn on the switch above')
      expect(wrapper.get('[title="Last verified version"]').text()).toContain('20.19.4')
      expect(wrapper.text()).toContain('Refreshing status does not execute Node')
      expect(wrapper.get(by('node-path')).text()).toBe('D:\\Program Files\\nodejs\\node.exe')
    } finally {
      wrapper.unmount()
    }
  })

  it('detects local Node candidates on click and selects by opaque token only without exposing paths in templates', async () => {
    const token = '11111111-2222-4333-8444-555555555555'
    native.invoke.mockImplementation((cmd: string) => {
      if (cmd === 'managed_mcp_status') return Promise.resolve(defaults)
      if (cmd === 'managed_mcp_detect_nodes') {
        return Promise.resolve([
          {
            token,
            path: 'D:\\Program Files\\nodejs\\node.exe',
            eligible: true
          },
          {
            path: 'C:\\Legacy\\node.exe',
            eligible: false,
            code: 'runtime-version-invalid'
          }
        ])
      }
      if (cmd === 'managed_mcp_select_detected') return Promise.resolve(ready)
      return Promise.resolve(defaults)
    })
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('detect')).trigger('click')
      await flushPromises()
      const detectedList = wrapper.get(by('detected-list'))
      expect(detectedList.text()).toContain('D:\\Program Files\\nodejs\\node.exe')
      expect(detectedList.text()).toContain('Check after selection')
      expect(detectedList.text()).toContain('C:\\Legacy\\node.exe')
      const buttons = wrapper.findAll(by('use-detected'))
      expect(buttons).toHaveLength(2)
      expect(buttons[0].attributes('disabled')).toBeUndefined()
      expect(buttons[1].attributes()).toHaveProperty('disabled')
      await Promise.all([buttons[0].trigger('click'), buttons[0].trigger('click')])
      expect(wrapper.find(by('detected-list')).exists()).toBe(false)
      await flushPromises()
      expect(native.invoke.mock.calls).toEqual([
        ['managed_mcp_status'],
        ['managed_mcp_detect_nodes'],
        ['managed_mcp_select_detected', { token }]
      ])
      expect(wrapper.get(by('node-path')).text()).toBe('D:\\Program Files\\nodejs\\node.exe')
      expect(wrapper.get(by('enable')).attributes('disabled')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('allows preview via the native picker without materials and never enables', async () => {
    const devMissing: ManagedMcpStatus = {
      ...defaults,
      supported: true,
      state: 'unavailable',
      code: 'managed-materials-unavailable'
    }
    native.invoke.mockImplementation((cmd: string) =>
      cmd === 'managed_mcp_detect_nodes'
        ? Promise.resolve([
            {
              token: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              path: 'D:\\Program Files\\nodejs\\node.exe',
              eligible: true
            }
          ])
        : Promise.resolve(
            cmd === 'managed_mcp_choose_node'
              ? { ...devMissing, nodePath: ready.nodePath }
              : devMissing
          )
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(wrapper.get(by('detect')).attributes('disabled')).toBeUndefined()
      expect(wrapper.get(by('choose')).attributes('disabled')).toBeUndefined()
      await wrapper.get(by('choose')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('node-path')).text()).toBe(ready.nodePath)
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.get(by('reason')).text()).toContain('pnpm tauri build')
      setLocale('zh-CN')
      await flushPromises()
      expect(wrapper.get(by('reason')).text()).toContain('暂时无法自检 Node')
      expect(wrapper.get(by('reason')).text()).toContain('pnpm tauri build')
      await wrapper.get(by('detect')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('detected-list')).text()).toContain(
        'D:\\Program Files\\nodejs\\node.exe'
      )
      expect(wrapper.get(by('use-detected')).attributes('disabled')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('reports an empty search without enabling and keeps manual selection available', async () => {
    native.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === 'managed_mcp_detect_nodes' ? [] : defaults)
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('detect')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('notice')).text()).toContain('No local Node.js found')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.get(by('choose')).attributes('disabled')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('enables only from native readiness and retries pending stop, with no automatic reenabling', async () => {
    let count = 0
    native.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === 'managed_mcp_enable'
          ? enabled
          : cmd === 'managed_mcp_disable'
            ? ++count === 1
              ? stopping
              : ready
            : ready
      )
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('enable')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toBe('Enabled')
      expect(wrapper.text()).toContain('waiting for a client')
      expect(wrapper.get(by('choose')).attributes()).toHaveProperty('disabled')
      await wrapper.get(by('disable')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('disable')).text()).toBe('Retry stop')
      expect(wrapper.find(by('enable')).exists()).toBe(false)
      expect(wrapper.text().match(/Sessions have not drained\./g)).toHaveLength(1)
      await wrapper.get(by('disable')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toBe('Disabled')
      expect(native.invoke.mock.calls).toEqual([
        ['managed_mcp_status'],
        ['managed_mcp_enable'],
        ['managed_mcp_template'],
        ['managed_mcp_disable'],
        ['managed_mcp_disable']
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it('invalid or failed recheck removes enable readiness and never shows raw native error', async () => {
    let recheck = 0
    native.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === 'managed_mcp_recheck'
          ? ++recheck === 1
            ? { ...ready, canEnable: false, code: 'runtime-integrity-invalid' }
            : { ...ready, canEnable: true, catalogAvailable: true, catalogMode: 'active' }
          : ready
      )
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('recheck')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('reason')).text()).toContain('integrity')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      await wrapper.get(by('recheck')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toContain('Unavailable')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.text()).not.toContain('runtime-integrity-invalid')
    } finally {
      wrapper.unmount()
    }
  })

  it('previews and copies fixed JSON/TOML with Unicode/space/backslash and no client configuration mutation', async () => {
    const command = 'C:\\Synthetic folder\\测试\\derate-catalog.exe'
    native.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === 'managed_mcp_template' ? { command, args: ['managed-mcp'] } : ready)
    )
    native.clipboard.mockResolvedValue({ ok: true, channel: 'async-api' })
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('preview')).trigger('click')
      await flushPromises()
      const json = (wrapper.get(by('template')).element as HTMLTextAreaElement).value
      expect(JSON.parse(json)).toEqual({
        mcpServers: { derate: { command, args: ['managed-mcp'] } }
      })
      expect(wrapper.get(by('format-json')).attributes('aria-checked')).toBe('true')
      expect(wrapper.get(by('format-toml')).attributes('aria-checked')).toBe('false')
      await wrapper.get(by('format-toml')).trigger('click')
      expect(wrapper.get(by('format-json')).attributes('aria-checked')).toBe('false')
      expect(wrapper.get(by('format-toml')).attributes('aria-checked')).toBe('true')
      const toml = (wrapper.get(by('template')).element as HTMLTextAreaElement).value
      expect(toml).toBe(
        '[mcp_servers.derate]\ncommand = ' + JSON.stringify(command) + '\nargs = ["managed-mcp"]\n'
      )
      await wrapper.get(by('copy')).trigger('click')
      await flushPromises()
      expect(native.clipboard).toHaveBeenCalledWith(toml)
      expect(native.invoke.mock.calls).toEqual([['managed_mcp_status'], ['managed_mcp_template']])
      expect(wrapper.get(by('notice')).text()).toContain('Client configuration unchanged')
      setLocale('zh-CN')
      await flushPromises()
      expect(wrapper.get(by('copy')).text()).toBe('复制配置')
      expect(wrapper.text()).toContain('模型提供方')
      expect((wrapper.get(by('template')).element as HTMLTextAreaElement).value).toBe(toml)
    } finally {
      wrapper.unmount()
    }
  })

  it('unsupported host or unsafe template cannot activate or copy', async () => {
    native.invoke.mockRejectedValueOnce('sensitive C:\\local path')
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(wrapper.text()).not.toContain('sensitive')
      expect(wrapper.get(by('choose')).attributes()).toHaveProperty('disabled')
      native.invoke.mockImplementation((cmd: string) =>
        Promise.resolve(
          cmd === 'managed_mcp_template'
            ? {
                command: 'C:\\Synthetic\\derate-catalog.exe',
                args: ['managed-mcp', '--catalog-profile']
              }
            : ready
        )
      )
      await wrapper.get(by('refresh')).trigger('click')
      await flushPromises()
      await wrapper.get(by('preview')).trigger('click')
      await flushPromises()
      expect(wrapper.find(by('template')).exists()).toBe(false)
      expect(wrapper.get(by('copy')).attributes()).toHaveProperty('disabled')
      expect(native.clipboard).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it('does not equate missing TTL session observations with an empty or drained process table', async () => {
    native.invoke.mockResolvedValue({
      ...enabled,
      code: 'managed-observation-unavailable',
      observedSessions: 0
    })
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toBe('Enabled')
      expect(wrapper.get(by('reason')).text()).toContain(
        'does not establish that sessions have drained'
      )
      expect(wrapper.text()).not.toContain('waiting for a client')
      expect(wrapper.get(by('disable')).attributes('disabled')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('applies drifted native status and clears stale template even when picker is cancelled', async () => {
    const command = 'C:\\Synthetic folder\\derate-catalog.exe'
    native.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === 'managed_mcp_template'
          ? { command, args: ['managed-mcp'] }
          : cmd === 'managed_mcp_choose_node'
            ? {
                ...ready,
                canEnable: false,
                code: 'managed-materials-integrity-invalid',
                cancelled: true
              }
            : ready
      )
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('preview')).trigger('click')
      await flushPromises()
      expect(wrapper.find(by('template')).exists()).toBe(true)
      await wrapper.get(by('choose')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('notice')).text()).toContain('unchanged')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.get(by('reason')).text()).toContain('Missing or invalid MCP files')
      expect(wrapper.find(by('template')).exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('dynamically maps offline-only vs catalog-enabled guide copy without relaxing fail-closed DTO validation', () => {
    const offline = managedMcpGuideCopy(false)
    const withCatalog = managedMcpGuideCopy(true)
    expect(offline).not.toEqual(withCatalog)

    setLocale('zh-CN')
    expect(t(offline.valuePropositionKey)).toContain('离线电路计算')
    expect(t(offline.valuePropositionKey)).not.toContain('本地器件库')
    expect(t(offline.tryPromptKey)).toContain('Buck')
    expect(t(offline.tryNoteKey)).toContain('不访问本地器件库')
    expect(t(withCatalog.valuePropositionKey)).toContain('只读本地器件库查询')
    expect(t(withCatalog.valuePropositionKey)).toContain('不授予本地信任')
    expect(t(withCatalog.tryPromptKey)).toContain('不替代原厂规格书核验')

    setLocale('en-US')
    expect(t(offline.valuePropositionKey)).toContain('offline circuit calculators')
    expect(t(offline.valuePropositionKey)).not.toContain('Catalog')
    expect(t(offline.tryPromptKey)).toContain('Buck')
    expect(t(withCatalog.valuePropositionKey)).toContain('read-only local Catalog')
    expect(t(withCatalog.valuePropositionKey)).toContain('no local trust')
    expect(t(withCatalog.tryPromptKey)).toContain('datasheet verification')
  })

  it('supports keyboard format changes and copies a plain-text prompt without chat inputs', async () => {
    native.invoke.mockResolvedValue(enabled)
    native.clipboard.mockResolvedValue({ ok: true, channel: 'async-api' })
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(wrapper.get(by('disable')).attributes('aria-checked')).toBe('true')
      expect(wrapper.find(by('steps')).exists()).toBe(false)
      expect(wrapper.get(by('value')).text()).toContain('offline circuit calculators')
      expect(wrapper.get(by('format-cards')).findAll('img')).toHaveLength(0)

      await wrapper.get(by('format-cards')).trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.get(by('format-toml')).attributes('aria-checked')).toBe('true')
      await wrapper.get(by('format-cards')).trigger('keydown', { key: 'ArrowLeft' })
      expect(wrapper.get(by('format-json')).attributes('aria-checked')).toBe('true')

      const trySection = wrapper.get(by('try-section'))
      expect(trySection.findAll('input, textarea')).toHaveLength(0)
      const promptText = wrapper.get(by('try-prompt')).text()
      expect(promptText).toContain('Buck')
      await wrapper.get(by('copy-try')).trigger('click')
      await flushPromises()
      expect(native.clipboard).toHaveBeenCalledWith(promptText)
      expect(wrapper.get(by('notice')).text()).toContain('Prompt copied')
      expect(native.invoke.mock.calls).toEqual([['managed_mcp_status'], ['managed_mcp_template']])
    } finally {
      wrapper.unmount()
    }
  })

  it('requires explicit confirmation to enable read-only Catalog sharing, updates guide copy dynamically, and revokes immediately on disable', async () => {
    native.invoke.mockImplementation((cmd: string) => {
      if (cmd === 'managed_mcp_status') return Promise.resolve(enabledCatalogReady)
      if (cmd === 'managed_mcp_template')
        return Promise.resolve({
          command: 'C:\\Synthetic\\derate-catalog.exe',
          args: ['managed-mcp']
        })
      if (cmd === 'managed_mcp_enable_catalog') return Promise.resolve(enabledCatalogActive)
      if (cmd === 'managed_mcp_disable_catalog') return Promise.resolve(enabledCatalogReady)
      return Promise.resolve(enabledCatalogReady)
    })
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      expect(wrapper.get(by('catalog-status')).text()).toBe('Off')
      expect(wrapper.get(by('catalog-toggle')).attributes('aria-checked')).toBe('false')
      expect(wrapper.get(by('catalog-toggle')).attributes('disabled')).toBeUndefined()
      expect(wrapper.get(by('value')).text()).toContain('offline circuit calculators')
      expect(wrapper.get(by('value')).text()).not.toContain('Catalog')

      // Opening confirmation does not invoke native enable; cancel leaves state untouched.
      await wrapper.get(by('catalog-toggle')).trigger('click')
      expect(wrapper.find(by('catalog-confirm')).exists()).toBe(true)
      expect(wrapper.get(by('catalog-confirm')).text()).toContain('model providers')
      expect(wrapper.get(by('catalog-confirm')).text()).toContain('zero-trust')
      await wrapper.get(by('catalog-confirm-cancel')).trigger('click')
      expect(wrapper.find(by('catalog-confirm')).exists()).toBe(false)
      expect(native.invoke.mock.calls).toEqual([['managed_mcp_status'], ['managed_mcp_template']])

      // Confirming enables read-only Catalog sharing and dynamically upgrades guide copy.
      await wrapper.get(by('catalog-toggle')).trigger('click')
      await wrapper.get(by('catalog-confirm-enable')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('catalog-status')).text()).toBe('Shared (read-only)')
      expect(wrapper.get(by('catalog-toggle')).attributes('aria-checked')).toBe('true')
      expect(wrapper.get(by('value')).text()).toContain('read-only local Catalog')
      expect(wrapper.get(by('value')).text()).toContain('no local trust')
      expect(wrapper.get(by('try-prompt')).text()).toContain('datasheet verification')

      // Disabling revokes immediately without confirmation and restores offline-only copy.
      await wrapper.get(by('catalog-toggle')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('catalog-status')).text()).toBe('Off')
      expect(wrapper.get(by('catalog-toggle')).attributes('aria-checked')).toBe('false')
      expect(wrapper.get(by('value')).text()).toContain('offline circuit calculators')
      expect(wrapper.get(by('value')).text()).not.toContain('Catalog')
      expect(native.invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
        'managed_mcp_status',
        'managed_mcp_template',
        'managed_mcp_enable_catalog',
        'managed_mcp_template',
        'managed_mcp_disable_catalog',
        'managed_mcp_template'
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it('fails closed on malformed or impossible catalog sharing payloads', async () => {
    const malformedPayloads = [
      { ...enabledCatalogReady, catalogMode: 'unexpected' },
      { ...enabledCatalogReady, catalogAvailable: false, catalogMode: 'active' },
      { ...enabledCatalogReady, catalogAvailable: false, canEnableCatalog: true },
      { ...ready, catalogAvailable: true, catalogMode: 'active', canEnableCatalog: false },
      { ...ready, catalogAvailable: true, catalogMode: 'off', canEnableCatalog: true },
      { ...enabledCatalogActive, canEnableCatalog: true },
      {
        ...defaults,
        supported: false,
        state: 'unavailable',
        catalogAvailable: true,
        catalogMode: 'off',
        canEnableCatalog: false
      }
    ]
    for (const payload of malformedPayloads) {
      native.invoke.mockResolvedValueOnce(payload)
      const wrapper = mount(ManagedMcpSettings)
      try {
        await flushPromises()
        expect(wrapper.get(by('status')).text()).toBe('Unavailable')
        expect(wrapper.get(by('catalog-toggle')).attributes('aria-checked')).toBe('false')
        expect(wrapper.get(by('catalog-toggle')).attributes()).toHaveProperty('disabled')
        expect(wrapper.get(by('value')).text()).not.toContain('Catalog')
      } finally {
        wrapper.unmount()
      }
    }
  })
})
