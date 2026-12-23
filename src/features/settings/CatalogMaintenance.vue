<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import CatalogLocalMaintenance from './CatalogLocalMaintenance.vue'
import { hasNativeCatalog } from '@/features/catalog'

defineOptions({ name: 'CatalogMaintenance' })
</script>

<template>
  <CatalogLocalMaintenance v-if="hasNativeCatalog()" />
  <section v-else data-testid="catalog-maintenance" class="catalog-maintenance">
    <h3>{{ tr('本地元器件库', 'Local Catalog') }}</h3>
    <p>{{ tr('请在桌面应用中管理 Catalog 数据包。', 'Manage Catalog packages in the desktop app.') }}</p>
  </section>
</template>
