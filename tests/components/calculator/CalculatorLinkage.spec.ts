// @vitest-environment jsdom
import { nextTick } from 'vue'
import { setLocale } from '@/composables/useLocale'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BuckCalculator from '@/features/calculator/BuckCalculator.vue'
import BoostCalculator from '@/features/calculator/BoostCalculator.vue'
import LdoCalculator from '@/features/calculator/LdoCalculator.vue'
import LcFilterCalculator from '@/features/calculator/LcFilterCalculator.vue'
import ClassDFilterDesigner from '@/features/calculator/ClassDFilterDesigner.vue'
import ResistorNetworkCalculator from '@/features/calculator/ResistorNetworkCalculator.vue'
import RippleEstimator from '@/features/calculator/RippleEstimator.vue'
import RcSnubberCalculator from '@/features/calculator/RcSnubberCalculator.vue'
import {
  clearStagedCrossTopologyRipplePreset,
  defaultRippleDraftForTopology,
  stageCrossTopologyRipplePreset
} from '@/features/calculator/converter-mode'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'
import CategorySelectionPanel from '@/views/tools/part-number/panels/CategorySelectionPanel.vue'
import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'
import {
  clearCalculatorLinkage,
  commitCandidateBackToCalculator,
  getActiveCalculatorLinkage
} from '@/features/materials/calculator-linkage'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { catalogFactFixture } from '../../features/catalog/record-fixture'
import { installResizeObserver } from '../../support/dom'

const routeState = vi.hoisted(() => ({
  name: 'linkage-ui-test',
  path: '/test',
  query: {} as Record<string, unknown>
}))
vi.mock('vue-router', () => ({ useRoute: () => routeState }))
installResizeObserver()

const mounted: VueWrapper[] = []
function setup(component: object, props?: Record<string, unknown>) {
  const wrapper = mount(component, {
    attachTo: document.body,
    props,
    global: { plugins: [ElementPlus] }
  })
  mounted.push(wrapper)
  return wrapper
}
async function clickPreset(wrapper: VueWrapper, action: 'save' | 'restore' | 'reset') {
  await wrapper.get('[data-testid="calc-preset-menu-trigger"]').trigger('click')
  await wrapper.get(`[data-testid="calc-preset-${action}"]`).trigger('click')
}

function makePartialInductorDecision(dcrOhm?: number): BusinessDecision {
  const { fact } = catalogFactFixture('inductor', 0, {
    hydrated: true,
    overrides: {
      mfr: 'sunlord',
      manufacturerName: 'Sunlord',
      mpn: 'SWPA5040S150MT',
      packageCode: '5040',
      series: 'swpa',
      seriesName: 'SWPA',
      specsSummary: '15uH Isat=4.5A',
      specs: {
        inductanceH: 15e-6,
        saturationCurrentA: 4.5,
        ...(dcrOhm !== undefined ? { dcrOhm } : {})
      },
      archiveSha256: 'b'.repeat(64)
    }
  })
  return {
    fact,
    compatible: true,
    eligibleForVerifiedSelection: true,
    recommended: true,
    comparison: {
      hardMatched: true,
      capabilityReasons: [],
      specMatch: { score: 1, totalWeight: 100, matchedWeight: 100, breakdown: [] }
    }
  } as unknown as BusinessDecision
}

afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  clearCalculatorLinkage(true)
  clearStagedCrossTopologyRipplePreset()
  clearCalculatorSessionDraft()
  routeState.name = 'linkage-ui-test'
  routeState.path = '/test'
  routeState.query = {}
  setLocale('zh-CN')
  document.documentElement.classList.remove('dark')
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('计算器单位和预设草稿', () => {
  it('LDO 换算保留完整精度，未完成或下溢时不提交倍率并复原原生选择框', async () => {
    const ldo = setup(LdoCalculator)
    const current = ldo.get<HTMLInputElement>('input[data-field="iout"]')
    const unit = ldo.get<HTMLSelectElement>('select[aria-label="负载电流单位"]')
    const warning = vi.spyOn(ElMessage, 'warning')
    const error = vi.spyOn(ElMessage, 'error')
    await current.setValue('1e')
    await unit.setValue('1')
    expect(warning).toHaveBeenCalledWith('请先修正输入再切换单位')
    expect(current.element.value).toBe('1e')
    expect(unit.element.value).toBe('0.001')
    await current.setValue('5e-324')
    await unit.setValue('1')
    expect(error).toHaveBeenCalledWith('单位换算结果不可表示')
    expect(current.element.value).toBe('5e-324')
    expect(unit.element.value).toBe('0.001')
    await current.setValue('123.456789')
    await unit.setValue('1')
    expect(Number(current.element.value)).toBeCloseTo(0.123456789, 14)
    expect(unit.element.value).toBe('1')
  })

  it('Buck 频率换算保留完整精度', async () => {
    const buck = setup(BuckCalculator)
    const frequency = buck.get<HTMLInputElement>('input[data-field="fsw"]')
    await frequency.setValue('123.456789')
    await buck.get('select[aria-label="开关频率单位"]').setValue('1')
    expect(frequency.element.value).toBe('123456.789')
  })

  it('LDO 非法草稿不得覆盖合法预设，损坏预设不得回填当前输入', async () => {
    const ldo = setup(LdoCalculator)
    const current = ldo.get<HTMLInputElement>('input[data-field="iout"]')
    const error = vi.spyOn(ElMessage, 'error')
    await current.setValue('2.5e2')
    await clickPreset(ldo, 'save')
    const key = Object.keys(localStorage).find((k) => k.startsWith('calc-preset:'))!
    const saved = localStorage.getItem(key)!
    expect(JSON.parse(saved).values.iout).toBe(250)
    await current.setValue('1e-')
    await clickPreset(ldo, 'save')
    expect(error).toHaveBeenCalledWith('保存预设失败：请填写完整数值：负载电流 Iout')
    expect(localStorage.getItem(key)).toBe(saved)
    localStorage.setItem(key, '{')
    await clickPreset(ldo, 'restore')
    expect(error).toHaveBeenCalledWith('恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入')
    expect(current.element.value).toBe('1e-')
    expect(localStorage.getItem(key)).toBe('{')
  })
})

