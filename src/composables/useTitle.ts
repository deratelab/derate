import { useAppStoreWithOut } from '@/stores/app'

/** 设置页面标题（工具台为「应用标题 - 页面名」） */
export const useTitle = (newTitle?: string): string => {
  const appStore = useAppStoreWithOut()
  const title = newTitle ? `${appStore.getTitle} - ${newTitle}` : appStore.getTitle
  if (typeof document !== 'undefined') {
    document.title = title
  }
  return title
}
