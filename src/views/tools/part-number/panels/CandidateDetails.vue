<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 候选只读详情（分层工程师视图 + 默认折叠高级校验区）。
 *
 * 只读 BusinessDecision / CandidateFacts / application 捕获的推荐决定；
 * 不调用 evaluator、不重算公差/bounds/current、不覆盖结果、不引入编辑语义。
 */
import { computed, shallowRef, watch } from 'vue'
import { readRetainedLocalCatalogDetail } from '@/features/catalog/read'
import {
  sameLocalCatalogProjection,
  type LocalCatalogDetail,
  type LocalCatalogItem
} from '@/features/catalog-records/local-catalog'
import CatalogRecordDetails from './CatalogRecordDetails.vue'
import type { CatalogApplicationDetails } from '@/features/materials/material-application'
import type { BusinessRecommendation } from '@/features/materials/material-application'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import {
  candidateDetailsView,
  candidateRelationRows,
  candidateDcrWarningText,
  explicitRequirementText,
  missingText
} from './businessCandidateDisplay'

defineOptions({ name: 'CandidateDetails' })

const props = defineProps<{
  decision: BusinessDecision | null
  recommendation?: BusinessRecommendation | null
  catalogDetails?: CatalogApplicationDetails | null
  catalogLoading?: boolean
  catalogError?: string
}>()

const emit = defineEmits<{ catalogPage: [offset: number] }>()
const view = computed(() => candidateDetailsView(props.decision, props.recommendation ?? null))
const relations = computed(() => (props.decision ? candidateRelationRows(props.decision) : []))
const dcrWarning = computed(() => (props.decision ? candidateDcrWarningText(props.decision) : ''))
const local = shallowRef<LocalCatalogDetail | null>(null)
const localError = shallowRef(false)
const localLoading = shallowRef(false)
watch(
  () => props.decision?.fact,
  (fact, _previous, cleanup) => {
    let active = true
    cleanup(() => {
      active = false
    })
    local.value = null
    localError.value = false
    localLoading.value = false
    if (fact?.source !== 'catalog-local') return
    const item = fact.evidence.localCatalogItem as LocalCatalogItem
    const generation = fact.evidence.generation
    if (!item || typeof generation !== 'number') {
      localError.value = true
      return
    }
    localLoading.value = true
    void readRetainedLocalCatalogDetail({
      generation,
      partKey: item.partKey,
      packageId: item.packageId,
      version: item.version,
      archiveSha256: item.archiveSha256
    })
      .then((detail) => {
        if (!active) return
        if (!sameLocalCatalogProjection(item, detail))
          throw new Error('catalog-local-projection-invalid')
        local.value = detail
      })
      .catch(() => {
        if (active) localError.value = true
      })
      .finally(() => {
        if (active) localLoading.value = false
      })
  },
  { immediate: true }
)
</script>

