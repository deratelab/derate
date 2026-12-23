<script setup lang="ts">
import { tr } from '@/composables/useLocale'
/**
 * 候选只读详情（分层工程师视图 + 默认折叠高级校验区）。
 *
 * 只读 BusinessDecision / CandidateFacts / application 捕获的推荐决定；
 * 不调用 evaluator、不重算公差/bounds/current、不覆盖结果、不引入编辑语义。
 */
import { computed, shallowRef, watch } from 'vue'
import { readRetainedLocalCatalogDetail } from '@/infrastructure/catalog/read'
import { sameLocalCatalogProjection, type LocalCatalogDetail, type LocalCatalogItem } from '@/features/catalog-records/local-catalog'
import CatalogRecordDetails from './CatalogRecordDetails.vue'
import type { CatalogApplicationDetails } from '@/features/materials/material-application'
import type { BusinessRecommendation } from '@/features/materials/material-application'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { candidateDetailsView, MISSING } from './businessCandidateDisplay'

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
const local = shallowRef<LocalCatalogDetail | null>(null)
const localError = shallowRef(false)
const localLoading = shallowRef(false)
watch(() => props.decision?.fact, (fact, _previous, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  local.value = null
  localError.value = false
  localLoading.value = false
  if (fact?.source !== 'catalog-local') return
  const item = fact.evidence.localCatalogItem as LocalCatalogItem
  const generation = fact.evidence.generation
  if (!item || typeof generation !== 'number') { localError.value = true; return }
  localLoading.value = true
  void readRetainedLocalCatalogDetail({
    generation, partKey: item.partKey, packageId: item.packageId,
    version: item.version, archiveSha256: item.archiveSha256
  }).then(detail => {
    if (!active) return
    if (!sameLocalCatalogProjection(item, detail)) throw new Error('catalog-local-projection-invalid')
    local.value = detail
  }).catch(() => {
    if (active) localError.value = true
  }).finally(() => {
    if (active) localLoading.value = false
  })
}, { immediate: true })
</script>

