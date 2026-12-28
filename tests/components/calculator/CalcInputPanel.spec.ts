// @vitest-environment jsdom
/**
 * 计算器数值输入与单位保真 —— 共享数值编辑组件与真实宿主。
 *
 * 冻结契约 §2–§9：真实 `CalcInputPanel`（受控子组件）+ 真实计算工具宿主，覆盖
 * UX-02 逐键输入保真与 UX-03 单位切换 SI 守恒；expected 由测试输入 literal 与独立纯算术推导，
 * 不调用生产解析/换算生成 expected。允许替身仅限 localStorage（预设）等环境边界。
 */
import { defineComponent, h, reactive, nextTick } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElMessage } from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CalcInputPanel from '@/features/calculator/CalcInputPanel.vue'
import BuckCalculator from '@/features/calculator/BuckCalculator.vue'
import LcFilterCalculator from '@/features/calculator/LcFilterCalculator.vue'
import RippleEstimator from '@/features/calculator/RippleEstimator.vue'
import RcSnubberCalculator from '@/features/calculator/RcSnubberCalculator.vue'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'
import { installResizeObserver } from '../../support/dom'

/** 与组件公开 props 结构一致（避免从 .vue 具名导入破坏 tools tsc） */
interface UnitOption {
  label: string
  scale: number
}
interface InputField {
  key: string
  label: string
  unit: string
  unitOptions?: UnitOption[]
  hint?: string
  type?: 'number' | 'select'
  options?: { label: string; value: string | number }[]
  step?: number
}

const routeStub = vi.hoisted(() => ({
  name: 'circuit-calc-buck',
  path: '/tools/circuit-calc/buck'
}))
vi.mock('vue-router', () => ({ useRoute: () => routeStub }))

// ── jsdom polyfill：Element Plus 组件依赖 ResizeObserver / matchMedia ──
installResizeObserver()
if (typeof globalThis.matchMedia === 'undefined') {
  globalThis.matchMedia = (() => ({
    matches: false,
    addListener(): void {},
    removeListener(): void {},
    addEventListener(): void {},
    removeEventListener(): void {},
    dispatchEvent(): boolean {
      return false
    }
  })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  vi.restoreAllMocks()
})

const FREQ: UnitOption[] = [
  { label: 'Hz', scale: 1 },
  { label: 'kHz', scale: 1e3 },
  { label: 'MHz', scale: 1e6 }
]
const IND: UnitOption[] = [
  { label: 'nH', scale: 1e-9 },
  { label: 'μH', scale: 1e-6 },
  { label: 'mH', scale: 1e-3 },
  { label: 'H', scale: 1 }
]
const FIELDS_FREQ: InputField[] = [
  { key: 'fsw', label: '开关频率', unit: 'kHz', unitOptions: FREQ, hint: '500' }
]
const FIELDS_IND: InputField[] = [
  { key: 'l', label: '电感值', unit: 'μH', unitOptions: IND, hint: '10' }
]

/** 真实受控宿主：与五消费者相同接线（ui/unitScales 由宿主持有并应用 update 事件） */
function mountHost(
  fields: InputField[],
  values: Record<string, number | string>,
  scales: Record<string, number>
) {
  const ui = reactive<Record<string, number | string>>({ ...values })
  const unitScales = reactive<Record<string, number>>({ ...scales })
  const Host = defineComponent({
    name: 'CalcInputPanelHost',
    setup() {
      return () =>
        h(CalcInputPanel, {
          fields,
          modelValue: ui,
          unitScales,
          'onUpdate:modelValue': (v: Record<string, number | string>) => Object.assign(ui, v),
          'onUpdate:unitScales': (v: Record<string, number>) => Object.assign(unitScales, v)
        })
    }
  })
  const wrapper = mount(Host, { global: { plugins: [ElementPlus] } })
  return { wrapper, ui, unitScales }
}

type AnyWrapper = VueWrapper<unknown>

