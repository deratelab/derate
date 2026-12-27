import zh from '../../locales/zh-CN.json'
import en from '../../locales/en-US.json'
import { ref, readonly } from 'vue'

export type Locale = 'zh-CN' | 'en-US'
export const LOCALE_STORAGE_KEY = 'derate-locale:v1'

export function parseLocale(value: unknown): Locale {
  return value === 'en-US' ? 'en-US' : 'zh-CN'
}
function restoreLocale(): Locale {
  try {
    return parseLocale(globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY))
  } catch {
    return 'zh-CN'
  }
}
const currentLocale = ref<Locale>(restoreLocale())
export const locale = readonly(currentLocale)
export function setLocale(value: unknown): void {
  if (value !== 'zh-CN' && value !== 'en-US') return
  currentLocale.value = value
  try {
    globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, value)
  } catch {
    /* session locale remains available */
  }
}

export function tr(zh: string, en: string): string {
  return currentLocale.value === 'en-US' ? en : zh
}

type Messages = typeof zh
type Namespace = keyof Messages
export type LocaleMessageKey = {
  [N in Namespace]: `${N}.${Extract<keyof Messages[N], string>}`
}[Namespace]

export interface LocaleMessageValues {
  'settings.diagnostic-events-dropped': { count: number }
  'calculator.copy-value': { value: string }
  'materials.rows-summary': { total: number; recognized: number; draft: number; verified: number }
  'catalog.error-record-identity': { packageId: string; partKey: string }
  'catalog.error-member-line': { member: string; row: number }
  'catalog.error-member': { member: string }
}
export type PlainLocaleMessageKey = Exclude<LocaleMessageKey, keyof LocaleMessageValues>

function messageAt(language: Locale, key: LocaleMessageKey): string {
  const [namespace, message] = key.split('.', 2)
  const resources = language === 'en-US' ? en : zh
  const section = resources[namespace as Namespace] as Readonly<Record<string, string>>
  return section[message]
}

export function plainMessageAt(language: Locale, key: PlainLocaleMessageKey): string {
  return messageAt(language, key)
}

export function t<K extends LocaleMessageKey>(
  key: K,
  ...values: K extends keyof LocaleMessageValues ? [LocaleMessageValues[K]] : []
): string {
  const text = messageAt(currentLocale.value, key)
  if (!values.length) return text
  const parameters = values[0] as Readonly<Record<string, string | number>>
  return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, name: string) => String(parameters[name]))
}
