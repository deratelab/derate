import { describe, expect, it, vi } from 'vitest'
import { locale, parseLocale, setLocale, t } from '@/composables/useLocale'
describe('desktop locale', () => {
  it('defaults closed to Chinese and switches display only for supported locales', () => {
    expect(parseLocale(undefined)).toBe('zh-CN')
    expect(parseLocale('en')).toBe('zh-CN')
    setLocale('en-US')
    expect(locale.value).toBe('en-US')
    expect(t('app.workspace-settings')).toBe('Settings')
    setLocale('unsupported')
    expect(locale.value).toBe('en-US')
    setLocale('zh-CN')
    expect(t('app.workspace-settings')).toBe('设置')
  })
  it('persists only the separate language key and tolerates unavailable storage', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { setItem })
    try {
      setLocale('en-US')
      expect(setItem).toHaveBeenCalledWith('derate-locale:v1', 'en-US')
      expect(setItem).toHaveBeenCalledTimes(1)
      setLocale('unknown')
      expect(setItem).toHaveBeenCalledTimes(1)
      setItem.mockImplementation(() => {
        throw Error('storage unavailable')
      })
      expect(() => setLocale('zh-CN')).not.toThrow()
      expect(locale.value).toBe('zh-CN')
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('formats equal named placeholders from both resources without modifying input data', () => {
    const values = Object.freeze({ total: 8, recognized: 7, draft: 2, verified: 1 })
    try {
      setLocale('en-US')
      expect(t('materials.rows-summary', values)).toBe(
        '8 rows · 7 recognized · 2 drafts · 1 verified'
      )
      expect(t('catalog.error-member-line', { member: 'parts.jsonl', row: 3 })).toBe(
        ' (parts.jsonl, line 3)'
      )
      setLocale('zh-CN')
      expect(t('materials.rows-summary', values)).toBe(
        '共 8 行 · 已识别 7 行 · 草稿填入 2 行 · 已核验 1 行'
      )
      expect(t('catalog.error-member-line', { member: 'parts.jsonl', row: 3 })).toBe(
        '（parts.jsonl 第 3 行）'
      )
    } finally {
      setLocale('zh-CN')
    }
  })
})
