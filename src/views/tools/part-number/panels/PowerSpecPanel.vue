<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { materialViewLabel } from '../materialViewLabel'
import { computed, reactive, shallowRef, watch } from 'vue'
import {
  evaluatePowerFilter, parsePowerFilter,
  type PowerFilterFields, type PowerFilterRequest
} from '@/features/materials/part-number/power-filter'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'

const props = defineProps<{ category: 'dcdc' | 'ldo'; items: readonly LocalCatalogItem[] }>()
const form = reactive<PowerFilterFields>({})
const active = shallowRef<PowerFilterRequest | null>(null)
const invalid = shallowRef<keyof PowerFilterFields | null>(null)
const common = [
  ['inputMin', '最低输入电压 (V)'], ['inputMax', '最高输入电压 (V)'],
  ['outputVoltage', '所需输出电压 (V)'], ['outputCurrent', '所需输出电流 (A)']
] as const
const results = computed(() => {
  const request = active.value
  if (!request) return []
  return props.items.filter(item => item.record.schemaKey === props.category && item.record.status !== 'tombstone')
    .flatMap(item => {
      const specs = item.record.specs
      const values = specs !== null && typeof specs === 'object' && !Array.isArray(specs)
        ? specs as Readonly<Record<string, unknown>> : {}
      const result = evaluatePowerFilter(request, values)
      return result.status === 'mismatch' ? [] : [{ item, result }]
    })
})
function submit(): void {
  const parsed = parsePowerFilter(props.category, form)
  invalid.value = parsed.ok ? null : parsed.field
  active.value = parsed.ok ? parsed.request : null
}
watch(() => props.items, () => { active.value = null })
</script>

<template>
  <section class="power-spec" data-testid="power-spec-panel" :aria-label="category === 'dcdc' ? t('materials.dc-dc-specification-filter') : t('materials.ldo-specification-filter')">
    <p>{{ t('materials.filter-catalog-records-only-no-automatic-recommendations-or-part-generation') }}</p>
    <form class="power-spec-form" @submit.prevent="submit">
      <label v-for="[key, label] in common" :key="key">
        {{ materialViewLabel(label) }}
        <input v-model="form[key]" :data-testid="'power-field-' + key" :aria-invalid="invalid === key" />
      </label>
      <label>
        {{ t('materials.output-mode') }}
        <select v-model="form.outputMode" data-testid="power-field-outputMode">
          <option value="">{{ t('materials.any') }}</option><option value="fixed">{{ t('materials.fixed') }}</option><option value="adjustable">{{ t('materials.adjustable') }}</option>
        </select>
      </label>
      <label v-if="category === 'dcdc'">
        {{ t('materials.topology') }}
        <select v-model="form.topology" data-testid="power-field-topology">
          <option value="">{{ t('materials.any') }}</option><option value="buck">Buck</option>
          <option value="boost">Boost</option><option value="buck_boost">Buck-Boost</option>
        </select>
      </label>
      <template v-else>
        <label>{{ t('materials.typical-dropout-limit-v') }}<input v-model="form.maxDropout" data-testid="power-field-maxDropout" :aria-invalid="invalid === 'maxDropout'" /></label>
        <label>{{ t('materials.dropout-test-temperature-c') }}<input v-model="form.dropoutTemperature" data-testid="power-field-dropoutTemperature" :aria-invalid="invalid === 'dropoutTemperature'" /></label>
      </template>
      <button class="wb-button" type="submit" data-testid="power-submit">{{ t('materials.filter-catalog') }}</button>
    </form>
    <p v-if="invalid" role="alert">{{ t('materials.check-input-units-ranges-and-dropout-test-conditions') }}</p>
    <template v-if="active">
      <p aria-live="polite">{{ t('materials.candidate-records') }} {{ results.length }} {{ t('materials.entries') }}</p>
      <ul data-testid="power-results">
        <li v-for="{ item, result } in results.slice(0, 100)" :key="item.partKey" :data-match="result.status">
          <span class="wb-tabular">{{ item.record.mpn }}</span> · {{ item.record.mfr }} ·
          {{ result.status === 'match' ? t('materials.specifications-match') : t('materials.specifications-require-confirmation') }} · {{ t('materials.reference-only') }}
        </li>
      </ul>
      <p v-if="results.length > 100">{{ t('materials.showing-the-first-100-records-narrow-the-filters') }}</p>
    </template>
  </section>
</template>

<style scoped>
.power-spec {
  padding-top: 12px;
}

.power-spec-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
}

.power-spec-form label {
  display: grid;
  gap: 4px;
}

.power-spec-form input,
.power-spec-form select {
  min-width: 0;
}
</style>
