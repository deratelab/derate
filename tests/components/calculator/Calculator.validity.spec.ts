// @vitest-environment jsdom
import { nextTick } from 'vue'
import { setLocale } from '@/composables/useLocale'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Lc from '@/features/calculator/LcFilterCalculator.vue'
import Rc from '@/features/calculator/RcSnubberCalculator.vue'
import Ripple from '@/features/calculator/RippleEstimator.vue'
import CalcResultPanel from '@/features/calculator/CalcResultPanel.vue'
import {
  clearCalculatorLinkage,
  getActiveCalculatorLinkage
} from '@/features/materials/calculator-linkage'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'
import { installResizeObserver } from '../../support/dom'

const route = vi.hoisted(() => ({ name: 'calculator-test', path: '/calculator-test' }))
vi.mock('vue-router', () => ({ useRoute: () => route }))
installResizeObserver()
const wrappers: VueWrapper[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearCalculatorLinkage(true)
  clearCalculatorSessionDraft()
  localStorage.clear()
  vi.restoreAllMocks()
})
const cases = [
  {
    name: 'RC',
    component: Rc,
    label: '振铃频率',
    key: 'fr',
    value: '50',
    validEdit: '51',
    unitLabel: '振铃频率',
    numeric: '15.92 Ω',
    storageKey: 'calc-preset:calculator-test',
    linkSlotKey: 'rs' as const
  },
  {
    name: 'Ripple',
    component: Ripple,
    label: '输入电压',
    key: 'vin',
    value: '12',
    validEdit: '13',
    unitLabel: '开关频率',
    numeric: '10.22',
    storageKey: 'calc-preset:Tool_ripple-estimator',
    linkSlotKey: 'l' as const
  }
]
function button(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find((item) => item.text().trim() === text)!
}
async function clickPreset(wrapper: VueWrapper, action: 'save' | 'restore' | 'reset') {
  await wrapper.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
  await wrapper.get(`[data-testid="calc-preset-${action}"]`).trigger('click')
}
function field(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('.input-item').find((item) => item.find('.input-label').text() === label)!
}
function result(wrapper: VueWrapper) {
  return wrapper.findComponent(CalcResultPanel)
}
function setup(component: object, props?: Record<string, unknown>) {
  const wrapper = mount(component, { props, global: { plugins: [ElementPlus] } })
  wrappers.push(wrapper)
  return wrapper
}

