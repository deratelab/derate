<script setup lang="ts">
/**
 * 全局配置：Element Plus size 透传 + 中文 locale
 */
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import en from 'element-plus/es/locale/lang/en'
import { computed, watchEffect } from 'vue'
import { locale } from '@/composables/useLocale'

const elementLocale = computed(() => (locale.value === 'en-US' ? en : zhCn))
watchEffect(() => {
  if (typeof document !== 'undefined') document.documentElement.lang = locale.value
})

defineOptions({ name: 'ConfigGlobal' })

defineProps<{
  size?: 'large' | 'default' | 'small'
}>()
</script>

<template>
  <el-config-provider :size="size" :locale="elementLocale">
    <slot></slot>
  </el-config-provider>
</template>
