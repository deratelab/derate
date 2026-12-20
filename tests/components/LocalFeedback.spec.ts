// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  invoke: vi.fn(),
  clipboardWrite: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => runtime.invoke(...args)
}))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.0' }))
vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: (...args: unknown[]) => runtime.clipboardWrite(...args)
}))
vi.mock('element-plus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('element-plus')>()
  return {
    ...actual,
    ElMessage: {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn()
    }
  }
})

import DiagnosticSettings from '@/features/settings/DiagnosticSettings.vue'
import FeedbackDialog from '@/features/settings/FeedbackDialog.vue'
import { disposeCatalogApplication } from '@/data/catalog/application'
import { localSummaryFixture } from '../catalog/record-fixture'
import { FEEDBACK_SCHEMA_VERSION } from '@/utils/feedback'

const uiStubs = {
  ElButton: {
    emits: ['click'],
    props: ['disabled', 'loading', 'type', 'size', 'link'],
    template: '<button type="button" :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>'
  },
  ElSwitch: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />'
  },
  ElCheckbox: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<label><input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" /><slot /></label>'
  },
  ElInput: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>'
  },
  ElDialog: {
    props: ['modelValue', 'title'],
    template:
      '<div v-if="modelValue" role="dialog" :aria-label="title"><slot /><div class="dialog-footer"><slot name="footer" /></div></div>'
  },
  ConfigGlobal: { template: '<div><slot /></div>' },
  ToolSearchDialog: { template: '<div />' }
}

