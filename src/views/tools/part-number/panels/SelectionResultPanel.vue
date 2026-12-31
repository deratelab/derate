<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { categoryText, selectionColumnText } from '../materialPresentation'
/**
 * 统一选型结果面板（恢复 437062ba SelectionResultPanel 的布局/交互）。
 *
 * 集合唯一 owner 是 WorkbenchSession：本组件只读 `document.rows.filter(row.selection)`，
 * 通过 `businessSelectionOutput` 得到与复制/CSV/XLSX 相同的实际有效列投影。
 * 不持有第二套 Selection 集合，不把移除误做成会话清空。
 */
import { computed, ref, watch } from 'vue'
import { explicitRequirementCounts } from '@/features/materials/part-number/candidate-ranking'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, CopyDocument } from '@element-plus/icons-vue'
import { copyMaterialField } from './materialCopy'
import DisplaySettingsStatus from './DisplaySettingsStatus.vue'
import { dcrWarningText, selectionTone } from './businessCandidateDisplay'
import { comparisonMatchState, inductorDcrWarning } from '@/domain/part-number'
import type { WorkbenchSnapshot } from '@/features/materials/workbench-session'
import {
  businessSelectionOutput,
  isActiveSelectionResult,
  selectionSourceField,
  selectionSourceRaw
} from '@/features/materials/selection-output'
import { partDescription } from '@/features/materials/part-number/part-summary'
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
  expanded?: boolean
  visibleColumns?: SelectionColumnKey[]
}>()
const emit = defineEmits<{
  (e: 'remove', rowId: string): void
  (e: 'confirm', rowId: string): void
  (e: 'clear'): void
  (e: 'copy'): void
  (e: 'toggle-expanded'): void
  (e: 'update:visibleColumns', value: SelectionColumnKey[]): void
  (e: 'export', format: 'csv' | 'xlsx'): void
}>()

const allSelections = computed(() =>
  props.document.rows.filter((row) => isActiveSelectionResult(row.selection))
)
const count = computed(() => allSelections.value.length)
const search = ref('')
const page = ref(1)
const pageSize = ref(50)
type SelectedRow = (typeof allSelections.value)[number]
const designators = (row: SelectedRow) => selectionSourceField(row, 'referenceDesignator')
const quantities = (row: SelectedRow) => selectionSourceField(row, 'quantity')
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return query
    ? allSelections.value.filter((row) =>
        [
          row.selection?.fact.entry.partNumber,
          row.selection?.fact.entry.manufacturer,
          row.selection
            ? partDescription(
                row.selection.fact.entry,
                row.selection.trust === 'history-only' ? 'history-only' : row.selection.fact.source
              )
            : '',
          selectionSourceRaw(row),
          designators(row)
        ].some((value) => typeof value === 'string' && value.toLowerCase().includes(query))
      )
    : allSelections.value
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))
watch(
  [search, pageSize],
  () => {
    page.value = 1
  },
  { flush: 'sync' }
)
watch(
  pageCount,
  (max) => {
    page.value = Math.min(page.value, max)
  },
  { flush: 'sync' }
)
const selections = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)

const hasBomSnapshot = computed(() =>
  allSelections.value.some((row) => typeof row.source.rowNumber === 'number')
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
const configurableDefs = computed(() => SELECTION_COLUMN_DEFS.filter((column) => !column.fixed))
const matrix = computed(() =>
  businessSelectionOutput(
    { ...props.document, settings: { ...props.document.settings, columns: currentColumns.value } },
    new Set(selections.value.map((row) => row.id))
  )
)
function conditionsText(index: number): string {
  const selection = selections.value[index]?.selection
  if (!selection) return t('materials.not-evaluated')
  if (selection.trust === 'history-only')
    return [t('materials.original-record'), cellValue(index, 'score')].filter(Boolean).join(' · ')
  const { met, required } = explicitRequirementCounts(selection)
  return required
    ? t('materials.requirements-count', { met: String(met), required: String(required) })
    : t('materials.not-evaluated')
}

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
        ? t('materials.column-required', { column: String(selectionColumnText(def.key)) })
        : def && !defAvailable(def)
          ? t('materials.column-bom-only', { column: String(selectionColumnText(def.key)) })
          : t('materials.keep-at-least-one-data-column')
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
      t('materials.clear-all-current-selections-verified-selections-stay-in-history-under'),
      t('materials.confirm-clearing'),
      {
        type: 'warning',
        confirmButtonText: t('materials.clear-current-selections'),
        cancelButtonText: t('materials.cancel')
      }
    )
    emit('clear')
  } catch {
    // 用户取消
  }
}

