<script setup lang="ts">
import { t } from '@/composables/useLocale'

/**
 * 未注册 /tools 路径的最小反馈。
 *
 * 仅提示当前路径无可用的工具页面并返回工具台；不为已移除入口或历史 URL
 * 建立兼容跳转，也不伪装成任何真实工具。
 */
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { DEFAULT_TOOL_ROUTE } from '@/app/router/paths'

const route = useRoute()
const router = useRouter()
const currentPath = computed(() => route.fullPath)
</script>

<template>
  <div class="unknown-tool-path">
    <el-result
      icon="warning"
      :title="t('app.unknown-tool-page')"
      :sub-title="t('app.unknown-tool-path', { path: currentPath })"
    >
      <template #extra>
        <el-button type="primary" @click="router.push(DEFAULT_TOOL_ROUTE)">{{
          t('app.return-to-part-selection')
        }}</el-button>
      </template>
    </el-result>
  </div>
</template>

<style scoped>
.unknown-tool-path {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
  padding: var(--tool-page-padding);
}
</style>
