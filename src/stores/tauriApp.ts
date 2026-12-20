import { defineStore } from 'pinia'
import { store } from '@/app/pinia'
import type { AppMode } from '@/types/tool'

export interface TauriAppState {
  /** 当前运行模式（在线/离线） */
  appMode: AppMode
}

export const useTauriAppStore = defineStore('tauri-app', {
  state: (): TauriAppState => ({
    appMode: 'online'
  }),
  getters: {
    getAppMode(): AppMode {
      return this.appMode
    },
    isOffline(): boolean {
      return this.appMode === 'offline'
    },
    isOnline(): boolean {
      return this.appMode === 'online'
    }
  },
  actions: {
    /** 设置运行模式 */
    setAppMode(mode: AppMode) {
      this.appMode = mode
    }
  }
})

/** 在组件外使用 store */
export const useTauriAppStoreWithOut = () => {
  return useTauriAppStore(store)
}