for (const item of cases) describe(item.name + ' 实时计算、原子快照与回调拦截', () => {
  it('默认即出数且无手动计算按钮；无效原文立即撤销结果与复制/联动回调，修正后自动恢复', async () => {
    const wrapper = setup(item.component)
    const vm = wrapper.vm as unknown as {
      canCopyResult(): boolean
      linkSlot(slot: string): Promise<void>
    }
    const copy = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })

    expect(wrapper.findAll('button').some((b) => b.text().trim() === '计算')).toBe(false)
    expect(result(wrapper).exists()).toBe(true)
    expect(result(wrapper).text()).toContain(item.numeric)

    const target = result(wrapper).find('.result-value-copy')
    const displayed = target.text().trim()
    await target.trigger('click')
    expect(copy).toHaveBeenCalledWith(displayed)

    for (const invalid of ['', '1e', 'abc', '1e400', '1e-400']) {
      await field(wrapper, item.label).find('input').setValue(invalid)
      await nextTick()
      expect(result(wrapper).exists()).toBe(false)
      expect(wrapper.findAll('.result-value-copy, .result-highlight-card')).toHaveLength(0)
      expect(vm.canCopyResult()).toBe(false)
      await vm.linkSlot(item.linkSlotKey)
      expect(getActiveCalculatorLinkage()).toBeNull()

      await field(wrapper, item.label).find('input').setValue(item.value)
      await nextTick()
      expect(result(wrapper).exists()).toBe(true)
      expect(vm.canCopyResult()).toBe(true)
    }
  })

  it('等值单位切换守恒结果；合法编辑实时更新快照与依据（无陈旧态）', async () => {
    const wrapper = setup(item.component)
    const before = result(wrapper).props('groups')
    await field(wrapper, item.unitLabel).findComponent({ name: 'ElSelect' }).vm.$emit('change', 1)
    await nextTick()
    await flushPromises()
    expect(result(wrapper).exists()).toBe(true)
    expect(result(wrapper).props('groups')).toEqual(before)

    await field(wrapper, item.label).find('input').setValue(item.validEdit)
    await nextTick()
    expect(result(wrapper).exists()).toBe(true)
    expect(result(wrapper).props('groups')).not.toEqual(before)
    const basisText = wrapper.find('[data-testid="calculation-basis"]').text()
    expect(basisText).not.toContain('上次计算')
    expect(basisText).toContain(item.label + '：' + item.validEdit)
  })

  it('物理无效输入与直接状态污染均立即撤销快照并拦截动作回调，修正后自动恢复', async () => {
    const wrapper = setup(item.component)
    const vm = wrapper.vm as unknown as {
      ui: Record<string, number | string>
      canCopyResult(): boolean
      linkSlot(slot: string): Promise<void>
    }
    await field(wrapper, item.label).find('input').setValue('0')
    await nextTick()
    expect(result(wrapper).exists()).toBe(false)
    expect(vm.canCopyResult()).toBe(false)
    await vm.linkSlot(item.linkSlotKey)
    expect(getActiveCalculatorLinkage()).toBeNull()

    await field(wrapper, item.label).find('input').setValue(item.value)
    await nextTick()
    expect(result(wrapper).exists()).toBe(true)

    // 绕过输入框直接污染底层响应式数值：动作回调与快照仍原子撤销
    vm.ui[item.key] = Infinity
    await nextTick()
    expect(result(wrapper).exists()).toBe(false)
    expect(vm.canCopyResult()).toBe(false)
    await vm.linkSlot(item.linkSlotKey)
    expect(getActiveCalculatorLinkage()).toBeNull()
  })

  it('完整预设原子往返（无混杂中间结果）；损坏倍率、容器、嵌套值在应用前原子拒绝', async () => {
    const wrapper = setup(item.component)
    const vm = wrapper.vm as unknown as { ui: Record<string, number | string>; unitScales: Record<string, number> }
    await clickPreset(wrapper, 'save')
    const raw = localStorage.getItem(item.storageKey)!
    const original = JSON.parse(raw)
    expect(original.version).toBe(1)

    for (const patch of [
      { unitScales: { ...vm.unitScales, [Object.keys(vm.unitScales)[0]]: 7 } },
      { values: [] },
      { unitScales: [] },
      { values: { ...vm.ui, [item.key]: {} } },
      { version: 999 }
    ]) {
      const malformed = JSON.stringify({ ...original, ...patch, extraMetadata: { keep: true } })
      localStorage.setItem(item.storageKey, malformed)
      const current = JSON.stringify([vm.ui, vm.unitScales])
      await clickPreset(wrapper, 'restore')
      await flushPromises()
      expect(JSON.stringify([vm.ui, vm.unitScales])).toBe(current)
      expect(localStorage.getItem(item.storageKey)).toBe(malformed)
      expect(result(wrapper).exists()).toBe(true)
    }

    // 多字段+单位成对恢复：从非法草稿恢复合法预设，且在多字段+单位同时变化时不产生新旧混杂中间结果
    await field(wrapper, item.label).find('input').setValue('1e')
    await nextTick()
    expect(result(wrapper).exists()).toBe(false)
    localStorage.setItem(item.storageKey, raw)
    await clickPreset(wrapper, 'restore')
    await flushPromises()
    expect(field(wrapper, item.label).find('input').element.value).toBe(item.value)
    expect(result(wrapper).exists()).toBe(true)
    expect(result(wrapper).text()).toContain(item.numeric)

    // 构造多字段 + 不同单位倍率的新预设，验证恢复后快照依据与单位倍率成对生效、无混杂中间态
    const pairedPreset = JSON.parse(raw)
    const freqKey = 'fsw'
    const otherKey = item.name === 'RC' ? 'vpeak' : item.key
    const otherValue = item.name === 'RC' ? 72 : Number(item.validEdit)
    const otherLabel = item.name === 'RC' ? '振铃峰值电压' : item.label
    pairedPreset.values[otherKey] = otherValue
    pairedPreset.values[freqKey] = 2
    pairedPreset.unitScales[freqKey] = 1e6
    localStorage.setItem(item.storageKey, JSON.stringify(pairedPreset))
    await clickPreset(wrapper, 'restore')
    await flushPromises()
    expect(vm.ui[otherKey]).toBe(otherValue)
    expect(vm.ui[freqKey]).toBe(2)
    expect(vm.unitScales[freqKey]).toBe(1e6)
    expect(result(wrapper).exists()).toBe(true)
    const restoredBasis = wrapper.get('[data-testid="calculation-basis"]').text()
    expect(restoredBasis).toContain(`${otherLabel}：${otherValue}`)
    expect(restoredBasis).toContain('2 MHz')
  })
})

