// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, type App } from 'vue'
import { useOfflineMode } from '@/composables/useOfflineMode'
import { useTauriAppStoreWithOut } from '@/stores/tauriApp'

/** 已挂载的宿主应用，afterEach 统一卸载，避免监听跨用例累积 */
const mountedApps: App[] = []

/** 挂载宿主组件以触发 composable 的 onMounted/onUnmounted */
function mountComposable(): App {
  const app = createApp({
    setup() {
      useOfflineMode()
      return () => null
    }
  })
  app.mount(document.createElement('div'))
  mountedApps.push(app)
  return app
}

describe('useOfflineMode 离线模式', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  afterEach(() => {
    // 卸载所有挂载实例，触发 onUnmounted 移除监听，避免监听跨用例累积
    while (mountedApps.length > 0) {
      const app = mountedApps.pop()
      app?.unmount()
    }
  })

  it('初始化时按 navigator.onLine 设置在线模式', () => {
    mountComposable()
    expect(useTauriAppStoreWithOut().isOnline).toBe(true)
  })

  it('offline 事件切换为离线模式', () => {
    mountComposable()
    window.dispatchEvent(new Event('offline'))
    expect(useTauriAppStoreWithOut().isOffline).toBe(true)
  })

  it('online 事件恢复在线模式', () => {
    mountComposable()
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    expect(useTauriAppStoreWithOut().isOnline).toBe(true)
  })
})
