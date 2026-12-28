<script setup lang="ts">
import { t } from '@/composables/useLocale'
import type {
  InputField as InputFieldType,
  UnitOption as UnitOptionType,
  CalculatorInputProps,
  CalculatorInputEmit
} from './calculator-input-types'
import {
  useCalculatorInputController,
  type CalculatorInputController
} from './useCalculatorInputController'

export type InputField = InputFieldType
export type UnitOption = UnitOptionType
defineOptions({ name: 'CalcInputPanel' })

const props = defineProps<CalculatorInputProps & { controller?: CalculatorInputController }>()
const emit = defineEmits<CalculatorInputEmit>()
const {
  textFields,
  fieldElements,
  isInvalidDraft,
  onInput,
  getScale,
  onUnitChange,
  getUnitLabel,
  onSelect,
  savePreset,
  restorePreset,
  resetDefaults,
  presetStatus
} = props.controller ?? useCalculatorInputController(props, emit)
</script>

<template>
  <div class="calc-input-panel">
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
        <label class="input-label">{{ field.label }}</label>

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
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
        </template>
      </div>
    </div>

    <details v-if="!hidePresets" class="calc-actions" open>
      <summary>{{ t('calculator.parameter-presets') }}</summary>
      <div class="calc-actions-left">
        <el-button size="small" @click="savePreset">{{ t('calculator.save-preset') }}</el-button>
        <el-button size="small" @click="restorePreset">{{
          t('calculator.restore-preset')
        }}</el-button>
        <el-button v-if="defaults" size="small" @click="resetDefaults">{{
          t('calculator.reset-defaults')
        }}</el-button>
        <span class="calc-preset-status" role="status" data-testid="calc-preset-status">{{
          presetStatus
        }}</span>
      </div>
    </details>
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
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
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
