<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { materialViewLabel } from '../materialViewLabel'
/**
 * 统一选型结果面板（恢复 437062ba SelectionResultPanel 的布局/交互）。
 *
 * 集合唯一 owner 是 WorkbenchSession：本组件只读 `document.rows.filter(row.selection)`，
 * 通过 `businessSelectionOutput` 得到与复制/CSV/XLSX 相同的实际有效列投影。
 * 不持有第二套 Selection 集合，不把移除误做成会话清空。
 */
import { computed } from 'vue'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, CopyDocument } from '@element-plus/icons-vue'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import DisplaySettingsStatus from './DisplaySettingsStatus.vue'
import { selectionTone } from './businessCandidateDisplay'
import type { WorkbenchSnapshot } from '@/features/materials/workbench-session'
import { businessSelectionOutput, selectionLabels } from '@/features/materials/selection-output'
import {
  columnAvailable,
  defaultColumnSelection,
  resolveEffectiveColumnKeys,
  SELECTION_COLUMN_DEFS,
  toggleColumnVisible,
  type SelectionColumnDef,
  type SelectionColumnKey
} from '@/features/materials/part-number/selection-columns'

defineOptions({ name: 'SelectionResultPanel' })

const props = defineProps<{
  document: WorkbenchSnapshot
  embedded?: boolean
  visibleColumns?: SelectionColumnKey[]
}>()
const emit = defineEmits<{
  (e: 'remove', rowId: string): void
  (e: 'confirm', rowId: string): void
  (e: 'clear'): void
  (e: 'copy'): void
  (e: 'update:visibleColumns', value: SelectionColumnKey[]): void
  (e: 'export', format: 'csv' | 'xlsx'): void
}>()

const selections = computed(() => props.document.rows.filter((row) => row.selection))
const count = computed(() => selections.value.length)
const hasBomSnapshot = computed(() =>
  props.document.rows.some(
    (row) => row.selection && typeof row.source.rowNumber === 'number'
  )
)
const currentColumns = computed<SelectionColumnKey[]>(() =>
  resolveEffectiveColumnKeys(
    props.visibleColumns ?? props.document.settings.columns ?? defaultColumnSelection(),
    hasBomSnapshot.value
  )
)
const outputColumns = computed<SelectionColumnKey[]>(() =>
  currentColumns.value.filter((key) => key !== 'actions')
)
const configurableDefs = computed(() =>
  SELECTION_COLUMN_DEFS.filter((column) => !column.fixed)
)
const matrix = computed(() => businessSelectionOutput(props.document))

function isVisible(key: SelectionColumnKey): boolean {
  return currentColumns.value.includes(key)
}
function defAvailable(def: SelectionColumnDef): boolean {
  return columnAvailable(def, hasBomSnapshot.value)
}
function columnIndex(key: SelectionColumnKey): number {
  return outputColumns.value.indexOf(key)
}
function cellValue(index: number, key: SelectionColumnKey): string {
  const column = columnIndex(key)
  if (column < 0) return ''
  return matrix.value.rows[index]?.[column] ?? ''
}

function onColumnToggle(key: SelectionColumnKey): void {
  const def = SELECTION_COLUMN_DEFS.find((column) => column.key === key)
  const next = toggleColumnVisible(currentColumns.value, key, def ? defAvailable(def) : false)
  if (next === null) {
    ElMessage.warning({
      message: def?.fixed
        ? tr(`「${def.label}」列始终显示，不能隐藏`, `The ${materialViewLabel(def.label)} column cannot be hidden`)
        : def && !defAvailable(def)
          ? tr(`「${def.label}」列仅在集合含 BOM 来源行时可用`, `The ${materialViewLabel(def.label)} column is available only for selections with BOM source rows`)
          : tr('至少需要保留一个数据列', 'Keep at least one data column'),
      customClass: 'wb-message'
    })
    return
  }
  emit('update:visibleColumns', next)
}
function onRestoreDefaultColumns(): void {
  emit('update:visibleColumns', defaultColumnSelection())
}

