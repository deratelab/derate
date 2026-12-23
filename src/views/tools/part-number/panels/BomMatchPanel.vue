<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { materialViewLabel } from '../materialViewLabel'
/**
 * BOM 批量匹配（恢复 437062ba BomMatchPanel/BomInput/BomRows 的主布局）。
 *
 * 文本行由正式页以 kind='bom' 提交（FULL_BOM_ROW）；文件行由 application.importSheet 保留列身份。
 * 行状态/目标只读 workspace row.lastRun/selection；自动选型经 application.autoApply。
 * 不恢复旧 bomMatch.ts 的解析器/候选/应用链。
 */
import { computed, ref, toRefs, watch } from 'vue'
import type { BomInputDraft } from '../sessionView'
import { ArrowDown, ArrowUp, UploadFilled } from '@element-plus/icons-vue'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import CandidateResults from './CandidateResults.vue'
import CandidatePoolPaging from './CandidatePoolPaging.vue'
import type { BusinessCandidateRow } from './businessCandidateDisplay'
import {
  candidatePoolSummary,
  type BomCandidateOption,
  type BomRowView,
  type UiRun
} from './ui-run'

import { acceptMaterialSubmitShortcut } from './materialSubmitShortcut'

defineOptions({ name: 'BomMatchPanel' })

const props = withDefaults(
  defineProps<{
    rows: BomRowView[]
    draft?: BomInputDraft
    candidateRun: UiRun | null
    candidateRowId?: string
    candidateOptions?: Record<string, BomCandidateOption[]>
    active?: boolean
    edaReviewAvailable?: boolean
    busy?: boolean
    running?: boolean
    error?: string
    notice?: string
  }>(),
  {
    draft: () => ({ typeMode: 'auto', text: '', inputCollapsed: false, selected: [] }),
    candidateRowId: '',
    candidateOptions: () => ({}),
    active: true,
    edaReviewAvailable: false,
    busy: false,
    running: false,
    error: '',
    notice: ''
  }
)

const emit = defineEmits<{
  (e: 'visible-rows', ids: readonly string[]): void
  (e: 'batch-match', text: string, category: PartCategory | null): void
  (e: 'export-eda-review'): void
  (e: 'import-mapped', category: PartCategory | null): void
  (e: 'import-file', category: PartCategory | null): void
  (e: 'import-selection'): void
  (e: 'run-row', id: string): void
  (e: 'auto-row', id: string): void
  (e: 'auto-selected', ids: string[]): void
  (e: 'manual-apply', id: string, partNumber: string): void
  (e: 'apply-candidate', id: string, identity: string): void
  (e: 'open-candidates', id: string): void
  (e: 'add', row: BusinessCandidateRow): void
  (e: 'detail', row: BusinessCandidateRow): void
  (e: 'toggle', row: BusinessCandidateRow): void
  (e: 'next-page' | 'previous-page'): void
  (e: 'close-candidates'): void
}>()

const { typeMode, text, inputCollapsed, selected } = toRefs(props.draft)

const category = computed<PartCategory | null>(() =>
  typeMode.value === 'resistor' || typeMode.value === 'mlcc' || typeMode.value === 'inductor' ? typeMode.value : null
)
const pageSize = 100
const page = ref(1)
const pageCount = computed(() => Math.max(1, Math.ceil(props.rows.length / pageSize)))
const visibleRows = computed(() => props.rows.slice((page.value - 1) * pageSize, page.value * pageSize))
const visibleIds = computed(() => JSON.stringify(props.active ? visibleRows.value.map((row) => row.id) : []))
watch(visibleIds, () => emit('visible-rows', props.active ? visibleRows.value.map((row) => row.id) : []), { immediate: true })
const selectedIds = computed(() => new Set(selected.value))
watch(pageCount, (count) => { page.value = Math.min(page.value, count) })
const recognized = computed(() => props.rows.filter((row) => row.recognized === true).length)
const verifiedCount = computed(
  () => props.rows.filter((row) => row.selectionTrust === 'catalog-verified').length
)
const draftedCount = computed(
  () => props.rows.filter((row) => row.selectionTrust === 'unverified').length
)
const allSelected = computed(
  () => props.rows.length > 0 && selected.value.length === props.rows.length
)

