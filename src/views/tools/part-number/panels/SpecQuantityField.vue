<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '@/composables/useLocale'
import type { SpecFormState } from './spec-form-state'
import {
  QUANTITY_UNITS,
  chooseSpecUnit,
  preferredSpecUnit,
  projectSpecQuantity,
  type QuantityField
} from './spec-form-quantity'

const props = defineProps<{
  form: SpecFormState
  field: QuantityField
  label: string
  placeholder: string
  presets?: readonly string[]
  invalid?: boolean
}>()
const emit = defineEmits<{
  (event: 'value', value: string): void
  (event: 'blur'): void
  (event: 'submit'): void
}>()
const unit = ref(preferredSpecUnit(props.form, props.field))
const draft = ref('')
let sent: string | undefined
const projected = computed(() => projectSpecQuantity(props.field, draft.value, unit.value))
const presetSuggestions = computed(() => (props.presets ?? []).map((preset) => ({ value: preset })))
function fetchPresets(_query: string, callback: (items: { value: string }[]) => void) {
  callback(presetSuggestions.value)
}
function sync(value: string) {
  sent = value
  const parsed = projectSpecQuantity(props.field, value, preferredSpecUnit(props.form, props.field))
  unit.value = parsed?.unit ?? preferredSpecUnit(props.form, props.field)
  draft.value = parsed?.magnitude ?? value
}
watch(
  () => props.form[props.field],
  (value) => {
    if (value !== sent) sync(value)
  },
  { immediate: true }
)
function send(value: string) {
  sent = value
  emit('value', value)
}
function input(value: string) {
  draft.value = value
  if (!value.trim()) unit.value = preferredSpecUnit(props.form, props.field)
  send(projected.value?.value ?? value)
}
function selectPreset(item: Record<string, unknown>) {
  if (typeof item.value !== 'string') return
  input(item.value)
  finish()
}
function finish() {
  if (!draft.value.trim()) {
    unit.value = preferredSpecUnit(props.form, props.field)
    draft.value = ''
    send('')
    emit('blur')
    return
  }
  const parsed = projected.value
  if (parsed) {
    unit.value = parsed.unit
    draft.value = parsed.magnitude
    send(parsed.value)
  }
  emit('blur')
}
function changeUnit(event: Event) {
  const selected = (event.target as HTMLSelectElement).value
  const parsed = projected.value
  chooseSpecUnit(props.form, props.field, selected)
  unit.value = selected
  if (parsed && !parsed.composite) draft.value = parsed.magnitude
  send(projected.value?.value ?? draft.value)
  emit('blur')
}
function keydown(event: Event | KeyboardEvent) {
  if (!(event instanceof KeyboardEvent)) return
  if (
    event.defaultPrevented ||
    event.key !== 'Enter' ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.repeat
  )
    return
  event.preventDefault()
  finish()
  emit('submit')
}
</script>

<template>
  <div class="spec-quantity" :data-quantity-field="field">
    <el-autocomplete
      v-if="presets?.length"
      :model-value="draft"
      :fetch-suggestions="fetchPresets"
      :trigger-on-focus="true"
      :placeholder="placeholder"
      :aria-label="label"
      :aria-invalid="invalid ? 'true' : undefined"
      clearable
      @update:model-value="input"
      @select="selectPreset"
      @blur="finish"
      @keydown="keydown"
    />
    <el-input
      v-else
      :model-value="draft"
      :placeholder="placeholder"
      :aria-label="label"
      :aria-invalid="invalid ? 'true' : undefined"
      clearable
      @update:model-value="input"
      @blur="finish"
      @keydown="keydown"
    />
    <select
      class="spec-unit-select"
      :class="{ 'is-invalid': invalid }"
      :value="unit"
      :aria-label="label + ' · ' + t('materials.unit-selection')"
      :aria-invalid="invalid ? 'true' : undefined"
      :disabled="projected?.composite"
      @change="changeUnit"
    >
      <option v-for="option in QUANTITY_UNITS[field]" :key="option" :value="option">{{
        option
      }}</option>
    </select>
  </div>
</template>

<style scoped>
.spec-quantity {
  display: grid;
  width: 100%;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr) 64px;
  gap: 4px;
}

.spec-quantity :deep(.el-autocomplete),
.spec-quantity :deep(.el-input) {
  width: 100%;
  min-width: 0;
}

.spec-unit-select {
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 4px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-control-border);
  border-radius: var(--tool-radius-control);
  font-size: 12.5px;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.spec-unit-select:hover:not(:disabled) {
  border-color: var(--tool-wb-border-strong);
}

.spec-unit-select:focus {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: -1px;
  border-color: var(--tool-wb-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tool-wb-accent) 18%, transparent);
}

.spec-unit-select.is-invalid {
  border-color: var(--el-color-danger);
}

.spec-unit-select.is-invalid:focus {
  outline-color: var(--el-color-danger);
  border-color: var(--el-color-danger);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-danger) 18%, transparent);
}

.spec-unit-select:disabled {
  color: var(--tool-wb-text-muted);
  background: var(--tool-wb-surface-subtle);
  cursor: not-allowed;
  opacity: 0.72;
}

@media (forced-colors: active) {
  .spec-unit-select:focus {
    outline: 2px solid Highlight;
    box-shadow: none;
  }
}
</style>
