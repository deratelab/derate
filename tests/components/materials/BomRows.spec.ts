// @vitest-environment jsdom
import { reactive } from 'vue'
import { mount, shallowMount, flushPromises } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { afterEach, expect, it, vi } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import BomMatchPanel from '@/views/tools/part-number/panels/BomMatchPanel.vue'
import type { BomRowView } from '@/views/tools/part-number/panels/ui-run'
import { installResizeObserver } from '../../support/dom'

installResizeObserver()
afterEach(() => {
  setLocale('zh-CN')
  vi.restoreAllMocks()
})

function fixture() {
  const rows: BomRowView[] = Array.from({ length: 102 }, (_, index) => ({
    id: 'row-' + index,
    ordinal: index + 1,
    raw: 'synthetic',
    designator: 'R' + (index + 1),
    category: 'resistor',
    recognized: true,
    status: index >= 100 ? 'pending' : 'verified',
    matchedPartNumber: index === 0 ? 'TARGET-1' : '',
    selectionIdentity: index === 0 ? 'identity:target-1' : '',
    selectionTrust: index === 0 ? 'catalog-verified' : null,
    matchedDescription: '',
    candidateCount: 0,
    hasSelection: index === 0,
    canRun: index !== 1 && index !== 3,
    pending: index >= 100 || index === 2,
    excluded: index === 1,
    placementBlocked: index === 1 || index === 2,
    abnormal: index === 2,
    hasRun: index !== 100
  }))
  const draft = reactive({
    typeMode: 'auto' as const,
    text: '',
    inputCollapsed: false,
    selected: ['row-0']
  })
  return { rows, draft }
}
it('page header selects only eligible current-page IDs, retains cross-page choices and counts filter outsiders', async () => {
  const { rows, draft } = fixture()
  const previousScroll = HTMLElement.prototype.scrollIntoView
  const scroll = vi.fn()
  HTMLElement.prototype.scrollIntoView = scroll
  const w = mount(BomMatchPanel, {
    attachTo: document.body,
    props: { rows, draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  const checkbox = (ordinal: number) =>
    w.get<HTMLInputElement>('label[aria-label="勾选来源第' + ordinal + '行"] input')
  const header = () => w.get<HTMLInputElement>('label[aria-label="当前页可选 BOM 行全选"] input')
  try {
    await flushPromises()
    expect(checkbox(2).element.disabled).toBe(true)
    expect(checkbox(3).element.disabled).toBe(true)
    expect(checkbox(4).element.disabled).toBe(true)
    expect(
      header().element.closest('.el-checkbox__input')?.classList.contains('is-indeterminate')
    ).toBe(true)
    await header().setValue(true)
    expect(draft.selected).toEqual(
      rows
        .slice(0, 50)
        .filter((_, i) => i !== 1 && i !== 2 && i !== 3)
        .map((r) => r.id)
    )
    await w.get('[data-testid="bom-next-issue"]').trigger('click') // first pending placement review
    await w.get('[data-testid="bom-next-issue"]').trigger('click') // across page
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-bom-issue-id')).toBe('row-100')
    expect(scroll).toHaveBeenCalled()
    await checkbox(101).setValue(true)
    expect(
      header().element.closest('.el-checkbox__input')?.classList.contains('is-indeterminate')
    ).toBe(true)
    await header().setValue(true)
    expect(draft.selected).toHaveLength(49)
    await w.get('[data-testid="bom-pending-only"] input').setValue(true)
    expect(w.text()).toContain('当前筛选外已选 47 行')
    const all = w.findAll('button').find((b) => b.text().includes('选择全部筛选结果（2）'))!
    expect(all.exists()).toBe(true)
    await checkbox(101).setValue(false)
    await all.trigger('click')
    expect(draft.selected).toHaveLength(49)
    await w.get('[data-testid="bom-apply-verified-selected"]').trigger('click')
    expect(w.emitted('auto-selected')?.at(-1)?.[0]).toEqual(draft.selected)
  } finally {
    w.unmount()
    HTMLElement.prototype.scrollIntoView = previousScroll
  }
}, 30000)

it('clear target is independent of selection and never dispatches a manual MPN or while busy', async () => {
  const { rows, draft } = fixture()
  const w = mount(BomMatchPanel, {
    props: { rows: rows.slice(0, 4), draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    const clear = w.find('[data-testid="bom-clear-target-row-0"]')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(w.emitted('clear-target')).toEqual([['row-0']])
    expect(w.emitted('manual-apply')).toBeUndefined()
    expect(draft.selected).toEqual(['row-0'])
    await w.setProps({ busy: true })
    expect((clear.element as HTMLButtonElement).disabled).toBe(true)
    expect(
      w
        .findAll('.bom-target-select-wrap .el-select__wrapper')
        .every((x) => x.classes().includes('is-disabled'))
    ).toBe(true)
  } finally {
    w.unmount()
  }
})

it('distinguishes chosen candidate identity objects, current fallback and stale objects from typed MPN strings', async () => {
  const { rows, draft } = fixture()
  const w = mount(BomMatchPanel, {
    props: {
      rows: rows.slice(0, 1),
      draft,
      candidateRun: null,
      candidateOptions: (id: string) =>
        id === 'row-0'
          ? [
              { identity: 'next:identity', label: 'NEXT-PART' },
              ...Array.from({ length: 7 }, (_, i) => ({
                identity: 'candidate:' + i,
                label: 'PART-' + i
              }))
            ]
          : []
    },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    const targetWrap = w.get('.bom-target-select-wrap')
    expect(targetWrap.findComponent({ name: 'ElSelect' }).exists()).toBe(true)
    const target = targetWrap.getComponent({ name: 'ElSelect' })
    expect(
      target.findAllComponents({ name: 'ElOption' }).map((option) => option.props('value'))
    ).toEqual([
      { identity: 'next:identity' },
      ...Array.from({ length: 6 }, (_, i) => ({ identity: 'candidate:' + i })),
      { identity: 'identity:target-1' }
    ])
    target.vm.$emit('change', { identity: 'identity:target-1' })
    target.vm.$emit('change', { identity: 'stale:identity' })
    expect(w.emitted('manual-apply')).toBeUndefined()
    expect(w.emitted('apply-candidate')).toBeUndefined()
    target.vm.$emit('change', { identity: 'next:identity' })
    expect(w.emitted('apply-candidate')).toEqual([['row-0', 'next:identity']])
    target.vm.$emit('change', 'NEW-MPN-001')
    expect(w.emitted('manual-apply')).toEqual([['row-0', 'NEW-MPN-001']])
    target.vm.$emit('visible-change', true)
    expect(w.emitted('open-options')).toEqual([['row-0']])
    target.vm.$emit('visible-change', false)
    expect(w.emitted('open-options')).toHaveLength(1)
  } finally {
    w.unmount()
  }
})

it('keeps the drop surface noninteractive, with separately focusable file picker and one help entry', async () => {
  const { rows, draft } = fixture()
  const w = mount(BomMatchPanel, {
    props: { rows: rows.slice(0, 1), draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    const surface = w.get('.bom-upload')
    const textarea = surface.get('textarea')
    const picker = surface.get('[data-testid=bom-select-file]')
    expect(textarea.element.closest('button,[role=button]')).toBeNull()
    expect(picker.element.tagName).toBe('BUTTON')
    await picker.trigger('click')
    expect(w.emitted('import-file')).toEqual([[null]])
    expect(w.findAll('button').filter((b) => b.text() === '格式与示例')).toHaveLength(1)
  } finally {
    w.unmount()
  }
})

it('counts pending and abnormal separately (including overlap) and preserves selected IDs across filters', async () => {
  const { rows, draft } = fixture()
  const w = mount(BomMatchPanel, {
    props: { rows: [rows[0], rows[2], rows[100]], draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    expect(w.get('[data-testid=bom-filter-all]').text()).toContain('3')
    expect(w.get('[data-testid=bom-pending-only]').text()).toContain('2')
    expect(w.get('[data-testid=bom-filter-abnormal]').text()).toContain('1')
    expect(w.get('[data-testid=bom-filter-overlap]').text()).toContain('重叠')
    await w.get('[data-testid=bom-filter-abnormal] input').setValue(true)
    expect(w.findAll('[data-bom-issue-id]').map((e) => e.attributes('data-bom-issue-id'))).toEqual([
      'row-2'
    ])
    expect(draft.selected).toEqual(['row-0'])
    await w.get('[data-testid=bom-filter-all] input').setValue(true)
    expect(w.findAll('[data-bom-issue-id]')).toHaveLength(3)
  } finally {
    w.unmount()
  }
})

it('opens full row text dialog safely without window.CSS and omits empty metadata separators', async () => {
  const { rows, draft } = fixture()
  const sparse = {
    ...rows[0],
    id: 'row "special":0',
    designator: '',
    matchedDescription: '',
    pendingReason: '',
    status: 'verified'
  }
  const previousCss = globalThis.CSS
  Reflect.deleteProperty(globalThis, 'CSS')
  const w = mount(BomMatchPanel, {
    attachTo: document.body,
    props: { rows: [sparse], draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    const dropdown = w
      .findAllComponents({ name: 'ElDropdown' })
      .find((item) => item.find('[data-bom-menu-id]').exists())!
    dropdown.vm.$emit('command', 'text')
    await flushPromises()
    const raw = w.get('[data-testid="bom-full-raw"]')
    expect(raw.text()).toBe(sparse.raw)
    const paragraphs = w.findAll('.el-dialog p').map((node) => node.text().trim())
    expect(paragraphs).toContain('#1')
    expect(paragraphs).toContain('resistor')
    expect(paragraphs).toContain('verified')
    for (const text of paragraphs) {
      expect(text.startsWith('·')).toBe(false)
      expect(text.endsWith('·')).toBe(false)
    }
  } finally {
    w.unmount()
    if (previousCss !== undefined) globalThis.CSS = previousCss
  }
})

it('emphasizes matching in input, issue navigation in results and verified application only for selected rows', async () => {
  const { rows, draft } = fixture()
  draft.selected = []
  const w = mount(BomMatchPanel, {
    attachTo: document.body,
    props: { rows: [], draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  const isPrimary = (id: string) =>
    w
      .get('[data-testid="' + id + '"]')
      .classes()
      .includes('el-button--primary')
  try {
    expect(isPrimary('bom-batch-match')).toBe(true)
    expect(w.find('[data-testid="bom-selection-actions"]').exists()).toBe(false)
    draft.inputCollapsed = true
    await w.setProps({ rows: rows.slice(0, 4) })
    await flushPromises()
    expect(isPrimary('bom-batch-match')).toBe(false)
    expect(isPrimary('bom-next-issue')).toBe(true)
    expect(isPrimary('bom-apply-verified-selected')).toBe(false)
    expect(
      w.get<HTMLButtonElement>('[data-testid="bom-apply-verified-selected"]').element.disabled
    ).toBe(true)
    await w.get<HTMLInputElement>('label[aria-label="勾选来源第1行"] input').setValue(true)
    expect(isPrimary('bom-next-issue')).toBe(false)
    expect(isPrimary('bom-apply-verified-selected')).toBe(true)
    expect(w.get('[data-testid="bom-selection-actions"]').text()).toContain('已选 1 行')
    await w.get('[data-testid="bom-pending-only"] input').setValue(true)
    expect(w.get('[data-testid="bom-selection-actions"]').text()).toContain('当前筛选外已选 1 行')
    expect(w.get('[data-testid="bom-selection-actions"]').text()).not.toContain('1 项不在本页')
    await w.get('[data-testid="bom-apply-verified-selected"]').trigger('click')
    expect(w.emitted('auto-selected')?.at(-1)?.[0]).toEqual(['row-0'])
    draft.selected = []
    draft.inputCollapsed = false
    await flushPromises()
    expect(isPrimary('bom-batch-match')).toBe(true)
    expect(isPrimary('bom-next-issue')).toBe(false)
  } finally {
    w.unmount()
  }
})

it('keeps worksheet actions in one accessible menu and preserves permission and availability gates', async () => {
  const { draft } = fixture()
  draft.selected = []
  const w = mount(BomMatchPanel, {
    attachTo: document.body,
    props: { rows: [], draft, candidateRun: null, edaReviewAvailable: false },
    global: { plugins: [ElementPlus] }
  })
  try {
    const trigger = w.get('[data-testid="bom-workspace-actions"]')
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    const menu = w
      .findAllComponents({ name: 'ElDropdown' })
      .find((component) => component.find('[data-testid="bom-workspace-actions"]').exists())!
    expect(menu.exists()).toBe(true)
    await menu.vm.$emit('command', 'mapped')
    await menu.vm.$emit('command', 'history')
    await menu.vm.$emit('command', 'review')
    expect(w.emitted('import-mapped')).toEqual([[null]])
    expect(w.emitted('import-selection')).toEqual([[]])
    expect(w.emitted('export-eda-review')).toBeUndefined()
    await w.setProps({ edaReviewAvailable: true })
    await menu.vm.$emit('command', 'review')
    expect(w.emitted('export-eda-review')).toEqual([[]])
    await w.setProps({ busy: true })
    await menu.vm.$emit('command', 'mapped')
    await menu.vm.$emit('command', 'review')
    expect(w.emitted('import-mapped')).toHaveLength(1)
    expect(w.emitted('export-eda-review')).toHaveLength(1)
  } finally {
    w.unmount()
  }
})

it('displays default fifty rows, always reports page range and filters original row identities', async () => {
  const { rows, draft } = fixture()
  const w = mount(BomMatchPanel, {
    props: { rows: rows.slice(0, 51), draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    expect(w.get('[data-testid=bom-page-range]').text()).toBe('1–50 / 51')
    expect(w.findAll('label[aria-label^="勾选来源第"] input')).toHaveLength(50)
    await w.get('input[data-testid=bom-search]').setValue('R51')
    await flushPromises()
    expect(w.get('[data-testid=bom-page-range]').text()).toBe('1–1 / 1')
    expect(w.findAll('label[aria-label^="勾选来源第"] input')).toHaveLength(1)
    expect(draft.selected).toEqual(['row-0'])
    await w.get('input[data-testid=bom-search]').setValue('no match')
    await flushPromises()
    expect(w.get('[data-testid=bom-page-range]').text()).toBe('0–0 / 0')
    expect(draft.selected).toEqual(['row-0'])
  } finally {
    w.unmount()
  }
}, 30000)

it('group preview emits only explicitly selected visible IDs, not other pages or filtered rows', async () => {
  const { rows, draft } = fixture()
  const group = rows
    .slice(0, 52)
    .map((row) => ({
      ...row,
      structuredGroupKey: 'same',
      relatedGroupKey: 'related',
      quantity: '1'
    }))
  draft.selected = ['row-0', 'row-50', 'row-51']
  const w = mount(BomMatchPanel, {
    props: { rows: group, draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    await w.get('input[value=exact]').setValue(true)
    await w.get('.bom-review-groups button').trigger('click')
    await w.get('input[data-testid=bom-group-target]').setValue('TARGET')
    await w.get('[data-testid=bom-group-preview-action]').trigger('click')
    expect(w.emitted('group-preview')).toEqual([[['row-0'], 'TARGET']])
    expect(draft.selected).toEqual(['row-0', 'row-50', 'row-51'])
    await w.setProps({
      groupPreview: {
        token: 'preview',
        partNumber: 'TARGET',
        rows: [{ id: 'row-0', status: 'ready' }]
      }
    })
    await w.get('[data-testid=bom-group-confirm]').trigger('click')
    expect(w.emitted('group-confirm')).toEqual([['preview']])
    await w.get('input[data-testid=bom-search]').setValue('R51')
    expect(w.emitted('group-cancel')).toBeTruthy()
    expect((w.get('[data-testid=bom-group-confirm]').element as HTMLButtonElement).disabled).toBe(
      true
    )
  } finally {
    w.unmount()
  }
}, 30000)


it('keeps the physical row range and final page exact at every supported page-size boundary', async () => {
  const { rows, draft } = fixture()
  const expanded = Array.from({length:201}, (_, index) => ({
    ...rows[index % rows.length], id: 'boundary-' + index, ordinal: index + 1
  }))
  draft.selected = []
  const w = shallowMount(BomMatchPanel, {
    props: {rows: [], draft, candidateRun: null}, global: {plugins:[ElementPlus]}
  })
  const range = () => w.get('[data-testid=bom-page-range]').text()
  const paging = () => w.getComponent({name:'ElPagination'})
  const tableIds = () => (w.getComponent({name:'ElTable'}).props('data') as BomRowView[]).map(row=>row.id)
  try {
    expect(w.find('[data-testid=bom-page-range]').exists()).toBe(false)
    for(const total of [1,49,50,51,100,101,201]) {
      await w.setProps({rows:expanded.slice(0,total)})
      await flushPromises()
      expect(range()).toBe('1–'+Math.min(50,total)+' / '+total)
      expect(tableIds()).toEqual(expanded.slice(0,Math.min(50,total)).map(row=>row.id))
      if (total === 1) draft.selected = ['boundary-0']
      if(total>50) {
        paging().vm.$emit('update:current-page',Math.ceil(total/50))
        await flushPromises()
        expect(range()).toBe((Math.floor((total-1)/50)*50+1)+'–'+total+' / '+total)
        expect(tableIds()).toEqual(expanded.slice(Math.floor((total-1)/50)*50,total).map(row=>row.id))
        paging().vm.$emit('update:current-page',1)
        await flushPromises()
      }
    }
    for(const size of [20,50,100,200]) {
      paging().vm.$emit('update:page-size',size)
      await flushPromises()
      expect(range()).toBe('1–'+size+' / 201')
      expect(tableIds()).toEqual(expanded.slice(0,size).map(row=>row.id))
      paging().vm.$emit('update:current-page',Math.ceil(201/size))
      await flushPromises()
      expect(range()).toBe('201–201 / 201')
      expect(tableIds()).toEqual(['boundary-200'])
      expect(draft.selected).toEqual(['boundary-0'])
    }
  } finally {w.unmount()}
}, 30000)

it('hides zero counts in BOM summary/filters/actions and supports chunked cancellable group computation', async () => {
  const { rows, draft } = fixture()
  const cleanRows = rows.slice(0, 6).map((row, index) => ({
    ...row,
    id: 'chunk-' + index,
    ordinal: index + 1,
    pending: false,
    abnormal: false,
    selectionTrust: null,
    hasSelection: false,
    structuredGroupKey: index < 3 ? 'group-a' : 'group-b',
    quantity: '2'
  }))
  draft.selected = []
  const w = mount(BomMatchPanel, {
    props: { rows: cleanRows, draft, candidateRun: null, groupChunkSize: 2 },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    const summary = w.get('.results-count').text()
    expect(summary).not.toContain('草稿填入 0')
    expect(summary).not.toContain('已核验 0')
    expect(w.get('[data-testid="bom-pending-only"]').text()).toBe('待确认')
    expect(w.get('[data-testid="bom-filter-abnormal"]').text()).toBe('异常')
    expect(w.get('[data-testid="bom-selection-actions"]').text()).not.toContain('已选 0 行')
    expect(w.get('[data-testid="bom-apply-verified-selected"]').text()).toBe('应用已核验')

    // Switch to exact group mode with chunkSize=2 on 6 rows: displays progress & supports cancellation
    await w.get('input[value=exact]').setValue(true)
    expect(w.get('[data-testid="bom-group-calc-progress"]').text()).toContain('2 / 6')
    await w.get('[data-testid="bom-group-calc-cancel"]').trigger('click')
    expect(w.find('[data-testid="bom-group-calc-progress"]').exists()).toBe(false)
    expect((w.get<HTMLInputElement>('input[value=rows]').element).checked).toBe(true)

    // Re-enter exact group mode and let chunked computation finish all 6 rows
    await w.get('input[value=exact]').setValue(true)
    for (let tick = 0; tick < 6; tick++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      await flushPromises()
    }
    expect(w.find('[data-testid="bom-group-calc-progress"]').exists()).toBe(false)
    expect(w.findAll('.bom-review-groups > .el-button')).toHaveLength(2)

    // Preview scopes hidden count strictly to activeGroup (not other groups' checked rows)
    draft.selected = ['chunk-0', 'chunk-3']
    await w.findAll('.bom-review-groups > .el-button')[0].trigger('click')
    await w.get('input[data-testid=bom-group-target]').setValue('TARGET')
    await w.setProps({
      groupPreview: {
        token: 'tok',
        partNumber: 'TARGET',
        rows: [{ id: 'chunk-0', status: 'ready' }]
      }
    })
    const previewText = w.get('[data-testid="bom-group-preview"]').text()
    expect(previewText).toContain('组内 3 行 · 件数 6')
    expect(previewText).toContain('排除隐藏 0')
  } finally {
    w.unmount()
  }
}, 30000)

it('exposes single-row and batch adopt-to-results actions only for inline automatic BOM drafts', async () => {
  const { rows, draft } = fixture()
  const mixedRows: BomRowView[] = [
    {
      ...rows[0],
      id: 'draft-1',
      status: '草稿（未核验）',
      matchedPartNumber: 'AUTO-1',
      selectionIdentity: 'id:auto-1',
      selectionTrust: 'unverified',
      hasSelection: true,
      autoDraft: true
    },
    {
      ...rows[0],
      id: 'manual-1',
      ordinal: 2,
      status: '已加入（未核验）',
      matchedPartNumber: 'MANUAL-1',
      selectionIdentity: 'id:manual-1',
      selectionTrust: 'unverified',
      hasSelection: true,
      autoDraft: false
    }
  ]
  draft.selected = ['draft-1', 'manual-1']
  const w = mount(BomMatchPanel, {
    props: { rows: mixedRows, draft, candidateRun: null },
    global: { plugins: [ElementPlus] }
  })
  try {
    await flushPromises()
    expect(w.find('[data-testid="bom-adopt-draft-draft-1"]').exists()).toBe(true)
    expect(w.find('[data-testid="bom-adopt-draft-manual-1"]').exists()).toBe(false)
    const batchAdopt = w.get('[data-testid="bom-adopt-selected"]')
    expect(batchAdopt.text()).toBe('加入结果 (1)')

    await w.get('[data-testid="bom-adopt-draft-draft-1"]').trigger('click')
    expect(w.emitted('adopt-draft')).toEqual([['draft-1']])

    await batchAdopt.trigger('click')
    expect(w.emitted('adopt-selected')).toEqual([[['draft-1']]])
  } finally {
    w.unmount()
  }
})
