<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/composables/useLocale'
import { categoryText } from './materialPresentation'
import SmartSelectionPanel from './panels/SmartSelectionPanel.vue'
import CategorySelectionPanel from './panels/CategorySelectionPanel.vue'
import BomMatchPanel from './panels/BomMatchPanel.vue'
import BomImportDialog from './BomImportDialog.vue'
import CandidateDetails from './panels/CandidateDetails.vue'
import SelectionResultPanel from './panels/SelectionResultPanel.vue'
import DisplaySettingsStatus from './panels/DisplaySettingsStatus.vue'
import FeedbackDialog from '@/features/settings/FeedbackDialog.vue'
import { canonicalManufacturerName } from '@/domain/part-number'
import { buildEntrySummary } from '@/features/materials/part-number/part-summary'
import { usePartSelectionWorkspace } from './usePartSelectionWorkspace'
defineOptions({ name: 'PartSelectionTool' })
const {
  feedbackVisible,
  feedbackTitle,
  feedbackContext,
  feedbackInitialDescription,
  srStatus,
  openMissingSpecFeedback,
  document,
  notice,
  visitedPages,
  smartMode,
  forms,
  categoryDrafts,
  bomDraft,
  bomCandidateRun,
  bomCandidateRowId,
  bomError,
  bomNotice,
  busy,
  pageOpaque,
  toggleCandidate,
  pageRun,
  pageGroupRun,
  pageCategory,
  addCheckedRun,
  addOne,
  resultDrawerVisible,
  resultColumnKeys,
  selectionCount,
  updateColumns,
  confirmSelection,
  removeSelection,
  clearSelections,
  exportSelection,
  copySelection,
  activeSmartDraft,
  activeSmartRecentQueries,
  clearSmartRecent,
  resetCategoryForm,
  applyCategorySpecExample,
  runCategorySpecRecent,
  enterCategory,
  submitCategoryForm,
  submitActiveSmart,
  bomRows,
  bomOptionsView,
  setVisibleBomRows,
  openBomOptions,
  bomImportDialogs,
  importing,
  hasEdaRows,
  exportEdaReview,
  batchBom,
  importBomFile,
  importBomMapped,
  importSelectionImport,
  runBomRow,
  openBomCandidates,
  closeBomCandidates,
  autoBomRow,
  autoBomSelected,
  clearBomTarget,
  applyBomCandidate,
  manualApplyBom,
  activeLinkageSession,
  handleReturnToCalculator,
  handleDismissLinkage,
  handleBringBackCandidate,
  mainMode,
  activeSpecCategory,
  activeSmartRun,
  activeSmartSubmitted,
  activeSmartRawError,
  activeSmartCategory,
  activeSmartHasChecked,
  activeSpecRun,
  activeSpecSubmitted,
  activeSpecRawError,
  currentUiRun,
  recommendationChanged,
  detailRow,
  detailOpen,
  detailWide,
  detailDrawerOpen,
  detailCatalog,
  detailCatalogLoading,
  detailCatalogError,
  loadDetailCatalog,
  openDetail,
  openOpaqueDetail,
  closeDetail,
  onDetailDrawerBeforeClose,
  onDetailDrawerChange,
  powerItems,
  handlePowerDetail,
  handlePowerSelect,
  catalogRecoveryRequired,
  catalogUnavailable,
  catalogHealthReason,
  catalogActionError,
  hasCatalogAlert,
  displayActionError,
  displayError,
  workspaceStatus,
  openSmartMissingSpecFeedback,
  addBomCandidate,
  navigateToMainMode,
  selectSpecCategory,
  setSmartIntent,
  setSmartFuzzyCategory,
  setSmartParseCategory
} = usePartSelectionWorkspace()
const detailPanelProps = computed(() => ({
  catalogDetails: detailCatalog.value,
  catalogLoading: detailCatalogLoading.value,
  catalogError: detailCatalogError.value,
  decision: detailRow.value?.decision ?? null,
  recommendation: detailRow.value?.recommendation ?? null
}))
</script>

