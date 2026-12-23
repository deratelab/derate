// @vitest-environment jsdom
import { nextTick } from 'vue'
import { setLocale } from '@/composables/useLocale'
import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import ClassDFilterDesigner from '@/features/calculator/ClassDFilterDesigner.vue'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'

const mounted: VueWrapper[] = []
function setup() {
  const page = mount(ClassDFilterDesigner)
  mounted.push(page)
  return page
}
const input = (page: VueWrapper, title: string) =>
  page.get<HTMLInputElement>('input[aria-label="' + title + '"]')
const button = (page: VueWrapper, name: string) =>
  page.findAll('button').find((element) => element.text() === name)!
const metric = (page: VueWrapper, key: string) => page.get('[data-result="' + key + '"]').text()
const plot = (page: VueWrapper) => page.get('[data-testid="class-d-response"]')
const lines = (page: VueWrapper) => plot(page).findAll('polyline')

afterEach(() => {
  mounted.splice(0).forEach((page) => page.unmount())
  clearCalculatorSessionDraft()
  setLocale('zh-CN')
  localStorage.clear()
})

it('switches visible Class-D labels without changing the computed result or topology', async () => {
  const page = setup()
  const before = metric(page, 'natural-frequency')
  const topology = page.get('select').element.value
  setLocale('en-US')
  await nextTick()
  expect(input(page, 'Actual inductance').element.value).toBe('10')
  expect(button(page, 'Use reference values')).toBeDefined()
  expect(metric(page, 'natural-frequency')).toBe(before)
  expect(page.get('select').element.value).toBe(topology)
  setLocale('zh-CN')
  await nextTick()
  expect(input(page, '实际电感').element.value).toBe('10')
})

