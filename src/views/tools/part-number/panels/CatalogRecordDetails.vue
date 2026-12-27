<script setup lang="ts">
import { tr, t } from '@/composables/useLocale'
import { materialViewLabel } from '../materialViewLabel'
import { ref } from 'vue'
import type { CatalogDetail } from '@/features/catalog-records/association'
import type {
  LocalCatalogDetail,
  LocalCatalogRecord
} from '@/features/catalog-records/local-catalog'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { canonicalManufacturerName } from '@/domain/part-number/manufacturer-policy'
import type { CatalogApplicationDetails } from '@/features/materials/material-application'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  catalogFieldLabel,
  catalogLifecycleLabel,
  catalogQualificationLabel,
  formatDocumentMeta,
  formatLocalDateTime,
  isIcSchemaKey,
  rawCatalogParameters,
  resolveCatalogDisplayFields
} from '@/features/catalog-records/catalog-display'

defineOptions({ name: 'CatalogRecordDetails' })

const props = withDefaults(
  defineProps<{
    page: CatalogApplicationDetails | null
    loading: boolean
    error: string
    /** 嵌入在已有候选身份/摘要的 CandidateDetails 下时减少重复信息。 */
    embedded?: boolean
    /** 上层已展示的统一规格摘要，用于无源器件去重。 */
    primarySummary?: string
  }>(),
  {
    embedded: false,
    primarySummary: ''
  }
)

const emit = defineEmits<{ page: [offset: number] }>()

const copied = ref('')

function stateLabel(state: string): string {
  switch (state) {
    case 'matched':
      return t('materials.state-matched')
    case 'conflict':
      return t('materials.state-conflict')
    case 'unknown':
      return t('materials.state-unknown')
    case 'opaque':
      return t('materials.state-opaque')
    default:
      return state
  }
}

function fieldStateLabel(state: string): string {
  switch (state) {
    case 'matched':
      return t('materials.state-matched')
    case 'conflict':
      return t('materials.state-conflict')
    case 'unknown':
      return t('materials.state-unknown')
    default:
      return state
  }
}

function docTypeLabel(docType: string): string {
  switch (docType) {
    case 'datasheet':
      return t('materials.doc-type-datasheet')
    case 'pcn':
      return t('materials.doc-type-pcn')
    case 'eol':
      return t('materials.doc-type-eol')
    case 'other':
      return t('materials.doc-type-other')
    default:
      return docType
  }
}

interface CatalogEvidenceEntry {
  docId: string
  pageNo: number
  locatorText: string
  coveredFields: string[]
  needsRecheck: boolean
}

interface CatalogDocumentEntry {
  id: string
  title: string
  docType: string
  docNo?: string | null
  revision?: string | null
  sourceUrl?: string | null
  fileSha256: string
}

function recordOf(item: CatalogDetail): LocalCatalogRecord {
  return (item.detail ?? item.localCatalogItem).record
}

function documentsOf(item: CatalogDetail): readonly CatalogDocumentEntry[] {
  const detail = item.detail as LocalCatalogDetail | undefined
  if (!detail || !Array.isArray(detail.documents)) return []
  return detail.documents as unknown as readonly CatalogDocumentEntry[]
}

function evidenceOf(item: CatalogDetail): readonly CatalogEvidenceEntry[] {
  const raw = recordOf(item).evidence
  return Array.isArray(raw) ? (raw as readonly CatalogEvidenceEntry[]) : []
}

function verificationOf(item: CatalogDetail): { verifiedAt?: string; verifiedBy?: string } | null {
  const raw = recordOf(item).verification
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as { verifiedAt?: string; verifiedBy?: string }
}

function manufacturerDisplay(record: LocalCatalogRecord): string {
  const raw =
    typeof record.manufacturerName === 'string' && record.manufacturerName.trim()
      ? record.manufacturerName
      : record.mfr
  return canonicalManufacturerName(raw, record.schemaKey)
}

