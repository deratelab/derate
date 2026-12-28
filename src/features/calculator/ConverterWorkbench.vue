<script setup lang="ts">
import { t } from '@/composables/useLocale'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import ConverterSchematic from './ConverterSchematic.vue'
import ConverterPartEditor from './ConverterPartEditor.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import RippleEstimator from './RippleEstimator.vue'
import { converterParts, type ConverterPartKey } from './converter-parts'
import { useConverterWorkbench } from './useConverterWorkbench'
const props = defineProps<{ topology: 'buck' | 'boost' }>()
const {
  boost,
  submode,
  rippleRef,
  pageTitle,
  subtitle,
  switchSubmode,
  workingFields,
  referenceFields,
  vinFields,
  drafts,
  scales,
  linked,
  capacitors,
  boundParts,
  decoupledNotes,
  activePart,
  clearSlotBinding,
  updateDraft,
  changeScale,
  setLink,
  load,
  stepLoad,
  handleWorkingKey,
  activePresetStatus,
  activeHasPreset,
  activeCanRestore,
  onPresetMenuOpen,
  onPresetMenuSave,
  onPresetMenuRestore,
  onPresetMenuReset,
  reference,
  live,
  linkMessage,
  lockWarning,
  readouts,
  openPart,
  closePart,
  useReference,
  useQuickValue,
  updateCapacitorBasis,
  updateCapacitorEsrKnown,
  linkPartToSelection,
  partReference
} = useConverterWorkbench(props)
</script>

