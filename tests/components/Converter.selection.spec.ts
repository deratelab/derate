// @vitest-environment jsdom
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Buck from '@/views/tools/circuit-calc/BuckCalculator.vue'
import Boost from '@/views/tools/circuit-calc/BoostCalculator.vue'
import Lc from '@/views/tools/circuit-calc/LcFilterCalculator.vue'
import { clearCalculatorSessionDraft } from '@/views/tools/circuit-calc/calculator-session-draft'
import { installResizeObserver } from '../support/dom'

vi.mock('vue-router', () => ({ useRoute: () => ({ name: 'converter-test' }) }))
installResizeObserver()

const wrappers: VueWrapper[] = []
function setup(component = Buck) {
  const wrapper = mount(component, { attachTo: document.body, global: { plugins: [ElementPlus] } })
  wrappers.push(wrapper)
  return wrapper
}
const field = (wrapper: VueWrapper, key: string) =>
  wrapper.get<HTMLInputElement>('input[data-field="' + key + '"]')
const graph = (wrapper: VueWrapper, key: string) =>
  wrapper.get('[data-reading="' + key + '"]').text()
const result = (wrapper: VueWrapper, key: string) => wrapper.get('[data-result="' + key + '"]')
const button = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((item) => item.text() === label)!
async function clickPreset(wrapper: VueWrapper, action: 'save' | 'restore' | 'reset') {
  await wrapper.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
  await wrapper.get(`[data-testid="calc-preset-${action}"]`).trigger('click')
}
const part = (wrapper: VueWrapper, key: string) => wrapper.get('[data-part="' + key + '"]')
const link = (wrapper: VueWrapper) => wrapper.get<HTMLInputElement>('[role="switch"]')
const storageKey = 'calc-preset:converter-test'

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearCalculatorSessionDraft()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe.each([Buck, Boost])('图上实时调参', (Component) => {
  it('快捷值、工作电感、可选 Isat 和步进负载均更新实时读数，已选 L/C 保留', async () => {
    const wrapper = setup(Component)
    expect(wrapper.findAll('.schematic')).toHaveLength(1)
    await part(wrapper, 'l').trigger('click')
    expect(document.activeElement).toBe(field(wrapper, 'l').element)
    await button(wrapper, '8.2').trigger('click')
    expect(graph(wrapper, 'l')).toBe('L 8.2 μH')
    const initialPeak = graph(wrapper, 'peak')
    await field(wrapper, 'isat').setValue('1')
    expect(wrapper.get('[data-testid="isat-comparison"]').text()).toContain('超过')
    await field(wrapper, 'isat').setValue('100')
    expect(wrapper.get('[data-testid="isat-comparison"]').text()).toContain('低于')
    await field(wrapper, 'iout').trigger('keydown', { key: 'ArrowUp' })
    expect(Number(field(wrapper, 'iout').element.value)).toBe(Component === Buck ? 2.1 : 1.1)
    expect(graph(wrapper, 'peak')).not.toBe(initialPeak)
    await field(wrapper, 'iout').trigger('keydown', { key: 'ArrowDown' })
    expect(graph(wrapper, 'peak')).toBe(initialPeak)
    await part(wrapper, 'cin').trigger('click')
    await button(wrapper, '47').trigger('click')
    const selectedC = graph(wrapper, 'cin')
    await button(wrapper, '完成').trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(part(wrapper, 'cin').element)
    await field(wrapper, 'fsw').setValue('750')
    expect(graph(wrapper, 'l')).toBe('L 8.2 μH')
    expect(graph(wrapper, 'cin')).toBe(selectedC)
    expect(graph(wrapper, 'peak')).not.toBe(initialPeak)
    await wrapper.get('select[aria-label="开关频率单位"]').setValue('1')
    expect(field(wrapper, 'fsw').element.value).toBe('750000')
    expect(graph(wrapper, 'l')).toBe('L 8.2 μH')
  })
})

