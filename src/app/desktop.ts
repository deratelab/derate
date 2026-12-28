/** Tauri 桌面应用入口：装配本地工具台。 */

// 全局样式和插件（工具台自持，不依赖共享后台基础设施）
import '@/styles/index.scss'
import { createApp } from 'vue'
import Logger from '@/infrastructure/desktop/Logger'
import DesktopApp from './shell/DesktopApp.vue'
import { DEFAULT_TOOL_ROUTE } from './router/paths'
import { installDesktopGuards } from './router/guards'
import { setupToolRouter, toolRouter } from './router'
import { setupStore } from './pinia'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { setupElementPlus } from './plugins/elementPlus'
import { writeDiagnostic } from '@/infrastructure/desktop/diagnostics'

const setupAll = async () => {
  const app = createApp(DesktopApp)
  app.config.errorHandler = () => {
    void writeDiagnostic({
      event: 'ui_error',
      module: 'app',
      stage: 'setup',
      outcome: 'failed',
      code: 'ipc'
    })
  }

  // Pinia 必须最先安装：后续 useXxxStore() 依赖 active Pinia
  setupStore(app)
  // 全局设置 owner 在首次候选执行前同步初始化一次（缺失/坏值时回落默认或最后可信配置）
  useDesktopSettingsStoreWithOut().initialize()
  // Catalog 由原生宿主持有，物料会话由应用服务按需创建；此处不预建业务状态。
  setupElementPlus(app)
  installDesktopGuards(toolRouter)
  const router = setupToolRouter(app)

  await router.isReady()

  // 默认进入物料选型
  if (router.currentRoute.value.path === '/') {
    router.push(DEFAULT_TOOL_ROUTE)
  }

  app.mount('#app')
}

export function startDesktop(): void {
  window.addEventListener('error', () => {
    void writeDiagnostic({
      event: 'ui_error',
      module: 'app',
      stage: 'setup',
      outcome: 'failed',
      code: 'ipc'
    })
  })
  window.addEventListener('unhandledrejection', () => {
    void writeDiagnostic({
      event: 'ui_error',
      module: 'app',
      stage: 'setup',
      outcome: 'failed',
      code: 'ipc'
    })
  })

  setupAll()
    .then(() => {
      Logger.prettyPrimary(
        '欢迎使用 Tauri 桌面版',
        import.meta.env.VITE_APP_TITLE?.trim() || 'Derate'
      )
    })
    .catch(() => {
      void writeDiagnostic({
        event: 'ui_error',
        module: 'app',
        stage: 'setup',
        outcome: 'failed',
        code: 'ipc'
      })
    })
}
