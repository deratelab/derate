import { t } from '@/composables/useLocale'
import { reactive, computed, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { classifyNumber } from './presentation/numeric-draft'
import {
  calcPresetErrorMessage,
  resolveCalcPresetNamespace,
  type CalcPresetPayload
} from './calcPreset'
import { useCalcPreset } from './useCalcPreset'
import type {
  InputField,
  CalculatorInputProps,
  CalculatorInputEmit
} from './calculator-input-types'

export function useCalculatorInputController(
  props: CalculatorInputProps,
  emit: CalculatorInputEmit
) {
  // ── 数值原文与判定 ─────────────────────────────────
  /** 编辑原文缓冲（显示源，不被数值往返重写）；select 字段不入缓冲 */
  const textFields = reactive<Record<string, string>>({})
  /** 最近一次同步到父 owner 的数值（用于区分自身回显与真实外部变更） */
  const emittedValues = reactive<Record<string, number | string>>({})

  function isNumericField(field: InputField): boolean {
    return !field.type || field.type === 'number'
  }

  /** 初始化/补齐某字段的编辑原文（从父 owner 值） */
  function seedField(key: string): void {
    if (key in textFields) return
    const v = props.modelValue[key]
    textFields[key] = v === undefined || v === null ? '' : String(v)
    emittedValues[key] = v as number | string
  }

  for (const field of props.fields) {
    if (isNumericField(field)) seedField(field.key)
  }

  /** 当前活动（可见）数值字段 key */
  const activeNumericKeys = computed(() => props.fields.filter(isNumericField).map((f) => f.key))

  function fieldState(key: string) {
    return classifyNumber(textFields[key] ?? '')
  }

  /** 标红：空值/非法态；未完成前缀不标红 */
  function isInvalidDraft(key: string): boolean {
    return fieldState(key) === 'invalid'
  }

  // 本地 unitScales（与父组件同步）
  const localScales = reactive<Record<string, number>>({ ...props.unitScales })

  watch(
    () => props.unitScales,
    (v) => {
      if (v) Object.assign(localScales, v)
    },
    { deep: true }
  )

  // 动态 fields（LC 模式切换）：补齐新活动字段原文，保留隐藏字段草稿
  watch(
    () => props.fields,
    (fields) => {
      for (const field of fields) if (isNumericField(field)) seedField(field.key)
    },
    { deep: true }
  )

  /**
   * 外部变更同步：仅当父 owner 值与最近自同步值不同（真实外部变更）时替换该字段原文，
   * 自身数字回显不改写 `0.10`/`1e` 等草稿；不覆盖其它字段。
   */
  watch(
    () => props.modelValue,
    (v) => {
      if (!v) return
      for (const key of Object.keys(v)) {
        const incoming = v[key]
        if (emittedValues[key] === incoming) continue
        textFields[key] = incoming === undefined || incoming === null ? '' : String(incoming)
        emittedValues[key] = incoming
      }
    },
    { deep: true }
  )

  /** 获取字段当前 scale（未设置则默认 1） */
  function getScale(key: string): number {
    return localScales[key] ?? 1
  }

  /** 获取字段当前单位标签 */
  function getUnitLabel(field: InputField): string {
    if (!field.unitOptions) return field.unit
    const scale = getScale(field.key)
    const opt = field.unitOptions.find((o) => o.scale === scale)
    return opt?.label ?? field.unit
  }

  /** 数值可表示为有限 SI 且非零量不因倍率下溢成零（数值传输边界，非物理有效域） */
  function siRepresentable(key: string, value: number): boolean {
    const scale = getScale(key)
    const field = props.fields.find((item) => item.key === key)
    if (
      field?.unitOptions ? !field.unitOptions.some((option) => option.scale === scale) : scale !== 1
    )
      return false
    const si = value * scale
    if (!Number.isFinite(si)) return false
    return value === 0 || si !== 0
  }

  /** 计算/保存共用门禁：活动数值字段全部为完整有限且 SI 可表示 */
  const canCommit = computed(
    () =>
      props.fields
        .filter((field) => field.type === 'select')
        .every((field) =>
          field.options?.some((option) => option.value === props.modelValue[field.key])
        ) &&
      activeNumericKeys.value.every((key) => {
        if (fieldState(key) !== 'complete') return false
        return siRepresentable(key, Number((textFields[key] ?? '').trim()))
      })
  )

  // 更新结束后报告活动草稿资格，单位成对变更不暴露瞬间状态。
  watch(canCommit, (valid) => emit('draft-validity', valid), { immediate: true, flush: 'post' })

  /** 提交完整数值给父 owner（显示原文不写回） */
  function commitValue(key: string, value: number): void {
    emittedValues[key] = value
    emit('update:modelValue', { ...props.modelValue, [key]: value })
  }

  function onInput(key: string, val: string): void {
    textFields[key] = val
    emit('field-edit', key)
    // 仅完整有限数提交；未完成/非法草稿留在编辑器，父 owner 保留最近完整值
    if (classifyNumber(val) === 'complete') {
      commitValue(key, Number(val.trim()))
    }
    emit('draft-validity', canCommit.value)
  }

  /** 切换单位：值/倍率/可往返文本成对同步；非法/未完成/不可表示则完整拒绝，不借旧值 */
  function onUnitChange(field: InputField, newScale: number): void {
    const key = field.key
    const rawDraft = (textFields[key] ?? '').trim()
    if (classifyNumber(rawDraft) !== 'complete') {
      ElMessage.warning(t('calculator.correct-the-current-input-before-changing-units'))
      return
    }
    const value = Number(rawDraft)
    const oldScale = getScale(key)
    if (
      !field.unitOptions?.some((option) => option.scale === oldScale) ||
      !field.unitOptions.some((option) => option.scale === newScale)
    ) {
      ElMessage.error(t('calculator.unit-conversion-failed-invalid-scale'))
      return
    }
    const siBefore = value * oldScale
    const newValue = siBefore / newScale
    if (
      !Number.isFinite(siBefore) ||
      !Number.isFinite(newValue) ||
      (value !== 0 && (siBefore === 0 || newValue === 0))
    ) {
      ElMessage.error(t('calculator.converted-value-cannot-be-represented-original-value-kept'))
      return
    }
    // 先完成本地倍率与显示文本的成对切换，再发出父级更新，避免中间态失配
    localScales[key] = newScale
    textFields[key] = String(newValue)
    emittedValues[key] = newValue
    emit('update:unitScales', { ...localScales })
    emit('update:modelValue', { ...props.modelValue, [key]: newValue })
    emit('draft-validity', canCommit.value)
  }

  function onSelect(key: string, val: string | number): void {
    emit('field-edit', key)
    emit('update:modelValue', {
      ...props.modelValue,
      [key]: val
    })
  }

  // ── 参数预设保存 / 恢复（localStorage，按计算器路由命名空间隔离） ──
  const route = useRoute()

  const presetNamespace = computed(
    () => props.presetNamespace?.trim() || resolveCalcPresetNamespace(route)
  )

  function currentPersistedPayload() {
    const keys = props.persistedFields?.map((field) => field.key)
    return {
      values: Object.fromEntries(
        Object.entries(props.modelValue).filter(([key]) => !keys || keys.includes(key))
      ),
      unitScales: Object.fromEntries(
        Object.entries(localScales).filter(([key]) => !keys || keys.includes(key))
      )
    }
  }

  const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
    useCalcPreset(
      () => presetNamespace.value,
      currentPersistedPayload,
      () => props.persistedFields ?? props.presetFields ?? props.fields
    )

  /** 保存当前字段值与单位倍率为预设（保存同样走当前活动原文完整性门禁） */
  function savePreset() {
    if (!canCommit.value) {
      ElMessage.error(
        t('calculator.cannot-save-a-preset-with-missing-incomplete-or-invalid-values')
      )
      return
    }
    const result = writePreset()
    if (result.ok) {
      ElMessage.success(t('calculator.preset-saved'))
      return
    }
    const detail =
      result.reason === 'storage'
        ? calcPresetErrorMessage(result.error)
        : t('calculator.incomplete-parameter-data')
    ElMessage.error(t('calculator.could-not-save-preset') + detail)
  }

  /** 恢复已保存的预设（无预设时提示，不清空当前输入；同值也替换编辑草稿并重算校验） */
  async function restorePreset() {
    const result = readPreset()
    if (!result.ok) {
      if (result.reason === 'empty') {
        ElMessage.info(t('calculator.no-saved-preset'))
      } else if (result.reason === 'storage') {
        ElMessage.error(
          t('calculator.could-not-read-preset') + calcPresetErrorMessage(result.error)
        )
      } else {
        ElMessage.error(t('calculator.the-preset-is-invalid-for-this-tool-current-inputs-were'))
      }
      return
    }
    if (props.beforeRestorePreset) {
      const decision = await props.beforeRestorePreset(result.payload)
      if (decision === false || decision === 'handled') return
    }
    applyInputDraft(result.payload)
    emit('preset-restored')
    if (props.persistedFields) {
      await nextTick()
      for (const [key, val] of Object.entries(props.modelValue)) {
        textFields[key] = String(val)
        emittedValues[key] = val
      }
    }
    ElMessage.success({
      message: props.persistedFields
        ? t('calculator.preset-restored-and-session-settings-reset')
        : t('calculator.preset-restored')
    })
  }
  function applyInputDraft(payload: CalcPresetPayload): void {
    Object.assign(localScales, payload.unitScales)
    // Owner 回显同值时也先完成编辑原文替换，再成对同步倍率与数值，避免中间态
    for (const [key, value] of Object.entries(payload.values)) {
      textFields[key] = String(value)
      emittedValues[key] = value
    }
    emit('update:unitScales', { ...payload.unitScales })
    emit('update:modelValue', { ...payload.values })
    emit('draft-validity', canCommit.value)
  }

  function resetDefaults(): void {
    if (!props.defaults) return
    applyInputDraft(props.defaults)
    emit('reset-defaults')
  }

  const fieldElements = new Map<string, HTMLElement>()
  function focusField(key: string): void {
    const element = fieldElements.get(key)
    element?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    element?.querySelector<HTMLInputElement>('input')?.focus()
  }
  // 图形编辑可检查尚未启用的表单字段，并只同步本次明确替换的原文。
  function hasIncompleteDraft(key: string): boolean {
    return key in textFields && fieldState(key) !== 'complete'
  }
  function syncNumericDrafts(keys: readonly string[]): void {
    for (const key of keys) {
      const value = props.modelValue[key]
      textFields[key] = String(value)
      emittedValues[key] = value
    }
  }
  function replaceNumericDraft(key: string, value: number): boolean {
    if (
      !activeNumericKeys.value.includes(key) ||
      classifyNumber(String(value)) !== 'complete' ||
      !siRepresentable(key, value)
    )
      return false
    textFields[key] = String(value)
    commitValue(key, value)
    emit('draft-validity', canCommit.value)
    return true
  }
  function isDraftValid(): boolean {
    return canCommit.value
  }
  function applyExternalDraft(payload: CalcPresetPayload): void {
    applyInputDraft(payload)
  }
  function exportRawDraft(): {
    values: Record<string, number | string>
    textFields: Record<string, string>
    unitScales: Record<string, number>
  } {
    return {
      values: { ...props.modelValue },
      textFields: { ...textFields },
      unitScales: { ...localScales }
    }
  }
  function restoreRawDraft(draft: {
    values: Record<string, number | string>
    textFields: Record<string, string>
    unitScales: Record<string, number>
  }): void {
    Object.assign(localScales, draft.unitScales)
    for (const [key, value] of Object.entries(draft.values)) {
      emittedValues[key] = value
    }
    for (const [key, text] of Object.entries(draft.textFields)) {
      textFields[key] = text
    }
    emit('update:unitScales', { ...draft.unitScales })
    emit('update:modelValue', { ...draft.values })
    emit('draft-validity', canCommit.value)
  }

  return {
    focusField,
    hasIncompleteDraft,
    syncNumericDrafts,
    replaceNumericDraft,
    isDraftValid,
    applyExternalDraft,
    exportRawDraft,
    restoreRawDraft,
    savePreset,
    restorePreset,
    resetDefaults,
    refreshPreset,
    presetStatus,
    hasPreset,
    canRestore,
    textFields,
    fieldElements,
    isInvalidDraft,
    onInput,
    getScale,
    onUnitChange,
    getUnitLabel,
    onSelect
  }
}
export type CalculatorInputController = ReturnType<typeof useCalculatorInputController>