function batchMatch(): void {
  if (!props.busy && !props.running) emit('batch-match', text.value, category.value)
}

function batchFromShortcut(event: Event): void {
  if (acceptMaterialSubmitShortcut(event)) batchMatch()
}
function importFile(): void {
  emit('import-file', category.value)
}
function toggleRow(id: string): void {
  selected.value = selectedIds.value.has(id)
    ? selected.value.filter((item) => item !== id)
    : [...selected.value, id]
}
function toggleAll(): void {
  selected.value = allSelected.value ? [] : props.rows.map((row) => row.id)
}
function autoSelected(): void {
  if (selected.value.length) emit('auto-selected', [...selected.value])
}
function categoryLabel(value: string): string {
  return materialViewLabel(value)
}
function closeCandidateDialog(value: boolean): void {
  if (!value) emit('close-candidates')
}
function optionsOf(id: string): BomCandidateOption[] {
  return props.candidateOptions[id] ?? []
}
function selectedLabelOf(row: BomRowView): string {
  if (!row.selectionIdentity) return ''
  const found = optionsOf(row.id).find((item) => item.identity === row.selectionIdentity)
  return found?.label || row.matchedPartNumber || ''
}
function onTargetChange(row: BomRowView, value: string): void {
  if (!value) return
  const option = optionsOf(row.id).find((item) => item.identity === value)
  if (option) emit('apply-candidate', row.id, option.identity)
  else emit('manual-apply', row.id, value)
}
</script>

