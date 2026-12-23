<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { computed } from 'vue'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

const settings = useDesktopSettingsStoreWithOut()
const hint = computed(() => {
  switch (settings.displayStorageStatus) {
    case 'persisted': return ''
    case 'recovered-invalid': return tr('显示设置无法识别，当前保留有效显示设置；原存储内容未被覆盖。', 'Unrecognized display settings; valid settings retained and original storage not overwritten.')
    case 'read-unavailable': return tr('无法读取显示设置，当前显示设置仅本次会话有效。', 'Cannot read display settings; current settings apply to this session only.')
    case 'session-only': return tr('显示设置保存失败，仅本次会话有效。', 'Display settings could not be saved; session only.')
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
    <el-button v-if="canRetry" size="small" link data-testid="display-settings-retry" @click="settings.persistDisplaySettings()">{{ tr('重试保存显示设置', 'Retry saving display settings') }}</el-button>
  </div>
</template>
