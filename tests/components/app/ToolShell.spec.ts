// @vitest-environment jsdom
/**
 * UI-1 Workbench Shell 组件用例。
 *
 * 覆盖：三个一级 Workspace 投影与激活态派生、默认入口为物料选型、无工具目录入口、
 * 208↔64 折叠、窄窗覆盖面板与 Escape、导航事件、单 RouterView 与限定 KeepAlive、
 * Ctrl+K 搜索弹窗主题令牌作用域。
 * 仅本文件使用 jsdom；不替代真实 Edge shell 证据（见 verify-browser-workbench.cjs）。
 */
import { describe, expect, it, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, onMounted } from 'vue'
import ElementPlus from 'element-plus'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as sass from 'sass'
import ToolShell from '@/app/shell/ToolShell.vue'
import ToolSearchDialog from '@/app/shell/navigation/ToolSearchDialog.vue'
import WorkspaceSidebar from '@/app/shell/navigation/WorkspaceSidebar.vue'
import CalculatorPageLayout from '@/features/calculator/CalculatorPageLayout.vue'
import {
  buildCalculatorNavGroups,
  buildWorkspaces,
  resolveActiveNav,
  workspaceTargetRoute
} from '@/app/shell/navigation/workspaceNav'
import { toolRouter } from '@/app/router/index'
import { toolRegistry } from '@/app/router/registry'
import { DEFAULT_TOOL_ROUTE } from '@/app/router/paths'
import { SETTINGS_ENTRY } from '@/app/router/settings-navigation'
import { openToolSearchKey, useGlobalShortcuts } from '@/app/shell/useGlobalShortcuts'
import { resolveToolIcon } from '@/components/ui/icon'
import { installResizeObserver } from '../../support/dom'

// ── jsdom polyfill + 可控 matchMedia ──
installResizeObserver()

let narrowMatches = false
let calcCompactMatches = false
const mediaListeners = new Map<string, Set<(e: { matches: boolean }) => void>>()
function getMatchesForQuery(query: string): boolean {
  if (query.includes('1080')) return calcCompactMatches
  return narrowMatches
}
if (typeof window.matchMedia === 'undefined' || !('__ui1' in window.matchMedia)) {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = Object.assign(
    (query = '(max-width: 1280px)') => ({
      get matches() {
        return getMatchesForQuery(query)
      },
      media: query,
      addEventListener: (_: string, cb: (e: { matches: boolean }) => void) => {
        const set = mediaListeners.get(query) ?? new Set()
        set.add(cb)
        mediaListeners.set(query, set)
      },
      removeEventListener: (_: string, cb: (e: { matches: boolean }) => void) => {
        mediaListeners.get(query)?.delete(cb)
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null
    }),
    { __ui1: true }
  )
}

function setNarrow(matches: boolean) {
  narrowMatches = matches
  for (const [query, listeners] of mediaListeners) {
    if (!query.includes('1080')) {
      for (const cb of listeners) cb({ matches })
    }
  }
}

function setCalcCompact(matches: boolean) {
  calcCompactMatches = matches
  for (const [query, listeners] of mediaListeners) {
    if (query.includes('1080')) {
      for (const cb of listeners) cb({ matches })
    }
  }
}

function makeRouter(): Router {
  const stub = { template: '<div class="stub" />' }
  const calcStub = defineComponent({
    name: 'CalcStubPage',
    setup() {
      return () =>
        h(CalculatorPageLayout, { title: '计算器测试页' }, () =>
          h('div', { class: 'calc-stub-body' })
        )
    }
  })
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: DEFAULT_TOOL_ROUTE },
      {
        path: '/tools',
        component: { template: '<RouterView />' },
        redirect: DEFAULT_TOOL_ROUTE,
        children: [
          { path: 'part-number/selector', component: stub, meta: { toolId: 'part-selection' } },
          { path: 'circuit-calc/buck', component: calcStub, meta: { toolId: 'buck-calculator' } },
          { path: 'circuit-calc/boost', component: calcStub, meta: { toolId: 'boost-calculator' } },
          {
            path: 'circuit-calc/lc-filter',
            component: calcStub,
            meta: { toolId: 'lc-filter-calculator' }
          },
          {
            path: 'circuit-calc/rc-snubber',
            component: calcStub,
            meta: { toolId: 'rc-snubber-calculator' }
          },
          {
            path: 'circuit-calc/ripple',
            redirect: { path: '/tools/circuit-calc/buck', query: { mode: 'ripple' } }
          },
          {
            path: 'circuit-calc/class-d-lc',
            component: calcStub,
            meta: { toolId: 'class-d-lc-filter' }
          },
          { path: 'circuit-calc/ldo', component: calcStub, meta: { toolId: 'ldo-calculator' } },
          {
            path: 'circuit-calc/resistor-network',
            component: calcStub,
            meta: { toolId: 'resistor-network-calculator' }
          },
          { path: 'communication/serial-port', component: stub, meta: { toolId: 'serial-port' } },
          {
            path: 'settings',
            name: SETTINGS_ENTRY.name,
            component: stub,
            meta: { systemRoute: 'settings' }
          }
        ]
      }
    ]
  })
}

