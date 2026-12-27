<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed, reactive, shallowRef, watch } from 'vue'
import { canonicalManufacturerName } from '@/domain/part-number'
import {
  evaluatePowerFilter,
  parsePowerFilter,
  type PowerFilterFields,
  type PowerFilterRequest
} from '@/features/materials/part-number/power-filter'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'

const props = defineProps<{ category: 'dcdc' | 'ldo'; items: readonly LocalCatalogItem[] }>()
const emit = defineEmits<{
  (e: 'detail', item: LocalCatalogItem): void
  (e: 'select', item: LocalCatalogItem): void
}>()
const form = reactive<PowerFilterFields>({})
const active = shallowRef<PowerFilterRequest | null>(null)
const invalid = shallowRef<keyof PowerFilterFields | null>(null)
const common = [
  ['inputMin', 'materials.minimum-input-voltage-v'],
  ['inputMax', 'materials.maximum-input-voltage-v'],
  ['outputVoltage', 'materials.required-output-voltage-v'],
  ['outputCurrent', 'materials.required-output-current-a']
] as const

function specsOf(item: LocalCatalogItem): Readonly<Record<string, unknown>> {
  const specs = item.record.specs
  return specs !== null && typeof specs === 'object' && !Array.isArray(specs)
    ? (specs as Readonly<Record<string, unknown>>)
    : {}
}
function num(specs: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = specs[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function manufacturerText(item: LocalCatalogItem): string {
  const raw =
    typeof item.record.manufacturerName === 'string' && item.record.manufacturerName.trim()
      ? item.record.manufacturerName
      : item.record.mfr
  return canonicalManufacturerName(raw, props.category)
}
function packageText(item: LocalCatalogItem): string {
  return typeof item.record.packageCode === 'string' && item.record.packageCode.trim()
    ? item.record.packageCode
    : '—'
}
function vinText(specs: Readonly<Record<string, unknown>>): string {
  const min = num(specs, 'inputVoltageMinV')
  const max = num(specs, 'inputVoltageMaxV')
  if (min !== null && max !== null) return `${min}–${max} V`
  if (min !== null) return `≥${min} V`
  if (max !== null) return `≤${max} V`
  return '—'
}
function voutText(specs: Readonly<Record<string, unknown>>): string {
  const mode = specs.outputMode
  if (mode === 'fixed') {
    const fixed = num(specs, 'outputVoltageV')
    return fixed !== null ? `${fixed} V (${t('materials.fixed')})` : t('materials.fixed')
  }
  if (mode === 'adjustable') {
    const min = num(specs, 'outputVoltageMinV')
    const max = num(specs, 'outputVoltageMaxV')
    const range =
      min !== null && max !== null
        ? `${min}–${max} V`
        : min !== null
          ? `≥${min} V`
          : max !== null
            ? `≤${max} V`
            : ''
    return range ? `${range} (${t('materials.adjustable')})` : t('materials.adjustable')
  }
  return '—'
}
function ioutText(specs: Readonly<Record<string, unknown>>): string {
  const max = num(specs, 'outputCurrentMaxA')
  return max !== null ? `${max} A` : '—'
}
function extraSpecText(specs: Readonly<Record<string, unknown>>): string {
  if (props.category === 'dcdc') {
    if (specs.topology === 'buck') return 'Buck'
    if (specs.topology === 'boost') return 'Boost'
    if (specs.topology === 'buck_boost') return 'Buck-Boost'
    return '—'
  }
  const dropout = num(specs, 'dropoutTypV')
  if (dropout === null) return '—'
  const current = num(specs, 'dropoutTestCurrentA')
  const output = num(specs, 'dropoutTestOutputVoltageV')
  const temp = num(specs, 'dropoutTestTemperatureC')
  const cond = [
    current !== null ? `${current}A` : '',
    output !== null ? `${output}V` : '',
    temp !== null ? `${temp}°C` : ''
  ].filter(Boolean)
  return cond.length ? `${dropout} V @ ${cond.join('/')}` : `${dropout} V`
}
function lifecycleWarning(item: LocalCatalogItem): string {
  if (item.record.lifecycleStatus === 'nrnd') return t('materials.lifecycle-nrnd')
  if (item.record.lifecycleStatus === 'eol') return t('materials.lifecycle-eol')
  if (item.record.lifecycleStatus === 'obsolete') return t('materials.lifecycle-obsolete')
  return ''
}
function trustTone(item: LocalCatalogItem): 'reference' | 'warning' {
  return lifecycleWarning(item) ? 'warning' : 'reference'
}
function trustLabel(item: LocalCatalogItem): string {
  const life = lifecycleWarning(item)
  const base =
    item.record.status === 'draft'
      ? `${t('materials.draft')} ${t('materials.unverified')}`
      : item.origin === 'embedded'
        ? `${t('materials.built-in-reference')} · ${t('materials.reference-only')} ${t('materials.unverified')}`
        : `${t('materials.external-catalog-reference')} · ${t('materials.reference-only')} ${t('materials.unverified')}`
  return life ? `${base} · ${life}` : base
}

const results = computed(() => {
  const request = active.value
  if (!request) return []
  return props.items
    .filter(
      (item) => item.record.schemaKey === props.category && item.record.status !== 'tombstone'
    )
    .flatMap((item) => {
      const specs = specsOf(item)
      const result = evaluatePowerFilter(request, specs)
      return result.status === 'mismatch' ? [] : [{ item, specs, result }]
    })
})
function submit(): void {
  const parsed = parsePowerFilter(props.category, form)
  invalid.value = parsed.ok ? null : parsed.field
  active.value = parsed.ok ? parsed.request : null
}
watch(
  form,
  () => {
    active.value = null
    invalid.value = null
  },
  { flush: 'sync' }
)
watch(
  () => props.items,
  () => {
    active.value = null
  }
)
</script>

<template>
  <section
    class="power-spec"
    data-testid="power-spec-panel"
    :aria-label="
      category === 'dcdc'
        ? t('materials.dc-dc-specification-filter')
        : t('materials.ldo-specification-filter')
    "
  >
    <p class="power-spec-disclaimer">{{
      t('materials.filter-catalog-records-only-no-automatic-recommendations-or-part-generation')
    }}</p>
    <form class="power-spec-form" @submit.prevent="submit">
      <label v-for="[key, label] in common" :key="key">
        <span>{{ t(label) }}</span>
        <input
          v-model="form[key]"
          :data-testid="'power-field-' + key"
          :aria-invalid="invalid === key"
        />
      </label>
      <label>
        <span>{{ t('materials.output-mode') }}</span>
        <select v-model="form.outputMode" data-testid="power-field-outputMode">
          <option value="">{{ t('materials.any') }}</option
          ><option value="fixed">{{ t('materials.fixed') }}</option
          ><option value="adjustable">{{ t('materials.adjustable') }}</option>
        </select>
      </label>
      <label v-if="category === 'dcdc'">
        <span>{{ t('materials.topology') }}</span>
        <select v-model="form.topology" data-testid="power-field-topology">
          <option value="">{{ t('materials.any') }}</option
          ><option value="buck">Buck</option>
          <option value="boost">Boost</option
          ><option value="buck_boost">Buck-Boost</option>
        </select>
      </label>
      <template v-else>
        <label
          ><span>{{ t('materials.typical-dropout-limit-v') }}</span
          ><input
            v-model="form.maxDropout"
            data-testid="power-field-maxDropout"
            :aria-invalid="invalid === 'maxDropout'"
        /></label>
        <label
          ><span>{{ t('materials.dropout-test-temperature-c') }}</span
          ><input
            v-model="form.dropoutTemperature"
            data-testid="power-field-dropoutTemperature"
            :aria-invalid="invalid === 'dropoutTemperature'"
        /></label>
      </template>
      <button class="power-submit-btn" type="submit" data-testid="power-submit">{{
        t('materials.filter-catalog')
      }}</button>
    </form>
    <p v-if="invalid" class="power-alert" role="alert">{{
      t('materials.check-input-units-ranges-and-dropout-test-conditions')
    }}</p>
    <template v-if="active">
      <div class="power-results-head">
        <p aria-live="polite" class="power-results-count"
          >{{ t('materials.candidate-records') }} {{ results.length }}
          {{ t('materials.entries') }}</p
        >
        <p class="power-evidence-note">{{ t('materials.power-list-evidence-note') }}</p>
      </div>
      <div class="power-table-wrap">
        <table class="power-table" data-testid="power-results">
          <thead>
            <tr>
              <th>{{ t('materials.part-number') }}</th>
              <th>{{ t('materials.manufacturer') }}</th>
              <th>{{ t('materials.package') }}</th>
              <th>{{ t('materials.input-voltage') }}</th>
              <th>{{ t('materials.output-voltage') }}</th>
              <th>{{ t('materials.max-output-current') }}</th>
              <th>{{
                category === 'dcdc' ? t('materials.topology') : t('materials.typical-dropout')
              }}</th>
              <th>{{ t('materials.filter-match-status') }}</th>
              <th>{{ t('materials.trust-and-source') }}</th>
              <th>{{ t('materials.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="{ item, specs, result } in results.slice(0, 100)"
              :key="item.partKey"
              :data-match="result.status"
            >
              <td class="wb-tabular">{{ item.record.mpn }}</td>
              <td>{{ manufacturerText(item) }}</td>
              <td class="wb-tabular">{{ packageText(item) }}</td>
              <td class="wb-tabular">{{ vinText(specs) }}</td>
              <td class="wb-tabular">{{ voutText(specs) }}</td>
              <td class="wb-tabular">{{ ioutText(specs) }}</td>
              <td class="wb-tabular">{{ extraSpecText(specs) }}</td>
              <td>{{
                result.status === 'match'
                  ? t('materials.specifications-match')
                  : t('materials.specifications-require-confirmation')
              }}</td>
              <td>
                <span class="wb-trust-badge" :data-trust-tone="trustTone(item)">{{
                  trustLabel(item)
                }}</span>
              </td>
              <td class="power-actions">
                <button
                  type="button"
                  class="power-action-btn"
                  data-testid="power-detail-btn"
                  @click="emit('detail', item)"
                >
                  {{ t('materials.details-evidence') }}
                </button>
                <button
                  type="button"
                  class="power-action-btn"
                  data-testid="power-select-btn"
                  @click="emit('select', item)"
                >
                  {{ t('materials.add-to-results') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="results.length > 100" class="power-evidence-note">{{
        t('materials.showing-the-first-100-records-narrow-the-filters')
      }}</p>
    </template>
  </section>
</template>

<style scoped>
.power-spec {
  padding-top: 12px;
}

.power-spec-disclaimer {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
}

.power-spec-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
  align-items: end;
}

.power-spec-form label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
}

.power-spec-form input,
.power-spec-form select {
  height: 32px;
  min-width: 0;
  padding: 0 8px;
  font-size: 13px;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color));
  border-radius: var(--tool-radius-control, 6px);
  box-sizing: border-box;
}

.power-spec-form input[aria-invalid='true'] {
  border-color: var(--tool-wb-danger, var(--el-color-danger));
}

.power-submit-btn {
  height: 32px;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 500;
  color: var(--tool-wb-accent-contrast);
  cursor: pointer;
  background: var(--tool-wb-accent, var(--el-color-primary));
  border: 1px solid var(--tool-wb-accent, var(--el-color-primary));
  border-radius: var(--tool-radius-control, 6px);
}

.power-submit-btn:hover,
.power-submit-btn:focus-visible {
  opacity: 0.92;
}

.power-alert {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--tool-wb-danger, var(--el-color-danger));
}

.power-results-head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  align-items: baseline;
  margin: 12px 0 8px;
}

.power-results-count {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.power-evidence-note {
  margin: 0;
  font-size: 12px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
}

.power-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-control, 6px);
}

.power-table {
  width: 100%;
  font-size: 12px;
  border-collapse: collapse;
}

.power-table th,
.power-table td {
  padding: 7px 10px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--tool-wb-border, var(--el-border-color-lighter));
}

.power-table th {
  font-weight: 600;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
  white-space: nowrap;
  background: var(--tool-wb-subnav);
}

.power-table tbody tr:last-child td {
  border-bottom: none;
}

.power-actions {
  display: flex;
  gap: 8px;
  white-space: nowrap;
}

.power-action-btn {
  padding: 2px 6px;
  font-size: 12px;
  color: var(--tool-wb-accent, var(--el-color-primary));
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--tool-radius-sm);
}

.power-action-btn:hover,
.power-action-btn:focus-visible {
  background: var(--tool-wb-selected, var(--el-color-primary-light-9));
  border-color: var(--tool-wb-border, var(--el-border-color));
}
</style>
