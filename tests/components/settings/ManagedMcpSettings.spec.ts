// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import type { ManagedMcpStatus } from '@/infrastructure/desktop/managedMcp'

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
  observedSessions: 0,
  catalogAvailable: false
}
const ready: ManagedMcpStatus = {
  ...defaults,
  state: 'disabled',
  nodeSelected: true,
  canEnable: true,
  version: '24.24.0',
  architecture: 'x64',
  source: 'official-node'
}
const enabled: ManagedMcpStatus = { ...ready, state: 'enabled', canEnable: false }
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
      const boxes = wrapper.findAll('input[type=checkbox]')
      expect(boxes).toHaveLength(2)
      expect(
        boxes.every(
          (box) =>
            box.attributes().disabled !== undefined && !(box.element as HTMLInputElement).checked
        )
      ).toBe(true)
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
      expect(wrapper.text()).toContain('24.24.0')
      expect(wrapper.text()).toContain('Last verified version')
      expect(wrapper.text()).toContain('Refreshing status does not execute Node')
      expect(wrapper.text()).not.toContain('node.exe')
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
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.text().match(/Sessions have not drained\./g)).toHaveLength(1)
      await wrapper.get(by('disable')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toBe('Disabled')
      expect(native.invoke.mock.calls).toEqual([
        ['managed_mcp_status'],
        ['managed_mcp_enable'],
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
            ? { ...ready, canEnable: false, code: 'runtime-signature-invalid' }
            : { ...ready, canEnable: true, catalogAvailable: true }
          : ready
      )
    )
    const wrapper = mount(ManagedMcpSettings)
    try {
      await flushPromises()
      await wrapper.get(by('recheck')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('reason')).text()).toContain('signature')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      await wrapper.get(by('recheck')).trigger('click')
      await flushPromises()
      expect(wrapper.get(by('status')).text()).toContain('Unavailable')
      expect(wrapper.get(by('enable')).attributes()).toHaveProperty('disabled')
      expect(wrapper.text()).not.toContain('runtime-signature-invalid')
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
      await wrapper.get('#mcp-template-format').setValue('toml')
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
      expect(wrapper.get(by('copy')).text()).toBe('复制模板')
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
      expect(wrapper.get(by('reason')).text()).toContain('Managed materials')
      expect(wrapper.find(by('template')).exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
})