function onExportCommand(command: string | number | object): void {
  if (command === 'csv' || command === 'xlsx') emit('export', command)
}
function selectionWarning(index: number): string {
  const selection = selections.value[index]?.selection
  return selection
    ? dcrWarningText(
        inductorDcrWarning(selection.fact.entry, selection.fact.evidence.invalidDcr === true)
      )
    : ''
}
const warningCount = computed(
  () =>
    allSelections.value.filter(
      (row) =>
        row.selection &&
        inductorDcrWarning(
          row.selection.fact.entry,
          row.selection.fact.evidence.invalidDcr === true
        )
    ).length
)
const hasSelectionWarnings = computed(() => warningCount.value > 0)
const offPageWarnings = computed(
  () =>
    warningCount.value >
    selections.value.filter((_, index) => Boolean(selectionWarning(index))).length
)
function selectionTrustTone(index: number) {
  return selectionTone(selections.value[index]?.selection)
}
function selectionTrustText(index: number): string {
  const selection = selections.value[index]?.selection
  if (!selection) return ''
  const trust =
    selection.trust === 'catalog-verified'
      ? t('materials.selection-trust-verified')
      : selection.trust === 'history-only'
        ? t('materials.selection-trust-history')
        : t('materials.unverified-status')
  return `${t('materials.selection-selected')} · ${trust}`
}
function selectionSourceDisplay(index: number): string {
  const row = selections.value[index]
  const selection = row?.selection
  if (!row || !selection) return cellValue(index, 'source')
  if (selection.trust === 'history-only') return cellValue(index, 'source')
  const source = {
    'catalog-local': t('materials.source-local-catalog'),
    'rule-parsed': t('materials.source-rule-parsed'),
    'rule-generated': t('materials.rule-generated'),
    'manual-unverified': t('materials.manual-entry'),
    'history-only': t('materials.file-import'),
    'bundled-unverified': t('materials.offline-reference')
  }[selection.fact.source]
  const match = {
    'not-evaluated': t('materials.not-evaluated'),
    compatible: t('materials.compatible'),
    reference: t('materials.reference')
  }[comparisonMatchState(selection.comparison)]
  const trust =
    selection.trust === 'catalog-verified'
      ? t('materials.selection-trust-verified')
      : t('materials.unverified-status')
  const entryLabel = {
    parse: t('materials.parse'),
    form: t('materials.spec'),
    text: t('materials.description'),
    smart: 'Smart',
    bom: 'BOM',
    manual: t('materials.manual'),
    import: t('materials.file')
  }[row.entry]
  return t('materials.entry', {
    source: String(source),
    match: String(match),
    value: String(t('materials.selection-selected')),
    trust: String(trust),
    entryLabel: String(entryLabel)
  })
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
        <span>{{ t('materials.selection-results') }}</span>
        <span class="count">{{ count }} {{ t('materials.items') }}</span>
      </div>
      <div class="panel-actions">
        <el-button
          v-if="embedded"
          size="small"
          data-testid="selection-expand"
          :aria-expanded="expanded"
          @click="emit('toggle-expanded')"
        >
          {{ t(expanded ? 'materials.selection-compact' : 'materials.selection-expand') }}
        </el-button>
        <el-popover
          placement="bottom-end"
          :width="220"
          trigger="click"
          data-testid="column-config-popover"
        >
          <template #reference>
            <el-button size="small" :disabled="count === 0" data-testid="column-config-button">{{
              t('materials.visible-columns')
            }}</el-button>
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
              {{ selectionColumnText(def.key) }}
            </el-checkbox>
          </div>
        </el-popover>
        <el-button
          size="small"
          :disabled="count === 0"
          data-testid="column-restore-button"
          @click="onRestoreDefaultColumns"
          >{{ t('materials.restore-defaults') }}</el-button
        >
        <el-dropdown size="small" trigger="click" @command="onExportCommand">
          <el-button
            size="small"
            type="primary"
            :disabled="count === 0"
            data-testid="export-button"
          >
            {{ t('materials.export') }}<el-icon class="export-caret"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="csv">CSV</el-dropdown-item>
              <el-dropdown-item command="xlsx">XLSX</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button
          size="small"
          :disabled="count === 0"
          data-testid="copy-button"
          @click="emit('copy')"
          >{{ t('materials.copy') }}</el-button
        >
        <el-button size="small" :disabled="count === 0" @click="handleClear">{{
          t('materials.clear')
        }}</el-button>
      </div>
    </div>

    <p class="result-hint" data-testid="selection-result-hint">
      {{
        t('materials.selection-results-preserve-original-input-and-source-removing-results-does')
      }}
    </p>

    <p v-if="!isVisible('partNumber') && offPageWarnings" class="selection-warning">{{
      t('materials.selection-warning-count', { count: String(warningCount) })
    }}</p>
    <ul v-if="!isVisible('partNumber') && hasSelectionWarnings" class="selection-warning">
      <template v-for="(row, index) in selections" :key="row.id">
        <li v-if="selectionWarning(index)"
          >{{ row.selection?.fact.entry.partNumber }}: {{ selectionWarning(index) }}</li
        >
      </template>
    </ul>
    <DisplaySettingsStatus />
    <div v-if="count" class="selection-pagination">
      <el-input
        v-model="search"
        clearable
        :placeholder="t('materials.selection-search')"
        data-testid="selection-filter"
      />
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :page-sizes="[20, 50, 100, 200]"
        :total="filtered.length"
        layout="total, sizes, prev, pager, next, jumper"
        data-testid="selection-pagination"
      />
    </div>

    <el-table
      v-if="count > 0"
      :data="selections"
      row-key="id"
      size="small"
      border
      max-height="calc(100vh - 160px)"
      class="result-table"
      data-testid="selection-result-table"
    >
      <el-table-column
        v-if="isVisible('rowNumber')"
        :label="t('materials.row')"
        width="64"
        fixed="left"
      >
        <template #default="{ $index }"
          ><span class="wb-tabular">{{ cellValue($index, 'rowNumber') }}</span></template
        >
      </el-table-column>
      <el-table-column v-if="isVisible('category')" :label="t('materials.category')" width="72">
        <template #default="{ $index }">{{
          selections[$index]?.selection?.trust === 'history-only'
            ? cellValue($index, 'category')
            : categoryText(
                selections[$index]?.selection?.fact.entry.category ?? cellValue($index, 'category')
              )
        }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('partNumber')"
        :label="t('materials.part-number')"
        min-width="180"
      >
        <template #default="{ $index }">
          <span v-if="cellValue($index, 'partNumber')" class="pn-copy">
            <span class="cell-text wb-tabular">{{ cellValue($index, 'partNumber') }}</span>

            <el-button
              link
              size="small"
              class="pn-copy-btn"
              :data-testid="`pn-copy-${$index}`"
              :aria-label="
                t('materials.copy-part-number-selection-result-panel', {
                  value: String(cellValue($index, 'partNumber'))
                })
              "
              :title="t('materials.copy-full-part-number')"
              @click.stop="
                copyMaterialField(cellValue($index, 'partNumber'), 'materials.part-number')
              "
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
          <span v-else class="cell-empty">—</span>
          <small
            v-if="cellValue($index, 'partNumber')"
            class="selection-trust wb-trust-badge"
            :data-trust-tone="selectionTrustTone($index)"
            >{{ selectionTrustText($index) }}</small
          >
          <small v-if="designators(selections[$index])" class="selection-designators">{{
            designators(selections[$index])
          }}</small>
          <small
            v-if="!isVisible('qty') && quantities(selections[$index])"
            class="selection-designators"
            >{{ t('materials.quantity') }}: {{ quantities(selections[$index]) }}</small
          >
          <p v-if="selectionWarning($index)" class="selection-warning">{{
            selectionWarning($index)
          }}</p>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('partDescription')"
        :label="t('materials.part-description')"
        min-width="200"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span class="cell-text" :data-testid="`part-description-${$index}`">{{
            cellValue($index, 'partDescription') || t('materials.description-unavailable')
          }}</span>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('raw')"
        :label="t('materials.original-description')"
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
              :aria-label="
                t('materials.copy-original-description', {
                  value: String(cellValue($index, 'raw'))
                })
              "
              :title="t('materials.copy-full-original-description')"
              @click.stop="
                copyMaterialField(cellValue($index, 'raw'), 'materials.original-description')
              "
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('score')"
        :label="t('materials.explicit-requirements-met')"
        width="120"
      >
        <template #default="{ $index }">
          <div class="score-cell">
            <span class="score-text wb-tabular">{{ conditionsText($index) }}</span>
            <el-tag
              v-if="!isVisible('recommended') && selectionRecommended($index)"
              size="small"
              type="success"
              >{{ t('materials.recommended') }}</el-tag
            >
            <el-tag
              v-else-if="!isVisible('recommended') && selectionPrefExcluded($index)"
              size="small"
              type="info"
              :title="t('materials.excluded-from-automatic-recommendation-local-preferences')"
              >{{ t('materials.excluded-by-preference') }}</el-tag
            >
            <el-tag v-else-if="isHistory($index)" size="small" type="info">{{
              t('materials.original-record')
            }}</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('manufacturer')"
        :label="t('materials.manufacturer')"
        min-width="96"
        show-overflow-tooltip
      >
        <template #default="{ $index }">{{ cellValue($index, 'manufacturer') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('spec')"
        :label="t('materials.structured-specifications')"
        min-width="160"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span class="spec-text">{{ cellValue($index, 'spec') }}</span>
        </template>
      </el-table-column>
      <el-table-column v-if="isVisible('qty')" :label="t('materials.quantity')" width="80">
        <template #default="{ $index }"
          ><span class="wb-tabular">{{ cellValue($index, 'qty') }}</span></template
        >
      </el-table-column>
      <el-table-column
        v-if="isVisible('recommended')"
        :label="t('materials.recommended')"
        width="80"
      >
        <template #default="{ $index }">
          <el-tag v-if="selectionRecommended($index)" size="small" type="success">{{
            t('materials.recommended')
          }}</el-tag>
          <el-tag
            v-else-if="selectionPrefExcluded($index)"
            size="small"
            type="info"
            :title="t('materials.excluded-from-automatic-recommendation-local-preferences')"
            >{{ t('materials.excluded-by-preference') }}</el-tag
          >
          <span v-else class="cell-empty">—</span>
        </template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('source')"
        :label="t('materials.source')"
        min-width="140"
        show-overflow-tooltip
      >
        <template #default="{ $index }">{{ selectionSourceDisplay($index) }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('remark')"
        :label="t('materials.notes')"
        min-width="140"
        show-overflow-tooltip
      >
        <template #default="{ $index }">{{ cellValue($index, 'remark') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('bomSourceRow') && hasBomSnapshot"
        :label="t('materials.source-row')"
        min-width="110"
      >
        <template #default="{ $index }">{{ cellValue($index, 'bomSourceRow') }}</template>
      </el-table-column>
      <el-table-column
        v-if="isVisible('actions')"
        :label="t('materials.actions')"
        width="132"
        fixed="right"
      >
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
            >{{ t('materials.confirm') }}</el-button
          >
          <el-button
            size="small"
            type="danger"
            link
            :title="
              selections[$index]?.selection?.trust === 'catalog-verified'
                ? t(
                    'materials.verified-selections-stay-in-history-under-the-existing-policy-evidence'
                  )
                : undefined
            "
            @click="emit('remove', selections[$index].id)"
            >{{ t('materials.remove') }}</el-button
          >
        </template>
      </el-table-column>
    </el-table>

    <el-empty v-else :description="t('materials.no-selection-results')">
      <p class="empty-tip">{{
        t('materials.add-results-from-part-number-parsing-specification-matching-or-bom')
      }}</p>
    </el-empty>
  </div>
</template>

<style scoped>
.result-panel {
  padding: var(--tool-card-padding);
  margin-top: 20px;
  background: var(--el-bg-color);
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
  background: var(--el-bg-color);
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

.selection-warning {
  margin: 4px 0;
  font-size: 12px;
  color: var(--tool-wb-warning);
  white-space: normal;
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

.selection-pagination {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-block: 8px;
}

.selection-pagination .el-input {
  max-width: 320px;
}

.selection-designators {
  display: block;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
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

.pn-copy .cell-text {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: normal;
}

.selection-trust {
  margin-top: 3px;
}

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
