<script setup lang="ts">
import { t } from '@/composables/useLocale'
import CatalogLocalMaintenance from './CatalogLocalMaintenance.vue'
import { hasNativeCatalog } from '@/features/catalog'

defineOptions({ name: 'CatalogMaintenance' })
</script>

<template>
  <CatalogLocalMaintenance v-if="hasNativeCatalog()" />
  <section v-else data-testid="catalog-maintenance" class="catalog-maintenance">
    <h3>{{ t('catalog.local-catalog') }}</h3>
    <p>{{ t('catalog.manage-catalog-packages-in-the-desktop-app') }}</p>
  </section>
</template>
