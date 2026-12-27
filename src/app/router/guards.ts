/** 本地工具台仅接受根路径与工具路由。 */
import { watch } from 'vue'
import { locale, t } from '@/composables/useLocale'
import { toolRegistry } from './registry'
import { translatedTool } from './tool-display'
import { DEFAULT_TOOL_ROUTE } from './paths'
import type { NavigationGuardNext, RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { useTitle } from './useTitle'

export function installDesktopGuards(router: Router): void {
  // 工具路由前缀：免登录放行
  const TOOL_PREFIX = '/tools/'

  // 路由加载前
  router.beforeEach(
    (
      to: RouteLocationNormalizedLoaded,
      _from: RouteLocationNormalizedLoaded,
      next: NavigationGuardNext
    ) => {
      if (to.path === '/' || to.path.startsWith(TOOL_PREFIX)) {
        next()
        return
      }
      // 主窗口不存在后台路由；兜底回默认工具页（物料选型）
      next(DEFAULT_TOOL_ROUTE)
    }
  )

  function updateTitle(to: RouteLocationNormalizedLoaded) {
    const tool = toolRegistry.find((item) => item.id === to.meta.toolId)
    useTitle(
      tool
        ? translatedTool(tool).name
        : to.meta.systemRoute === 'settings'
          ? t('app.settings')
          : (to.meta?.title as string)
    )
  }
  router.afterEach(updateTitle)
  watch(locale, () => updateTitle(router.currentRoute.value))
}
