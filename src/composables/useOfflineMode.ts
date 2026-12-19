/**
 * 离线模式管理
 *
 * 1. 检测网络状态（navigator.onLine）
 * 2. 当前仅基于 navigator.onLine 检测（连通性探活待后续实现）
 * 3. 提供响应式 isOffline 状态
 * 4. 自动切换 TauriAppStore 的 appMode
 */
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useTauriAppStoreWithOut } from '@/stores/tauriApp'

/** 离线模式 composable */
export function useOfflineMode() {
  const tauriAppStore = useTauriAppStoreWithOut()
  const isOnline = ref(navigator.onLine)
  // 派生状态：始终与 isOnline 保持同步，且具备响应性
  const isOffline = computed(() => !isOnline.value)

  /** 网络状态变化处理 */
  function handleOnline() {
    isOnline.value = true
    tauriAppStore.setAppMode('online')
  }

  function handleOffline() {
    isOnline.value = false
    tauriAppStore.setAppMode('offline')
  }

  onMounted(() => {
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    // 初始同步
    tauriAppStore.setAppMode(navigator.onLine ? 'online' : 'offline')
  })

  onUnmounted(() => {
    window.removeEventListener('online', handleOnline)
    window.removeEventListener('offline', handleOffline)
  })

  return {
    isOnline,
    isOffline
  }
}