function panel(wrapper: AnyWrapper) {
  return wrapper.findComponent(CalcInputPanel)
}
function itemFor(wrapper: AnyWrapper, label: string) {
  const item = wrapper
    .findAll('.input-item')
    .find((i) => i.find('.input-label').text().includes(label))
  if (!item) throw new Error('field not found: ' + label)
  return item
}
function inputFor(wrapper: AnyWrapper, label: string) {
  return itemFor(wrapper, label).find('input')
}
/** 逐键输入：每步追加到**当前 DOM 值**（复现真实按键，含旧实现回写导致的丢失） */
async function typeChars(wrapper: AnyWrapper, label: string, chars: string) {
  const input = inputFor(wrapper, label)
  for (const ch of chars) {
    const next = (input.element as HTMLInputElement).value + ch
    await input.setValue(next)
  }
}
/** 触发真实单位选择器 change 事件（ElSelect） */
async function switchUnit(wrapper: AnyWrapper, label: string, scale: number) {
  await itemFor(wrapper, label).findComponent({ name: 'ElSelect' }).vm.$emit('change', scale)
  await nextTick()
}
function buttonByText(wrapper: AnyWrapper, text: string) {
  const button = wrapper.findAll('button').find((b) => b.text().trim() === text)
  if (!button) throw new Error('button not found: ' + text)
  return button
}
function domValue(wrapper: AnyWrapper, label: string): string {
  return (inputFor(wrapper, label).element as HTMLInputElement).value
}
/** 独立 SI 守恒判定：相对误差 ≤ 1e-12；零独立判定（禁用绝对 epsilon） */
function conserved(qBefore: number, qAfter: number): boolean {
  if (qBefore === 0 || qAfter === 0) return qBefore === 0 && qAfter === 0
  return Math.abs(qAfter - qBefore) / Math.max(Math.abs(qBefore), Math.abs(qAfter)) <= 1e-12
}