describe('模式与受限模型说明', () => {
  it('LC 首屏可用，非法活动草稿撤销曲线与复制，修复后立即恢复', async () => {
    const wrapper = setup(Lc)
    const chart = () => wrapper.find('[data-testid="lc-response-chart"]')
    const metric = () => wrapper.get('[data-result="f0"]').text()
    const l = field(wrapper, '电感 L').get('input')
    expect(metric()).toBe('159.15 kHz')
    expect(chart().exists()).toBe(true)
    expect(chart().text()).toContain('对数刻度')
    for (const invalid of ['', '1e', 'abc', '1e400', '1e-400', '0', '-1']) {
      await l.setValue(invalid)
      await flushPromises()
      expect(metric()).toBe('—')
      expect(chart().exists()).toBe(false)
      expect(wrapper.findAll('.result-value-copy')).toHaveLength(0)
      await l.setValue('10')
      await flushPromises()
      expect(metric()).toBe('159.15 kHz')
      expect(chart().exists()).toBe(true)
    }

    const path = chart().get('polyline').attributes('points')
    await field(wrapper, '电感 L').findComponent({ name: 'ElSelect' }).vm.$emit('change', 1)
    await flushPromises()
    expect(Number(l.element.value)).toBeCloseTo(1e-5, 12)
    expect(chart().get('polyline').attributes('points')).toBe(path)
    await l.setValue('0.000011')
    await flushPromises()
    expect(chart().get('polyline').attributes('points')).not.toBe(path)

    const copy = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
    const firstReadout = result(wrapper).get('.result-value-copy')
    await firstReadout.trigger('click')
    expect(copy).toHaveBeenCalledWith(metric())
  })

  it('LC 切换目标保留隐藏草稿，旧预设的隐藏字段在应用前通过校验', async () => {
    const wrapper = setup(Lc)
    await field(wrapper, '电感 L').find('input').setValue('1e')
    field(wrapper, '计算目标').findComponent({ name: 'ElSelect' }).vm.$emit('change', 'calc-l')
    await flushPromises()
    expect(result(wrapper).text()).toContain('25.33 uH')
    const vm = wrapper.vm as unknown as { ui: Record<string, number | string>; unitScales: Record<string, number> }
    const values = { mode: 'calc-l', l: 10, c: 0.1, fc: 100 }
    const current = JSON.stringify([vm.ui, vm.unitScales])
    for (const patch of [
      { values: { ...values, l: {} } },
      { unitScales: { ...vm.unitScales, l: 7 } },
      { values: { ...values, mode: 'oops' } }
    ]) {
      const raw = JSON.stringify({ version: 1, values, unitScales: vm.unitScales, ...patch })
      localStorage.setItem('calc-preset:calculator-test', raw)
      await clickPreset(wrapper, 'restore')
      await flushPromises()
      expect(JSON.stringify([vm.ui, vm.unitScales])).toBe(current)
      expect(localStorage.getItem('calc-preset:calculator-test')).toBe(raw)
    }
    field(wrapper, '计算目标').findComponent({ name: 'ElSelect' }).vm.$emit('change', 'calc-fc')
    await flushPromises()
    expect(result(wrapper).exists()).toBe(false)
    expect(field(wrapper, '电感 L').find('input').element.value).toBe('1e')
  })

  it('LC 默认带载并即时更新曲线，开路只互算，旧预设恢复会话默认负载', async () => {
    const wrapper = setup(Lc)
    const chart = () => wrapper.find('[data-testid="lc-response-chart"]')
    const load = () => wrapper.get<HTMLInputElement>('[data-field="loadResistance"] input')
    expect(chart().exists()).toBe(true)
    expect(load().element.value).toBe('50')
    await load().setValue('10')
    expect(wrapper.get('[data-result="half-power"]').text()).toBe('202.45 kHz')
    expect(wrapper.get('[data-result="gain-at-20khz"]').text()).toBe('0.068 dB')
    expect(result(wrapper).text()).toContain('负载电阻10 Ω')
    const curve = chart().get('polyline').attributes('points')
    await load().setValue('20')
    expect(chart().get('polyline').attributes('points')).not.toBe(curve)
    await load().setValue('0')
    expect(chart().exists()).toBe(false)
    expect(wrapper.get('[data-testid="calculator-validity-error"]').text()).toContain('纯阻负载')
    expect(result(wrapper).exists()).toBe(false)
    try {
      setLocale('en-US')
      await nextTick()
      expect(wrapper.get('[data-testid="calculator-validity-error"]').text()).toBe(
        'Resistive load must be finite and positive'
      )
      expect(load().element.value).toBe('0')
      expect(chart().exists()).toBe(false)
      expect(result(wrapper).exists()).toBe(false)
    } finally {
      setLocale('zh-CN')
      await nextTick()
    }
    expect(wrapper.get('[data-testid="calculator-validity-error"]').text()).toContain('纯阻负载')
    field(wrapper, '输出端').findComponent({ name: 'ElSelect' }).vm.$emit('change', 'off')
    await flushPromises()
    expect(chart().exists()).toBe(false)
    expect(wrapper.get('[data-reading="load"]').text()).toBe('开路')
    expect(wrapper.get('[data-result="f0"]').text()).toBe('159.15 kHz')
    expect(wrapper.get('[data-result="half-power"]').text()).toBe('—')
    await clickPreset(wrapper, 'save')
    const raw = localStorage.getItem('calc-preset:calculator-test')!
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      savedAt: expect.any(Number),
      values: { mode: 'calc-fc', l: 10, c: 0.1, fc: 100 },
      unitScales: { fc: 1e3, l: 1e-6, c: 1e-6 }
    })
    field(wrapper, '输出端').findComponent({ name: 'ElSelect' }).vm.$emit('change', 'on')
    await flushPromises()
    await load().setValue('1e')
    expect(chart().exists()).toBe(false)
    await clickPreset(wrapper, 'restore')
    await flushPromises()
    expect(load().element.value).toBe('50')
    expect(chart().exists()).toBe(true)
    expect(localStorage.getItem('calc-preset:calculator-test')).toBe(raw)
  })
  it('Ripple 锁定宿主 Boost 拓扑（无拓扑下拉框），实时验证 71.25mV 算例、并联数量、零 ESR 与非法/非 CCM 拦截', async () => {
    const wrapper = setup(Ripple, { topology: 'boost' })
    const vm = wrapper.vm as unknown as {
      ui: Record<string, number | string>
      canCopyResult(): boolean
      linkSlot(slot: string): Promise<void>
    }
    // 锁定宿主拓扑，不再出现相互矛盾的拓扑选择器
    expect(wrapper.findAll('.input-label').some((l) => l.text() === '拓扑')).toBe(false)
    expect(wrapper.get('[data-testid="ripple-locked-topology"]').text()).toContain('Boost')

    // Boost 独立 71.25mV 算例实时出数
    await field(wrapper, '输入电压').find('input').setValue('5')
    await field(wrapper, '输出电压').find('input').setValue('10')
    await field(wrapper, '输出电流').find('input').setValue('1')
    await field(wrapper, '开关频率').find('input').setValue('100')
    await field(wrapper, '电感值').find('input').setValue('100')
    await field(wrapper, '输出电容').find('input').setValue('100')
    await nextTick()
    expect(result(wrapper).text()).toContain('71.25')
    expect(result(wrapper).text()).toContain('Iout·D')

    // 并联数量 = 2 且 ESR = 0 合法实时更新有效容值与等效 ESR
    await field(wrapper, '并联数量').find('input').setValue('2')
    await field(wrapper, '电容 ESR').find('input').setValue('0')
    await nextTick()
    expect(wrapper.get('[data-testid="ripple-effective-summary"]').text()).toContain('200uF')
    expect(wrapper.get('[data-testid="ripple-effective-summary"]').text()).toContain('0 Ω')
    expect(result(wrapper).text()).toContain('25.00')

    // 非法小数并联数量 / 0 / 非 CCM 工况：立即撤销结果与复制/联动回调
    for (const [label, bad] of [
      ['并联数量', '1.5'],
      ['并联数量', '0'],
      ['电感值', '5'] // Boost L=5uH 在该工况下不满足 CCM
    ] as const) {
      await field(wrapper, label).find('input').setValue(bad)
      await nextTick()
      expect(result(wrapper).exists()).toBe(false)
      expect(wrapper.get('[data-testid="calculator-validity-error"]').text()).toBeTruthy()
      expect(vm.canCopyResult()).toBe(false)
      await vm.linkSlot('cout')
      expect(getActiveCalculatorLinkage()).toBeNull()
      // 恢复合法值
      await field(wrapper, label).find('input').setValue(label === '并联数量' ? '2' : '100')
      await nextTick()
      expect(result(wrapper).exists()).toBe(true)
    }
  })

  it('RC 零 ΔV 是有假设的零估算，实时更新并退出总损耗和额定功率推荐', async () => {
    const wrapper = setup(Rc)
    await field(wrapper, '振铃峰值电压').find('input').setValue('24')
    await nextTick()
    expect(result(wrapper).text()).toContain('0.0 mW')
    expect(result(wrapper).text()).not.toMatch(/总吸收损耗|电阻额定功率/)
    expect(result(wrapper).text()).toContain('假设电容跨压')
    expect(wrapper.find('[data-testid="rc-ringing-guide"] .envelope').exists()).toBe(false)
  })

  it('RC 波形说明实时同步更新，寄生电容估算仍需用户显式采用到 Cp', async () => {
    const wrapper = setup(Rc)
    const guide = wrapper.find('[data-testid="rc-ringing-guide"]')
    expect(guide.text()).toContain('同类开关沿')
    expect(guide.text()).toContain('相邻同向峰')
    expect(guide.text()).toContain('Cp 是节点原有的等效寄生电容')
    // 初次挂载默认合法参数即实时显示波形读数
    expect(guide.text()).toContain('fsw · 100.00 kHz / Tsw · 10.00 μs')
    expect(guide.text()).toContain('fr · 50.00 MHz / Tr · 20.00 ns')
    expect(guide.text()).toContain('Vpeak · 60.00 V')
    expect(guide.text()).toContain('Vdc · 24.00 V')
    expect(guide.text()).toContain('ΔV · 36.00 V')

    await field(wrapper, '开关频率').find('input').setValue('200')
    await nextTick()
    expect(guide.text()).not.toContain('上次计算')
    expect(guide.text()).toContain('fsw · 200.00 kHz / Tsw · 5.00 μs')

    const cp = field(wrapper, '寄生电容 Cp').find('input')
    const adopt = button(wrapper, '采用估算值到 Cp')
    await wrapper.find('#rc-cp-before').setValue('50')
    await wrapper.find('#rc-cp-after').setValue('50')
    await wrapper.find('#rc-cp-added').setValue('900')
    expect(adopt.attributes('disabled')).toBeDefined()
    expect(cp.element.value).toBe('200')

    // 输入合法估算数据后，未点击「采用估算值到 Cp」前绝不自动修改 Cp
    await wrapper.find('#rc-cp-after').setValue('25')
    expect(wrapper.find('[data-testid="rc-cp-value"]').text()).toContain('300.000 pF')
    expect(cp.element.value).toBe('200')
    expect(result(wrapper).text()).toContain('15.92 Ω')

    // 显式采用后实时更新结果
    await adopt.trigger('click')
    await nextTick()
    expect(Number(cp.element.value)).toBeCloseTo(300, 10)
    expect(field(wrapper, '振铃频率').find('input').element.value).toBe('50')
    expect(result(wrapper).text()).toContain('10.61 Ω')

    // 非法草稿立即撤销结果与波形读数；再次显式采用合法估算值即恢复结果
    await cp.setValue('1e')
    await nextTick()
    expect(result(wrapper).exists()).toBe(false)
    expect(guide.text()).not.toContain('5.00 μs')
    await adopt.trigger('click')
    await nextTick()
    expect(Number(cp.element.value)).toBeCloseTo(300, 10)
    expect(result(wrapper).exists()).toBe(true)
    expect(result(wrapper).text()).toContain('10.61 Ω')

    await clickPreset(wrapper, 'save')
    const preset = JSON.parse(localStorage.getItem('calc-preset:calculator-test')!)
    expect(Object.keys(preset.values).sort()).toEqual(['cp', 'fr', 'fsw', 'vdc', 'vpeak'])
  })
})
