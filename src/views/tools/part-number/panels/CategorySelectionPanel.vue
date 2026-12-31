<script setup lang="ts">
import MaterialErrorDiagnostic from './MaterialErrorDiagnostic.vue'
import CommittedCriteria from './CommittedCriteria.vue'
import SegmentedRadioGroup from '@/components/ui/SegmentedRadioGroup.vue'
import { t } from '@/composables/useLocale'

/**
 * 规格匹配面板（内置单行统一品类条：阻/容/感规格匹配 + DC-DC/LDO 器件库预筛 + MCU/充电管理预留禁用）。
 *
 * 所有表单草稿、执行与结果由正式页及会话状态持有；本组件只渲染结构化规格匹配表单、
 * 最近查询、快捷示例与候选列表，并按有效计算器联动会话控制「带回计算器验算」入口显隐。
 */
import { computed, ref, watch } from 'vue'
import { categoryCapabilities } from '@/domain/part-number'
import type { LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import PowerSpecPanel from './PowerSpecPanel.vue'
import type { CategoryRecentQuery } from '../sessionView'
import type { PassiveWorkspaceCategory } from '../materialWorkspaceNavigation'
import SpecForm from './SpecForm.vue'
import type { SpecFormState } from './spec-form-state'
import CandidateResults from './CandidateResults.vue'
import CandidatePoolPaging from './CandidatePoolPaging.vue'
import CandidateResultGroups from './CandidateResultGroups.vue'
import SpecUnderstandingDetails from './SpecUnderstandingDetails.vue'
import { shouldSuggestMlccPackage, type BusinessCandidateRow } from './businessCandidateDisplay'
import {
  candidatePoolSummary,
  hasCheckedCandidates,
  type BusinessInputEvidence,
  type UiRun
} from './ui-run'
import type { CandidateGroupKey } from '@/features/materials/candidate-display'

defineOptions({ name: 'CategorySelectionPanel' })

interface SpecQuickExample {
  label: string
  fields: Partial<SpecFormState>
}

const activePower = ref<'dcdc' | 'ldo' | null>(null)
const EMPTY_POWER_ITEMS: readonly LocalCatalogItem[] = []

const PASSIVE_CATEGORIES: readonly { id: PassiveWorkspaceCategory; label: string }[] = [
  {
    id: 'resistor',
    get label() {
      return t('materials.resistor')
    }
  },
  {
    id: 'mlcc',
    get label() {
      return t('materials.capacitor-mlcc-ascii')
    }
  },
  {
    id: 'inductor',
    get label() {
      return t('materials.inductor')
    }
  }
]

const RESERVED_IC_CATEGORIES: readonly { id: 'mcu' | 'dcdc' | 'ldo' | 'charger'; label: string }[] =
  [
    { id: 'dcdc', label: 'DC-DC' },
    { id: 'ldo', label: 'LDO' },
    { id: 'mcu', label: 'MCU' },
    {
      id: 'charger',
      get label() {
        return t('materials.battery-charging')
      }
    }
  ]

const SPEC_EXAMPLES: Record<PassiveWorkspaceCategory, readonly SpecQuickExample[]> = {
  resistor: [
    {
      label: '10kΩ · 0603 · ±1% · 1/10W',
      fields: { resistance: '10kΩ', pkg: '0603', tolerance: '±1%', power: '1/10W' }
    },
    { label: '100Ω · 0603 · ±1%', fields: { resistance: '100Ω', pkg: '0603', tolerance: '±1%' } },
    { label: '4.7kΩ · 0402 · ±5%', fields: { resistance: '4.7kΩ', pkg: '0402', tolerance: '±5%' } }
  ],
  mlcc: [
    {
      label: '100nF · 0603 · X7R · 50V · ±10%',
      fields: {
        capacitance: '100nF',
        pkg: '0603',
        dielectric: 'X7R',
        voltage: '50V',
        tolerance: '±10%'
      }
    },
    {
      label: '10uF · 0805 · X5R · 25V',
      fields: { capacitance: '10uF', pkg: '0805', dielectric: 'X5R', voltage: '25V' }
    }
  ],
  inductor: [
    {
      label: '10uH · 3225 · 240mΩ · 1A',
      fields: { inductance: '10uH', pkg: '3225', dcr: '240mΩ', current: '1A' }
    },
    {
      label: '2.2uH · 2520 · ±20%',
      fields: { inductance: '2.2uH', pkg: '2520', tolerance: '±20%' }
    }
  ]
}

const props = withDefaults(
  defineProps<{
    category: PassiveWorkspaceCategory
    powerItems?: readonly LocalCatalogItem[]
    form: SpecFormState
    run: UiRun | null
    submitted: string
    draftChanged?: boolean
    recentQueries?: readonly CategoryRecentQuery[]
    allowBringBack?: boolean
    busy?: boolean
    error?: string
    errorDiagnostic?: boolean
    catalogDegraded?: boolean
  }>(),
  {
    recentQueries: () => [],
    allowBringBack: false,
    busy: false,
    error: '',
    catalogDegraded: false
  }
)

const emit = defineEmits<{
  (e: 'select-category', category: PassiveWorkspaceCategory): void
  (e: 'field', key: keyof SpecFormState, value: string): void
  (e: 'reset-form'): void
  (e: 'apply-spec-example', fields: Partial<SpecFormState>): void
  (e: 'run-recent-spec', fields: Partial<SpecFormState>): void
  (e: 'submit-form'): void
  (e: 'add', row: BusinessCandidateRow): void
  (e: 'add-checked', rows: BusinessCandidateRow[]): void
  (e: 'toggle', row: BusinessCandidateRow): void
  (e: 'detail', row: BusinessCandidateRow): void
  (e: 'bring-back', row: BusinessCandidateRow): void
  (e: 'next-page'): void
  (e: 'previous-page'): void
  (e: 'group-page', key: CandidateGroupKey, page: number): void
  (e: 'feedback-missing-spec'): void
  (e: 'power-detail', item: LocalCatalogItem): void
  (e: 'power-select', item: LocalCatalogItem): void
}>()

watch([() => props.category, () => props.run], () => {
  activePower.value = null
})

const evidence = computed<BusinessInputEvidence>(
  () => (props.run?.view.inputEvidence ?? {}) as BusinessInputEvidence
)
const resolvedRows = computed(() => (props.run?.view.blocked ? [] : (props.run?.rows ?? [])))
const specRecentQueries = computed(() =>
  props.recentQueries.filter((item) => item.mode === 'match' && item.fields)
)
const canAddMatchChecked = computed(() => !props.busy && hasCheckedCandidates(props.run))

const canReportMissingSpec = computed(
  () =>
    props.run !== null &&
    !props.busy &&
    props.run.view.complete &&
    props.run.view.totalCount === 0 &&
    !props.run.view.blocked &&
    !props.run.view.ruleEvidence.some((item) => item.status === 'ambiguous') &&
    resolvedRows.value.length === 0 &&
    !props.run.view.opaqueCount &&
    !props.error &&
    !props.catalogDegraded
)

function selectCategory(category: PassiveWorkspaceCategory): void {
  activePower.value = null
  emit('select-category', category)
}

function addChecked(): void {
  if (!canAddMatchChecked.value) return
  emit('add-checked', resolvedRows.value)
}

function runRecent(item: CategoryRecentQuery): void {
  if (props.busy || !item.fields) return
  emit('run-recent-spec', item.fields)
}
</script>

<template>
  <div class="category-selection-panel" :data-category="activePower ?? category">
    <section class="category-card" :aria-label="t('materials.specification-matching')">
      <!-- 卡片内单行统一品类条：左侧阻/容/感规格匹配，右侧 DC-DC/LDO 器件库预筛与预留禁用品类 -->
      <div class="spec-category-strip" data-testid="spec-category-strip">
        <SegmentedRadioGroup
          class="spec-category-group"
          button-class="spec-cat-btn"
          :options="PASSIVE_CATEGORIES"
          :model-value="activePower ? null : category"
          :fallback-value="category"
          :aria-label="t('materials.passive-components')"
          test-id-prefix="spec-category-"
          @update:model-value="selectCategory"
        />

        <span class="spec-category-divider" aria-hidden="true"></span>

        <div
          class="spec-reserved-group"
          data-testid="spec-category-reserved-ics"
          :aria-label="t('materials.catalog-ic-filtering-and-reserved-categories')"
        >
          <span class="spec-reserved-badge">IC</span>
          <template v-for="item in RESERVED_IC_CATEGORIES" :key="item.id">
            <button
              v-if="categoryCapabilities(item.id).filter"
              type="button"
              class="spec-cat-btn"
              :aria-pressed="activePower === item.id"
              @click="(item.id === 'dcdc' || item.id === 'ldo') && (activePower = item.id)"
              :data-testid="`spec-category-reserved-${item.id}`"
              >{{ item.label }}</button
            >
            <el-tooltip
              v-else
              :content="t('materials.reserved-category', { category: item.label })"
              :trigger="['hover', 'focus']"
              :trigger-keys="[]"
              placement="top"
            >
              <span
                class="spec-cat-btn spec-cat-btn--reserved"
                tabindex="0"
                aria-disabled="true"
                :aria-label="t('materials.reserved-category', { category: item.label })"
                :data-testid="`spec-category-reserved-${item.id}`"
                >{{ item.label }}</span
              >
            </el-tooltip>
          </template>
        </div>
      </div>

      <PowerSpecPanel
        v-if="activePower"
        :key="activePower"
        :category="activePower"
        :items="powerItems ?? EMPTY_POWER_ITEMS"
        @detail="emit('power-detail', $event)"
        @select="emit('power-select', $event)"
      />
      <template v-else>
        <div
          v-if="specRecentQueries.length"
          class="recent-queries"
          data-testid="category-recent-queries"
          :aria-label="t('materials.recent-queries')"
        >
          <span class="recent-label">{{ t('materials.recent-queries') }}</span>
          <div class="guide-chips">
            <button
              v-for="item in specRecentQueries"
              :key="item.label"
              type="button"
              class="guide-chip recent-query-chip"
              :title="item.label"
              :disabled="busy"
              @click="runRecent(item)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>

        <div class="spec-mode">
          <SpecForm
            :category="category"
            :form="form"
            :busy="busy"
            @field="(key, value) => emit('field', key, value)"
            @reset="emit('reset-form')"
            @match="emit('submit-form')"
          />

          <div v-if="run" class="category-results">
            <div class="results-header">
              <span
                >{{ t('materials.specification-match') }}{{ candidatePoolSummary(run.view) }}</span
              >
              <el-button
                type="primary"
                size="small"
                :disabled="!canAddMatchChecked"
                @click="addChecked"
              >
                {{ t('materials.add-to-selection-results') }}
              </el-button>
            </div>
            <CommittedCriteria
              :submitted="submitted"
              :changed="draftChanged ?? true"
              testid="spec-source"
            />

            <SpecUnderstandingDetails
              v-if="run.view.blocked"
              :evidence="evidence"
              :diagnostics="run.view.diagnostics"
              :blocked="true"
              testid-prefix="spec"
              mode="alerts"
            />
            <CandidateResultGroups
              v-else-if="run.groups?.length"
              :groups="run.groups"
              :run-id="run.view.id"
              :complete="run.view.complete"
              :allow-bring-back="allowBringBack"
              :state="run.groupView"
              @page="(key, page) => emit('group-page', key, page)"
              @add="emit('add', $event)"
              @detail="emit('detail', $event)"
              @bring-back="emit('bring-back', $event)"
              @toggle="emit('toggle', $event)"
            />
            <CandidateResults
              v-else-if="resolvedRows.length"
              :rows="resolvedRows"
              :allow-bring-back="allowBringBack"
              @add="emit('add', $event)"
              @detail="emit('detail', $event)"
              @bring-back="emit('bring-back', $event)"
              @toggle="emit('toggle', $event)"
            />
            <el-empty
              v-else-if="!run.view.opaqueCount"
              :description="t('materials.no-match-relax-specifications-or-try-fuzzy-search')"
              :image-size="60"
            >
              <p
                v-if="shouldSuggestMlccPackage(run.view) && !busy && !error && !catalogDegraded"
                data-testid="mlcc-package-suggestion"
              >
                {{ t('materials.mlcc-package-suggestion') }}
              </p>
              <el-button
                v-if="canReportMissingSpec"
                size="small"
                data-testid="spec-feedback-missing-spec"
                @click="emit('feedback-missing-spec')"
              >
                {{ t('materials.report-missing-specifications') }}
              </el-button>
            </el-empty>
          </div>

          <div v-else class="empty-guide" data-testid="category-empty-guide">
            <p class="empty-guide-tip">{{
              t('materials.enter-specifications-and-select-match-or-choose-an-engineering-example')
            }}</p>
            <div class="guide-group">
              <span class="guide-label">{{ t('materials.quick-examples') }}</span>
              <div class="guide-chips">
                <button
                  v-for="example in SPEC_EXAMPLES[category]"
                  :key="example.label"
                  type="button"
                  class="guide-chip"
                  :disabled="busy"
                  @click="emit('apply-spec-example', example.fields)"
                >
                  {{ example.label }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>
    </section>

    <CandidatePoolPaging
      v-if="!activePower && run && (run.hasMore || run.hasPrevious)"
      :offset="run.offset"
      :loaded-count="run.rows.length"
      :total-count="run.totalCount"
      :available-count="run.view.availableCount"
      :complete="run.view.complete"
      :has-more="run.hasMore"
      :has-previous="run.hasPrevious"
      :busy="busy"
      @next-page="emit('next-page')"
      @previous-page="emit('previous-page')"
    />
    <p v-if="!activePower && error" class="panel-error" role="alert">{{ error }}</p>
    <MaterialErrorDiagnostic v-if="error && errorDiagnostic" />
  </div>
</template>

<style scoped>
.category-selection-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.category-card {
  max-width: 100%;
  min-width: 0;
  container: spec-card / inline-size;
  padding: var(--tool-card-padding);
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-card);
  box-sizing: border-box;
}

.spec-category-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding-bottom: 4px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--tool-wb-border, var(--el-border-color-light));
}

