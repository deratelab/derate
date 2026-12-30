<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 正式候选结果表（恢复自 437062ba CandidateResults 的结构与样式）。
 *
 * 数据绑定 BusinessCandidateRow；checked / autoRecommendation 由页面在本次提交时捕获。
 * 展示层只读 decision/comparison，不重算 score、资格或推荐，也不构造旧 MatchResult。
 */
import { computed, ref } from 'vue'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { canonicalManufacturerName } from '@/domain/part-number'
import { ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  candidateEvidenceOf,
  candidateRelationRows,
  candidateDcrWarningText,
  entrySummaryFor,
  candidateRecommendation,
  candidateSourceTone,
  referenceSummaryOf,
  sourceLabelOf,
  explicitRequirementText,
  specMatchTooltipText,
  statusLabelOf,
  voltageHintOf,
  type BusinessCandidateRow
} from './businessCandidateDisplay'

defineOptions({ name: 'CandidateResults' })

const props = withDefaults(
  defineProps<{
    rows: BusinessCandidateRow[]
    selectable?: boolean
    showSourceNote?: boolean
    allowBringBack?: boolean
    allowAdd?: boolean
    totalCount?: number
    availableCount?: number
    pageOffset?: number
    hasMore?: boolean
    hasPrevious?: boolean
  }>(),
  {
    selectable: true,
    showSourceNote: true,
    allowBringBack: false,
    allowAdd: true,
    pageOffset: 0,
    hasMore: false,
    hasPrevious: false
  }
)

const emit = defineEmits<{
  (e: 'toggle', row: BusinessCandidateRow): void
  (e: 'add', row: BusinessCandidateRow): void
  (e: 'detail', row: BusinessCandidateRow): void
  (e: 'bring-back', row: BusinessCandidateRow): void
  (e: 'next-page'): void
  (e: 'previous-page'): void
}>()

const pageEnd = computed(() => props.pageOffset + props.rows.length)
const hasVoltageReference = computed(() =>
  props.rows.some((row) => row.decision.comparison.voltageReference !== undefined)
)

const scoreTipRow = ref<BusinessCandidateRow | null>(null)
function showScoreTip(row: BusinessCandidateRow): void {
  scoreTipRow.value = row
}
function hideScoreTip(): void {
  scoreTipRow.value = null
}

const PN_COLUMN_KEY = 'part-number'
const PN_MIN_DRAG_WIDTH = 64
interface DraggedColumn {
  columnKey?: string
  width?: number
  realWidth?: number
}
function onHeaderDragend(newWidth: number, _oldWidth: number, column: DraggedColumn): void {
  if (column.columnKey !== PN_COLUMN_KEY) return
  if (!Number.isFinite(newWidth) || newWidth >= PN_MIN_DRAG_WIDTH) return
  column.width = PN_MIN_DRAG_WIDTH
  column.realWidth = PN_MIN_DRAG_WIDTH
}

async function copyPartNumber(row: BusinessCandidateRow): Promise<void> {
  const partNumber = row.decision.fact.entry.partNumber
  const result = await writeTextToClipboard(partNumber)
  if (result.ok) {
    ElMessage.success(t('materials.copied-part-number', { partNumber: String(partNumber) }))
    return
  }
  ElMessage.error(
    t('materials.copy-failed-retry-or-copy-manually-candidate-results', {
      partNumber: String(partNumber)
    })
  )
}

function summaryOf(row: BusinessCandidateRow): string {
  return entrySummaryFor(row.decision)
}
function manufacturerOf(row: BusinessCandidateRow): string {
  return canonicalManufacturerName(
    row.decision.fact.entry.manufacturer,
    row.decision.fact.entry.category
  )
}
function scoreTitle(row: BusinessCandidateRow): string {
  return specMatchTooltipText(row.decision)
}
</script>

