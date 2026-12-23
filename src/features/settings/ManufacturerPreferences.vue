<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import {
  canonicalizeAutoRecommendationConfig,
  defaultAutoRecommendationConfig,
  defaultAutoRecommendationManufacturerConfig,
  type AutoRecommendationConfig,
  type AutoRecommendationManufacturerConfig,
  type AutoRecommendationMode
} from '@/features/materials/part-number/auto-recommendation-preferences'
import { materialRuleCapabilities } from '@/domain/part-number/rule-core/capabilities'
import { getCatalogApplication } from '@/features/catalog'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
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
type Category = (typeof categories)[number]

const preferenceEntries = ref<readonly PartDatabaseEntry[]>([])
const preferenceNamespace = ref<AutoRecommendationNamespace>({ kind: 'bundled' })
const preferenceSourceText = ref(tr('来源读取中…', 'Reading sources…'))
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
      ? local.facts.filter(fact => fact.parameterSupport === 'supported').map(fact => fact.entry)
      : []
    preferenceSourceText.value = !state.summary ? tr('来源读取中…', 'Reading sources…')
      : local ? '' : state.summary.label + '；' + state.summary.detail
    if (state.error) preferenceSourceText.value = [preferenceSourceText.value, tr('读取失败，保留最后有效事实及已保存偏好', 'Read failed; retained last valid facts and saved preferences')].filter(Boolean).join('；')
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
  () => JSON.stringify(draft.value) !== JSON.stringify(settingsStore.recommendationConfig)
)

defineExpose({ hasUnsavedChanges: () => dirty.value })

function touchedKey(category: import('@/domain/part-number/types').PartCategory, manufacturerKey: string): string {
  return JSON.stringify([category, manufacturerKey])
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
  for (const key of touched.value) {
    const [category, manufacturerKey] = JSON.parse(key) as [Category, string]
    const config = draft.value[category][manufacturerKey]
    if (config) next[category][manufacturerKey] = config
  }
  const result = settingsStore.applyRecommendationConfig(next)
  resetDraft()
  ElMessage[result.persisted ? 'success' : 'warning']({
    message: result.persisted ? tr('厂家偏好已保存并应用', 'Manufacturer preferences saved and applied') : tr('偏好已应用，但仅在本次会话有效', 'Preferences applied for this session only'),
    customClass: 'wb-message', showClose: true, duration: 3500
  })
}

function retryPersist(): void {
  const persisted = settingsStore.persistRecommendationConfig()
  ElMessage[persisted ? 'success' : 'warning']({
    message: persisted ? tr('已保存到本地存储', 'Saved to local storage') : tr('仍然无法写入本地存储', 'Still unable to write to local storage'),
    customClass: 'wb-message', showClose: true, duration: 3500
  })
}

