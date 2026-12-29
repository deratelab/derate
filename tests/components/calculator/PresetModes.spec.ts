// @vitest-environment jsdom
import { mount, type VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElMessage } from 'element-plus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LdoCalculator from '@/features/calculator/LdoCalculator.vue'
import ResistorNetworkCalculator from '@/features/calculator/ResistorNetworkCalculator.vue'
import ClassDFilterDesigner from '@/features/calculator/ClassDFilterDesigner.vue'
import BuckCalculator from '@/features/calculator/BuckCalculator.vue'
import RcSnubberCalculator from '@/features/calculator/RcSnubberCalculator.vue'
import CalcResultPanel from '@/features/calculator/CalcResultPanel.vue'
import { clearCalculatorSessionDraft } from '@/features/calculator/calculator-session-draft'
import { clearCalculatorLinkage } from '@/features/materials/calculator-linkage'
import { setLocale } from '@/composables/useLocale'
import { installResizeObserver } from '../../support/dom'

const route = vi.hoisted(() => ({ name: 'preset-mode-test', path: '/test', query: {} }))
vi.mock('vue-router', () => ({ useRoute: () => route }))
installResizeObserver()
const mounted: VueWrapper[] = []
function setup(component: object) {
  const wrapper = mount(component, { attachTo: document.body, global: { plugins: [ElementPlus] } })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  clearCalculatorSessionDraft()
  clearCalculatorLinkage(true)
  setLocale('zh-CN')
  localStorage.clear()
  vi.restoreAllMocks()
})
const field = (w: VueWrapper, key: string) => w.get<HTMLInputElement>(`input[data-field="${key}"]`)
const byLabel = (w: VueWrapper, label: string) =>
  w.get<HTMLInputElement>(`input[aria-label="${label}"]`)
const tab = (w: VueWrapper, name: string) => w.get(`[data-testid="${name}"]`).trigger('click')
async function preset(w: VueWrapper, action: 'save' | 'restore') {
  await tab(w, 'calc-preset-menu-trigger')
  await tab(w, 'calc-preset-' + action)
}
function saved() {
  const key = Object.keys(localStorage).find((k) => k.startsWith('calc-preset:'))!
  const raw = localStorage.getItem(key)!
  return { key, raw, payload: JSON.parse(raw) }
}