<template>
  <div class="candidate-results">
    <p v-if="showSourceNote" class="candidate-source-note" data-testid="source-note">
      {{ t('materials.source-annotation-does-not-confirm-the-sku') }}
    </p>
    <p
      v-if="hasVoltageReference"
      class="candidate-source-note"
      data-testid="voltage-reference-note"
    >
      {{ t('materials.only-package-maximum-working-voltage-mwv-is-checked-rated-voltage') }}
    </p>
    <el-table
      :data="rows"
      :row-key="(row: BusinessCandidateRow) => row.decision.fact.identity"
      size="small"
      border
      style="width: 100%"
      class="candidate-table"
      data-testid="candidate-results"
      @header-dragend="onHeaderDragend"
    >
      <el-table-column v-if="selectable" width="44" align="center">
        <template #default="{ row }">
          <el-checkbox
            :model-value="row.checked"
            :aria-label="
              t('materials.select', { partNumber: String(row.decision.fact.entry.partNumber) })
            "
            @change="emit('toggle', row)"
          />
        </template>
      </el-table-column>
      <el-table-column :label="t('materials.part-number')" column-key="part-number" min-width="185">
        <template #default="{ row }">
          <span class="pn-copy">
            <el-tooltip
              :content="summaryOf(row) || t('materials.description-unavailable')"
              placement="top"
              :show-after="200"
            >
              <span
                class="pn-cell wb-tabular"
                :data-testid="`pn-cell-${row.decision.fact.entry.partNumber}`"
                :title="t('materials.double-click-to-copy-full-part-number')"
                @dblclick.stop="copyPartNumber(row)"
                >{{ row.decision.fact.entry.partNumber }}</span
              >
            </el-tooltip>
            <el-button
              link
              size="small"
              class="pn-copy-btn"
              :data-testid="`pn-copy-${row.decision.fact.entry.partNumber}`"
              :aria-label="
                t('materials.copy-part-number', {
                  partNumber: String(row.decision.fact.entry.partNumber)
                })
              "
              :title="t('materials.copy-full-part-number')"
              @click.stop="copyPartNumber(row)"
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
        </template>
      </el-table-column>
      <el-table-column :label="t('materials.manufacturer')" min-width="168" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="manufacturer-cell" :title="manufacturerOf(row)">{{
            manufacturerOf(row)
          }}</span>
        </template>
      </el-table-column>
      <el-table-column :label="t('materials.specification-summary')" min-width="210">
        <template #default="{ row }">
          <span class="summary-cell">{{
            summaryOf(row) || t('materials.description-unavailable')
          }}</span>
          <span
            v-for="relation in candidateRelationRows(row.decision)"
            :key="relation.field"
            class="candidate-relation"
            :data-relation-tone="relation.tone"
            >{{ relation.text }}</span
          >
          <span
            v-if="candidateDcrWarningText(row.decision)"
            class="candidate-relation"
            data-relation-tone="warning"
            data-testid="candidate-dcr-warning"
            >{{ candidateDcrWarningText(row.decision) }}</span
          >
        </template>
      </el-table-column>
      <el-table-column
        :label="t('materials.explicit-requirements-met-candidate-results')"
        width="145"
      >
        <template #default="{ row }">
          <div class="spec-score-cell wb-tabular">
            <el-tooltip :content="scoreTitle(row)" placement="top" :visible="scoreTipRow === row">
              <span
                class="spec-score-text"
                tabindex="0"
                role="note"
                :aria-label="
                  t('materials.explicit-requirements-met-prefix') +
                  explicitRequirementText(row.decision) +
                  ' · ' +
                  scoreTitle(row)
                "
                data-testid="candidate-spec-match-score"
                @mouseenter="showScoreTip(row)"
                @mouseleave="hideScoreTip()"
                @focus="showScoreTip(row)"
                @blur="hideScoreTip()"
                >{{ explicitRequirementText(row.decision) }}</span
              >
            </el-tooltip>
            <el-tag
              v-if="candidateRecommendation(row) === 'recommended'"
              size="small"
              type="success"
              >{{ t('materials.recommended') }}</el-tag
            >
            <el-tag
              v-else-if="candidateRecommendation(row) === 'preference-excluded'"
              size="small"
              type="info"
              :title="
                t(
                  'materials.matches-the-criteria-but-excluded-by-local-automatic-recommendation-preferences'
                )
              "
              >{{ t('materials.excluded-from-automatic-recommendation-local-preferences') }}</el-tag
            >
          </div>
        </template>
      </el-table-column>
      <el-table-column :label="t('materials.source-status')" min-width="145">
        <template #default="{ row }">
          <span
            class="status-cell wb-trust-badge"
            :data-trust-tone="candidateSourceTone(row.decision)"
            :title="
              [sourceLabelOf(row.decision), candidateEvidenceOf(row.decision)?.summary]
                .filter(Boolean)
                .join(' · ')
            "
          >
            {{ sourceLabelOf(row.decision, true)
            }}<template v-if="!mayAuthorizeLocalCatalog(row.decision.fact)">
              {{ t('materials.unverified') }}</template
            >
          </span>
          <span v-if="statusLabelOf(row.decision)" class="status-cell reference-hint">{{
            statusLabelOf(row.decision)
          }}</span>
          <span
            v-if="referenceSummaryOf(row.decision)"
            class="status-cell reference-hint"
            data-testid="candidate-reference-summary"
            >{{ referenceSummaryOf(row.decision) }}</span
          >
          <span
            v-if="voltageHintOf(row.decision)"
            class="status-cell voltage-hint"
            :data-testid="`pn-voltage-${row.decision.fact.entry.partNumber}`"
            >{{ voltageHintOf(row.decision) }}</span
          >
        </template>
      </el-table-column>
      <el-table-column
        :label="t('materials.actions')"
        :width="allowBringBack ? 248 : 148"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            v-if="allowBringBack"
            size="small"
            type="primary"
            link
            data-testid="candidate-bring-back"
            @click="emit('bring-back', row)"
            >{{ t('materials.return-to-calculator-to-verify') }}</el-button
          >
          <el-button
            size="small"
            type="primary"
            link
            data-testid="candidate-detail"
            @click="emit('detail', row)"
            >{{ t('materials.details-evidence') }}</el-button
          >
          <el-button
            size="small"
            type="primary"
            link
            :disabled="!allowAdd"
            @click="allowAdd && emit('add', row)"
            >{{ t('materials.add-to-results') }}</el-button
          >
        </template>
      </el-table-column>
    </el-table>
    <div
      v-if="totalCount !== undefined || availableCount !== undefined"
      class="candidate-pagination"
      data-testid="candidate-pagination"
    >
      <span data-testid="candidate-page-range">
        {{ rows.length ? `${pageOffset + 1}–${pageEnd}` : '0' }} /
        {{
          totalCount === undefined
            ? t('materials.available-total-unknown-candidate-results', {
                availableCount: String(availableCount)
              })
            : totalCount
        }}
        {{ t('materials.items') }}
      </span>
      <div class="candidate-pagination-actions">
        <el-button
          v-if="hasPrevious"
          size="small"
          data-testid="candidate-previous-page"
          @click="emit('previous-page')"
          >{{ t('materials.previous-page') }}</el-button
        >
        <el-button
          v-if="hasMore"
          size="small"
          data-testid="candidate-next-page"
          @click="emit('next-page')"
          >{{ t('materials.next-page') }}</el-button
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
.candidate-source-note {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.candidate-results {
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.pn-copy {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pn-cell {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: normal;
}

.pn-copy-btn {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
}

.pn-copy-icon {
  font-size: 14px;
}

.summary-cell {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.candidate-relation {
  display: block;
  margin-top: 2px;
  color: var(--tool-wb-text-primary);
  overflow-wrap: anywhere;
}

.candidate-relation[data-relation-tone='warning'] {
  color: var(--tool-wb-warning);
}

.candidate-relation[data-relation-tone='danger'] {
  color: var(--tool-wb-danger);
}

.candidate-pagination {
  display: flex;
  padding: 8px 2px 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.candidate-pagination-actions {
  display: flex;
  gap: 6px;
}

.status-cell {
  font-size: 12px;
}

.status-cell:not(.wb-trust-badge) {
  color: var(--el-text-color-secondary);
}

.reference-hint {
  display: block;
  margin-top: 2px;
  color: var(--el-color-warning);
}

.voltage-hint {
  display: block;
  margin-top: 2px;
}

.spec-score-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  line-height: 1.3;
}

.spec-score-text {
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  cursor: help;
}

.candidate-results :deep(.el-button:focus-visible),
.spec-score-text:focus-visible {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: 2px;
}
</style>
