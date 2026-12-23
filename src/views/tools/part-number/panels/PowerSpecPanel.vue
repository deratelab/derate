<script setup lang="ts">
import { tr } from '@/composables/useLocale'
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
  <section class="power-spec" data-testid="power-spec-panel" :aria-label="category === 'dcdc' ? tr('DC-DC 规格筛选', 'DC-DC specification filter') : tr('LDO 规格筛选', 'LDO specification filter')">
    <p>{{ tr('仅筛选器件库记录，不自动推荐或生成料号。证据未核对的记录仅供参考。', 'Filter catalog records only; no automatic recommendations or part generation. Records without verified evidence are reference only.') }}</p>
    <form class="power-spec-form" @submit.prevent="submit">
      <label v-for="[key, label] in common" :key="key">
        {{ materialViewLabel(label) }}
        <input v-model="form[key]" :data-testid="'power-field-' + key" :aria-invalid="invalid === key" />
      </label>
      <label>
        {{ tr('输出模式', 'Output mode') }}
        <select v-model="form.outputMode" data-testid="power-field-outputMode">
          <option value="">{{ tr('任意', 'Any') }}</option><option value="fixed">{{ tr('固定', 'Fixed') }}</option><option value="adjustable">{{ tr('可调', 'Adjustable') }}</option>
        </select>
      </label>
      <label v-if="category === 'dcdc'">
        {{ tr('拓扑', 'Topology') }}
        <select v-model="form.topology" data-testid="power-field-topology">
          <option value="">{{ tr('任意', 'Any') }}</option><option value="buck">Buck</option>
          <option value="boost">Boost</option><option value="buck_boost">Buck-Boost</option>
        </select>
      </label>
      <template v-else>
        <label>{{ tr('典型压差上限 (V)', 'Typical dropout limit (V)') }}<input v-model="form.maxDropout" data-testid="power-field-maxDropout" :aria-invalid="invalid === 'maxDropout'" /></label>
        <label>{{ tr('压差对照温度 (°C)', 'Dropout test temperature (°C)') }}<input v-model="form.dropoutTemperature" data-testid="power-field-dropoutTemperature" :aria-invalid="invalid === 'dropoutTemperature'" /></label>
      </template>
      <button class="wb-button" type="submit" data-testid="power-submit">{{ tr('筛选器件库', 'Filter catalog') }}</button>
    </form>
    <p v-if="invalid" role="alert">{{ tr('请检查输入单位、范围和压差测试条件。', 'Check input units, ranges and dropout test conditions.') }}</p>
    <template v-if="active">
      <p aria-live="polite">{{ tr('候选记录', 'Candidate records') }} {{ results.length }} {{ tr('条', 'entries') }}</p>
      <ul data-testid="power-results">
        <li v-for="{ item, result } in results.slice(0, 100)" :key="item.partKey" :data-match="result.status">
          <span class="wb-tabular">{{ item.record.mpn }}</span> · {{ item.record.mfr }} ·
          {{ result.status === 'match' ? tr('规格符合', 'Specifications match') : tr('规格待确认', 'Specifications require confirmation') }} · {{ tr('仅供参考', 'Reference only') }}
        </li>
      </ul>
      <p v-if="results.length > 100">{{ tr('仅显示前 100 条，请收窄筛选条件。', 'Showing the first 100 records. Narrow the filters.') }}</p>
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
