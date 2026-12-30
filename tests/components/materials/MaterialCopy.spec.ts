// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import ElementPlus, { ElMessage } from 'element-plus'
import { setLocale } from '@/composables/useLocale'
import BomMatchPanel from '@/views/tools/part-number/panels/BomMatchPanel.vue'
import SelectionResultPanel from '@/views/tools/part-number/panels/SelectionResultPanel.vue'
import CommittedCriteria from '@/views/tools/part-number/panels/CommittedCriteria.vue'
import ParsedParameters from '@/views/tools/part-number/panels/ParsedParameters.vue'
import type { BomRowView } from '@/views/tools/part-number/panels/ui-run'
import {
  emptyWorkbenchSnapshot,
  type WorkbenchSnapshot
} from '@/features/materials/workbench-session'
import { installResizeObserver } from '../../support/dom'

installResizeObserver()
const RAW = '  10kΩ, 中文\t"literal"\r\n tail  '
const PN = 'SYNTHETIC-' + 'AB'.repeat(40)
const DESIGNATOR = 'R' + '1234567890'.repeat(8)
const SUMMARY = '  电阻 10kΩ ±1%\t0603  '
const SUBMITTED = '  10kΩ 0603\r\n  '
const identity = {
  partNumber: PN,
  manufacturer: 'Test',
  category: 'resistor',
  series: 'Synthetic',
  params: [],
  provenance: 'Rule'
}
const global = { plugins: [ElementPlus] }
const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const previousExec = Object.getOwnPropertyDescriptor(document, 'execCommand')

function setupClipboard() {
  const write = vi.fn<(value: string) => Promise<void>>()
  const fallback = vi.fn(() => true)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true })
  Object.defineProperty(document, 'execCommand', { value: fallback, configurable: true })
  const success = vi.spyOn(ElMessage, 'success').mockImplementation(() => undefined as never)
  const error = vi.spyOn(ElMessage, 'error').mockImplementation(() => undefined as never)
  return { write, fallback, success, error }
}
afterEach(() => {
  setLocale('zh-CN')
  vi.restoreAllMocks()
  if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  if (previousExec) Object.defineProperty(document, 'execCommand', previousExec)
  else Reflect.deleteProperty(document, 'execCommand')
})

async function bom(raw = RAW, partNumber = PN) {
  const row: BomRowView = {
    id: 'copy-row',
    ordinal: 1,
    raw,
    designator: DESIGNATOR,
    category: 'resistor',
    recognized: true,
    status: 'verified',
    matchedPartNumber: partNumber,
    selectionIdentity: partNumber ? 'synthetic-target' : '',
    selectionTrust: partNumber ? 'catalog-verified' : null,
    matchedDescription: '',
    candidateCount: 0,
    hasSelection: !!partNumber,
    canRun: true,
    pending: !partNumber,
    excluded: false,
    placementBlocked: false,
    abnormal: false,
    hasRun: true
  }
  const wrapper = mount(BomMatchPanel, {
    attachTo: document.body,
    props: {
      rows: [row],
      draft: reactive({ typeMode: 'auto' as const, text: '', inputCollapsed: false, selected: [] }),
      candidateRun: null
    },
    global
  })
  await flushPromises()
  wrapper.findAllComponents({ name: 'ElDropdown' }).find((item) => item.find('[data-bom-menu-id]').exists())!.vm.$emit('command', 'text')
  await flushPromises()
  return wrapper
}

async function selection(raw = RAW) {
  const document: WorkbenchSnapshot = {
    ...emptyWorkbenchSnapshot(),
    rows: [
      {
        id: 'copy-selection',
        entry: 'manual',
        source: { originalRaw: raw },
        request: null,
        ruleEvidence: [],
        selection: {
          userSelection: 'selected',
          trust: 'unverified',
          manual: true,
          reason: 'manual',
          fact: {
            identity: 'synthetic-copy-fact',
            source: 'manual-unverified',
            parameterSupport: 'supported',
            evidence: {},
            entry: {
              category: 'resistor',
              partNumber: PN,
              manufacturer: 'Test',
              series: 'Synthetic',
              description: 'Synthetic description',
              keywords: [],
              specs: {}
            }
          }
        }
      }
    ]
  }
  const wrapper = mount(SelectionResultPanel, { props: { document }, global })
  await flushPromises()
  return wrapper
}
function committed(submitted = SUBMITTED) {
  return mount(CommittedCriteria, {
    props: { submitted, changed: true, testid: 'committed-copy' },
    global
  })
}
function parsed(summary = SUMMARY) {
  return mount(ParsedParameters, { props: { identity, summary, actions: 'none' }, global })
}

