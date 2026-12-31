// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { locale, setLocale } from '@/composables/useLocale'
import { matchNotice, pendingReason, publicationNotice, stoppedNotice } from '@/views/tools/part-number/panels/bomMessages'
import BomImportDialog from '@/views/tools/part-number/BomImportDialog.vue'
import { previewBomColumns } from '@/features/materials/files/bom-columns'
import { parseImport } from '@/features/materials/files/parser'
import BomMatchPanel from '@/views/tools/part-number/panels/BomMatchPanel.vue'
import SelectionResultPanel from '@/views/tools/part-number/panels/SelectionResultPanel.vue'
import { emptyWorkbenchSnapshot } from '@/features/materials/workbench-session'
import type { BomRowView } from '@/views/tools/part-number/panels/ui-run'

describe('BOM pending navigation', () => {
  it('localizes field diagnostics and partial, cancelled and failed publication notices', () => {
    const previous = locale.value
    const batch = { textCount: 4, summary: { total: 4, completed: 1, partial: 1, blocked: 0, failed: 1,
      cancelled: 1, unprocessed: 0, complete: false } }
    const result = { selected: 0, drafted: 0, retained: 0, blocked: 1, exhausted: 0, failed: 0, unprocessed: 0,
      rowReasons: {}, stopped: null, firstReason: { reason: 'missing-evidence', field: 'power' } }
    try {
      setLocale('zh-CN')
      expect(publicationNotice(result, batch)).toContain('额定功率未知')
      expect(stoppedNotice('cancelled', 2)).toContain('未处理 2 行')
      setLocale('en-US')
      expect(matchNotice(batch)).toContain('partial 1, blocked 0, failed 1, cancelled 1')
      for (const message of [publicationNotice(result), publicationNotice(result, batch)]) {
        expect(message).toContain('Rated power is unknown')
        expect(message).not.toMatch(/[\u4e00-\u9fff]/)
      }
      expect(stoppedNotice('cancelled', 2)).toContain('Unprocessed 2 (Cancelled)')
      expect(stoppedNotice('batch-failed', 1)).toContain('Batch failed')
      expect(pendingReason({ reason: 'ambiguous-core' })).toContain('resistance unit')
      expect(pendingReason({ reason: 'missing-evidence', field: 'saturation' })).toContain('Saturation current')
      expect(pendingReason({ reason: 'missing-evidence' })).toContain('incomplete')
    } finally { setLocale(previous) }
  })

  it('filters and focuses the next issue across pages without changing selected row IDs', async () => {
    const rows: BomRowView[] = Array.from({ length: 102 }, (_, index) => ({
      id: 'row-' + index, ordinal: index + 1, designator: '', excluded: false, abnormal: false, hasRun: true, raw: 'synthetic', category: 'resistor',
      status: index === 101 ? 'pending' : 'verified', matchedPartNumber: '', selectionIdentity: '',
      selectionTrust: index === 101 ? null : 'catalog-verified', matchedDescription: '',
      candidateCount: 0, hasSelection: index !== 101, canRun: true, pending: index === 101
    }))
    const draft = { typeMode: 'auto' as const, text: '', inputCollapsed: false, selected: ['row-0'] }
    const scroll = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scroll
    const wrapper = shallowMount(BomMatchPanel, {
      attachTo: document.body,
      props: { rows, draft, candidateRun: null },
      global: { stubs: {
        ElDialog: true, ElDropdown: true, ElDropdownItem: true, ElDropdownMenu: true,
        ElEmpty: true, ElIcon: true, ElInput: true, ElOption: true,
        ElPagination: true, ElRadioGroup: true, ElRadioButton: true, ElPopover: true, ElSelect: true, ElTableColumn: true, ElTag: true, ElTooltip: true,
        ElButton: { template: '<button><slot /></button>' },
        ElCheckbox: { props: ['modelValue'], emits: ['update:modelValue'], template: '<button @click="$emit(\'update:modelValue\', !modelValue)"><slot /></button>' },
        ElTable: { props: ['data'], template: '<div><span v-for="row in data" :key="row.id" :data-bom-issue-id="row.id" tabindex="-1">{{row.id}}</span></div>' }
      }}
    })
    try {
      expect(wrapper.emitted('visible-rows')?.at(-1)?.[0]).toHaveLength(50)
      await wrapper.get('[data-testid=bom-next-issue]').trigger('click')
      await nextTick()
      expect(wrapper.emitted('visible-rows')?.at(-1)?.[0]).toEqual(['row-100','row-101'])
      expect(document.activeElement?.getAttribute('data-bom-issue-id')).toBe('row-101')
      expect(scroll).toHaveBeenCalled()
      await wrapper.get('[data-testid=bom-pending-only] input').setValue(true)
      await nextTick()
      expect(wrapper.emitted('visible-rows')?.at(-1)?.[0]).toEqual(['row-101'])
      expect(draft.selected).toEqual(['row-0'])
    } finally {
      wrapper.unmount()
      HTMLElement.prototype.scrollIntoView = original
    }
  })
})