async function mountShell(path: string) {
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const wrapper = mount(ToolShell, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router] }
  })
  mountedShells.push(wrapper)
  await flushPromises()
  return { wrapper, router }
}

const itemLabels = (wrapper: Awaited<ReturnType<typeof mountShell>>['wrapper']) =>
  wrapper.findAll('.ws-item .ws-item-label').map((n) => n.text())
const activeLabels = (wrapper: Awaited<ReturnType<typeof mountShell>>['wrapper']) =>
  wrapper.findAll('.ws-item.ws-item--active').map((n) => n.text())
const mountedShells: { unmount(): void }[] = []

afterEach(() => {
  for (const wrapper of mountedShells.splice(0)) wrapper.unmount()
  setNarrow(false)
  setCalcCompact(false)
  mediaListeners.clear()
  vi.restoreAllMocks()
})

describe('导航投影（workspaceNav）', () => {
  it('三个一级 Workspace 映射到原 category/默认 tool id，且含全部工具', () => {
    const ws = buildWorkspaces(toolRegistry)
    expect(ws.map((w) => w.label)).toEqual(['物料选型', '电路计算', '通讯调试'])
    expect(ws.map((w) => w.icon)).toEqual(['ep:cpu', 'ep:odometer', 'ep:connection'])
    expect(new Set(ws.map((w) => w.icon)).size).toBe(3)
    const calc = ws.find((w) => w.id === 'circuit-calc')!
    expect(calc.category).toBe('circuit-calc')
    expect(workspaceTargetRoute(calc)).toBe('/tools/circuit-calc/buck')
    expect(calc.tools.map((t) => t.id)).toContain('boost-calculator')
    expect(calc.tools.map((t) => t.id)).toContain('ldo-calculator')
    expect(calc.tools.map((t) => t.id)).toContain('resistor-network-calculator')
    expect(toolRegistry.slice(0, 5).map((t) => t.id)).toEqual([
      'part-selection',
      'buck-calculator',
      'boost-calculator',
      'lc-filter-calculator',
      'rc-snubber-calculator'
    ])
    // 物料 Workspace 只含 part-selection（不改类别标签/默认）
    expect(ws.find((w) => w.id === 'part-selection')!.tools.map((t) => t.id)).toEqual([
      'part-selection'
    ])
  })

  it('active 由路由派生；已移除的 /tools/dashboard 与旧占位 URL 不再命中工具', () => {
    const tools = toolRegistry
    expect(resolveActiveNav(tools, '/tools/part-number/selector')).toEqual({
      workspaceId: 'part-selection',
      toolId: 'part-selection'
    })
    expect(resolveActiveNav(tools, '/tools/dashboard')).toEqual({
      workspaceId: null,
      toolId: null
    })
    expect(resolveActiveNav(tools, '/tools/circuit-calc/boost')).toEqual({
      workspaceId: 'circuit-calc',
      toolId: 'boost-calculator'
    })
    expect(resolveActiveNav(tools, '/tools/vendor/part-selector')).toEqual({
      workspaceId: null,
      toolId: null
    })
  })
})

