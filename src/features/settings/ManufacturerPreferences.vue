<script setup lang="ts">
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
const preferenceSourceText = ref('来源读取中…')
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
    preferenceSourceText.value = !state.summary ? '来源读取中…'
      : local ? '' : state.summary.label + '；' + state.summary.detail
    if (state.error) preferenceSourceText.value = [preferenceSourceText.value, '读取失败，保留最后有效事实及已保存偏好'].filter(Boolean).join('；')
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
    message: result.persisted ? '厂家偏好已保存并应用' : '偏好已应用，但仅在本次会话有效',
    customClass: 'wb-message', showClose: true, duration: 3500
  })
}

function retryPersist(): void {
  const persisted = settingsStore.persistRecommendationConfig()
  ElMessage[persisted ? 'success' : 'warning']({
    message: persisted ? '已保存到本地存储' : '仍然无法写入本地存储',
    customClass: 'wb-message', showClose: true, duration: 3500
  })
}

const storageHint = computed(() => {
  switch (settingsStore.recommendationStorageStatus) {
    case 'session-only':
      return '仅本次会话有效，未能写入本地存储。'
    case 'read-unavailable':
      return '无法读取本地设置，本次会话使用默认偏好。'
    case 'recovered-invalid':
      return settingsStore.recommendationRecoverySource === 'defaults'
        ? '原偏好无法识别，首次读取已恢复默认偏好；原存储内容未被覆盖。'
        : '外部偏好无法识别，保留最近有效偏好；原存储内容未被覆盖。'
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
      <h3>厂家偏好</h3>
      <p>自定义只影响自动推荐标签和默认勾选，不限制查询、精确料号、人工选择或既有选型结果。</p>
      <p>暂不可见的已保存系列和介质会保留，修改可见选项不会删除它们。</p>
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
          当前 Provider 没有该厂家可配置的可信系列数据，暂不可配置。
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
            :aria-label="`${option.label}偏好模式`"
            @change="setMode(option, $event as AutoRecommendationMode)"
          >
            <el-radio value="all">使用默认：全部纳入</el-radio>
            <el-radio value="selected">自定义系列</el-radio>
          </el-radio-group>

          <template v-if="optionConfig(option).mode === 'selected'">
            <template v-if="category === 'mlcc'">
              <div v-for="series in option.series" :key="series.key" class="mp-series-card">
                <el-checkbox
                  :model-value="optionConfig(option).seriesKeys.includes(series.key)"
                  :aria-label="`选择系列 ${series.label}`"
                  @change="setSeriesSelected(option, series, Boolean($event))"
                >
                  {{ series.label }}
                </el-checkbox>
                <div
                  v-if="optionConfig(option).seriesKeys.includes(series.key)"
                  class="mp-dielectrics"
                >
                  <span class="mp-subtitle">介质（温度特性）</span>
                  <el-checkbox-group
                    v-if="series.dielectrics.length"
                    :model-value="optionConfig(option).seriesDielectricKeys[series.key] ?? []"
                    :aria-label="`${series.label}介质偏好`"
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
                    >该系列没有可信介质记录，不能纳入 MLCC 自动推荐。</p
                  >
                  <p
                    v-if="
                      series.dielectrics.length &&
                      !optionConfig(option).seriesDielectricKeys[series.key]?.length
                    "
                    class="mp-hint"
                  >
                    未选介质时，此系列不参与自动推荐。
                  </p>
                </div>
              </div>
              <p v-if="option.series.length === 0" class="mp-unavailable"
                >当前 Provider 没有可配置系列。</p
              >
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint"
                >未选系列时，该厂家不参与自动推荐。</p
              >
            </template>
            <template v-else>
              <el-checkbox-group
                v-if="option.series.length"
                :model-value="optionConfig(option).seriesKeys"
                :aria-label="`${option.label}系列偏好`"
                @change="setSeries(option, $event as string[])"
              >
                <el-checkbox v-for="series in option.series" :key="series.key" :value="series.key">
                  {{ series.label }}
                </el-checkbox>
              </el-checkbox-group>
              <p v-if="option.series.length === 0" class="mp-unavailable"
                >当前 Provider 没有可配置系列。</p
              >
              <p v-else-if="optionConfig(option).seriesKeys.length === 0" class="mp-hint"
                >未选系列时，该厂家不参与自动推荐。</p
              >
            </template>
          </template>
        </article>
      </div>
    </div>

    <footer class="mp-actions">
      <el-button type="primary" :disabled="!dirty" @click="save">{{
        conflict ? '仍保存我的偏好修改' : '保存并应用'
      }}</el-button>
      <el-button :disabled="!dirty" @click="cancel">取消</el-button>
      <el-button text @click="restoreDefault">恢复默认</el-button>
    </footer>
    <p v-if="conflict" role="status" data-testid="recommendation-conflict">
      偏好已在其他窗口更新；保存时只合并本页修改的首批厂家，不覆盖其他厂家配置。
      <el-button size="small" @click="resetDraft">重新载入当前偏好</el-button>
    </p>
    <p v-if="dirty" class="mp-hint" data-testid="recommendation-dirty" role="status"
      >有未保存的厂家偏好。</p
    >
    <p v-if="storageHint" class="mp-storage" data-testid="recommendation-storage" role="status">
      {{ storageHint }}
      <el-button v-if="canRetryPersist" size="small" text @click="retryPersist">重试保存</el-button>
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
