<script setup lang="ts">
/**
 * 工具台外壳组件（Workspace Shell）
 *
 * 左侧 Workspace Sidebar/Rail（物料选型 / 电路计算 / 通讯调试 + 底部系统设置），
 * 顶栏自定义窗口控制区承载全局 Ctrl+K 命令入口胶囊，
 * 右侧内容区（el-scrollbar 统一滚动，单一 RouterView）。
 * 所有 /tools/* 页面共享此布局；导航只呈现原 toolRegistry，不改注册顺序。
 *
 * 生命周期例外：仅「物料选型 ↔ 全局设置」往返保留原 PartSelectionTool 实例
 * （限定 `include` 且可驱逐的 KeepAlive），离开到其它工具立即淘汰页面实例；不做全 RouterView 永久缓存。
 * 被淘汰的只是页面实例；Worker/Workspace/Application/运行任务由应用级
 * `features/materials/application-service.ts` 唯一 owner 持有，普通导航不取消或释放，不用全路由缓存替代领域生命周期。
 *
 * 折叠与呈现：
 * - >1280：外层侧栏可展开(208px)或手动折叠(64px)，偏好保存在本挂载会话；
 * - ≤1280：外层侧栏强制 Rail(64px)，点「展开导航」以 208px 覆盖面板呈现（不挤压内容），
 *   关闭/Escape/选定后回到 Rail，焦点回到触发按钮；
 * - 电路计算画布内左侧分组目录：>1080 在画布左侧以 196px 固定列呈现（与右侧独立滚动区以 1px 竖线分隔）；
 *   ≤1080 自动收起为页头标题左侧的内联目录按钮，点击滑出画布覆盖层抽屉（Esc / 遮罩 / 选中后自动关闭）。
 *
 * 折叠/展开/resize 均不导航、不重建 RouterView、不改 query、不清空子页状态。
 */
import { ref, computed, watch, inject, provide, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toolRegistry } from '@/app/router/registry'
import { DEFAULT_TOOL_ROUTE } from '@/app/router/paths'
import { SETTINGS_ENTRY } from '@/app/router/settings-navigation'
import { useFilteredTools } from './usePermissionGuard'
import { openToolSearchKey, toolSearchVisibleKey } from './useGlobalShortcuts'
import {
  buildCalculatorNavGroups,
  buildWorkspaces,
  calculatorNavDrawerKey,
  resolveActiveNav
} from './navigation/workspaceNav'
import { resolveConverterSubmode } from '@/features/calculator/converter-mode'
import WindowTitleBar from './WindowTitleBar.vue'
import WorkspaceSidebar from './navigation/WorkspaceSidebar.vue'
import CalculatorCanvasNav from '@/features/calculator/CalculatorCanvasNav.vue'

defineOptions({ name: 'ToolShell' })

const route = useRoute()
const router = useRouter()
const openSearch = inject(openToolSearchKey, undefined)

const availableTools = useFilteredTools(toolRegistry)
const workspaces = computed(() => buildWorkspaces(availableTools.value))
const calculatorNavGroups = computed(() => buildCalculatorNavGroups(availableTools.value))
const activeNav = computed(() =>
  resolveActiveNav(
    availableTools.value,
    route.matched.find((record) => record.meta.toolId)?.path ?? ''
  )
)
const isCircuitCalcWorkspace = computed(() => activeNav.value.workspaceId === 'buck-calculator')
/** 运行期最近使用的计算器路由（感知 Buck/Boost 快速纹波子模式，仅本会话内存记忆，重启恢复默认 Buck） */
const DEFAULT_CIRCUIT_CALC_ROUTE = '/tools/circuit-calc/buck'
const lastCircuitCalcRoute = ref(DEFAULT_CIRCUIT_CALC_ROUTE)
watch(
  () => [activeNav.value.workspaceId, route.path, route.query.mode] as const,
  ([workspaceId, currentPath, rawMode]) => {
    if (workspaceId === 'buck-calculator' && currentPath) {
      const supportsRippleSubmode =
        currentPath === '/tools/circuit-calc/buck' || currentPath === '/tools/circuit-calc/boost'
      const submode = supportsRippleSubmode ? resolveConverterSubmode(rawMode) : 'design'
      lastCircuitCalcRoute.value = submode === 'ripple' ? `${currentPath}?mode=ripple` : currentPath
    }
  },
  { immediate: true }
)
/** 系统设置页激活态（来自 route，不独立保存） */
const settingsActive = computed(() => route.path === SETTINGS_ENTRY.route)
/** 设置往返返回原完整应用内路由；直接进入设置回到物料选型。 */
const settingsReturnRoute = ref(DEFAULT_TOOL_ROUTE)
watch(
  () => route.fullPath,
  (_next, previous) => {
    if (calcDrawerOpen.value) closeCalcDrawer(false)
    if (
      settingsActive.value &&
      previous &&
      router.resolve(previous).matched.some((record) => record.meta.toolId)
    ) {
      settingsReturnRoute.value = previous
    }
  }
)

