<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 全站计算器统一「页头右侧预设菜单」。
 *
 * 紧凑下拉菜单承载：保存当前预设 / 恢复预设（无已保存预设时禁用） / 重置默认参数；
 * 当前模式存在有效已保存预设时，在外层按钮显示品牌蓝状态点提示。
 */
import { nextTick, onBeforeUnmount, ref } from 'vue'

defineOptions({ name: 'CalcPresetMenu' })

withDefaults(
  defineProps<{
    /** 预设状态说明（如「已保存于 14:32」或「暂无已保存的预设」） */
    status: string
    /** 当前模式存在有效已保存预设（控制外层按钮状态点） */
    hasPreset: boolean
    /** 允许触发恢复操作（无任何已保存预设时为 false，按钮禁用） */
    canRestore: boolean
    /** 是否显示重置默认参数项 */
    showReset?: boolean
  }>(),
  {
    showReset: true
  }
)

const emit = defineEmits<{
  (e: 'open'): void
  (e: 'save'): void
  (e: 'restore'): void
  (e: 'reset'): void
}>()

const open = ref(false)
const rootRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLButtonElement | null>(null)
let listening = false

function attachListeners(): void {
  if (listening || typeof document === 'undefined') return
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
  listening = true
}

function detachListeners(): void {
  if (!listening || typeof document === 'undefined') return
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
  listening = false
}

function closeMenu(restoreFocus = false): void {
  if (!open.value) return
  open.value = false
  detachListeners()
  if (restoreFocus) triggerRef.value?.focus?.()
}

function toggleMenu(): void {
  if (open.value) {
    closeMenu(false)
    return
  }
  emit('open')
  open.value = true
  attachListeners()
  void nextTick(() => focusItem('Home'))
}

function focusItem(key: string): void {
  const items = rootRef.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled')
  if (!items?.length) return
  const current = Array.from(items).findIndex((item) => item === document.activeElement)
  const last = items.length - 1
  let index = 0
  if (key === 'End') index = last
  if (key === 'ArrowUp') index = current <= 0 ? last : current - 1
  if (key === 'ArrowDown') index = (current + 1) % items.length
  items[index]?.focus()
}

function navigateMenu(event: KeyboardEvent): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  if (!open.value && !event.key.startsWith('Arrow')) return
  event.preventDefault()
  if (open.value) focusItem(event.key)
  else {
    toggleMenu()
    if (event.key === 'ArrowUp') void nextTick(() => focusItem('End'))
  }
}

function onFocusOut(event: FocusEvent): void {
  if (event.relatedTarget instanceof Node && !rootRef.value?.contains(event.relatedTarget)) {
    closeMenu(false)
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null
  if (target && rootRef.value?.contains(target)) return
  closeMenu(false)
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  closeMenu(true)
}

function runAction(action: 'save' | 'restore' | 'reset'): void {
  closeMenu(true)
  if (action === 'save') emit('save')
  else if (action === 'restore') emit('restore')
  else emit('reset')
}

onBeforeUnmount(() => {
  detachListeners()
})
</script>

<template>
  <div
    ref="rootRef"
    class="calc-preset-menu"
    data-testid="calc-preset-menu-root"
    @keydown="navigateMenu"
    @focusout="onFocusOut"
  >
    <button
      ref="triggerRef"
      type="button"
      class="calc-preset-trigger"
      :class="{ 'is-open': open, 'has-preset': hasPreset }"
      aria-haspopup="menu"
      :aria-expanded="open"
      data-testid="calc-preset-menu-trigger"
      @click="toggleMenu"
    >
      <span
        v-if="hasPreset"
        class="preset-dot"
        data-testid="calc-preset-dot"
        aria-hidden="true"
      ></span>
      <span>{{ t('calculator.preset') }}</span>
      <span class="preset-caret" aria-hidden="true">▾</span>
    </button>
    <span v-if="!open" class="sr-only" role="status" data-testid="calc-preset-status">{{
      status
    }}</span>

    <div
      v-if="open"
      class="calc-preset-dropdown"
      role="menu"
      :aria-label="t('calculator.parameter-preset-actions')"
      data-testid="calc-preset-menu"
    >
      <div class="preset-menu-status" role="status" data-testid="calc-preset-status">{{
        status
      }}</div>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="preset-menu-item"
        data-testid="calc-preset-save"
        @click="runAction('save')"
      >
        {{ t('calculator.save-current-preset') }}
      </button>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="preset-menu-item"
        :disabled="!canRestore"
        data-testid="calc-preset-restore"
        @click="runAction('restore')"
      >
        {{ t('calculator.restore-preset') }}
      </button>
      <button
        v-if="showReset"
        type="button"
        role="menuitem"
        tabindex="-1"
        class="preset-menu-item is-reset"
        data-testid="calc-preset-reset"
        @click="runAction('reset')"
      >
        {{ t('calculator.reset-defaults') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.calc-preset-menu {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.calc-preset-trigger {
  display: inline-flex;
  height: 30px;
  padding: 0 10px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  white-space: nowrap;
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.14s,
    border-color 0.14s,
    color 0.14s;
  appearance: none;
  align-items: center;
  gap: 6px;
}

.calc-preset-trigger:hover {
  background: var(--tool-wb-hover);
  border-color: var(--tool-wb-control-border);
}

.calc-preset-trigger.is-open {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected);
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.calc-preset-trigger:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.preset-dot {
  width: 6px;
  height: 6px;
  background: var(--tool-wb-accent, var(--el-color-primary));
  border-radius: 50%;
  flex: none;
}

.preset-caret {
  font-size: 11px;
  line-height: 1;
  color: var(--tool-wb-text-muted, var(--el-text-color-secondary));
}

.calc-preset-trigger.is-open .preset-caret {
  color: inherit;
}

.calc-preset-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  display: flex;
  min-width: 184px;
  padding: 6px;
  background: var(--tool-wb-raised);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card);
  box-shadow: var(--tool-wb-shadow-overlay);
  flex-direction: column;
  gap: 2px;
}

.preset-menu-status {
  padding: 5px 8px 7px;
  margin-bottom: 3px;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--tool-wb-text-muted, var(--el-text-color-secondary));
  border-bottom: 1px solid var(--tool-wb-border);
}

.preset-menu-item {
  width: 100%;
  padding: 7px 10px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.12s,
    color 0.12s;
  appearance: none;
}

.preset-menu-item:hover:not(:disabled) {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover);
}

.preset-menu-item:disabled {
  color: var(--el-text-color-disabled, var(--tool-wb-text-muted));
  cursor: not-allowed;
  opacity: 0.58;
}

.preset-menu-item.is-reset {
  padding-top: 8px;
  margin-top: 2px;
  border-top: 1px solid var(--tool-wb-border);
  border-top-right-radius: 0;
  border-top-left-radius: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
