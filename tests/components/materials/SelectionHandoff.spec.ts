// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import {
  clearCalculatorLinkage,
  startCalculatorToSelectionLinkage
} from '@/features/materials/calculator-linkage'
import { emptySpecForm } from '@/views/tools/part-number/sessionView'
import { useSelectionHandoff } from '@/views/tools/part-number/useSelectionHandoff'
import type { SpecFormState } from '@/views/tools/part-number/panels/spec-form-state'
import type { RuleCategory } from '@/domain/part-number'

const mounted: ReturnType<typeof mount>[] = []
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  clearCalculatorLinkage(true)
  vi.restoreAllMocks()
})

function mountHandoff(current: Partial<SpecFormState>) {
  const forms = reactive({
    resistor: emptySpecForm(),
    mlcc: { ...emptySpecForm(), ...current },
    inductor: emptySpecForm()
  })
  const replaceCategoryForm = vi.fn((category: RuleCategory, fields: Partial<SpecFormState>) => {
    Object.assign(forms[category], emptySpecForm(), fields)
  })
  const submitCategoryForm = vi.fn(async () => {})
  const navigate = vi.fn(async () => {})
  const router = createRouter({ history: createMemoryHistory(), routes: [] })
  mounted.push(
    mount(
      defineComponent({
        setup() {
          useSelectionHandoff({
            forms,
            specCategory: ref('mlcc'),
            replaceCategoryForm,
            submitCategoryForm,
            navigate,
            router
          })
          return () => null
        }
      })
    )
  )
  return { forms, replaceCategoryForm, submitCategoryForm, navigate }
}

async function forward(capacitance = '10uF') {
  return startCalculatorToSelectionLinkage({
    calculatorId: 'boost-calculator',
    calculatorName: 'Boost',
    calculatorRoute: '/tools/circuit-calc/boost',
    slotKey: 'cout',
    slotLabel: 'Cout',
    category: 'mlcc',
    formFields: { capacitance },
    expectedReverseFields: ['capacitance'],
    summaryNote: capacitance,
    snapshot: {
      calculatorId: 'boost-calculator',
      savedAt: 1,
      conditions: {},
      chip: {},
      parts: {},
      boundParts: {}
    },
    navigator: vi.fn()
  })
}

describe('structured scope calculator handoff draft protection', () => {
  it('does not prompt on an unchanged explicit unit alias, and leaves producer raw intact', async () => {
    const controller = mountHandoff({ capacitance: '10μF' })
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue('cancel')
    const session = await forward()
    await flushPromises()
    expect(confirm).not.toHaveBeenCalled()
    expect(controller.replaceCategoryForm).toHaveBeenCalledWith('mlcc', { capacitance: '10uF' })
    expect(controller.submitCategoryForm).toHaveBeenCalledWith('mlcc', { skipRecent: true })
    expect(session.formFields).toEqual({ capacitance: '10uF' })
    expect(session.consumed).toBe(true)
  })
  it.each([
    { capacitance: '11μF' },
    { capacitance: '10000nF' },
    { capacitance: '10.0μF' },
    { capacitance: '10' },
    { capacitance: '10u' },
    { capacitance: '10μF', pkg: '0805' },
    { capacitance: '10μF', voltage: '50V' }
  ])(
    'still prompts for a different/unresolved draft and cancellation preserves %j',
    async (draft) => {
      const controller = mountHandoff(draft)
      const previous = { ...controller.forms.mlcc }
      const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue('cancel')
      const session = await forward()
      await flushPromises()
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(controller.replaceCategoryForm).not.toHaveBeenCalled()
      expect(controller.submitCategoryForm).not.toHaveBeenCalled()
      expect(controller.navigate).not.toHaveBeenCalled()
      expect(controller.forms.mlcc).toEqual(previous)
      expect(session.formFields).toEqual({ capacitance: '10uF' })
    }
  )
})