<template>
  <div class="part-selection">
    <div class="ps-header">
      <div class="ps-header-main">
        <h2>{{ t('materials.electronic-component-selection') }}</h2>
        <p v-if="workspaceStatus" class="catalog-source" data-testid="catalog-source-status">
          <template v-if="workspaceStatus">{{ workspaceStatus }}</template>
        </p>
      </div>
      <el-tooltip :content="t('materials.selection-results')" placement="left">
        <button
          type="button"
          class="ps-drawer-toggle"
          data-testid="selection-drawer-toggle"
          :aria-label="t('materials.open-selection-results')"
          aria-haspopup="dialog"
          :disabled="!selectionCount"
          @click="resultDrawerVisible = true"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="16" height="14" rx="2" />
            <path d="M12 3v14" />
          </svg>
          <span v-if="selectionCount" data-testid="selection-drawer-count">{{
            selectionCount
          }}</span>
        </button>
      </el-tooltip>
    </div>

    <div class="ps-feedback">
      <p
        v-if="catalogRecoveryRequired"
        class="ps-feedback-danger"
        role="alert"
        data-testid="catalog-health-warning"
      >
        {{ t('materials.catalog-recovery-required')
        }}<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template
        >。
        {{ t('materials.the-current-session-and-selections-are-preserved-and-local-rules') }}
      </p>
      <p
        v-else-if="catalogUnavailable"
        class="ps-feedback-warning"
        role="status"
        data-testid="catalog-health-warning"
      >
        {{ t('materials.catalog-currently-unavailable')
        }}<template v-if="catalogHealthReason">：{{ catalogHealthReason }}</template
        >。
        {{ t('materials.local-rules-remain-available') }}
      </p>
      <p
        v-else-if="catalogActionError"
        class="ps-feedback-danger"
        role="alert"
        data-testid="catalog-error"
      >
        {{ catalogActionError }}{{ t('materials.rule-capabilities-and-existing-results-retained') }}
      </p>
      <p v-if="displayError && !resultDrawerVisible" class="ps-feedback-danger" role="alert">{{
        displayError
      }}</p>
      <DisplaySettingsStatus />
      <p
        v-if="recommendationChanged"
        class="ps-feedback-warning"
        role="status"
        data-testid="recommendation-changed"
      >
        {{
          t(
            'materials.automatic-recommendation-preferences-changed-results-retain-the-submitted-preferences-query'
          )
        }}
      </p>
    </div>

    <p
      v-if="!resultDrawerVisible && (srStatus || notice)"
      class="sr-only"
      role="status"
      aria-live="polite"
      data-testid="selection-live-status"
    >
      {{ srStatus || notice }}
    </p>

    <div
      v-if="activeLinkageSession"
      class="ps-linkage-banner"
      role="region"
      :aria-label="t('materials.calculator-linkage-source')"
      data-testid="calculator-linkage-banner"
    >
      <div class="ps-linkage-info">
        <div class="ps-linkage-title">
          <strong>{{ t('materials.calculator-linkage') }}</strong>
          <span
            >{{ t('materials.from') }}「{{ activeLinkageSession.calculatorName }} ·
            {{ activeLinkageSession.slotLabel }}」</span
          >
        </div>
        <p class="ps-linkage-note">{{ activeLinkageSession.summaryNote }}</p>
        <p v-if="activeLinkageSession.advisoryNote" class="ps-linkage-advisory">
          {{ activeLinkageSession.advisoryNote }}
        </p>
      </div>
      <div class="ps-linkage-actions">
        <el-button
          size="small"
          type="primary"
          plain
          data-testid="linkage-return-calculator"
          @click="handleReturnToCalculator"
        >
          {{ t('materials.return-to-calculator') }}
        </el-button>
        <el-button size="small" text data-testid="linkage-dismiss" @click="handleDismissLinkage">
          {{ t('materials.end-linkage') }}
        </el-button>
      </div>
    </div>

    <nav
      class="ps-workspace-nav"
      role="tablist"
      :aria-label="t('materials.component-selection-mode')"
    >
      <button
        type="button"
        role="tab"
        data-testid="material-tab-smart"
        :aria-selected="mainMode === 'smart'"
        @click="navigateToMainMode('smart')"
      >
        {{ t('materials.smart-selection') }}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-spec"
        :aria-selected="mainMode === 'spec'"
        @click="navigateToMainMode('spec')"
      >
        {{ t('materials.specification-matching') }}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="material-tab-bom"
        :aria-selected="mainMode === 'bom'"
        @click="navigateToMainMode('bom')"
      >
        {{ t('materials.bom-batch-matching') }}
      </button>
    </nav>

    <div class="ps-body" :class="{ 'ps-body--with-details': detailOpen && detailWide }">
      <div class="ps-main">
        <section
          v-if="currentUiRun?.view.opaqueCount"
          class="ps-opaque"
          data-testid="opaque-catalog-results"
        >
          <div class="ps-opaque-head">
            <h3
              >{{ t('materials.verified-catalog-records-identity-and-evidence-only') }} ·
              {{ currentUiRun.view.opaqueCount }} {{ t('materials.items') }}</h3
            >
            <p>{{
              t(
                'materials.this-category-displays-identity-parameters-and-manufacturer-evidence-only-it'
              )
            }}</p>
          </div>
          <div class="ps-opaque-list">
            <div
              v-for="fact in currentUiRun.opaqueFacts"
              :key="fact.identity"
              class="ps-opaque-item"
              data-testid="opaque-catalog-item"
            >
              <div class="ps-opaque-main">
                <div class="ps-opaque-identity">
                  <span class="ps-opaque-mpn">{{ fact.entry.partNumber }}</span>
                  <el-tag size="small" type="info">
                    {{ categoryText(fact.entry.category) }}
                  </el-tag>
                  <span class="ps-opaque-mfr">
                    {{ canonicalManufacturerName(fact.entry.manufacturer, fact.entry.category) }}
                  </span>
                </div>
                <div
                  v-if="buildEntrySummary(fact.entry)"
                  class="ps-opaque-summary"
                  data-testid="opaque-summary"
                >
                  {{ buildEntrySummary(fact.entry) }}
                </div>
              </div>
              <el-button
                size="small"
                type="primary"
                link
                data-testid="opaque-detail-btn"
                @click="openOpaqueDetail(fact)"
                >{{ t('materials.view-read-only-record') }}</el-button
              >
            </div>
          </div>
          <div v-if="currentUiRun.view.opaqueCount > 20" class="ps-opaque-paging">
            <el-button
              size="small"
              :disabled="!currentUiRun.opaqueOffset"
              @click="pageOpaque(Math.max(0, (currentUiRun!.opaqueOffset ?? 0) - 20))"
              >{{ t('materials.previous-reference-records') }}</el-button
            >
            <el-button
              size="small"
              :disabled="
                (currentUiRun.opaqueOffset ?? 0) + (currentUiRun.opaqueFacts?.length ?? 0) >=
                currentUiRun.view.opaqueCount
              "
              @click="pageOpaque((currentUiRun!.opaqueOffset ?? 0) + 20)"
              >{{ t('materials.next-reference-records') }}</el-button
            >
          </div>
        </section>
        <section
          v-if="visitedPages.smart"
          v-show="mainMode === 'smart'"
          data-testid="material-view-smart"
        >
          <SmartSelectionPanel
            v-model:draft="activeSmartDraft"
            :intent="smartMode.intent"
            :fuzzy-category="smartMode.fuzzyCategory"
            :parse-category="smartMode.parseCategory"
            :recent-queries="activeSmartRecentQueries"
            :group-view="activeSmartRun?.groupView"
            :groups="activeSmartRun?.groups"
            :run="activeSmartRun?.view ?? null"
            :submitted="activeSmartSubmitted"
            :rows="activeSmartRun?.rows ?? []"
            :has-checked="activeSmartHasChecked"
            :category="activeSmartCategory"
            :total-count="activeSmartRun?.totalCount ?? undefined"
            :page-offset="activeSmartRun?.offset ?? 0"
            :has-more="activeSmartRun?.hasMore ?? false"
            :has-previous="activeSmartRun?.hasPrevious ?? false"
            :busy="busy"
            :error="displayActionError(activeSmartRawError)"
            :catalog-degraded="hasCatalogAlert"
            @update:intent="setSmartIntent"
            @update:fuzzy-category="setSmartFuzzyCategory"
            @update:parse-category="setSmartParseCategory"
            @clear-recent="clearSmartRecent"
            @submit="submitActiveSmart"
            @run-example="(text) => submitActiveSmart(text, { skipRecent: true })"
            @add="addOne(activeSmartRun, $event)"
            @add-checked="addCheckedRun(activeSmartRun, $event)"
            @toggle="toggleCandidate(activeSmartRun, $event)"
            @detail="openDetail"
            @next-page="activeSmartRun && pageRun(activeSmartRun, activeSmartRun.offset + 20)"
            @previous-page="activeSmartRun && pageRun(activeSmartRun, activeSmartRun.offset - 20)"
            @group-page="(key, page) => pageGroupRun(activeSmartRun, key, page)"
            @enter-category="enterCategory"
            @feedback-missing-spec="openSmartMissingSpecFeedback"
          />
        </section>

        <section
          v-if="visitedPages.spec"
          v-show="mainMode === 'spec'"
          data-testid="material-view-spec"
          :data-category="activeSpecCategory"
        >
          <CategorySelectionPanel
            :category="activeSpecCategory"
            :form="forms[activeSpecCategory]"
            :power-items="powerItems"
            :run="activeSpecRun"
            :submitted="activeSpecSubmitted"
            :recent-queries="categoryDrafts[activeSpecCategory].recentQueries"
            :allow-bring-back="activeLinkageSession?.category === activeSpecCategory"
            :busy="busy"
            :error="displayActionError(activeSpecRawError)"
            :catalog-degraded="hasCatalogAlert"
            @select-category="selectSpecCategory"
            @field="(key, value) => (forms[activeSpecCategory][key] = value)"
            @reset-form="resetCategoryForm(activeSpecCategory)"
            @apply-spec-example="applyCategorySpecExample(activeSpecCategory, $event)"
            @run-recent-spec="runCategorySpecRecent(activeSpecCategory, $event)"
            @submit-form="submitCategoryForm(activeSpecCategory)"
            @add="addOne(activeSpecRun, $event)"
            @add-checked="addCheckedRun(activeSpecRun, $event)"
            @toggle="toggleCandidate(activeSpecRun, $event)"
            @next-page="pageCategory(activeSpecCategory, 'match', 1)"
            @previous-page="pageCategory(activeSpecCategory, 'match', -1)"
            @group-page="(key, page) => pageGroupRun(activeSpecRun, key, page)"
            @detail="openDetail"
            @power-detail="handlePowerDetail"
            @power-select="handlePowerSelect"
            @bring-back="handleBringBackCandidate"
            @feedback-missing-spec="
              openMissingSpecFeedback({
                mode: 'spec_form',
                category: activeSpecCategory,
                submittedText: activeSpecSubmitted,
                candidateCount: activeSpecRun?.totalCount ?? 0
              })
            "
          />
        </section>

        <section
          v-if="visitedPages.bom"
          v-show="mainMode === 'bom'"
          data-testid="material-view-bom"
        >
          <BomMatchPanel
            :importing="importing"
            :draft="bomDraft"
            :active="mainMode === 'bom'"
            :eda-review-available="hasEdaRows"
            :rows="bomRows"
            :candidate-run="bomCandidateRun"
            :candidate-row-id="bomCandidateRowId"
            :candidate-options="bomOptionsView"
            :busy="busy"
            :error="displayActionError(bomError)"
            :notice="bomNotice"
            @visible-rows="setVisibleBomRows"
            @open-options="openBomOptions"
            @batch-match="batchBom"
            @import-file="importBomFile"
            @import-mapped="importBomMapped"
            @export-eda-review="exportEdaReview"
            @import-selection="importSelectionImport"
            @run-row="runBomRow"
            @auto-row="autoBomRow"
            @auto-selected="autoBomSelected"
            @open-candidates="openBomCandidates"
            @manual-apply="manualApplyBom"
            @clear-target="clearBomTarget"
            @apply-candidate="applyBomCandidate"
            @add="addBomCandidate"
            @detail="openDetail"
            @close-candidates="closeBomCandidates"
            @toggle="toggleCandidate(bomCandidateRun, $event)"
            @next-page="bomCandidateRun && pageRun(bomCandidateRun, bomCandidateRun.offset + 20)"
            @previous-page="
              bomCandidateRun && pageRun(bomCandidateRun, bomCandidateRun.offset - 20)
            "
          />
        </section>
      </div>

      <aside
        v-if="detailOpen && detailWide"
        class="ps-details"
        data-testid="details-aside"
        :aria-label="t('materials.candidate-details')"
      >
        <div class="ps-details-header">
          <span class="ps-details-title">{{ t('materials.candidate-details') }}</span>
          <el-button
            size="small"
            text
            :aria-label="t('materials.close-details')"
            @click="closeDetail"
            >{{ t('materials.close') }}</el-button
          >
        </div>
        <div class="ps-details-body">
          <CandidateDetails v-bind="detailPanelProps" @catalog-page="loadDetailCatalog" />
        </div>
      </aside>
    </div>

    <el-drawer
      v-model="resultDrawerVisible"
      :title="t('materials.selection-results')"
      size="92%"
      append-to-body
    >
      <p v-if="notice" class="ps-notice" role="status" data-testid="selection-output-notice">{{
        notice
      }}</p>
      <p
        v-if="displayError"
        class="ps-alert ps-alert--danger"
        role="alert"
        data-testid="selection-output-error"
        >{{ displayError }}</p
      >
      <SelectionResultPanel
        :document="document"
        :visible-columns="resultColumnKeys"
        embedded
        @remove="removeSelection"
        @confirm="confirmSelection"
        @clear="clearSelections"
        @update:visible-columns="updateColumns"
        @export="exportSelection"
        @copy="copySelection"
      />
    </el-drawer>

    <el-drawer
      v-model="detailDrawerOpen"
      :title="t('materials.candidate-details')"
      size="460px"
      append-to-body
      :before-close="onDetailDrawerBeforeClose"
      @update:model-value="onDetailDrawerChange"
    >
      <CandidateDetails v-bind="detailPanelProps" @catalog-page="loadDetailCatalog" />
    </el-drawer>

    <BomImportDialog
      :request="bomImportDialogs.request.value"
      @cancel="bomImportDialogs.cancel"
      @layout="bomImportDialogs.settleLayout"
      @columns="bomImportDialogs.settleColumns"
    />
    <FeedbackDialog
      v-model="feedbackVisible"
      kind="missing_spec"
      :title="feedbackTitle"
      :context="feedbackContext"
      :initial-description="feedbackInitialDescription"
    />
  </div>
