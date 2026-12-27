<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 计算器页面统一骨架
 *
 * 统一各计算器页面的 h2 / subtitle / 页面容器，
 * 在半屏断点（≤1080px）左侧固定目录收起时，于页头主标题左侧呈现内联目录抽屉触发按钮。
 * 输入/结果两栏栅格由各页面在默认插槽内自行组织。
 * 滚动由 ToolShell 的全局 el-scrollbar 承担，本组件不设 overflow。
 */
import { inject, onBeforeUnmount, ref, watch } from 'vue'
import { calculatorNavDrawerKey } from '@/app/shell/navigation/workspaceNav'

defineOptions({ name: 'CalculatorPageLayout' })

defineProps<{
  /** 页面标题 */
  title: string
  /** 副标题（可选） */
  subtitle?: string
}>()

const navDrawer = inject(calculatorNavDrawerKey, null)
const drawerTriggerRef = ref<HTMLButtonElement | null>(null)

watch(
  drawerTriggerRef,
  (el) => {
    navDrawer?.registerTrigger(el ?? null)
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  navDrawer?.registerTrigger(null)
})
</script>

<template>
  <div class="calculator-page">
    <div v-if="$slots['header-back']" class="calculator-page-back">
      <slot name="header-back"></slot>
    </div>
    <header class="calculator-page-header">
      <div class="calculator-page-heading">
        <div class="calculator-page-title-row">
          <button
            v-if="navDrawer?.compact.value"
            ref="drawerTriggerRef"
            type="button"
            class="calc-drawer-trigger"
            :class="{ 'is-open': navDrawer.open.value }"
            :aria-label="t('calculator.toggle-calculator-directory')"
            :aria-expanded="navDrawer.open.value"
            aria-controls="calculator-canvas-nav-drawer"
            data-testid="calc-nav-drawer-trigger"
            @click="navDrawer.toggle()"
          >
            <svg
              class="calc-drawer-trigger-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="2.75" cy="4" r="1.1" fill="currentColor" />
              <path
                d="M5.75 4H13.5M5.75 8H13.5M5.75 12H11.5"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
              />
              <circle cx="2.75" cy="8" r="1.1" fill="currentColor" />
              <circle cx="2.75" cy="12" r="1.1" fill="currentColor" />
            </svg>
          </button>
          <h2>{{ title }}</h2>
        </div>
        <p v-if="subtitle" class="subtitle">{{ subtitle }}</p>
      </div>
      <div v-if="$slots['header-extra']" class="calculator-page-extra">
        <slot name="header-extra"></slot>
      </div>
    </header>
    <slot></slot>
  </div>
</template>

<style scoped>
.calculator-page {
  padding: var(--tool-page-padding);
  max-width: 1080px;
  margin-inline: auto;
  background: var(--el-bg-color-page);
}

.calculator-page-back {
  max-width: 1080px;
  margin-bottom: 8px;
}

.calculator-page-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 16px;
  max-width: 1080px;
}

.calculator-page-heading {
  min-width: 0;
}

.calculator-page-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 4px;
}

.calc-drawer-trigger {
  display: inline-flex;
  width: 30px;
  height: 30px;
  padding: 0;
  color: var(--tool-wb-text-secondary, var(--el-text-color-regular));
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.14s,
    border-color 0.14s,
    color 0.14s;
  appearance: none;
  flex: 0 0 30px;
  align-items: center;
  justify-content: center;
}

.calc-drawer-trigger:hover {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover);
  border-color: var(--tool-wb-control-border);
}

.calc-drawer-trigger.is-open {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected);
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.calc-drawer-trigger:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.calc-drawer-trigger-icon {
  display: block;
}

.calculator-page-extra {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.calculator-page h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--el-text-color-primary);
}

.subtitle {
  margin: 0 0 20px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
</style>