describe('真实 toolRouter 的默认入口、未知路径与快捷键边界', () => {
  it('默认入口 / 与 /tools 统一重定向到物料选型；/tools/dashboard 与旧占位路径落到最小反馈', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    expect(DEFAULT_TOOL_ROUTE).toBe('/tools/part-number/selector')
    await toolRouter.push('/')
    expect(toolRouter.currentRoute.value.path).toBe('/tools/part-number/selector')
    await toolRouter.push('/tools')
    expect(toolRouter.currentRoute.value.path).toBe('/tools/part-number/selector')

    for (const path of [
      '/tools/dashboard',
      '/tools/communication/iic',
      '/tools/vendor/part-selector',
      '/tools/vendor/alternative',
      '/tools/vendor/datasheet'
    ]) {
      const resolved = toolRouter.resolve(path)
      expect(resolved.name, path).toBe('Tool_UnknownPath')
      expect(resolved.meta.toolId, path).toBeUndefined()
    }
    expect(toolRouter.resolve('/tools/not-registered/anything').name).toBe('Tool_UnknownPath')
  })

  it('真实工具、设置与 Ctrl+1..9 仍由 registry 派生，且不包含已取消的工具目录', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    expect(toolRouter.resolve('/tools/part-number/selector').name).toBe('Tool_part-selection')
    expect(toolRouter.resolve('/tools/communication/serial-port').name).toBe('Tool_serial-port')
    expect(toolRouter.resolve('/tools/settings').name).toBe(SETTINGS_ENTRY.name)
    expect(toolRegistry.map((tool) => tool.id)).not.toContain('dashboard')
    expect(toolRegistry.map((tool) => tool.id)).not.toContain('iic-tool')
    expect(toolRegistry.map((tool) => tool.id)).not.toContain('part-selector')

    let quickRoutes: string[] = []
    const Probe = defineComponent({
      setup() {
        quickRoutes = useGlobalShortcuts().quickTools.value.map((tool) => tool.route)
        return () => h('div')
      }
    })
    const wrapper = mount(Probe, { global: { plugins: [toolRouter] } })
    mountedShells.push(wrapper)
    expect(quickRoutes).toEqual([
      '/tools/part-number/selector',
      '/tools/circuit-calc/buck',
      '/tools/circuit-calc/boost',
      '/tools/circuit-calc/lc-filter',
      '/tools/circuit-calc/rc-snubber',
      '/tools/circuit-calc/class-d-lc',
      '/tools/circuit-calc/ldo',
      '/tools/circuit-calc/resistor-network',
      '/tools/communication/serial-port'
    ])

    await toolRouter.push('/tools/circuit-calc/buck')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '1', code: 'Digit1', ctrlKey: true, bubbles: true })
    )
    await vi.waitFor(
      () => expect(toolRouter.currentRoute.value.path).toBe('/tools/part-number/selector'),
      { timeout: 5000 }
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '9', code: 'Digit9', ctrlKey: true, bubbles: true })
    )
    await vi.waitFor(
      () => expect(toolRouter.currentRoute.value.path).toBe('/tools/communication/serial-port'),
      { timeout: 5000 }
    )
  })
})

