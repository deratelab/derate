<script setup lang="ts">
/**
 * 全局配置：Element Plus size 透传 + 中文 locale
 */
import zhCn from 'element-plus/es/locale/lang/zh-cn'

defineOptions({ name: 'ConfigGlobal' })

defineProps<{
  size?: 'large' | 'default' | 'small'
}>()
</script>

<template>
  <el-config-provider :size="size" :locale="zhCn">
    <slot></slot>
  </el-config-provider>
</template>
