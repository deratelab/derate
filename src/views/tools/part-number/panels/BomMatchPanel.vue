<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * BOM 批量匹配（恢复 437062ba BomMatchPanel/BomInput/BomRows 的主布局）。
 *
 * 文本行由正式页以 kind='bom' 提交（FULL_BOM_ROW）；文件行由 application.importSheet 保留列身份。
 * 行状态/目标只读 workspace row.lastRun/selection；自动选型经 application.autoApply。
 * 不恢复旧 bomMatch.ts 的解析器/候选/应用链。
 */
import { computed, nextTick, ref, toRefs, watch } from 'vue'
import type { BomInputDraft } from '../sessionView'
import { ArrowDown, ArrowUp, UploadFilled } from '@element-plus/icons-vue'
import type { RuleCategory as PartCategory } from '@/domain/part-number'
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
    importing?: boolean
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
    importing: false,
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
  typeMode.value === 'resistor' || typeMode.value === 'mlcc' || typeMode.value === 'inductor'
    ? typeMode.value
    : null
)
const pageSize = 100
const page = ref(1)
const pendingOnly = ref(false)
const filteredRows = computed(() =>
  pendingOnly.value ? props.rows.filter((row) => row.pending) : props.rows
)
const pageCount = computed(() => Math.max(1, Math.ceil(filteredRows.value.length / pageSize)))
watch(pendingOnly, () => {
  page.value = 1
})
const panel = ref<HTMLElement>()
const dragging = ref(false)