describe('电路计算器双向联动、局部合并与反例守护', () => {
  it('Buck 电感双向闭环：完整恢复工况、局部合并保留原 DCR 并明示缺失、手改 Isat 立即脱钩', async () => {
    const buck1 = setup(BuckCalculator)
    await buck1.get<HTMLInputElement>('input[data-field="vin"]').setValue('18')
    await buck1.get('[data-part="l"]').trigger('click')
    await buck1.get<HTMLInputElement>('input[data-field="dcr"]').setValue('0.12')
    await buck1.get('[data-testid="converter-link-l"]').trigger('click')
    await flushPromises()

    const handoff = getActiveCalculatorLinkage()
    expect(handoff).not.toBeNull()
    expect(handoff?.calculatorId).toBe('buck-calculator')
    expect(handoff?.category).toBe('inductor')
    expect(handoff?.formFields.inductance).toBe('10uH')
    expect(handoff?.formFields.current).toContain('Isat ')
    expect(handoff?.formFields.current).toContain('Irms ')

    // 模拟离开 Buck 卸载组件并在选型页点击「带回计算器验算」
    buck1.unmount()
    await commitCandidateBackToCalculator(makePartialInductorDecision())

    // 重新挂载 Buck：验证工况恢复 + 局部合并（L & Isat 更新，原 DCR 保留，缺失项显式提示）
    const buck2 = setup(BuckCalculator)
    await nextTick()
    expect(buck2.get<HTMLInputElement>('input[data-field="vin"]').element.value).toBe('18')
    expect(buck2.get<HTMLInputElement>('input[data-field="l"]').element.value).toBe('15')
    expect(buck2.get<HTMLInputElement>('input[data-field="isat"]').element.value).toBe('4.5')
    expect(buck2.get<HTMLInputElement>('input[data-field="dcr"]').element.value).toBe('0.12')
    expect(buck2.get('[data-testid="bound-part-mpn-l"]').text()).toBe('SWPA5040S150MT')
    expect(buck2.get('[data-testid="bound-part-trust-l"]').attributes('data-trust')).toBe(
      'catalog-verified'
    )
    expect(buck2.get('[data-testid="bound-part-missing-l"]').text()).toContain('DCR')

    // 手动修改 Isat 后立即脱钩
    await buck2.get<HTMLInputElement>('input[data-field="isat"]').setValue('5.0')
    expect(buck2.find('[data-testid="bound-part-l"]').exists()).toBe(false)
    expect(buck2.get('[data-testid="bound-part-decoupled-l"]').text()).toContain('解除')
  })

  it.each([BuckCalculator, BoostCalculator])(
    'preserves explicit zero DCR with bilingual warning on converter return',
    async (calculator) => {
      const before = setup(calculator)
      await before.get('[data-part="l"]').trigger('click')
      await before.get<HTMLInputElement>('input[data-field="dcr"]').setValue('0.12')
      await before.get('[data-testid="converter-link-l"]').trigger('click')
      await flushPromises()
      before.unmount()
      await commitCandidateBackToCalculator(makePartialInductorDecision(0))
      const after = setup(calculator)
      await nextTick()
      expect(after.get<HTMLInputElement>('input[data-field="dcr"]').element.value).toBe('0')
      const warning = after.get('[data-testid="bound-part-dcr-warning-l"]')
      expect(warning.text()).toContain('当前按零直流电阻计算绕组直流损耗')
      setLocale('en-US')
      document.documentElement.classList.add('dark')
      await nextTick()
      expect(warning.text()).toContain('Winding DC loss is calculated with zero DCR')
    }
  )

  it('LDO 固定/可调双模式切换、Vfb 改值实时重算 E96 分压并合法归档功率档', async () => {
    const ldo = setup(LdoCalculator)
    expect(ldo.find('[data-testid="ldo-vfb-section"]').exists()).toBe(true)
    expect(ldo.find('[data-testid="ldo-fb-section"]').exists()).toBe(true)

    // 切换固定模式隐藏 FB 区
    await ldo.get('[data-testid="ldo-mode-fixed"]').trigger('click')
    expect(ldo.find('[data-testid="ldo-vfb-section"]').exists()).toBe(false)
    expect(ldo.find('[data-testid="ldo-fb-section"]').exists()).toBe(false)

    // 切回可调模式并将 Vfb 从 0.8V 改至 1.25V -> E96 Rt 实时重算（10k * (3.3/1.25 - 1) = 16.4k -> 16.5k）
    await ldo.get('[data-testid="ldo-mode-adjustable"]').trigger('click')
    await ldo.get<HTMLInputElement>('input[data-field="vfb"]').setValue('1.25')
    await nextTick()
    expect(ldo.get<HTMLInputElement>('input[data-field="rt"]').element.value).toBe('16.5')

    await ldo.get('[data-testid="ldo-link-rt"]').trigger('click')
    await flushPromises()
    const handoff = getActiveCalculatorLinkage()
    expect(handoff?.category).toBe('resistor')
    expect(handoff?.formFields.resistance).toBe('16.5kΩ')
    expect(PACKAGE_POWER_OPTIONS).toContain(handoff?.formFields.power)
  })

  it('通用分压 / 限流 / 采样电阻三模式切换与联动预填准确', async () => {
    const rn = setup(ResistorNetworkCalculator)
    await rn.get('[data-testid="rn-mode-limit"]').trigger('click')
    await rn.get('[data-testid="rn-link-rLimit"]').trigger('click')
    await flushPromises()
    const limitHandoff = getActiveCalculatorLinkage()
    expect(limitHandoff?.category).toBe('resistor')
    expect(limitHandoff?.formFields.resistance).toBe('300Ω')
    expect(PACKAGE_POWER_OPTIONS).toContain(limitHandoff?.formFields.power)

    clearCalculatorLinkage(true)
    await rn.get('[data-testid="rn-mode-sense"]').trigger('click')
    await rn.get('[data-testid="rn-adopt-sense"]').trigger('click')
    await rn.get('[data-testid="rn-link-rSense"]').trigger('click')
    await flushPromises()
    const senseHandoff = getActiveCalculatorLinkage()
    expect(senseHandoff?.category).toBe('resistor')
    expect(senseHandoff?.formFields.tolerance).toBe('±1%')
    expect(PACKAGE_POWER_OPTIONS).toContain(senseHandoff?.formFields.power)
  })

  it('降额倍率低于 1 时不推荐功率、不覆盖预设，也不恢复非法倍率', async () => {
    const rn = setup(ResistorNetworkCalculator)
    const field = rn.get<HTMLInputElement>('[data-field="derating"]')
    await clickPreset(rn, 'save')
    const key = Object.keys(localStorage).find((k) => k.startsWith('calc-preset:'))!
    const original = localStorage.getItem(key)!
    expect(original).toBeTruthy()
    await field.setValue('0.5')
    expect(rn.get('[data-testid="calculator-validity-error"]').text()).toContain('≥ 1')
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('disabled')).toBeDefined()
    await clickPreset(rn, 'save')
    expect(localStorage.getItem(key)).toBe(original)
    const bad = JSON.parse(original)
    bad.values.derating = 0.5
    bad.values.mode = 'current-limit'
    localStorage.setItem(key, JSON.stringify(bad))
    await field.setValue('1')
    await clickPreset(rn, 'restore')
    expect(field.element.value).toBe('1')
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('disabled')).toBeUndefined()
    expect(localStorage.getItem(key)).toBe(JSON.stringify(bad))
  })

  it.each([
    [RcSnubberCalculator, 'cp', '300', 'snubber-link-cs', 'snubber-link-rs', '300pF', 'cs'],
    [RippleEstimator, 'l', '15', 'ripple-link-l', 'ripple-link-cout', '15uH', 'l']
  ] as const)(
    '%s 实时计算联动：非法输入立即撤销联动资格且回调拦截，合法编辑后实时联动',
    async (component, key, value, first, second, expected, slotKey) => {
      const page = setup(component)
      const vm = page.vm as unknown as { linkSlot(slot: string): Promise<void> }
      // 实时计算：默认即有效，先输入非法草稿验证结果与联动同步撤销 + 回调硬拦截
      await page.get(`[data-field="${key}"] input`).setValue('1e')
      await nextTick()
      expect(page.find(`[data-testid="${first}"]`).exists()).toBe(false)
      expect(page.find(`[data-testid="${second}"]`).exists()).toBe(false)
      await vm.linkSlot(slotKey)
      expect(getActiveCalculatorLinkage()).toBeNull()

      // 改为合法新值后无需手动点计算即实时更新并可联动
      await page.get(`[data-field="${key}"] input`).setValue(value)
      await nextTick()
      await page.get(`[data-testid="${first}"]`).trigger('click')
      await flushPromises()
      expect(Object.values(getActiveCalculatorLinkage()!.formFields)).toContain(expected)
    }
  )

  it('RC 实时计算连续带回 Rs 和 Cs，分开显示理论值、实选验算和仅供参考的字段', async () => {
    let page = setup(RcSnubberCalculator)
    for (const [slot, category, specs] of [
      ['rs', 'resistor', { resistance: '22Ω', tolerance: '±1%', power: '1/4W' }],
      ['cs', 'mlcc', { capacitance: '330pF', voltage: '100V' }]
    ] as const) {
      await page.get(`[data-testid="snubber-link-${slot}"]`).trigger('click')
      page.unmount()
      await commitCandidateBackToCalculator({
        fact: {
          source: 'rule-generated',
          evidence: {},
          entry: { partNumber: slot, manufacturer: 'Test', category, specs, keywords: [] }
        }
      } as unknown as BusinessDecision)
      page = setup(RcSnubberCalculator)
      await nextTick()
    }
    expect(page.text()).toContain('22.00 Ω')
    expect(page.text()).toContain('38.23%')
    expect(page.text()).toContain('330.00 pF')
    expect(page.text()).toContain('42.8 mW')
    expect(page.text()).toContain('25.9 mW')
    const badge = page.get('[data-testid="bound-part-rs"]')
    expect(badge.get('.bound-applied').text()).toBe('已带入：阻值 R')
    expect(badge.text()).toContain('仅供参考（未参与验算）：精度、额定功率')
    expect(page.get('[data-testid="bound-part-missing-cs"]').text()).toContain('ESR')
    await page.get('[data-testid="bound-part-clear-cs"]').trigger('click')
    expect(page.text()).not.toContain('42.8 mW')
    expect(page.text()).toContain('22.00 Ω')
    await clickPreset(page, 'save')
    await clickPreset(page, 'restore')
    await flushPromises()
    expect(page.find('[data-testid="bound-part-rs"]').exists()).toBe(false)
    expect(page.text()).not.toContain('实选元件验算')
  })

  it('反例：RC Snubber 点击 Rs 去选型匹配时严禁映射额定功率字段', async () => {
    const rc = setup(RcSnubberCalculator)
    await rc.get('[data-testid="snubber-link-rs"]').trigger('click')
    await flushPromises()
    const handoff = getActiveCalculatorLinkage()
    expect(handoff?.category).toBe('resistor')
    expect(handoff?.formFields.resistance).toBe('16Ω')
    expect(handoff?.formFields.power).toBeUndefined()
  })

  it('快速纹波未完成的输入在切换设计模式后仍不可发布', async () => {
    routeState.query = { mode: 'ripple' }
    const page = setup(BuckCalculator)
    const voltage = () => page.get<HTMLInputElement>('[data-field="vin"] input')
    await voltage().setValue('')
    expect(page.find('[data-testid="ripple-link-l"]').exists()).toBe(false)
    await page.get('[data-testid="converter-back-design"]').trigger('click')
    await page.get('[data-testid="converter-open-ripple"]').trigger('click')
    expect(voltage().element.value).toBe('')
    expect(page.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
    expect(page.find('[data-testid="ripple-link-l"]').exists()).toBe(false)
    await voltage().setValue('15')
    expect(page.find('[data-testid="ripple-link-l"]').exists()).toBe(true)
  })

  it.each(['cancelled', 'rejected'])(
    '跨拓扑预设导航失败后不在下次进入时覆盖草稿 (%s)',
    async (failure) => {
      const boost = setup(RippleEstimator, { topology: 'boost' })
      await boost.get('[data-field="numCaps"] input').setValue('3')
      await clickPreset(boost, 'save')
      expect(
        JSON.parse(localStorage.getItem('calc-preset:Tool_ripple-estimator')!).values.numCaps
      ).toBe(3)
      boost.unmount()
      clearCalculatorSessionDraft()
      const { createRouter, createMemoryHistory } =
        await vi.importActual<typeof import('vue-router')>('vue-router')
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/tools/circuit-calc/buck', component: BuckCalculator },
          { path: '/tools/circuit-calc/boost', component: BoostCalculator }
        ]
      })
      await router.push('/tools/circuit-calc/buck?mode=ripple')
      const push = vi.spyOn(router, 'push')
      const onError = vi.fn()
      router.onError(onError)
      router.beforeEach(() => {
        if (failure === 'rejected') throw new Error('navigation failed')
        return false
      })
      const buck = mount(RippleEstimator, {
        global: { plugins: [ElementPlus, router] }
      })
      mounted.push(buck)
      vi.spyOn(ElMessageBox, 'confirm').mockResolvedValueOnce('confirm' as never)
      await clickPreset(buck, 'restore')
      await flushPromises()
      expect(push).toHaveBeenCalledWith('/tools/circuit-calc/boost?mode=ripple')
      expect(onError).toHaveBeenCalledTimes(failure === 'rejected' ? 1 : 0)
      expect(buck.get<HTMLInputElement>('[data-field="numCaps"] input').element.value).toBe('1')
      const later = setup(RippleEstimator, { topology: 'boost' })
      await flushPromises()
      expect(later.get<HTMLInputElement>('[data-field="numCaps"] input').element.value).toBe('1')
    }
  )

  it('Boost 快速纹波模式感知双向联动、预设命名空间隔离、四态草稿隔离与非法 mode 回退', async () => {
    // 1. 未知/重复/非法 mode 安全回退至设计计算
    routeState.name = 'Tool_buck-calculator'
    routeState.path = '/tools/circuit-calc/buck'
    routeState.query = { mode: ['ripple', 'ripple'] }
    const buckFallback = setup(BuckCalculator)
    expect(buckFallback.find('[data-testid="converter-design-panel"]').exists()).toBe(true)
    expect(buckFallback.find('[data-testid="ripple-workbench-buck"]').exists()).toBe(false)
    expect(buckFallback.find('[data-testid="converter-mode-switch"]').exists()).toBe(false)

    // 2. Buck 设计与 Buck 快速纹波四态草稿互不串扰；保存设计预设后切至 Boost 快速纹波保存纹波预设，设计预设零变化
    await buckFallback.get<HTMLInputElement>('input[data-field="vin"]').setValue('19')
    await clickPreset(buckFallback, 'save')
    const buckDesignPreset = localStorage.getItem('calc-preset:Tool_buck-calculator')
    expect(buckDesignPreset).toBeTruthy()
    await buckFallback.get('[data-testid="converter-open-ripple"]').trigger('click')
    await nextTick()
    expect(buckFallback.find('[data-testid="ripple-workbench-buck"]').exists()).toBe(true)
    expect(buckFallback.get('[data-testid="converter-back-design"]').text()).toContain(
      '返回 Buck 设计计算'
    )
    await buckFallback.get<HTMLInputElement>('[data-field="vin"] input').setValue('15')
    await buckFallback.get('[data-testid="converter-back-design"]').trigger('click')
    await nextTick()
    expect(buckFallback.get<HTMLInputElement>('input[data-field="vin"]').element.value).toBe('19')
    await buckFallback.get('[data-testid="converter-open-ripple"]').trigger('click')
    await nextTick()
    expect(buckFallback.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('15')
    buckFallback.unmount()

    // 3. Boost 快速纹波：并联数量 2 + ESR=0 实时生效、保存预设零破坏设计预设、电容带回精准回到 Boost 快速纹波
    routeState.name = 'Tool_boost-calculator'
    routeState.path = '/tools/circuit-calc/boost'
    routeState.query = { mode: 'ripple' }
    const boostRipple1 = setup(BoostCalculator)
    expect(boostRipple1.find('[data-testid="ripple-workbench-boost"]').exists()).toBe(true)
    await boostRipple1.get<HTMLInputElement>('[data-field="numCaps"] input').setValue('2')
    await boostRipple1.get<HTMLInputElement>('[data-field="esr"] input').setValue('0')
    await nextTick()
    expect(boostRipple1.get('[data-testid="ripple-effective-summary"]').text()).toContain('94uF')
    expect(boostRipple1.get('[data-testid="ripple-effective-summary"]').text()).toContain('0 Ω')

    await clickPreset(boostRipple1, 'save')
    expect(localStorage.getItem('calc-preset:Tool_buck-calculator')).toBe(buckDesignPreset)
    expect(localStorage.getItem('calc-preset:Tool_boost-calculator')).toBeNull()
    const savedRipple = JSON.parse(localStorage.getItem('calc-preset:Tool_ripple-estimator')!)
    expect(savedRipple.values.topology).toBe('boost')
    expect(savedRipple.values.numCaps).toBe(2)

    await boostRipple1.get('[data-testid="ripple-link-cout"]').trigger('click')
    await flushPromises()
    const session = getActiveCalculatorLinkage()
    expect(session?.calculatorId).toBe('ripple-estimator')
    expect(session?.sourceTopology).toBe('boost')
    expect(session?.sourceSubmode).toBe('ripple')
    expect(session?.calculatorRoute).toBe('/tools/circuit-calc/boost?mode=ripple')

    boostRipple1.unmount()
    await commitCandidateBackToCalculator({
      fact: {
        source: 'rule-generated',
        evidence: {},
        entry: {
          partNumber: 'MLCC_BOOST_100U',
          manufacturer: 'Murata',
          category: 'mlcc',
          specs: { capacitance: '100uF', voltage: '25V', esr: '8mΩ' },
          keywords: []
        }
      }
    } as unknown as BusinessDecision)

    // 先挂 Buck 快速纹波和 Boost 设计计算：绝不误消费 Boost 快速纹波载荷
    routeState.name = 'Tool_buck-calculator'
    routeState.path = '/tools/circuit-calc/buck'
    routeState.query = { mode: 'ripple' }
    const wrongBuckRipple = setup(BuckCalculator)
    await nextTick()
    expect(wrongBuckRipple.find('[data-testid="bound-part-cout"]').exists()).toBe(false)
    wrongBuckRipple.unmount()

    routeState.name = 'Tool_boost-calculator'
    routeState.path = '/tools/circuit-calc/boost'
    routeState.query = {}
    const wrongBoostDesign = setup(BoostCalculator)
    await nextTick()
    expect(wrongBoostDesign.find('[data-testid="bound-part-cout"]').exists()).toBe(false)
    wrongBoostDesign.unmount()

    // 正确挂载 Boost 快速纹波：精准恢复工况（numCaps=2）并局部回填 Cout=100uF、ESR=0.008Ω
    routeState.query = { mode: 'ripple' }
    const boostRipple2 = setup(BoostCalculator)
    await nextTick()
    expect(boostRipple2.get('[data-testid="bound-part-mpn-cout"]').text()).toBe('MLCC_BOOST_100U')
    expect(boostRipple2.get<HTMLInputElement>('[data-field="numCaps"] input').element.value).toBe(
      '2'
    )
    expect(boostRipple2.get<HTMLInputElement>('[data-field="cout"] input').element.value).toBe(
      '100'
    )
    expect(boostRipple2.get<HTMLInputElement>('[data-field="esr"] input').element.value).toBe(
      '0.008'
    )
    boostRipple2.unmount()

    // 4. 跨拓扑恢复旧纹波预设确认：取消保留当前输入，确认则切换至 Boost 快速纹波并原子恢复
    routeState.name = 'Tool_buck-calculator'
    routeState.path = '/tools/circuit-calc/buck'
    routeState.query = { mode: 'ripple' }
    const buckForCross = setup(BuckCalculator)
    await buckForCross.get<HTMLInputElement>('[data-field="vin"] input').setValue('16')
    await nextTick()

    const confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce('cancel')
    await clickPreset(buckForCross, 'restore')
    await flushPromises()
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(buckForCross.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('16')

    confirmSpy.mockResolvedValueOnce('confirm' as never)
    await clickPreset(buckForCross, 'restore')
    await flushPromises()
    buckForCross.unmount()

    // 切换至 Boost 快速纹波后原子消费并恢复 Boost 旧纹波预设（numCaps=2, esr=0）
    routeState.name = 'Tool_boost-calculator'
    routeState.path = '/tools/circuit-calc/boost'
    routeState.query = { mode: 'ripple' }
    const boostRestored = setup(BoostCalculator)
    await flushPromises()
    expect(boostRestored.get<HTMLInputElement>('[data-field="numCaps"] input').element.value).toBe(
      '2'
    )
    expect(boostRestored.get<HTMLInputElement>('[data-field="esr"] input').element.value).toBe('0')
    expect(boostRestored.get('[data-testid="ripple-effective-summary"]').text()).toContain('94uF')
  })

  it('反例：非联动常态选型页不渲染「带回计算器验算」按钮，仅联动态显示并可触发', async () => {
    const decision = makePartialInductorDecision()
    const run = {
      rowId: 'r1',
      view: {
        id: 'run-1',
        inputEvidence: {},
        request: null,
        blocked: false,
        complete: true,
        totalCount: 1,
        availableCount: 1,
        opaqueCount: 0,
        evaluatedCount: 1,
        diagnostics: [],
        ruleEvidence: []
      },
      rows: [
        {
          decision,
          checked: false,
          recommendation: { revision: 0, allowed: true, key: null, reason: '' }
        }
      ],
      offset: 0,
      totalCount: 1,
      hasMore: false,
      hasPrevious: false,
      groupView: {
        resetKey: 'run-1',
        pageByGroup: { exact: 0, compatible: 0, reference: 0, 'preference-excluded': 0, example: 0 },
        expanded: new Set(['exact'])
      },
      manualChecks: new Map(),
      pageRevision: 0
    }
    const baseProps = {
      category: 'inductor',
      form: {
        resistance: '',
        power: '',
        inductance: '15uH',
        dcr: '',
        current: '',
        capacitance: '',
        voltage: '',
        dielectric: '',
        pkg: '',
        tolerance: '',
        series: ''
      },
      run,
      submitted: '15uH'
    }

    const normal = setup(CategorySelectionPanel, { ...baseProps, allowBringBack: false })
    await flushPromises()
    expect(normal.find('[data-testid="candidate-bring-back"]').exists()).toBe(false)

    const linked = setup(CategorySelectionPanel, { ...baseProps, allowBringBack: true })
    await flushPromises()
    const bringBtn = linked.get('[data-testid="candidate-bring-back"]')
    expect(bringBtn.text()).toBe('带回计算器验算')
    await bringBtn.trigger('click')
    expect(linked.emitted('bring-back')).toHaveLength(1)
  })

  it('LDO 外围槽位布局按固定双列 / 可调 2×2 对齐，并统一槽位与集中操作区「去选型」文案与无障碍名', async () => {
    const ldo = setup(LdoCalculator)
    expect(ldo.get('[data-testid="ldo-layer-conditions"]').text()).not.toContain(
      '输入/输出与环境条件'
    )
    expect(ldo.get('[data-testid="ldo-slots-grid"]').attributes('data-layout')).toBe('two-by-two')
    expect(ldo.get('[data-testid="ldo-link-cin"]').text()).toBe('去选型')
    expect(ldo.get('[data-testid="ldo-link-cin"]').attributes('aria-label')).toBe(
      '输入电容 Cin 去选型'
    )
    await ldo.get('[data-testid="ldo-mode-fixed"]').trigger('click')
    expect(ldo.get('[data-testid="ldo-slots-grid"]').attributes('data-layout')).toBe('two-column')

    const buck = setup(BuckCalculator)
    const quickL = buck.get('[data-testid="converter-quick-link-l"]')
    expect(quickL.text()).toBe('电感 L · 去选型')
    expect(quickL.attributes('aria-label')).toBe('电感 L 去选型')
    await buck.get('[data-part="l"]').trigger('click')
    expect(buck.get('[data-testid="converter-link-l"]').text()).toBe('去选型')
    expect(buck.get('[data-testid="converter-link-l"]').attributes('aria-label')).toBe(
      '电感 L 去选型'
    )

    const lc = setup(LcFilterCalculator)
    expect(lc.get('.lc-linkage .lc-linkage-title').text()).toBe('外围元件联动选型')

    const classD = setup(ClassDFilterDesigner)
    const cbtlBtn = classD.get('[data-testid="classd-link-cbtl"]')
    expect(cbtlBtn.text()).toBe('电容 C_BTL · 去选型')
    expect(cbtlBtn.attributes('aria-label')).toBe('电容 C_BTL 去选型')
  })

  it('电阻网络统一页头预设菜单、高阻 100kΩ/1MΩ 展示 µA/µW、降额提示与完整复制', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })
    const rn = setup(ResistorNetworkCalculator)
    // 页面摘要去重：不重复渲染「电阻功耗与耐压参考」分组，且删除页底独立预设卡片与内部自述腔提示
    expect(rn.text()).toContain('分压网络结果')
    expect(rn.text()).not.toContain('电阻功耗与耐压参考')
    expect(rn.text()).not.toContain('摘要已省略')
    expect(rn.find('.result-group-head [data-testid="rn-copy-summary"]').exists()).toBe(true)
    expect(rn.find('[data-testid="rn-preset-bar"]').exists()).toBe(false)
    expect(rn.find('[data-testid="calc-preset-menu-trigger"]').exists()).toBe(true)
    expect(rn.get('[data-testid="rn-derating-hint"]').text()).toContain('仅影响')
    expect(rn.find('details').exists()).toBe(false)

    // 槽位按钮文案统一为「去选型」
    expect(rn.get('[data-testid="rn-link-r1"]').text()).toBe('去选型')
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('aria-label')).toBe('上端电阻 R1 去选型')

    // 高阻低功耗分压（R2 = 100 kΩ -> R1 = 261 kΩ；R2 = 1 MΩ -> R1 = 2.61 MΩ）正常展示 µA / µW 且去选型可用
    await rn.get<HTMLInputElement>('input[data-field="r2"]').setValue('100')
    await nextTick()
    expect(rn.find('[data-testid="calculator-validity-error"]').exists()).toBe(false)
    expect(rn.text()).toContain('33.24 µA')
    expect(rn.text()).toContain('398.89 µW')
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('disabled')).toBeUndefined()

    await rn.get<HTMLSelectElement>('select[aria-label="R2 单位"]').setValue('1000000')
    await rn.get<HTMLInputElement>('input[data-field="r2"]').setValue('1')
    await nextTick()
    expect(rn.find('[data-testid="calculator-validity-error"]').exists()).toBe(false)
    expect(rn.text()).toContain('3.32 µA')
    expect(rn.text()).toContain('39.89 µW')
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('disabled')).toBeUndefined()

    // 极端零/非法输入仍触发保护
    await rn.get<HTMLInputElement>('input[data-field="r2"]').setValue('0')
    await nextTick()
    expect(rn.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
    expect(rn.get('[data-testid="rn-link-r1"]').attributes('disabled')).toBeDefined()

    // 切回限流模式：调大降额系数跨越 31.25 mW 时建议功率档从 1/32W 升至 1/16W
    await rn.get('[data-testid="rn-mode-limit"]').trigger('click')
    await rn.get<HTMLInputElement>('input[data-field="derating"]').setValue('1')
    await nextTick()
    expect(rn.get('[data-testid="rn-slot-rLimit"]').text()).toContain('1/32W')
    await rn.get<HTMLInputElement>('input[data-field="derating"]').setValue('2')
    await nextTick()
    expect(rn.get('[data-testid="rn-slot-rLimit"]').text()).toContain('1/16W')

    // 复制完整结果仍包含各电阻跨压、功耗与建议功率档
    await rn.get('[data-testid="rn-mode-divider"]').trigger('click')
    await clickPreset(rn, 'reset')
    await rn.get('[data-testid="rn-copy-summary"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = String(writeText.mock.calls[0][0])
    expect(copied).toContain('电阻功耗与耐压参考')
    expect(copied).toContain('上端电阻 R1')
    expect(copied).toContain('下端电阻 R2')
    expect(copied).toContain('跨压')
    expect(copied).toContain('功耗')
  })

  it('同会话草稿保留：跨计算器往返保留纯内存草稿、互不串扰，且反向带回补丁优先级高于内存草稿', async () => {
    // 1. Buck 修改 Vin=24V，切去 LDO 修改 Vin=9V，再分别重新挂载，互不丢失且不串扰
    const buck1 = setup(BuckCalculator)
    await buck1.get<HTMLInputElement>('input[data-field="vin"]').setValue('24')
    buck1.unmount()

    const ldo1 = setup(LdoCalculator)
    await ldo1.get<HTMLInputElement>('input[data-field="vin"]').setValue('9')
    ldo1.unmount()

    const buck2 = setup(BuckCalculator)
    expect(buck2.get<HTMLInputElement>('input[data-field="vin"]').element.value).toBe('24')

    // 2. 反向带回补丁优先于内存草稿（不落盘到 localStorage）
    await buck2.get('[data-testid="converter-quick-link-l"]').trigger('click')
    await flushPromises()
    buck2.unmount()
    expect(Object.keys(localStorage).filter((k) => k.startsWith('calc-preset:'))).toHaveLength(0)

    await commitCandidateBackToCalculator(makePartialInductorDecision())
    const buck3 = setup(BuckCalculator)
    await nextTick()
    expect(buck3.get<HTMLInputElement>('input[data-field="vin"]').element.value).toBe('24')
    expect(buck3.get('[data-reading="l"]').text()).toBe('L 15 μH')
    expect(buck3.get('[data-testid="bound-part-mpn-l"]').text()).toBe('SWPA5040S150MT')
    buck3.unmount()

    const ldo2 = setup(LdoCalculator)
    expect(ldo2.get<HTMLInputElement>('input[data-field="vin"]').element.value).toBe('9')
  })
})

