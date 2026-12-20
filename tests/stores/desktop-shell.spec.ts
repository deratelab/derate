// @vitest-environment jsdom
import { createApp } from 'vue'
import { expect, it } from 'vitest'
import { setupStore } from '@/app/pinia'
import { useAppStore, useAppStoreWithOut } from '@/stores/app'
import { useDesktopSettingsStore, useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { useSerialToolStore, useSerialToolStoreWithOut } from '@/features/serial/serialTool'
import { useTauriAppStore, useTauriAppStoreWithOut } from '@/stores/tauriApp'
import { setTheme } from '@/composables/useDesktopTheme'
import { useTitle } from '@/app/router/useTitle'

it('组件与组件外入口共享同一组桌面状态并保留原有 ID', () => {
  const app = createApp({})
  setupStore(app)
  const outside = [
    useAppStoreWithOut(), useDesktopSettingsStoreWithOut(),
    useSerialToolStoreWithOut(), useTauriAppStoreWithOut()
  ]
  expect(outside.map((item) => item.$id)).toEqual(['app', 'desktop-settings', 'serial-tool', 'tauri-app'])
  const inside = app.runWithContext(() => [
    useAppStore(), useDesktopSettingsStore(), useSerialToolStore(), useTauriAppStore()
  ])
  inside.forEach((item, i) => expect(item).toBe(outside[i]))
})

it('主题沿用布尔缓存，跟随系统清除偏好，标题读取应用状态', () => {
  const state = useAppStoreWithOut()
  const title = document.title
  try {
    state.title = 'Derate'
    useTitle('全局设置')
    expect(document.title).toBe('Derate - 全局设置')
    for (const mode of ['dark', 'light'] as const) {
      setTheme(mode)
      expect(localStorage.getItem('isDark')).toBe(mode === 'dark' ? 'true' : 'false')
      expect(state.isDark).toBe(mode === 'dark')
      expect(document.documentElement.classList.contains('dark')).toBe(mode === 'dark')
    }
    setTheme('system')
    expect(localStorage.getItem('isDark')).toBeNull()
  } finally {
    state.$reset()
    document.title = title
  }
})
