<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { onMounted, onUnmounted, ref } from 'vue'
import { Search } from '@element-plus/icons-vue'
import { getCurrentWindow } from '@tauri-apps/api/window'

const emit = defineEmits<{
  (e: 'search'): void
}>()

const desktop = '__TAURI_INTERNALS__' in window ? getCurrentWindow() : null
const maximized = ref(false)
// 边缘仅发起原生缩放，坐标、DPI 和贴靠由窗口系统处理。
const edges = [
  'North',
  'East',
  'South',
  'West',
  'NorthWest',
  'NorthEast',
  'SouthWest',
  'SouthEast'
] as const

async function syncWindow() {
  if (!desktop) return
  maximized.value = await desktop.isMaximized()
}

function startResize(edge: (typeof edges)[number]) {
  const active = document.activeElement
  if (
    active instanceof HTMLElement &&
    !active.matches('input, textarea, select, [contenteditable]')
  ) {
    active.blur()
  }
  window.dispatchEvent(new CustomEvent('derate:window-resize-start'))
  void desktop?.startResizeDragging(edge)
}

onMounted(() => {
  void syncWindow()
  window.addEventListener('resize', syncWindow)
})
onUnmounted(() => window.removeEventListener('resize', syncWindow))
</script>

<template>
  <header class="window-titlebar" data-tauri-drag-region>
    <div class="titlebar-drag-spacer" data-tauri-drag-region></div>
    <button
      type="button"
      class="titlebar-search"
      data-testid="titlebar-search"
      :aria-label="t('app.tool-search')"
      aria-keyshortcuts="Control+K Meta+K"
      @click="emit('search')"
    >
      <el-icon class="titlebar-search-icon" aria-hidden="true"><Search /></el-icon>
      <span class="titlebar-search-label">{{ t('app.search-or-command') }}</span>
      <kbd class="titlebar-search-key" aria-hidden="true">Ctrl K</kbd>
    </button>
    <div class="titlebar-drag-spacer" data-tauri-drag-region></div>
    <div class="window-controls">
      <button
        type="button"
        class="window-control"
        :aria-label="t('app.minimize')"
        @click="desktop?.minimize()"
      >
        <svg viewBox="0 0 12 12"><path d="M1 6.5h10" /></svg>
      </button>
      <button
        type="button"
        class="window-control"
        :aria-label="maximized ? t('app.restore-window') : t('app.maximize-window')"
        @click="desktop?.toggleMaximize()"
      >
        <svg viewBox="0 0 12 12">
          <path v-if="maximized" d="M3.5 3.5v-2h7v7h-2M1.5 3.5h7v7h-7z" />
          <path v-else d="M1.5 1.5h9v9h-9z" />
        </svg>
      </button>
      <button
        type="button"
        class="window-control window-close"
        :aria-label="t('app.close-window')"
        @click="desktop?.close()"
      >
        <svg viewBox="0 0 12 12"><path d="m1 1 10 10M1 11 11 1" /></svg>
      </button>
    </div>
  </header>
  <Teleport v-if="desktop && !maximized" to="body">
    <div
      v-for="edge in edges"
      :key="edge"
      class="window-edge"
      :class="edge"
      aria-hidden="true"
      @mousedown.left.stop.prevent="startResize(edge)"
    ></div>
  </Teleport>
</template>

<style scoped>
.window-titlebar {
  display: flex;
  align-items: center;
  flex: 0 0 var(--tool-titlebar-height);
  min-width: 0;
  user-select: none;
}

.titlebar-drag-spacer {
  height: 100%;
  min-width: 24px;
  flex: 1 1 24px;
}

.titlebar-search {
  display: inline-flex;
  width: clamp(180px, 28vw, 280px);
  height: 28px;
  min-width: 0;
  padding: 0 10px 0 12px;
  font-size: 12.5px;
  line-height: 1;
  color: var(--tool-wb-text-secondary);
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-pill);
  transition:
    background-color 0.15s,
    border-color 0.15s,
    color 0.15s;
  align-items: center;
  gap: 8px;
  flex: 0 1 auto;
}

.titlebar-search:hover {
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-hover);
  border-color: var(--tool-wb-control-border);
}

.titlebar-search:focus-visible {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: 2px;
}

.titlebar-search-icon {
  font-size: 14px;
  flex-shrink: 0;
}

.titlebar-search-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.titlebar-search-key {
  padding: 3px 6px;
  margin-left: auto;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  color: var(--tool-wb-text-muted);
  background: var(--tool-wb-navigation);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm);
  flex-shrink: 0;
}

.window-controls {
  display: flex;
  align-items: stretch;
  height: 100%;
  flex-shrink: 0;
}

.window-control {
  display: grid;
  width: 46px;
  height: 100%;
  color: var(--tool-wb-text-primary);
  cursor: pointer;
  background: transparent;
  border: 0;
  place-items: center;
}

.window-control:hover {
  background: var(--tool-wb-selected);
}

.window-control:focus-visible {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: -4px;
}

.window-close:hover {
  color: white;
  background: var(--tool-wb-danger);
}

.window-control svg {
  width: 12px;
  height: 12px;
  stroke: currentcolor;
  fill: none;
}

.window-edge {
  position: fixed;
  z-index: 10000;
}

.North,
.South {
  right: 0;
  left: 0;
  height: 4px;
  cursor: ns-resize;
}

.West,
.East {
  top: 0;
  bottom: 0;
  width: 4px;
  cursor: ew-resize;
}

.NorthWest,
.NorthEast,
.SouthWest,
.SouthEast {
  width: 8px;
  height: 8px;
  cursor: nwse-resize;
}

.NorthEast,
.SouthWest {
  cursor: nesw-resize;
}

.North,
.NorthEast,
.NorthWest {
  top: 0;
}

.South,
.SouthEast,
.SouthWest {
  bottom: 0;
}

.East,
.NorthEast,
.SouthEast {
  right: 0;
}

.West,
.NorthWest,
.SouthWest {
  left: 0;
}
</style>