function seriesDisplay(record: LocalCatalogRecord): string {
  const name =
    typeof record.seriesName === 'string' && record.seriesName.trim()
      ? record.seriesName.trim()
      : ''
  const slug = typeof record.series === 'string' && record.series.trim() ? record.series.trim() : ''
  return name || slug || t('materials.not-provided')
}

function specsSummaryText(record: LocalCatalogRecord): string {
  return typeof record.specsSummary === 'string' ? record.specsSummary.trim() : ''
}

function showSummaryLine(record: LocalCatalogRecord): boolean {
  const raw = specsSummaryText(record)
  if (!raw) return false
  if (isIcSchemaKey(record.schemaKey) || !props.embedded) return true
  return raw !== props.primarySummary.trim()
}

function originLabel(origin: string): string {
  if (origin === 'embedded') return t('materials.embedded-reference-package')
  if (origin === 'external') return t('materials.external-data-package')
  return origin
}

function https(value: string | null | undefined): boolean {
  try {
    const url = new URL(value ?? '')
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

async function copy(value: string): Promise<void> {
  copied.value = (await writeTextToClipboard(value)).ok
    ? t('materials.link-copied')
    : t('materials.copy-failed')
}
</script>

<template>
  <section class="catalog-details" data-testid="catalog-details">
    <h4 class="catalog-heading">{{ t('materials.catalog-records-and-evidence') }}</h4>
    <p class="catalog-subnote">{{
      t('materials.catalog-records-are-shown-as-is-rule-explanations-only-check')
    }}</p>
    <p v-if="loading" role="status" class="catalog-status">{{ t('materials.loading-record') }}</p>
    <p v-if="error" role="status" class="catalog-error" data-testid="catalog-detail-error">{{
      error
    }}</p>
    <p v-if="page && !page.totalCount" class="catalog-status" data-testid="catalog-detail-empty">
      {{ t('materials.no-complete-identity-record-in-this-snapshot') }}
    </p>
    <p
      v-if="page && page.catalogIdentityCount > 1"
      class="catalog-warning"
      data-testid="catalog-multiple-identities"
    >
      {{
        tr(
          `存在 ${page.catalogIdentityCount} 个独立身份，未自动择一。`,
          `${page.catalogIdentityCount} distinct identities; none selected automatically.`
        )
      }}
    </p>

    <article
      v-for="item in page?.items ?? []"
      :key="item.catalogIdentity + ':' + (item.rule?.identity ?? '')"
      class="catalog-card"
      data-testid="catalog-detail-record"
    >
      <section class="catalog-record" data-testid="catalog-record-details">
        <header class="catalog-record-head">
          <h5 class="catalog-record-title">
            <span class="catalog-mono">{{ recordOf(item).mpn }}</span>
            <span class="catalog-sep">·</span>
            <span>{{ materialViewLabel(PART_CATEGORY_LABELS[recordOf(item).schemaKey]) }}</span>
          </h5>
          <el-tag :type="recordOf(item).status === 'verified' ? 'success' : 'info'" size="small">
            {{
              recordOf(item).status === 'verified'
                ? t('materials.verified-record')
                : t('materials.draft')
            }}
          </el-tag>
        </header>

        <p class="catalog-disclaimer">{{
          t('materials.source-local-catalog-1-0-package-sha-256-indicates-integrity')
        }}</p>
        <p
          v-if="isIcSchemaKey(recordOf(item).schemaKey)"
          class="catalog-ic-boundary"
          data-testid="ic-readonly-boundary"
        >
          {{
            t(
              'materials.this-category-displays-identity-parameters-and-manufacturer-evidence-only-it'
            )
          }}
        </p>

        <el-descriptions :column="1" size="small" border class="catalog-desc" :label-width="92">
          <template v-if="isIcSchemaKey(recordOf(item).schemaKey) || !embedded">
            <el-descriptions-item :label="t('materials.manufacturer')">{{
              manufacturerDisplay(recordOf(item))
            }}</el-descriptions-item>
            <el-descriptions-item :label="t('materials.model-series')">
              {{ seriesDisplay(recordOf(item)) }}
            </el-descriptions-item>
          </template>
          <el-descriptions-item :label="t('materials.package-version')">
            {{ item.localCatalogItem.packageId }} @ {{ item.localCatalogItem.version }}（{{
              originLabel(item.localCatalogItem.origin)
            }}）
          </el-descriptions-item>
          <el-descriptions-item :label="t('materials.lifecycle')">
            {{ catalogLifecycleLabel(recordOf(item).lifecycleStatus) }}
            <template v-if="catalogQualificationLabel(recordOf(item).qualificationGrade)">
              · {{ catalogQualificationLabel(recordOf(item).qualificationGrade) }}
            </template>
          </el-descriptions-item>
          <el-descriptions-item
            :label="t('materials.verification-time')"
            :title="verificationOf(item)?.verifiedAt ?? ''"
          >
            {{
              verificationOf(item)?.verifiedAt
                ? formatLocalDateTime(verificationOf(item)?.verifiedAt)
                : t('materials.unverified-2')
            }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="showSummaryLine(recordOf(item))"
            :label="
              isIcSchemaKey(recordOf(item).schemaKey)
                ? t('materials.specification-summary')
                : t('materials.catalog-summary')
            "
          >
            <span data-testid="catalog-specs-summary">{{ specsSummaryText(recordOf(item)) }}</span>
          </el-descriptions-item>
        </el-descriptions>

        <div
          v-if="
            isIcSchemaKey(recordOf(item).schemaKey) &&
            resolveCatalogDisplayFields(recordOf(item)).length
          "
          class="catalog-subblock"
          data-testid="ic-display-fields"
        >
          <h5 class="catalog-subblock-title">{{ t('materials.core-parameters') }}</h5>
          <el-descriptions :column="1" size="small" border class="catalog-desc" :label-width="116">
            <el-descriptions-item
              v-for="row in resolveCatalogDisplayFields(recordOf(item))"
              :key="row.key"
              :label="row.label"
            >
              {{ row.value }}
            </el-descriptions-item>
          </el-descriptions>
        </div>

        <div class="catalog-subblock">
          <h5 class="catalog-subblock-title">{{ t('materials.manufacturer-evidence') }}</h5>
          <p v-if="!evidenceOf(item).length" class="catalog-muted">{{
            t('materials.no-evidence-provided')
          }}</p>
          <article
            v-for="(proof, idx) in evidenceOf(item)"
            :key="proof.docId + ':' + proof.pageNo + ':' + idx"
            class="catalog-evidence-item"
            data-testid="catalog-evidence"
          >
            <p class="catalog-evidence-meta">
              <span>{{
                tr(
                  `资料 ${proof.docId} · 第 ${proof.pageNo} 页`,
                  `Document ${proof.docId} · Page ${proof.pageNo}`
                )
              }}</span>
              <el-tag :type="proof.needsRecheck ? 'warning' : 'info'" size="small">
                {{
                  proof.needsRecheck
                    ? t('materials.review-required')
                    : t('materials.not-flagged-for-review')
                }}
              </el-tag>
            </p>
            <p class="catalog-evidence-text">{{ proof.locatorText }}</p>
            <p v-if="proof.coveredFields.length" class="catalog-muted">
              {{ t('materials.covered-fields')
              }}{{
                proof.coveredFields
                  .map((field) => {
                    const label = catalogFieldLabel(field)
                    return label === field ? field : `${label} (${field})`
                  })
                  .join('、')
              }}
            </p>
          </article>
        </div>

        <div class="catalog-subblock">
          <h5 class="catalog-subblock-title">{{ t('materials.related-documents') }}</h5>
          <p class="catalog-disclaimer">{{
            t('materials.document-sha-256-is-a-metadata-declaration-contents-have-not')
          }}</p>
          <p v-if="!documentsOf(item).length" class="catalog-muted">{{
            t('materials.no-related-documents-provided')
          }}</p>
          <div
            v-for="doc in documentsOf(item)"
            :key="doc.id"
            class="catalog-doc-item"
            data-testid="catalog-document"
          >
            <div class="catalog-doc-head">
              <span class="catalog-doc-title">{{ doc.title }}</span>
              <el-tag size="small" type="info">{{ docTypeLabel(doc.docType) }}</el-tag>
            </div>
            <p v-if="formatDocumentMeta(doc)" class="catalog-doc-meta" data-testid="document-meta">
              {{ formatDocumentMeta(doc) }}
            </p>
            <div v-if="doc.sourceUrl" class="catalog-doc-url-row">
              <span class="catalog-doc-url" data-testid="document-url">{{ doc.sourceUrl }}</span>
              <el-button
                v-if="https(doc.sourceUrl)"
                size="small"
                link
                type="primary"
                @click="copy(doc.sourceUrl!)"
              >
                {{ t('materials.copy-https-link') }}
              </el-button>
            </div>
          </div>
          <p v-if="copied" class="catalog-copy-status" role="status">{{ copied }}</p>
        </div>
      </section>

      <p class="catalog-relation-line" data-testid="catalog-relation-summary">
        <span>{{ t('materials.field-verification') }}</span>
        <el-tag
          size="small"
          :type="
            item.state === 'matched' ? 'success' : item.state === 'conflict' ? 'danger' : 'info'
          "
        >
          {{ stateLabel(item.state) }}
        </el-tag>
        <span class="catalog-rule-source">
          {{ t('materials.rule-source')
          }}{{
            item.rule
              ? item.rule.source === 'rule-generated'
                ? t('materials.local-rule-generated')
                : t('materials.local-rule-parsed')
              : t('materials.no-corresponding-rule')
          }}
        </span>
      </p>

      <details class="catalog-advanced" data-testid="catalog-advanced-details">
        <summary class="catalog-advanced-summary">{{
          t('materials.advanced-checks-and-raw-data')
        }}</summary>
        <div class="catalog-advanced-body">
          <el-descriptions :column="1" size="small" border class="catalog-desc" :label-width="104">
            <el-descriptions-item :label="t('materials.package-sha-256')">
              <span class="catalog-mono">{{ item.localCatalogItem.archiveSha256 }}</span>
            </el-descriptions-item>
            <el-descriptions-item :label="t('materials.canonical-key')">
              <span class="catalog-mono">{{ item.localCatalogItem.partKey }}</span>
            </el-descriptions-item>
          </el-descriptions>

          <div v-if="documentsOf(item).length" class="catalog-doc-hashes">
            <p v-for="doc in documentsOf(item)" :key="doc.id" class="catalog-hash-line">
              <span>{{ doc.title }} SHA-256：</span>
              <span class="catalog-mono">{{ doc.fileSha256 }}</span>
            </p>
          </div>

          <div v-if="item.fields.length" class="catalog-subblock">
            <div class="catalog-subblock-title">{{
              t('materials.rule-and-catalog-raw-value-comparison')
            }}</div>
            <div class="catalog-table-scroll">
              <el-table
                :data="[...item.fields]"
                size="small"
                border
                data-testid="catalog-field-relations"
              >
                <el-table-column prop="field" :label="t('materials.field')" min-width="180" />
                <el-table-column prop="rule" :label="t('materials.rule-value')" min-width="110" />
                <el-table-column
                  prop="fact"
                  :label="t('materials.raw-catalog-value')"
                  min-width="110"
                />
                <el-table-column :label="t('materials.relation')" width="84">
                  <template #default="{ row }">
                    {{ fieldStateLabel(row.state) }}
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </div>

          <div v-if="rawCatalogParameters(recordOf(item)).length" class="catalog-subblock">
            <div class="catalog-subblock-title">{{
              t('materials.raw-values-in-canonical-units')
            }}</div>
            <div class="catalog-table-scroll">
              <el-table :data="rawCatalogParameters(recordOf(item))" size="small" border>
                <el-table-column
                  prop="field"
                  :label="t('materials.canonical-field')"
                  min-width="200"
                />
                <el-table-column
                  prop="value"
                  :label="t('materials.raw-value-in-canonical-units')"
                  min-width="140"
                />
              </el-table>
            </div>
          </div>

          <div class="catalog-subblock">
            <div class="catalog-subblock-title">{{
              t('materials.read-only-original-record-json')
            }}</div>
            <pre class="catalog-json">{{
              JSON.stringify(item.detail ?? item.localCatalogItem, null, 2)
            }}</pre>
          </div>
        </div>
      </details>
    </article>

    <div v-if="page && page.totalCount > 10" class="catalog-pages">
      <el-button
        size="small"
        :disabled="loading || page.offset === 0"
        @click="emit('page', Math.max(0, page!.offset - 10))"
      >
        {{ t('materials.previous-records') }}
      </el-button>
      <el-button
        size="small"
        :disabled="loading || page.offset + page.items.length >= page.totalCount"
        @click="emit('page', page!.offset + 10)"
      >
        {{ t('materials.next-records') }}
      </el-button>
    </div>
  </section>
</template>

<style scoped>
.catalog-details {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
}

.catalog-heading {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.catalog-subnote,
.catalog-status,
.catalog-disclaimer,
.catalog-muted,
.catalog-copy-status {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.catalog-error {
  margin: 0;
  font-size: 12px;
  color: var(--el-color-danger);
}

.catalog-warning {
  padding: 6px 8px;
  margin: 0;
  font-size: 12px;
  color: var(--el-color-warning-dark-2, var(--el-text-color-primary));
  background: var(--el-color-warning-light-9, var(--el-fill-color-light));
  border: 1px solid var(--el-color-warning-light-5, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.catalog-card {
  display: flex;
  padding: 10px;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
  flex-direction: column;
  gap: 10px;
}

.catalog-record {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.catalog-record-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.catalog-record-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  overflow-wrap: anywhere;
}

.catalog-sep {
  margin: 0 4px;
  color: var(--el-text-color-secondary);
}

.catalog-ic-boundary {
  padding: 6px 8px;
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-regular);
  background: var(--tool-wb-navigation, var(--el-fill-color-light));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.catalog-evidence-item,
.catalog-doc-item {
  display: flex;
  padding: 8px 10px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
  flex-direction: column;
  gap: 4px;
}

.catalog-evidence-meta,
.catalog-doc-head {
  display: flex;
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.catalog-doc-title {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.catalog-evidence-text {
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.catalog-doc-meta {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.catalog-doc-url-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.catalog-doc-url {
  font-size: 12px;
  color: var(--el-text-color-regular);
  user-select: text;
  overflow-wrap: anywhere;
}

.catalog-relation-line {
  display: flex;
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.catalog-rule-source {
  color: var(--el-text-color-secondary);
}

.catalog-advanced {
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.catalog-advanced-summary {
  padding: 8px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  cursor: pointer;
  user-select: none;
}

.catalog-advanced-summary:hover,
.catalog-advanced-summary:focus-visible {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover, var(--el-fill-color-light));
}

.catalog-advanced-body {
  display: flex;
  padding: 0 10px 10px;
  flex-direction: column;
  gap: 10px;
}

.catalog-subblock {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.catalog-subblock-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.catalog-doc-hashes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.catalog-hash-line {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.catalog-mono {
  font-family: var(--tool-font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.catalog-desc :deep(.el-descriptions__label) {
  word-break: keep-all;
  white-space: nowrap;
}

.catalog-desc :deep(.el-descriptions__content) {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.catalog-table-scroll {
  max-width: 100%;
  overflow-x: auto;
}

.catalog-table-scroll :deep(.el-table .cell) {
  word-break: normal;
  overflow-wrap: anywhere;
}

.catalog-json {
  max-height: 220px;
  padding: 8px;
  margin: 0;
  overflow: auto;
  font-family: var(--tool-font-mono);
  font-size: 11.5px;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.catalog-pages {
  display: flex;
  gap: 8px;
}
</style>
