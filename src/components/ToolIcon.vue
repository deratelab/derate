<script setup lang="ts">
/**
 * 工具图标组件
 *
 * 优先渲染注册表 `ep:xxx` 对应的 Element Plus 图标；
 * 图标未收录时回退为工具名称首字符。
 */
import { computed } from 'vue'
import { iconFallbackText, resolveToolIcon } from '@/utils/icon'

const props = defineProps<{
  /** 工具注册表图标名（`ep:xxx` 或裸组件名） */
  icon: string
  /** 工具名称（回退首字符用） */
  name: string
}>()

const iconComponent = computed(() => resolveToolIcon(props.icon))
</script>

<template>
  <el-icon v-if="iconComponent" class="tool-icon-el" aria-hidden="true">
    <component :is="iconComponent" />
  </el-icon>
  <span v-else class="tool-icon-fallback">{{ iconFallbackText(name) }}</span>
</template>

<style scoped>
.tool-icon-el,
.tool-icon-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

.tool-icon-fallback {
  font-weight: 700;
}
</style>
