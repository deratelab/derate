<script setup lang="ts">
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { materialErrorMessage } from '../materialFeedback'
/**
 * 统一输入证据诊断（恢复自 437062ba SpecUnderstandingDetails 的布局）。
 *
 * BusinessRunView.inputEvidence 是唯一来源；本组件不查询、不持有草稿、不改候选。
 */
import { computed } from 'vue'
import type { BusinessInputEvidence } from './ui-run'
import { engineeringDisplayValue } from './businessCandidateDisplay'

defineOptions({ name: 'SpecUnderstandingDetails' })

const props = defineProps<{
  evidence: BusinessInputEvidence
  diagnostics?: readonly unknown[]
  blocked?: boolean
  testidPrefix?: string
  mode?: 'full' | 'alerts' | 'diagnostics'
}>()

const prefix = computed(() => props.testidPrefix ?? 'smart')
const fieldOrigins = computed(() => props.evidence.fieldOrigins ?? [])
const attributes = computed(() => props.evidence.attributes ?? [])
const residual = computed(() => props.evidence.residualTokens ?? [])
const allDiagnostics = computed(() => props.diagnostics ?? props.evidence.diagnostics ?? [])
const blocked = computed(() => props.blocked ?? props.evidence.blocked ?? false)

function fieldLabel(field: string): string {
  switch (field) {
    case 'value':
      return t('materials.core-value')
    case 'package':
      return t('materials.package')
    case 'tolerance':
      return t('materials.tolerance')
    case 'power':
      return t('materials.power')
    case 'voltage':
      return t('materials.voltage')
    case 'dielectric':
      return t('materials.dielectric')
    case 'dcr':
      return 'DCR'
    case 'current':
      return t('materials.current')
    case 'series':
      return t('materials.series')
    case 'temperature':
      return t('materials.temperature')
    case 'tcr':
      return 'TCR'
    default:
      return t('materials.unrecognized')
  }
}

const diagnosticKeys: Readonly<Record<string, PlainLocaleMessageKey>> = {
  AMBIGUOUS_CATEGORY: 'materials.diagnostic-category-ambiguous',
  CROSS_CATEGORY_LABEL: 'materials.diagnostic-category-conflict',
  FIXED_CATEGORY_CONFLICT: 'materials.diagnostic-category-conflict',
  CATEGORY_CONFLICT_SOURCE_PN: 'materials.diagnostic-source-category',
  FIELD_CONFLICT: 'materials.diagnostic-field-conflict',
  FIELD_SOURCE_DIFF: 'materials.diagnostic-field-different',
  PN_FALLBACK_CONFLICT: 'materials.diagnostic-fallback-conflict',
  INVALID_FIELD: 'materials.diagnostic-invalid-field',
  MISSING_CORE_PARAMETER: 'materials.diagnostic-missing-core',
  UNCONFIRMED_PN: 'materials.diagnostic-unconfirmed-pn',
  UNVERIFIED_SOURCE_PN: 'materials.diagnostic-unconfirmed-pn',
  SOURCE_MANUFACTURER_MISMATCH: 'materials.diagnostic-manufacturer-conflict',
  SERIES_CONFLICT: 'materials.diagnostic-series-conflict',
  SERIES_CONDITION_CONFLICT: 'materials.diagnostic-series-conflict',
  UNVERIFIED_RESIDUAL: 'materials.diagnostic-unverified-residual',
  UNSUPPORTED_DEVICE_TYPE: 'materials.diagnostic-unsupported-device',
  TCR_NOT_APPLIED: 'materials.diagnostic-tcr-not-applied',
  CATALOG_MANUFACTURER_AMBIGUOUS: 'materials.diagnostic-catalog-ambiguous',
  CATALOG_TOMBSTONE: 'materials.diagnostic-catalog-revoked'
}
function safeValue(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length <= 128 &&
    !/^[A-Za-z]:[\\/]|^\/|[\r\n\u0000]/.test(value)
    ? value
    : undefined
}
/** The original typed evidence remains in the run. Display only known diagnostic kinds and safe field labels. */
function diagnosticText(value: unknown): string {
  if (typeof value === 'string')
    return value === 'category-conflict'
      ? t('materials.diagnostic-category-conflict')
      : materialErrorMessage(value)
  if (!value || typeof value !== 'object')
    return t('materials.feedback-unrecognized-output-warning')
  const record = value as Record<string, unknown>
  // Structured-form request errors use code/field/raw, not SpecDiagnostic.kind.
  // Expose only the known localized field and correction message, never raw payload.
  if (record.code === 'INVALID_FORM_FIELD' && typeof record.field === 'string') {
    return fieldLabel(record.field) + ': ' + t('materials.diagnostic-invalid-field')
  }
  const key =
    typeof record.kind === 'string' && Object.hasOwn(diagnosticKeys, record.kind)
      ? diagnosticKeys[record.kind]
      : undefined
  if (!key) return t('materials.feedback-unrecognized-output-warning')
  const field = typeof record.field === 'string' ? fieldLabel(record.field) + ': ' : ''
  const leftRaw = safeValue(record.description ?? record.required)
  const rightRaw = safeValue(record.partNumber ?? record.declared)
  const category =
    props.evidence.categoryEvidence?.resolvedCategory ??
    props.evidence.inputIntent?.category ??
    props.evidence.category
  const formatPairValue = (raw: string | undefined) => {
    if (raw === undefined || typeof record.field !== 'string') return raw
    if (category === 'resistor' || category === 'mlcc' || category === 'inductor') {
      return engineeringDisplayValue(category, record.field, raw)
    }
    return raw
  }
  const left = formatPairValue(leftRaw)
  const right = formatPairValue(rightRaw)
  return (
    field +
    t(key) +
    (left !== undefined &&
    right !== undefined &&
    ['FIELD_CONFLICT', 'FIELD_SOURCE_DIFF', 'SERIES_CONDITION_CONFLICT'].includes(
      String(record.kind)
    )
      ? ' ' + t('materials.diagnostic-value-pair', { left, right })
      : '')
  )
}
</script>

