import { ref, watch } from 'vue'
import {
  loadCalcPresetFromStorage,
  saveCalcPresetToStorage,
  type CalcPresetPayload,
  type PresetField
} from '@/features/calculator/calcPreset'

const savedTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})

function savedStatus(savedAt: number | null): string {
  return savedAt === null ? '已有预设（保存时间未知）' : '已保存于 ' + savedTime.format(savedAt)
}

export function useCalcPreset(
  namespace: () => string,
  draft: () => CalcPresetPayload,
  fields: () => PresetField[]
) {
  const presetStatus = ref('')
  const hasPreset = ref(false)
  const canRestore = ref(false)

  function readPreset() {
    const result = loadCalcPresetFromStorage(namespace(), draft(), fields())
    if (result.ok) {
      presetStatus.value = savedStatus(result.savedAt)
      hasPreset.value = true
      canRestore.value = true
    } else if (result.reason === 'empty') {
      presetStatus.value = '暂无已保存的预设'
      hasPreset.value = false
      canRestore.value = false
    } else if (result.reason === 'invalid') {
      presetStatus.value = '已保存的预设损坏或不适用于当前工具'
      hasPreset.value = false
      canRestore.value = true
    } else {
      presetStatus.value = '无法读取已保存的预设'
      hasPreset.value = false
      canRestore.value = true
    }
    return result
  }

  function writePreset() {
    const result = saveCalcPresetToStorage(namespace(), draft(), fields())
    if (result.ok) {
      presetStatus.value = savedStatus(result.savedAt)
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