async function handleClear(): Promise<void> {
  if (count.value === 0) return
  try {
    await ElMessageBox.confirm(
      tr('确定退出全部当前活动选型？已核验选用记录按现有替换策略原样保留到历史，所用事实快照不会被删除。', 'Clear all current selections? Verified selections stay in history under the existing replacement policy. Their evidence snapshots are not deleted.'),
      tr('清空确认', 'Confirm clearing'),
      {
        customClass: 'wb-overlay',
        type: 'warning',
        confirmButtonText: tr('清空当前选型', 'Clear current selections'),
        cancelButtonText: tr('取消', 'Cancel')
      }
    )
    emit('clear')
  } catch {
    // 用户取消
  }
}

async function copyCellText(text: string, label: string): Promise<void> {
  if (!text) return
  const outcome = await writeTextToClipboard(text)
  if (outcome.ok) {
    ElMessage.success({ message: tr(`已复制${label}`, `Copied ${materialViewLabel(label)}`), customClass: 'wb-message' })
    return
  }
  ElMessage.error({ message: tr('复制失败，请重试或手动复制', 'Copy failed; retry or copy manually'), customClass: 'wb-message' })
}

function onExportCommand(command: string | number | object): void {
  if (command === 'csv' || command === 'xlsx') emit('export', command)
}
function selectionTrustTone(index: number) {
  return selectionTone(selections.value[index]?.selection)
}

function selectionRecommended(index: number): boolean {
  const selection = selections.value[index]?.selection
  return Boolean(selection?.recommended && selection.autoRecommendation?.allowed !== false)
}
function selectionPrefExcluded(index: number): boolean {
  const selection = selections.value[index]?.selection
  return Boolean(selection?.recommended && selection.autoRecommendation?.allowed === false)
}
function isHistory(index: number): boolean {
  return selections.value[index]?.selection?.trust === 'history-only'
}
</script>

