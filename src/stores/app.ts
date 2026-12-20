import { defineStore } from 'pinia'
import { store } from '@/app/pinia'

/** 工具台轻量应用状态（主题/标题） */
export interface AppState {
  isDark: boolean
  title: string
}

export const useAppStore = defineStore('app', {
  state: (): AppState => ({
    isDark: false,
    title: import.meta.env.VITE_APP_TITLE?.trim() || 'Derate'
  }),
  getters: {
    getIsDark(state): boolean {
      return state.isDark
    },
    getTitle(state): string {
      return state.title
    }
  },
  actions: {
    setIsDark(dark: boolean) {
      this.isDark = dark
      document.documentElement.classList.toggle('dark', dark)
    }
  }
})

/** 在组件外使用 store */
export const useAppStoreWithOut = () => {
  return useAppStore(store)
}