<template>
  <div v-if="(mode ?? 'full') === 'full'" class="su-root" :data-testid="`${prefix}-understanding`">
    <details class="su-details">
      <summary class="su-details-summary">{{
        t('materials.recognition-details-field-source-pn-completion')
      }}</summary>
      <div class="su-fields" :data-testid="`${prefix}-field-origins`">
        <span v-for="origin in fieldOrigins" :key="origin.field" class="su-field">
          {{ fieldLabel(origin.field) }}：{{ origin.display }}
          <em :class="origin.source === 'pn-fallback' ? 'su-from su-from--pn' : 'su-from'">{{
            origin.source === 'pn-fallback'
              ? t('materials.pn-completion')
              : t('materials.description')
          }}</em>
        </span>
      </div>
      <p v-if="residual.length" class="su-residual" :data-testid="`${prefix}-residual`">
        {{ t('materials.unrecognized-extra-text') }}{{ residual.join('、')
        }}{{ t('materials.retained-verbatim-does-not-constrain-candidates') }}
      </p>
    </details>
    <p v-if="attributes.length" class="su-attributes" :data-testid="`${prefix}-attributes`">
      {{ t('materials.unverified-extra-attributes')
      }}{{ attributes.map((attribute) => attribute.raw).join('、')
      }}{{ t('materials.input-claim-not-evidence-of-candidate-compliance') }}
    </p>
    <p
      v-if="evidence.sourceManufacturer"
      class="su-source"
      :data-testid="`${prefix}-source-manufacturer`"
    >
      {{ t('materials.source-manufacturer') }}{{ evidence.sourceManufacturer.raw
      }}{{ t('materials.does-not-constrain-candidate-manufacturers') }}
    </p>
    <ul v-if="allDiagnostics.length" class="su-diagnostics" :data-testid="`${prefix}-diagnostics`">
      <li v-for="(diagnostic, index) in allDiagnostics" :key="index">
        {{ diagnosticText(diagnostic) }}
      </li>
    </ul>
    <p v-if="blocked" class="su-blocked" :data-testid="`${prefix}-blocked`" role="status">
      {{ t('materials.specification-matching-stopped')
      }}{{ t('materials.input-needs-clarification') }}
    </p>
  </div>
  <div
    v-else-if="(mode ?? 'full') === 'alerts'"
    class="su-alerts"
    :data-testid="`${prefix}-understanding`"
  >
    <p v-if="attributes.length" class="su-attributes" :data-testid="`${prefix}-attributes`">
      {{ t('materials.unverified-extra-attributes')
      }}{{ attributes.map((attribute) => attribute.raw).join('、')
      }}{{ t('materials.input-claim-not-evidence-of-candidate-compliance') }}
    </p>
    <p v-if="residual.length" class="su-residual" :data-testid="`${prefix}-residual`">
      {{ t('materials.unrecognized-extra-text') }}{{ residual.join('、')
      }}{{ t('materials.retained-verbatim-does-not-constrain-candidates') }}
    </p>
    <ul v-if="allDiagnostics.length" class="su-diagnostics" :data-testid="`${prefix}-diagnostics`">
      <li v-for="(diagnostic, index) in allDiagnostics" :key="index">
        {{ diagnosticText(diagnostic) }}
      </li>
    </ul>
    <p v-if="blocked" class="su-blocked" :data-testid="`${prefix}-blocked`" role="status">
      {{ t('materials.specification-matching-stopped')
      }}{{ t('materials.input-needs-clarification') }}
    </p>
  </div>
  <ul
    v-else-if="allDiagnostics.length"
    class="su-diagnostics"
    :data-testid="`${prefix}-diagnostics`"
  >
    <li v-for="(diagnostic, index) in allDiagnostics" :key="index">
      {{ diagnosticText(diagnostic) }}
    </li>
  </ul>
</template>

<style scoped>
.su-root {
  padding: 10px 12px;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-sm, 4px);
}

.su-details {
  margin: 0;
}

.su-details-summary {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}

.su-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin-top: 6px;
}

.su-field {
  color: var(--el-text-color-primary);
}

.su-from {
  margin-left: 4px;
  font-style: normal;
  color: var(--el-text-color-secondary);
}

.su-from--pn {
  color: var(--el-color-warning);
}

.su-residual {
  margin: 8px 0 0;
  color: var(--el-color-info);
}

.su-attributes {
  margin: 8px 0 0;
  color: var(--el-color-warning);
}

.su-source {
  margin: 8px 0 0;
  color: var(--el-text-color-secondary);
}

.su-diagnostics {
  padding-left: 18px;
  margin: 8px 0 0;
  color: var(--el-color-danger);
}

.su-blocked {
  margin: 8px 0 0;
  font-weight: 600;
  color: var(--el-color-danger);
}

.su-alerts {
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}
</style>