describe('逐个采用参考与标称校核', () => {
  it('显示参考前不更改相邻元件，显式采用后只替换该元件', async () => {
    const wrapper = setup()
    await part(wrapper, 'l').trigger('keydown', { key: 'Enter' })
    expect(wrapper.find('.part-editor').text()).toContain('计算参考')
    expect(field(wrapper, 'l').element.value).toBe('10')
    await button(wrapper, '采用参考').trigger('click')
    expect(Number(field(wrapper, 'l').element.value)).toBeCloseTo(7.97476, 3)
    expect(graph(wrapper, 'cin')).toBe('22 μF')
    expect(graph(wrapper, 'cout')).toBe('22 μF')
    await field(wrapper, 'l').setValue('1e')
    expect(graph(wrapper, 'l')).toBe('L —')
    await wrapper.get('.part-editor').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.part-editor').exists()).toBe(false)
    expect(graph(wrapper, 'peak')).toBe('Ipeak —')
    await part(wrapper, 'l').trigger('click')
    expect(field(wrapper, 'l').element.value).toBe('1e')
    await button(wrapper, '15').trigger('click')
    expect(graph(wrapper, 'l')).toBe('L 15 μH')
  })

  it('Cin/Cout 的有效容量和未知、明确零或正 ESR 各自独立', async () => {
    const wrapper = setup()
    const capOnly = result(wrapper, 'input-ripple').get('dd').text()
    expect(result(wrapper, 'input-ripple').text()).toContain('ESR 未知')
    await part(wrapper, 'cin').trigger('click')
    const options = wrapper.get('.part-editor').findAll('select')
    await options[1].setValue('effective')
    await options[2].setValue('known')
    expect(result(wrapper, 'input-ripple').get('dd').text()).toBe('—')
    await field(wrapper, 'esrIn').setValue('0')
    expect(result(wrapper, 'input-ripple').get('dd').text()).toBe(capOnly)
    expect(result(wrapper, 'input-ripple').text()).not.toContain('ESR 未知')
    expect(result(wrapper, 'output-ripple').text()).toContain('ESR 未知')
    await field(wrapper, 'esrIn').setValue('0.05')
    expect(result(wrapper, 'input-ripple').get('dd').text()).not.toBe(capOnly)
    await part(wrapper, 'cout').trigger('click')
    expect(wrapper.get('.part-editor').findAll('select')[1].element.value).toBe('nominal')
    expect(wrapper.get('.part-editor').findAll('select')[2].element.value).toBe('unknown')
    expect(wrapper.text()).toContain('Cin 容量依据工作条件有效容量')
    expect(wrapper.text()).toContain('Cout 容量依据按标称值假定')
  })

  it('关锁时按实际独立两阻值回算，重锁与目标或基准更新保留最近编辑侧', async () => {
    const wrapper = setup()
    expect(link(wrapper).element.checked).toBe(true)
    await link(wrapper).setValue(false)
    await part(wrapper, 'rt').trigger('click')
    await field(wrapper, 'rt').setValue('47')
    expect(graph(wrapper, 'rb')).toBe('10 kΩ')
    expect(graph(wrapper, 'vout')).toBe('VOUT 3.42 V')
    await part(wrapper, 'rb').trigger('click')
    await field(wrapper, 'rb').setValue('12')
    await field(wrapper, 'vout').setValue('3.6')
    expect(graph(wrapper, 'rb')).toBe('12 kΩ')
    expect(graph(wrapper, 'rt')).toBe('47 kΩ')
    expect(graph(wrapper, 'vout')).toBe('VOUT 2.95 V')
    await link(wrapper).setValue(true)
    expect(graph(wrapper, 'rb')).toBe('12 kΩ')
    expect(graph(wrapper, 'rt')).toBe('60.4 kΩ')
    await part(wrapper, 'rt').trigger('click')
    await field(wrapper, 'rt').setValue('47')
    await field(wrapper, 'vout').setValue('3.3')
    expect(graph(wrapper, 'rb')).toBe('10.5 kΩ')
    expect(graph(wrapper, 'rt')).toBe('47 kΩ')
    await field(wrapper, 'vref').setValue('0.61')
    expect(graph(wrapper, 'rt')).toBe('47 kΩ')
    expect(graph(wrapper, 'rb')).not.toBe('10.5 kΩ')
  })

  it('从非法旧阻值恢复为新的伴随值，无法配平时暴露实际偏差', async () => {
    const wrapper = setup()
    await part(wrapper, 'rt').trigger('click')
    await field(wrapper, 'rt').setValue('-45')
    expect(graph(wrapper, 'vout')).toBe('VOUT —')
    await part(wrapper, 'rb').trigger('click')
    await field(wrapper, 'rb').setValue('11')
    expect(graph(wrapper, 'rt')).toBe('49.9 kΩ')
    expect(graph(wrapper, 'vout')).not.toBe('VOUT —')
    await field(wrapper, 'vin').setValue('150')
    await field(wrapper, 'vref').setValue('1')
    await field(wrapper, 'rb').setValue('1')
    await field(wrapper, 'vout').setValue('104.48')
    expect(graph(wrapper, 'vout')).toBe('VOUT 103 V')
    expect(graph(wrapper, 'voltage-error')).toContain('-1.417%')
    expect(wrapper.text()).toContain('仍超出 ±1%')
    await link(wrapper).setValue(false)
    await field(wrapper, 'vout').setValue('0.5')
    expect(graph(wrapper, 'vout')).toBe('VOUT 103 V')
    expect(graph(wrapper, 'rt')).toBe('102 kΩ')
  })

  it('Boost 给出峰值与对应输入工况，保留全区间内部简式失效检查', async () => {
    const wrapper = setup(Boost)
    expect(graph(wrapper, 'peak-vin')).toContain('3.3 V')
    await link(wrapper).setValue(false)
    await part(wrapper, 'rt').trigger('click')
    await field(wrapper, 'rt').setValue('190')
    await field(wrapper, 'vinMin').setValue('9')
    await field(wrapper, 'vinMax').setValue('10')
    await part(wrapper, 'l').trigger('click')
    await field(wrapper, 'l').setValue('4.06')
    expect(result(wrapper, 'ccm').text()).toContain('成立')
    expect(result(wrapper, 'output-ripple').text()).toContain('简化纹波模型不适用')
    expect(graph(wrapper, 'peak-vin')).toContain('9 V')
    await field(wrapper, 'vinMax').setValue('8')
    expect(wrapper.get('[data-testid="converter-validity-error"]').text()).toContain('最高输入电压')
    expect(wrapper.find('[data-reading="peak-vin"]').exists()).toBe(false)
    await field(wrapper, 'vinMax').setValue('10')
    expect(graph(wrapper, 'peak-vin')).toContain('9 V')
  })

  it('目标参考失效独立于选用校核', async () => {
    const wrapper = setup(Boost)
    await field(wrapper, 'vinMin').setValue('1')
    await field(wrapper, 'vinMax').setValue('8')
    await part(wrapper, 'l').trigger('click')
    await button(wrapper, '15').trigger('click')
    expect(wrapper.find('.part-editor').text()).toContain('当前工况无法生成参考值')
    expect(result(wrapper, 'ccm').text()).toContain('成立')
  })
})

