<script setup lang="ts" generic="T extends string">
import { computed } from 'vue'
import { navigateRadioGroup } from '@/composables/rovingButtonFocus'

interface RadioOption<Value extends string> {
  id: Value
  label: string
  disabled?: boolean
  testId?: string
}

const props = defineProps<{
  options: readonly RadioOption<T>[]
  modelValue: T | null
  fallbackValue?: T
  buttonClass?: string
  testIdPrefix?: string
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: T): void }>()

const tabStop = computed(() => {
  const enabled = props.options.filter((option) => !option.disabled)
  return (
    enabled.find((option) => option.id === props.modelValue)?.id ??
    enabled.find((option) => option.id === props.fallbackValue)?.id ??
    enabled[0]?.id
  )
})

function select(option: RadioOption<T>): void {
  if (!option.disabled && option.id !== props.modelValue) emit('update:modelValue', option.id)
}
</script>

<template>
  <div role="radiogroup" @keydown="navigateRadioGroup">
    <button
      v-for="option in options"
      :key="option.id"
      type="button"
      role="radio"
      :class="buttonClass"
      :aria-checked="modelValue === option.id"
      :disabled="option.disabled"
      :tabindex="tabStop === option.id ? 0 : -1"
      :data-testid="option.testId ?? (testIdPrefix ? testIdPrefix + option.id : undefined)"
      @click="select(option)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
