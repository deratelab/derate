<script setup lang="ts">
import { computed } from 'vue'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

const settings = useDesktopSettingsStoreWithOut()
const hint = computed(() => {
  switch (settings.displayStorageStatus) {
    case 'persisted': return ''
    case 'recovered-invalid': return '显示设置无法识别，当前保留有效显示设置；原存储内容未被覆盖。'
    case 'read-unavailable': return '无法读取显示设置，当前显示设置仅本次会话有效。'
    case 'session-only': return '显示设置保存失败，仅本次会话有效。'
    default: return ''
  }
})
const canRetry = computed(() =>
  ['recovered-invalid', 'read-unavailable', 'session-only'].includes(settings.displayStorageStatus)
)
</script>

<template>
  <div v-if="hint" role="status" data-testid="display-settings-status">
    <span>{{ hint }}</span>
    <el-button v-if="canRetry" size="small" link data-testid="display-settings-retry" @click="settings.persistDisplaySettings()">重试保存显示设置</el-button>
  </div>
</template>
