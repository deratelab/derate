<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { categoryText } from '../materialPresentation'
import { canonicalManufacturerName } from '@/domain/part-number'
import { buildEntrySummary } from '@/features/materials/part-number/part-summary'
import type { UiRun } from './ui-run'
import type { BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
defineProps<{ run: UiRun }>()
const emit = defineEmits<{
  (e: 'detail', fact: BusinessFact): void
  (e: 'page', offset: number): void
}>()
</script>
<template>
  <section v-if="run.view.opaqueCount" class="ps-opaque" data-testid="opaque-catalog-results">
    <div class="ps-opaque-head">
      <h3
        >{{ t('materials.verified-catalog-records-identity-and-evidence-only') }} ·
        {{ run.view.opaqueCount }} {{ t('materials.items') }}</h3
      >
      <p>{{
        t('materials.this-category-displays-identity-parameters-and-manufacturer-evidence-only-it')
      }}</p>
    </div>
    <div class="ps-opaque-list">
      <div
        v-for="fact in run.opaqueFacts"
        :key="fact.identity"
        class="ps-opaque-item"
        data-testid="opaque-catalog-item"
      >
        <div class="ps-opaque-main">
          <div class="ps-opaque-identity">
            <span class="ps-opaque-mpn">{{ fact.entry.partNumber }}</span>
            <el-tag size="small" type="info">
              {{ categoryText(fact.entry.category) }}
            </el-tag>
            <span class="ps-opaque-mfr">
              {{ canonicalManufacturerName(fact.entry.manufacturer, fact.entry.category) }}
            </span>
          </div>
          <div
            v-if="buildEntrySummary(fact.entry)"
            class="ps-opaque-summary"
            data-testid="opaque-summary"
          >
            {{ buildEntrySummary(fact.entry) }}
          </div>
        </div>
        <el-button
          size="small"
          type="primary"
          link
          data-testid="opaque-detail-btn"
          @click="emit('detail', fact)"
          >{{ t('materials.view-read-only-record') }}</el-button
        >
      </div>
    </div>
    <div v-if="run.view.opaqueCount > 20" class="ps-opaque-paging">
      <el-button
        size="small"
        :disabled="!run.opaqueOffset"
        @click="emit('page', Math.max(0, (run.opaqueOffset ?? 0) - 20))"
        >{{ t('materials.previous-reference-records') }}</el-button
      >
      <el-button
        size="small"
        :disabled="(run.opaqueOffset ?? 0) + (run.opaqueFacts?.length ?? 0) >= run.view.opaqueCount"
        @click="emit('page', (run.opaqueOffset ?? 0) + 20)"
        >{{ t('materials.next-reference-records') }}</el-button
      >
    </div>
  </section>
</template>
<style scoped lang="scss">
.ps-opaque {
  display: flex;
  padding: 12px;
  margin: 0;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-card, 6px);
  flex-direction: column;
  gap: 8px;
}

.ps-opaque-head h3 {
  margin: 0 0 2px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-head p {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.ps-opaque-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ps-opaque-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.ps-opaque-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.ps-opaque-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.ps-opaque-mpn {
  min-width: 0;
  overflow-wrap: anywhere;
  font-family: var(--tool-font-mono);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-mfr {
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}

.ps-opaque-summary {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.ps-opaque-paging {
  display: flex;
  gap: 8px;
}
</style>
