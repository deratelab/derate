import { locale, t } from '@/composables/useLocale'
import { computed, ref, watch } from 'vue'
import {
  loadCalcPresetFromStorage,
  saveCalcPresetToStorage,
  type CalcPresetPayload,
  type LoadCalcPresetResult,
  type SaveCalcPresetResult,
  type PresetField
} from '@/features/calculator/calcPreset'

function savedStatus(savedAt: number | null): string {
  return savedAt === null
    ? t('calculator.a-preset-exists-save-time-unknown')
    : t('calculator.saved-at') +
        new Intl.DateTimeFormat(locale.value, {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'
        }).format(savedAt)
}

export function useCalcPreset(
  namespace: () => string,
  draft: () => CalcPresetPayload,
  fields: () => PresetField[],
  modePolicy?: {
    prepareSave?: (payload: CalcPresetPayload) => void
    validate: (payload: CalcPresetPayload) => void
  }
) {
  const status = ref<'initial' | 'saved' | 'empty' | 'invalid' | 'storage'>('initial')
  const savedAt = ref<number | null>(null)
  const presetStatus = computed(() =>
    status.value === 'saved'
      ? savedStatus(savedAt.value)
      : status.value === 'empty'
        ? t('calculator.no-saved-preset')
        : status.value === 'invalid'
          ? t('calculator.the-saved-preset-is-damaged-or-incompatible')
          : status.value === 'storage'
            ? t('calculator.could-not-read-the-saved-preset')
            : ''
  )
  const hasPreset = ref(false)
  const canRestore = ref(false)

  function readPreset(): LoadCalcPresetResult {
    let result = loadCalcPresetFromStorage(namespace(), draft(), fields())
    if (result.ok && modePolicy) {
      try {
        modePolicy.validate(result.payload)
      } catch (error) {
        result = { ok: false, reason: 'invalid', error }
      }
    }
    if (result.ok) {
      savedAt.value = result.savedAt
      status.value = 'saved'
      hasPreset.value = true
      canRestore.value = true
    } else if (result.reason === 'empty') {
      status.value = 'empty'
      hasPreset.value = false
      canRestore.value = false
    } else if (result.reason === 'invalid') {
      status.value = 'invalid'
      hasPreset.value = false
      canRestore.value = true
    } else {
      status.value = 'storage'
      hasPreset.value = false
      canRestore.value = true
    }
    return result
  }

  function writePreset(): SaveCalcPresetResult {
    const payload = draft()
    if (modePolicy) {
      try {
        modePolicy.prepareSave?.(payload)
        modePolicy.validate(payload)
      } catch (error) {
        return { ok: false, reason: 'invalid', error }
      }
    }
    const result = saveCalcPresetToStorage(namespace(), payload, fields())
    if (result.ok) {
      savedAt.value = result.savedAt
      status.value = 'saved'
      hasPreset.value = true
      canRestore.value = true
    }
    return result
  }

  function refreshPreset() {
    return readPreset()
  }

  watch(namespace, readPreset, { immediate: true })
  return { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset }
}
