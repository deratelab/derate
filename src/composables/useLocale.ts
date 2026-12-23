import { ref, readonly } from 'vue'

export type Locale = 'zh-CN' | 'en-US'
export const LOCALE_STORAGE_KEY = 'derate-locale:v1'

export function parseLocale(value: unknown): Locale {
  return value === 'en-US' ? 'en-US' : 'zh-CN'
}
function restoreLocale(): Locale {
  try { return parseLocale(globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY)) }
  catch { return 'zh-CN' }
}
const currentLocale = ref<Locale>(restoreLocale())
export const locale = readonly(currentLocale)
export function setLocale(value: unknown): void {
  if (value !== 'zh-CN' && value !== 'en-US') return
  currentLocale.value = value
  try { globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, value) } catch { /* session locale remains available */ }
}

export function tr(zh: string, en: string): string {
  return currentLocale.value === 'en-US' ? en : zh
}
