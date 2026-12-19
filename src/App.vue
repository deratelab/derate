<script setup lang="ts">
import { onMounted, provide, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDesktopTheme } from '@/composables/useDesktopTheme'
import { useOfflineMode } from '@/composables/useOfflineMode'
import { openToolSearchKey, useGlobalShortcuts } from '@/composables/useGlobalShortcuts'
import { startupAutoCheck } from '@/composables/useUpdater'
import {
  registerLinkageNavigator,
  syncLinkageWithRoute
} from '@/features/materials/calculator-linkage'
import ConfigGlobal from '@/components/ConfigGlobal.vue'
import ToolSearchDialog from '@/components/tool/ToolSearchDialog.vue'

defineOptions({ name: 'TauriApp' })

useDesktopTheme()

// 离线模式监测
useOfflineMode()

const route = useRoute()
const router = useRouter()
registerLinkageNavigator((to) => router.push(to))

// 全局快捷键：Ctrl+K 工具搜索弹窗 + Ctrl+1..5 快速切换工具
const {
  searchVisible,
  searchKeyword,
  activeIndex,
  filteredTools: searchTools,
  quickTools,
  openSearch,
  jumpToTool
} = useGlobalShortcuts()
provide(openToolSearchKey, openSearch)

watch(
  () => [route.path, route.query.view, route.query.fn, route.query.section, route.query.mode],
  () => {
    syncLinkageWithRoute(route.path)
  },
  { immediate: true }
)

onMounted(() => {
  startupAutoCheck()
})
</script>

<template>
  <ConfigGlobal>
    <div class="tauri-app-shell">
      <div class="tauri-content">
        <RouterView />
      </div>
    </div>

    <!-- 全局工具搜索弹窗（Ctrl+K） -->
    <ToolSearchDialog
      v-model="searchVisible"
      v-model:keyword="searchKeyword"
      v-model:active-index="activeIndex"
      :tools="searchTools"
      :quick-tools="quickTools"
      @select="jumpToTool"
    />
  </ConfigGlobal>
</template>

<style lang="scss">
.size {
  width: 100%;
  height: 100%;
}

html, body {
  @extend .size;

  padding: 0 !important;
  margin: 0;
  overflow: hidden;

  #app {
    @extend .size;
  }
}

.tauri-app-shell {
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  flex-direction: column;
}

.tauri-content {
  flex: 1;
  overflow: hidden;
}
</style>
