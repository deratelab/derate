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
import { computed } from 'vue'
import { mayAuthorizeLocalCatalog } from '@/features/catalog-records/local-catalog-projection'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, CopyDocument } from '@element-plus/icons-vue'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import DisplaySettingsStatus from './DisplaySettingsStatus.vue'
import { dcrWarningText, selectionTone } from './businessCandidateDisplay'
import { comparisonMatchState, inductorDcrWarning } from '@/domain/part-number'
import type { WorkbenchSnapshot } from '@/features/materials/workbench-session'
import { businessSelectionOutput } from '@/features/materials/selection-output'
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
  props.document.rows.some((row) => row.selection && typeof row.source.rowNumber === 'number')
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

async function copyCellText(text: string, label: string): Promise<void> {
  if (!text) return
  const outcome = await writeTextToClipboard(text)
  if (outcome.ok) {
    ElMessage.success(t('materials.copied-selection-field', { label: String(label) }))
    return
  }
  ElMessage.error(t('materials.copy-failed-retry-or-copy-manually'))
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
const hasSelectionWarnings = computed(() =>
  selections.value.some((_, index) => Boolean(selectionWarning(index)))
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

    <ul v-if="!isVisible('partNumber') && hasSelectionWarnings" class="selection-warning">
      <template v-for="(row, index) in selections" :key="row.id">
        <li v-if="selectionWarning(index)"
          >{{ row.selection?.fact.entry.partNumber }}: {{ selectionWarning(index) }}</li
        >
      </template>
    </ul>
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
        :label="t('materials.row')"
        width="64"
        fixed="left"
      >
        <template #default="{ $index }"
          ><span class="wb-tabular">{{ $index + 1 }}</span></template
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
        min-width="150"
        show-overflow-tooltip
      >
        <template #default="{ $index }">
          <span v-if="cellValue($index, 'partNumber')" class="pn-copy">
            <span class="cell-text wb-tabular">{{ cellValue($index, 'partNumber') }}</span>
            <small
              class="selection-trust wb-trust-badge"
              :data-trust-tone="selectionTrustTone($index)"
              >{{ selectionTrustText($index) }}</small
            >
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
                copyCellText(cellValue($index, 'partNumber'), t('materials.part-number'))
              "
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
          <span v-else class="cell-empty">—</span>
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
            cellValue($index, 'partDescription')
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
                copyCellText(cellValue($index, 'raw'), t('materials.original-description'))
              "
            >
              <el-icon class="pn-copy-icon" aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </span>
        </template>
      </el-table-column>
      <el-table-column v-if="isVisible('score')" :label="t('materials.match-score')" width="120">
        <template #default="{ $index }">
          <div class="score-cell">
            <span class="score-text wb-tabular">{{
              cellValue($index, 'score') || t('materials.not-evaluated')
            }}</span>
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