describe('计算器逐键数值输入保真', () => {
  it('逐键 1e3 与一次 fill 1e3 等价 → 提交 1000，原文保留', async () => {
    const typed = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    await inputFor(typed.wrapper, '开关频率').setValue('')
    await typeChars(typed.wrapper, '开关频率', '1e3')
    expect(typed.ui.fsw).toBe(1000)
    expect(domValue(typed.wrapper, '开关频率')).toBe('1e3')

    const pasted = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    await inputFor(pasted.wrapper, '开关频率').setValue('1e3')
    expect(pasted.ui.fsw).toBe(1000)
  })

  it('F1b 真实纹波估算宿主：逐键 1e3 后 owner fsw=1000', async () => {
    const wrapper = mount(RippleEstimator, { global: { plugins: [ElementPlus] } })
    const vm = wrapper.vm as unknown as { ui: Record<string, number | string> }
    await inputFor(wrapper, '开关频率').setValue('')
    await typeChars(wrapper, '开关频率', '1e3')
    expect(vm.ui.fsw).toBe(1000)
    expect(domValue(wrapper, '开关频率')).toBe('1e3')
  })

  it('未完成中间态 1e 不提交截断值、不破坏原文；完成态提交', async () => {
    const { wrapper, ui } = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    const input = inputFor(wrapper, '开关频率')
    await input.setValue('')
    await input.setValue('1')
    expect(ui.fsw).toBe(1)
    await input.setValue('1e')
    expect(domValue(wrapper, '开关频率')).toBe('1e')
    expect(itemFor(wrapper, '开关频率').find('.input-number').classes()).not.toContain(
      'input-error'
    )
    expect(ui.fsw).toBe(1) // 不得把 1e 截断提交为 1 之外的数；仍保留最近完整值
    await input.setValue('1e3')
    expect(ui.fsw).toBe(1000)
    await input.setValue('2.5e-4')
    expect(ui.fsw).toBe(2.5e-4)
  })

  it('非法/空/未完成阻断实时提交与保存，修正后可提交', async () => {
    const { wrapper, ui } = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    const error = vi.spyOn(ElMessage, 'error').mockImplementation(() => undefined as never)
    const input = inputFor(wrapper, '开关频率')
    await input.setValue('1e')
    expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(false)
    expect(ui.fsw).toBe(500)
    await buttonByText(wrapper, '保存预设').trigger('click')
    expect(error).toHaveBeenCalled()
    expect(wrapper.findAll('button').some((button) => button.text() === '计算')).toBe(false)
    for (const literal of [
      'abc',
      '1e3x',
      '10k',
      'NaN',
      'Infinity',
      '0x10',
      '1 2',
      '1e400',
      '+e3',
      '.e3'
    ]) {
      await input.setValue(literal)
      expect(domValue(wrapper, '开关频率')).toBe(literal)
      expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(false)
      expect(itemFor(wrapper, '开关频率').find('.input-number').classes()).toContain('input-error')
    }
    await input.setValue('1e3')
    expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(true)
    expect(ui.fsw).toBe(1000)
    error.mockRestore()
    wrapper.unmount()
  })

  it('清空标红、0 为合法、退格恢复', async () => {
    const { wrapper, ui } = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    const input = inputFor(wrapper, '开关频率')

    await input.setValue('')
    expect(itemFor(wrapper, '开关频率').find('.input-number').classes()).toContain('input-error')
    await input.setValue('0')
    expect(itemFor(wrapper, '开关频率').find('.input-number').classes()).not.toContain(
      'input-error'
    )
    expect(ui.fsw).toBe(0)
  })

  it('指数中的非零数字不把零尾数误判为下溢，非零尾数下溢仍拒绝', async () => {
    const { wrapper, ui } = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
    for (const literal of ['0e3', '0.00e-400', '-0e+7']) {
      await inputFor(wrapper, '开关频率').setValue(literal)
      expect(domValue(wrapper, '开关频率')).toBe(literal)
      expect(Number(ui.fsw) === 0).toBe(true)
      expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(true)
    }
    await inputFor(wrapper, '开关频率').setValue('1e-400')
    expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(false)
    expect(itemFor(wrapper, '开关频率').find('.input-number').classes()).toContain('input-error')
    wrapper.unmount()
  })

  it('父级自身回显保留小数原文，其他字段变化不覆盖草稿，真实外部变更同步', async () => {
    const { wrapper, ui } = mountHost(
      [...FIELDS_FREQ, { key: 'other', label: '其他参数', unit: 'V' }],
      { fsw: 500, other: 2 },
      { fsw: 1e3 }
    )
    await inputFor(wrapper, '开关频率').setValue('0.10')
    expect(ui.fsw).toBe(0.1)
    expect(domValue(wrapper, '开关频率')).toBe('0.10')
    ui.other = 3
    await nextTick()
    expect(domValue(wrapper, '开关频率')).toBe('0.10')
    await inputFor(wrapper, '开关频率').setValue('1e')
    ui.other = 4
    await nextTick()
    expect(domValue(wrapper, '开关频率')).toBe('1e')
    ui.fsw = 2
    await nextTick()
    expect(domValue(wrapper, '开关频率')).toBe('2')
    wrapper.unmount()
  })

  it('真实 LC 隐藏草稿保留且只退出活动门禁，返回后恢复门禁；select 保持 string 且支持显式 presetNamespace', async () => {
    const lc = mount(LcFilterCalculator, { global: { plugins: [ElementPlus] } })
    const chart = () => lc.find('[data-testid="lc-response-chart"]')
    await inputFor(lc, '电感 L').setValue('1e')
    expect(chart().exists()).toBe(false)
    const selectMode = async (mode: string) => {
      itemFor(lc, '计算目标').findComponent({ name: 'ElSelect' }).vm.$emit('change', mode)
      await flushPromises()
    }
    await selectMode('calc-l')
    expect(chart().exists()).toBe(true)
    await selectMode('calc-fc')
    expect(domValue(lc, '电感 L')).toBe('1e')
    expect(chart().exists()).toBe(false)
    await inputFor(lc, '电感 L').setValue('10')
    expect(chart().exists()).toBe(true)
    lc.unmount()

    const selectFields: InputField[] = [
      {
        key: 'topology',
        label: '拓扑',
        unit: '',
        type: 'select',
        options: [
          { label: 'Buck (降压)', value: 'buck' },
          { label: 'Boost (升压)', value: 'boost' }
        ]
      },
      ...FIELDS_FREQ
    ]
    const ui = reactive<Record<string, number | string>>({ topology: 'buck', fsw: 500 })
    const unitScales = reactive<Record<string, number>>({ fsw: 1e3 })
    const CustomNsHost = defineComponent({
      name: 'CustomNsHost',
      setup() {
        return () =>
          h(CalcInputPanel, {
            fields: selectFields,
            presetNamespace: 'Custom_Explicit_NS',
            modelValue: ui,
            unitScales,
            'onUpdate:modelValue': (v: Record<string, number | string>) => Object.assign(ui, v),
            'onUpdate:unitScales': (v: Record<string, number>) => Object.assign(unitScales, v)
          })
      }
    })
    localStorage.removeItem('calc-preset:Custom_Explicit_NS')
    const selectHost = mount(CustomNsHost, { global: { plugins: [ElementPlus] } })
    try {
      itemFor(selectHost, '拓扑').findComponent({ name: 'ElSelect' }).vm.$emit('change', 'boost')
      await nextTick()
      expect(ui.topology).toBe('boost')
      expect(panel(selectHost).emitted('draft-validity')?.at(-1)?.[0]).toBe(true)
      await buttonByText(selectHost, '保存预设').trigger('click')
      expect(localStorage.getItem('calc-preset:Custom_Explicit_NS')).toBeTruthy()
      expect(localStorage.getItem('calc-preset:' + routeStub.name)).toBeNull()
    } finally {
      selectHost.unmount()
      localStorage.removeItem('calc-preset:Custom_Explicit_NS')
    }
  })
})