function enterDrop(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = props.importing ? 'none' : 'copy'
  dragging.value = !props.importing
}
function leaveDrop(event: DragEvent): void {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null))
    dragging.value = false
}
function finishDrop(): void {
  // The native Tauri file-drop token is consumed by the workbench owner. Never read a raw DOM file.
  dragging.value = false
}
function insertExample(example: string): void {
  const current = text.value
  text.value = current ? current + (current.endsWith('\n') ? '' : '\n') + example : example
}
const focusedIssue = ref('')
async function nextPending(): Promise<void> {
  const rows = filteredRows.value
  const current = rows.findIndex((row) => row.id === focusedIssue.value)
  const next = rows.findIndex((row, index) => index > current && row.pending)
  const index = next < 0 ? rows.findIndex((row) => row.pending) : next
  if (index < 0) return
  focusedIssue.value = rows[index].id
  page.value = Math.floor(index / pageSize) + 1
  await nextTick()
  const target = Array.from(
    panel.value?.querySelectorAll<HTMLElement>('[data-bom-issue-id]') ?? []
  ).find((element) => element.dataset.bomIssueId === focusedIssue.value)
  target?.scrollIntoView({ block: 'nearest' })
  target?.focus()
}
const visibleRows = computed(() =>
  filteredRows.value.slice((page.value - 1) * pageSize, page.value * pageSize)
)
const visibleIds = computed(() =>
  JSON.stringify(props.active ? visibleRows.value.map((row) => row.id) : [])
)
watch(
  visibleIds,
  () => emit('visible-rows', props.active ? visibleRows.value.map((row) => row.id) : []),
  { immediate: true }
)
const selectedIds = computed(() => new Set(selected.value))
watch(pageCount, (count) => {
  page.value = Math.min(page.value, count)
})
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
  if (acceptMaterialSubmitShortcut(event, 'bom')) batchMatch()
}
function importFile(): void {
  if (props.importing) return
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
const candidatePlacementBlocked = computed(() =>
  props.rows.some((row) => row.id === props.candidateRowId && row.placementBlocked)
)
function onTargetChange(row: BomRowView, value: string): void {
  if (!value || row.placementBlocked || !row.canRun) return
  const option = optionsOf(row.id).find((item) => item.identity === value)
  if (option) emit('apply-candidate', row.id, option.identity)
  else emit('manual-apply', row.id, value)
}
</script>

<template>
  <div ref="panel" class="bom-panel">
    <div class="bom-toolbar">
      <span class="toolbar-label">{{ t('materials.type') }}</span>
      <el-select v-model="typeMode" class="type-select" :aria-label="t('materials.type')">
        <el-option :label="t('materials.auto-detect')" value="auto" />
        <el-option :label="t('materials.resistor')" value="resistor" />
        <el-option :label="t('materials.capacitor-mlcc')" value="mlcc" />
        <el-option :label="t('materials.inductor')" value="inductor" />
      </el-select>
      <div class="toolbar-spacer"></div>
      <el-button size="small" :disabled="busy" @click="emit('import-mapped', category)">{{
        t('materials.custom-import')
      }}</el-button>
      <el-button
        v-if="edaReviewAvailable"
        size="small"
        :disabled="busy"
        @click="emit('export-eda-review')"
        >{{ t('materials.export-review-sheet') }}</el-button
      >
      <el-popover placement="bottom-start" :width="460" trigger="click">
        <template #reference>
          <el-button size="small">{{ t('materials.view-examples') }}</el-button>
        </template>
        <div class="bom-example">
          <p class="bom-example-title">{{ t('materials.example-bom-lines-click-to-insert') }}</p>
          <button
            type="button"
            v-for="example in ['RC0603FR-0710KL', 'CL10B104KB8NNNC', '10kΩ 0603 ±1% 1/10W', '0603']"
            :key="example"
            class="bom-example-row"
            @click="insertExample(example)"
          >
            <code>{{ example }}</code>
          </button>
        </div>
      </el-popover>
      <el-popover placement="bottom-start" :width="560" trigger="click">
        <template #reference>
          <el-button size="small">{{ t('materials.format-guide') }}</el-button>
        </template>
        <div class="bom-format">
          <p class="bom-format-title">{{ t('materials.upload-file-format') }}</p>
          <p class="bom-format-text">
            {{ t('materials.upload-a-single-xlsx-or-csv-file-with-one-bom') }}
          </p>
          <p class="bom-format-text">
            {{ t('materials.enter-one-part-description-per-line-original-text-row-numbers') }}
          </p>
        </div>
      </el-popover>
      <el-button
        size="small"
        :title="
          t('materials.import-previous-results-for-historical-display-only-no-verified-selection')
        "
        @click="emit('import-selection')"
        >{{ t('materials.import-selection-results') }}</el-button
      >
      <el-button type="primary" :loading="running" :disabled="busy" @click="batchMatch">{{
        t('materials.batch-match')
      }}</el-button>
    </div>

    <div class="bom-input-section">
      <div class="section-header">
        <span class="section-title">{{ t('materials.bom-input') }}</span>
        <el-button
          size="small"
          text
          class="section-toggle"
          @click="inputCollapsed = !inputCollapsed"
        >
          {{ inputCollapsed ? t('materials.expand-input') : t('materials.collapse-input') }}
          <el-icon class="section-toggle-icon">
            <ArrowUp v-if="!inputCollapsed" /><ArrowDown v-else />
          </el-icon>
        </el-button>
      </div>
      <div v-show="!inputCollapsed" class="section-body">
        <div
          class="bom-upload"
          :class="{ 'is-dragging': dragging }"
          role="button"
          :tabindex="importing ? -1 : 0"
          :aria-disabled="importing"
          @click="importFile"
          @keyup.enter="importFile"
          @keydown.space.prevent
          @keyup.space.prevent="importFile"
          @dragenter="enterDrop"
          @dragover="enterDrop"
          @dragleave="leaveDrop"
          @drop.prevent="finishDrop"
        >
          <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
          <div class="el-upload__text"
            >{{ t('materials.drag-a-file-here-or') }}
            <em>{{ t('materials.click-to-upload') }}</em></div
          >
          <div class="el-upload__tip">
            {{ t('materials.import-one-xlsx-or-csv-file-convert-legacy-xls-first') }}
          </div>
        </div>
        <el-input
          v-model="text"
          type="textarea"
          :rows="5"
          :placeholder="t('materials.one-bom-description-per-line-paste-a-column-of-text')"
          :aria-label="t('materials.bom-text-input')"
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
            {{
              t('materials.rows-summary', {
                total: rows.length,
                recognized,
                draft: draftedCount,
                verified: verifiedCount
              })
            }}
          </span>
          <span class="results-hint">
            {{ t('materials.batch-matching-fills-drafts-select-rows-to-apply-verified-catalog') }}
          </span>
        </div>
        <span class="results-actions">
          <el-checkbox v-model="pendingOnly" data-testid="bom-pending-only">{{
            t('materials.pending-only')
          }}</el-checkbox>
          <el-button
            size="small"
            data-testid="bom-next-issue"
            :disabled="!rows.some((row) => row.pending)"
            @click="nextPending"
            >{{ t('materials.next-issue') }}</el-button
          >
          <span class="results-selected">{{
            t('materials.rows-selected', { length: String(selected.length) })
          }}</span>
          <el-button size="small" :disabled="busy || rows.length === 0" @click="toggleAll">{{
            t('materials.select-entire-batch')
          }}</el-button>
          <el-button size="small" :disabled="busy || !selected.length" @click="selected = []">{{
            t('materials.clear-selection')
          }}</el-button>
          <el-button
            type="primary"
            size="small"
            data-testid="bom-apply-verified-selected"
            :title="t('materials.apply-verified-catalog-parts-to-selected-rows')"
            :disabled="busy || !selected.length"
            @click="autoSelected"
            >{{ t('materials.apply-verified', { length: String(selected.length) }) }}</el-button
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
            <el-checkbox
              :model-value="allSelected"
              :aria-label="t('materials.select-all-bom-rows')"
              @change="toggleAll"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedIds.has(row.id)"
              :aria-label="t('materials.select-source-row', { ordinal: String(row.ordinal) })"
              @change="toggleRow(row.id)"
            />
          </template>
        </el-table-column>
        <el-table-column label="#" width="52">
          <template #default="{ row }"
            ><span class="wb-tabular">{{ row.ordinal }}</span></template
          >
        </el-table-column>
        <el-table-column :label="t('materials.category')" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.recognized === true" size="small" type="info">{{
              row.category
            }}</el-tag>
            <el-tag v-else size="small" type="warning">{{ t('materials.unrecognized') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.raw-data')" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">{{ row.raw }}</template>
        </el-table-column>
        <el-table-column :label="t('materials.matched-part-number')" min-width="340">
          <template #default="{ row }">
            <div class="bom-target-cell">
              <el-tooltip
                :content="selectedLabelOf(row)"
                placement="top"
                :show-after="250"
                :disabled="!selectedLabelOf(row)"
              >
                <div class="bom-target-select-wrap wb-tabular">
                  <el-select
                    :model-value="row.selectionIdentity || ''"
                    :disabled="row.placementBlocked || !row.canRun"
                    popper-class="bom-target-popper"
                    filterable
                    allow-create
                    default-first-option
                    clearable
                    size="small"
                    :placeholder="
                      optionsOf(row.id).length
                        ? t('materials.choose-candidate-or-enter-part-number')
                        : t('materials.enter-a-part-number-to-verify')
                    "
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
                        !optionsOf(row.id).some(
                          (option) => option.identity === row.selectionIdentity
                        )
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
                :title="
                  row.selectionTrust === 'catalog-verified'
                    ? t('materials.verified-catalog-part-selected')
                    : t('materials.current-selection-is-an-unverified-draft')
                "
                >{{ t('materials.current-target') }}</el-tag
              >
            </div>
          </template>
        </el-table-column>
        <el-table-column
          :label="t('materials.part-description')"
          min-width="180"
          show-overflow-tooltip
        >
          <template #default="{ row }">{{ row.matchedDescription || '—' }}</template>
        </el-table-column>
        <el-table-column :label="t('materials.status')" min-width="150">
          <template #default="{ row }">
            <span
              :data-bom-issue-id="row.id"
              tabindex="-1"
              class="bom-status wb-trust-badge"
              :data-trust-tone="row.trustTone"
              >{{ row.status }}</span
            >
            <div v-if="row.pendingReason && row.pendingReason !== row.status" class="bom-warning">{{
              row.pendingReason
            }}</div>
            <span v-if="row.candidateCount" class="bom-candidate-count wb-tabular">{{
              t('materials.candidates', { candidateCount: String(row.candidateCount) })
            }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.actions')" width="230" fixed="right">
          <template #default="{ row }">
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun"
              @click="emit('run-row', row.id)"
              >{{ t('materials.re-evaluate') }}</el-button
            >
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun"
              @click="emit('open-candidates', row.id)"
              >{{ t('materials.view-candidates') }}</el-button
            >
            <el-button
              size="small"
              link
              type="primary"
              :disabled="busy || !row.canRun || row.placementBlocked"
              @click="emit('auto-row', row.id)"
              >{{ t('materials.auto-select') }}</el-button
            >
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="pageCount > 1"
        v-model:current-page="page"
        :page-size="pageSize"
        :total="filteredRows.length"
        layout="prev, pager, next, total"
        size="small"
        :aria-label="t('materials.bom-row-paging')"
      />
    </div>
    <el-empty
      v-else
      :description="t('materials.paste-bom-text-or-upload-a-file-to-match')"
      :image-size="70"
    />

    <el-dialog
      :model-value="Boolean(candidateRun)"
      :title="t('materials.bom-row-candidates')"
      width="92%"
      :append-to-body="false"
      @update:model-value="closeCandidateDialog"
    >
      <template v-if="candidateRun">
        <p class="bom-candidate-source">
          {{ t('materials.row-bom-match-panel', { candidateRowId: String(candidateRowId) }) }} ·
          {{ candidatePoolSummary(candidateRun.view) }}
        </p>
        <CandidateResults
          :rows="candidateRun.rows"
          :selectable="!candidatePlacementBlocked"
          :allow-add="!candidatePlacementBlocked"
          @add="!candidatePlacementBlocked && emit('add', $event)"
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
  background: var(--el-bg-color);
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

.bom-upload.is-dragging {
  border-color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
}

.bom-example-row {
  display: block;
  width: 100%;
  text-align: left;
  padding: 8px;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm);
  background: var(--tool-wb-surface);
  color: var(--tool-wb-text-primary);
  cursor: pointer;
}

.bom-example-row:hover,
.bom-example-row:focus-visible {
  background: var(--tool-wb-selected);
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

.bom-warning {
  font-size: 12px;
  color: var(--tool-wb-warning);
  white-space: normal;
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
