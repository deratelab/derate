<script setup lang="ts">
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  PART_CATEGORY_LABELS,
  materialRuleCapabilities,
  type PartDatabaseEntry
} from '@/domain/part-number'
import {
  canonicalizeAutoRecommendationConfig,
  equivalentAutoRecommendationConfig,
  parseAutoRecommendationManufacturerKey,
  defaultAutoRecommendationConfig,
  defaultAutoRecommendationManufacturerConfig,
  type AutoRecommendationConfig,
  type AutoRecommendationManufacturerConfig,
  type AutoRecommendationMode,
  type AutoRecommendationSource
} from '@/features/materials/part-number/auto-recommendation-preferences'
import { getCatalogApplication } from '@/features/catalog'
import type { AutoRecommendationNamespace } from '@/features/materials/part-number/auto-recommendation-preferences'
import { useDesktopSettingsStoreWithOut } from './desktopSettings'
import {
  addRulePreferenceTargets,
  buildManufacturerPreferenceTargets,
  type ManufacturerPreferenceOption,
  type ManufacturerPreferenceSeries
} from './manufacturerPreferences'

defineOptions({ name: 'ManufacturerPreferences' })

const settingsStore = useDesktopSettingsStoreWithOut()
const categories = ['resistor', 'mlcc', 'inductor'] as const
const sourceKeys: Readonly<Record<AutoRecommendationSource, PlainLocaleMessageKey>> = {
  catalog: 'materials.source-local-catalog',
  bundled: 'materials.source-bundled-reference',
  rules: 'settings.preference-source-rules'
}
type Category = (typeof categories)[number]

const preferenceEntries = ref<readonly PartDatabaseEntry[]>([])
const preferenceNamespace = ref<AutoRecommendationNamespace>({ kind: 'bundled' })
const preferenceSourceText = ref(t('settings.reading-sources'))
const targets = computed(() =>
  addRulePreferenceTargets(
    buildManufacturerPreferenceTargets(preferenceEntries.value, preferenceNamespace.value),
    materialRuleCapabilities
  )
)
let stopCatalog: (() => void) | undefined
onMounted(async () => {
  const catalog = getCatalogApplication()
  stopCatalog = catalog.subscribe((state) => {
    const local = catalog.localFactsProjection
    preferenceEntries.value = local
      ? local.facts
          .filter((fact) => fact.parameterSupport === 'supported')
          .map((fact) => fact.entry)
      : []
    preferenceSourceText.value = !state.summary
      ? t('settings.reading-sources')
      : local
        ? ''
        : state.summary.label + '；' + state.summary.detail
    if (state.error)
      preferenceSourceText.value = [
        preferenceSourceText.value,
        t('settings.read-failed-retained-last-valid-facts-and-saved-preferences')
      ]
        .filter(Boolean)
        .join('；')
  })
  await catalog.loadFacts().catch(() => {})
})
onUnmounted(() => stopCatalog?.())

function cloneConfig(value: unknown): AutoRecommendationConfig {
  return canonicalizeAutoRecommendationConfig(value) ?? defaultAutoRecommendationConfig()
}

const draft = ref<AutoRecommendationConfig>(cloneConfig(settingsStore.recommendationConfig))
const draftRevision = ref(settingsStore.recommendationRevision)
const touched = ref(new Set<string>())
const conflict = computed(() => draftRevision.value !== settingsStore.recommendationRevision)
const dirty = computed(
  () => !equivalentAutoRecommendationConfig(draft.value, settingsStore.recommendationConfig)
)

defineExpose({ hasUnsavedChanges: () => dirty.value })

function touchedKey(
  category: import('@/domain/part-number').PartCategory,
  manufacturerKey: string
): string {
  return JSON.stringify([category, manufacturerKey])
}

function preferenceTestId(option: ManufacturerPreferenceOption): string {
  const key = parseAutoRecommendationManufacturerKey(option.category, option.manufacturerKey)
  // The underlying scoped identity, not the display manufacturer, is unique.
  return key
    ? 'manufacturer-preference-' + option.category + '-' + key.source + '-' + key.id
    : 'manufacturer-preference-' + option.manufacturerKey
}

