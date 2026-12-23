<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'
/**
 * 通用计算器输入面板
 *
 * 根据参数配置动态渲染表单输入项。
 * 支持：数字输入、可选单位切换、下拉选择。
 *
 * 数值字段保留**可编辑原文**；仅在原文为完整有限十进制/科学记数时提交给父 owner，
 * 单位切换在双精度内守恒 SI 量（不再对存储值做 6 位定长舍入）。本组件仍是受控子组件，
 * 值/倍率 owner 仍在各消费页面。
 */
import { reactive, computed, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import { calcPresetErrorMessage, resolveCalcPresetNamespace, type CalcPresetPayload } from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'

defineOptions({ name: 'CalcInputPanel' })

export interface UnitOption {
  /** 显示标签 */
  label: string
  /** 该单位到 SI 基准单位的倍率 (例: kHz → Hz = 1000, μH → H = 1e-6) */
  scale: number
}

export interface InputField {
  /** 字段 key */
  key: string
  /** 显示标签 */
  label: string
  /** 默认单位标签 (有 unitOptions 时用作默认) */
  unit: string
  /** 可选单位列表 (提供后显示单位选择器) */
  unitOptions?: UnitOption[]
  /** 提示信息 */
  hint?: string
  /** 输入类型 */
  type?: 'number' | 'select'
  /** 下拉选项 (type=select 时) */
  options?: { label: string; value: string | number }[]
  /** 步进 */
  step?: number
}

const props = defineProps<{
  fields: InputField[]
  /** 实时页面仅使用草稿与预设，不显示手动计算入口。 */
  live?: boolean
  /** 实时页面启用后直显预设条而非折叠于 details，默认保持兼容。 */
  inlinePresets?: boolean
  /** 页头已承载统一预设菜单时隐藏面板底部重复预设按钮。 */
  hidePresets?: boolean
  /** 显式预设命名空间；未传时回退至路由推导命名空间。 */
  presetNamespace?: string
  /** 预设校验通过后的前置钩子：返回 false 取消恢复，返回 'handled' 表示宿主已接管。 */
  beforeRestorePreset?: (
    payload: CalcPresetPayload
  ) => boolean | 'handled' | Promise<boolean | 'handled'>
  /** 完整工具字段，仅用于预设校验；默认使用 fields。 */
  presetFields?: InputField[]
  /** 指定时仅这些字段持久化；其它字段由页面维护会话状态。 */
  persistedFields?: InputField[]
  modelValue: Record<string, number | string>
  defaults?: CalcPresetPayload
  /** 当前各字段选中的单位 scale (由父组件维护) */
  unitScales?: Record<string, number>
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: Record<string, number | string>): void
  (e: 'update:unitScales', v: Record<string, number>): void
  (e: 'calculate'): void
  (e: 'preset-restored'): void
  (e: 'reset-defaults'): void
  (e: 'draft-validity', valid: boolean): void
  (e: 'field-edit', key: string): void
}>()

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
  const t = (textFields[key] ?? '').trim()
  if (classifyNumber(t) !== 'complete') {
    ElMessage.warning({ message: tr('请先修正当前输入再切换单位', 'Correct the current input before changing units'), customClass: 'wb-message' })
    return
  }
  const value = Number(t)
  const oldScale = getScale(key)
  if (
    !field.unitOptions?.some((option) => option.scale === oldScale) ||
    !field.unitOptions.some((option) => option.scale === newScale)
  ) {
    ElMessage.error({ message: tr('单位换算失败：倍率非法', 'Unit conversion failed: invalid scale'), customClass: 'wb-message' })
    return
  }
  const siBefore = value * oldScale
  const newValue = siBefore / newScale
  if (
    !Number.isFinite(siBefore) ||
    !Number.isFinite(newValue) ||
    (value !== 0 && (siBefore === 0 || newValue === 0))
  ) {
    ElMessage.error({ message: tr('单位换算结果不可表示，已保持原值', 'Converted value cannot be represented; original value kept'), customClass: 'wb-message' })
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

/** 计算前校验：按钮与 Ctrl+Enter 共用门禁，未完成/非法/不可表示均拦截 */
function handleCalculate(): void {
  if (!canCommit.value) {
    ElMessage.warning({
      message: tr('存在空值、未完成或非法数值，请检查标红字段', 'Check the highlighted fields for missing, incomplete, or invalid values'),
      customClass: 'wb-message'
    })
    return
  }
  emit('calculate')
}

function handleCalculateShortcut(event: KeyboardEvent): void {
  if (props.live) return
  event.preventDefault()
  handleCalculate()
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

const presetNamespace = computed(() =>
  props.presetNamespace?.trim() || resolveCalcPresetNamespace(route)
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
    ElMessage.error({
      message: tr('保存预设失败：存在空值、未完成或非法数值', 'Cannot save a preset with missing, incomplete, or invalid values'),
      customClass: 'wb-message'
    })
    return
  }
  const result = writePreset()
  if (result.ok) {
    ElMessage.success({ message: tr('参数预设已保存', 'Preset saved'), customClass: 'wb-message' })
    return
  }
  const detail =
    result.reason === 'storage' ? calcPresetErrorMessage(result.error) : tr('参数数据不完整', 'Incomplete parameter data')
  ElMessage.error({ message: tr('保存预设失败：', 'Could not save preset: ') + detail, customClass: 'wb-message' })
}

/** 恢复已保存的预设（无预设时提示，不清空当前输入；同值也替换编辑草稿并重算校验） */
async function restorePreset() {
  const result = readPreset()
  if (!result.ok) {
    if (result.reason === 'empty') {
      ElMessage.info({ message: tr('暂无已保存的预设', 'No saved preset'), customClass: 'wb-message' })
    } else if (result.reason === 'storage') {
      ElMessage.error({
        message: tr('读取预设失败：', 'Could not read preset: ') + calcPresetErrorMessage(result.error),
        customClass: 'wb-message'
      })
    } else {
      ElMessage.error({
        message: tr('恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入', 'The preset is invalid for this tool; current inputs were kept'),
        customClass: 'wb-message'
      })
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
      ? props.live
        ? tr('已恢复参数预设，会话设置已重置', 'Preset restored and session settings reset')
        : tr('已恢复原参数；会话选用值与模式已重置为参考状态', 'Parameters restored; session choices and mode reset')
      : tr('已恢复参数预设', 'Preset restored'),
    customClass: 'wb-message'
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
defineExpose({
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
  canRestore
})
</script>

<template>
  <div class="calc-input-panel" @keydown.ctrl.enter="handleCalculateShortcut">
    <div class="calc-input-grid">
      <div
        v-for="field in fields"
        :key="field.key"
        :ref="
          (el) => {
            if (el) fieldElements.set(field.key, el as HTMLElement)
            else fieldElements.delete(field.key)
          }
        "
        :data-field="field.key"
        class="input-item"
      >
        <label class="input-label">{{ calculatorText(field.label) }}</label>

        <template v-if="!field.type || field.type === 'number'">
          <div class="input-with-unit">
            <el-input
              :model-value="textFields[field.key] ?? ''"
              :placeholder="field.hint || ''"
              :class="{ 'input-error': isInvalidDraft(field.key) }"
              @input="(v: string) => onInput(field.key, v)"
              size="default"
              class="input-number"
            />
            <el-select
              v-if="field.unitOptions?.length"
              :model-value="getScale(field.key)"
              @change="(v: number) => onUnitChange(field, v)"
              size="default"
              class="unit-select"
            >
              <el-option
                v-for="uo in field.unitOptions"
                :key="uo.scale"
                :label="uo.label"
                :value="uo.scale"
              />
            </el-select>
            <span v-else class="unit-static">{{ getUnitLabel(field) }}</span>
          </div>
        </template>

        <template v-else-if="field.type === 'select'">
          <el-select
            :model-value="modelValue[field.key]"
            @change="(v: string | number) => onSelect(field.key, v)"
            size="default"
            style="width: 100%"
          >
            <el-option
              v-for="opt in field.options"
              :key="String(opt.value)"
              :label="calculatorText(opt.label)"
              :value="opt.value"
            />
          </el-select>
        </template>
      </div>
    </div>

    <component
      :is="live && !inlinePresets ? 'details' : 'div'"
      v-if="!hidePresets || !live"
      class="calc-actions"
    >
      <summary v-if="!hidePresets && live && !inlinePresets">{{ tr('参数预设', 'Parameter presets') }}</summary>
      <div v-if="!hidePresets" class="calc-actions-left">
        <el-button size="small" @click="savePreset">{{ tr('保存预设', 'Save preset') }}</el-button>
        <el-button size="small" @click="restorePreset">{{ tr('恢复预设', 'Restore preset') }}</el-button>
        <el-button v-if="defaults" size="small" @click="resetDefaults">{{ tr('重置默认参数', 'Reset defaults') }}</el-button>
        <span class="calc-preset-status" role="status" data-testid="calc-preset-status">{{ presetStatus }}</span>
      </div>
      <el-button v-if="!live" type="primary" :disabled="!canCommit" @click="handleCalculate">
        {{ tr('计算', 'Calculate') }}
      </el-button>
    </component>
  </div>
</template>

<style scoped>
.calc-preset-status {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
}

.calc-input-panel {
  padding: var(--tool-card-padding);
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #e4e7ed);
  border-radius: var(--tool-radius-card);
}

.calc-input-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: var(--tool-gap);
}

.input-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.input-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.input-with-unit {
  display: flex;
  gap: 4px;
  align-items: center;
}

.input-number {
  flex: 1;
  min-width: 0;
}

.input-number.input-error :deep(.el-input__wrapper) {
  box-shadow: 0 0 0 1px var(--el-color-danger) inset;
}

.unit-select {
  width: 68px;
  flex-shrink: 0;
}

.unit-select :deep(.el-select__wrapper) {
  padding-inline: 8px;
}

.unit-static {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}

.calc-actions {
  display: flex;
  margin-top: 18px;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

details.calc-actions {
  display: block;
  margin-top: 8px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

details.calc-actions summary {
  cursor: pointer;
}

details.calc-actions .calc-actions-left {
  margin-top: 6px;
}

.calc-actions-left {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
