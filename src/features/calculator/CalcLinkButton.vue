<script setup lang="ts">
/**
 * 全站计算器统一的选型联动入口按钮。
 *
 * 文案规则：
 * - variant="slot"（槽位卡片 / 单元件编辑器内）：显示「去选型」
 * - variant="bar"（集中操作区）：显示「{slotLabel} · 去选型」
 * 两种形态均提供完整无障碍名称「{slotLabel} 去选型」，并统一亮/暗双主题对比度与已绑定高亮。
 */
import { computed } from 'vue'
import { tr, t } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'

defineOptions({ name: 'CalcLinkButton' })

const props = withDefaults(
  defineProps<{
    slotLabel: string
    variant?: 'slot' | 'bar'
    disabled?: boolean
    boundPartNumber?: string | null
    testId?: string
  }>(),
  {
    variant: 'slot',
    disabled: false,
    boundPartNumber: null,
    testId: undefined
  }
)

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const buttonText = computed(() =>
  props.variant === 'bar'
    ? calculatorText(props.slotLabel) + ' · ' + t('calculator.find-parts')
    : t('calculator.find-parts')
)
const accessibleLabel = computed(() =>
  tr(`${props.slotLabel} 去选型`, `Find parts for ${calculatorText(props.slotLabel)}`)
)
</script>

<template>
  <button
    type="button"
    class="calc-link-btn"
    :class="{ 'is-bound': Boolean(boundPartNumber), 'is-bar': variant === 'bar' }"
    :data-testid="testId"
    :aria-label="accessibleLabel"
    :disabled="disabled"
    @click="emit('click', $event)"
  >
    <span>{{ buttonText }}</span>
    <span v-if="variant === 'bar' && boundPartNumber" class="calc-link-bound-mpn">
      ({{ boundPartNumber }})
    </span>
  </button>
</template>

<style scoped>
.calc-link-btn {
  display: inline-flex;
  min-height: 28px;
  padding: 3px 10px;
  font: inherit;
  font-size: 12px;
  line-height: 1.3;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  cursor: pointer;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  transition:
    border-color 0.14s,
    color 0.14s,
    background-color 0.14s;
  align-items: center;
  gap: 4px;
}

.calc-link-btn:hover:not(:disabled) {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.calc-link-btn:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.calc-link-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.calc-link-btn.is-bound {
  color: var(--el-color-success-dark-2, var(--el-color-success));
  border-color: var(--el-color-success-light-3, var(--el-color-success));
}

.calc-link-btn.is-bound:hover:not(:disabled) {
  color: var(--el-color-success-dark-2, var(--el-color-success));
  background: var(--el-color-success-light-9);
  border-color: var(--el-color-success);
}

.calc-link-bound-mpn {
  font-family: var(--tool-font-mono);
  font-size: 11px;
  opacity: 0.9;
}
</style>
