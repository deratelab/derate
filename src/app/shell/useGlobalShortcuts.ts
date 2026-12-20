/**
 * 全局快捷键
 *
 * - Ctrl+K / Meta+K：唤起 / 关闭工具搜索弹窗（el-dialog + 键盘导航）
 * - 弹窗打开时：↑ / ↓ 移动选中、Enter 跳转、Esc 关闭（el-dialog 默认行为）
 * - Ctrl+1..5：按 toolRegistry 顺序快速切换前 5 个工具
 *
 * 挂载：DesktopApp.vue setup 中调用一次，内部在 onMounted 绑定 window keydown。
 */
import { ref, computed, watch, onMounted, onUnmounted, provide, type InjectionKey, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { ToolCategory, type ToolModule } from '@/types/tool'
import { toolRegistry } from '../router/registry'
import { SETTINGS_ENTRY, SETTINGS_SECTIONS } from '../router/settings-navigation'
import { useFilteredTools } from './usePermissionGuard'
import { themes, setTheme, type ThemeMode } from '@/composables/useDesktopTheme'
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { openAdminWindow } from '@/composables/useAdminWindow'

export const toolSearchVisibleKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('tool-search-visible')
export const openToolSearchKey: InjectionKey<() => void> = Symbol('open-tool-search')

export type ToolSearchEntry = Pick<ToolModule, 'id' | 'name' | 'description' | 'icon' | 'route'> &
  Partial<Pick<ToolModule, 'category'>> & { keywords?: string; action?: () => void }

const settingsEntry: ToolSearchEntry = {
  id: 'desktop-settings',
  name: SETTINGS_ENTRY.title,
  icon: SETTINGS_ENTRY.icon,
  route: SETTINGS_ENTRY.route,
  description: '桌面工具台的本机设置'
}
const settingsSections: ToolSearchEntry[] = SETTINGS_SECTIONS.map((section) => ({
  id: section.id,
  name: section.label,
  description: SETTINGS_ENTRY.title,
  icon: SETTINGS_ENTRY.icon,
  route: `${SETTINGS_ENTRY.route}?section=${section.id}`,
  keywords: section.keywords
}))

const commands: ToolSearchEntry[] = [
  ...Object.entries(themes).map(([mode, label]) => ({
    id: 'theme-' + mode, name: label + '主题', description: '切换外观',
    icon: 'ep:monitor', route: '', keywords: '主题 外观 theme ' + mode,
    action: () => setTheme(mode as ThemeMode)
  })),
  ...(releaseConfig.remoteAdminUrl ? [{
    id: 'admin-window', name: '管理后台', description: '在独立窗口打开',
    icon: 'ep:office-building', route: '', action: () => void openAdminWindow()
  }] : [])
]

/** Ctrl+1..5 对应的 e.code 值 */
const QUICK_TOOL_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'] as const
export const TOOL_SEARCH_KEY = 'k'

export function quickToolShortcutLabel(index: number): string {
  const code = QUICK_TOOL_CODES[index]
  return code ? `Ctrl+${code.slice('Digit'.length)}` : ''
}

export function useQuickTools(availableTools = useFilteredTools(toolRegistry)) {
  return computed(() => availableTools.value.slice(0, QUICK_TOOL_CODES.length))
}

export function useGlobalShortcuts() {
  const router = useRouter()

  /** 可用工具（按离线兼容性过滤，工具台零鉴权） */
  const availableTools = useFilteredTools(toolRegistry)

  /** 搜索弹窗可见性 */
  const searchVisible = ref(false)
  provide(toolSearchVisibleKey, searchVisible)
  /** 搜索关键词 */
  const searchKeyword = ref('')
  /** 当前选中下标 */
  const activeIndex = ref(0)

  const converterRippleEntries: ReadonlyArray<ToolSearchEntry & { hostToolId: string }> = [
  {
    id: 'buck-ripple-estimator',
    hostToolId: 'buck-calculator',
    name: 'Buck 快速纹波验算',
    description: 'Buck 独立输出电压纹波估算（容值 + ESR / 并联电容折算）',
    icon: 'ep:monitor',
    category: ToolCategory.CIRCUIT_CALC,
    route: '/tools/circuit-calc/buck?mode=ripple',
    keywords: '纹波 ripple buck 降压 快速 验算 估算'
  },
  {
    id: 'boost-ripple-estimator',
    hostToolId: 'boost-calculator',
    name: 'Boost 快速纹波验算',
    description: 'Boost 独立输出电压纹波估算（容值 + ESR / 并联电容折算）',
    icon: 'ep:monitor',
    category: ToolCategory.CIRCUIT_CALC,
    route: '/tools/circuit-calc/boost?mode=ripple',
    keywords: '纹波 ripple boost 升压 快速 验算 估算'
  }
]

/** 设置入口与计算器子模式入口只参加搜索，数字快捷键仍来自工具注册表。 */
  const filteredTools = computed<ToolSearchEntry[]>(() => {
    const q = searchKeyword.value.trim().toLowerCase()
    const entries: ToolSearchEntry[] = [...availableTools.value, settingsEntry]
    if (!q) return entries
    const availableIds = new Set(availableTools.value.map((tool) => tool.id))
    const rippleEntries = converterRippleEntries.filter((entry) =>
      availableIds.has(entry.hostToolId)
    )
    return [...entries, ...rippleEntries, ...settingsSections, ...commands].filter(
      ({ name, description, keywords }) =>
        [name, description, keywords].some((value) => value?.toLowerCase().includes(q))
    )
  })

  /** Ctrl+1..5 快速切换的工具（注册表顺序前 5 个） */
  const quickTools = useQuickTools(availableTools)

  /** 关键词变化时回到列表首项 */
  watch(searchKeyword, () => {
    activeIndex.value = 0
  })

  /** 关闭弹窗时清空关键词与选中，避免下次打开残留 */
  watch(searchVisible, (visible) => {
    if (!visible) {
      searchKeyword.value = ''
      activeIndex.value = 0
    }
  })

  /** 上 / 下移动选中（循环） */
  function moveActive(delta: number) {
    const len = filteredTools.value.length
    if (len === 0) {
      activeIndex.value = 0
      return
    }
    activeIndex.value = (activeIndex.value + delta + len) % len
  }

  /** 跳转到指定工具并关闭弹窗 */
  function jumpToTool(tool: ToolSearchEntry) {
    searchVisible.value = false
    if (tool.action) tool.action()
    else router.push(tool.route)
  }

  /** 打开搜索弹窗 */
  function openSearch() {
    searchVisible.value = true
  }

  /** 关闭搜索弹窗 */
  function closeSearch() {
    searchVisible.value = false
  }

  /** 全局 keydown 处理（Ctrl+K / 弹窗导航 / Ctrl+1..5） */
  function handleGlobalKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    // Ctrl+K / Meta+K：唤起 / 关闭搜索
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === TOOL_SEARCH_KEY) {
      event.preventDefault()
      searchVisible.value = !searchVisible.value
      return
    }

    // 弹窗打开时的键盘导航（Esc 交由 el-dialog close-on-press-escape 关闭）
    if (searchVisible.value) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        moveActive(1)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        moveActive(-1)
        return
      }
      if (event.key === 'Enter') {
        const tool = filteredTools.value[activeIndex.value]
        if (tool) {
          event.preventDefault()
          jumpToTool(tool)
        }
        return
      }
      return
    }

    // Ctrl+1..5：快速切换工具（不含 Alt/Meta，避免与系统快捷键冲突）
    if (event.ctrlKey && !event.metaKey && !event.altKey) {
      const idx = QUICK_TOOL_CODES.indexOf(event.code as (typeof QUICK_TOOL_CODES)[number])
      if (idx >= 0 && idx < quickTools.value.length) {
        event.preventDefault()
        router.push(quickTools.value[idx].route)
      }
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', handleGlobalKeydown)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', handleGlobalKeydown)
  })

  return {
    searchVisible,
    searchKeyword,
    activeIndex,
    filteredTools,
    quickTools,
    openSearch,
    closeSearch,
    jumpToTool
  }
}