</template>

<style scoped lang="scss">
.ps-linkage-banner {
  display: flex;
  padding: 10px 12px;
  margin-bottom: 10px;
  color: var(--el-text-color-primary);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-5);
  border-radius: var(--tool-radius-card);
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.ps-linkage-info {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.ps-linkage-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.ps-linkage-note {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.ps-linkage-advisory {
  margin: 0;
  font-size: 11.5px;
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
}

.ps-linkage-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.part-selection {
  --ps-header-height: 44px;

  padding: var(--tool-page-padding);
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-canvas);
}

.ps-header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  height: var(--ps-header-height);
  background: var(--tool-wb-canvas);
  align-items: center;
  justify-content: space-between;
  gap: var(--tool-gap);
}

.ps-header-main {
  display: flex;
  align-items: baseline;
  gap: var(--tool-gap);
  flex: 1;
  min-width: 0;
}

.ps-drawer-toggle {
  display: inline-flex;
  padding: 6px 8px;
  color: var(--tool-wb-accent);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-card);
  align-items: center;
  gap: 5px;
}

.ps-drawer-toggle:disabled {
  color: var(--tool-wb-text-secondary);
  cursor: default;
}

.ps-drawer-toggle:enabled:hover {
  background: var(--tool-wb-selected);
}

.ps-header h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.catalog-source {
  margin: 0;
  font-size: 13px;
  color: var(--tool-wb-text-primary);
}

