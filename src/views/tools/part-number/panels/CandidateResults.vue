<script setup lang="ts">
import { tr } from '@/composables/useLocale'
/**
 * 正式候选结果表（恢复自 437062ba CandidateResults 的结构与样式）。
 *
 * 数据绑定 BusinessCandidateRow；checked / autoRecommendation 由页面在本次提交时捕获。
 * 展示层只读 decision/comparison，不重算 score、资格或推荐，也不构造旧 MatchResult。
 */
import { computed, ref } from 'vue'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import { ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  candidateEvidenceOf,
  entrySummaryFor,
  candidateRecommendation,
  candidateTone,
  referenceSummaryOf,
  sourceLabelOf,
  specMatchScoreText,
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
    ElMessage.success(tr(`已复制料号 ${partNumber}`, `Copied part number ${partNumber}`))
    return
  }
  ElMessage.error(tr(`复制失败，请重试或手动复制（${partNumber}）`, `Copy failed; retry or copy manually (${partNumber})`))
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
function scoreOf(row: BusinessCandidateRow): string {
  return specMatchScoreText(row.decision)
}
function scoreTitle(row: BusinessCandidateRow): string {
  return specMatchTooltipText(row.decision)
}
</script>

<template>
  <div class="candidate-results">
    <p v-if="showSourceNote" class="candidate-source-note" data-testid="source-note">
      {{ tr('来源标注不代表 SKU 已确认', 'Source annotation does not confirm the SKU') }}
    </p>
    <p
      v-if="hasVoltageReference"
      class="candidate-source-note"
      data-testid="voltage-reference-note"
    >
      {{ tr('仅核对封装最大工作电压（MWV）；具体阻值的额定电压还受功率限制，不代表安全选型。', 'Only package maximum working voltage (MWV) is checked. Rated voltage also depends on resistance and power; this does not establish safe selection.') }}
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
            :aria-label="tr(`选择 ${row.decision.fact.entry.partNumber}`, `Select ${row.decision.fact.entry.partNumber}`)"
            @change="emit('toggle', row)"
          />
        </template>
      </el-table-column>
      <el-table-column :label="tr('料号', 'Part number')" column-key="part-number" min-width="185">
        <template #default="{ row }">
          <span class="pn-copy">
            <el-tooltip
              popper-class="wb-popper"
              :content="summaryOf(row) || row.decision.fact.entry.partNumber"
              placement="top"
              :show-after="200"
              :disabled="!summaryOf(row)"
            >
              <span
                class="pn-cell wb-tabular"
                :data-testid="`pn-cell-${row.decision.fact.entry.partNumber}`"
                :title="tr('双击复制完整料号', 'Double-click to copy full part number')"
                @dblclick.stop="copyPartNumber(row)"
                >{{ row.decision.fact.entry.partNumber }}</span
              >
            </el-tooltip>
            <el-button
              link
              size="small"
              class="pn-copy-btn"
              :data-testid="`pn-copy-${row.decision.fact.entry.partNumber}`"
              :aria-label="tr(`复制料号 ${row.decision.fact.entry.partNumber}`, `Copy part number ${row.decision.fact.entry.partNumber}`)"
              :title="tr('复制完整料号', 'Copy full part number')"
              @click.stop="copyPartNumber(row)"
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
        </template>
      </el-table-column>
      <el-table-column :label="tr('厂商', 'Manufacturer')" min-width="168" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="manufacturer-cell" :title="manufacturerOf(row)">{{
            manufacturerOf(row)
          }}</span>
        </template>
      </el-table-column>
      <el-table-column :label="tr('规格摘要', 'Specification summary')" min-width="210" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="summary-cell">{{ summaryOf(row) || tr('未提供', 'Not provided') }}</span>
        </template>
      </el-table-column>
      <el-table-column :label="tr('匹配度', 'Match score')" width="115">
        <template #default="{ row }">
          <div class="spec-score-cell wb-tabular">
            <el-tooltip
              popper-class="wb-popper"
              :content="scoreTitle(row)"
              placement="top"
              :visible="scoreTipRow === row"
            >
              <span
                class="spec-score-text"
                tabindex="0"
                role="note"
                :aria-label="tr(`匹配度 ${scoreOf(row)}。${scoreTitle(row)}`, `Match score ${scoreOf(row)}. ${scoreTitle(row)}`)"
                data-testid="candidate-spec-match-score"
                @mouseenter="showScoreTip(row)"
                @mouseleave="hideScoreTip()"
                @focus="showScoreTip(row)"
                @blur="hideScoreTip()"
                >{{ scoreOf(row) }}</span
              >
            </el-tooltip>
            <el-tag v-if="candidateRecommendation(row) === 'recommended'" size="small" type="success"
              >{{ tr('推荐', 'Recommended') }}</el-tag
            >
            <el-tag
              v-else-if="candidateRecommendation(row) === 'preference-excluded'"
              size="small"
              type="info"
              :title="tr('符合原有匹配条件，但当前本机偏好未纳入自动推荐', 'Matches the criteria but excluded by local automatic recommendation preferences')"
              >{{ tr('未纳入自动推荐（本机偏好）', 'Excluded from automatic recommendation (local preferences)') }}</el-tag
            >
          </div>
        </template>
      </el-table-column>
      <el-table-column :label="tr('来源/状态', 'Source/status')" min-width="145">
        <template #default="{ row }">
          <span class="status-cell wb-trust-badge" :data-trust-tone="candidateTone(row.decision)" :title="candidateEvidenceOf(row.decision)?.summary">
            {{ sourceLabelOf(row.decision)
            }}<template v-if="!mayAuthorizeLocalCatalog(row.decision.fact)"> {{ tr('· 未核验', '· Unverified') }}</template>
            <template v-if="statusLabelOf(row.decision)">
              · {{ statusLabelOf(row.decision) }}</template
            >
          </span>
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
      <el-table-column :label="tr('操作', 'Actions')" :width="allowBringBack ? 248 : 148" fixed="right">
        <template #default="{ row }">
          <el-button
            v-if="allowBringBack"
            size="small"
            type="primary"
            link
            data-testid="candidate-bring-back"
            @click="emit('bring-back', row)"
            >{{ tr('带回计算器验算', 'Return to calculator to verify') }}</el-button
          >
          <el-button size="small" type="primary" link data-testid="candidate-detail" @click="emit('detail', row)">{{ tr('详情/证据', 'Details/evidence') }}</el-button>
          <el-button size="small" type="primary" link @click="emit('add', row)">{{ tr('加入结果', 'Add to results') }}</el-button>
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
        {{ totalCount === undefined ? tr(`已可用 ${availableCount}，总数未知`, `${availableCount} available; total unknown`) : totalCount }} {{ tr('条', 'items') }}
      </span>
      <div class="candidate-pagination-actions">
        <el-button
          v-if="hasPrevious"
          size="small"
          data-testid="candidate-previous-page"
          @click="emit('previous-page')"
          >{{ tr('上一页', 'Previous page') }}</el-button
        >
        <el-button
          v-if="hasMore"
          size="small"
          data-testid="candidate-next-page"
          @click="emit('next-page')"
          >{{ tr('下一页', 'Next page') }}</el-button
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.spec-score-text:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
</style>