describe('ToolShell 呈现与交互', () => {
  it('Rail 的提示不拦截按钮原生 Enter / Space 激活', async () => {
    const wrapper = mount(WorkspaceSidebar, {
      props: {
        workspaces: buildWorkspaces(toolRegistry),
        activeWorkspaceId: null,
        activeToolId: null,
        collapsed: true,
        overlay: false
      },
      global: { plugins: [ElementPlus] }
    })
    mountedShells.push(wrapper)
    for (const [key, code] of [
      ['Enter', 'Enter'],
      [' ', 'Space']
    ]) {
      const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true })
      wrapper.get('.ws-item[aria-label="物料选型"]').element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
  })
  it('选择 overlay 中当前 Workspace 关闭面板，保留 query 并恢复焦点', async () => {
    setNarrow(true)
    const { wrapper, router } = await mountShell('/tools/part-number/selector?fn=parse')
    await wrapper.get('.ws-toggle').trigger('click')
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '物料选型')!
      .trigger('click')
    expect(wrapper.find('.ws-sidebar--overlay').exists()).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/tools/part-number/selector?fn=parse')
    expect(document.activeElement).toBe(wrapper.get('.ws-toggle').element)
  })

  it('overlay 切回宽窗移除同一 Escape 监听，不改变路由', async () => {
    setNarrow(true)
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { wrapper, router } = await mountShell('/tools/part-number/selector?fn=bom')
    await wrapper.get('.ws-toggle').trigger('click')
    const handler = add.mock.calls.filter(([type]) => type === 'keydown').at(-1)![1]
    setNarrow(false)
    await flushPromises()
    expect(wrapper.find('.ws-sidebar--overlay').exists()).toBe(false)
    expect(remove).toHaveBeenCalledWith('keydown', handler)
    expect(router.currentRoute.value.fullPath).toBe('/tools/part-number/selector?fn=bom')
  })

  it('Rail 聚焦入口呈现可读提示，且名称不依赖隐藏文字', async () => {
    setNarrow(true)
    const { wrapper } = await mountShell('/tools/part-number/selector')
    const button = wrapper.get('.ws-item[aria-label="物料选型"]')
    expect(button.attributes('aria-label')).toBe('物料选型')
    await button.trigger('focus')
    await vi.waitFor(() => {
      const tooltip = document.querySelector('.ws-rail-tooltip')
      expect(tooltip?.textContent).toContain('物料选型')
      expect(tooltip?.getAttribute('aria-hidden')).toBe('false')
    })
    await button.trigger('blur')
    await vi.waitFor(() =>
      expect(
        (document.querySelector('.ws-rail-tooltip') as HTMLElement | null)?.style.display
      ).toBe('none')
    )
  })

  it('窗口边缘缩放时抑制 Rail 提示并在结束后恢复', async () => {
    setNarrow(true)
    const { wrapper } = await mountShell('/tools/part-number/selector')
    const button = wrapper.get('.ws-item[aria-label="物料选型"]')
    const tooltip = wrapper
      .findAllComponents({ name: 'ElTooltip' })
      .find((item) => item.props('content') === '物料选型')
    expect(tooltip?.props('disabled')).toBe(false)
    expect(tooltip?.props('showAfter')).toBe(250)

    const buttonEl = button.element as HTMLButtonElement
    buttonEl.focus()
    expect(document.activeElement).toBe(buttonEl)
    buttonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    expect(document.activeElement).not.toBe(buttonEl)

    buttonEl.focus()
    buttonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    expect(document.activeElement).toBe(buttonEl)

    window.dispatchEvent(new CustomEvent('derate:window-resize-start'))
    await flushPromises()
    expect(tooltip?.props('disabled')).toBe(true)

    await vi.waitFor(() => expect(tooltip?.props('disabled')).toBe(false), { timeout: 1000 })

    // 宽窗切回后再手动折叠，不应被残留的 resize 抑制锁死 Rail 提示。
    setNarrow(false)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    await wrapper.get('.ws-toggle').trigger('click')
    await flushPromises()
    const toggleTooltip = wrapper
      .findAllComponents({ name: 'ElTooltip' })
      .find((item) => item.props('content') === '展开导航')
    expect(toggleTooltip?.props('disabled')).toBe(false)
  })

  it('未注册子路径不冒充命中的 Workspace', () => {
    expect(resolveActiveNav(toolRegistry, '/tools/part-number/selector/not-a-route')).toEqual({
      workspaceId: null,
      toolId: null
    })
  })
  it('侧栏仅保留固定页面导航，顶栏提供排除拖动区的 Ctrl+K 入口胶囊，且默认激活物料选型', async () => {
    const onOpenSearch = vi.fn()
    const router = makeRouter()
    router.push('/')
    await router.isReady()
    const wrapper = mount(ToolShell, {
      attachTo: document.body,
      global: {
        plugins: [ElementPlus, router],
        provide: { [openToolSearchKey as symbol]: onOpenSearch }
      }
    })
    mountedShells.push(wrapper)
    await flushPromises()
    const labels = itemLabels(wrapper)
    expect(labels).toEqual(['物料选型', '电路计算', '通讯调试', '设置'])
    expect(labels).not.toContain('工具目录')
    expect(labels).not.toContain('搜索')
    expect(activeLabels(wrapper)).toEqual(['物料选型'])
    expect(wrapper.find('.ws-sidebar [aria-label="工具搜索"]').exists()).toBe(false)

    const pill = wrapper.get('.window-titlebar [data-testid="titlebar-search"]')
    expect(pill.attributes('aria-label')).toBe('工具搜索')
    expect(pill.attributes('aria-keyshortcuts')).toBe('Control+K Meta+K')
    expect(pill.attributes('data-tauri-drag-region')).toBeUndefined()
    expect(pill.attributes('title')).toBeUndefined()
    expect(pill.text()).toContain('搜索或命令')
    expect(pill.text()).toContain('Ctrl K')
    expect(
      wrapper.findAll('.window-titlebar .titlebar-drag-spacer[data-tauri-drag-region]')
    ).toHaveLength(2)
    await pill.trigger('click')
    expect(onOpenSearch).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+K 搜索弹窗暗色令牌只作用于 html.dark 且选中态使用语义令牌', async () => {
    const compiled = sass.compile(resolve(process.cwd(), 'src/styles/workbench.scss')).css
    const luminance = (hex: string) => {
      const linear = [0, 2, 4].map((offset) => {
        const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }
    const themeBlocks = [
      ...compiled.matchAll(/(?:^|\n)(?:html\.dark|:root)\s*\{([^}]*--tool-wb-canvas:[^}]*)\}/g)
    ]
    expect(themeBlocks).toHaveLength(2)
    for (const [, block] of themeBlocks) {
      const color = (key: string) => {
        const match = block.match(new RegExp(`--tool-wb-${key}: #([0-9a-f]{6});`, 'i'))
        expect(match).not.toBeNull()
        return luminance(match![1])
      }
      for (const [text, surface] of [
        ['accent', 'selected'],
        ['warning', 'surface'],
        ['text-muted', 'surface'],
        ['accent-contrast', 'accent']
      ]) {
        const [low, high] = [color(text), color(surface)].sort((a, b) => a - b)
        expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(compiled).toMatch(/html\.dark\s*\{[^}]*--el-bg-color-overlay:/)
    expect(compiled).toMatch(/:root\s*\{[^}]*--el-bg-color-overlay:/)
    expect(compiled).not.toMatch(/html\.dark \.tool-wb,\s*\.wb-popper/)
    expect(compiled).toMatch(
      /\.el-message\s*\{[^}]*--el-message-bg-color:\s*var\(--tool-wb-raised\)/
    )
    expect(compiled).toMatch(
      /\.el-notification\s*\{[^}]*background-color:\s*var\(--tool-wb-raised\)/
    )

    const dialogSrc = readFileSync(
      resolve(process.cwd(), 'src/app/shell/navigation/ToolSearchDialog.vue'),
      'utf8'
    )
    expect(dialogSrc).toContain('background: var(--tool-wb-selected);')
    expect(dialogSrc).not.toContain('--el-color-primary-light-9')

    const wrapper = mount(ToolSearchDialog, {
      props: {
        modelValue: true,
        keyword: '',
        tools: toolRegistry.slice(0, 2),
        quickTools: toolRegistry.slice(0, 2),
        activeIndex: 1
      },
      global: { plugins: [ElementPlus] },
      attachTo: document.body
    })
    mountedShells.push(wrapper)
    await flushPromises()
    const items = wrapper.findAll('.tool-search-dialog .search-item')
    expect(items).toHaveLength(2)
    expect(items[0].classes()).not.toContain('is-active')
    expect(items[1].classes()).toContain('is-active')
  })

  it('宽窗折叠/展开：class 切换、aria-expanded、触发 navigate 不产生', async () => {
    const { wrapper } = await mountShell('/tools/part-number/selector')
    const toggle = wrapper.get('button.ws-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    await toggle.trigger('click')
    expect(wrapper.get('.ws-sidebar').classes()).toContain('ws-sidebar--rail')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(wrapper.get('.ws-sidebar').classes()).not.toContain('ws-sidebar--rail')
  })

  it('点击已激活 Workspace 不导航；点击其它 Workspace 导航到其默认 tool 路由', async () => {
    const { wrapper, router } = await mountShell('/tools/part-number/selector')
    const settle = async () => {
      await flushPromises()
      await new Promise((res) => setTimeout(res, 20))
      await flushPromises()
    }
    const before = router.currentRoute.value.fullPath
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '物料选型')!
      .trigger('click')
    await settle()
    expect(router.currentRoute.value.fullPath).toBe(before) // 已激活 → 不导航
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '电路计算')!
      .trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/tools/circuit-calc/buck')
  })

  it('窄窗强制 Rail；展开导航呈现覆盖面板，Escape 关闭并恢复焦点', async () => {
    setNarrow(true)
    const { wrapper } = await mountShell('/tools/part-number/selector')
    expect(wrapper.get('.ws-sidebar').classes()).toContain('ws-sidebar--rail')
    await wrapper.get('button.ws-toggle').trigger('click')
    expect(wrapper.get('.ws-sidebar').classes()).toContain('ws-sidebar--overlay')
    expect(wrapper.find('.ws-rail-spacer').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.ws-sidebar--overlay').exists()).toBe(false)
    expect(wrapper.get('.ws-sidebar').classes()).toContain('ws-sidebar--rail')
  })

  it('源码边界：单一 RouterView + 限定且可驱逐的 KeepAlive（仅物料↔设置往返），无 :key、不新增全局 store', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/app/shell/ToolShell.vue'), 'utf8')
    expect(src.match(/<RouterView\b/g)?.length).toBe(1)
    // 生命周期例外：允许一个限定 include 的 KeepAlive（仅保留 PartSelectionTool），
    // 不做全 RouterView 永久缓存；下面断言其确有 include 且 RouterView 不带 :key。
    expect(src.match(/<KeepAlive\b/g)?.length).toBe(1)
    expect(src).toMatch(/<KeepAlive\s+:include="keepAliveInclude">/)
    expect(src.match(/<keep-alive\b/g) ?? []).toHaveLength(0)
    expect(src).not.toMatch(/<RouterView[^>]*:key/)
    expect(src).not.toMatch(/use.*Store\(/)
  })
})

