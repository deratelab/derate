import { createRouter, createWebHistory, type Router, type RouteRecordRaw } from 'vue-router'
import type { App } from 'vue'
import { toolRegistry } from './registry'
import { DEFAULT_TOOL_ROUTE } from './paths'
import { SETTINGS_ENTRY } from './settings-navigation'

/** 生成工具子路由（相对路径，作为 /tools 的 children） */
export function createToolRoutes(): RouteRecordRaw[] {
  return toolRegistry.map((tool) => {
    // 提取相对路径：/tools/part-number/selector → part-number/selector, /tools/circuit-calc/buck → circuit-calc/buck
    const childPath = tool.route.replace(/^\/tools\/?/, '')
    return {
      path: childPath,
      name: `Tool_${tool.id}`,
      component: tool.component,
      meta: {
        title: tool.name,
        icon: tool.icon,
        hidden: true,
        noTagsView: true,
        toolId: tool.id,
        toolCategory: tool.category
      }
    }
  })
}

/** 系统设置路由（作为 /tools 的 children，与原工具路由同级） */
const settingsRoute: RouteRecordRaw = {
  path: 'settings',
  name: SETTINGS_ENTRY.name,
  component: () => import('@/features/settings/DesktopSettings.vue'),
  meta: {
    title: SETTINGS_ENTRY.title,
    icon: SETTINGS_ENTRY.icon,
    hidden: true,
    noTagsView: true,
    systemRoute: 'settings'
  }
}

/** 旧独立纹波估算路由兼容重定向至 Buck 快速纹波验算（不进入 toolRegistry，不影响 Ctrl+1..5） */
const legacyRippleRedirectRoute: RouteRecordRaw = {
  path: 'circuit-calc/ripple',
  redirect: { path: '/tools/circuit-calc/buck', query: { mode: 'ripple' } }
}

/**
 * 未注册 /tools 路径的统一反馈。
 *
 * 只匹配未注册路径；静态工具路由优先匹配，因此不移除或改写任何真实工具入口。
 * 旧占位入口不建立兼容跳转，统一落在此页。
 */
const unknownToolRoute: RouteRecordRaw = {
  path: ':pathMatch(.*)*',
  name: 'Tool_UnknownPath',
  component: () => import('@/views/tools/UnknownToolPath.vue'),
  meta: {
    title: '页面不存在',
    hidden: true,
    noTagsView: true
  }
}

/** 工具台路由 — 使用 ToolShell 作为布局 */
export const toolLayoutRoute: RouteRecordRaw = {
  path: '/tools',
  name: 'Tools',
  component: () => import('@/app/shell/ToolShell.vue'),
  redirect: DEFAULT_TOOL_ROUTE,
  children: [...createToolRoutes(), legacyRippleRedirectRoute, settingsRoute, unknownToolRoute],
  meta: {
    title: '工具台',
    hidden: true,
    noTagsView: true
  }
}

/** 工具台专用路由实例（方案 B：不引入共享后台路由，避免打包后台页面） */
export const toolRouter: Router = createRouter({
  history: createWebHistory(import.meta.env.VITE_BASE_PATH),
  strict: true,
  routes: [
    { path: '/', redirect: DEFAULT_TOOL_ROUTE },
    toolLayoutRoute
  ],
  scrollBehavior: () => ({ left: 0, top: 0 })
})

/** 将工具台路由实例挂载到应用并返回该实例 */
export function setupToolRouter(app: App): Router {
  app.use(toolRouter)
  return toolRouter
}