<template>
  <div class="bom-panel">
    <div class="bom-toolbar">
      <span class="toolbar-label">{{ tr('类型', 'Type') }}</span>
      <el-select v-model="typeMode" class="type-select" :aria-label="tr('类型', 'Type')">
        <el-option :label="tr('自动识别', 'Auto detect')" value="auto" />
        <el-option :label="tr('电阻', 'Resistor')" value="resistor" />
        <el-option :label="tr('电容（MLCC）', 'Capacitor (MLCC)')" value="mlcc" />
        <el-option :label="tr('电感', 'Inductor')" value="inductor" />
      </el-select>
      <div class="toolbar-spacer"></div>
      <el-button size="small" :disabled="busy" @click="emit('import-mapped', category)">{{ tr('自定义导入', 'Custom import') }}</el-button>
      <el-button v-if="edaReviewAvailable" size="small" :disabled="busy" @click="emit('export-eda-review')">{{ tr('导出审核表', 'Export review sheet') }}</el-button>
      <el-popover placement="bottom-start" :width="460" trigger="click">
        <template #reference>
          <el-button size="small">{{ tr('查看示例', 'View examples') }}</el-button>
        </template>
        <div class="bom-example">
          <p class="bom-example-title">{{ tr('标准 BOM 行（点击填充到输入框）：', 'Example BOM lines (click to insert):') }}</p>
          <div
            v-for="example in ['RC0603FR-0710KL', 'CL10B104KB8NNNC', '10kΩ 0603 ±1% 1/10W', '0603']"
            :key="example"
            class="bom-example-row"
            @click="text = example"
          >
            <code>{{ example }}</code>
          </div>
        </div>
      </el-popover>
      <el-popover placement="bottom-start" :width="560" trigger="click">
        <template #reference>
          <el-button size="small">{{ tr('格式说明', 'Format guide') }}</el-button>
        </template>
        <div class="bom-format">
          <p class="bom-format-title">{{ tr('上传文档格式规范', 'Upload file format') }}</p>
          <p class="bom-format-text">
            {{ tr('支持 .xlsx / .csv（旧版 .xls 请先转存），单文件；每行一条 BOM 描述。上传行按列名保留字段身份（数量、行号、物料编号列不参与规格）；粘贴文本按完整行解析。', 'Upload a single .xlsx or .csv file with one BOM description per row; convert legacy .xls first. Column roles are respected; quantity, row numbers and item codes do not become specifications. Pasted text is parsed line by line.') }}
          </p>
          <p class="bom-format-text">
            {{ tr('每行输入一条物料描述；原始内容、行号与无法识别的内容会保留。', 'Enter one part description per line. Original text, row numbers and unrecognized content are preserved.') }}
          </p>
        </div>
      </el-popover>
      <el-button
        size="small"
        :title="tr('读取此前的选型导出；仅作历史展示，不产生已核验选用或提权', 'Import previous results for historical display only; no verified selection or elevated trust')"
        @click="emit('import-selection')"
        >{{ tr('导入选型结果', 'Import selection results') }}</el-button
      >
      <el-button type="primary" :loading="running" :disabled="busy" @click="batchMatch">{{ tr('批量匹配', 'Batch match') }}</el-button>
    </div>

    <div class="bom-input-section">
      <div class="section-header">
        <span class="section-title">{{ tr('BOM 输入', 'BOM input') }}</span>
        <el-button
          size="small"
          text
          class="section-toggle"
          @click="inputCollapsed = !inputCollapsed"
        >
          {{ inputCollapsed ? tr('展开输入区', 'Expand input') : tr('收起输入区', 'Collapse input') }}
          <el-icon class="section-toggle-icon">
            <ArrowUp v-if="!inputCollapsed" /><ArrowDown v-else />
          </el-icon>
        </el-button>
      </div>
      <div v-show="!inputCollapsed" class="section-body">
        <div
          class="bom-upload"
          role="button"
          tabindex="0"
          @click="importFile"
          @keyup.enter="importFile"
        >
          <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
          <div class="el-upload__text">{{ tr('将文件拖到此处，或', 'Drag a file here, or') }} <em>{{ tr('点击上传', 'click to upload') }}</em></div>
          <div class="el-upload__tip">
            {{ tr('支持 .xlsx / .csv（旧版 .xls 请先转存），单文件；每行一条描述，多列按列名保留字段身份。', 'Import one .xlsx or .csv file. Convert legacy .xls first. Use one description per row and label additional columns by role.') }}
          </div>
        </div>
        <el-input
          v-model="text"
          type="textarea"
          :rows="5"
          :placeholder="tr('每行一条 BOM 描述，支持粘贴单列文本（Ctrl+Enter 匹配）', 'One BOM description per line; paste a column of text (Ctrl+Enter to match)')"
          :aria-label="tr('BOM 文本输入', 'BOM text input')"
          @keydown.enter="batchFromShortcut"
        />
      </div>
    </div>

    <p v-if="error" class="bom-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="bom-notice" role="status">{{ notice }}</p>

    <div v-if="rows.length" class="bom-results" data-testid="bom-results">
      <div class="results-header">
        <div class="results-summary">
          <span class="results-count">
            {{ tr(`共 ${rows.length} 行 · 已识别 ${recognized} 行 · 草稿填入 ${draftedCount} 行 · 已核验 ${verifiedCount} 行`, `${rows.length} rows · ${recognized} recognized · ${draftedCount} drafts · ${verifiedCount} verified`) }}
          </span>
          <span class="results-hint">
            {{ tr('批量匹配自动填入草稿；勾选行后可一键应用库内已核验料号。', 'Batch matching fills drafts. Select rows to apply verified catalog part numbers.') }}
          </span>
        </div>
        <span class="results-actions">
          <span class="results-selected">{{ tr(`已选 ${selected.length} 行`, `${selected.length} rows selected`) }}</span>
          <el-button size="small" :disabled="busy || rows.length === 0" @click="toggleAll"
            >{{ tr('整批全选', 'Select entire batch') }}</el-button
          >
          <el-button size="small" :disabled="busy || !selected.length" @click="selected = []"
            >{{ tr('清除选择', 'Clear selection') }}</el-button
          >
          <el-button
            type="primary"
            size="small"
            data-testid="bom-apply-verified-selected"
            :title="tr('对勾选行批量应用库内已核验料号', 'Apply verified catalog parts to selected rows')"
            :disabled="busy || !selected.length"
            @click="autoSelected"
            >{{ tr(`应用已核验 (${selected.length})`, `Apply verified (${selected.length})`) }}</el-button
          >
        </span>
      </div>

      <el-table
        :data="visibleRows"
        size="small"
        border
        class="bom-table"
        row-key="id"
        :max-height="480"
        scrollbar-always-on
        :scrollbar-tabindex="0"
      >
        <el-table-column width="46" align="center">
          <template #header>
            <el-checkbox :model-value="allSelected" :aria-label="tr('全部 BOM 行全选', 'Select all BOM rows')" @change="toggleAll" />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedIds.has(row.id)"
              :aria-label="tr(`勾选来源第${row.ordinal}行`, `Select source row ${row.ordinal}`)"
              @change="toggleRow(row.id)"
            />
          </template>
        </el-table-column>
        <el-table-column label="#" width="52">
          <template #default="{ row }"><span class="wb-tabular">{{ row.ordinal }}</span></template>
        </el-table-column>
        <el-table-column :label="tr('类别', 'Category')" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.recognized === true" size="small" type="info">{{
              categoryLabel(row.category)
            }}</el-tag>
            <el-tag v-else size="small" type="warning">{{ tr('未识别', 'Unrecognized') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="tr('原始数据', 'Raw data')" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">{{ row.raw }}</template>
        </el-table-column>
        <el-table-column :label="tr('匹配料号', 'Matched part number')" min-width="340">
          <template #default="{ row }">
            <div class="bom-target-cell">
              <el-tooltip
                popper-class="wb-popper"
                :content="selectedLabelOf(row)"
                placement="top"
                :show-after="250"
                :disabled="!selectedLabelOf(row)"
              >
                <div class="bom-target-select-wrap wb-tabular">
                  <el-select
                    :model-value="row.selectionIdentity || ''"
                    popper-class="wb-popper bom-target-popper"
                    filterable
                    allow-create
                    default-first-option
                    clearable
                    size="small"
                    :placeholder="optionsOf(row.id).length ? tr('从候选选择或输入料号', 'Choose candidate or enter part number') : tr('输入料号后验证', 'Enter a part number to verify')"
                    @change="(value: string) => onTargetChange(row, value)"
                  >
                    <el-option
                      v-for="option in optionsOf(row.id)"
                      :key="option.identity"
                      :label="option.label"
                      :value="option.identity"
                    >
                      <span class="bom-option-label" :title="option.label">{{ option.label }}</span>
                    </el-option>
                    <el-option
                      v-if="
                        row.selectionIdentity &&
                        !optionsOf(row.id).some((option) => option.identity === row.selectionIdentity)
                      "
                      :label="row.matchedPartNumber"
                      :value="row.selectionIdentity"
                    />
                  </el-select>
                </div>
              </el-tooltip>
              <el-tag
                v-if="row.hasSelection"
                size="small"
                :type="row.selectionTrust === 'catalog-verified' ? 'success' : 'info'"
                :title="row.selectionTrust === 'catalog-verified' ? tr('已采用库内已核验料号', 'Verified catalog part selected') : tr('当前为未核验草稿', 'Current selection is an unverified draft')"
                >{{ tr('当前目标', 'Current target') }}</el-tag
              >
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="tr('料号描述', 'Part description')" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ row.matchedDescription || '—' }}</template>
        </el-table-column>
        <el-table-column :label="tr('状态', 'Status')" min-width="150">
          <template #default="{ row }">
            <span class="bom-status wb-trust-badge" :data-trust-tone="row.trustTone">{{ row.status }}</span>
            <span v-if="row.candidateCount" class="bom-candidate-count wb-tabular"
              >{{ tr(`候选 ${row.candidateCount}`, `${row.candidateCount} candidates`) }}</span
            >
          </template>
        </el-table-column>
        <el-table-column :label="tr('操作', 'Actions')" width="230" fixed="right">
          <template #default="{ row }">
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun"
              @click="emit('run-row', row.id)"
              >{{ tr('重新判定', 'Re-evaluate') }}</el-button
            >
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun"
              @click="emit('open-candidates', row.id)"
              >{{ tr('查看候选', 'View candidates') }}</el-button
            >
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun"
              @click="emit('auto-row', row.id)"
              >{{ tr('自动选型', 'Auto-select') }}</el-button
            >
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="pageCount > 1"
        v-model:current-page="page"
        :page-size="pageSize"
        :total="rows.length"
        layout="prev, pager, next, total"
        size="small"
        :aria-label="tr('BOM 行分页', 'BOM row paging')"
      />
    </div>
    <el-empty v-else :description="tr('粘贴 BOM 文本或上传文件后批量匹配', 'Paste BOM text or upload a file to match')" :image-size="70" />

    <el-dialog
      :model-value="Boolean(candidateRun)"
      :title="tr('BOM 行候选', 'BOM row candidates')"
      width="92%"
      class="wb-overlay"
      :append-to-body="false"
      @update:model-value="closeCandidateDialog"
    >
      <template v-if="candidateRun">
        <p class="bom-candidate-source">
          {{ tr(`行 ${candidateRowId}`, `Row ${candidateRowId}`) }} · {{ candidatePoolSummary(candidateRun.view) }}
        </p>
        <CandidateResults
          :rows="candidateRun.rows"
          @add="emit('add', $event)"
          @detail="emit('detail', $event)"
          @toggle="emit('toggle', $event)"
        />
        <CandidatePoolPaging
          v-if="candidateRun.hasMore || candidateRun.hasPrevious"
          :offset="candidateRun.offset"
          :loaded-count="candidateRun.rows.length"
          :total-count="candidateRun.totalCount"
          :available-count="candidateRun.view.availableCount"
          :complete="candidateRun.view.complete"
          :has-more="candidateRun.hasMore"
          :has-previous="candidateRun.hasPrevious"
          :busy="busy"
          @next-page="emit('next-page')"
          @previous-page="emit('previous-page')"
        />
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.bom-panel {
  padding: var(--tool-card-padding);
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
}