.spec-category-group,
.spec-reserved-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.spec-category-divider {
  width: 1px;
  height: 18px;
  background: var(--tool-wb-border, var(--el-border-color));
  flex-shrink: 0;
}

.spec-cat-btn,
.spec-category-group :deep(.spec-cat-btn) {
  padding: 5px 12px;
  font-size: 13px;
  line-height: 18px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--tool-wb-border, var(--el-border-color));
  border-radius: var(--tool-radius-control, 6px);
}

.spec-cat-btn:hover:not(:disabled),
.spec-cat-btn:focus-visible:not(:disabled),
.spec-category-group :deep(.spec-cat-btn:hover:not(:disabled)),
.spec-category-group :deep(.spec-cat-btn:focus-visible:not(:disabled)) {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  background: var(--tool-wb-hover, var(--el-fill-color-light));
}

.spec-cat-btn:focus-visible:not(:disabled),
.spec-category-group :deep(.spec-cat-btn:focus-visible:not(:disabled)) {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 1px;
}

.spec-cat-btn[aria-checked='true'],
.spec-cat-btn[aria-pressed='true'],
.spec-category-group :deep(.spec-cat-btn[aria-checked='true']) {
  font-weight: 600;
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected, var(--el-color-primary-light-9));
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.spec-reserved-badge {
  padding: 2px 6px;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px dashed var(--tool-wb-border, var(--el-border-color));
  border-radius: var(--tool-radius-sm);
}

