<script setup lang="ts">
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
  <nav class="pool-pagination" aria-label="完整候选池分页" data-testid="pool-pagination">
    <span data-testid="pool-page-range">
      当前批次 {{ loadedCount ? `${offset + 1}–${offset + loadedCount}` : '0' }} /
      {{
        complete && totalCount !== null
          ? `${totalCount} 条`
          : `已可用 ${availableCount} 条，总数未知`
      }}
      ；分组仅覆盖当前批次
    </span>
    <el-button
      size="small"
      :disabled="busy || !hasPrevious"
      data-testid="pool-previous-page"
      @click="emit('previous-page')"
      >上一批</el-button
    >
    <el-button
      size="small"
      :disabled="busy || !hasMore"
      data-testid="pool-next-page"
      @click="emit('next-page')"
      >下一批</el-button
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