describe('active and hidden preset fields', () => {
  it('uses one checked LDO radio, keyboard-wraps modes and preserves the hidden feedback draft', async () => {
    const w = setup(LdoCalculator)
    const fixed = w.get<HTMLButtonElement>('[data-testid="ldo-mode-fixed"]')
    const adjustable = w.get<HTMLButtonElement>('[data-testid="ldo-mode-adjustable"]')
    const assertChecked = (active: typeof fixed, inactive: typeof fixed) => {
      expect(active.attributes('role')).toBe('radio')
      expect(active.attributes('aria-checked')).toBe('true')
      expect(active.element.tabIndex).toBe(0)
      expect(inactive.attributes('aria-checked')).toBe('false')
      expect(inactive.element.tabIndex).toBe(-1)
    }
    expect(w.get('.mode-switch').attributes('role')).toBe('radiogroup')
    await field(w, 'vfb').setValue('1.25')
    adjustable.element.focus()
    assertChecked(adjustable, fixed)
    await adjustable.trigger('keydown', { key: 'ArrowRight' })
    assertChecked(fixed, adjustable)
    expect(document.activeElement).toBe(fixed.element)
    expect(w.find('[data-testid="ldo-vfb-section"]').exists()).toBe(false)
    for (const ignored of [
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { metaKey: true },
      { isComposing: true }
    ]) {
      await fixed.trigger('keydown', { key: 'ArrowRight', ...ignored })
      assertChecked(fixed, adjustable)
      expect(document.activeElement).toBe(fixed.element)
    }
    await fixed.trigger('keydown', { key: 'End' })
    assertChecked(adjustable, fixed)
    expect(document.activeElement).toBe(adjustable.element)
    expect(field(w, 'vfb').element.value).toBe('1.25')
    await adjustable.trigger('keydown', { key: 'Home' })
    assertChecked(fixed, adjustable)
    await fixed.trigger('keydown', { key: 'ArrowUp' })
    assertChecked(adjustable, fixed)
  })

  it('uses one resistor mode radio and preserves separate drafts while wrapping all three modes', async () => {
    const w = setup(ResistorNetworkCalculator)
    const group = w.get('.mode-switch')
    const radios = group.findAll<HTMLButtonElement>('button[role="radio"]')
    expect(radios).toHaveLength(3)
    const checked = (index: number) => {
      expect(radios.map((r) => r.attributes('aria-checked'))).toEqual(
        radios.map((_, i) => String(i === index))
      )
      expect(radios.map((r) => r.element.tabIndex)).toEqual(
        radios.map((_, i) => (i === index ? 0 : -1))
      )
      expect(document.activeElement).toBe(radios[index].element)
    }
    radios[0].element.focus()
    await field(w, 'vin').setValue('9')
    radios[0].element.focus()
    await radios[0].trigger('keydown', { key: 'ArrowLeft' })
    checked(2)
    await field(w, 'vSenseTarget').setValue('123')
    radios[2].element.focus()
    await radios[2].trigger('keydown', { key: 'ArrowDown' })
    checked(0)
    expect(field(w, 'vin').element.value).toBe('9')
    await radios[0].trigger('keydown', { key: 'ArrowRight' })
    checked(1)
    await radios[1].trigger('keydown', { key: 'End' })
    checked(2)
    expect(field(w, 'vSenseTarget').element.value).toBe('123')
    await radios[2].trigger('keydown', { key: 'Home' })
    checked(0)
  })

  it.each(['', '1e-', '0', '-1', '4'])(
    'LDO rejects active Vfb %j, retains hidden draft, restores canonical preset',
    async (invalid) => {
      const w = setup(LdoCalculator)
      const error = vi.spyOn(ElMessage, 'error')
      await preset(w, 'save')
      const original = saved()
      await field(w, 'vfb').setValue(invalid)
      await preset(w, 'save')
      expect(saved().raw).toBe(original.raw)
      expect(error.mock.lastCall?.[0]).toContain('Vfb')
      await tab(w, 'ldo-mode-fixed')
      await field(w, 'vin').setValue('9')
      await preset(w, 'save')
      const fixed = saved().payload.values
      expect(fixed.mode).toBe('fixed')
      expect(fixed.vin).toBe(9)
      expect(fixed.vfb).toBe(0.8)
      await tab(w, 'ldo-mode-adjustable')
      expect(field(w, 'vfb').element.value).toBe(invalid)
      expect(w.get('[data-testid="calculator-validity-error"]').text()).toContain('Vfb')
      await preset(w, 'restore')
      await tab(w, 'ldo-mode-adjustable')
      expect(field(w, 'vfb').element.value).toBe('0.8')
    }
  )

  it('retains a valid hidden LDO value and does not treat thermal warning as failure', async () => {
    const w = setup(LdoCalculator)
    await field(w, 'vfb').setValue('1.25')
    await tab(w, 'ldo-mode-fixed')
    await field(w, 'iout').setValue('2000')
    expect(w.find('[data-testid="ldo-thermal-warning"]').exists()).toBe(true)
    await preset(w, 'save')
    expect(saved().payload.values.vfb).toBe(1.25)
  })

  it.each([
    ['divider', 'voutTarget', '20', 'limit', 3.3],
    ['divider', 'vin', '0', 'sense', 12],
    ['limit', 'vSupply', '-1', 'divider', 5],
    ['limit', 'vForward', '8', 'sense', 2],
    ['limit', 'vForward', '-1', 'sense', 2],
    ['sense', 'vSenseTarget', '0', 'divider', 100],
    ['limit', 'iTarget', '1e-', 'divider', 10],
    ['sense', 'iMax', '-1', 'limit', 2],
    ['sense', 'vSenseTarget', '1e-323', 'limit', 100]
  ] as const)(
    'resistor %s rejects %s=%s and isolates hidden draft in %s',
    async (active, key, invalid, hidden, defaultValue) => {
      const w = setup(ResistorNetworkCalculator)
      const error = vi.spyOn(ElMessage, 'error')
      await tab(w, 'rn-mode-' + active)
      await preset(w, 'save')
      const original = saved()
      await field(w, key).setValue(invalid)
      await preset(w, 'save')
      expect(saved().raw).toBe(original.raw)
      expect(error).toHaveBeenCalled()
      await tab(w, 'rn-mode-' + hidden)
      await preset(w, 'save')
      const restored = saved().payload.values
      expect(restored.mode).toBe(
        hidden === 'divider' ? 'divider' : hidden === 'limit' ? 'current-limit' : 'current-sense'
      )
      expect(restored[key]).toBe(defaultValue)
      await tab(w, 'rn-mode-' + active)
      expect(field(w, key).element.value).toBe(invalid)
      expect(w.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
      await preset(w, 'restore')
      await tab(w, 'rn-mode-' + active)
      expect(Number(field(w, key).element.value)).toBe(defaultValue)
    }
  )

  it('resistor accepts zero load drop and preserves legal hidden operating values', async () => {
    const w = setup(ResistorNetworkCalculator)
    await tab(w, 'rn-mode-limit')
    await field(w, 'vForward').setValue('0')
    await field(w, 'iTarget').setValue('12.3456789')
    await preset(w, 'save')
    expect(saved().payload.values.vForward).toBe(0)
    await tab(w, 'rn-mode-divider')
    await preset(w, 'save')
    expect(saved().payload.values.vForward).toBe(0)
    expect(saved().payload.values.iTarget).toBe(12.3456789)
  })

  it.each([
    ['single', '实际对地电容', 'cg', 'differential', 0.703],
    ['ground', '实际对地电容', 'cg', 'differential', 0.703],
    ['differential', '实际跨线电容', 'cbtl', 'ground', 0.68],
    ['hybrid', '实际对地电容', 'cg', 'differential', 0.703],
    ['hybrid', '实际跨线电容', 'cbtl', 'single', 0.68]
  ] as const)(
    'Class-D %s rejects active %s and preserves it until explicit restore',
    async (active, label, key, hidden, defaultValue) => {
      const w = setup(ClassDFilterDesigner)
      const topology = w.get('select')
      const error = vi.spyOn(ElMessage, 'error')
      await topology.setValue(active)
      await preset(w, 'save')
      const original = saved()
      await byLabel(w, label).setValue('0')
      await preset(w, 'save')
      expect(saved().raw).toBe(original.raw)
      expect(error).toHaveBeenCalled()
      await topology.setValue(hidden)
      await preset(w, 'save')
      expect(saved().payload.values.topology).toBe(hidden)
      expect(saved().payload.values[key]).toBe(defaultValue)
      await topology.setValue(active)
      expect(byLabel(w, label).element.value).toBe('0')
      await preset(w, 'restore')
      await topology.setValue(active)
      expect(Number(byLabel(w, label).element.value)).toBe(defaultValue)
    }
  )

  it.each([
    ['limit', 'vSupply', 'iTarget', '1e308', '1e-250', 'Vsupply'],
    ['sense', 'iMax', 'vSenseTarget', '1e-250', '1e308', 'Imax']
  ] as const)(
    'rejects %s independently unrepresentable derived target and restores a minimally repaired hidden combination',
    async (mode, first, second, rawFirst, rawSecond, label) => {
      const w = setup(ResistorNetworkCalculator)
      const error = vi.spyOn(ElMessage, 'error')
      await tab(w, 'rn-mode-' + mode)
      await preset(w, 'save')
      const old = saved()
      await field(w, first).setValue(rawFirst)
      await field(w, second).setValue(rawSecond)
      expect(w.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
      await preset(w, 'save')
      expect(saved().raw).toBe(old.raw)
      expect(error.mock.lastCall?.[0]).toContain(label)
      await tab(w, 'rn-mode-divider')
      await preset(w, 'save')
      const repaired = saved().payload
      expect(repaired.values.mode).toBe('divider')
      expect(Number(repaired.values[first]) === Number(rawFirst)).not.toBe(
        Number(repaired.values[second]) === Number(rawSecond)
      )
      await tab(w, 'rn-mode-' + mode)
      expect(field(w, first).element.value).toBe(rawFirst)
      expect(field(w, second).element.value).toBe(rawSecond)
      const result = repaired.values
      const ideal =
        mode === 'limit'
          ? (result.vSupply - result.vForward) / (result.iTarget * repaired.unitScales.iTarget)
          : (result.vSenseTarget * repaired.unitScales.vSenseTarget) / result.iMax
      expect(Number.isFinite(ideal) && ideal > 0).toBe(true)
      await preset(w, 'restore')
      await tab(w, 'rn-mode-' + mode)
      expect(Number(field(w, first).element.value)).toBe(result[first])
      expect(Number(field(w, second).element.value)).toBe(result[second])
    }
  )

  it.each([
    ['fixed', 'vin', '1e308', 'iout', '1e308'],
    ['adjustable', 'vin', '1e308', 'iq', '1e308'],
    ['adjustable', 'ta', '-1e308', 'tjMax', '1e308']
  ] as const)(
    'rejects LDO %s independently unrepresentable operating terms',
    async (mode, first, rawFirst, second, rawSecond) => {
      const w = setup(LdoCalculator)
      await tab(w, 'ldo-mode-' + mode)
      await preset(w, 'save')
      const old = saved()
      await field(w, first).setValue(rawFirst)
      await field(w, second).setValue(rawSecond)
      expect(w.find('[data-testid="calculator-validity-error"]').exists()).toBe(true)
      await preset(w, 'save')
      expect(saved().raw).toBe(old.raw)
      expect(field(w, first).element.value).toBe(rawFirst)
      expect(field(w, second).element.value).toBe(rawSecond)
    }
  )

  it('resistor hidden unit falls back only in the saved payload, then explicit restore restores it', async () => {
    const w = setup(ResistorNetworkCalculator)
    await tab(w, 'rn-mode-limit')
    const unit = () => w.get<HTMLSelectElement>('select[aria-label="目标电流单位"]')
    await unit().setValue('1')
    await field(w, 'iTarget').setValue('1e-')
    await tab(w, 'rn-mode-divider')
    await preset(w, 'save')
    expect(saved().payload.values.iTarget).toBe(10)
    expect(saved().payload.unitScales.iTarget).toBe(1e-3)
    await tab(w, 'rn-mode-limit')
    expect(field(w, 'iTarget').element.value).toBe('1e-')
    expect(Number(unit().element.value)).toBe(1)
    await preset(w, 'restore')
    await tab(w, 'rn-mode-limit')
    expect(field(w, 'iTarget').element.value).toBe('10')
    expect(Number(unit().element.value)).toBe(1e-3)
  })

  it('Class-D preserves legal hidden component values and atomically rejects an invalid stored topology', async () => {
    const w = setup(ClassDFilterDesigner)
    await w.get('select').setValue('hybrid')
    await byLabel(w, '实际对地电容').setValue('0.81')
    await byLabel(w, '实际跨线电容').setValue('0.95')
    await w.get('select').setValue('single')
    await preset(w, 'save')
    expect(saved().payload.values.cg).toBe(0.81)
    expect(saved().payload.values.cbtl).toBe(0.95)
    const original = saved()
    const bad = original.payload
    bad.values.topology = 'hybrid'
    bad.values.cbtl = -1
    localStorage.setItem(original.key, JSON.stringify(bad))
    await byLabel(w, '实际对地电容').setValue('0.77')
    await preset(w, 'restore')
    expect(w.get('select').element.value).toBe('single')
    expect(byLabel(w, '实际对地电容').element.value).toBe('0.77')
    expect(localStorage.getItem(original.key)).toBe(JSON.stringify(bad))
    await w.get('select').setValue('hybrid')
    expect(byLabel(w, '实际跨线电容').element.value).toBe('0.95')
  })

  it.each([
    [LdoCalculator, 'vfb', 'ldo-mode-adjustable', -1],
    [ResistorNetworkCalculator, 'voutTarget', 'rn-mode-divider', 20]
  ] as const)(
    'rejects a structurally valid but physically invalid stored preset atomically',
    async (component, key, mode, invalid) => {
      const w = setup(component)
      await tab(w, mode)
      await preset(w, 'save')
      const original = saved()
      const bad = original.payload
      bad.values[key] = invalid
      localStorage.setItem(original.key, JSON.stringify(bad))
      const before = field(w, key).element.value
      await field(w, 'vin').setValue('9')
      await preset(w, 'restore')
      expect(field(w, key).element.value).toBe(before)
      expect(field(w, 'vin').element.value).toBe('9')
      expect(localStorage.getItem(original.key)).toBe(JSON.stringify(bad))
    }
  )
})

describe('native unit selection is an atomic transaction', () => {
  it.each([
    [LdoCalculator, 'iout', '负载电流单位', 1e-3, 1, 123.456789],
    [ResistorNetworkCalculator, 'r1', 'R1 单位', 1e3, 1, 1.23456789],
    [BuckCalculator, 'fsw', '开关频率单位', 1e3, 1, 123.456789]
  ] as const)(
    'rolls back invalid native unit change and preserves exact round-trip quantity (%s %s)',
    async (component, key, label, oldScale, newScale, raw) => {
      const w = setup(component)
      const input = field(w, key)
      const unit = w.get<HTMLSelectElement>(`select[aria-label="${label}"]`)
      expect(Number(unit.element.value)).toBe(oldScale)
      await input.setValue('1e-')
      await unit.setValue(String(newScale))
      expect(input.element.value).toBe('1e-')
      expect(Number(unit.element.value)).toBe(oldScale)
      await input.setValue(String(raw))
      const results = w.findComponent(CalcResultPanel)
      const before = results.exists() ? results.props('groups') : null
      await unit.setValue(String(newScale))
      expect(Number(unit.element.value)).toBe(newScale)
      expect(Number(input.element.value)).toBeCloseTo((raw * oldScale) / newScale, 10)
      await unit.setValue(String(oldScale))
      expect(Number(input.element.value)).toBeCloseTo(raw, 12)
      expect(Number(unit.element.value)).toBe(oldScale)
      if (before) expect(w.findComponent(CalcResultPanel).props('groups')).toEqual(before)
    }
  )

  it('Converter native component-editor unit select rolls back via its actual parent handler', async () => {
    const w = setup(BuckCalculator)
    await w.get('[data-part="l"]').trigger('click')
    const input = field(w, 'l')
    const unit = w.get<HTMLSelectElement>('select[aria-label="工作电感单位"]')
    expect(Number(unit.element.value)).toBe(1e-6)
    await input.setValue('1e-')
    await unit.setValue('0.001')
    expect(input.element.value).toBe('1e-')
    expect(Number(unit.element.value)).toBe(1e-6)
    await input.setValue('15.12345678')
    await unit.setValue('0.001')
    expect(Number(unit.element.value)).toBe(1e-3)
    expect(Number(input.element.value)).toBeCloseTo(0.01512345678, 14)
    await unit.setValue('0.000001')
    expect(Number(input.element.value)).toBeCloseTo(15.12345678, 12)
  })
})

describe('preset status, failure reasons, and retry at the actual calculator menu', () => {
  it.each([
    ['LDO', LdoCalculator, 'input[data-field="iout"]'],
    ['Resistor network', ResistorNetworkCalculator, 'input[data-field="vin"]'],
    ['Class-D', ClassDFilterDesigner, 'input[aria-label="设计负载"]'],
    ['Converter', BuckCalculator, 'input[data-field="vin"]'],
    ['RC', RcSnubberCalculator, '[data-field="fr"] input']
  ] as const)(
    '%s distinguishes empty, corrupt, and unavailable storage without losing the draft or preset',
    async (_, component, selector) => {
      const w = setup(component)
      const input = () => w.get<HTMLInputElement>(selector)
      const status = () => w.get('[data-testid="calc-preset-status"]').text()
      const error = vi.spyOn(ElMessage, 'error')
      const originalInput = input().element.value
      expect(status()).toBe('暂无已保存的预设')
      await tab(w, 'calc-preset-menu-trigger')
      expect(w.get<HTMLButtonElement>('[data-testid="calc-preset-restore"]').element.disabled).toBe(
        true
      )
      await tab(w, 'calc-preset-menu-trigger')

      await preset(w, 'save')
      const original = saved()
      expect(w.find('[data-testid="calc-preset-dot"]').exists()).toBe(true)
      await input().setValue('1e-')
      localStorage.setItem(original.key, '{corrupt')
      await preset(w, 'restore')
      expect(status()).toBe('已保存的预设损坏或不适用于当前工具')
      expect(error.mock.lastCall?.[0]).toBe(
        '恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入'
      )
      expect(input().element.value).toBe('1e-')
      expect(localStorage.getItem(original.key)).toBe('{corrupt')

      localStorage.setItem(original.key, original.raw)
      const getItem = Storage.prototype.getItem
      const blockedRead = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
        this: Storage,
        key
      ) {
        if (key === original.key) throw new Error('read denied')
        return getItem.call(this, key)
      })
      await preset(w, 'restore')
      expect(status()).toBe('无法读取已保存的预设')
      expect(error.mock.lastCall?.[0]).toBe('读取预设失败：read denied')
      expect(input().element.value).toBe('1e-')
      blockedRead.mockRestore()
      expect(localStorage.getItem(original.key)).toBe(original.raw)

      await input().setValue(originalInput)
      const setItem = Storage.prototype.setItem
      const blockedWrite = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value
      ) {
        if (key === original.key) throw new Error('write denied')
        setItem.call(this, key, value)
      })
      await preset(w, 'save')
      expect(error.mock.lastCall?.[0]).toBe('保存预设失败：write denied')
      blockedWrite.mockRestore()
      expect(localStorage.getItem(original.key)).toBe(original.raw)
      await input().setValue('1e-')
      await preset(w, 'restore')
      expect(input().element.value).toBe(originalInput)
      expect(w.find('[data-testid="calc-preset-dot"]').exists()).toBe(true)
      expect(localStorage.getItem(original.key)).toBe(original.raw)
    }
  )
})