<template>
  <div class="candidate-details" data-testid="candidate-details">
    <template v-if="view">
      <!-- 工程师默认视图：核心身份、统一规格摘要、来源与推荐结论 -->
      <div class="cd-section">
        <div class="cd-section-title">{{ tr('核心身份', 'Core identity') }}</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item :label="tr('料号', 'Part number')">
            <span class="cd-mono">{{ view.partNumber }}</span>
          </el-descriptions-item>
          <el-descriptions-item :label="tr('厂商', 'Manufacturer')">{{ view.manufacturer }}</el-descriptions-item>
          <el-descriptions-item :label="tr('类别', 'Category')">{{ view.category }}</el-descriptions-item>
          <el-descriptions-item v-if="view.series !== MISSING" :label="tr('系列', 'Series')">
            {{ view.series }}
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">{{ tr('规格摘要', 'Specification summary') }}</div>
        <div class="cd-summary-box" data-testid="candidate-unified-summary">{{ view.summary }}</div>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">{{ tr('来源与推荐结论', 'Source and recommendation') }}</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item :label="tr('推荐结论', 'Recommendation')">
            <span class="cd-inline-tags">
              <el-tag v-if="view.isRecommended" type="success" size="small">{{ tr('推荐', 'Recommended') }}</el-tag>
              <el-tag v-else type="info" size="small">{{ tr('未推荐', 'Not recommended') }}</el-tag>
              <el-tag size="small" :type="view.compatible ? 'success' : 'warning'">
                {{ view.disposition }}
              </el-tag>
              <span class="cd-score-chip wb-tabular">{{ tr('匹配度', 'Match score') }} {{ view.specMatchScore }}</span>
            </span>
          </el-descriptions-item>
          <el-descriptions-item :label="tr('数据来源', 'Data source')">
            <span class="wb-trust-badge" :data-trust-tone="view.tone">
              {{ view.source }}<template v-if="!view.sourceAuthorized"> {{ tr('· 未核验', '· Unverified') }}</template>
            </span>
          </el-descriptions-item>
          <el-descriptions-item v-if="view.evidence" :label="tr('精简证据', 'Evidence summary')">
            <span class="cd-evidence-detail" data-testid="candidate-evidence-detail">
              {{ view.evidence.label }}；{{ view.evidence.detail }}
            </span>
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div v-if="view.voltageReference.length" class="cd-section">
        <div class="cd-section-title">{{ tr('封装 MWV 参考', 'Package MWV reference') }}</div>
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
        <div class="cd-section-title">{{ tr('参考原因', 'Reference reason') }}</div>
        <ul class="cd-list">
          <li v-for="(reason, i) in view.referenceReasons" :key="i">
            <span class="cd-reason-field">{{ reason.field }}</span>
            {{ tr('实际', 'Actual') }} {{ reason.actual }} / {{ tr('需要', 'Required') }} {{ reason.required }}
            <span v-if="reason.text" class="cd-reason-text">（{{ reason.text }}）</span>
          </li>
        </ul>
      </div>
    </template>

    <el-empty
      v-else-if="!catalogDetails && !catalogLoading && !catalogError"
      :description="tr('未选择候选', 'No candidate selected')"
      :image-size="60"
    />

    <!-- 原厂关联文档与库内资料（内部自带高级校验折叠区） -->
    <section v-if="decision?.fact.source === 'catalog-local'" class="cd-section" data-testid="catalog-local-details">
      <div class="cd-section-title">{{ tr('Catalog 1.0 来源与同版本证据', 'Catalog 1.0 source and same-version evidence') }}</div>
      <p v-if="localLoading">{{ tr('读取中…', 'Loading…') }}</p>
      <p v-else-if="localError">{{ tr('原快照证据不可用，请重新查询。不会使用其他版本替代。', 'Original snapshot evidence unavailable. Query again; other versions will not be substituted.') }}</p>
      <template v-else-if="local">
        <p>{{ local.packageId }} / {{ local.version }} · {{ local.usage === 'selection' ? '选用授权' : tr('仅供参考', 'Reference only') }}</p>
        <p>系列：{{ local.record.seriesName ?? local.record.series ?? tr('未提供', 'Not provided') }}</p>
        <p v-if="local.origin === 'embedded'">{{ tr('内置虚拟参考件，不可采购。', 'Built-in virtual reference part, not purchasable.') }}</p>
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
    <details
      v-if="view"
      class="cd-advanced"
      data-testid="candidate-advanced-details"
    >
      <summary class="cd-advanced-summary">{{ tr('高级校验与评分明细', 'Advanced checks and scoring') }}</summary>
      <div class="cd-advanced-body">
        <div class="cd-section" data-testid="spec-match-score">
          <div class="cd-section-title">{{ tr('评分公式明细', 'Scoring formula') }}</div>
          <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="148">
            <el-descriptions-item :label="view.specMatchScoreLabel">
              {{ view.specMatchScore }}
            </el-descriptions-item>
            <el-descriptions-item
              v-if="view.specMatchSubmittedScore"
              :label="tr('已提交基础项命中率 H', 'Submitted base match rate H')"
            >
              {{ view.specMatchSubmittedScore }}
            </el-descriptions-item>
            <el-descriptions-item v-if="view.specMatchCoverageRate" :label="tr('请求覆盖率 K', 'Request coverage K')">
              {{ view.specMatchCoverageRate }}
            </el-descriptions-item>
            <el-descriptions-item :label="tr('覆盖范围与状态', 'Coverage and status')">
              {{ view.specMatchCoverage }}
            </el-descriptions-item>
            <el-descriptions-item :label="tr('评分依据', 'Scoring basis')">{{ view.specMatchModel }}</el-descriptions-item>
          </el-descriptions>

          <div v-if="view.specMatchBreakdown.length" class="cd-table-scroll">
            <el-table :data="view.specMatchBreakdown" size="small" border>
              <el-table-column prop="field" :label="tr('字段', 'Field')" min-width="96" />
              <el-table-column prop="weight" :label="tr('权重', 'Weight')" width="64" />
              <el-table-column prop="status" :label="tr('状态', 'Status')" width="76" />
              <el-table-column prop="required" :label="tr('要求', 'Required')" min-width="110" show-overflow-tooltip />
              <el-table-column prop="actual" :label="tr('实际', 'Actual')" min-width="110" show-overflow-tooltip />
            </el-table>
          </div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">{{ tr('命中项', 'Matched fields') }}</div>
          <div v-if="view.matchedItems.length" class="cd-text">
            {{ view.matchedItems.join(' | ') }}
          </div>
          <div v-else class="cd-missing">{{ MISSING }}</div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">{{ tr('结构化规格原值', 'Raw structured specifications') }}</div>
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
          <div v-else class="cd-missing">{{ MISSING }}</div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">{{ tr('原始描述', 'Original description') }}</div>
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
