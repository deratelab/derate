<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed } from 'vue'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

const settings = useDesktopSettingsStoreWithOut()
const hint = computed(() => {
  switch (settings.displayStorageStatus) {
    case 'persisted':
      return ''
    case 'recovered-invalid':
      return t(
        'materials.unrecognized-display-settings-valid-settings-retained-and-original-storage-not'
      )
    case 'read-unavailable':
      return t('materials.cannot-read-display-settings-current-settings-apply-to-this-session')
    case 'session-only':
      return t('materials.display-settings-could-not-be-saved-session-only')
    default:
      return ''
  }
})
const canRetry = computed(() =>
  ['recovered-invalid', 'read-unavailable', 'session-only'].includes(settings.displayStorageStatus)
)
</script>

<template>
  <div v-if="hint" role="status" data-testid="display-settings-status">
    <span>{{ hint }}</span>
    <el-button
      v-if="canRetry"
      size="small"
      link
      data-testid="display-settings-retry"
      @click="settings.persistDisplaySettings()"
      >{{ t('materials.retry-saving-display-settings') }}</el-button
    >
  </div>
</template>