// ═══════════════════════════════════════════════════════════
// 底部设置入口 + 限定生命周期保留（物料↔设置）
// ═══════════════════════════════════════════════════════════
let materialMountCount = 0
const MaterialStub = defineComponent({
  name: 'PartSelectionTool',
  setup() {
    onMounted(() => {
      materialMountCount += 1
    })
    return () => h('div', { class: 'material-view' }, 'material')
  }
})
const SettingsStub = defineComponent({
  name: 'DesktopSettings',
  setup: () => () => h('div', { class: 'settings-view' })
})
const OtherStub = defineComponent({
  name: 'OtherTool',
  setup: () => () => h('div', { class: 'other-view' }, 'other')
})

function makeRetentionRouter(): Router {
  // ToolShell 直接挂载，其 RouterView 位于深度 0 → 用顶层路由承载各视图组件，
  // 以便真实渲染 MaterialStub/SettingsStub（KeepAlive 依组件名缓存，与嵌套无关）。
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: DEFAULT_TOOL_ROUTE },
      {
        path: '/tools/circuit-calc/buck',
        component: OtherStub,
        meta: { toolId: 'buck-calculator' }
      },
      {
        path: '/tools/part-number/selector',
        component: MaterialStub,
        meta: { toolId: 'part-selection' }
      },
      {
        path: '/tools/settings',
        name: SETTINGS_ENTRY.name,
        component: SettingsStub,
        meta: { systemRoute: 'settings' }
      }
    ]
  })
}

