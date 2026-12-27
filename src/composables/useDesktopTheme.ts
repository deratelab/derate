import { onUnmounted, ref } from 'vue'
import { CACHE_KEY, useCache } from '@/composables/useCache'
import { useAppStoreWithOut } from '@/stores/app'

export const themes = { light: '浅色', dark: '深色', system: '跟随系统' } as const
export type ThemeMode = keyof typeof themes
export const themeMode = ref<ThemeMode>('system')

function applyTheme() {
  const dark =
    themeMode.value === 'system'
      ? Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      : themeMode.value === 'dark'
  useAppStoreWithOut().setIsDark(dark)
}

export function setTheme(mode: ThemeMode) {
  themeMode.value = mode
  applyTheme()
  // 保留原有布尔偏好，缺省值表示跟随系统。
  const { wsCache } = useCache()
  if (mode === 'system') wsCache.delete(CACHE_KEY.IS_DARK)
  else wsCache.set(CACHE_KEY.IS_DARK, mode === 'dark')
}

export function useDesktopTheme() {
  const saved = useCache().wsCache.get(CACHE_KEY.IS_DARK)
  themeMode.value = typeof saved === 'boolean' ? (saved ? 'dark' : 'light') : 'system'
  applyTheme()
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  const sync = () => {
    if (themeMode.value === 'system') applyTheme()
  }
  media?.addEventListener?.('change', sync)
  onUnmounted(() => media?.removeEventListener?.('change', sync))
}