<template>
  <div
    class="result-panel"
    :class="{ 'result-panel--embedded': embedded }"
    data-testid="selection-result-panel"
  >
    <div class="panel-header">
      <div class="panel-title">
        <span>{{ tr('选型结果', 'Selection results') }}</span>
        <span class="count">{{ count }} {{ tr('条', 'items') }}</span>
      </div>
      <div class="panel-actions">
        <el-popover
          placement="bottom-end"
          :width="220"
          trigger="click"
          data-testid="column-config-popover"
        >
          <template #reference>
            <el-button size="small" :disabled="count === 0" data-testid="column-config-button"
              >{{ tr('显示列', 'Visible columns') }}</el-button
            >
          </template>
          <div class="column-config">
            <el-checkbox
              v-for="def in configurableDefs"
              :key="def.key"
              :data-testid="`column-toggle-${def.key}`"
              :model-value="isVisible(def.key)"
              :disabled="!defAvailable(def)"
              @change="onColumnToggle(def.key)"
            >
              {{ materialViewLabel(def.label) }}
            </el-checkbox>
          </div>
        </el-popover>
        <el-button
          size="small"
          :disabled="count === 0"
          data-testid="column-restore-button"
          @click="onRestoreDefaultColumns"
          >{{ tr('恢复默认', 'Restore defaults') }}</el-button
        >
        <el-dropdown size="small" trigger="click" @command="onExportCommand">
          <el-button
            size="small"
            type="primary"
            :disabled="count === 0"
            data-testid="export-button"
          >
            {{ tr('导出', 'Export') }}<el-icon class="export-caret"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="csv">CSV</el-dropdown-item>
              <el-dropdown-item command="xlsx">XLSX</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button size="small" :disabled="count === 0" data-testid="copy-button" @click="emit('copy')"
          >{{ tr('复制', 'Copy') }}</el-button
        >
        <el-button size="small" :disabled="count === 0" @click="handleClear">{{ tr('清空', 'Clear') }}</el-button>
      </div>
    </div>

    <p class="result-hint" data-testid="selection-result-hint">
      {{ tr('选型结果会保留各自的原始输入与来源；移除结果不会删除原始 BOM 行或确认历史。', 'Selection results preserve original input and source. Removing results does not delete original BOM rows or confirmation history.') }}
    </p>

    <DisplaySettingsStatus />

    <el-table
      v-if="count > 0"
      :data="selections"
      size="small"
      border
      max-height="calc(100vh - 160px)"
      class="result-table"
      data-testid="selection-result-table"
    >
      <el-table-column
        v-if="isVisible('rowNumber')"
        :label="tr('行号', 'Row')"
        width="64"
        fixed="left"
      >
        <template #default="{ $index }"><span class="wb-tabular">{{ $index + 1 }}</span></template>
      </el-table-column>
      <el-table-column v-if="isVisible('category')" :label="tr('类别', 'Category')" width="72">
        <template #default="{ $index }">{{ cellValue($index, 'category') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('partNumber')"
        :label="tr('料号', 'Part number')"
        min-width="150"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span v-if="cellValue($index, 'partNumber')" class="pn-copy">
            <span class="cell-text wb-tabular">{{ cellValue($index, 'partNumber') }}</span>
            <small class="selection-trust wb-trust-badge" :data-trust-tone="selectionTrustTone($index)">{{ selectionLabels(selections[$index].selection!, selections[$index].entry).userSelection }} · {{ selectionLabels(selections[$index].selection!, selections[$index].entry).trust }}</small>
            <el-button
              link
              size="small"
              class="pn-copy-btn"
              :data-testid="`pn-copy-${$index}`"
              :aria-label="tr(`复制料号 ${cellValue($index, 'partNumber')}`, `Copy part number ${cellValue($index, 'partNumber')}`)"
              :title="tr('复制完整料号', 'Copy full part number')"
              @click.stop="copyCellText(cellValue($index, 'partNumber'), '料号')"
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
          <span v-else class="cell-empty">—</span>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('partDescription')"
        :label="tr('料号描述', 'Part description')"
        min-width="200"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span class="cell-text" :data-testid="`part-description-${$index}`">{{
            cellValue($index, 'partDescription')
          }}</span>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('raw')"
        :label="tr('原始描述', 'Original description')"
        min-width="200"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span class="raw-copy">
            <span class="cell-text">{{ cellValue($index, 'raw') }}</span>
            <el-button
              link
              size="small"
              class="pn-copy-btn"
              :data-testid="`raw-copy-${$index}`"
              :aria-label="tr(`复制原始描述 ${cellValue($index, 'raw')}`, `Copy original description ${cellValue($index, 'raw')}`)"
              :title="tr('复制完整原始描述', 'Copy full original description')"
              @click.stop="copyCellText(cellValue($index, 'raw'), '原始描述')"
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
        </template>
      </el-table-column>
      <el-table-column v-if="isVisible('score')" :label="tr('匹配度', 'Match score')" width="120">
        <template #default="{ $index }">
          <div class="score-cell">
            <span class="score-text wb-tabular">{{ cellValue($index, 'score') || tr('未评估', 'Not evaluated') }}</span>
            <el-tag v-if="selectionRecommended($index)" size="small" type="success">{{ tr('推荐', 'Recommended') }}</el-tag>
            <el-tag
              v-else-if="selectionPrefExcluded($index)"
              size="small"
              type="info"
              :title="tr('未纳入自动推荐（本机偏好）', 'Excluded from automatic recommendation (local preferences)')"
              >{{ tr('偏好未纳入', 'Excluded by preference') }}</el-tag
            >
            <el-tag v-else-if="isHistory($index)" size="small" type="info">{{ tr('原始记录', 'Original record') }}</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('manufacturer')"
        :label="tr('厂商', 'Manufacturer')"
        min-width="96"
        show-overflow-tooltip
      >
        <template #default="{ $index }">{{ cellValue($index, 'manufacturer') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('spec')"
        :label="tr('结构规格', 'Structured specifications')"
        min-width="160"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span class="spec-text">{{ cellValue($index, 'spec') }}</span>
        </template>
      </el-table-column>
      <el-table-column v-if="isVisible('qty')" :label="tr('数量', 'Quantity')" width="80">
        <template #default="{ $index }"><span class="wb-tabular">{{ cellValue($index, 'qty') }}</span></template>
      </el-table-column>
      <el-table-column v-if="isVisible('recommended')" :label="tr('推荐', 'Recommended')" width="80">
        <template #default="{ $index }">
          <el-tag v-if="selectionRecommended($index)" size="small" type="success">{{ tr('推荐', 'Recommended') }}</el-tag>
          <el-tag
            v-else-if="selectionPrefExcluded($index)"
            size="small"
            type="info"
            :title="tr('未纳入自动推荐（本机偏好）', 'Excluded from automatic recommendation (local preferences)')"
            >{{ tr('偏好未纳入', 'Excluded by preference') }}</el-tag
          >
          <span v-else class="cell-empty">—</span>
        </template>
      </el-table-column>
      <el-table-column v-if="isVisible('source')" :label="tr('来源', 'Source')" width="100">
        <template #default="{ $index }">{{ cellValue($index, 'source') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('remark')"
        :label="tr('备注', 'Notes')"
        min-width="140"
        show-overflow-tooltip
      >
        <template #default="{ $index }">{{ cellValue($index, 'remark') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('bomSourceRow') && hasBomSnapshot"
        :label="tr('来源行号', 'Source row')"
        width="100"
      >
        <template #default="{ $index }">{{ cellValue($index, 'bomSourceRow') }}</template>
      </el-table-column>
      <el-table-column v-if="isVisible('actions')" :label="tr('操作', 'Actions')" width="132" fixed="right">
        <template #default="{ $index }">
          <el-button
            v-if="
              selections[$index]?.selection?.trust === 'unverified' &&
              mayAuthorizeLocalCatalog(selections[$index]!.selection!.fact)
            "
            size="small"
            type="primary"
            link
            :data-testid="`confirm-selection-${$index}`"
            @click="emit('confirm', selections[$index].id)"
            >{{ tr('确认', 'Confirm') }}</el-button
          >
          <el-button
            size="small"
            type="danger"
            link
            :title="
              selections[$index]?.selection?.trust === 'catalog-verified'
                ? tr('已核验选用记录将按现有替换策略原样保留到历史，所用事实快照不删除', 'Verified selections stay in history under the existing policy. Evidence snapshots are not deleted.')
                : undefined
            "
            @click="emit('remove', selections[$index].id)"
            >{{ tr('移除', 'Remove') }}</el-button
          >
        </template>
      </el-table-column>
    </el-table>

    <el-empty v-else :description="tr('暂无选型结果', 'No selection results')">
      <p class="empty-tip">{{ tr('在「料号解析 / 规格匹配选型 / BOM 批量匹配」中产出后加入。', 'Add results from part-number parsing, specification matching or BOM batch matching.') }}</p>
    </el-empty>
  </div>
</template>

<style scoped>
.result-panel {
  padding: var(--tool-card-padding);
  margin-top: 20px;
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
}

.result-panel--embedded {
  margin-top: 0;
}

.panel-header {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  padding: 6px 0;
  margin-bottom: 6px;
  background: var(--el-bg-color, #fff);
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.panel-title {
  display: flex;
  align-items: center;
  font-size: 15px;
  font-weight: 600;
  gap: 4px;
}

.panel-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.count {
  margin-left: 4px;
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}

.result-hint {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}

.column-config {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.result-table {
  width: 100%;
}

.spec-text {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.cell-text {
  font-size: 12px;
}

.cell-empty {
  color: var(--el-text-color-placeholder);
}

.pn-copy,
.raw-copy {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.pn-copy .cell-text,
.raw-copy .cell-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pn-copy-btn {
  flex-shrink: 0;
}

.pn-copy-icon {
  font-size: 13px;
}

.export-caret {
  margin-left: 2px;
  font-size: 12px;
}

.score-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.score-text {
  cursor: default;
}

.empty-tip {
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
</style>
