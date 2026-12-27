<script setup lang="ts">
/**
 * 工作台导航侧栏（UI-1 §10.3/§10.4）。
 *
 * 单一呈现组件：展开 208px / Rail 64px；窄窗由父级以 `overlay` 方式覆盖呈现（不挤压内容）。
 * 只投影 props，不持有路由或业务状态；导航通过 `navigate` 事件回传目标路由。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { tr, t } from '@/composables/useLocale'
import { Fold, Expand, Close } from '@element-plus/icons-vue'
import ToolIcon from '@/components/ui/ToolIcon.vue'
import { workspaceTargetRoute, type WorkspaceDef } from './workspaceNav'
// 系统设置入口（同一 router 定义；非工具 registry 项）
import { SETTINGS_ENTRY } from '@/app/router/settings-navigation'

const props = withDefaults(
  defineProps<{
    workspaces: WorkspaceDef[]
    activeWorkspaceId: string | null
    activeToolId?: string | null
    /** Rail（64px）渲染 */
    collapsed: boolean
    /** 窄窗覆盖面板呈现 */
    overlay: boolean
    /** 当前路由是否位于独立系统设置页（激活态来自 route，不独立保存 active） */
    settingsActive?: boolean
  }>(),
  { activeToolId: null, settingsActive: false }
)

const emit = defineEmits<{
  (e: 'toggle'): void
  (e: 'navigate', route: string): void
  (e: 'close'): void
}>()

// 带 aria-expanded 的按钮用外层 span 接收 Tooltip，避免组件覆盖按钮的展开状态。
const railTooltip = {
  trigger: ['hover', 'focus'] as ('hover' | 'focus')[],
  triggerKeys: [],
  popperClass: 'ws-rail-tooltip',
  placement: 'right' as const,
  transition: 'ws-tooltip',
  showAfter: 250,
  hideAfter: 0
}
const expanded = computed(() => !props.collapsed)
const resizing = ref(false)
let resizeTimer: number | null = null
const tooltipDisabled = computed(() => expanded.value || resizing.value)

function clearResizeSuppression() {
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer)
    resizeTimer = null
  }
  resizing.value = false
}

function suppressTooltipForResize() {
  resizing.value = true
  if (resizeTimer !== null) window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    resizeTimer = null
    resizing.value = false
  }, 250)
}

function onWindowResize() {
  if (resizing.value || !expanded.value) suppressTooltipForResize()
}

function blurOnPointerClick(event: MouseEvent) {
  if (event.detail > 0 && event.currentTarget instanceof HTMLElement) {
    event.currentTarget.blur()
  }
}

function onToggle(event: MouseEvent) {
  clearResizeSuppression()
  blurOnPointerClick(event)
  emit('toggle')
}

function onSettingsClick(event: MouseEvent) {
  blurOnPointerClick(event)
  emit('navigate', SETTINGS_ENTRY.route)
}

onMounted(() => {
  window.addEventListener('derate:window-resize-start', suppressTooltipForResize)
  window.addEventListener('resize', onWindowResize)
})

onUnmounted(() => {
  window.removeEventListener('derate:window-resize-start', suppressTooltipForResize)
  window.removeEventListener('resize', onWindowResize)
  clearResizeSuppression()
})
const appTitle = import.meta.env.VITE_APP_TITLE?.trim() || 'Derate'
const toggleLabel = computed(() =>
  props.overlay
    ? t('app.close-navigation')
    : props.collapsed
      ? t('app.expand-navigation')
      : t('app.collapse-navigation')
)

function workspaceLabel(workspace: WorkspaceDef): string {
  return tr(
    workspace.label,
    (
      {
        'part-selection': 'Part selection',
        'buck-calculator': 'Circuit calculators',
        'serial-port': 'Serial communication'
      } as Record<string, string>
    )[workspace.id] ?? workspace.label
  )
}

function onWorkspace(workspace: WorkspaceDef, event: MouseEvent) {
  blurOnPointerClick(event)
  // 点击已激活 Workspace 不导航、不重置 query
  if (workspace.id === props.activeWorkspaceId) {
    if (props.overlay) emit('close')
    return
  }
  const target = workspaceTargetRoute(workspace)
  if (target) emit('navigate', target)
}
</script>

