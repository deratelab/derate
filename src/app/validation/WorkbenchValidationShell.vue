<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue'
import PartSelectionTool from '@/views/tools/part-number/PartSelectionTool.vue'

const CatalogMaintenance = defineAsyncComponent(
  () => import('@/features/settings/CatalogMaintenance.vue')
)
const maintenance = ref(false)
</script>

<template>
  <div class="validation-shell">
    <nav class="validation-nav" aria-label="隔离验证工具">
      <el-button size="small" :aria-pressed="!maintenance" @click="maintenance = false"
        >选型工作台</el-button
      >
      <el-button size="small" :aria-pressed="maintenance" @click="maintenance = true"
        >本地器件库</el-button
      >
    </nav>
    <main v-show="!maintenance" class="validation-content">
      <PartSelectionTool />
    </main>
    <section v-if="maintenance" class="validation-content" aria-label="本地器件库">
      <CatalogMaintenance />
    </section>
  </div>
</template>

<style scoped>
.validation-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

.validation-nav {
  display: flex;
  padding: 6px 10px;
  border-bottom: 1px solid var(--el-border-color-light);
  gap: 6px;
}

.validation-content {
  flex: 1;
  min-height: 0;
  padding: 8px;
  overflow: auto;
}
</style>