async function mountRetentionShell(path: string) {
  const router = makeRetentionRouter()
  router.push(path)
  await router.isReady()
  const wrapper = mount(ToolShell, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router] }
  })
  mountedShells.push(wrapper)
  await flushPromises()
  return { wrapper, router }
}

describe('侧栏底部设置入口与限定生命周期保留', () => {
  it('设置返回保留原完整路由query和同一实例；直接进入设置回到物料选型', async () => {
    materialMountCount = 0
    const original = '/tools/part-number/selector?view=bom&note=keep'
    const { wrapper, router } = await mountRetentionShell(original)
    await wrapper.get('.ws-settings').trigger('click')
    await flushPromises()
    await wrapper.get('.ws-item[aria-label="物料选型"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(original)
    expect(materialMountCount).toBe(1)
    const direct = await mountRetentionShell('/tools/settings')
    await direct.wrapper.get('.ws-item[aria-label="物料选型"]').trigger('click')
    await flushPromises()
    expect(direct.router.currentRoute.value.path).toBe(DEFAULT_TOOL_ROUTE)
  })
  it('does not render a background update action in either sidebar mode', async () => {
    const { wrapper } = await mountRetentionShell('/tools/settings')
    expect(wrapper.find('[aria-label="新版本"]').exists()).toBe(false)
    await wrapper.get('.ws-toggle').trigger('click')
    expect(wrapper.find('[aria-label="新版本"]').exists()).toBe(false)
  })
  it('底部设置入口展开态显示文字、Rail 态仅图标；激活态来自 route，不是工具 registry 项', async () => {
    const { wrapper, router } = await mountRetentionShell('/tools/part-number/selector')
    const gear = wrapper.get('.ws-settings')
    expect(gear.attributes('aria-label')).toBe('设置')
    expect(gear.element.tagName).toBe('BUTTON')
    expect(gear.find('svg').exists()).toBe(true)
    expect(gear.text()).toBe('设置')
    expect(resolveToolIcon('ep:setting')).not.toBeNull()
    const tooltip = wrapper
      .findAllComponents({ name: 'ElTooltip' })
      .find((item) => item.props('content') === '设置')
    expect(tooltip?.props('trigger')).toEqual(['hover', 'focus'])
    expect(tooltip?.props('disabled')).toBe(true)
    expect(toolRegistry.some((tool) => tool.route === SETTINGS_ENTRY.route)).toBe(false)
    await wrapper.get('.ws-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.get('.ws-sidebar').classes()).toContain('ws-sidebar--rail')
    expect(wrapper.get('.ws-settings').attributes('aria-label')).toBe('设置')
    const buttons = wrapper.findAll('.ws-sidebar button')
    expect(buttons).toHaveLength(5)
    for (const button of buttons) {
      expect(button.attributes('aria-label')).toBeTruthy()
      expect(button.attributes('title')).toBeUndefined()
      expect(button.find('[title], svg title').exists()).toBe(false)
    }
    expect(wrapper.get('.ws-settings').text()).toBe('')
    expect(tooltip?.props('disabled')).toBe(false)
    await gear.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(SETTINGS_ENTRY.route)
    expect(wrapper.find('.settings-view').exists()).toBe(true)
    // 激活态来自 route：设置按钮高亮，且没有任何一级 Workspace 被高亮
    expect(wrapper.get('.ws-settings').classes()).toContain('ws-item--active')
    expect(wrapper.findAll('.ws-nav .ws-item--active')).toHaveLength(0)
  })

  it('物料↔设置往返保留同一实例；转到其它工具即释放', async () => {
    materialMountCount = 0
    const { wrapper, router } = await mountRetentionShell('/tools/part-number/selector')
    expect(materialMountCount).toBe(1)
    expect(wrapper.find('.material-view').exists()).toBe(true)

    await wrapper.get('.ws-settings').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(SETTINGS_ENTRY.route)
    expect(wrapper.find('.settings-view').exists()).toBe(true)

    // 往返：仍复用原实例（未重新挂载）
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '物料选型')!
      .trigger('click')
    await flushPromises()
    await new Promise((res) => setTimeout(res, 20))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/part-number/selector')
    expect(materialMountCount).toBe(1)

    // 转到其它工具（电路计算）→ 缓存被淘汰
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '电路计算')!
      .trigger('click')
    await flushPromises()
    await new Promise((res) => setTimeout(res, 20))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/circuit-calc/buck')

    // 再回物料页 → 全新实例
    await wrapper
      .findAll('.ws-item')
      .find((n) => n.text() === '物料选型')!
      .trigger('click')
    await flushPromises()
    await new Promise((res) => setTimeout(res, 20))
    await flushPromises()
    expect(materialMountCount).toBe(2)
  })
})