describe('material single-field copy feedback', () => {
  const actions = [
    {
      name: 'BOM raw',
      panel: () => bom(),
      selector: '[data-testid=bom-copy-raw]',
      event: 'click',
      value: RAW,
      success: 'Copied Raw data'
    },
    {
      name: 'BOM designator',
      panel: () => bom(),
      selector: '[data-testid=bom-copy-designator]',
      event: 'click',
      value: DESIGNATOR,
      success: 'Copied Reference designator'
    },
    {
      name: 'BOM MPN',
      panel: () => bom(),
      selector: '[data-testid=bom-copy-mpn]',
      event: 'click',
      value: PN,
      success: 'Copied Part number'
    },
    {
      name: 'selection raw',
      panel: () => selection(),
      selector: '[data-testid=raw-copy-0]',
      event: 'click',
      value: RAW,
      success: 'Copied Original description'
    },
    {
      name: 'selection MPN',
      panel: () => selection(),
      selector: '[data-testid=pn-copy-0]',
      event: 'click',
      value: PN,
      success: 'Copied Part number'
    },
    {
      name: 'submitted criteria',
      panel: () => committed(),
      selector: '.smart-request-copy',
      event: 'click',
      value: SUBMITTED,
      success: 'Copied submitted input'
    },
    {
      name: 'parsed parameter button',
      panel: () => parsed(),
      selector: '.summary-copy-btn',
      event: 'click',
      value: SUMMARY,
      success: 'Copied part description'
    },
    {
      name: 'parsed parameter double click',
      panel: () => parsed(),
      selector: '[data-testid=resistor-parse-description]',
      event: 'dblclick',
      value: SUMMARY,
      success: 'Copied part description'
    }
  ] as const
  it.each(actions)(
    '$name copies once and localizes one success/failure at completion',
    async (action) => {
      setLocale('zh-CN')
      const { write, fallback, success, error } = setupClipboard()
      const wrapper = await action.panel()
      try {
        let finish!: () => void
        write.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            finish = resolve
          })
        )
        await wrapper.get(action.selector).trigger(action.event)
        expect(write).toHaveBeenCalledExactlyOnceWith(action.value)
        expect(success).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
        // Do not freeze the translated field label at click time.
        setLocale('en-US')
        finish()
        await flushPromises()
        expect(success).toHaveBeenCalledExactlyOnceWith(action.success)
        expect(error).not.toHaveBeenCalled()

        let fail!: (reason: Error) => void
        write.mockReturnValueOnce(
          new Promise<void>((_, reject) => {
            fail = reject
          })
        )
        await wrapper.get(action.selector).trigger(action.event)
        expect(write.mock.calls).toEqual([[action.value], [action.value]])
        expect(success).toHaveBeenCalledTimes(1)
        expect(error).not.toHaveBeenCalled()
        setLocale('zh-CN')
        fail(new Error('clipboard denied /private/path'))
        await flushPromises()
        expect(error).toHaveBeenCalledExactlyOnceWith('复制失败，请重试或手动复制')
        expect(success).toHaveBeenCalledTimes(1)
        expect(fallback).not.toHaveBeenCalled()
      } finally {
        wrapper.unmount()
      }
    }
  )

  it('BOM missing raw/target does not write or claim success', async () => {
    const { write, success, error } = setupClipboard()
    const wrapper = await bom('', '')
    try {
      const target = wrapper.get<HTMLButtonElement>('[data-testid=bom-copy-mpn]')
      expect(target.element.disabled).toBe(true)
      await target.trigger('click')
      await wrapper.get('[data-testid=bom-copy-raw]').trigger('click')
      await flushPromises()
      expect(write).not.toHaveBeenCalled()
      expect(success).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('selection empty original description stays an inert copy action', async () => {
    const { write, success, error } = setupClipboard()
    const wrapper = await selection('')
    try {
      await wrapper.get('[data-testid=raw-copy-0]').trigger('click')
      await flushPromises()
      expect(write).not.toHaveBeenCalled()
      expect(success).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('parsed identity without summary exposes no summary copy entry', () => {
    const { write, success, error } = setupClipboard()
    const wrapper = parsed('')
    try {
      expect(wrapper.find('.summary-copy-btn').exists()).toBe(false)
      expect(wrapper.find('[data-testid=resistor-parse-description]').exists()).toBe(false)
      expect(write).not.toHaveBeenCalled()
      expect(success).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('submitted criteria preserves its existing literal empty value behavior', async () => {
    const { write, success, error } = setupClipboard()
    const wrapper = committed('')
    try {
      write.mockResolvedValueOnce(undefined)
      await wrapper.get('.smart-request-copy').trigger('click')
      await flushPromises()
      expect(write).toHaveBeenCalledExactlyOnceWith('')
      expect(success).toHaveBeenCalledExactlyOnceWith('已复制已提交输入')
      expect(error).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