describe('raw calculator session restoration', () => {
  it.each([
    [
      'Buck design',
      BuckCalculator,
      {},
      'input[data-field="vin"]',
      '[data-testid="converter-validity-error"]'
    ],
    [
      'Boost design',
      BoostCalculator,
      {},
      'input[data-field="vinMin"]',
      '[data-testid="converter-validity-error"]'
    ],
    [
      'Buck ripple',
      RippleEstimator,
      { topology: 'buck' },
      '[data-field="vin"] input',
      '[data-testid="calculator-validity-error"]'
    ],
    [
      'Boost ripple',
      RippleEstimator,
      { topology: 'boost' },
      '[data-field="vin"] input',
      '[data-testid="calculator-validity-error"]'
    ],
    [
      'LC',
      LcFilterCalculator,
      {},
      '[data-field="l"] input',
      '[data-testid="calculator-validity-error"]'
    ],
    [
      'RC',
      RcSnubberCalculator,
      {},
      '[data-field="fr"] input',
      '[data-testid="calculator-validity-error"]'
    ],
    [
      'LDO',
      LdoCalculator,
      {},
      'input[data-field="iout"]',
      '[data-testid="calculator-validity-error"]'
    ],
    [
      'resistor network',
      ResistorNetworkCalculator,
      {},
      'input[data-field="vin"]',
      '[data-testid="calculator-validity-error"]'
    ],
    ['Class D', ClassDFilterDesigner, {}, 'input[aria-label="设计负载"]', '[role="alert"].error']
  ] as const)(
    'preserves the raw unfinished draft after remount and loses it only on session reset (%s)',
    async (_name, component, props, selector, error) => {
      const first = setup(component, props)
      const original = first.get<HTMLInputElement>(selector).element.value
      await first.get<HTMLInputElement>(selector).setValue('1e')
      await flushPromises()
      expect(first.find(error).exists()).toBe(true)
      first.unmount()
      const reopened = setup(component, props)
      await flushPromises()
      expect(reopened.get<HTMLInputElement>(selector).element.value).toBe('1e')
      expect(reopened.find(error).exists()).toBe(true)
      expect(Object.keys(localStorage).filter((k) => k.startsWith('calc-preset:'))).toEqual([])
      reopened.unmount()
      clearCalculatorSessionDraft()
      const fresh = setup(component, props)
      await flushPromises()
      expect(fresh.get<HTMLInputElement>(selector).element.value).toBe(original)
      expect(fresh.find(error).exists()).toBe(false)
    }
  )

  it.each([
    ['LC', LcFilterCalculator, {}, 'c', '0.1000', 'lc-link-l'],
    ['RC', RcSnubberCalculator, {}, 'fr', '50.00', 'snubber-link-rs'],
    ['Buck ripple', RippleEstimator, { topology: 'buck' }, 'vin', '19.00', 'ripple-link-l'],
    ['Boost ripple', RippleEstimator, { topology: 'boost' }, 'vin', '5.00', 'ripple-link-l']
  ] as const)(
    'keeps untouched numeric spelling on a real single-slot round trip (%s)',
    async (name, component, props, key, raw, button) => {
      const before = setup(component, props)
      await before.get<HTMLInputElement>(`[data-field="${key}"] input`).setValue(raw)
      await flushPromises()
      await before.get(`[data-testid="${button}"]`).trigger('click')
      await flushPromises()
      expect(getActiveCalculatorLinkage()).not.toBeNull()
      before.unmount()
      const decision =
        name === 'RC'
          ? ({
              fact: {
                source: 'rule-generated',
                evidence: {},
                entry: {
                  partNumber: 'R-22',
                  manufacturer: 'Test',
                  category: 'resistor',
                  specs: { resistance: '22Ω' },
                  keywords: []
                }
              }
            } as unknown as BusinessDecision)
          : makePartialInductorDecision()
      await commitCandidateBackToCalculator(decision)
      const restored = setup(component, props)
      await flushPromises()
      expect(restored.get<HTMLInputElement>(`[data-field="${key}"] input`).element.value).toBe(raw)
      if (name === 'RC')
        expect(restored.get('[data-testid="bound-part-rs"]').text()).toContain('R-22')
      else expect(restored.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('15')
      restored.unmount()
      const once = setup(component, props)
      await flushPromises()
      expect(once.get<HTMLInputElement>(`[data-field="${key}"] input`).element.value).toBe(raw)
    }
  )
  it('retains an inactive unfinished LC input when returning only the capacitor slot', async () => {
    const before = setup(LcFilterCalculator)
    await before.get<HTMLInputElement>('[data-field="l"] input').setValue('1e')
    before
      .get('[data-field="mode"]')
      .findComponent({ name: 'ElSelect' })
      .vm.$emit('change', 'calc-l')
    await flushPromises()
    expect(before.find('[data-field="l"] input').exists()).toBe(false)
    await before.get('[data-testid="lc-link-c"]').trigger('click')
    expect(getActiveCalculatorLinkage()?.slotKey).toBe('c')
    before.unmount()
    await commitCandidateBackToCalculator({
      fact: {
        source: 'rule-generated',
        evidence: {},
        entry: {
          partNumber: 'C-200',
          manufacturer: 'Test',
          category: 'mlcc',
          specs: { capacitance: '200nF' },
          keywords: []
        }
      }
    } as unknown as BusinessDecision)
    const restored = setup(LcFilterCalculator)
    await flushPromises()
    expect(restored.get<HTMLInputElement>('[data-field="c"] input').element.value).toBe('200')
    restored
      .get('[data-field="mode"]')
      .findComponent({ name: 'ElSelect' })
      .vm.$emit('change', 'calc-fc')
    await flushPromises()
    expect(restored.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('1e')
    expect(restored.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
  })
})

function draftReturnDecision(
  category: 'resistor' | 'mlcc' | 'inductor',
  capacitance = '22uF'
): BusinessDecision {
  if (category === 'inductor') return makePartialInductorDecision()
  return {
    fact: {
      source: 'rule-generated',
      evidence: {},
      entry: {
        partNumber: category === 'mlcc' ? 'CAP-SYNTHETIC' : 'RES-SYNTHETIC',
        manufacturer: 'Test',
        category,
        specs:
          category === 'mlcc'
            ? { capacitance, voltage: '50V' }
            : { resistance: '10kΩ', tolerance: '±1%' },
        keywords: []
      }
    }
  } as unknown as BusinessDecision
}
describe('slot-local binding restoration', () => {
  it.each([
    [
      'Buck',
      BuckCalculator,
      {},
      'converter-quick-link-l',
      'l',
      'inductor',
      'input[data-field="l"]',
      '16.00',
      'converter-quick-link-cout',
      'mlcc',
      '22uF'
    ],
    [
      'Boost',
      BoostCalculator,
      {},
      'converter-quick-link-l',
      'l',
      'inductor',
      'input[data-field="l"]',
      '16.00',
      'converter-quick-link-cout',
      'mlcc',
      '22uF'
    ],
    [
      'Buck ripple',
      RippleEstimator,
      { topology: 'buck' },
      'ripple-link-l',
      'l',
      'inductor',
      '[data-field="l"] input',
      '16.00',
      'ripple-link-cout',
      'mlcc',
      '22uF'
    ],
    [
      'Boost ripple',
      RippleEstimator,
      { topology: 'boost' },
      'ripple-link-l',
      'l',
      'inductor',
      '[data-field="l"] input',
      '16.00',
      'ripple-link-cout',
      'mlcc',
      '22uF'
    ],
    [
      'LC',
      LcFilterCalculator,
      {},
      'lc-link-l',
      'l',
      'inductor',
      '[data-field="l"] input',
      '16.00',
      'lc-link-c',
      'mlcc',
      '0.1uF'
    ],
    [
      'RC',
      RcSnubberCalculator,
      {},
      'snubber-link-rs',
      'rs',
      'resistor',
      '[data-field="fr"] input',
      '60.00',
      'snubber-link-cs',
      'mlcc',
      '330pF'
    ],
    [
      'LDO',
      LdoCalculator,
      {},
      'ldo-link-cin',
      'cin',
      'mlcc',
      'input[data-field="cin"]',
      '16.00',
      'ldo-link-cout',
      'mlcc',
      '22uF'
    ],
    [
      'resistor network',
      ResistorNetworkCalculator,
      {},
      'rn-link-r1',
      'r1',
      'resistor',
      'input[data-field="r1"]',
      '16.00',
      'rn-link-r2',
      'resistor',
      ''
    ],
    [
      'Class D',
      ClassDFilterDesigner,
      {},
      'classd-link-l',
      'l',
      'inductor',
      'input[aria-label="实际电感"]',
      '16.00',
      'classd-link-cbtl',
      'mlcc',
      '0.1uF'
    ]
  ] as const)(
    'preserves an unrelated decoupling note on a second real handoff (%s)',
    async (
      _name,
      tool,
      props,
      first,
      slot,
      category,
      field,
      value,
      second,
      nextCategory,
      capacitance
    ) => {
      let page = setup(tool, props)
      await page.get(`[data-testid="${first}"]`).trigger('click')
      await flushPromises()
      expect(getActiveCalculatorLinkage()?.slotKey).toBe(slot)
      page.unmount()
      await commitCandidateBackToCalculator(draftReturnDecision(category))
      page = setup(tool, props)
      await flushPromises()
      expect(page.find(`[data-testid="bound-part-mpn-${slot}"]`).exists()).toBe(true)
      await page.get<HTMLInputElement>(field).setValue(value)
      await flushPromises()
      const note = page.get(`[data-testid="bound-part-decoupled-${slot}"]`).text()
      expect(note).not.toBe('')
      await page.get(`[data-testid="${second}"]`).trigger('click')
      await flushPromises()
      const returnedSlot = getActiveCalculatorLinkage()?.slotKey
      expect(returnedSlot).toBeTruthy()
      expect(returnedSlot).not.toBe(slot)
      page.unmount()
      await commitCandidateBackToCalculator(draftReturnDecision(nextCategory, capacitance))
      page = setup(tool, props)
      await flushPromises()
      expect(page.find(`[data-testid="bound-part-mpn-${returnedSlot}"]`).exists()).toBe(true)
      if (_name === 'Buck' || _name === 'Boost')
        await page.get(`[data-part="${slot}"]`).trigger('click')
      expect(page.get(`[data-testid="bound-part-decoupled-${slot}"]`).text()).toBe(note)
      expect(page.get<HTMLInputElement>(field).element.value).toBe(value)
    }
  )

  it('consumes a matching return only once when kept-alive ripple is reactivated', async () => {
    routeState.query = { mode: 'ripple' }
    const page = setup(BuckCalculator)
    await page.get<HTMLInputElement>('[data-field="vin"] input').setValue('19.00')
    await page.get('[data-testid="ripple-link-l"]').trigger('click')
    await flushPromises()
    await page.get('[data-testid="converter-back-design"]').trigger('click')
    await flushPromises()
    await commitCandidateBackToCalculator(makePartialInductorDecision())
    await page.get('[data-testid="converter-open-ripple"]').trigger('click')
    await flushPromises()
    expect(page.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('15')
    expect(page.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('19.00')
    await page.get<HTMLInputElement>('[data-field="l"] input').setValue('17.00')
    await page.get('[data-testid="converter-back-design"]').trigger('click')
    await page.get('[data-testid="converter-open-ripple"]').trigger('click')
    await flushPromises()
    expect(page.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('17.00')
    expect(page.find('[data-testid="bound-part-decoupled-l"]').exists()).toBe(true)
  })
})

it('isolates a live topology prop switch and preserves both original numeric drafts', async () => {
  const page = mount(RippleEstimator, {
    attachTo: document.body,
    props: { topology: 'buck' },
    global: { plugins: [ElementPlus] }
  })
  mounted.push(page)
  await page.get<HTMLInputElement>('[data-field="vin"] input').setValue('1e')
  await page.setProps({ topology: 'boost' })
  await flushPromises()
  expect(page.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('5')
  await page.get<HTMLInputElement>('[data-field="vin"] input').setValue('6.00')
  await page.setProps({ topology: 'buck' })
  await flushPromises()
  expect(page.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('1e')
  expect(page.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
  await page.setProps({ topology: 'boost' })
  await flushPromises()
  expect(page.get<HTMLInputElement>('[data-field="vin"] input').element.value).toBe('6.00')
  expect(page.find('[data-testid="calculator-validity-error"]').exists()).toBe(false)
})

it('an explicit staged ripple preset supersedes the matching prior snapshot and selection return exactly once', async () => {
  const before = setup(RippleEstimator, { topology: 'boost' })
  await before.get('[data-testid="ripple-link-l"]').trigger('click')
  await flushPromises()
  before.unmount()
  await commitCandidateBackToCalculator(makePartialInductorDecision())
  const preset = defaultRippleDraftForTopology('boost')
  preset.values.numCaps = 3
  preset.values.l = 22
  stageCrossTopologyRipplePreset('boost', preset)
  const restored = setup(RippleEstimator, { topology: 'boost' })
  await flushPromises()
  expect(restored.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('22')
  expect(restored.get<HTMLInputElement>('[data-field="numCaps"] input').element.value).toBe('3')
  expect(restored.find('[data-testid="bound-part-mpn-l"]').exists()).toBe(false)
  restored.unmount()
  const again = setup(RippleEstimator, { topology: 'boost' })
  await flushPromises()
  expect(again.get<HTMLInputElement>('[data-field="l"] input').element.value).toBe('22')
  expect(again.find('[data-testid="bound-part-mpn-l"]').exists()).toBe(false)
})

it('a finite but unrepresentable RC return fails verification without losing raw input or replaying the rejected binding', async () => {
  const warning = vi.spyOn(ElMessage, 'error')
  const before = setup(RcSnubberCalculator)
  await before.get<HTMLInputElement>('[data-field="fr"] input').setValue('50.00')
  await before.get('[data-testid="snubber-link-rs"]').trigger('click')
  await flushPromises()
  before.unmount()
  const { fact } = catalogFactFixture('resistor', 0, {
    overrides: {
      mpn: 'R-EXTREME',
      specs: { resistanceOhm: 1e308, tolerancePercent: 1, ratedPowerW: 0.1 }
    }
  })
  const result = await commitCandidateBackToCalculator({ fact } as BusinessDecision)
  expect(result?.patch.resistanceOhm).toBe(1e308)
  const restored = setup(RcSnubberCalculator)
  await flushPromises()
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('未绑定该候选'))
  expect(restored.get<HTMLInputElement>('[data-field="fr"] input').element.value).toBe('50.00')
  expect(restored.find('[data-testid="bound-part-mpn-rs"]').exists()).toBe(false)
  restored.unmount()
  const again = setup(RcSnubberCalculator)
  await flushPromises()
  expect(again.find('[data-testid="bound-part-mpn-rs"]').exists()).toBe(false)
  expect(warning).toHaveBeenCalledTimes(1)
})