describe('壳层对称化：纯一级侧栏、画布分组导航、子模式记忆与旧路由兼容', () => {
  it('画布分组按工具 ID 解耦投影 3 组共 7 入口（纹波收敛至 Buck/Boost），且不改变 Ctrl+1..5 注册表顺序', () => {
    const groups = buildCalculatorNavGroups(toolRegistry)
    expect(groups.map((g) => g.label)).toEqual(['电源设计', '滤波与吸收', '电阻网络'])
    expect(groups.map((g) => g.items.map((item) => item.toolId))).toEqual([
      ['buck-calculator', 'boost-calculator', 'ldo-calculator'],
      ['lc-filter-calculator', 'class-d-lc-filter', 'rc-snubber-calculator'],
      ['resistor-network-calculator']
    ])
    expect(toolRegistry.some((t) => t.id === 'ripple-estimator')).toBe(false)
    expect(toolRegistry.slice(0, 5).map((t) => t.id)).toEqual([
      'part-selection',
      'buck-calculator',
      'boost-calculator',
      'lc-filter-calculator',
      'rc-snubber-calculator'
    ])
  })

  it('侧栏宽/窄/折叠态均无二级展开与计算器浮层，画布导航切换与子模式感知记忆正常，设置返回优先级最高', async () => {
    const { wrapper, router } = await mountShell('/tools/part-number/selector')
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
    expect(wrapper.find('.ws-subnav').exists()).toBe(false)
    expect(document.querySelector('.ws-rail-options')).toBeNull()

    // 首次进入电路计算默认 Buck
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/circuit-calc/buck')
    expect(wrapper.find('.ws-subnav').exists()).toBe(false)
    const canvasNav = wrapper.get('[data-testid="calculator-canvas-nav"]')
    expect(canvasNav.attributes('data-nav-mode')).toBe('sidebar')
    expect(canvasNav.findAll('.calc-nav-btn')).toHaveLength(7)
    expect(canvasNav.findAll('.calc-nav-btn').map((n) => n.text())).toEqual([
      'Buck 计算器',
      'Boost 计算器',
      'LDO 功耗与热耗散',
      'LC 滤波器',
      'Class-D 音频 LC',
      'RC 吸收电路',
      '分压/限流/采样电阻'
    ])
    // 左侧固定分组目录位于 .tool-canvas 内、独立于右侧滚动容器 .tool-content-scroll，宽屏不显示页头内联抽屉按钮
    expect(wrapper.find('.tool-canvas > [data-testid="calculator-canvas-nav"]').exists()).toBe(true)
    expect(
      wrapper.find('.tool-content-scroll [data-testid="calculator-canvas-nav"]').exists()
    ).toBe(false)
    expect(wrapper.find('[data-testid="calc-nav-drawer-trigger"]').exists()).toBe(false)
    expect(canvasNav.findAll('.calc-nav-group-label')).toHaveLength(3)
    expect(canvasNav.findAll('.calc-nav-group-items')).toHaveLength(3)
    for (const label of canvasNav.findAll('.calc-nav-group-label')) {
      expect(label.element.tagName).toBe('SPAN')
      expect(label.attributes('tabindex')).toBeUndefined()
    }

    // 折叠态点击电路计算不再弹出浮层
    await wrapper.get('.ws-toggle').trigger('click')
    await flushPromises()
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('.ws-rail-options')).toBeNull()
    await wrapper.get('.ws-toggle').trigger('click')
    await flushPromises()

    // 在画布内切至 Boost 快速纹波 -> 切去物料选型 -> 再点侧栏电路计算，精准回到 Boost 快速纹波
    await router.push('/tools/circuit-calc/boost?mode=ripple')
    await flushPromises()
    await wrapper.get('.ws-item[aria-label="物料选型"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/part-number/selector')
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/tools/circuit-calc/boost?mode=ripple')

    // 非法或重复 mode 参数不污染最近使用计算器记忆，安全归一化回设计计算路径
    await router.push('/tools/circuit-calc/buck?mode=invalid')
    await flushPromises()
    await wrapper.get('.ws-item[aria-label="物料选型"]').trigger('click')
    await flushPromises()
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/tools/circuit-calc/buck')

    // 从带子模式的 Boost 快速纹波路由进入设置再返回，完整来源路由优先级高于最近使用记忆
    await router.push('/tools/circuit-calc/boost?mode=ripple')
    await flushPromises()
    await wrapper.get('.ws-settings').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(SETTINGS_ENTRY.route)
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/tools/circuit-calc/boost?mode=ripple')
  })

  it('半屏断点（≤1080px）收起左侧固定目录为页头内联目录按钮与画布抽屉，支持 Esc / 遮罩 / 选中自动关闭并隔离跨工作区', async () => {
    setNarrow(true)
    setCalcCompact(true)
    const { wrapper, router } = await mountShell('/tools/circuit-calc/buck')

    // 1. 半屏下固定目录自动收起，页头出现内联目录按钮
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
    const trigger = wrapper.get('[data-testid="calc-nav-drawer-trigger"]')
    expect(trigger.attributes('aria-expanded')).toBe('false')

    // 2. 点击内联目录按钮滑出抽屉与遮罩，按 Escape 关闭并归还焦点
    await trigger.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="calculator-canvas-nav"]').attributes('data-nav-mode')).toBe(
      'drawer'
    )
    expect(wrapper.find('[data-testid="calc-nav-drawer-scrim"]').exists()).toBe(true)
    expect(trigger.attributes('aria-expanded')).toBe('true')
    const close = wrapper.get('[data-testid="calc-nav-drawer-close"]')
    const last = wrapper.get('[data-testid="calc-nav-resistor-network-calculator"]')
    expect(document.activeElement).toBe(
      wrapper.get('[data-testid="calc-nav-buck-calculator"]').element
    )
    ;(close.element as HTMLButtonElement).focus()
    await close.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last.element)
    await last.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(close.element)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)

    // 3. 再次打开并点击遮罩关闭
    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="calc-nav-drawer-scrim"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)

    // 4. 再次打开并点击 Boost 计算器 -> 路由切换且抽屉自动关闭
    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="calc-nav-boost-calculator"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/circuit-calc/boost')
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)

    // 5. 离开电路计算进入物料选型无次级目录与抽屉按钮残留；放宽至 >1080px 恢复左侧固定目录
    await wrapper.get('.ws-item[aria-label="物料选型"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="calc-nav-drawer-trigger"]').exists()).toBe(false)

    setCalcCompact(false)
    await wrapper.get('.ws-item[aria-label="电路计算"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/tools/circuit-calc/boost')
    expect(wrapper.get('[data-testid="calculator-canvas-nav"]').attributes('data-nav-mode')).toBe(
      'sidebar'
    )
    expect(wrapper.find('[data-testid="calc-nav-drawer-trigger"]').exists()).toBe(false)
  })

  it('半屏目录在同工作区直接切换计算器时关闭', async () => {
    setNarrow(true)
    setCalcCompact(true)
    const { wrapper, router } = await mountShell('/tools/circuit-calc/buck')
    await wrapper.get('[data-testid="calc-nav-drawer-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(true)
    await router.push('/tools/circuit-calc/boost')
    await flushPromises()
    expect(wrapper.find('[data-testid="calculator-canvas-nav"]').exists()).toBe(false)
  })

  it('旧独立纹波路由重定向至 Buck 快速纹波，Ctrl+K 可检索直达 Buck/Boost 快速纹波，Ctrl+2/3/4 快捷键冻结', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    let shortcuts!: ReturnType<typeof useGlobalShortcuts>
    const Probe = defineComponent({
      setup() {
        shortcuts = useGlobalShortcuts()
        return () => h('div')
      }
    })

    // 1. 旧独立路由 /tools/circuit-calc/ripple 自动重定向到 Buck 快速纹波
    await toolRouter.push('/tools/circuit-calc/ripple')
    await flushPromises()
    expect(toolRouter.currentRoute.value.fullPath).toBe('/tools/circuit-calc/buck?mode=ripple')

    const wrapper = mount(Probe, { global: { plugins: [toolRouter] } })
    mountedShells.push(wrapper)

    // 2. Ctrl+K 搜索「纹波」命中 Buck 与 Boost 快速纹波直达入口
    shortcuts.searchKeyword.value = '纹波'
    await flushPromises()
    const routes = shortcuts.filteredTools.value.map((item) => item.route)
    expect(routes).toContain('/tools/circuit-calc/buck?mode=ripple')
    expect(routes).toContain('/tools/circuit-calc/boost?mode=ripple')
    shortcuts.searchKeyword.value = ''

    // 3. 在 Buck 快速纹波模式下按 Ctrl+2 / Ctrl+3 / Ctrl+4 分别进入 Buck 设计 / Boost 设计 / LC 滤波器
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, bubbles: true })
    )
    await vi.waitFor(
      () => expect(toolRouter.currentRoute.value.fullPath).toBe('/tools/circuit-calc/buck'),
      { timeout: 5000 }
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '3', code: 'Digit3', ctrlKey: true, bubbles: true })
    )
    await vi.waitFor(
      () => expect(toolRouter.currentRoute.value.fullPath).toBe('/tools/circuit-calc/boost'),
      { timeout: 5000 }
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '4', code: 'Digit4', ctrlKey: true, bubbles: true })
    )
    await vi.waitFor(
      () => expect(toolRouter.currentRoute.value.path).toBe('/tools/circuit-calc/lc-filter'),
      { timeout: 5000 }
    )
  })
})