it('keeps selected zero DCR warning visible when both remark and part-number columns are hidden', () => {
  const base = emptyWorkbenchSnapshot()
  const document = {
    ...base,
    rows: [{
      id: 'manual-selected', entry: 'manual' as const, source: {}, request: null, ruleEvidence: [],
      selection: {
        userSelection: 'selected' as const, trust: 'unverified' as const, manual: true, reason: 'manual',
        fact: {
          identity: 'synthetic-zero', source: 'catalog-local' as const, parameterSupport: 'supported' as const,
          evidence: {}, entry: {
            category: 'inductor' as const, partNumber: 'TEST-INDUCTOR', manufacturer: 'test',
            series: 'TEST', description: 'synthetic', keywords: [], specs: {},
            catalogInductorFacts: { dcrOhm: 0 }
          }
        }
      }
    }]
  }
  const wrapper = shallowMount(SelectionResultPanel, {
    props: { document, visibleColumns: ['rowNumber', 'category'] },
    global: { stubs: {
      ElButton: true, ElDropdown: true, ElDropdownMenu: true, ElDropdownItem: true, ElIcon: true,
      ElPopover: true, ElCheckbox: true, ElTable: true, ElTableColumn: true, ElTag: true, ElEmpty: true,
      ElProgress: true, ElTooltip: true, ElInput: true, ElPagination: true
    }}
  })
  try {
    expect(wrapper.get('.selection-warning').text()).toContain('TEST-INDUCTOR')
    expect(wrapper.get('.selection-warning').text()).toContain('0 Ω')
    expect(document.rows[0].selection.trust).toBe('unverified')
  } finally { wrapper.unmount() }
})

it('omits the hidden-column warning list when no selection carries a DCR warning', () => {
  const base = emptyWorkbenchSnapshot()
  const document = {
    ...base,
    rows: [{
      id: 'normal-selected', entry: 'manual' as const, source: {}, request: null, ruleEvidence: [],
      selection: {
        userSelection: 'selected' as const, trust: 'unverified' as const, manual: true, reason: 'manual',
        fact: {
          identity: 'synthetic-positive', source: 'catalog-local' as const, parameterSupport: 'supported' as const,
          evidence: {}, entry: {
            category: 'inductor' as const, partNumber: 'TEST-POSITIVE', manufacturer: 'test',
            series: 'TEST', description: 'synthetic', keywords: [], specs: {},
            catalogInductorFacts: { dcrOhm: 0.1 }
          }
        }
      }
    }]
  }
  const wrapper = shallowMount(SelectionResultPanel, {
    props: { document, visibleColumns: ['rowNumber', 'category'] },
    global: { stubs: {
      ElButton: true, ElDropdown: true, ElDropdownMenu: true, ElDropdownItem: true, ElIcon: true,
      ElPopover: true, ElCheckbox: true, ElTable: true, ElTableColumn: true, ElTag: true, ElEmpty: true,
      ElProgress: true, ElTooltip: true, ElInput: true, ElPagination: true
    }}
  })
  try {
    expect(wrapper.find('.selection-warning').exists()).toBe(false)
  } finally { wrapper.unmount() }
})


it('keeps duplicate critical columns open and accepts visible Comment Notes without toggling', async () => {
  const sheet = await parseImport(new TextEncoder().encode('MPN,MPN,Notes,Comment,Fitted\nA,B,first,second,DNP'), 'csv')
  const wrapper = shallowMount(BomImportDialog, {
    props: {request:{stage:'columns',columns:previewBomColumns(sheet),resolve:vi.fn()}},
    global:{stubs:{ElDialog:{template:'<div><slot/><slot name="footer"/></div>'},ElButton:{template:'<button><slot/></button>'}}}
  })
  try {
    expect(wrapper.get('[data-testid="bom-import-column-conflict"]').text()).toContain('MPN (#1)')
    expect(wrapper.get('[data-testid="bom-import-column-conflict"]').text()).toContain('MPN (#2)')
    await wrapper.get('[data-testid="bom-import-confirm"]').trigger('click')
    expect(wrapper.emitted('columns')).toBeUndefined()
    await wrapper.findAll('select')[1].setValue('unknown')
    expect(wrapper.find('[data-testid="bom-import-column-conflict"]').exists()).toBe(false)
    await wrapper.get('[data-testid="bom-import-confirm"]').trigger('click')
    expect(wrapper.emitted('columns')?.[0]?.[0]).toMatchObject({0:'manufacturerPartNumber',1:'unknown',2:'remark',3:'remark',4:'assemblyInclude'})
  } finally {wrapper.unmount()}
})
