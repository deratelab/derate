// Workbench 会话与导航浏览器 host：以根 RouterView + 原 toolRouter 加载真实 ToolShell 及子页。
// 复用真实 App（窗口外壳/快捷键）和路由；仅 Playwright 桥接不可用的原生 IPC。
import 'virtual:uno.css'
import '@/styles/index.scss'
import { createApp } from 'vue'
import App from '@/app/shell/DesktopApp.vue'
import { setupStore } from '@/app/pinia'
import { setupElementPlus } from '@/app/plugins/elementPlus'
import { setupToolRouter } from '@/app/router/index'

declare global {
  interface Window {
    __wbReady: boolean
  }
}

const params = new URL(location.href).searchParams
const initial = params.get('route') || (location.pathname.startsWith('/tools/part-number-routing/')
  ? '/tools/part-number/selector' : location.pathname + location.search)
const fn = location.pathname.startsWith('/tools/part-number-routing/') ? params.get('fn') : null
const target = fn ? initial + (initial.includes('?') ? '&' : '?') + 'fn=' + fn : initial

const app = createApp(App)
setupStore(app)
setupElementPlus(app)
const router = setupToolRouter(app)
await router.isReady()
app.mount('#app')
// 挂载后导航到目标深链接（真实工具壳 + 子页）
await router.replace(target)
window.__wbReady = true