<template>
  <aside
    class="ws-sidebar"
    :class="{ 'ws-sidebar--rail': collapsed, 'ws-sidebar--overlay': overlay }"
    :aria-label="t('app.workbench-navigation')"
  >
    <div class="ws-header" data-tauri-drag-region>
      <el-tooltip v-bind="railTooltip" :content="toggleLabel" :disabled="tooltipDisabled">
        <span class="ws-tooltip-trigger">
          <button
            type="button"
            class="ws-toggle"
            :aria-label="toggleLabel"
            :aria-expanded="expanded"
            @click="onToggle"
          >
            <el-icon class="ws-item-icon"
              ><Close v-if="overlay" /><Expand v-else-if="collapsed" /><Fold v-else
            /></el-icon>
          </button>
        </span>
      </el-tooltip>
      <span v-if="expanded" class="ws-title" data-tauri-drag-region>
        <img src="@/assets/chip.svg" alt="" draggable="false" />{{ appTitle }}
      </span>
    </div>

    <el-scrollbar class="ws-scroll">
      <nav class="ws-nav">
        <!-- 三个一级 Workspace（纯一级导航，无二级展开与折叠态弹出浮层） -->
        <div v-for="workspace in workspaces" :key="workspace.id" class="ws-group">
          <el-tooltip
            :content="workspaceLabel(workspace)"
            :disabled="tooltipDisabled"
            v-bind="railTooltip"
          >
            <button
              type="button"
              class="ws-item"
              :class="{
                'ws-item--active': workspace.id === activeWorkspaceId,
                'ws-item--unavailable': !workspaceTargetRoute(workspace)
              }"
              :aria-current="workspace.id === activeWorkspaceId ? 'page' : undefined"
              :aria-label="workspaceLabel(workspace)"
              :disabled="!workspaceTargetRoute(workspace)"
              @click="onWorkspace(workspace, $event)"
            >
              <ToolIcon
                class="ws-item-icon"
                :icon="workspace.icon"
                :name="workspaceLabel(workspace)"
              />
              <span v-if="expanded" class="ws-item-label">{{ workspaceLabel(workspace) }}</span>
            </button>
          </el-tooltip>
        </div>
      </nav>
    </el-scrollbar>

    <!-- 底部系统设置入口：展开态显示齿轮图标与「设置」文字，Rail 态仅保留图标并通过 tooltip 提示。 -->
    <div class="ws-footer">
      <el-tooltip
        :content="tr(SETTINGS_ENTRY.label, 'Settings')"
        :disabled="tooltipDisabled"
        v-bind="railTooltip"
      >
        <button
          type="button"
          class="ws-item ws-settings"
          :class="{ 'ws-item--active': settingsActive }"
          :aria-current="settingsActive ? 'page' : undefined"
          :aria-label="tr(SETTINGS_ENTRY.label, 'Settings')"
          @click="onSettingsClick"
        >
          <ToolIcon
            class="ws-item-icon"
            :icon="SETTINGS_ENTRY.icon"
            :name="tr(SETTINGS_ENTRY.label, 'Settings')"
          />
          <span v-if="expanded" class="ws-item-label">{{
            tr(SETTINGS_ENTRY.label, 'Settings')
          }}</span>
        </button>
      </el-tooltip>
    </div>
  </aside>
</template>

<style scoped>
.ws-sidebar {
  display: flex;
  width: 208px;
  min-height: 0;
  overflow: hidden;
  background: var(--tool-wb-navigation);
  flex: 0 0 208px;
  flex-direction: column;
}

.ws-sidebar--rail {
  width: 64px;
  flex-basis: 64px;
}

.ws-sidebar--overlay {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 2000;
  width: 208px;
  box-shadow: var(--tool-shadow-card, 0 2px 12px rgb(0 0 0 / 12%));
  flex-basis: auto;
}

.ws-header {
  display: flex;
  align-items: center;
  gap: 12px;
  height: var(--tool-titlebar-height);
  padding-inline: 12px;
  flex-shrink: 0;
}

.ws-sidebar--rail .ws-header,
.ws-sidebar--rail .ws-item {
  justify-content: center;
  padding-inline: 0;
}

.ws-sidebar--rail .ws-item--active {
  box-shadow: inset 0 0 0 1px currentcolor;
}

.ws-sidebar--rail .ws-item--active::before {
  content: none;
}

.ws-title img {
  width: 24px;
  height: 24px;
  pointer-events: none;
}

.ws-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  white-space: nowrap;
}

.ws-tooltip-trigger {
  display: flex;
}

.ws-toggle {
  display: inline-flex;
  padding: 4px;
  color: var(--tool-wb-text-secondary);
  cursor: pointer;
  background: transparent;
  border: none;
  border-radius: var(--tool-radius-sm);
  align-items: center;
  flex-shrink: 0;
}

.ws-toggle:hover {
  color: var(--tool-wb-accent);
  background: var(--tool-wb-hover);
}

.ws-toggle:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.ws-scroll {
  flex: 1;
  min-height: 0;
}

.ws-footer {
  flex-shrink: 0;
  padding: 6px;
}

.ws-item {
  position: relative;
}

.ws-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
}

.ws-group {
  display: flex;
  flex-direction: column;
}

.ws-item {
  display: flex;
  width: 100%;
  padding: 8px 10px;
  font-size: 14px;
  color: var(--tool-wb-text-primary);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: none;
  border-radius: var(--tool-radius-sm);
  align-items: center;
  gap: 10px;
}

.ws-item:hover {
  background: var(--tool-wb-hover);
}

.ws-item:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}

.ws-item--active {
  font-weight: 600;
  color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
  box-shadow: inset 2px 0 var(--tool-wb-accent);
}

.ws-item--active::before {
  position: absolute;
  left: 3px;
  font-size: 8px;
  color: var(--tool-wb-accent);

  /* 非纯颜色选中标记（可访问性，§10.3） */
  content: '●';
}

.ws-item--unavailable {
  cursor: default;
  opacity: 0.5;
}

.ws-item-icon {
  display: inline-flex;
  font-size: 20px;
  flex-shrink: 0;
}

.ws-item-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>

<!--
  Rail 悬浮提示 popper 由 Element Plus 挂载到 body，scoped 样式无法命中，故用独立非 scoped 块。
  提示仅为视觉信息，**必须不拦截指针事件**：popper 及其箭头在 Rail(64px) 下会与相邻 Workspace
  项重叠，若保持 pointer-events:auto 会吞掉对相邻项的点击，导致点击“无导航效果”
  （真实 Tauri 1280×800 → 客户端 1164×710 → is-narrow → Rail 时高频出现）。
-->
<style>
/* 切换到相邻入口时立即撤下旧提示，避免淡出期间两条提示重叠。 */
.ws-rail-tooltip.ws-tooltip-leave-active {
  visibility: hidden;
}

.ws-rail-tooltip,
.ws-rail-tooltip * {
  pointer-events: none;
}
</style>
