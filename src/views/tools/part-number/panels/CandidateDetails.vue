<script setup lang="ts">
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
        <div class="cd-section-title">核心身份</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item label="料号">
            <span class="cd-mono">{{ view.partNumber }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="厂商">{{ view.manufacturer }}</el-descriptions-item>
          <el-descriptions-item label="类别">{{ view.category }}</el-descriptions-item>
          <el-descriptions-item v-if="view.series !== MISSING" label="系列">
            {{ view.series }}
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">规格摘要</div>
        <div class="cd-summary-box" data-testid="candidate-unified-summary">{{ view.summary }}</div>
      </div>

      <div class="cd-section">
        <div class="cd-section-title">来源与推荐结论</div>
        <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="76">
          <el-descriptions-item label="推荐结论">
            <span class="cd-inline-tags">
              <el-tag v-if="view.isRecommended" type="success" size="small">推荐</el-tag>
              <el-tag v-else type="info" size="small">未推荐</el-tag>
              <el-tag size="small" :type="view.compatible ? 'success' : 'warning'">
                {{ view.disposition }}
              </el-tag>
              <span class="cd-score-chip wb-tabular">匹配度 {{ view.specMatchScore }}</span>
            </span>
          </el-descriptions-item>
          <el-descriptions-item label="数据来源">
            <span class="wb-trust-badge" :data-trust-tone="view.tone">
              {{ view.source }}<template v-if="!view.sourceAuthorized"> · 未核验</template>
            </span>
          </el-descriptions-item>
          <el-descriptions-item v-if="view.evidence" label="精简证据">
            <span class="cd-evidence-detail" data-testid="candidate-evidence-detail">
              {{ view.evidence.label }}；{{ view.evidence.detail }}
            </span>
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <div v-if="view.voltageReference.length" class="cd-section">
        <div class="cd-section-title">封装 MWV 参考</div>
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
        <div class="cd-section-title">参考原因</div>
        <ul class="cd-list">
          <li v-for="(reason, i) in view.referenceReasons" :key="i">
            <span class="cd-reason-field">{{ reason.field }}</span>
            实际 {{ reason.actual }} / 需要 {{ reason.required }}
            <span v-if="reason.text" class="cd-reason-text">（{{ reason.text }}）</span>
          </li>
        </ul>
      </div>
    </template>

    <el-empty
      v-else-if="!catalogDetails && !catalogLoading && !catalogError"
      description="未选择候选"
      :image-size="60"
    />

    <!-- 原厂关联文档与库内资料（内部自带高级校验折叠区） -->
    <section v-if="decision?.fact.source === 'catalog-local'" class="cd-section" data-testid="catalog-local-details">
      <div class="cd-section-title">Catalog 1.0 来源与同版本证据</div>
      <p v-if="localLoading">读取中…</p>
      <p v-else-if="localError">原快照证据不可用，请重新查询。不会使用其他版本替代。</p>
      <template v-else-if="local">
        <p>{{ local.packageId }} / {{ local.version }} · {{ local.usage === 'selection' ? '选用授权' : '仅供参考' }}</p>
        <p>系列：{{ local.record.seriesName ?? local.record.series ?? '未提供' }}</p>
        <p v-if="local.origin === 'embedded'">内置虚拟参考件，不可采购。</p>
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
      <summary class="cd-advanced-summary">高级校验与评分明细</summary>
      <div class="cd-advanced-body">
        <div class="cd-section" data-testid="spec-match-score">
          <div class="cd-section-title">评分公式明细</div>
          <el-descriptions :column="1" size="small" border class="cd-desc" :label-width="148">
            <el-descriptions-item :label="view.specMatchScoreLabel">
              {{ view.specMatchScore }}
            </el-descriptions-item>
            <el-descriptions-item
              v-if="view.specMatchSubmittedScore"
              label="已提交基础项命中率 H"
            >
              {{ view.specMatchSubmittedScore }}
            </el-descriptions-item>
            <el-descriptions-item v-if="view.specMatchCoverageRate" label="请求覆盖率 K">
              {{ view.specMatchCoverageRate }}
            </el-descriptions-item>
            <el-descriptions-item label="覆盖范围与状态">
              {{ view.specMatchCoverage }}
            </el-descriptions-item>
            <el-descriptions-item label="评分依据">{{ view.specMatchModel }}</el-descriptions-item>
          </el-descriptions>

          <div v-if="view.specMatchBreakdown.length" class="cd-table-scroll">
            <el-table :data="view.specMatchBreakdown" size="small" border>
              <el-table-column prop="field" label="字段" min-width="96" />
              <el-table-column prop="weight" label="权重" width="64" />
              <el-table-column prop="status" label="状态" width="76" />
              <el-table-column prop="required" label="要求" min-width="110" show-overflow-tooltip />
              <el-table-column prop="actual" label="实际" min-width="110" show-overflow-tooltip />
            </el-table>
          </div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">命中项</div>
          <div v-if="view.matchedItems.length" class="cd-text">
            {{ view.matchedItems.join(' | ') }}
          </div>
          <div v-else class="cd-missing">{{ MISSING }}</div>
        </div>

        <div class="cd-section">
          <div class="cd-section-title">结构化规格原值</div>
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
          <div class="cd-section-title">原始描述</div>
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
