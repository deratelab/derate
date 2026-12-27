<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 电路计算画布内左侧分组目录（宽屏固定列 / 半屏覆盖抽屉）。
 *
 * 仅投影由工具 ID 解耦分组后的可用计算器入口（电源设计 / 滤波与吸收 / 电阻网络），
 * 不改变 toolRegistry 顺序与 Ctrl+1..5 快捷键映射。
 */
import { onMounted, ref } from 'vue'
import { Close } from '@element-plus/icons-vue'
import type { CalculatorNavGroup } from '@/app/shell/navigation/workspaceNav'

defineOptions({ name: 'CalculatorCanvasNav' })

const props = withDefaults(
  defineProps<{
    groups: CalculatorNavGroup[]
    activeToolId: string | null
    /** sidebar: 宽屏画布左侧固定列；drawer: 半屏（≤1080px）覆盖层抽屉 */
    mode?: 'sidebar' | 'drawer'
  }>(),
  { mode: 'sidebar' }
)

const emit = defineEmits<{
  (e: 'select', route: string): void
  (e: 'close'): void
}>()
const directory = ref<HTMLElement | null>(null)

onMounted(() => {
  if (props.mode !== 'drawer') return
  const root = directory.value
  const active = root?.querySelector<HTMLButtonElement>('[aria-current="page"]')
  const target = active ?? root?.querySelector('button')
  target?.focus()
})

function wrapDrawerFocus(event: KeyboardEvent) {
  if (props.mode !== 'drawer' || !directory.value) return
  const buttons = directory.value.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
  const first = buttons[0]
  const last = buttons[buttons.length - 1]
  if (event.target !== (event.shiftKey ? first : last)) return
  event.preventDefault()
  const target = event.shiftKey ? last : first
  target?.focus()
}
</script>

<template>
  <aside
    v-if="groups.length > 0"
    ref="directory"
    @keydown.tab="wrapDrawerFocus"
    :id="mode === 'drawer' ? 'calculator-canvas-nav-drawer' : undefined"
    class="calc-canvas-nav"
    :class="`calc-canvas-nav--${mode}`"
    :role="mode === 'drawer' ? 'dialog' : undefined"
    :aria-modal="mode === 'drawer' ? 'true' : undefined"
    :aria-label="
      mode === 'drawer'
        ? t('calculator.circuit-calculator-directory')
        : t('calculator.circuit-calculator-navigation')
    "
    :data-nav-mode="mode"
    data-testid="calculator-canvas-nav"
  >
    <div v-if="mode === 'drawer'" class="calc-nav-drawer-header">
      <span class="calc-nav-drawer-title">{{ t('calculator.circuit-calculators') }}</span>
      <button
        type="button"
        class="calc-nav-drawer-close"
        :aria-label="t('calculator.close-calculator-directory')"
        data-testid="calc-nav-drawer-close"
        @click="emit('close')"
      >
        <el-icon><Close /></el-icon>
      </button>
    </div>

    <nav class="calc-canvas-nav-body" :aria-label="t('calculator.circuit-calculator-groups')">
      <div
        v-for="group in groups"
        :key="group.id"
        class="calc-nav-group"
        role="group"
        :aria-label="group.label"
        :data-testid="`calc-nav-group-${group.id}`"
      >
        <span class="calc-nav-group-label">{{ group.label }}</span>
        <div class="calc-nav-group-items">
          <button
            v-for="item in group.items"
            :key="item.toolId"
            type="button"
            class="calc-nav-btn"
            :class="{ 'is-active': item.toolId === activeToolId }"
            :aria-current="item.toolId === activeToolId ? 'page' : undefined"
            :aria-label="item.name"
            :data-testid="`calc-nav-${item.toolId}`"
            @click="emit('select', item.route)"
          >
            <span class="calc-nav-btn-label">{{ item.name }}</span>
          </button>
        </div>
      </div>
    </nav>
  </aside>
</template>

<style scoped>
.calc-canvas-nav {
  display: flex;
  min-height: 0;
  border-right: 1px solid var(--tool-wb-border);
  box-sizing: border-box;
  flex-direction: column;
}

.calc-canvas-nav--sidebar {
  flex: 0 0 196px;
  width: 196px;
  background: var(--tool-wb-subnav, var(--tool-wb-navigation));
}

.calc-canvas-nav--drawer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 1501;
  width: 216px;
  max-width: calc(100% - 40px);
  background: var(--tool-wb-raised);
  box-shadow: var(--tool-wb-shadow-overlay);
}

.calc-nav-drawer-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 44px;
  padding: 0 10px 0 16px;
  border-bottom: 1px solid var(--tool-wb-border);
}

.calc-nav-drawer-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.calc-nav-drawer-close {
  display: inline-flex;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--tool-wb-text-secondary, var(--el-text-color-regular));
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.14s,
    color 0.14s;
  appearance: none;
  align-items: center;
  justify-content: center;
}

.calc-nav-drawer-close:hover {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  background: var(--tool-wb-hover);
}

.calc-nav-drawer-close:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: -2px;
}

.calc-canvas-nav-body {
  display: flex;
  min-height: 0;
  padding: 16px 10px;
  overflow: hidden auto;
  flex: 1;
  flex-direction: column;
  gap: 6px;
}

.calc-nav-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.calc-nav-group + .calc-nav-group {
  padding-top: 12px;
  margin-top: 6px;
  border-top: 1px solid var(--tool-wb-border);
}

.calc-nav-group-label {
  display: block;
  padding: 0 8px 2px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 0.06em;
  color: var(--tool-wb-text-muted, var(--el-text-color-placeholder));
  white-space: nowrap;
  pointer-events: none;
  cursor: default;
  background: transparent;
  border: 0;
  user-select: none;
}

.calc-nav-group-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 6px;
}

.calc-nav-btn {
  display: flex;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  color: var(--tool-wb-text-secondary, var(--el-text-color-regular));
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.14s,
    color 0.14s;
  appearance: none;
  align-items: center;
}

.calc-nav-btn-label {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.calc-nav-btn:hover:not(.is-active) {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  background: var(--tool-wb-hover);
}

.calc-nav-btn:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: -2px;
}

.calc-nav-btn.is-active {
  font-weight: 600;
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected);
}
</style>
