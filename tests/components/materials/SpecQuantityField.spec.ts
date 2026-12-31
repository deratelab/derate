// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import ElementPlus from 'element-plus'
import SpecForm from '@/views/tools/part-number/panels/SpecForm.vue'
import SpecQuantityField from '@/views/tools/part-number/panels/SpecQuantityField.vue'
import {
  chooseSpecUnit,
  preferredSpecUnit,
  projectSpecQuantity,
  type QuantityField
} from '@/views/tools/part-number/panels/spec-form-quantity'
import { INDUCTOR_PACKAGE_OPTIONS } from '@/views/tools/part-number/panels/spec-form-state'
import { validateSpecForm } from '@/views/tools/part-number/panels/spec-form-input'
import { understandBusinessForm } from '@/features/materials/part-number/input-understanding'
import { runMaterialBusiness } from '../../part-number/support/material-business'
import { emptySpecForm } from '@/views/tools/part-number/sessionView'

describe('structured field quantities', () => {
  it.each([
    ['resistance', '0', 'Ω', '0Ω'],
    ['resistance', '10', 'kΩ', '10kΩ'],
    ['resistance', '10mΩ', 'Ω', '10mΩ'],
    ['resistance', '10MΩ', 'Ω', '10MΩ'],
    ['resistance', '4K7', 'Ω', '4.7kΩ'],
    ['capacitance', '10uF', 'nF', '10μF'],
    ['capacitance', '10UF', 'nF', '10μF'],
    ['capacitance', '100NF', 'nF', '100nF'],
    ['capacitance', '100PF', 'nF', '100pF'],
    ['capacitance', '10µF', 'nF', '10μF'],
    ['capacitance', '10mF', 'nF', '10mF'],
    ['capacitance', '10', 'pF', '10pF'],
    ['inductance', '.5', 'μH', '0.5μH'],
    ['inductance', '10UH', 'μH', '10μH'],
    ['inductance', '220NH', 'μH', '220nH'],
    ['voltage', '6.3', 'V', '6.3V'],
    ['voltage', '1 kVDC', 'V', '1kV'],
    ['current', '500', 'mA', '500mA'],
    ['current', '饱和电流 2A', 'A', '饱和电流 2A'],
    ['current', '额定电流: 1.5A', 'A', '额定电流: 1.5A'],
    ['current', '温升电流 1A', 'A', '温升电流 1A'],
    ['power', '1/16W', 'mW', '1/16W'],
    ['power', '125', 'mW', '125mW'],
    ['dcr', '240m', 'Ω', '240mΩ'],
    ['dcr', '240', 'mΩ', '240mΩ']
  ] as const)('%s %s in %s becomes %s', (field, text, unit, value) => {
    expect(projectSpecQuantity(field, text, unit)?.value).toBe(value)
  })
  it.each([
    ['voltage', '500mv'],
    ['voltage', '0'],
    ['voltage', '5V 6V'],
    ['current', '500MA'],
    ['current', '5mA junk'],
    ['capacitance', '10MF'],
    ['power', '1/0W'],
    ['inductance', '-1uH'],
    ['resistance', '-1'],
    ['voltage', '1e300V'],
    ['resistance', '9'.repeat(400)]
  ] as const)('rejects %s %s without guessing', (field, text) => {
    expect(projectSpecQuantity(field, text)).toBeNull()
  })
  it.each([
    ['resistor', 'resistance', '10k', 10000],
    ['resistor', 'resistance', '4K7', 4700],
    ['resistor', 'resistance', '10mΩ', 0.01],
    ['resistor', 'resistance', '10MΩ', 10000000],
    ['resistor', 'resistance', '0Ω', 0],
    ['mlcc', 'capacitance', '100uF', 0.0001],
    ['inductor', 'inductance', '4.7uH', 0.0000047]
  ] as const)(
    'normalizes %s %s %s to engine physical value %s',
    (category, field, value, expected) => {
      const form = { ...emptySpecForm(), [field]: value }
      const checked = validateSpecForm(category, form)
      expect([...checked.fields]).toEqual([])
      expect(understandBusinessForm(checked.input).request?.coreValue).toBeCloseTo(expected, 12)
    }
  )
  it('normalizes DCR and voltage to engine physical values without double scaling', () => {
    const inductor = validateSpecForm('inductor', {
      ...emptySpecForm(),
      inductance: '4.7uH',
      dcr: '85mΩ'
    })
    expect(understandBusinessForm(inductor.input).request?.capability.dcrLimit).toBeCloseTo(0.085)
    const mlcc = validateSpecForm('mlcc', {
      ...emptySpecForm(),
      capacitance: '100nF',
      voltage: '0.5kV'
    })
    expect(understandBusinessForm(mlcc.input).request?.capability.voltage).toBe(500)
  })
  it.each(INDUCTOR_PACKAGE_OPTIONS)(
    'allows existing inductor preset %s into review without guessing its footprint',
    (pkg) => {
      const form = {
        ...emptySpecForm(),
        inductance: '2.2uH',
        dcr: '50mΩ',
        current: '1A',
        tolerance: '±20%',
        pkg
      }
      const validation = validateSpecForm('inductor', form)
      expect([...validation.fields]).toEqual([])
      expect(validation.input.fields.package).toBe(pkg)
      const understood = understandBusinessForm(validation.input)
      expect(understood.request?.package).toBeUndefined()
      expect(understood.requestErrors).toContainEqual({
        code: 'INVALID_FORM_FIELD',
        field: 'package',
        raw: pkg
      })
    }
  )
  it.each(['3225', '1210'])(
    'keeps the legacy %s preset run explicitly blocked by the real engine',
    async (pkg) => {
      const form = {
        ...emptySpecForm(),
        inductance: '2.2uH',
        dcr: '50mΩ',
        current: '1A',
        tolerance: '±20%',
        pkg
      }
      const validation = validateSpecForm('inductor', form)
      expect(validation.fields.size).toBe(0)
      const result = await runMaterialBusiness({ kind: 'form', input: validation.input })
      expect(result.view.blocked).toBe(true)
      expect(result.view.availableCount).toBe(0)
      expect(result.decisions).toEqual([])
      expect(result.view.diagnostics).toContainEqual({
        code: 'INVALID_FORM_FIELD',
        field: 'package',
        raw: pkg
      })
    }
  )
  it.each(['3225 junk', '9999', 'bogus', '3.2×2.5×1mm', 'bad'])(
    'still rejects invalid inductor package %s before submission',
    (pkg) => {
      const form = { ...emptySpecForm(), inductance: '2.2uH', pkg }
      expect(validateSpecForm('inductor', form).fields.has('pkg')).toBe(true)
    }
  )
  it('accepts an explicit two-axis inductor footprint with an actual package constraint', () => {
    const form = { ...emptySpecForm(), inductance: '2.2uH', pkg: '3.2×2.5mm' }
    const validation = validateSpecForm('inductor', form)
    expect(validation.fields.size).toBe(0)
    const understood = understandBusinessForm(validation.input)
    expect(understood.requestErrors).toEqual([])
    expect(understood.request?.package).toBe('3.2×2.5')
  })
  it('scopes preferences to a form and never lets explicit input rewrite them', () => {
    const form = emptySpecForm()
    chooseSpecUnit(form, 'capacitance', 'pF')
    expect(
      projectSpecQuantity('capacitance', '10uF', preferredSpecUnit(form, 'capacitance'))?.unit
    ).toBe('μF')
    expect(preferredSpecUnit(form, 'capacitance')).toBe('pF')
    expect(preferredSpecUnit(emptySpecForm(), 'capacitance')).toBe('nF')
  })
  it('blocks exactly an invalid named field and keeps other fields valid', () => {
    const form = { ...emptySpecForm(), capacitance: '100nF', pkg: '0603', voltage: '500mv' }
    expect([...validateSpecForm('mlcc', form).fields]).toEqual(['voltage'])
    form.voltage = '50V'
    expect(validateSpecForm('mlcc', form).fields.size).toBe(0)
    expect(validateSpecForm('mlcc', emptySpecForm()).missing).toBe(true)
  })
  it('treats valid standalone voltage as missing core rather than malformed voltage', () => {
    const result = validateSpecForm('mlcc', { ...emptySpecForm(), voltage: '50V' })
    expect(result.missing).toBe(true)
    expect(result.fields.size).toBe(0)
  })
  it('keeps invalid custom text in the model of a preset-backed voltage input', async () => {
    const form = reactive(emptySpecForm())
    const wrapper = mount(SpecQuantityField, {
      global: { plugins: [ElementPlus] },
      props: {
        form,
        field: 'voltage',
        label: 'Voltage',
        placeholder: 'voltage',
        presets: ['50V', '75V'],
        onValue: (value: string) => {
          form.voltage = value
        }
      }
    })
    const autocomplete = wrapper.findComponent({ name: 'ElAutocomplete' })
    expect(autocomplete.exists()).toBe(true)
    const offered: { value: string }[] = []
    autocomplete.props('fetchSuggestions')('50', (items: { value: string }[]) => offered.push(...items))
    expect(offered.map((item) => item.value)).toEqual(['50V', '75V'])
    await wrapper.get('input').setValue('500mv')
    await wrapper.get('input').trigger('blur')
    expect(form.voltage).toBe('500mv')
    expect(validateSpecForm('resistor', form).fields.has('voltage')).toBe(true)
    wrapper.unmount()
  })
  it('syncs external reset and re-application of the same value without going visually blank', async () => {
    const form = reactive(emptySpecForm())
    const wrapper = mount(SpecQuantityField, {
      global: { plugins: [ElementPlus] },
      props: {
        form,
        field: 'resistance',
        label: 'Resistance',
        placeholder: 'res',
        onValue: (value: string) => {
          form.resistance = value
        }
      }
    })
    const input = wrapper.get('input')
    const select = wrapper.get('select')
    await input.setValue('10kΩ')
    await input.trigger('blur')
    expect(form.resistance).toBe('10kΩ')
    expect(input.element.value).toBe('10')
    expect(select.element.value).toBe('kΩ')
    // External reset followed by re-applying the exact same value (e.g. quick example / recent)
    form.resistance = ''
    await wrapper.vm.$nextTick()
    expect(input.element.value).toBe('')
    form.resistance = '10kΩ'
    await wrapper.vm.$nextTick()
    expect(input.element.value).toBe('10')
    expect(select.element.value).toBe('kΩ')
    // Switching to another value externally and returning to the prior value
    form.resistance = '4.7kΩ'
    await wrapper.vm.$nextTick()
    expect(input.element.value).toBe('4.7')
    form.resistance = '10kΩ'
    await wrapper.vm.$nextTick()
    expect(input.element.value).toBe('10')
    expect(select.element.value).toBe('kΩ')
    wrapper.unmount()
  })
  it('surfaces field-specific actionable hints and reports invalid non-quantity fields even when core is empty', async () => {
    const missingCoreWithBadPkg = validateSpecForm('inductor', {
      ...emptySpecForm(),
      pkg: '9999'
    })
    expect(missingCoreWithBadPkg.fields.has('pkg')).toBe(true)
    const form = reactive({ ...emptySpecForm(), capacitance: '100nF', voltage: '500mv' })
    const wrapper = mount(SpecForm, {
      global: { plugins: [ElementPlus] },
      props: { category: 'mlcc', form }
    })
    await wrapper.get('button.el-button--primary').trigger('click')
    expect(wrapper.text()).toContain('V')
    expect(wrapper.text()).toContain('kV')
    wrapper.unmount()
  })
  it('restores preferred session unit on whitespace-only clear and emits blur on unit switch', async () => {
    const form = reactive(emptySpecForm())
    const wrapper = mount(SpecQuantityField, {
      global: { plugins: [ElementPlus] },
      props: {
        form,
        field: 'power',
        label: 'Power',
        placeholder: 'power',
        onValue: (value: string) => {
          form.power = value
        }
      }
    })
    const select = wrapper.get('select')
    const input = wrapper.get('input')
    await select.setValue('mW')
    await input.setValue('1/10W')
    await input.trigger('blur')
    expect(select.element.value).toBe('W')
    await input.setValue('   ')
    expect(select.element.value).toBe('mW')
    await input.trigger('blur')
    expect(form.power).toBe('')
    expect(select.element.value).toBe('mW')
    await input.setValue('1/10W')
    await input.trigger('blur')
    const blurCount = wrapper.emitted('blur')?.length ?? 0
    await select.setValue('mW')
    expect((wrapper.emitted('blur')?.length ?? 0)).toBeGreaterThan(blurCount)
    wrapper.unmount()
  })
  it('exposes in-flight spec matching as disabled and accepts the next explicit submit after settlement', async () => {
    const form = reactive({ ...emptySpecForm(), capacitance: '10μF', voltage: '25V', pkg: '0805' })
    const wrapper = mount(SpecForm, {
      global: { plugins: [ElementPlus] },
      props: { category: 'mlcc', form, busy: true }
    })
    const match = wrapper.get('button.el-button--primary')
    expect((match.element as HTMLButtonElement).disabled).toBe(true)
    await match.trigger('click')
    expect(wrapper.emitted('match')).toBeUndefined()
    await wrapper.setProps({ busy: false })
    expect((match.element as HTMLButtonElement).disabled).toBe(false)
    await match.trigger('click')
    expect(wrapper.emitted('match')).toEqual([[]])
    wrapper.unmount()
  })
  it('holds draft while typing, adopts explicit unit only on blur, and returns to preference on clear', async () => {
    const form = reactive(emptySpecForm())
    const wrapper = mount(SpecQuantityField, {
      global: { plugins: [ElementPlus] },
      props: {
        form,
        field: 'capacitance' as QuantityField,
        label: 'Capacitance',
        placeholder: 'cap',
        onValue: (value: string) => {
          form.capacitance = value
        }
      }
    })
    const select = wrapper.get('select')
    const input = wrapper.get('input')
    await select.setValue('pF')
    await input.setValue('10')
    expect(form.capacitance).toBe('10pF')
    await input.setValue('10u')
    expect(input.element.value).toBe('10u')
    await input.setValue('10uF')
    expect(input.element.value).toBe('10uF')
    expect(select.element.value).toBe('pF')
    await input.trigger('blur')
    expect(input.element.value).toBe('10')
    expect(select.element.value).toBe('μF')
    expect(form.capacitance).toBe('10μF')
    await input.setValue('')
    expect(select.element.value).toBe('pF')
    expect(form.capacitance).toBe('')
    wrapper.unmount()
  })
})