.spec-cat-btn--reserved {
  color: var(--tool-wb-text-muted, var(--el-text-color-placeholder));
  cursor: not-allowed;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border-color: var(--tool-wb-border, var(--el-border-color-light));
  border-style: dashed;
  opacity: 0.72;
}

.recent-queries {
  display: flex;
  min-width: 0;
  margin-bottom: 12px;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}

.recent-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.recent-query-chip {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-query-chip:hover:not(:disabled),
.recent-query-chip:focus-visible:not(:disabled) {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.recent-query-chip:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.category-results {
  margin-top: 12px;
}

.results-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.empty-guide {
  display: flex;
  padding: 12px 14px;
  margin-top: 14px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px dashed var(--tool-wb-border, var(--el-border-color));
  border-radius: var(--tool-radius-sm, 4px);
  flex-direction: column;
  gap: 10px;
}

.empty-guide-tip {
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

.guide-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.guide-label {
  min-width: 56px;
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.guide-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.guide-chip {
  padding: 4px 10px;
  font-size: 12.5px;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  cursor: pointer;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-control-border, var(--el-border-color));
  border-radius: var(--tool-radius-sm, 4px);
}

.guide-chip:hover:not(:disabled),
.guide-chip:focus-visible:not(:disabled) {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover, var(--el-fill-color-light));
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.guide-chip:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.panel-error {
  margin: 0;
  color: var(--el-color-danger);
}
</style>