describe('计算器单位切换 SI 守恒与精度', () => {
  it('LC 电感 0.01 μH → H 得 1e-8（独立 value×scale oracle）', async () => {
    const { wrapper, ui, unitScales } = mountHost(FIELDS_IND, { l: 0.01 }, { l: 1e-6 })
    await switchUnit(wrapper, '电感值', 1)
    expect(unitScales.l).toBe(1)
    expect(ui.l).toBe(1e-8)
    expect(conserved(0.01 * 1e-6, Number(ui.l) * unitScales.l)).toBe(true)
  })

  it('单位往返守恒（μH↔H、MHz↔Hz）与零/非法边界', async () => {
    const ind = mountHost(FIELDS_IND, { l: 0.01 }, { l: 1e-6 })
    await switchUnit(ind.wrapper, '电感值', 1)
    const afterH = ind.ui.l
    await switchUnit(ind.wrapper, '电感值', 1e-6)
    expect(conserved(0.01 * 1e-6, Number(ind.ui.l) * ind.unitScales.l)).toBe(true)
    expect(conserved(0.01 * 1e-6, Number(afterH))).toBe(true)

    const freq = mountHost(FIELDS_FREQ, { fsw: 0.5 }, { fsw: 1e6 })
    await switchUnit(freq.wrapper, '开关频率', 1)
    expect(conserved(0.5 * 1e6, (freq.ui.fsw as number) * 1)).toBe(true)
    expect(freq.ui.fsw).toBe(5e5)

    // 零独立判定：0 守恒为 0
    const zero = mountHost(FIELDS_IND, { l: 0 }, { l: 1e-6 })
    await switchUnit(zero.wrapper, '电感值', 1)
    expect(zero.ui.l).toBe(0)

    // 非法/未完成原文切单位完整拒绝（保留原文与倍率，不借旧值）
    const bad = mountHost(FIELDS_IND, { l: 0.01 }, { l: 1e-6 })
    await inputFor(bad.wrapper, '电感值').setValue('1e')
    await switchUnit(bad.wrapper, '电感值', 1)
    expect(bad.unitScales.l).toBe(1e-6)
    expect(domValue(bad.wrapper, '电感值')).toBe('1e')
  })

  it('mV↔V 与 pF↔nF 正负小量往返，拒绝 SI 下溢/溢出时保持整对状态', async () => {
    for (const [value, oldScale, newScale, label] of [
      [-0.25, 1e-3, 1, '电压'],
      [0.01, 1e-12, 1e-9, '电容']
    ] as const) {
      const host = mountHost(
        [
          {
            key: 'q',
            label,
            unit: '',
            unitOptions: [
              { label: '原单位', scale: oldScale },
              { label: '新单位', scale: newScale }
            ]
          }
        ],
        { q: value },
        { q: oldScale }
      )
      for (let i = 0; i < 3; i++) {
        await switchUnit(host.wrapper, label, newScale)
        expect(conserved(value * oldScale, Number(host.ui.q) * host.unitScales.q)).toBe(true)
        await switchUnit(host.wrapper, label, oldScale)
        expect(conserved(value * oldScale, Number(host.ui.q) * host.unitScales.q)).toBe(true)
      }
      host.wrapper.unmount()
    }
    const host = mountHost(FIELDS_IND, { l: 1e-320 }, { l: 1e-6 })
    expect(panel(host.wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(false)
    await switchUnit(host.wrapper, '电感值', 1)
    expect(host.ui.l).toBe(1e-320)
    expect(host.unitScales.l).toBe(1e-6)
    expect(domValue(host.wrapper, '电感值')).toBe('1e-320')
    await inputFor(host.wrapper, '电感值').setValue('1e308')
    await switchUnit(host.wrapper, '电感值', 1e-9)
    expect(host.ui.l).toBe(1e308)
    expect(host.unitScales.l).toBe(1e-6)
    expect(domValue(host.wrapper, '电感值')).toBe('1e308')
    await inputFor(host.wrapper, '电感值').setValue('0.01')
    await switchUnit(host.wrapper, '电感值', 1)
    expect(host.ui.l).toBe(1e-8)
    expect(host.unitScales.l).toBe(1)
    host.wrapper.unmount()
  })
})

describe('计算器真实消费者与预设兼容', () => {
  it.each([
    {
      Tool: RippleEstimator,
      field: '开关频率',
      edited: '700',
      defaultValue: '500',
      storageKey: 'calc-preset:Tool_ripple-estimator'
    },
    {
      Tool: RcSnubberCalculator,
      field: '振铃频率',
      edited: '60',
      defaultValue: '50',
      storageKey: 'calc-preset:' + routeStub.name
    }
  ])(
    '实时计算器 $field 隐藏计算按钮，重置与恢复预设实时发布结果并保留已保存预设',
    async ({ Tool, field, edited, defaultValue, storageKey }) => {
      localStorage.removeItem(storageKey)
      clearCalculatorSessionDraft()
      const wrapper = mount(Tool, { global: { plugins: [ElementPlus] } })
      await nextTick()
      const clickPreset = async (action: 'save' | 'restore' | 'reset') => {
        await wrapper.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
        await wrapper.get(`[data-testid="calc-preset-${action}"]`).trigger('click')
      }
      try {
        const status = () => wrapper.get('[data-testid="calc-preset-status"]').text()
        expect(status()).toBe('暂无已保存的预设')
        expect(wrapper.find('[data-testid="calc-preset-dot"]').exists()).toBe(false)
        // 实时计算器不显示手动「计算」按钮，且初次默认合法输入即自动出数
        expect(wrapper.findAll('button').some((b) => b.text().trim() === '计算')).toBe(false)
        expect(wrapper.find('.calc-result-panel').exists()).toBe(true)

        await inputFor(wrapper, field).setValue(edited)
        await nextTick()
        expect(wrapper.find('.calc-result-panel').exists()).toBe(true)
        expect(wrapper.get('[data-testid="calculation-basis"]').text()).toContain(edited)

        await clickPreset('save')
        const saved = localStorage.getItem(storageKey)
        expect(saved).toBeTruthy()
        expect(wrapper.find('[data-testid="calc-preset-dot"]').exists()).toBe(true)
        expect(status()).toMatch(/^已保存于 \d{2}:\d{2}$/)

        await clickPreset('reset')
        await nextTick()
        expect(domValue(wrapper, field)).toBe(defaultValue)
        expect(wrapper.find('.calc-result-panel').exists()).toBe(true)
        expect(wrapper.get('[data-testid="calculation-basis"]').text()).toContain(defaultValue)
        expect(localStorage.getItem(storageKey)).toBe(saved)

        await clickPreset('restore')
        await flushPromises()
        expect(domValue(wrapper, field)).toBe(edited)
        expect(wrapper.find('.calc-result-panel').exists()).toBe(true)
        expect(wrapper.get('[data-testid="calculation-basis"]').text()).toContain(edited)

        await inputFor(wrapper, field).setValue('1e')
        await nextTick()
        expect(wrapper.find('.calc-result-panel').exists()).toBe(false)
        await clickPreset('reset')
        await nextTick()
        expect(domValue(wrapper, field)).toBe(defaultValue)
        expect(wrapper.find('.calc-result-panel').exists()).toBe(true)
      } finally {
        wrapper.unmount()
        clearCalculatorSessionDraft()
        localStorage.removeItem(storageKey)
      }
    }
  )
  it('真实 Buck 默认选件不随单件计算参考改变', async () => {
    const wrapper = mount(BuckCalculator, { global: { plugins: [ElementPlus] } })
    for (const [key, selected, reference] of [
      ['l', 'L 10 μH', '7.975 μH'],
      ['cout', '22 μF', '4.546 μF'],
      ['cin', '22 μF', '13.292 μF']
    ]) {
      expect(wrapper.get('[data-reading="' + key + '"]').text()).toBe(selected)
      await wrapper.get('[data-part="' + key + '"]').trigger('click')
      expect(wrapper.get('.part-editor').text()).toContain(reference)
    }
    wrapper.unmount()
  })

  it('预设：未完成草稿阻断保存；恢复替换草稿（同值也替换）', async () => {
    const storageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
    const store = new Map<string, string>()
    const setItem = vi.fn((k: string, v: string) => void store.set(k, v))
    const getItem = vi.fn((k: string) => (store.has(k) ? (store.get(k) as string) : null))
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem,
        setItem,
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
        key: () => null,
        length: 0
      }
    })
    try {
      vi.spyOn(ElMessage, 'error').mockImplementation(() => undefined as never)
      const { wrapper, ui } = mountHost(FIELDS_FREQ, { fsw: 500 }, { fsw: 1e3 })
      const input = inputFor(wrapper, '开关频率')

      await input.setValue('1e')
      await buttonByText(wrapper, '保存预设').trigger('click')
      expect(setItem).not.toHaveBeenCalled() // 未完成草稿不得保存旧 owner 值

      await input.setValue('1e3')
      await buttonByText(wrapper, '保存预设').trigger('click')
      expect(setItem).toHaveBeenCalledTimes(1)

      // 变成未完成草稿后恢复：显式替换草稿（不靠值不同触发）
      await input.setValue('1000e')
      expect(ui.fsw).toBe(1000)
      expect(domValue(wrapper, '开关频率')).toBe('1000e')
      await buttonByText(wrapper, '恢复预设').trigger('click')
      await nextTick()
      expect(ui.fsw).toBe(1000)
      expect(domValue(wrapper, '开关频率')).toBe('1000')
      store.set(
        'calc-preset:circuit-calc-buck',
        JSON.stringify({
          version: 1,
          savedAt: 1,
          values: { fsw: '0.10' },
          unitScales: { fsw: 1e3 }
        })
      )
      await buttonByText(wrapper, '恢复预设').trigger('click')
      expect(domValue(wrapper, '开关频率')).toBe('0.10')
      expect(ui.fsw).toBe('0.10')
      expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(true)
      await input.setValue('1e')
      getItem.mockImplementationOnce(() => {
        throw new Error('storage unavailable')
      })
      await buttonByText(wrapper, '恢复预设').trigger('click')
      expect(domValue(wrapper, '开关频率')).toBe('1e')
      expect(ui.fsw).toBe('0.10')
      expect(panel(wrapper).emitted('draft-validity')?.at(-1)?.[0]).toBe(false)
      wrapper.unmount()
    } finally {
      if (storageDescriptor) Object.defineProperty(window, 'localStorage', storageDescriptor)
      else Reflect.deleteProperty(window, 'localStorage')
    }
  })
})