describe('Local feedback and diagnostics', () => {
  beforeEach(() => {
    localStorage.clear()
    disposeCatalogApplication()
    runtime.clipboardWrite.mockReset()
    runtime.clipboardWrite.mockResolvedValue({ ok: true, channel: 'async-api' })
    runtime.invoke.mockReset()
    runtime.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'catalog_local_summary') return localSummaryFixture()
      if (cmd === 'diagnostics_status') return true
      if (cmd === 'diagnostics_export') return 'exported'
      if (cmd === 'diagnostics_snapshot') return '{"event":"spec","module":"spec"}\n'
      if (cmd === 'feedback_export') return 'exported'
      return null
    })
  })

  afterEach(() => {
    disposeCatalogApplication()
  })

  it('retains local diagnostics and the general feedback entry', async () => {
    const wrapper = mount(DiagnosticSettings, { global: { stubs: uiStubs } })
    await flushPromises()

    expect(wrapper.text()).not.toContain('匿名使用统计')
    expect(runtime.invoke).toHaveBeenCalledWith('diagnostics_status')
    expect(wrapper.text()).toContain('本机诊断导出')
    expect(wrapper.text()).not.toContain('待发队列')
    expect(wrapper.text()).not.toContain('未配置远端接收地址')
    const exportButton = wrapper.findAll('button').find((button) => button.text() === '导出诊断')
    expect(exportButton).toBeDefined()
    await exportButton!.trigger('click')
    await flushPromises()
    expect(runtime.invoke).toHaveBeenCalledWith('diagnostics_export')
    // 打开提交反馈弹窗，默认不勾选脱敏诊断
    await wrapper.get('[data-testid="open-general-feedback"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="feedback-dialog"]').exists()).toBe(true)
    const diagCheckbox = wrapper.get('[data-testid="feedback-include-diagnostics"] input')
    expect((diagCheckbox.element as HTMLInputElement).checked).toBe(false)
    wrapper.unmount()
  })

  it('FeedbackDialog supports editable prefilled draft, default-unchecked diagnostics, and offline copy/export producing partbench.feedback/1.0 JSON', async () => {
    const wrapper = mount(FeedbackDialog, {
      props: {
        modelValue: true,
        kind: 'missing_spec',
        title: '反馈缺失规格',
        context: {
          workspace: 'part-selection',
          category: 'inductor',
          mode: 'fuzzy',
          candidate_count: 0,
          catalog_state: 'no-verified'
        },
        initialDescription: '初始草稿：电感 10uH 999A'
      },
      global: { stubs: uiStubs }
    })
    await flushPromises()

    const textarea = wrapper.get('[data-testid="feedback-description"]')
    expect((textarea.element as HTMLTextAreaElement).value).toContain('初始草稿')
    await textarea.setValue('用户删改后的缺失规格说明：需要 10uH 车规功率电感')
    expect((wrapper.get('[data-testid="feedback-include-diagnostics"] input').element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.find('[data-testid="feedback-offline-note"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="feedback-submit-remote"]').exists()).toBe(false)

    // 复制脱敏 JSON 产出严格合法的 partbench.feedback/1.0
    await wrapper.get('[data-testid="feedback-copy-json"]').trigger('click')
    await flushPromises()
    expect(runtime.clipboardWrite).toHaveBeenCalledTimes(1)
    const copied = JSON.parse(runtime.clipboardWrite.mock.calls[0][0] as string)
    expect(copied.schema_version).toBe(FEEDBACK_SCHEMA_VERSION)
    expect(copied.kind).toBe('missing_spec')
    expect(copied.description).toBe('用户删改后的缺失规格说明：需要 10uH 车规功率电感')
    expect(copied.diagnostics).toBeNull()

    // 导出反馈文件调用 feedback_export
    await wrapper.get('[data-testid="feedback-export-json"]').trigger('click')
    await flushPromises()
    const exportCall = runtime.invoke.mock.calls.find(([cmd]) => cmd === 'feedback_export')
    expect(exportCall).toBeTruthy()
    const exported = JSON.parse((exportCall![1] as { payloadJson: string }).payloadJson)
    expect(exported.schema_version).toBe(FEEDBACK_SCHEMA_VERSION)

    expect(exported.install_id).toBeNull()
    expect(runtime.invoke).not.toHaveBeenCalledWith('diagnostics_snapshot')
    const diagnostics = wrapper.get('[data-testid="feedback-include-diagnostics"] input')
    await diagnostics.setValue(true)
    await flushPromises()
    expect(runtime.invoke).toHaveBeenCalledWith('diagnostics_snapshot')
    await wrapper.get('[data-testid="feedback-toggle-preview"]').trigger('click')
    const diagnosticsPreview = () =>
      JSON.parse(wrapper.get('[data-testid="feedback-json-preview"]').text()).diagnostics
    expect(diagnosticsPreview()).toBe('{"event":"spec","module":"spec"}\n')
    await diagnostics.setValue(false)
    await flushPromises()
    expect(diagnosticsPreview()).toBeNull()
    wrapper.unmount()
  })

  it('uses the exact preview for copy and export even as time advances', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const wrapper = mount(FeedbackDialog, {
      props: { modelValue: true, context: { workspace: 'settings' }, initialDescription: '反馈草稿' },
      global: { stubs: uiStubs }
    })
    await flushPromises()
    await wrapper.get('[data-testid="feedback-toggle-preview"]').trigger('click')
    const preview = () => wrapper.get('[data-testid="feedback-json-preview"]').text()
    const original = preview()
    now.mockReturnValue(1_700_000_001_000)
    await wrapper.get('[data-testid="feedback-copy-json"]').trigger('click')
    await flushPromises()
    expect(runtime.clipboardWrite).toHaveBeenCalledWith(original)
    await wrapper.get('[data-testid="feedback-export-json"]').trigger('click')
    await flushPromises()
    expect(runtime.invoke).toHaveBeenCalledWith('feedback_export', { payloadJson: original })
    await wrapper.get('[data-testid="feedback-description"]').setValue('更新后的草稿')
    await flushPromises()
    const edited = preview()
    expect(JSON.parse(edited)).toMatchObject({ description: '更新后的草稿', install_id: null })
    expect(wrapper.find('[data-testid="feedback-submit-remote"]').exists()).toBe(false)
    await wrapper.get('[data-testid="feedback-copy-json"]').trigger('click')
    await flushPromises()
    expect(runtime.clipboardWrite).toHaveBeenLastCalledWith(edited)
    now.mockRestore()
    wrapper.unmount()
  })

  it('shows a private send action but never sends until it is clicked', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('VITE_FEEDBACK_ENDPOINT', 'https://feedback.example.test/inbox')
    const wrapper = mount(FeedbackDialog, {
      props: { modelValue: true, context: { workspace: 'settings' }, initialDescription: '私有反馈草稿' },
      global: { stubs: uiStubs }
    })
    try {
      await flushPromises()
      await wrapper.get('[data-testid="feedback-toggle-preview"]').trigger('click')
      const preview = wrapper.get('[data-testid="feedback-json-preview"]').text()
      expect(fetchMock).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="feedback-submit-remote"]').trigger('click')
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith('https://feedback.example.test/inbox', expect.objectContaining({ body: preview }))
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
