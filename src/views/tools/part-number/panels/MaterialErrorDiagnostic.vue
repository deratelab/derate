<script setup lang="ts">
import { t } from '@/composables/useLocale'

defineProps<{ context?: 'bom' | 'selection' }>()
</script>

<template>
  <details class="wb-muted" data-testid="material-error-diagnostic">
    <summary>{{ t('materials.feedback-diagnostic') }}</summary>
    <p>{{ t('materials.feedback-diagnostic-withheld') }}</p>
    <p>{{
      context === 'bom'
        ? t('materials.feedback-retry-bom')
        : context === 'selection'
          ? t('materials.feedback-retry-selection')
          : t('materials.feedback-retry-input')
    }}</p>
  </details>
</template>
