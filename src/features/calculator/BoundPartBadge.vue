<script setup lang="ts">
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
/**
 * 计算器外围元件槽位的已带回器件来源与字段审计徽章。
 *
 * 诚实展示当前引用的料号、规范厂商、三态信任状态、已带入字段与缺失字段（保留原值需手工核对）。
 */
import type {
  BoundCalculatorPart,
  BoundCalculatorSourceKind,
  ReverseSlotFieldKey
} from '@/features/materials/calculator-linkage'

defineOptions({ name: 'BoundPartBadge' })

defineProps<{
  slotKey: string
  slotLabel?: string
  binding: BoundCalculatorPart | null | undefined
  decoupledNote?: PlainLocaleMessageKey
}>()

const bindingSourceKeys: Readonly<Record<BoundCalculatorSourceKind, PlainLocaleMessageKey>> = {
  verified: 'calculator.binding-verified',
  history: 'calculator.binding-history',
  'catalog-embedded': 'calculator.binding-catalog-embedded',
  'catalog-local': 'calculator.binding-catalog-local',
  'rule-generated': 'calculator.binding-rule-generated',
  'rule-parsed': 'calculator.binding-rule-parsed',
  'bundled-unverified': 'calculator.binding-bundled',
  'manual-unverified': 'calculator.binding-manual',
  unknown: 'calculator.binding-unknown'
}
function bindingSource(binding: BoundCalculatorPart): string {
  return binding.sourceKind ? t(bindingSourceKeys[binding.sourceKind]) : binding.sourceLabel
}
const fieldKeys: Record<ReverseSlotFieldKey, PlainLocaleMessageKey | null> = {
  resistance: 'calculator.audit-resistance',
  tolerance: 'materials.tolerance',
  power: 'materials.rated-power',
  capacitance: 'calculator.audit-capacitance',
  esr: null,
  voltage: 'calculator.audit-rated-voltage',
  dielectric: 'materials.dielectric',
  inductance: 'calculator.audit-inductance',
  dcr: null,
  isat: 'calculator.saturation-current-isat',
  irms: 'calculator.thermal-rms-current-irms'
}
function fieldText(keys: ReverseSlotFieldKey[] | undefined, raw: string[]): string {
  if (!keys) return raw.join(t('calculator.text'))
  return keys
    .map((key, index) => (fieldKeys[key] ? t(fieldKeys[key]!) : raw[index]))
    .join(t('calculator.text'))
}
const emit = defineEmits<{
  (e: 'clear'): void
}>()
</script>

<template>
  <div
    v-if="binding"
    class="bound-part-badge"
    :class="binding.trust === 'catalog-verified' ? 'is-verified' : 'is-unverified'"
    :data-testid="`bound-part-${slotKey}`"
  >
    <div class="bound-part-head">
      <span v-if="slotLabel" class="bound-part-slot">{{ slotLabel }}</span>
      <strong class="bound-part-mpn" :data-testid="`bound-part-mpn-${slotKey}`">{{
        binding.partNumber
      }}</strong>
      <span class="bound-part-mfr">{{ binding.manufacturer }}</span>
      <span
        class="bound-part-trust"
        :data-testid="`bound-part-trust-${slotKey}`"
        :data-trust="binding.trust"
      >
        {{ bindingSource(binding) }}
      </span>
      <button
        type="button"
        class="bound-part-clear"
        :data-testid="`bound-part-clear-${slotKey}`"
        @click="emit('clear')"
      >
        {{ t('calculator.unlink') }}
      </button>
    </div>
    <div class="bound-part-fields">
      <span v-if="binding.appliedFields.length" class="bound-applied">
        {{ t('calculator.applied')
        }}{{ fieldText(binding.appliedFieldKeys, binding.appliedFields) }}
      </span>
      <span v-if="binding.referenceFields.length">
        {{ t('calculator.reference-only-excluded-from-calculation')
        }}{{ fieldText(binding.referenceFieldKeys, binding.referenceFields) }}
      </span>
      <span
        v-if="binding.missingFields.length"
        class="bound-missing"
        :data-testid="`bound-part-missing-${slotKey}`"
      >
        {{ t('calculator.not-supplied-current-inputs-kept-verify-manually')
        }}{{ fieldText(binding.missingFieldKeys, binding.missingFields) }}
      </span>
    </div>
    <p
      v-if="binding.dcrWarning"
      class="bound-dcr-warning"
      role="status"
      :data-testid="`bound-part-dcr-warning-${slotKey}`"
    >
      {{
        binding.dcrWarning === 'zero-applied'
          ? t('calculator.zero-dcr-applied')
          : binding.dcrWarning === 'zero-reference'
            ? t('calculator.zero-dcr-reference')
            : t('calculator.invalid-dcr-return')
      }}
    </p>
  </div>
  <p
    v-else-if="decoupledNote"
    class="bound-part-decoupled"
    role="status"
    :data-testid="`bound-part-decoupled-${slotKey}`"
  >
    <span v-if="slotLabel" class="bound-part-slot">{{ slotLabel }}：</span>{{ t(decoupledNote) }}
  </p>
</template>

<style scoped>
.bound-part-badge {
  display: grid;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
  gap: 4px;
}

.bound-part-badge.is-verified {
  background: var(--el-color-success-light-9);
  border-color: var(--el-color-success-light-5);
}

.bound-part-badge.is-unverified {
  background: var(--el-color-warning-light-9);
  border-color: var(--el-color-warning-light-5);
}

.bound-part-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.bound-part-slot {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--el-text-color-regular);
}

.bound-part-mpn {
  font-family: var(--tool-font-mono);
  font-size: 12.5px;
  color: var(--el-text-color-primary);
}

.bound-part-mfr {
  color: var(--el-text-color-secondary);
}

.bound-part-trust {
  display: inline-flex;
  padding: 1px 6px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid currentcolor;
  border-radius: var(--tool-radius-pill);
  align-items: center;
}

.bound-part-badge.is-verified .bound-part-trust {
  color: var(--el-color-success-dark-2, var(--el-color-success));
}

.bound-part-badge.is-unverified .bound-part-trust {
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
}

.bound-part-clear {
  padding: 2px 7px;
  margin-left: auto;
  font-size: 11px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
}

.bound-part-clear:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.bound-part-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 11.5px;
}

.bound-applied {
  color: var(--el-text-color-primary);
}

.bound-missing {
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
}

.bound-dcr-warning {
  margin: 0;
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
}

.bound-part-decoupled {
  margin: 0;
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
</style>
