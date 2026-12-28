/**
 * 轻量本地缓存（localStorage + JSON），替代共享 web-storage-cache
 */
export const CACHE_KEY = {
  IS_DARK: 'isDark'
}

interface WsCache {
  get(key: string): unknown
  set(key: string, value: unknown): void
  delete(key: string): void
}

export const useCache = (): { wsCache: WsCache } => {
  const wsCache: WsCache = {
    get(key: string): unknown {
      try {
        const raw = localStorage.getItem(key)
        return raw === null ? null : JSON.parse(raw)
      } catch {
        return null
      }
    },
    set(key: string, value: unknown): void {
      try {
        localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // 隐私模式等场景忽略
      }
    },
    delete(key: string): void {
      try {
        localStorage.removeItem(key)
      } catch {
        /* 仅本次会话生效 */
      }
    }
  }

  return { wsCache }
}
