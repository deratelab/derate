import { onUnmounted, ref } from 'vue'
import { useAppStoreWithOut } from '@/stores/app'

export const themes = { light: '浅色', dark: '深色', system: '跟随系统' } as const
export type ThemeMode = keyof typeof themes
export const themeMode = ref<ThemeMode>('system')
const STORAGE_KEY = 'isDark'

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
  try {
    if (mode === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(mode === 'dark'))
  } catch {
    // The effective session theme remains usable when storage is unavailable.
  }
}

export function useDesktopTheme() {
  themeMode.value = 'system'
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const saved: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof saved === 'boolean') themeMode.value = saved ? 'dark' : 'light'
  } catch {
    // Invalid or inaccessible legacy storage means follow the system.
  }
  applyTheme()
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  const sync = () => {
    if (themeMode.value === 'system') applyTheme()
  }
  media?.addEventListener?.('change', sync)
  onUnmounted(() => media?.removeEventListener?.('change', sync))
}
