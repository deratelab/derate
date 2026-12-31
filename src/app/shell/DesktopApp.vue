<script setup lang="ts">
import { provide, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDesktopTheme } from '@/composables/useDesktopTheme'
import { resolveConverterSubmode } from '@/features/calculator/converter-mode'
import { openToolSearchKey, useGlobalShortcuts } from './useGlobalShortcuts'
import {
  registerLinkageNavigator,
  syncLinkageWithRoute
} from '@/features/materials/calculator-linkage'
import ConfigGlobal from './ConfigGlobal.vue'
import ToolSearchDialog from './navigation/ToolSearchDialog.vue'

defineOptions({ name: 'TauriApp' })

useDesktopTheme()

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
    syncLinkageWithRoute(route.path, resolveConverterSubmode(route.query.mode))
  },
  { immediate: true }
)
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