.ps-feedback:not(:empty) {
  display: grid;
  padding: 4px 8px;
  margin: 4px 0 8px;
  font-size: 12.5px;
  color: var(--tool-wb-text-secondary);
  border-left: 2px solid var(--tool-wb-border);
  gap: 3px;
}

.ps-feedback p {
  margin: 0;
}

.ps-feedback-warning {
  color: var(--el-color-warning);
}

.ps-feedback-danger {
  color: var(--el-color-danger);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.ps-alert,
.ps-notice {
  padding: 8px 10px;
  margin: 8px 0;
  font-size: 12.5px;
  line-height: 1.6;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm, 4px);
}

.ps-alert {
  color: var(--el-color-warning);
}

.ps-alert--danger {
  color: var(--el-color-danger);
}

.ps-notice {
  color: var(--el-text-color-secondary);
}

.ps-workspace-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}

.ps-workspace-nav button {
  padding: 8px 14px;
  color: var(--tool-wb-text-secondary);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
}

.ps-workspace-nav button:hover {
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-hover);
}

.ps-workspace-nav button[aria-selected='true'] {
  font-weight: 600;
  color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
  border-color: var(--tool-wb-accent);
}

.ps-body {
  display: block;
}

.ps-body--with-details {
  display: flex;
  gap: var(--tool-gap);
  align-items: flex-start;
}

.ps-main {
  flex: 1;
  min-width: 0;
}

.ps-details {
  position: sticky;
  top: var(--ps-header-height);
  flex: 0 0 420px;
  width: 420px;
  max-height: calc(100vh - 120px - var(--ps-header-height));
  padding: var(--tool-card-padding);
  overflow: auto;
  background: var(--tool-wb-raised);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card);
  box-shadow: var(--tool-wb-shadow-raised);
}

.ps-opaque {
  display: flex;
  padding: 12px;
  margin-bottom: 12px;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-card, 6px);
  flex-direction: column;
  gap: 8px;
}

.ps-opaque-head h3 {
  margin: 0 0 2px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-head p {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.ps-opaque-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ps-opaque-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.ps-opaque-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.ps-opaque-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.ps-opaque-mpn {
  font-family: var(--tool-font-mono);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.ps-opaque-mfr {
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}

.ps-opaque-summary {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.ps-opaque-paging {
  display: flex;
  gap: 8px;
}

.ps-details-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.ps-details-title {
  font-size: 14px;
  font-weight: 600;
}
</style>
