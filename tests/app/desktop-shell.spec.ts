// @vitest-environment jsdom
import { createApp, h } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupStore } from '@/app/pinia'
import { useAppStore, useAppStoreWithOut } from '@/stores/app'
import { useDesktopSettingsStore, useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { useSerialToolStore, useSerialToolStoreWithOut } from '@/features/serial/serialTool'
import { setTheme, themeMode, useDesktopTheme } from '@/composables/useDesktopTheme'
import { useTitle } from '@/app/router/useTitle'

it('组件与组件外入口共享同一组桌面状态并保留原有 ID', () => {
  const app = createApp({})
  setupStore(app)
  const outside = [
    useAppStoreWithOut(), useDesktopSettingsStoreWithOut(),
    useSerialToolStoreWithOut()
  ]
  expect(outside.map((item) => item.$id)).toEqual(['app', 'desktop-settings', 'serial-tool'])
  const inside = app.runWithContext(() => [
    useAppStore(), useDesktopSettingsStore(), useSerialToolStore()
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


describe('desktop theme storage and system lifecycle', () => {
  const key = 'isDark'
  const state = useAppStoreWithOut()
  let dispose: (() => void) | undefined

  function media(initial: boolean) {
    let matches = initial
    const target = new EventTarget()
    Object.defineProperty(target, 'matches', { get: () => matches })
    const add = vi.spyOn(target, 'addEventListener')
    const remove = vi.spyOn(target, 'removeEventListener')
    vi.stubGlobal('matchMedia', vi.fn((query: string) => {
      expect(query).toBe('(prefers-color-scheme: dark)')
      return target
    }))
    return {
      add,
      remove,
      change(dark: boolean) {
        matches = dark
        target.dispatchEvent(new Event('change'))
      }
    }
  }

  function mountTheme() {
    const host = document.createElement('div')
    const app = createApp({
      setup() {
        useDesktopTheme()
        return () => h('div')
      }
    })
    setupStore(app)
    app.mount(host)
    dispose = () => app.unmount()
  }

  function expectTheme(mode: 'light' | 'dark' | 'system', dark: boolean) {
    expect(themeMode.value).toBe(mode)
    expect(state.isDark).toBe(dark)
    expect(document.documentElement.classList.contains('dark')).toBe(dark)
  }

  afterEach(() => {
    dispose?.()
    dispose = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.removeItem(key)
    localStorage.removeItem('theme-test-sentinel')
    themeMode.value = 'system'
    state.setIsDark(false)
  })

  it.each([
    { stored: 'true', mode: 'dark' as const, dark: true },
    { stored: 'false', mode: 'light' as const, dark: false },
    { stored: ' \n true \t', mode: 'dark' as const, dark: true }
  ])('restores JSON boolean $stored without rewriting or following system', ({ stored, mode, dark }) => {
    const system = media(!dark)
    localStorage.setItem(key, stored)
    mountTheme()
    expectTheme(mode, dark)
    expect(localStorage.getItem(key)).toBe(stored)
    system.change(dark)
    system.change(!dark)
    expectTheme(mode, dark)
  })

  it.each([null, 'null', '"true"', '0', '{}', '{broken'])(
    'starts in system mode for missing or non-boolean preference %s without rewriting it',
    (stored) => {
      const system = media(true)
      if (stored === null) localStorage.removeItem(key)
      else localStorage.setItem(key, stored)
      mountTheme()
      expectTheme('system', true)
      expect(localStorage.getItem(key)).toBe(stored)
      system.change(false)
      expectTheme('system', false)
    }
  )

  it('persists explicit light/dark, deletes on system mode, and detaches the real media listener on unmount', () => {
    const system = media(false)
    localStorage.setItem('theme-test-sentinel', '{"schemaVersion":3}')
    mountTheme()
    expectTheme('system', false)
    setTheme('dark')
    expectTheme('dark', true)
    expect(localStorage.getItem(key)).toBe('true')
    system.change(false)
    expectTheme('dark', true)
    setTheme('light')
    expectTheme('light', false)
    expect(localStorage.getItem(key)).toBe('false')
    system.change(true)
    expectTheme('light', false)
    setTheme('system')
    expectTheme('system', true)
    expect(localStorage.getItem(key)).toBeNull()
    system.change(false)
    expectTheme('system', false)
    expect(localStorage.getItem('theme-test-sentinel')).toBe('{"schemaVersion":3}')
    expect(system.add).toHaveBeenCalledTimes(1)
    const listener = system.add.mock.calls[0][1]
    dispose?.()
    dispose = undefined
    expect(system.remove).toHaveBeenCalledExactlyOnceWith('change', listener)
    system.change(true)
    expectTheme('system', false)
  })

  it('starts and changes theme when storage access itself throws, then retries after access returns', () => {
    const system = media(true)
    const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('storage unavailable')
    })
    mountTheme()
    expectTheme('system', true)
    setTheme('light')
    expectTheme('light', false)
    system.change(true)
    expectTheme('light', false)
    storage.mockRestore()
    setTheme('light')
    expect(localStorage.getItem(key)).toBe('false')
  })

  it('failed writes and deletion apply in memory, preserve the old preference, and can be retried', () => {
    const system = media(true)
    localStorage.setItem(key, 'true')
    mountTheme()
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })
    setTheme('light')
    expectTheme('light', false)
    expect(localStorage.getItem(key)).toBe('true')
    expect(write).toHaveBeenCalledWith(key, 'false')
    setTheme('light')
    expect(localStorage.getItem(key)).toBe('false')
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
      throw new Error('storage unavailable')
    })
    setTheme('system')
    expectTheme('system', true)
    expect(localStorage.getItem(key)).toBe('false')
    expect(remove).toHaveBeenCalledWith(key)
    system.change(false)
    expectTheme('system', false)
    setTheme('system')
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('starts light if matchMedia is unavailable and still accepts explicit dark', () => {
    vi.stubGlobal('matchMedia', undefined)
    localStorage.removeItem(key)
    mountTheme()
    expectTheme('system', false)
    setTheme('dark')
    expectTheme('dark', true)
    expect(localStorage.getItem(key)).toBe('true')
  })
})