<template>
  <CalculatorPageLayout :title="pageTitle" :subtitle="subtitle">
    <template v-if="submode === 'ripple'" #header-back>
      <button
        type="button"
        class="converter-back-btn"
        data-testid="converter-back-design"
        @click="switchSubmode('design')"
      >
        {{ t('calculator.back-to-design', { value: String(boost ? 'Boost' : 'Buck') }) }}
      </button>
    </template>
    <template #header-extra>
      <CalcPresetMenu
        :status="activePresetStatus"
        :has-preset="activeHasPreset"
        :can-restore="activeCanRestore"
        @open="onPresetMenuOpen"
        @save="onPresetMenuSave"
        @restore="onPresetMenuRestore"
        @reset="onPresetMenuReset"
      />
    </template>

    <div v-if="submode === 'design'" class="converter" data-testid="converter-design-panel">
      <section class="conditions" :aria-label="t('calculator.operating-conditions')">
        <div class="working-field">
          <span class="field-label">{{
            boost ? t('calculator.input-voltage-range-vin') : t('calculator.input-voltage-vin')
          }}</span>
          <div class="field-control vin">
            <template v-for="(field, index) in vinFields" :key="field.key">
              <span v-if="index" class="range-separator" aria-hidden="true">–</span>
              <input
                :data-field="field.key"
                :aria-label="field.label"
                :value="drafts[field.key]"
                type="text"
                inputmode="decimal"
                @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
              />
            </template>
            <span class="field-unit">V</span>
          </div>
        </div>
        <div v-for="field in workingFields" :key="field.key" class="working-field">
          <span class="field-label">{{ field.label }}</span>
          <span class="field-control">
            <button
              v-if="field.key === 'iout'"
              class="step"
              type="button"
              :aria-label="t('calculator.decrease-external-load-by-0-1-a')"
              :disabled="load === null || load === 0"
              @click="stepLoad(-1)"
              >−</button
            >
            <input
              :data-field="field.key"
              :aria-label="field.label"
              :value="drafts[field.key]"
              type="text"
              inputmode="decimal"
              @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
              @keydown="handleWorkingKey($event, field.key)"
            />
            <button
              v-if="field.key === 'iout'"
              class="step"
              type="button"
              :aria-label="t('calculator.increase-external-load-by-0-1-a')"
              :disabled="load === null"
              @click="stepLoad(1)"
              >+</button
            >
            <select
              v-if="field.unitOptions"
              :aria-label="field.label + t('calculator.unit')"
              :value="scales[field.key]"
              @change="changeScale(field.key, Number(($event.target as HTMLSelectElement).value))"
            >
              <option v-for="unit in field.unitOptions" :key="unit.scale" :value="unit.scale">
                {{ unit.label }}
              </option>
            </select>
            <span v-else class="field-unit">{{ field.unit }}</span>
          </span>
        </div>
      </section>

      <section class="drawing" :aria-label="t('calculator.converter-circuit')">
        <div class="drawing-toolbar">
          <p>{{ t('calculator.select-a-component-to-edit-its-value') }}</p>
          <p class="narrow-output">
            <strong>VOUT {{ live.data?.graph.vout ?? '—' }}</strong>
            <span>{{ t('calculator.nominal-error') }} {{ live.data?.graph.error ?? '—' }}</span>
          </p>
          <div class="lock">
            <span
              v-if="linkMessage"
              class="lock-note"
              :class="{ warning: lockWarning }"
              role="status"
              >{{ linkMessage }}</span
            >
            <label class="lock-toggle">
              <input
                type="checkbox"
                role="switch"
                :checked="linked"
                @change="setLink(($event.target as HTMLInputElement).checked)"
              />
              {{ t('calculator.lock-target-voltage') }}
            </label>
          </div>
        </div>
        <ConverterSchematic
          :topology="topology"
          :values="live.data?.graph ?? null"
          :active-part="activePart"
          @edit-part="openPart"
        />
      </section>

      <div
        v-if="live.error"
        class="notice warning"
        role="status"
        data-testid="converter-validity-error"
        >{{ live.error }}</div
      >
      <div
        v-if="live.data?.direct"
        class="notice warning"
        role="status"
        :data-testid="topology + '-direct-feedback-warning'"
      >
        {{ t('calculator.direct-feedback-rt-0-check-the-ic-datasheet-fb-pin') }}
      </div>
      <div v-if="live.data?.result && !live.data.result.ccm" class="notice warning" role="status">
        {{
          boost
            ? t('calculator.part-of-the-input-range-is-outside-ccm')
            : t('calculator.ccm-cannot-be-maintained-at-these-conditions')
        }}{{ t('calculator.duty-cycle-inductor-peak-current-and-ripple-estimates-are-paused') }}
      </div>

      <dl
        class="readouts"
        :aria-label="t('calculator.key-results')"
        data-testid="converter-results"
      >
        <div v-for="item in readouts" :key="item.key" :data-result="item.key">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.main }}</dd>
          <dd v-if="item.sub" class="readout-note">{{ item.sub }}</dd>
          <dd v-if="item.key === 'output-ripple'" class="readout-action">
            <button
              type="button"
              class="ripple-drill-btn"
              data-testid="converter-open-ripple"
              @click="switchSubmode('ripple')"
            >
              {{ t('calculator.check-esr-parallel-capacitors') }}
            </button>
          </dd>
        </div>
      </dl>

      <ConverterPartEditor
        v-if="activePart"
        :key="activePart"
        :part="activePart"
        :value="drafts[activePart]"
        :scale="scales[activePart]"
        :basis="
          activePart === 'cin' || activePart === 'cout' ? capacitors[activePart].basis : undefined
        "
        :esr-known="
          activePart === 'cin' || activePart === 'cout' ? capacitors[activePart].esrKnown : false
        "
        :esr="activePart === 'cin' ? drafts.esrIn : drafts.esrOut"
        :isat="drafts.isat"
        :dcr="drafts.dcr"
        :irms="drafts.irms"
        :comparison="live.data?.compare ?? ''"
        :comparison-warning="live.data?.isatWarning"
        :irms-warning="live.data?.irmsWarning"
        :irms-comparison="live.data?.irmsCompare ?? ''"
        :dcr-loss-note="live.data?.dcrLossNote ?? ''"
        :reference="partReference"
        :reference-error="reference.error"
        :can-link-selection="Boolean(live.data)"
        :bound-part="boundParts[activePart] ?? null"
        :decoupled-note="decoupledNotes[activePart]"
        @value="updateDraft(activePart, $event)"
        @scale="changeScale(activePart, $event)"
        @quick="useQuickValue(activePart, $event)"
        @basis="
          activePart === 'cin' || activePart === 'cout'
            ? updateCapacitorBasis(activePart, $event)
            : undefined
        "
        @esr-known="
          activePart === 'cin' || activePart === 'cout'
            ? updateCapacitorEsrKnown(activePart, $event)
            : undefined
        "
        @esr="updateDraft(activePart === 'cin' ? 'esrIn' : 'esrOut', $event)"
        @isat="updateDraft('isat', $event)"
        @dcr="updateDraft('dcr', $event)"
        @irms="updateDraft('irms', $event)"
        @adopt="useReference(activePart)"
        @link-selection="linkPartToSelection(activePart)"
        @clear-binding="clearSlotBinding(activePart)"
        @close="closePart"
      />

      <section class="slot-linkage-bar" :aria-label="t('calculator.linked-component-selection')">
        <span class="slot-linkage-title">{{ t('calculator.find-matching-components') }}</span>
        <div class="slot-linkage-actions">
          <CalcLinkButton
            v-for="key in ['l', 'cin', 'cout', 'rt', 'rb'] as const"
            :key="key"
            variant="bar"
            :slot-label="converterParts[key].label"
            :test-id="`converter-quick-link-${key}`"
            :disabled="!live.data"
            :bound-part-number="boundParts[key]?.partNumber"
            @click="linkPartToSelection(key)"
          />
        </div>
        <div v-if="!activePart && Object.keys(boundParts).length" class="slot-bound-summary">
          <BoundPartBadge
            v-for="(binding, key) in boundParts"
            :key="key"
            :slot-key="String(key)"
            :slot-label="converterParts[key as ConverterPartKey]?.label"
            :binding="binding"
            @clear="clearSlotBinding(key as ConverterPartKey)"
          />
        </div>
      </section>

      <details class="details">
        <summary>{{ t('calculator.detailed-calculations-and-notes') }}</summary>
        <div class="detail-body">
          <div class="detail-tools">
            <label v-for="field in referenceFields" :key="field.key" class="working-field">
              <span class="field-label">{{ field.label }}</span>
              <span class="field-control">
                <input
                  :data-field="field.key"
                  :aria-label="field.label"
                  :value="drafts[field.key]"
                  type="text"
                  inputmode="decimal"
                  @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
                />
                <select
                  v-if="field.unitOptions"
                  :aria-label="field.label + t('calculator.unit')"
                  :value="scales[field.key]"
                  @change="
                    changeScale(field.key, Number(($event.target as HTMLSelectElement).value))
                  "
                >
                  <option v-for="unit in field.unitOptions" :key="unit.scale" :value="unit.scale">{{
                    unit.label
                  }}</option>
                </select>
              </span>
            </label>
          </div>
          <CalcResultPanel v-if="live.data" :groups="live.data.groups" />
          <p>{{ t('calculator.capacitance-and-esr-are-combined-values-at-this-position') }}</p>
          <p v-if="boost">
            {{ t('calculator.boost-uses-an-ideal-duty-cycle-and-an-average-current') }}</p
          >
          <p>
            {{
              t('calculator.the-ripple-model-assumes-the-source-mainly-supplies-average-current')
            }}</p
          >
          <p> {{ t('calculator.output-and-error-use-the-nominal-divider-model-1-is') }}</p>
        </div>
      </details>
    </div>

    <!-- 仅在当前拓扑工作台内保留输入框原文，避免未完成草稿在切换时退回旧的合法数值。 -->
    <KeepAlive>
      <RippleEstimator
        v-if="submode === 'ripple'"
        ref="rippleRef"
        embedded
        :topology="props.topology"
      />
    </KeepAlive>
  </CalculatorPageLayout>
