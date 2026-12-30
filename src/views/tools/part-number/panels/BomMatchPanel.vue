<script setup lang="ts">
import MaterialErrorDiagnostic from './MaterialErrorDiagnostic.vue'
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
import { ArrowDown, ArrowUp, Close, MoreFilled, UploadFilled } from '@element-plus/icons-vue'
import { copyMaterialField } from './materialCopy'
import type { RuleCategory as PartCategory } from '@/domain/part-number'
import CandidateResults from './CandidateResults.vue'
import CandidatePoolPaging from './CandidatePoolPaging.vue'
import type { BusinessCandidateRow } from './businessCandidateDisplay'
import {
  candidatePoolSummary,
  canSelectBomRow,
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
    detailOpen?: boolean
    candidateOptions?: (rowId: string) => readonly BomCandidateOption[]
    active?: boolean
    edaReviewAvailable?: boolean
    busy?: boolean
    importing?: boolean
    running?: boolean
    error?: string
    errorDiagnostic?: boolean
    notice?: string
  }>(),
  {
    draft: () => ({ typeMode: 'auto', text: '', inputCollapsed: false, selected: [] }),
    candidateRowId: '',
    candidateOptions: () => [],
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
  (e: 'open-options', id: string): void
  (e: 'batch-match', text: string, category: PartCategory | null): void
  (e: 'export-eda-review'): void
  (e: 'import-mapped', category: PartCategory | null): void
  (e: 'import-file', category: PartCategory | null): void
  (e: 'import-selection'): void
  (e: 'run-row', id: string): void
  (e: 'auto-row', id: string): void
  (e: 'auto-selected', ids: string[]): void
  (e: 'manual-apply', id: string, partNumber: string): void
  (e: 'clear-target', id: string): void
  (e: 'apply-candidate', id: string, identity: string): void
  (e: 'open-candidates', id: string): void
  (e: 'add', row: BusinessCandidateRow): void
  (e: 'detail', row: BusinessCandidateRow): void
  (e: 'toggle', row: BusinessCandidateRow): void
  (e: 'next-page' | 'previous-page'): void
  (e: 'close-candidates'): void
  (e: 'close-detail'): void
}>()

const { typeMode, text, inputCollapsed, selected } = toRefs(props.draft)

