import type { ToolCategory } from '../src/types/tool'

/**
 * 工具台路由元数据。
 *
 * 现行 /tools 路由实际使用：title / icon、hidden / noTagsView 展示控制、
 * toolId / toolCategory 工具注册表投影，以及 systemRoute 系统页面标识。
 */
declare module 'vue-router' {
  interface RouteMeta extends Record<string | number | symbol, unknown> {
    title?: string
    icon?: string
    hidden?: boolean
    noTagsView?: boolean
    toolId?: string
    toolCategory?: ToolCategory
    systemRoute?: 'settings'
  }
}