const storageHint = computed(() => {
  switch (settingsStore.recommendationStorageStatus) {
    case 'session-only':
      return tr('仅本次会话有效，未能写入本地存储。', 'Session only; could not save locally.')
    case 'read-unavailable':
      return tr('无法读取本地设置，本次会话使用默认偏好。', 'Unable to read local settings; using default preferences for this session.')
    case 'recovered-invalid':
      return settingsStore.recommendationRecoverySource === 'defaults'
        ? tr('原偏好无法识别，首次读取已恢复默认偏好；原存储内容未被覆盖。', 'Unrecognized preferences. Defaults restored on first read; original data preserved.')
        : tr('外部偏好无法识别，保留最近有效偏好；原存储内容未被覆盖。', 'Unrecognized external preferences. Last valid preferences and original data preserved.')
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
      <h3>{{ tr('厂家偏好', 'Manufacturer preferences') }}</h3>
      <p>{{ tr('自定义只影响自动推荐标签和默认勾选，不限制查询、精确料号、人工选择或既有选型结果。', 'Custom preferences affect automatic recommendation labels and default checks only, not queries, exact part numbers, manual selections or existing results.') }}</p>
      <p>{{ tr('暂不可见的已保存系列和介质会保留，修改可见选项不会删除它们。', 'Saved series and dielectrics that are not currently visible are preserved when visible choices change.') }}</p>
      <p v-if="preferenceSourceText" class="mp-source" role="status" data-testid="preference-source">{{
        preferenceSourceText
      }}</p>
    </header>

    <div
      v-for="category in categories"
      :key="category"
      class="mp-category"
      :data-category="category"
    >
      <h4>{{ PART_CATEGORY_LABELS[category] }}</h4>
      <div v-for="target in targets[category]" :key="target.manufacturerId" class="mp-target">
        <h5>{{ target.label }}</h5>
        <p v-if="target.options.length === 0" class="mp-unavailable" role="status">
          {{ tr('当前 Provider 没有该厂家可配置的可信系列数据，暂不可配置。', 'The current provider has no trusted configurable series for this manufacturer.') }}
        </p>

        <article
          v-for="option in target.options"
          :key="option.manufacturerKey"
          class="mp-manufacturer"
          :data-testid="`manufacturer-preference-${category}-${option.manufacturerId}`"
        >
          <div class="mp-manufacturer-title">
            <strong>{{ option.label }}</strong>
            <span class="mp-source">{{ option.sourceLabel }}</span>
          </div>

          <el-radio-group
            :model-value="optionConfig(option).mode"
            :aria-label="tr(`${option.label}偏好模式`, `${option.label} preference mode`)"
            @change="setMode(option, $event as AutoRecommendationMode)"
          >
            <el-radio value="all">{{ tr('使用默认：全部纳入', 'Default: include all') }}</el-radio>
            <el-radio value="selected">{{ tr('自定义系列', 'Custom series') }}</el-radio>
          </el-radio-group>

          <template v-if="optionConfig(option).mode === 'selected'">
            <template v-if="category === 'mlcc'">
              <div v-for="series in option.series" :key="series.key" class="mp-series-card">
                <el-checkbox
                  :model-value="optionConfig(option).seriesKeys.includes(series.key)"
                  :aria-label="tr(`选择系列 ${series.label}`, `Select series ${series.label}`)"
                  @change="setSeriesSelected(option, series, Boolean($event))"
                >
                  {{ series.label }}
                </el-checkbox>
                <div
                  v-if="optionConfig(option).seriesKeys.includes(series.key)"
                  class="mp-dielectrics"
                >
                  <span class="mp-subtitle">{{ tr('介质（温度特性）', 'Dielectric (temperature characteristic)') }}</span>
                  <el-checkbox-group
                    v-if="series.dielectrics.length"
                    :model-value="optionConfig(option).seriesDielectricKeys[series.key] ?? []"
                    :aria-label="tr(`${series.label}介质偏好`, `${series.label} dielectric preference`)"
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
                  <p v-else class="mp-unavailable"
                    >{{ tr('该系列没有可信介质记录，不能纳入 MLCC 自动推荐。', 'This series has no trusted dielectric record and cannot be included in automatic MLCC recommendations.') }}</p
                  >
                  <p
                    v-if="
                      series.dielectrics.length &&
                      !optionConfig(option).seriesDielectricKeys[series.key]?.length
                    "
                    class="mp-hint"
                  >
                    {{ tr('未选介质时，此系列不参与自动推荐。', 'Without a selected dielectric this series is excluded from automatic recommendations.') }}
                  </p>
                </div>
              </div>
              <p v-if="option.series.length === 0" class="mp-unavailable"
                >{{ tr('当前 Provider 没有可配置系列。', 'The provider has no configurable series.') }}</p
              >
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint"
                >{{ tr('未选系列时，该厂家不参与自动推荐。', 'Without selected series this manufacturer is excluded from automatic recommendations.') }}</p
              >
            </template>
            <template v-else>
              <el-checkbox-group
                v-if="option.series.length"
                :model-value="optionConfig(option).seriesKeys"
                :aria-label="tr(`${option.label}系列偏好`, `${option.label} series preference`)"
                @change="setSeries(option, $event as string[])"
              >
                <el-checkbox v-for="series in option.series" :key="series.key" :value="series.key">
                  {{ series.label }}
                </el-checkbox>
              </el-checkbox-group>
              <p v-if="option.series.length === 0" class="mp-unavailable"
                >{{ tr('当前 Provider 没有可配置系列。', 'The provider has no configurable series.') }}</p
              >
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint"
                >{{ tr('未选系列时，该厂家不参与自动推荐。', 'Without selected series this manufacturer is excluded from automatic recommendations.') }}</p
              >
            </template>
          </template>
        </article>
      </div>
    </div>

    <footer class="mp-actions">
      <el-button type="primary" :disabled="!dirty" @click="save">{{
        conflict ? tr('仍保存我的偏好修改', 'Save my preference changes anyway') : tr('保存并应用', 'Save and apply')
      }}</el-button>
      <el-button :disabled="!dirty" @click="cancel">{{ tr('取消', 'Cancel') }}</el-button>
      <el-button text @click="restoreDefault">{{ tr('恢复默认', 'Restore defaults') }}</el-button>
    </footer>
    <p v-if="conflict" role="status" data-testid="recommendation-conflict">
      {{ tr('偏好已在其他窗口更新；保存时只合并本页修改的首批厂家，不覆盖其他厂家配置。', 'Preferences changed in another window. Saving merges only manufacturers edited here.') }}
      <el-button size="small" @click="resetDraft">{{ tr('重新载入当前偏好', 'Reload current preferences') }}</el-button>
    </p>
    <p v-if="dirty" class="mp-hint" data-testid="recommendation-dirty" role="status"
      >{{ tr('有未保存的厂家偏好。', 'Unsaved manufacturer preferences.') }}</p
    >
    <p v-if="storageHint" class="mp-storage" data-testid="recommendation-storage" role="status">
      {{ storageHint }}
      <el-button v-if="canRetryPersist" size="small" text @click="retryPersist">{{ tr('重试保存', 'Retry saving') }}</el-button>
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