/**
 * 生命周期例外：仅「物料选型 ↔ 全局设置」往返保留原 PartSelectionTool 页面实例 /
 * 草稿；离开到其它工具（计算器/串口）即被淘汰。
 *
 * 实现为限定 `include` 且可驱逐的 KeepAlive：仅在物料页或设置页时为 `['PartSelectionTool']`，
 * 其它路由下 include 变为空 → Vue KeepAlive 立即 prune 掉缓存的页面实例；不做全 RouterView 永久缓存。
 * 页面淘汰只解绑订阅，不释放 Worker/Workspace 与在途任务（F09 应用级 owner，见 features/materials/application-service.ts）。
 */
const MATERIAL_ROUTE = DEFAULT_TOOL_ROUTE
const RETAINED_COMPONENT = 'PartSelectionTool'
const keepAliveInclude = computed<string[]>(() =>
  route.path === MATERIAL_ROUTE || route.path === SETTINGS_ENTRY.route ? [RETAINED_COMPONENT] : []
)

// ── 折叠 / 窄窗状态（不持久化，不新增全局 store） ──
const sidebarCollapsed = ref(false)
const overlayOpen = ref(false)
const isNarrow = ref(false)
const isCalcCompact = ref(false)
const calcDrawerOpen = ref(false)
let calcDrawerTriggerEl: HTMLButtonElement | null = null
let escapeListening = false
const sidebarRef = ref<InstanceType<typeof WorkspaceSidebar>>()

/** 以 $bp-narrow(1280) 为界：≤1280 强制外层 Rail；以 $bp-calc-nav(1080) 为界：≤1080 收起计算器左侧目录 */
let mediaQuery: MediaQueryList | null = null
let calcCompactQuery: MediaQueryList | null = null

function syncEscapeListener() {
  if (typeof window === 'undefined') return
  const needed = overlayOpen.value || calcDrawerOpen.value
  if (needed && !escapeListening) {
    window.addEventListener('keydown', onKeydown)
    escapeListening = true
  } else if (!needed && escapeListening) {
    window.removeEventListener('keydown', onKeydown)
    escapeListening = false
  }
}

function syncNarrow(matches: boolean) {
  isNarrow.value = matches
  if (!matches && overlayOpen.value) closeOverlay()
}

function syncCalcCompact(matches: boolean) {
  isCalcCompact.value = matches
  if (!matches && calcDrawerOpen.value) closeCalcDrawer(false)
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(max-width: 1280px)')
    syncNarrow(mediaQuery.matches)
    mediaQuery.addEventListener?.('change', onMediaChange)

    calcCompactQuery = window.matchMedia('(max-width: 1080px)')
    syncCalcCompact(calcCompactQuery.matches)
    calcCompactQuery.addEventListener?.('change', onCalcCompactChange)
  }
})

onUnmounted(() => {
  mediaQuery?.removeEventListener?.('change', onMediaChange)
  calcCompactQuery?.removeEventListener?.('change', onCalcCompactChange)
  if (typeof window !== 'undefined' && escapeListening) {
    window.removeEventListener('keydown', onKeydown)
    escapeListening = false
  }
})

function onMediaChange(event: MediaQueryListEvent) {
  syncNarrow(event.matches)
}

function onCalcCompactChange(event: MediaQueryListEvent) {
  syncCalcCompact(event.matches)
}

