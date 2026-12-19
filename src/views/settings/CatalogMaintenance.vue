<script setup lang="ts">
import CatalogLocalMaintenance from './CatalogLocalMaintenance.vue'
import { hasNativeCatalog } from '@/data/catalog/application'

defineOptions({ name: 'CatalogMaintenance' })
</script>

<template>
  <CatalogLocalMaintenance v-if="hasNativeCatalog()" />
  <section v-else data-testid="catalog-maintenance" class="catalog-maintenance">
    <h3>本地元器件库</h3>
    <p>请在桌面应用中管理 Catalog 数据包。</p>
  </section>
</template>
