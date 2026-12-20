// @vitest-environment jsdom
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElMessage } from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Buck from '@/features/calculator/BuckCalculator.vue'
import CalcResultPanel from '@/features/calculator/CalcResultPanel.vue'
import * as selection from '@/domain/electrical'
import type { CalcResultGroup } from '@/features/calculator/presentation/common'
import { installResizeObserver } from '../../support/dom'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'

vi.mock('vue-router', () => ({ useRoute: () => ({ name: 'buck-calculator' }) }))
installResizeObserver()

const mounted: VueWrapper[] = []
function setup() {
  const wrapper = mount(Buck, { global: { plugins: [ElementPlus] } })
  mounted.push(wrapper)
  return wrapper
}
const field = (wrapper: VueWrapper, key: string) =>
  wrapper.get<HTMLInputElement>('input[data-field="' + key + '"]')
const graph = (wrapper: VueWrapper, key: string) =>
  wrapper.get('[data-reading="' + key + '"]').text()
const metric = (wrapper: VueWrapper, key: string) =>
  wrapper.get('[data-result="' + key + '"] dd').text()
const notice = (wrapper: VueWrapper) => wrapper.find('[data-testid="converter-validity-error"]')
const details = (wrapper: VueWrapper) => wrapper.findComponent(CalcResultPanel)
const part = (wrapper: VueWrapper, key: string) => wrapper.get('[data-part="' + key + '"]')

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  clearCalculatorSessionDraft()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('Buck 实时计算有效域', () => {
  it('首屏用 E96 反馈电压及已选器件求解，只加一次分压电流', () => {
    const wrapper = setup()
    expect(wrapper.findAll('svg[aria-label]')).toHaveLength(1)
    expect(graph(wrapper, 'vout')).toBe('VOUT 3.318 V')
    expect(graph(wrapper, 'voltage-error')).toContain('+0.545%')
    expect(graph(wrapper, 'l')).toBe('L 10 μH')
    expect(metric(wrapper, 'duty')).toBe('27.7%')
    const voltage = 0.6 * (1 + 45_300 / 10_000)
    const total = 2 + 0.6 / 10_000
    const powerInputs = details(wrapper).props('groups') as CalcResultGroup[]
    const delta = ((12 - voltage) * (voltage / 12)) / (10e-6 * 500e3)
    expect(Number.parseFloat(graph(wrapper, 'peak').replace('Ipeak ', ''))).toBeCloseTo(
      total + delta / 2,
      3
    )
    expect(
      powerInputs.flatMap((g) => g.items).find((i) => i.label === '功率级总输出电流')?.value
    ).toBe('2.000060 A')
    expect(notice(wrapper).exists()).toBe(false)
  })

  it.each(['', '1e', 'abc', '0', '-1', '1e400', '1e-400'])(
    '不完整或非法 Vin %j 撤销读数和复制，修复后直接恢复',
    async (value) => {
      const wrapper = setup()
      await field(wrapper, 'vin').setValue(value)
      expect(notice(wrapper).exists()).toBe(true)
      expect(graph(wrapper, 'vout')).toBe('VOUT —')
      expect(graph(wrapper, 'peak')).toBe('Ipeak —')
      expect(metric(wrapper, 'duty')).toBe('—')
      expect(details(wrapper).exists()).toBe(false)
      expect(wrapper.findAll('.result-value-copy')).toHaveLength(0)
      await field(wrapper, 'vin').setValue('13')
      expect(metric(wrapper, 'duty')).toBe('25.5%')
      expect(details(wrapper).exists()).toBe(true)
    }
  )

  it('反馈实际电压的严格拓扑边界独立于格式化，支持 0 Ω 直接反馈的单独提示', async () => {
    const wrapper = setup()
    await field(wrapper, 'vout').setValue('0.6')
    expect(graph(wrapper, 'rt')).toBe('0 Ω')
    expect(wrapper.get('[data-testid="buck-direct-feedback-warning"]').text()).toMatch(
      /数据手册.*FB.*环路/
    )
    await field(wrapper, 'vin').setValue('0.6')
    expect(notice(wrapper).text()).toMatch(/回算输出低于 Vin/)
    expect(metric(wrapper, 'duty')).toBe('—')
    await field(wrapper, 'vin').setValue('0.60000000000001')
    expect(notice(wrapper).exists()).toBe(false)
    expect(metric(wrapper, 'duty')).not.toBe('—')
    await field(wrapper, 'vin').setValue('12')
    await field(wrapper, 'vout').setValue('3.3')
    expect(wrapper.find('[data-testid="buck-direct-feedback-warning"]').exists()).toBe(false)
    await part(wrapper, 'rt').trigger('click')
    await field(wrapper, 'rt').setValue('0')
    expect(wrapper.find('[data-testid="buck-direct-feedback-warning"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('无法配平')
    expect(graph(wrapper, 'vout')).toBe('VOUT 600 mV')
  })

  it('有限占空比接近两端时保留 0 与 100% 的严格边界', async () => {
    const wrapper = setup()
    await field(wrapper, 'vin').setValue('12000')
    expect(metric(wrapper, 'duty')).toBe('0.0277%')
    await field(wrapper, 'vout').setValue('0.6')
    await field(wrapper, 'vin').setValue('0.60000000000001')
    expect(metric(wrapper, 'duty')).toBe('<100%')
  })

  it('外部零负载保留 60 μA 分压电流且撤销 CCM 功率级估算', async () => {
    const wrapper = setup()
    await field(wrapper, 'iout').setValue('0')
    expect(metric(wrapper, 'ccm')).toBe('不适用')
    expect(metric(wrapper, 'duty')).toBe('—')
    expect(graph(wrapper, 'peak')).toBe('Ipeak —')
    expect(details(wrapper).text()).toContain('60.000 uA')
    expect(wrapper.text()).toContain('估算暂停')
  })

  it('有限输入触发算术溢出或单位乘积下溢时撤销读数并可恢复', async () => {
    const wrapper = setup()
    await field(wrapper, 'iout').setValue('1e200')
    expect(notice(wrapper).text()).toContain('有限')
    expect(details(wrapper).exists()).toBe(false)
    await field(wrapper, 'iout').setValue('2')
    await part(wrapper, 'l').trigger('click')
    await field(wrapper, 'l').setValue('1e-320')
    expect(notice(wrapper).exists()).toBe(true)
    expect(metric(wrapper, 'duty')).toBe('—')
    await field(wrapper, 'l').setValue('10')
    expect(metric(wrapper, 'duty')).toBe('27.7%')
  })

  it('求解异常只留诊断，切换到后续有效工况恢复', async () => {
    const wrapper = setup()
    vi.spyOn(selection, 'evaluateBuckSelection').mockImplementationOnce(() => {
      throw '测试故障'
    })
    await field(wrapper, 'vin').setValue('13')
    expect(notice(wrapper).text()).toBe('测试故障')
    expect(details(wrapper).exists()).toBe(false)
    await field(wrapper, 'vin').setValue('12')
    expect(notice(wrapper).exists()).toBe(false)
  })

  it('详情复制使用当前显示值，复制失败保留当前结果', async () => {
    const wrapper = setup()
    const copy = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copy }
    })
    const warning = vi.spyOn(ElMessage, 'warning')
    let item = details(wrapper).get('.result-value-copy')
    await item.trigger('click')
    expect(copy).toHaveBeenLastCalledWith(item.text())
    await field(wrapper, 'vout').setValue('4.2')
    item = details(wrapper).get('.result-value-copy')
    await item.trigger('click')
    await flushPromises()
    expect(copy).toHaveBeenLastCalledWith(item.text())
    expect(warning).toHaveBeenCalledWith('复制失败，请手动复制')
    expect(details(wrapper).exists()).toBe(true)
  })
})