/** Rail 呈现：窄窗恒 Rail；宽窗取决于手动折叠 */
const rail = computed(() => isNarrow.value || sidebarCollapsed.value)
const overlayVisible = computed(() => isNarrow.value && overlayOpen.value)
const calcNavSidebarVisible = computed(
  () => isCircuitCalcWorkspace.value && !isCalcCompact.value
)
const calcNavDrawerVisible = computed(
  () => isCircuitCalcWorkspace.value && isCalcCompact.value && calcDrawerOpen.value
)

const searchVisible = inject(toolSearchVisibleKey, undefined)
if (searchVisible) {
  watch(searchVisible, (visible) => {
    if (visible && calcDrawerOpen.value) closeCalcDrawer(true)
  }, { flush: 'sync' })
}

function toggleSidebar() {
  if (isNarrow.value) {
    if (overlayOpen.value) closeOverlay()
    else openOverlay()
  } else {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }
}

function openOverlay() {
  if (calcDrawerOpen.value) closeCalcDrawer(false)
  overlayOpen.value = true
  syncEscapeListener()
}

function closeOverlay(restoreFocus = true) {
  overlayOpen.value = false
  syncEscapeListener()
  if (restoreFocus) {
    const toggle = sidebarRef.value?.$el?.querySelector?.('.ws-toggle') as HTMLElement | undefined
    toggle?.focus?.()
  }
}

function openCalcDrawer() {
  if (!isCircuitCalcWorkspace.value || !isCalcCompact.value) return
  if (overlayOpen.value) closeOverlay(false)
  calcDrawerOpen.value = true
  syncEscapeListener()
}

function closeCalcDrawer(restoreFocus = false) {
  calcDrawerOpen.value = false
  syncEscapeListener()
  if (restoreFocus) {
    calcDrawerTriggerEl?.focus?.()
  }
}

function toggleCalcDrawer() {
  if (calcDrawerOpen.value) closeCalcDrawer(true)
  else openCalcDrawer()
}

provide(calculatorNavDrawerKey, {
  compact: computed(() => isCircuitCalcWorkspace.value && isCalcCompact.value),
  open: calcNavDrawerVisible,
  toggle: toggleCalcDrawer,
  close: () => closeCalcDrawer(true),
  registerTrigger: (el) => {
    calcDrawerTriggerEl = el
  }
})

function showSearch() {
  if (overlayVisible.value) closeOverlay(false)
  if (calcDrawerOpen.value) closeCalcDrawer(false)
  openSearch?.()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (overlayOpen.value) {
    event.stopPropagation()
    closeOverlay(true)
  } else if (calcNavDrawerVisible.value) {
    event.stopPropagation()
    closeCalcDrawer(true)
  }
}

function workspaceIdForPath(targetPath: string): string | null {
  const resolved = router.resolve(targetPath)
  const matchedPath = resolved.matched.find((record) => record.meta.toolId)?.path ?? resolved.path
  return resolveActiveNav(availableTools.value, matchedPath).workspaceId
}

function navigateTo(path: string) {
  const targetWorkspaceId = workspaceIdForPath(path)
  // 优先级 1：从设置回到原工作区时恢复完整来源路由（含 query，高于最近使用计算器记忆）。
  if (settingsActive.value) {
    const previous = settingsReturnRoute.value
    if (
      router.resolve(previous).path === path ||
      (targetWorkspaceId !== null && workspaceIdForPath(previous) === targetWorkspaceId)
    ) {
      router.push(previous)
      if (overlayVisible.value) closeOverlay()
      return
    }
  }
  // 优先级 2：切回电路计算工作区时，优先恢复本轮会话最近使用的计算器（含子模式）。
  if (targetWorkspaceId === 'buck-calculator') {
    const remembered = lastCircuitCalcRoute.value
    const rememberedPath = router.resolve(remembered).path
    const hasRemembered = availableTools.value.some((tool) => tool.route === rememberedPath)
    router.push(hasRemembered ? remembered : path)
    if (overlayVisible.value) closeOverlay()
    return
  }
  router.push(path)
  // 窄窗覆盖面板：选定目标后回 Rail
  if (overlayVisible.value) closeOverlay()
}

function selectCalculator(routePath: string) {
  const navigated = route.path !== routePath
  if (navigated) {
    router.push(routePath)
  }
  if (calcDrawerOpen.value) {
    closeCalcDrawer(!navigated)
  }
}
</script>

