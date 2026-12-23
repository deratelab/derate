<script setup lang="ts">
import { tr } from '@/composables/useLocale'
/** Navigation over the existing Worker pool; this component owns no candidates or state. */
defineProps<{
  offset: number
  loadedCount: number
  totalCount: number | null
  availableCount: number
  complete: boolean
  hasMore: boolean
  hasPrevious: boolean
  busy?: boolean
}>()
const emit = defineEmits<{
  (event: 'next-page' | 'previous-page'): void
}>()
</script>

<template>
  <nav class="pool-pagination" :aria-label="tr('完整候选池分页', 'Candidate pool paging')" data-testid="pool-pagination">
    <span data-testid="pool-page-range">
      {{ tr('当前批次', 'Current batch') }} {{ loadedCount ? `${offset + 1}–${offset + loadedCount}` : '0' }} /
      {{
        complete && totalCount !== null
          ? tr(`${totalCount} 条`, `${totalCount} items`)
          : tr(`已可用 ${availableCount} 条，总数未知`, `${availableCount} available; total unknown`)
      }}
      {{ tr('；分组仅覆盖当前批次', '; groups cover the current batch only') }}
    </span>
    <el-button
      size="small"
      :disabled="busy || !hasPrevious"
      data-testid="pool-previous-page"
      @click="emit('previous-page')"
      >{{ tr('上一批', 'Previous batch') }}</el-button
    >
    <el-button
      size="small"
      :disabled="busy || !hasMore"
      data-testid="pool-next-page"
      @click="emit('next-page')"
      >{{ tr('下一批', 'Next batch') }}</el-button
    >
  </nav>
</template>

<style scoped>
.pool-pagination {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 8px;
}

.pool-pagination > span {
  margin-right: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
