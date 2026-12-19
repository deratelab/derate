import type { App } from 'vue'
import { createPinia } from 'pinia'

/** 工具台独立 Pinia 实例（不依赖共享后台 store/持久化插件） */
const store = createPinia()

export const setupStore = (app: App<Element>) => {
  app.use(store)
}

export { store }