<template>
  <div
    class="tool-shell tool-wb"
    :class="{ 'is-narrow': isNarrow, 'is-rail': rail, 'overlay-open': overlayVisible }"
  >
    <WorkspaceSidebar
      ref="sidebarRef"
      :workspaces="workspaces"
      :active-workspace-id="activeNav.workspaceId"
      :active-tool-id="activeNav.toolId"
      :collapsed="rail && !overlayVisible"
      :overlay="overlayVisible"
      :settings-active="settingsActive"
      @toggle="toggleSidebar"
      @navigate="navigateTo"
      @close="closeOverlay(true)"
    />

    <!-- 覆盖面板背板 + Rail 占位：仅窄窗覆盖态出现（不挤压内容宽度） -->
    <div v-if="overlayVisible" class="ws-rail-spacer" aria-hidden="true"></div>
    <div v-if="overlayVisible" class="ws-scrim" @click="closeOverlay(true)"></div>

    <!-- ── 内容区（单一 RouterView；限定 include 且可驱逐的 KeepAlive，仅保留物料页往返） ── -->
    <main class="tool-content">
      <WindowTitleBar @search="showSearch" />
      <div class="tool-canvas" :class="{ 'has-calc-sidebar': calcNavSidebarVisible }">
        <CalculatorCanvasNav
          v-if="calcNavSidebarVisible"
          mode="sidebar"
          :groups="calculatorNavGroups"
          :active-tool-id="activeNav.toolId"
          @select="selectCalculator"
        />
        <Transition name="calc-drawer-scrim">
          <div
            v-if="calcNavDrawerVisible"
            class="calc-nav-scrim"
            data-testid="calc-nav-drawer-scrim"
            @click="closeCalcDrawer(true)"
          ></div>
        </Transition>
        <Transition name="calc-drawer-slide">
          <CalculatorCanvasNav
            v-if="calcNavDrawerVisible"
            mode="drawer"
            :groups="calculatorNavGroups"
            :active-tool-id="activeNav.toolId"
            @select="selectCalculator"
            @close="closeCalcDrawer(true)"
          />
        </Transition>
        <el-scrollbar class="tool-content-scroll">
          <RouterView v-slot="{ Component }">
            <KeepAlive :include="keepAliveInclude">
              <component :is="Component" />
            </KeepAlive>
          </RouterView>
        </el-scrollbar>
      </div>
    </main>
  </div>
</template>

<style scoped>
.tool-shell {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--tool-wb-navigation);
}

/* ── 内容区 ─────────────────────────────── */
.tool-content {
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  flex: 1;
  flex-direction: column;
}

.tool-canvas {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--tool-wb-canvas);
  border-top-left-radius: 24px;
  box-shadow: -2px -2px 12px rgb(0 0 0 / 5%);
  flex: 1;
  flex-direction: row;
}

.tool-content-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--tool-wb-canvas);
}

/* 半屏（≤1080px）计算器目录覆盖层遮罩与滑出过渡 */
.calc-nav-scrim {
  position: absolute;
  z-index: 1500;
  background: rgb(0 0 0 / 26%);
  inset: 0;
}

:global(html.dark) .calc-nav-scrim {
  background: rgb(0 0 0 / 48%);
}

.calc-drawer-scrim-enter-active,
.calc-drawer-scrim-leave-active {
  transition: opacity 0.18s ease;
}

.calc-drawer-scrim-enter-from,
.calc-drawer-scrim-leave-to {
  opacity: 0;
}

.calc-drawer-slide-enter-active,
.calc-drawer-slide-leave-active {
  transition: transform 0.18s ease, opacity 0.18s ease;
}

.calc-drawer-slide-enter-from,
.calc-drawer-slide-leave-to {
  opacity: 0;
  transform: translateX(-16px);
}

/* 覆盖面板背板：绝对定位，不改变内容宽度 */
.ws-scrim {
  position: absolute;
  z-index: 1999;
  background: rgb(0 0 0 / 28%);
  inset: 0;
}

/* 覆盖态的 Rail 占位：把侧栏从流中脱出后仍保持内容可用宽度不变 */
.ws-rail-spacer {
  width: 64px;
  flex: 0 0 64px;

}
</style>
