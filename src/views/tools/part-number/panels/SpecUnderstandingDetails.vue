<script setup lang="ts">
import { tr } from '@/composables/useLocale'
/**
 * 统一输入证据诊断（恢复自 437062ba SpecUnderstandingDetails 的布局）。
 *
 * BusinessRunView.inputEvidence 是唯一来源；本组件不查询、不持有草稿、不改候选。
 */
import { computed } from 'vue'
import type { BusinessInputEvidence } from './ui-run'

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

const FIELD_LABELS: Record<string, string> = {
  value: '核心值',
  package: '封装',
  tolerance: '精度',
  power: '功率',
  voltage: '电压',
  dielectric: '介质',
  dcr: 'DCR',
  current: '电流',
  series: '系列',
  temperature: '温度',
  tcr: 'TCR'
}
function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field
}

/** 判定诊断可能是字符串或有限结构；只格式化已有字段，不补造原因。 */
function diagnosticText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return String(value)
  const record = value as Record<string, unknown>
  if (typeof record.message === 'string') return record.message
  if (typeof record.detail === 'string') {
    const field = typeof record.field === 'string' ? `${fieldLabel(record.field)}：` : ''
    return `${field}${record.detail}`
  }
  if (typeof record.kind === 'string') {
    const field = typeof record.field === 'string' ? `${fieldLabel(record.field)} ` : ''
    return `${field}${record.kind}`
  }
  return JSON.stringify(value)
}
</script>

<template>
  <div
    v-if="(mode ?? 'full') === 'full'"
    class="su-root"
    :data-testid="`${prefix}-understanding`"
  >
    <details class="su-details">
      <summary class="su-details-summary">{{ tr('识别详情（字段来源 / PN 补缺）', 'Recognition details (field source / PN completion)') }}</summary>
      <div class="su-fields" :data-testid="`${prefix}-field-origins`">
        <span v-for="origin in fieldOrigins" :key="origin.field" class="su-field">
          {{ fieldLabel(origin.field) }}：{{ origin.display }}
          <em :class="origin.source === 'pn-fallback' ? 'su-from su-from--pn' : 'su-from'">{{
            origin.source === 'pn-fallback' ? tr('PN 补缺', 'PN completion') : tr('描述', 'Description')
          }}</em>
        </span>
      </div>
      <p v-if="residual.length" class="su-residual" :data-testid="`${prefix}-residual`">
        {{ tr('未理解附加文本：', 'Unrecognized extra text: ') }}{{ residual.join('、') }}{{ tr('（仅保留原文，不参与候选约束）', ' (retained verbatim; does not constrain candidates)') }}
      </p>
    </details>
    <p v-if="attributes.length" class="su-attributes" :data-testid="`${prefix}-attributes`">
      {{ tr('附加属性未验证：', 'Unverified extra attributes: ') }}{{ attributes.map((attribute) => attribute.raw).join('、') }}{{ tr('（输入陈述，不代表候选已合规）', ' (input claim; not evidence of candidate compliance)') }}
    </p>
    <p
      v-if="evidence.sourceManufacturer"
      class="su-source"
      :data-testid="`${prefix}-source-manufacturer`"
    >
      {{ tr('来源厂家：', 'Source manufacturer: ') }}{{ evidence.sourceManufacturer.raw }}{{ tr('（不限制目标候选厂家）', ' (does not constrain candidate manufacturers)') }}
    </p>
    <ul
      v-if="allDiagnostics.length"
      class="su-diagnostics"
      :data-testid="`${prefix}-diagnostics`"
    >
      <li v-for="(diagnostic, index) in allDiagnostics" :key="index">
        {{ diagnosticText(diagnostic) }}
      </li>
    </ul>
    <p v-if="blocked" class="su-blocked" :data-testid="`${prefix}-blocked`" role="status">
      {{ tr('已停止规格匹配：', 'Specification matching stopped: ') }}{{ evidence.blockReason ?? tr('输入需要澄清', 'Input needs clarification') }}
    </p>
  </div>
  <div v-else-if="(mode ?? 'full') === 'alerts'" class="su-alerts" :data-testid="`${prefix}-understanding`">
    <p v-if="attributes.length" class="su-attributes" :data-testid="`${prefix}-attributes`">
      {{ tr('附加属性未验证：', 'Unverified extra attributes: ') }}{{ attributes.map((attribute) => attribute.raw).join('、') }}{{ tr('（输入陈述，不代表候选已合规）', ' (input claim; not evidence of candidate compliance)') }}
    </p>
    <p v-if="residual.length" class="su-residual" :data-testid="`${prefix}-residual`">
      {{ tr('未理解附加文本：', 'Unrecognized extra text: ') }}{{ residual.join('、') }}{{ tr('（仅保留原文，不参与候选约束）', ' (retained verbatim; does not constrain candidates)') }}
    </p>
    <ul
      v-if="allDiagnostics.length"
      class="su-diagnostics"
      :data-testid="`${prefix}-diagnostics`"
    >
      <li v-for="(diagnostic, index) in allDiagnostics" :key="index">
        {{ diagnosticText(diagnostic) }}
      </li>
    </ul>
    <p v-if="blocked" class="su-blocked" :data-testid="`${prefix}-blocked`" role="status">
      {{ tr('已停止规格匹配：', 'Specification matching stopped: ') }}{{ evidence.blockReason ?? tr('输入需要澄清', 'Input needs clarification') }}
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