function configFor(option: ManufacturerPreferenceOption): AutoRecommendationManufacturerConfig {
  return (
    draft.value[option.category][option.manufacturerKey] ??
    defaultAutoRecommendationManufacturerConfig()
  )
}

function updateConfig(
  option: ManufacturerPreferenceOption,
  update: (current: AutoRecommendationManufacturerConfig) => AutoRecommendationManufacturerConfig
): void {
  const next = cloneConfig(draft.value)
  const current =
    next[option.category][option.manufacturerKey] ?? defaultAutoRecommendationManufacturerConfig()
  next[option.category][option.manufacturerKey] = update({
    mode: current.mode,
    seriesKeys: [...current.seriesKeys],
    seriesDielectricKeys: Object.fromEntries(
      Object.entries(current.seriesDielectricKeys).map(([key, values]) => [key, [...values]])
    )
  })
  draft.value = next
  touched.value.add(touchedKey(option.category, option.manufacturerKey))
}

function setMode(option: ManufacturerPreferenceOption, mode: AutoRecommendationMode): void {
  updateConfig(option, (current) => ({ ...current, mode }))
}

function setSeries(option: ManufacturerPreferenceOption, seriesKeys: string[]): void {
  const available = new Set(option.series.map((series) => series.key))
  updateConfig(option, (current) => ({
    ...current,
    seriesKeys: [
      ...new Set([
        ...current.seriesKeys.filter((key) => !available.has(key)),
        ...seriesKeys.filter((key) => available.has(key))
      ])
    ].sort()
  }))
}

function setSeriesSelected(
  option: ManufacturerPreferenceOption,
  series: ManufacturerPreferenceSeries,
  checked: boolean
): void {
  const current = configFor(option)
  const next = new Set(current.seriesKeys)
  if (checked) next.add(series.key)
  else next.delete(series.key)
  setSeries(option, [...next])
}

function setSeriesDielectrics(
  option: ManufacturerPreferenceOption,
  series: ManufacturerPreferenceSeries,
  values: string[]
): void {
  const available = new Set(series.dielectrics.map((dielectric) => dielectric.key))
  updateConfig(option, (current) => ({
    ...current,
    seriesDielectricKeys: {
      ...current.seriesDielectricKeys,
      [series.key]: [
        ...new Set([
          ...(current.seriesDielectricKeys[series.key] ?? []).filter((key) => !available.has(key)),
          ...values.filter((key) => available.has(key))
        ])
      ].sort()
    }
  }))
}

function restoreDefault(): void {
  for (const category of categories) {
    for (const target of targets.value[category]) {
      for (const option of target.options) {
        updateConfig(option, () => defaultAutoRecommendationManufacturerConfig())
      }
    }
  }
}

function resetDraft(): void {
  draft.value = cloneConfig(settingsStore.recommendationConfig)
  draftRevision.value = settingsStore.recommendationRevision
  touched.value = new Set()
}

function cancel(): void {
  resetDraft()
}

function save(): void {
  const next = cloneConfig(settingsStore.recommendationConfig)
  const canonicalDraft = cloneConfig(draft.value)
  for (const key of touched.value) {
    const [category, manufacturerKey] = JSON.parse(key) as [Category, string]
    const config = canonicalDraft[category][manufacturerKey]
    if (config) next[category][manufacturerKey] = config
    else delete next[category][manufacturerKey]
  }
  const result = settingsStore.applyRecommendationConfig(next)
  resetDraft()
  ElMessage[result.persisted ? 'success' : 'warning']({
    message: result.persisted
      ? t('settings.manufacturer-preferences-saved-and-applied')
      : t('settings.preferences-applied-for-this-session-only'),
    showClose: true,
    duration: 3500
  })
}

function retryPersist(): void {
  const persisted = settingsStore.persistRecommendationConfig()
  ElMessage[persisted ? 'success' : 'warning']({
    message: persisted
      ? t('settings.saved-to-local-storage')
      : t('settings.still-unable-to-write-to-local-storage'),
    showClose: true,
    duration: 3500
  })
}