describe('转换器预设兼容', () => {
  it.each([Buck, Boost])(
    '保留 legacy 键和倍率，损坏恢复原子失败，成功恢复会话默认',
    async (Component) => {
      const wrapper = setup(Component)
      await field(wrapper, 'iout').setValue('1.5')
      await wrapper.get('select[aria-label="开关频率单位"]').setValue('1')
      await link(wrapper).setValue(false)
      await part(wrapper, 'l').trigger('click')
      await button(wrapper, '15').trigger('click')
      await clickPreset(wrapper, 'save')
      const raw = localStorage.getItem(storageKey)!
      const original = JSON.parse(raw)
      const presetStatus = () => wrapper.get('[data-testid="calc-preset-status"]').text()
      expect(presetStatus()).toMatch(/^已保存于 \d{2}:\d{2}$/)
      expect(original).toMatchObject({
        version: 1,
        values: { iout: 1.5, fsw: 500_000 },
        unitScales: { fsw: 1 }
      })
      expect(Object.keys(original.values).sort()).toEqual(
        Component === Buck
          ? ['deltaIl', 'deltaVin', 'deltaVout', 'fsw', 'iout', 'vin', 'vout', 'vref']
          : ['deltaIl', 'deltaVout', 'fsw', 'iout', 'vinMax', 'vinMin', 'vout', 'vref']
      )
      for (const bad of [
        { values: { ...original.values, rt: 10 } },
        { values: { ...original.values, iout: {} } },
        { values: [] },
        { unitScales: { ...original.unitScales, fsw: 7 } },
        { unitScales: [] },
        { version: 999 }
      ]) {
        const invalid = JSON.stringify({ ...original, ...bad })
        localStorage.setItem(storageKey, invalid)
        await clickPreset(wrapper, 'restore')
        expect(localStorage.getItem(storageKey)).toBe(invalid)
        expect(presetStatus()).toContain('损坏')
        expect(link(wrapper).element.checked).toBe(false)
        expect(graph(wrapper, 'l')).toBe('L 15 μH')
      }
      await field(wrapper, 'iout').setValue('1e')
      localStorage.setItem(storageKey, raw)
      await clickPreset(wrapper, 'restore')
      expect(field(wrapper, 'iout').element.value).toBe('1.5')
      expect(field(wrapper, 'fsw').element.value).toBe('500000')
      expect(link(wrapper).element.checked).toBe(true)
      expect(graph(wrapper, 'l')).toBe('L 10 μH')
      expect(localStorage.getItem(storageKey)).toBe(raw)
      await link(wrapper).setValue(false)
      await field(wrapper, 'iout').setValue('1e')
      await clickPreset(wrapper, 'reset')
      expect(field(wrapper, 'iout').element.value).toBe(Component === Buck ? '2' : '1')
      expect(field(wrapper, 'fsw').element.value).toBe('500')
      expect(wrapper.get<HTMLSelectElement>('select[aria-label="开关频率单位"]').element.value).toBe('1000')
      expect(link(wrapper).element.checked).toBe(true)
      expect(presetStatus()).toMatch(/^已保存于 \d{2}:\d{2}$/)
      expect(localStorage.getItem(storageKey)).toBe(raw)
    }
  )
})