</template>

<style scoped>
.converter-back-btn {
  display: inline-flex;
  padding: 4px 10px 4px 8px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--tool-wb-text-secondary, var(--el-text-color-regular));
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
  transition:
    background-color 0.14s,
    border-color 0.14s,
    color 0.14s;
  appearance: none;
  align-items: center;
  gap: 4px;
}

.converter-back-btn:hover {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover);
  border-color: var(--tool-wb-control-border);
}

.converter-back-btn:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.converter {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  margin-top: 14px;
  container: converter / inline-size;
  color: var(--el-text-color-primary);
}

.conditions,
.drawing,
.readouts,
.details {
  min-width: 0;
  margin: 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
}

.conditions {
  display: grid;
  grid-template-columns:
    minmax(124px, 1.25fr) minmax(108px, 1fr) minmax(130px, 1.2fr) minmax(115px, 1fr)
    minmax(108px, 1fr);
  gap: 12px;
  padding: 12px;
}

.working-field {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 5px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-regular);
}

.field-control {
  display: flex;
  min-width: 0;
  min-height: 34px;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
  align-items: center;
}

.field-control:focus-within {
  border-color: var(--el-color-primary);
}

.field-control input {
  width: 100%;
  min-width: 0;
  padding: 6px 7px;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  outline: 0;
  font-variant-numeric: tabular-nums;
}