const category = computed<PartCategory | null>(() =>
  typeMode.value === 'resistor' || typeMode.value === 'mlcc' || typeMode.value === 'inductor'
    ? typeMode.value
    : null
)
const pageSize = 100
const page = ref(1)
const filter = ref<'all' | 'pending' | 'abnormal'>('all')
const filterCounts = computed(() => ({
  all: props.rows.length,
  pending: props.rows.filter((row) => row.pending).length,
  abnormal: props.rows.filter((row) => row.abnormal).length
}))
const filters = computed(
  () =>
    [
      {
        value: 'all',
        title: t('materials.bom-filter-all', { count: String(filterCounts.value.all) }),
        testId: 'bom-filter-all'
      },
      {
        value: 'pending',
        title: t('materials.bom-filter-pending', { count: String(filterCounts.value.pending) }),
        testId: 'bom-pending-only'
      },
      {
        value: 'abnormal',
        title: t('materials.bom-filter-abnormal', { count: String(filterCounts.value.abnormal) }),
        testId: 'bom-filter-abnormal'
      }
    ] as const
)
const filteredRows = computed(() =>
  filter.value === 'all'
    ? props.rows
    : props.rows.filter((row) => row[filter.value === 'pending' ? 'pending' : 'abnormal'])
)
const pageCount = computed(() => Math.max(1, Math.ceil(filteredRows.value.length / pageSize)))
watch(filter, () => {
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
  const next = rows.findIndex((row, index) => index > current && (row.pending || row.abnormal))
  const index = next < 0 ? rows.findIndex((row) => row.pending || row.abnormal) : next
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
const visibleIds = computed(() => (props.active ? visibleRows.value.map((row) => row.id) : []))
watch(
  visibleIds,
  (ids, previous) => {
    if (
      !previous ||
      ids.length !== previous.length ||
      ids.some((id, index) => id !== previous[index])
    )
      emit('visible-rows', ids)
  },
  { immediate: true }
)
const selectedIds = computed(() => new Set(selected.value))
const hasMatchedRows = computed(() => props.rows.some((row) => row.hasRun || row.hasSelection))
const inputEmphasis = computed(
  () => !selected.value.length && (!hasMatchedRows.value || !inputCollapsed.value)
)
const hasIssue = computed(() => filteredRows.value.some((row) => row.pending || row.abnormal))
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
const selectableRows = computed(() => props.rows.filter(canSelectBomRow))
const selectableIds = computed(() => new Set(selectableRows.value.map((row) => row.id)))
const filteredSelectable = computed(() => filteredRows.value.filter(canSelectBomRow))
const visibleSelectable = computed(() => visibleRows.value.filter(canSelectBomRow))
const filteredSelectableIds = computed(() => new Set(filteredSelectable.value.map((row) => row.id)))
const outsideFilter = computed(
  () => selected.value.filter((id) => !filteredSelectableIds.value.has(id)).length
)
const selectedOnPage = computed(
  () => visibleSelectable.value.filter((row) => selectedIds.value.has(row.id)).length
)
const allSelected = computed(
  () =>
    visibleSelectable.value.length > 0 && selectedOnPage.value === visibleSelectable.value.length
)
const partiallySelected = computed(() => selectedOnPage.value > 0 && !allSelected.value)
watch(
  selectableIds,
  (ids) => {
    const next = selected.value.filter((id) => ids.has(id))
    if (next.length !== selected.value.length) selected.value = next
  },
  { immediate: true }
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
function workspaceAction(command: string): void {
  if (command === 'mapped' && !props.busy) emit('import-mapped', category.value)
  else if (command === 'history') emit('import-selection')
  else if (command === 'review' && !props.busy && props.edaReviewAvailable)
    emit('export-eda-review')
}
function toggleRow(id: string): void {
  if (props.busy || !selectableIds.value.has(id)) return
  selected.value = selectedIds.value.has(id)
    ? selected.value.filter((item) => item !== id)
    : [...selected.value, id]
}
function togglePage(): void {
  if (props.busy) return
  const ids = new Set(visibleSelectable.value.map((row) => row.id))
  selected.value = allSelected.value
    ? selected.value.filter((id) => !ids.has(id))
    : [...new Set([...selected.value, ...ids])]
}
function selectFiltered(): void {
  if (props.busy) return
  selected.value = [...new Set([...selected.value, ...filteredSelectableIds.value])]
}
function autoSelected(): void {
  if (props.busy) return
  const ids = selected.value.filter((id) => selectableIds.value.has(id))
  if (ids.length) emit('auto-selected', ids)
}
function clearTarget(row: BomRowView): void {
  if (!props.busy && canSelectBomRow(row) && row.hasSelection) emit('clear-target', row.id)
}
let candidateTrigger: HTMLElement | null = null
let detailTrigger: HTMLElement | null = null
let rowTextTrigger: HTMLElement | null = null
const detailClose = ref<HTMLButtonElement>()
const rowTextId = ref('')
const rowText = computed(() => props.rows.find((row) => row.id === rowTextId.value))
function restoreFocus(target: HTMLElement | null): void {
  if (target?.isConnected && !(target as HTMLButtonElement).disabled) target.focus()
  else panel.value?.querySelector<HTMLElement>('[data-testid=bom-filter-all] input')?.focus()
}
function openCandidates(row: BomRowView, event: MouseEvent): void {
  candidateTrigger = event.currentTarget as HTMLElement
  emit('open-candidates', row.id)
}
function closeCandidateDialog(value: boolean): void {
  if (!value) emit('close-candidates')
}
function restoreCandidateFocus(): void {
  restoreFocus(candidateTrigger)
  candidateTrigger = null
}
async function showCandidateDetail(row: BusinessCandidateRow): Promise<void> {
  detailTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  emit('detail', row)
  await nextTick()
  detailClose.value?.focus()
}
async function hideCandidateDetail(): Promise<void> {
  emit('close-detail')
  await nextTick()
  restoreFocus(detailTrigger)
  detailTrigger = null
}
function rowAction(command: string, row: BomRowView): void {
  if (command === 'rerun') {
    if (!props.busy && canSelectBomRow(row)) emit('run-row', row.id)
  } else if (command === 'text') {
    rowTextTrigger =
      Array.from(panel.value?.querySelectorAll<HTMLElement>('[data-bom-menu-id]') ?? []).find(
        (element) => element.getAttribute('data-bom-menu-id') === row.id
      ) ?? null
    rowTextId.value = row.id
  }
}
function restoreRowTextFocus(): void {
  restoreFocus(rowTextTrigger)
  rowTextTrigger = null
}
function optionsOf(row: BomRowView): readonly BomCandidateOption[] {
  const options = props.candidateOptions(row.id)
  // The displayed current target needs its fallback even outside the first
  // candidate page; reserve one of the eight choices rather than growing it.
  return row.selectionIdentity &&
    !options.some((option) => option.identity === row.selectionIdentity)
    ? options.slice(0, 7)
    : options
}
function selectionTrustText(row: BomRowView): string {
  return row.selectionTrust === 'catalog-verified'
    ? t('materials.bom-status-verified')
    : row.selectionTrust === 'history-only'
      ? t('materials.source-history-record')
      : t('materials.bom-status-draft')
}
const candidatePlacementBlocked = computed(() =>
  props.rows.some((row) => row.id === props.candidateRowId && row.placementBlocked)
)
type CandidateTarget = { identity: string }
function onTargetChange(row: BomRowView, value: string | CandidateTarget): void {
  if (!value || props.busy || !canSelectBomRow(row)) return
  // Element Plus allow-create emits typed strings. Real options (including
  // the selected fallback) are objects keyed by stable candidate identity.
  // A stale object is never reinterpreted as a manually entered MPN.
  if (typeof value === 'string') {
    if (value.trim()) emit('manual-apply', row.id, value)
    return
  }
  if (value.identity === row.selectionIdentity) return
  if (optionsOf(row).some((option) => option.identity === value.identity))
    emit('apply-candidate', row.id, value.identity)
}
function onOptionsVisible(row: BomRowView, open: boolean): void {
  if (open && !props.busy && canSelectBomRow(row)) emit('open-options', row.id)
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
      <el-dropdown trigger="click" :persistent="false" @command="workspaceAction">
        <el-button
          size="small"
          data-testid="bom-workspace-actions"
          :aria-label="t('materials.bom-workspace-actions')"
        >
          {{ t('materials.bom-workspace-actions') }}
          <el-icon class="section-toggle-icon"><ArrowDown /></el-icon>
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="mapped" :disabled="busy">{{
              t('materials.custom-import')
            }}</el-dropdown-item>
            <el-dropdown-item
              command="history"
              :title="
                t(
                  'materials.import-previous-results-for-historical-display-only-no-verified-selection'
                )
              "
              >{{ t('materials.import-selection-results') }}</el-dropdown-item
            >
            <el-dropdown-item v-if="edaReviewAvailable" command="review" :disabled="busy">{{
              t('materials.export-review-sheet')
            }}</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <el-popover placement="bottom-start" :width="460" trigger="click">
        <template #reference>
          <el-button size="small">{{ t('materials.bom-help') }}</el-button>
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
        data-testid="bom-batch-match"
        :type="inputEmphasis ? 'primary' : 'default'"
        :loading="running"
        :disabled="busy"
        @click="batchMatch"
        >{{ t('materials.batch-match') }}</el-button
      >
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
      <div
        v-show="!inputCollapsed"
        class="section-body bom-upload"
        :class="{ 'is-dragging': dragging }"
        @dragenter="enterDrop"
        @dragover="enterDrop"
        @dragleave="leaveDrop"
        @drop.prevent="finishDrop"
      >
        <div class="bom-upload-header">
          <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
          <span>{{ t('materials.bom-drop-or-paste') }}</span>
          <el-button
            data-testid="bom-select-file"
            size="small"
            :disabled="importing"
            :aria-disabled="importing"
            :tabindex="importing ? -1 : 0"
            @click="importFile"
            >{{ t('materials.bom-select-file') }}</el-button
          >
          <span class="el-upload__tip">{{
            t('materials.import-one-xlsx-or-csv-file-convert-legacy-xls-first')
          }}</span>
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
    <MaterialErrorDiagnostic context="bom" v-if="error && errorDiagnostic" />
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
        <div class="results-actions">
          <fieldset class="bom-filters" :aria-label="t('materials.bom-filter')">
            <label v-for="item in filters" :key="item.value" :data-testid="item.testId">
              <input v-model="filter" type="radio" :value="item.value" name="bom-row-filter" />
              <span>{{ item.title }}</span>
            </label>
          </fieldset>
          <span class="results-hint" data-testid="bom-filter-overlap">{{
            t('materials.bom-filter-overlap')
          }}</span>
          <el-button
            size="small"
            data-testid="bom-next-issue"
            :type="!inputEmphasis && !selected.length && hasIssue ? 'primary' : 'default'"
            :disabled="!hasIssue"
            @click="nextPending"
            >{{ t('materials.next-issue') }}</el-button
          >
        </div>
        <div
          class="results-selection-actions"
          :class="{ 'has-selection': selected.length > 0 }"
          data-testid="bom-selection-actions"
        >
          <span class="results-selected"
            >{{ t('materials.rows-selected', { length: String(selected.length) }) }} ·
            {{
              t('materials.rows-selected-outside-filter', { length: String(outsideFilter) })
            }}</span
          >
          <el-button
            size="small"
            :disabled="busy || !filteredSelectable.length"
            @click="selectFiltered"
            >{{
              t('materials.select-entire-batch', { count: String(filteredSelectable.length) })
            }}</el-button
          >
          <el-button size="small" :disabled="busy || !selected.length" @click="selected = []">{{
            t('materials.clear-selection')
          }}</el-button>
          <el-button
            :type="selected.length ? 'primary' : 'default'"
            size="small"
            data-testid="bom-apply-verified-selected"
            :title="t('materials.apply-verified-catalog-parts-to-selected-rows')"
            :disabled="busy || !selected.length"
            @click="autoSelected"
            >{{ t('materials.apply-verified', { length: String(selected.length) }) }}</el-button
          >
        </div>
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
        <el-table-column width="38" align="center">
          <template #header>
            <el-checkbox
              :model-value="allSelected"
              :indeterminate="partiallySelected"
              :disabled="busy || !visibleSelectable.length"
              :aria-label="t('materials.select-all-bom-rows')"
              @change="togglePage"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedIds.has(row.id)"
              :disabled="busy || !canSelectBomRow(row)"
              :aria-label="t('materials.select-source-row', { ordinal: String(row.ordinal) })"
              @change="toggleRow(row.id)"
            />
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.reference-designator')" min-width="76">
          <template #default="{ row }">
            <div class="bom-primary" :title="row.designator">{{ row.designator || '—' }}</div>
            <small class="wb-tabular bom-secondary">#{{ row.ordinal }}</small>
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.raw-data')" min-width="146">
          <template #default="{ row }">
            <div class="bom-raw-preview" :title="row.raw">{{ row.raw }}</div>
            <small class="bom-secondary">{{ row.category }}</small>
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.matched-part-number')" min-width="208">
          <template #default="{ row }">
            <div class="bom-target-cell">
              <div class="bom-target-select-wrap wb-tabular">
                <el-select
                  :model-value="row.selectionIdentity ? { identity: row.selectionIdentity } : ''"
                  value-key="identity"
                  :disabled="busy || !canSelectBomRow(row)"
                  popper-class="bom-target-popper"
                  filterable
                  allow-create
                  default-first-option
                  size="small"
                  :placeholder="
                    optionsOf(row).length
                      ? t('materials.choose-candidate-or-enter-part-number')
                      : t('materials.enter-a-part-number-to-verify')
                  "
                  @change="(value: string | CandidateTarget) => onTargetChange(row, value)"
                  @visible-change="(open: boolean) => onOptionsVisible(row, open)"
                >
                  <template #label="{ label }">
                    <span class="bom-selected-label">{{ row.matchedPartNumber || label }}</span>
                  </template>
                  <el-option
                    v-for="option in optionsOf(row)"
                    :key="option.identity"
                    :label="option.label"
                    :value="{ identity: option.identity }"
                  >
                    <span class="bom-option-label" :title="option.label">{{ option.label }}</span>
                  </el-option>
                  <el-option
                    v-if="
                      row.selectionIdentity &&
                      !optionsOf(row).some((option) => option.identity === row.selectionIdentity)
                    "
                    :label="row.matchedPartNumber"
                    :value="{ identity: row.selectionIdentity }"
                  />
                </el-select>
              </div>
              <el-button
                v-if="row.hasSelection"
                :data-testid="'bom-clear-target-' + row.id"
                :disabled="busy || !canSelectBomRow(row)"
                size="small"
                text
                :icon="Close"
                :title="t('materials.clear-bom-target')"
                :aria-label="t('materials.clear-bom-target')"
                @click="clearTarget(row)"
              />
            </div>
            <small
              v-if="row.hasSelection && row.status !== selectionTrustText(row)"
              class="bom-secondary"
              >{{ selectionTrustText(row) }}</small
            >
            <div
              v-if="row.hasSelection"
              class="bom-secondary bom-description"
              :title="row.matchedDescription"
              >{{ row.matchedDescription || t('materials.description-unavailable') }}</div
            >
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.status')" min-width="155">
          <template #default="{ row }">
            <span
              :data-bom-issue-id="row.id"
              tabindex="-1"
              @focus="focusedIssue = row.id"
              class="bom-status wb-trust-badge"
              :data-trust-tone="row.trustTone"
              :data-bom-abnormal="row.abnormal"
              >{{ row.status }}</span
            >
            <div v-if="row.pendingReason && row.pendingReason !== row.status" class="bom-warning">{{
              row.pendingReason
            }}</div>
            <div v-if="row.warning && row.warning !== row.pendingReason" class="bom-warning">{{
              row.warning
            }}</div>
            <span v-if="row.candidateCount" class="bom-candidate-count wb-tabular">{{
              t('materials.candidates', { candidateCount: String(row.candidateCount) })
            }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('materials.actions')" width="150">
          <template #default="{ row }">
            <div class="bom-row-actions">
              <el-button
                size="small"
                link
                type="primary"
                :disabled="busy || !canSelectBomRow(row)"
                @click="openCandidates(row, $event)"
                >{{ t('materials.view-candidates') }}</el-button
              >
              <el-button
                size="small"
                link
                type="primary"
                :disabled="busy || !canSelectBomRow(row)"
                @click="emit('auto-row', row.id)"
                >{{ t('materials.auto-select') }}</el-button
              >
              <el-dropdown
                trigger="click"
                :persistent="false"
                @command="(command: string) => rowAction(command, row)"
              >
                <el-button
                  size="small"
                  text
                  :icon="MoreFilled"
                  :data-bom-menu-id="row.id"
                  :aria-label="t('materials.bom-row-actions')"
                  :title="t('materials.bom-row-actions')"
                />
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="rerun" :disabled="busy || !canSelectBomRow(row)">{{
                      t('materials.re-evaluate')
                    }}</el-dropdown-item>
                    <el-dropdown-item command="text">{{
                      t('materials.bom-view-full-row')
                    }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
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
      @closed="restoreCandidateFocus"
    >
      <template v-if="candidateRun">
        <p class="bom-candidate-source">
          {{ t('materials.row-bom-match-panel', { candidateRowId: String(candidateRowId) }) }} ·
          {{ candidatePoolSummary(candidateRun.view) }}
        </p>
        <div class="bom-candidate-layout" :class="{ 'has-detail': detailOpen }">
          <div class="bom-candidate-list" v-show="!detailOpen">
            <CandidateResults
              :rows="candidateRun.rows"
              :selectable="!candidatePlacementBlocked && !busy"
              :allow-add="!candidatePlacementBlocked && !busy"
              @add="!busy && !candidatePlacementBlocked && emit('add', $event)"
              @detail="showCandidateDetail"
              @toggle="!busy && emit('toggle', $event)"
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
          </div>
          <section
            v-if="detailOpen"
            class="bom-candidate-detail"
            data-testid="details-aside"
            :aria-label="t('materials.candidate-details')"
          >
            <div class="bom-detail-heading">
              <h3>{{ t('materials.candidate-details') }}</h3>
              <button
                ref="detailClose"
                type="button"
                class="bom-detail-close"
                :aria-label="t('materials.close-details')"
                @click="hideCandidateDetail"
                >{{ t('materials.close') }}</button
              >
            </div>
            <slot name="candidate-detail"></slot>
          </section>
        </div>
      </template>
    </el-dialog>
    <el-dialog
      :model-value="Boolean(rowText)"
      :title="t('materials.bom-view-full-row')"
      width="min(680px, 92%)"
      @update:model-value="
        (open: boolean) => {
          if (!open) rowTextId = ''
        }
      "
      @closed="restoreRowTextFocus"
    >
      <template v-if="rowText">
        <p>#{{ rowText.ordinal }}</p>
        <template v-if="rowText.designator">
          <div class="bom-detail-heading">
            <strong>{{ t('materials.reference-designator') }}</strong>
            <el-button
              size="small"
              data-testid="bom-copy-designator"
              :aria-label="t('materials.copy-full-reference-designator')"
              @click="copyMaterialField(rowText.designator, 'materials.reference-designator')"
              >{{ t('materials.copy') }}</el-button
            >
          </div>
          <pre class="bom-full-text" tabindex="0" data-testid="bom-full-designator">{{
            rowText.designator
          }}</pre>
        </template>
        <div class="bom-detail-heading">
          <strong>{{ t('materials.raw-data') }}</strong>
          <el-button
            size="small"
            data-testid="bom-copy-raw"
            :aria-label="t('materials.copy-full-original-description')"
            @click="copyMaterialField(rowText.raw, 'materials.raw-data')"
            >{{ t('materials.copy') }}</el-button
          >
        </div>
        <pre class="bom-full-text" tabindex="0" data-testid="bom-full-raw">{{ rowText.raw }}</pre>
        <div class="bom-detail-heading">
          <strong>{{ t('materials.matched-part-number') }}</strong>
          <el-button
            size="small"
            data-testid="bom-copy-mpn"
            :aria-label="t('materials.copy-full-part-number')"
            :disabled="!rowText.matchedPartNumber"
            @click="copyMaterialField(rowText.matchedPartNumber, 'materials.part-number')"
            >{{ t('materials.copy') }}</el-button
          >
        </div>
        <pre class="bom-full-text" tabindex="0" data-testid="bom-full-mpn">{{
          rowText.matchedPartNumber
        }}</pre>
        <p>{{ [rowText.category, rowText.matchedDescription].filter(Boolean).join(' · ') }}</p>
        <p>{{ rowText.status }}</p>
        <ul v-if="rowText.reviewReasons?.length" data-testid="bom-full-review-reasons">
          <li v-for="(reason, index) in rowText.reviewReasons" :key="index">{{ reason }}</li>
        </ul>
        <p
          v-else-if="
            rowText.pendingReason &&
            rowText.pendingReason !== rowText.status &&
            rowText.pendingReason !== rowText.warning
          "
          >{{ rowText.pendingReason }}</p
        >
        <p v-if="rowText.warning" class="bom-warning">{{ rowText.warning }}</p>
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
  font-size: 20px;
  color: var(--el-text-color-placeholder);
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
  container-type: inline-size;
  min-width: 0;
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
  flex: 1 1 100%;
}

.results-count {
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.results-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.results-actions,
.results-selection-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.results-actions {
  flex: 1 1 auto;
}

.results-selection-actions {
  border: 1px solid transparent;
  border-radius: var(--tool-radius-control);
  padding: 4px 6px;
}

.results-selection-actions.has-selection {
  border-color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
}

.results-selection-actions.has-selection .results-selected {
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.results-actions :deep(.el-button + .el-button),
.results-selection-actions :deep(.el-button + .el-button) {
  margin-left: 0;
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
  min-width: 0;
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

.bom-selected-label {
  overflow-wrap: anywhere;
  white-space: normal;
}

.bom-target-select-wrap
  :deep(
    .el-select__selection:has(.el-select__placeholder:not(.is-transparent) .bom-selected-label)
      .el-select__input-wrapper
  ) {
  position: absolute;
  inset: 0;
}

.bom-target-select-wrap
  :deep(.el-select__placeholder:has(.bom-selected-label):not(.is-transparent)) {
  position: static;
  overflow: visible;
  white-space: normal;
  transform: none;
}

.bom-status {
  display: inline-block;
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

.bom-upload-header,
.bom-detail-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.bom-detail-heading {
  justify-content: space-between;
}

.bom-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 0;
  padding: 0;
  border: 0;
}

.bom-filters label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--el-text-color-primary);
}

.bom-filters input {
  accent-color: var(--tool-wb-accent);
}

.bom-filters input:focus-visible,
.bom-detail-close:focus-visible {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: 2px;
}

.bom-primary,
.bom-raw-preview,
.bom-description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bom-secondary {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.bom-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
}

.bom-row-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.bom-target-cell :deep(.el-button) {
  margin-left: 0;
  padding: 4px;
}

.bom-full-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 12rem;
  overflow: auto;
  background: var(--tool-wb-surface);
  margin: 4px 0 12px;
  padding: 8px;
}

.bom-detail-close {
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  color: var(--tool-wb-text-primary);
  padding: 4px 10px;
  border-radius: var(--tool-radius-sm);
  cursor: pointer;
}
</style>