it('LC 重置恢复计算目标和会话负载并立即更新图形', async () => {
  const wrapper = setup(Lc)
  await clickPreset(wrapper, 'save')
  const saved = localStorage.getItem(storageKey)
  const vm = wrapper.vm as unknown as { ui: Record<string, string | number> }
  vm.ui.mode = 'calc-l'
  vm.ui.responseMode = 'off'
  vm.ui.loadResistance = 8
  await nextTick()
  await clickPreset(wrapper, 'reset')
  expect(vm.ui).toMatchObject({ mode: 'calc-fc', responseMode: 'on', loadResistance: 50 })
  expect(graph(wrapper, 'f0')).toContain('159.155 kHz')
  expect(localStorage.getItem(storageKey)).toBe(saved)
})

it('通用 LC 三种计算目标实时投影对应求解元件', async () => {
  const wrapper = setup(Lc)
  const vm = wrapper.vm as unknown as { ui: Record<string, string> }
  for (const [mode, key, expected] of [
    ['calc-fc', 'f0', '159.155 kHz'],
    ['calc-l', 'l', '25.330 μH'],
    ['calc-c', 'c', '253.303 nF']
  ]) {
    vm.ui.mode = mode
    await nextTick()
    const reading = graph(wrapper, key)
    expect(reading).toContain('求解')
    expect(reading).toContain(expected)
  }
})
