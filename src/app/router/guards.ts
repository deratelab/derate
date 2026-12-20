/**
 * Tauri 桌面应用路由守卫（工具台壳）
 *
 * 登录方案 B：主窗口仅承载本地工具台（/tools/*，免登录、离线可用）。
 * 管理后台在独立 WebviewWindow 打开远端页面，会话由远端窗口自持，
 * 主窗口不处理后台 token 守卫，也不存在后台路由。
 */
import { DEFAULT_TOOL_ROUTE } from './paths'
import type { NavigationGuardNext, RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { useTitle } from './useTitle'

export function installDesktopGuards(router: Router): void {
  // 工具路由前缀：免登录放行
  const TOOL_PREFIX = '/tools/'

  // 路由加载前
  router.beforeEach(
    (to: RouteLocationNormalizedLoaded, _from: RouteLocationNormalizedLoaded, next: NavigationGuardNext) => {
      if (to.path === '/' || to.path.startsWith(TOOL_PREFIX)) {
        next()
        return
      }
      // 主窗口不存在后台路由；兜底回默认工具页（物料选型）
      next(DEFAULT_TOOL_ROUTE)
    }
  )

  // 路由加载后：更新页面标题
  router.afterEach((to: RouteLocationNormalizedLoaded) => {
    useTitle(to.meta?.title as string)
  })
}
