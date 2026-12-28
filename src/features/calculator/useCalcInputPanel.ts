import { ref, shallowRef } from 'vue'
import type { CalculatorInputProps, CalculatorInputEmit } from './calculator-input-types'
import { useCalculatorInputController } from './useCalculatorInputController'

type Values = Record<string, number | string>
type Scales = Record<string, number>
export interface PanelDraft {
  values: Values
  textFields: Record<string, string>
  unitScales: Scales
}
type PanelOptions = Omit<CalculatorInputProps, 'modelValue' | 'unitScales'>
type Hooks = {
  onFieldEdit?: (key: string) => void
  onPresetRestored?: () => void
  onResetDefaults?: () => void
  normalizeModel?: (values: Values) => Values
}
export function useCalcInputPanel(
  ui: Values,
  unitScales: Scales,
  persist: () => void,
  options: () => PanelOptions,
  hooks: Hooks = {}
) {
  const draftValid = ref(true)
  let initialized = false
  const persistIfReady = () => {
    if (initialized) persist()
  }
  function onUpdateModelValue(next: Values) {
    Object.assign(ui, hooks.normalizeModel ? hooks.normalizeModel(next) : next)
    persistIfReady()
  }
  function onUpdateUnitScales(next: Scales) {
    Object.assign(unitScales, next)
    persistIfReady()
  }
  function onDraftValidity(valid: boolean) {
    draftValid.value = valid
    persistIfReady()
  }
  const events: CalculatorInputEmit = (
    event: string,
    value?: Values | Scales | boolean | string
  ) => {
    switch (event) {
      case 'update:modelValue':
        onUpdateModelValue(value as Values)
        break
      case 'update:unitScales':
        onUpdateUnitScales(value as Scales)
        break
      case 'draft-validity':
        onDraftValidity(value as boolean)
        break
      case 'field-edit':
        hooks.onFieldEdit?.(value as string)
        break
      case 'preset-restored':
        hooks.onPresetRestored?.()
        break
      case 'reset-defaults':
        hooks.onResetDefaults?.()
        break
    }
  }
  const controller = useCalculatorInputController(
    {
      get fields() {
        return options().fields
      },
      get presetNamespace() {
        return options().presetNamespace
      },
      get beforeRestorePreset() {
        return options().beforeRestorePreset
      },
      get presetFields() {
        return options().presetFields
      },
      get persistedFields() {
        return options().persistedFields
      },
      get defaults() {
        return options().defaults
      },
      modelValue: ui,
      unitScales
    },
    events
  )
  initialized = true
  const inputPanel = shallowRef(controller)
  return {
    inputPanel,
    draftValid,
    readDraft: controller.exportRawDraft,
    onUpdateModelValue,
    onUpdateUnitScales,
    onDraftValidity,
    presetStatus: controller.presetStatus,
    hasPreset: controller.hasPreset,
    canRestore: controller.canRestore,
    refreshPreset: controller.refreshPreset,
    savePreset: controller.savePreset,
    restorePreset: controller.restorePreset,
    resetDefaults: controller.resetDefaults
  }
}