.field-control select {
  font: inherit;
  font-size: 12px;
  color: var(--el-text-color-regular);
  background: transparent;
  border: 0;
}

.field-unit,
.range-separator {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.field-unit {
  padding-right: 8px;
}

.drawing-toolbar {
  display: flex;
  min-height: 41px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 4px 10px;
}

.drawing-toolbar p {
  margin: 0;
  color: var(--el-text-color-secondary);
}

.drawing-toolbar .narrow-output {
  display: none;
}

.narrow-output strong {
  color: var(--el-text-color-primary);
}

.lock,
.lock-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
}

.lock {
  flex-wrap: wrap-reverse;
}

.lock-toggle {
  font-weight: 600;
  cursor: pointer;
}

.lock-toggle input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--el-color-primary);
}

.lock-note,
.readout-note {
  color: var(--el-text-color-secondary);
}

.warning {
  color: var(--el-color-warning-dark-2);
}

.notice {
  padding: 5px 2px;
  font-size: 13px;
}

.readouts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.readouts > div {
  display: grid;
  min-width: 0;
  padding: 10px 12px;
  align-content: start;
  gap: 3px;
}

.readouts > div + div {
  border-left: 1px solid var(--el-border-color-extra-light);
}

.readouts dt {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.readouts dd {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.readouts .readout-note {
  font-size: 11px;
  font-weight: 400;
}

.readouts .readout-action {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 500;
}

.converter button.ripple-drill-btn {
  display: inline-flex;
  padding: 2px 6px;
  margin-left: -6px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-sm);
  align-items: center;
}

.converter button.ripple-drill-btn:hover:not(:disabled) {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected);
}

.details summary {
  padding: 10px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.detail-body {
  padding: 0 12px 12px;
}

.slot-linkage-bar {
  display: grid;
  padding: 10px 12px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
  gap: 8px;
}

.slot-linkage-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.slot-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.slot-bound-summary {
  display: grid;
  gap: 6px;
}

.detail-body p {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.detail-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.detail-tools .working-field {
  width: 122px;
}

.preset-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.converter button {
  padding: 5px 9px;
  font: inherit;
  font-size: 12px;
  color: inherit;
  cursor: pointer;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
}

.converter button:hover:not(:disabled) {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.converter button:disabled {
  cursor: default;
  opacity: 0.5;
}

.converter .step {
  padding: 3px 5px;
  font-size: 15px;
  border: 0;
}

@container converter (max-width: 660px) {
  .conditions {
    grid-template-columns: repeat(auto-fit, minmax(116px, 1fr));
  }
}

@container converter (max-width: 550px) {
  .drawing-toolbar .narrow-output {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 3px 10px;
    width: 100%;
    order: 1;
  }

  .readouts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .readouts > div:nth-child(3) {
    border-left: 0;
  }

  .readouts > div:nth-child(n + 3) {
    border-top: 1px solid var(--el-border-color-extra-light);
  }
}
</style>