.bom-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 14px;
}

.toolbar-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.type-select {
  width: 140px;
}

.toolbar-spacer {
  flex: 1;
}

.bom-input-section {
  padding: 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-sm, 4px);
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.section-title {
  font-size: 13px;
  font-weight: 600;
}

.section-toggle-icon {
  margin-left: 4px;
}

.section-body {
  display: grid;
  gap: 10px;
}

.bom-upload {
  padding: 10px;
  text-align: center;
  cursor: pointer;
  border: 1px dashed var(--el-border-color);
  border-radius: var(--tool-radius-sm, 4px);
}

.el-icon--upload {
  font-size: 28px;
  color: var(--el-text-color-placeholder);
}

.el-upload__text em {
  color: var(--el-color-primary);
}

.el-upload__tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bom-error {
  margin: 8px 0 0;
  color: var(--el-color-danger);
}

.bom-notice {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

.bom-results {
  margin-top: 14px;
}

.results-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.results-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
}

.results-count {
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.results-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.results-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

.results-selected {
  font-size: 12px;
}

.bom-target-cell {
  display: flex;
  gap: 6px;
  align-items: center;
}

.bom-target-select-wrap {
  flex: 1;
  min-width: 240px;
}

.bom-target-select-wrap .el-select {
  width: 100%;
}

.bom-option-label {
  display: block;
  max-width: 520px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bom-status {
  display: block;
  font-size: 12px;
}

.bom-candidate-count {
  display: block;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bom-candidate-source {
  margin: 0 0 8px;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
</style>
