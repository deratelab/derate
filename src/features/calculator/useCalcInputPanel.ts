import { computed, ref, unref } from 'vue'
import type CalcInputPanel from './CalcInputPanel.vue'

type Values = Record<string, number | string>
type Scales = Record<string, number>

export interface PanelDraft {
  values: Values
  textFields: Record<string, string>
  unitScales: Scales
}

export function useCalcInputPanel(ui: Values, unitScales: Scales, persist: () => void) {
  const inputPanel = ref<InstanceType<typeof CalcInputPanel> | null>(null)
  const draftValid = ref(true)

  function readDraft(): PanelDraft {
    return (
      inputPanel.value?.exportRawDraft() ?? {
        values: { ...ui },
        textFields: {},
        unitScales: { ...unitScales }
      }
    )
  }

  function onUpdateModelValue(next: Values) {
    Object.assign(ui, next)
    persist()
  }

  function onUpdateUnitScales(next: Scales) {
    Object.assign(unitScales, next)
    persist()
  }

  function onDraftValidity(valid: boolean) {
    draftValid.value = valid
    persist()
  }

  return {
    inputPanel,
    draftValid,
    readDraft,
    onUpdateModelValue,
    onUpdateUnitScales,
    onDraftValidity,
    presetStatus: computed(() => String(unref(inputPanel.value?.presetStatus) ?? '')),
    hasPreset: computed(() => Boolean(unref(inputPanel.value?.hasPreset))),
    canRestore: computed(() => Boolean(unref(inputPanel.value?.canRestore))),
    refreshPreset: () => inputPanel.value?.refreshPreset?.(),
    savePreset: () => inputPanel.value?.savePreset?.(),
    restorePreset: async () => {
      await inputPanel.value?.restorePreset?.()
    },
    resetDefaults: () => inputPanel.value?.resetDefaults?.()
  }
}