<template>
  <div class="candidate-details" data-testid="candidate-details">
    <template v-if="view">
      <!-- 工程师默认视图：核心身份、统一规格摘要、来源与推荐结论 -->
      <div class="cd-section">
        <div class="cd-section-title">{{ t('materials.core-identity') }}</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item :label="t('materials.part-number')">
            <span class="cd-mono">{{ view.partNumber }}</span>
          </el-descriptions-item>
          <el-descriptions-item :label="t('materials.manufacturer')">{{
            view.manufacturer
          }}</el-descriptions-item>
          <el-descriptions-item :label="t('materials.category')">{{
            view.category
          }}</el-descriptions-item>
          <el-descriptions-item v-if="view.series !== missingText()" :label="t('materials.series')">
            {{ view.series }}
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">{{ t('materials.specification-summary') }}</div>
        <div class="cd-summary-box" data-testid="candidate-unified-summary">{{ view.summary }}</div>
        <div
          v-if="view.powerReferenceNote"
          class="cd-power-ref-note"
          data-testid="candidate-power-reference-note"
        >
          {{ view.powerReferenceNote }}
        </div>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">{{ t('materials.source-and-recommendation') }}</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item :label="t('materials.recommendation')">
            <span class="cd-inline-tags">
              <el-tag v-if="view.isRecommended" type="success" size="small">{{
                t('materials.recommended')
              }}</el-tag>
              <el-tag v-else type="info" size="small">{{ t('materials.not-recommended') }}</el-tag>
              <el-tag size="small" :type="view.compatible ? 'success' : 'warning'">
                {{ view.disposition }}
              </el-tag>
              <span class="cd-score-chip wb-tabular"
                >{{ t('materials.match-score') }} {{ view.specMatchScore }}</span
              >
            </span>
          </el-descriptions-item>
          <el-descriptions-item :label="t('materials.data-source')">
            <span class="wb-trust-badge" :data-trust-tone="view.sourceTone">
              {{ view.source
              }}<template v-if="!view.sourceAuthorized"> {{ t('materials.unverified') }}</template>
            </span>
          </el-descriptions-item>
          <el-descriptions-item v-if="view.evidence" :label="t('materials.evidence-summary')">
            <span class="cd-evidence-detail" data-testid="candidate-evidence-detail">
              {{ view.evidence.label }}；{{ view.evidence.detail }}
            </span>
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <p v-if="dcrWarning" class="cd-relation-warning" data-testid="candidate-detail-dcr-warning">{{
        dcrWarning
      }}</p>
      <div v-if="relations.length" class="cd-section" data-testid="candidate-relation-details">
        <div class="cd-section-title" v-if="decision">
          {{ t('materials.explicit-requirements-met') }}
          {{ explicitRequirementText(decision) }}
        </div>
        <p v-if="view.evidence">{{ t('materials.evidence-summary') }}: {{ view.evidence.label }}</p>
        <div
          v-for="row in relations"
          :key="row.field"
          class="cd-summary-box"
          :data-relation-tone="row.tone"
        >
          <strong>{{ row.field }}</strong>
          <div
            >{{ t('materials.required') }}: {{ row.required }} / {{ t('materials.actual') }}:
            {{ row.actual }}</div
          >
          <div>{{ row.text }}</div>
        </div>
      </div>
      <div v-if="view.voltageReference.length" class="cd-section">
        <div class="cd-section-title">{{ t('materials.package-mwv-reference') }}</div>
        <el-descriptions
          :column="1"
          size="small"
          border
          class="cd-desc"
          :label-width="92"
          data-testid="voltage-reference"
        >
          <el-descriptions-item
            v-for="row in view.voltageReference"
            :key="row.name"
            :label="row.name"
          >
            {{ row.value }}
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div v-if="view.referenceReasons.length" class="cd-section">
        <div class="cd-section-title">{{ t('materials.reference-reason') }}</div>
        <ul class="cd-list">
          <li v-for="(reason, i) in view.referenceReasons" :key="i">
            <span class="cd-reason-field">{{ reason.field }}</span>
            {{ t('materials.actual') }} {{ reason.actual }} / {{ t('materials.required') }}
            {{ reason.required }}
            <span v-if="reason.text" class="cd-reason-text">（{{ reason.text }}）</span>
          </li>
        </ul>
      </div>
    </template>

    <el-empty
      v-else-if="!catalogDetails && !catalogLoading && !catalogError"
      :description="t('materials.no-candidate-selected')"
      :image-size="60"
    />

    <!-- 原厂关联文档与库内资料（内部自带高级校验折叠区） -->
    <section
      v-if="decision?.fact.source === 'catalog-local'"
      class="cd-section"
      data-testid="catalog-local-details"
    >
      <div class="cd-section-title">{{
        t('materials.catalog-1-0-source-and-same-version-evidence')
      }}</div>
      <p v-if="localLoading">{{ t('materials.loading') }}</p>
      <p v-else-if="localError">{{
        t('materials.original-snapshot-evidence-unavailable-query-again-other-versions-will-not')
      }}</p>
      <template v-else-if="local">
        <p
          >{{ local.packageId }} / {{ local.version }} ·
          {{
            local.usage === 'selection'
              ? t('materials.selection-authorized')
              : t('materials.reference-only')
          }}</p
        >
        <p
          >{{ t('materials.series') }}:
          {{ local.record.seriesName ?? local.record.series ?? t('materials.not-provided') }}</p
        >
        <p v-if="local.origin === 'embedded'">{{
          t('materials.built-in-virtual-reference-part-not-purchasable')
        }}</p>
        <ul v-if="local.documents.length">
          <li v-for="(doc, index) in local.documents" :key="index">{{ doc.title ?? doc.id }}</li>
        </ul>
      </template>
    </section>
    <CatalogRecordDetails
      v-if="catalogDetails || catalogLoading || catalogError"
      :page="catalogDetails ?? null"
      :loading="catalogLoading ?? false"
      :error="catalogError ?? ''"
      :embedded="Boolean(view)"
      :primary-summary="view?.summary ?? ''"
      @page="emit('catalogPage', $event)"
    />

    <!-- 默认折叠区：评分公式明细、命中项、结构化原值与原始描述 -->
    <details v-if="view" class="cd-advanced" data-testid="candidate-advanced-details">
      <summary class="cd-advanced-summary">{{
        t('materials.advanced-checks-and-scoring')
      }}</summary>
      <div class="cd-advanced-body">
        <div class="cd-section" data-testid="spec-match-score">
          <div class="cd-section-title">{{ t('materials.scoring-formula') }}</div>
          <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="148">
            <el-descriptions-item :label="view.specMatchScoreLabel">
              {{ view.specMatchScore }}
            </el-descriptions-item>
            <el-descriptions-item
              v-if="view.specMatchSubmittedScore"
              :label="t('materials.submitted-base-match-rate-h')"
            >
              {{ view.specMatchSubmittedScore }}
            </el-descriptions-item>
            <el-descriptions-item
              v-if="view.specMatchCoverageRate"
              :label="t('materials.request-coverage-k')"
            >
              {{ view.specMatchCoverageRate }}
            </el-descriptions-item>
            <el-descriptions-item :label="t('materials.coverage-and-status')">
              {{ view.specMatchCoverage }}
            </el-descriptions-item>
            <el-descriptions-item :label="t('materials.scoring-basis')">{{
              view.specMatchModel
            }}</el-descriptions-item>
          </el-descriptions>

          <div v-if="view.specMatchBreakdown.length" class="cd-table-scroll">
            <el-table :data="view.specMatchBreakdown" size="small" border>
              <el-table-column prop="field" :label="t('materials.field')" min-width="96" />
              <el-table-column prop="weight" :label="t('materials.weight')" width="64" />
              <el-table-column prop="status" :label="t('materials.status')" width="76" />
              <el-table-column
                prop="required"
                :label="t('materials.required-heading')"
                min-width="110"
                show-overflow-tooltip
              />
              <el-table-column
                prop="actual"
                :label="t('materials.actual')"
                min-width="110"
                show-overflow-tooltip
              />
            </el-table>
          </div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">{{ t('materials.matched-fields') }}</div>
          <div v-if="view.matchedItems.length" class="cd-text">
            {{ view.matchedItems.join(' | ') }}
          </div>
          <div v-else class="cd-missing">{{ missingText() }}</div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">{{ t('materials.raw-structured-specifications') }}</div>
          <el-descriptions
            v-if="view.specs.length"
            :column="1"
            size="small"
            border
            class="cd-desc"
            :label-width="124"
          >
            <el-descriptions-item v-for="s in view.specs" :key="s.name" :label="s.name">
              {{ s.value }}
            </el-descriptions-item>
          </el-descriptions>
          <div v-else class="cd-missing">{{ missingText() }}</div>
        </div>

        <div
          v-if="view.description"
          class="cd-section"
          data-testid="candidate-original-description"
        >
          <div class="cd-section-title">{{ t('materials.original-description') }}</div>
          <div class="cd-text">{{ view.description }}</div>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.candidate-details {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cd-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cd-section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.cd-summary-box {
  padding: 8px 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  background: var(--tool-wb-navigation, var(--el-fill-color-light));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
  overflow-wrap: anywhere;
}

.cd-power-ref-note {
  font-size: 12px;
  line-height: 1.45;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
}

.cd-relation-warning,
.cd-summary-box[data-relation-tone='warning'] {
  color: var(--tool-wb-warning);
}

.cd-summary-box[data-relation-tone='danger'] {
  color: var(--tool-wb-danger);
}

.cd-inline-tags {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.cd-score-chip {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.cd-text {
  font-size: 13px;
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.cd-evidence-detail {
  display: block;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cd-mono {
  font-family: var(--tool-font-mono);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cd-missing {
  font-size: 13px;
  color: var(--el-text-color-placeholder);
}

.cd-list {
  padding-left: 18px;
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.cd-reason-field {
  font-weight: 600;
}

.cd-reason-text {
  color: var(--el-text-color-secondary);
}

.cd-desc :deep(.el-descriptions__label) {
  word-break: keep-all;
  white-space: nowrap;
}

.cd-desc :deep(.el-descriptions__content) {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cd-advanced {
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.cd-advanced-summary {
  padding: 8px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  cursor: pointer;
  user-select: none;
}

.cd-advanced-summary:hover,
.cd-advanced-summary:focus-visible {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover, var(--el-fill-color-light));
}

.cd-advanced-body {
  display: flex;
  padding: 0 10px 10px;
  flex-direction: column;
  gap: 12px;
}

.cd-table-scroll {
  max-width: 100%;
  margin-top: 6px;
  overflow-x: auto;
}

.cd-table-scroll :deep(.el-table .cell) {
  word-break: normal;
  overflow-wrap: anywhere;
}
</style>