describe('Class-D 参考、实际选值与比较负载', () => {
  it('默认跨线 4 Ω，参考与实际器件分别计算，仅显式采用改变选值', async () => {
    const page = setup()
    expect(page.get('select').element.value).toBe('differential')
    expect(input(page, '实际电感').element.value).toBe('10')
    expect(input(page, '实际跨线电容').element.value).toBe('0.68')
    expect(metric(page, 'natural-frequency')).toBe('43.16 kHz')
    expect(metric(page, 'q')).toBe('0.73756')
    expect(metric(page, 'half-power')).toBe('44.94 kHz')
    expect(metric(page, 'gain-at-20khz')).toBe('-0.049 dB')
    const oldCurve = lines(page)[0].attributes('points')
    await input(page, '目标特征频率').setValue('50')
    expect(metric(page, 'natural-frequency')).toBe('43.16 kHz')
    expect(lines(page)[0].attributes('points')).toBe(oldCurve)
    expect(page.get('.reference').text()).not.toContain('11.256')
    await button(page, '采用参考值').trigger('click')
    expect(Number.parseFloat(metric(page, 'natural-frequency'))).toBeCloseTo(50, 6)
    expect(metric(page, 'q')).toBe('0.707')
    expect(lines(page)[0].attributes('points')).not.toBe(oldCurve)
  })

  it('切换物理接法只激活其对应元件，未使用草稿可独立保留', async () => {
    const page = setup()
    const topology = page.get('select[aria-label="输出滤波接法"]')
    const actual = (name: string) => page.find('input[aria-label="' + name + '"]')
    const schematic = () => page.get('[data-testid="class-d-network"]')
    await input(page, '实际跨线电容').setValue('1e')
    expect(metric(page, 'q')).toBe('—')
    for (const name of ['ground', 'single']) {
      await topology.setValue(name)
      expect(actual('实际跨线电容').exists()).toBe(false)
      expect(actual('实际对地电容').exists()).toBe(true)
      expect(metric(page, 'q')).not.toBe('—')
      expect(schematic().text().includes('OUT−')).toBe(name === 'ground')
    }
    await topology.setValue('hybrid')
    expect(actual('实际跨线电容').exists()).toBe(true)
    expect(actual('实际对地电容').exists()).toBe(true)
    expect(input(page, '实际跨线电容').element.value).toBe('1e')
    await input(page, '实际跨线电容').setValue('0.75')
    expect(metric(page, 'natural-frequency')).not.toBe('—')
    const c = input(page, '实际对地电容').element.value
    await topology.setValue('differential')
    expect(actual('实际对地电容').exists()).toBe(false)
    expect(input(page, '实际跨线电容').element.value).toBe('0.75')
    await topology.setValue('hybrid')
    expect(input(page, '实际对地电容').element.value).toBe(c)
  })

  it('最多五个比较负载，跳过空位和重复值，缩放保留实际读数', async () => {
    const page = setup()
    expect(page.findAll('fieldset input')).toHaveLength(5)
    expect(lines(page)).toHaveLength(5)
    const fullBand = lines(page)[0].attributes('points')
    const oldQ = metric(page, 'q')
    await button(page, '音频段').trigger('click')
    expect(button(page, '音频段').attributes('aria-pressed')).toBe('true')
    expect(lines(page)[0].attributes('points')).not.toBe(fullBand)
    expect(metric(page, 'q')).toBe(oldQ)
    await button(page, '全频').trigger('click')
    expect(lines(page)[0].attributes('points')).toBe(fullBand)
    await input(page, '比较负载 1').setValue('')
    await input(page, '比较负载 2').setValue('4')
    expect(lines(page)).toHaveLength(3)
    expect(
      plot(page)
        .findAll('.legend > span')
        .map((element) => element.text())
    ).toEqual(['4 Ω', '6 Ω', '8 Ω'])
  })

  it('错误只撤销相关读数，修复后自动恢复', async () => {
    const page = setup()
    await input(page, '目标 Q').setValue('0')
    expect(page.get('[role="alert"]').text()).toContain('目标 Q')
    expect(page.findAll('button').some((element) => element.text() === '采用参考值')).toBe(false)
    expect(metric(page, 'q')).toBe('0.73756')
    expect(lines(page)).toHaveLength(5)
    await input(page, '目标 Q').setValue('0.707')

    await input(page, '比较负载 2').setValue('-3')
    expect(page.get('[role="alert"]').text()).toContain('比较负载 2')
    expect(lines(page)).toHaveLength(0)
    expect(metric(page, 'q')).toBe('0.73756')
    await input(page, '比较负载 2').setValue('3')

    await input(page, '实际电感').setValue('1e-320')
    expect(page.get('[role="alert"]').text()).toContain('每臂电感')
    expect(metric(page, 'q')).toBe('—')
    expect(lines(page)).toHaveLength(0)
    await input(page, '实际电感').setValue('10')
    expect(page.find('[role="alert"]').exists()).toBe(false)
    expect(lines(page)).toHaveLength(5)
  })

  it('页头统一预设菜单支持保存、恢复与重置默认，并保留同会话内存草稿', async () => {
    const page = setup()
    // 初始无已保存预设：恢复菜单项禁用、无状态点
    expect(page.find('[data-testid="calc-preset-dot"]').exists()).toBe(false)
    await page.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
    expect(
      (page.get('[data-testid="calc-preset-restore"]').element as HTMLButtonElement).disabled
    ).toBe(true)

    await input(page, '目标特征频率').setValue('60')
    await input(page, '实际电感').setValue('15')
    await page.get('[data-testid="calc-preset-save"]').trigger('click')
    expect(page.find('[data-testid="calc-preset-dot"]').exists()).toBe(true)

    // 卸载后重新挂载：同会话内存草稿生效
    page.unmount()
    const reloaded = setup()
    expect(input(reloaded, '目标特征频率').element.value).toBe('60')
    expect(input(reloaded, '实际电感').element.value).toBe('15')

    // 重置默认参数后，恢复预设可还原
    await reloaded.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
    await reloaded.get('[data-testid="calc-preset-reset"]').trigger('click')
    expect(input(reloaded, '目标特征频率').element.value).toBe('40')
    expect(input(reloaded, '实际电感').element.value).toBe('10')

    await reloaded.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
    expect(
      (reloaded.get('[data-testid="calc-preset-restore"]').element as HTMLButtonElement).disabled
    ).toBe(false)
    await reloaded.get('[data-testid="calc-preset-restore"]').trigger('click')
    expect(input(reloaded, '目标特征频率').element.value).toBe('60')
    expect(input(reloaded, '实际电感').element.value).toBe('15')
  })
})
