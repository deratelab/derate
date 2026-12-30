<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { CopyDocument } from '@element-plus/icons-vue'
import { copyMaterialText } from './materialCopy'

const props = defineProps<{
  submitted: string
  changed: boolean
  testid: string
  scope?: string
}>()

function copy() {
  return copyMaterialText(props.submitted, () => t('materials.copied-submitted-input'))
}
</script>
<template>
  <p class="smart-committed-source" :data-testid="testid" role="status">
    <span>{{
      changed
        ? t('materials.results-correspond-to-submitted-input')
        : t('materials.current-input-results')
    }}</span>
    <span v-if="changed" class="smart-request-text">{{ submitted }}</span>
    <span v-if="scope"> · {{ scope }}</span>
    <el-button
      size="small"
      text
      class="smart-request-copy"
      :aria-label="t('materials.copy-submitted-input-smart-selection-panel', { submitted })"
      :title="t('materials.copy-submitted-input')"
      @click="copy"
      ><el-icon aria-hidden="true"><CopyDocument /></el-icon
    ></el-button>
  </p>
</template>
<style scoped>
.smart-committed-source {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.smart-request-copy {
  min-width: 24px;
  min-height: 24px;
  padding: 2px;
}

.smart-request-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
