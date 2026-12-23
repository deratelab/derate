import { describe, expect, it, vi } from 'vitest'
import { locale, parseLocale, setLocale, tr } from '@/composables/useLocale'
describe('desktop locale', () => {
  it('defaults closed to Chinese and switches display only for supported locales', () => {
    expect(parseLocale(undefined)).toBe('zh-CN')
    expect(parseLocale('en')).toBe('zh-CN')
    setLocale('en-US')
    expect(locale.value).toBe('en-US')
    expect(tr('设置', 'Settings')).toBe('Settings')
    setLocale('unsupported')
    expect(locale.value).toBe('en-US')
    setLocale('zh-CN')
    expect(tr('设置', 'Settings')).toBe('设置')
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
      setItem.mockImplementation(() => { throw Error('storage unavailable') })
      expect(() => setLocale('zh-CN')).not.toThrow()
      expect(locale.value).toBe('zh-CN')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