const storageHint = computed(() => {
  switch (settingsStore.recommendationStorageStatus) {
    case 'session-only':
      return t('settings.session-only-could-not-save-locally')
    case 'read-unavailable':
      return t('settings.unable-to-read-local-settings-using-default-preferences-for-this')
    case 'recovered-invalid':
      return settingsStore.recommendationRecoverySource === 'defaults'
        ? t(
            'settings.unrecognized-preferences-defaults-restored-on-first-read-original-data-preserved'
          )
        : t(
            'settings.unrecognized-external-preferences-last-valid-preferences-and-original-data-preserved'
          )
    default:
      return ''
  }
})

const canRetryPersist = computed(() => settingsStore.recommendationStorageStatus === 'session-only')

function optionConfig(option: ManufacturerPreferenceOption): AutoRecommendationManufacturerConfig {
  return configFor(option)
}
</script>

<template>
  <section class="manufacturer-preferences" data-testid="manufacturer-preferences">
    <header class="mp-header">
      <h3>{{ t('settings.manufacturer-preferences') }}</h3>
      <p>{{
        t(
          'settings.custom-preferences-affect-automatic-recommendation-labels-and-default-checks-only'
        )
      }}</p>
      <p>{{ t('settings.saved-series-and-dielectrics-that-are-not-currently-visible-are') }}</p>
      <p
        v-if="preferenceSourceText"
        class="mp-source"
        role="status"
        data-testid="preference-source"
        >{{ preferenceSourceText }}</p
      >
    </header>

    <div
      v-for="category in categories"
      :key="category"
      class="mp-category"
      :data-category="category"
    >
      <h4>{{
        category === 'resistor'
          ? t('materials.resistor')
          : category === 'mlcc'
            ? t('materials.capacitor')
            : category === 'inductor'
              ? t('materials.inductor')
              : PART_CATEGORY_LABELS[category]
      }}</h4>
      <div v-for="target in targets[category]" :key="target.manufacturerId" class="mp-target">
        <h5>{{ target.label }}</h5>
        <p v-if="target.options.length === 0" class="mp-unavailable" role="status">
          {{ t('settings.the-current-provider-has-no-trusted-configurable-series-for-this') }}
        </p>

        <article
          v-for="option in target.options"
          :key="option.manufacturerKey"
          class="mp-manufacturer"
          :data-testid="preferenceTestId(option)"
        >
          <div class="mp-manufacturer-title">
            <strong>{{ option.label }}</strong>
            <span class="mp-source">{{ t(sourceKeys[option.sourceKind]) }}</span>
          </div>

          <el-radio-group
            :model-value="optionConfig(option).mode"
            :aria-label="t('settings.preference-mode', { label: String(option.label) })"
            @change="setMode(option, $event as AutoRecommendationMode)"
          >
            <el-radio value="all">{{ t('settings.default-include-all') }}</el-radio>
            <el-radio value="selected">{{ t('settings.custom-series') }}</el-radio>
          </el-radio-group>

          <template v-if="optionConfig(option).mode === 'selected'">
            <template v-if="category === 'mlcc'">
              <div v-for="series in option.series" :key="series.key" class="mp-series-card">
                <el-checkbox
                  :model-value="optionConfig(option).seriesKeys.includes(series.key)"
                  :aria-label="t('settings.select-series', { label: String(series.label) })"
                  @change="setSeriesSelected(option, series, Boolean($event))"
                >
                  {{ series.label }}
                </el-checkbox>
                <div
                  v-if="optionConfig(option).seriesKeys.includes(series.key)"
                  class="mp-dielectrics"
                >
                  <span class="mp-subtitle">{{
                    t('settings.dielectric-temperature-characteristic')
                  }}</span>
                  <el-checkbox-group
                    v-if="series.dielectrics.length"
                    :model-value="optionConfig(option).seriesDielectricKeys[series.key] ?? []"
                    :aria-label="
                      t('settings.dielectric-preference', { label: String(series.label) })
                    "
                    @change="setSeriesDielectrics(option, series, $event as string[])"
                  >
                    <el-checkbox
                      v-for="dielectric in series.dielectrics"
                      :key="dielectric.key"
                      :value="dielectric.key"
                    >
                      {{ dielectric.label }}
                    </el-checkbox>
                  </el-checkbox-group>
                  <p v-else class="mp-unavailable">{{
                    t('settings.this-series-has-no-trusted-dielectric-record-and-cannot-be')
                  }}</p>
                  <p
                    v-if="
                      series.dielectrics.length &&
                      !optionConfig(option).seriesDielectricKeys[series.key]?.length
                    "
                    class="mp-hint"
                  >
                    {{
                      t(
                        'settings.without-a-selected-dielectric-this-series-is-excluded-from-automatic'
                      )
                    }}
                  </p>
                </div>
              </div>
              <p v-if="option.series.length === 0" class="mp-unavailable">{{
                t('settings.the-provider-has-no-configurable-series')
              }}</p>
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint">{{
                t(
                  'settings.without-selected-series-this-manufacturer-is-excluded-from-automatic-recommendations'
                )
              }}</p>
            </template>
            <template v-else>
              <el-checkbox-group
                v-if="option.series.length"
                :model-value="optionConfig(option).seriesKeys"
                :aria-label="t('settings.series-preference', { label: String(option.label) })"
                @change="setSeries(option, $event as string[])"
              >
                <el-checkbox v-for="series in option.series" :key="series.key" :value="series.key">
                  {{ series.label }}
                </el-checkbox>
              </el-checkbox-group>
              <p v-if="option.series.length === 0" class="mp-unavailable">{{
                t('settings.the-provider-has-no-configurable-series')
              }}</p>
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint">{{
                t(
                  'settings.without-selected-series-this-manufacturer-is-excluded-from-automatic-recommendations'
                )
              }}</p>
            </template>
          </template>
        </article>
      </div>
    </div>

    <footer class="mp-actions">
      <el-button type="primary" :disabled="!dirty" @click="save">{{
        conflict ? t('settings.save-my-preference-changes-anyway') : t('settings.save-and-apply')
      }}</el-button>
      <el-button :disabled="!dirty" @click="cancel">{{ t('settings.cancel') }}</el-button>
      <el-button text @click="restoreDefault">{{ t('settings.restore-defaults') }}</el-button>
    </footer>
    <p v-if="conflict" role="status" data-testid="recommendation-conflict">
      {{
        t('settings.preferences-changed-in-another-window-saving-merges-only-manufacturers-edited')
      }}
      <el-button size="small" @click="resetDraft">{{
        t('settings.reload-current-preferences')
      }}</el-button>
    </p>
    <p v-if="dirty" class="mp-hint" data-testid="recommendation-dirty" role="status">{{
      t('settings.unsaved-manufacturer-preferences')
    }}</p>
    <p v-if="storageHint" class="mp-storage" data-testid="recommendation-storage" role="status">
      {{ storageHint }}
      <el-button v-if="canRetryPersist" size="small" text @click="retryPersist">{{
        t('settings.retry-saving')
      }}</el-button>
    </p>
  </section>
</template>

<style scoped lang="scss">
.manufacturer-preferences {
  display: grid;
  gap: 20px;
}

.mp-header h3 {
  margin: 0 0 6px;
  font-size: 16px;
}

.mp-header p,
.mp-hint,
.mp-unavailable,
.mp-storage {
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

.mp-category {
  display: grid;
  gap: 10px;
}

.mp-category > h4 {
  margin: 0;
  font-size: 15px;
}

.mp-target {
  display: grid;
  gap: 10px;
}

.mp-target > h5 {
  margin: 0;
  font-size: 14px;
}

.mp-manufacturer {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.mp-manufacturer-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}

.mp-source {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.mp-series-card {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-left: 2px solid var(--el-border-color-light);
}

.mp-dielectrics {
  display: grid;
  gap: 4px;
  padding-left: 22px;
}

.mp-subtitle {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.mp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.mp-unavailable {
  color: var(--el-color-warning);
}
</style>
