<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'
import { computed, onMounted, ref, useId } from 'vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import { converterParts, isPowerPart, type ConverterPartKey } from './converter-parts'
import type { BoundCalculatorPart } from '@/features/materials/calculator-linkage'

const props = defineProps<{
  part: ConverterPartKey
  value: string
  scale: number
  basis?: 'effective' | 'nominal'
  esrKnown: boolean
  esr: string
  isat: string
  dcr?: string
  irms?: string
  comparison: string
  comparisonWarning?: boolean
  irmsWarning?: boolean
  irmsComparison?: string
  dcrLossNote?: string
  reference: string
  referenceError: string
  canLinkSelection?: boolean
  boundPart?: BoundCalculatorPart | null
  decoupledNote?: string
}>()
const emit = defineEmits<{
  value: [value: string]
  scale: [scale: number]
  quick: [value: number]
  basis: [basis: 'effective' | 'nominal']
  'esr-known': [known: boolean]
  esr: [value: string]
  isat: [value: string]
  dcr: [value: string]
  irms: [value: string]
  adopt: []
  'link-selection': []
  'clear-binding': []
  close: []
}>()
const id = useId()
const input = ref<HTMLInputElement | null>(null)
const field = computed(() => converterParts[props.part])
const quick = computed(() =>
  props.part === 'l' ? [4.7, 8.2, 10, 15, 22] : props.basis ? [10, 22, 47] : []
)
onMounted(() => {
  input.value?.focus()
  input.value?.select()
})
</script>

<template>
  <section
    class="part-editor"
    :aria-label="t('calculator.component-editor')"
    :aria-labelledby="id"
    @keydown.esc.prevent.stop="emit('close')"
  >
    <header>
      <h3 :id="id">{{ calculatorText(field.label) }}</h3>
      <div class="header-actions">
        <CalcLinkButton
          variant="slot"
          :slot-label="field.label"
          :test-id="`converter-link-${part}`"
          :disabled="canLinkSelection === false"
          :bound-part-number="boundPart?.partNumber"
          @click="emit('link-selection')"
        />
        <button type="button" @click="emit('close')">{{ t('calculator.done') }}</button>
      </div>
    </header>
    <div class="editor-controls">
      <label class="editor-field">
        {{ calculatorText(field.field) }}
        <span class="value-control">
          <input
            ref="input"
            :data-field="part"
            :aria-label="field.field"
            :value="value"
            type="text"
            inputmode="decimal"
            @input="emit('value', ($event.target as HTMLInputElement).value)"
          />
          <select
            :aria-label="field.field + t('calculator.unit')"
            :value="scale"
            @change="emit('scale', Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="unit in field.units" :key="unit.scale" :value="unit.scale">{{
              unit.label
            }}</option>
          </select>
        </span>
      </label>
      <div v-if="quick.length" class="editor-field">
        <span>{{ t('calculator.quick-values') }} {{ part === 'l' ? 'μH' : 'μF' }}</span>
        <div class="quick-buttons">
          <button
            v-for="number in quick"
            :key="number"
            type="button"
            :aria-pressed="Number(value) * scale === number * 1e-6"
            @click="emit('quick', number)"
            >{{ number }}</button
          >
        </div>
      </div>
      <label v-if="part === 'l'" class="editor-field">
        {{ t('calculator.saturation-current-isat-optional') }}
        <span class="value-control">
          <input
            :value="isat"
            :aria-label="t('calculator.saturation-current-isat')"
            data-field="isat"
            type="text"
            inputmode="decimal"
            :placeholder="t('calculator.not-entered')"
            @input="emit('isat', ($event.target as HTMLInputElement).value)"
          />
          <span>A</span>
        </span>
      </label>
      <label v-if="part === 'l'" class="editor-field">
        {{ t('calculator.thermal-rms-current-irms-optional') }}
        <span class="value-control">
          <input
            :value="irms ?? ''"
            :aria-label="t('calculator.thermal-rms-current-irms')"
            data-field="irms"
            type="text"
            inputmode="decimal"
            :placeholder="t('calculator.not-entered')"
            @input="emit('irms', ($event.target as HTMLInputElement).value)"
          />
          <span>A</span>
        </span>
      </label>
      <label v-if="part === 'l'" class="editor-field">
        {{ t('calculator.dc-resistance-dcr-optional') }}
        <span class="value-control">
          <input
            :value="dcr ?? ''"
            :aria-label="t('calculator.dc-resistance-dcr')"
            data-field="dcr"
            type="text"
            inputmode="decimal"
            :placeholder="t('calculator.not-entered')"
            @input="emit('dcr', ($event.target as HTMLInputElement).value)"
          />
          <span>Ω</span>
        </span>
      </label>
      <template v-if="basis">
        <label class="editor-field">
          {{ t('calculator.capacitance-basis') }}
          <select
            :value="basis"
            @change="
              emit('basis', ($event.target as HTMLSelectElement).value as 'nominal' | 'effective')
            "
          >
            <option value="nominal">{{ t('calculator.nominal-capacitance') }}</option>
            <option value="effective">{{
              t('calculator.effective-capacitance-at-operating-conditions')
            }}</option>
          </select>
        </label>
        <label class="editor-field">
          {{ t('calculator.combined-esr') }}
          <select
            :value="esrKnown ? 'known' : 'unknown'"
            @change="emit('esr-known', ($event.target as HTMLSelectElement).value === 'known')"
          >
            <option value="unknown">{{ t('calculator.unknown') }}</option>
            <option value="known">{{ t('calculator.known') }}</option>
          </select>
        </label>
        <label v-if="esrKnown" class="editor-field">
          {{ t('calculator.esr-value') }}
          <span class="value-control">
            <input
              :data-field="part === 'cin' ? 'esrIn' : 'esrOut'"
              :value="esr"
              :aria-label="t('calculator.esr-value')"
              type="text"
              inputmode="decimal"
              @input="emit('esr', ($event.target as HTMLInputElement).value)"
            />
            <span>Ω</span>
          </span>
        </label>
      </template>
    </div>
    <div v-if="isPowerPart(part)" class="editor-notes">
      <div v-if="reference" class="reference">
        <span>{{ t('calculator.design-reference-2') }} {{ reference }}</span>
        <button type="button" @click="emit('adopt')">{{ t('calculator.apply-reference') }}</button>
      </div>
      <span v-else :title="referenceError">{{
        t('calculator.no-reference-is-available-at-these-conditions')
      }}</span>
      <span
        v-if="part === 'l' && comparison"
        class="comparison"
        :class="{ danger: comparisonWarning }"
        data-testid="isat-comparison"
        >{{ comparison }}</span
      >
      <span v-if="part === 'l' && !comparison && isat">{{
        t('calculator.isat-cannot-be-compared-at-these-conditions')
      }}</span>
      <span
        v-if="part === 'l' && irmsComparison"
        class="comparison"
        :class="{ danger: irmsWarning }"
        data-testid="irms-comparison"
        >{{ irmsComparison }}</span
      >
      <span v-if="part === 'l' && dcrLossNote" data-testid="dcr-loss-note">{{ dcrLossNote }}</span>
    </div>
    <div v-if="boundPart || decoupledNote" class="editor-binding">
      <BoundPartBadge
        :slot-key="part"
        :binding="boundPart"
        :decoupled-note="decoupledNote"
        @clear="emit('clear-binding')"
      />
    </div>
  </section>
</template>

<style scoped>
.part-editor {
  padding: 11px 12px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-color-primary-light-5);
  border-radius: 10px;
}

header,
.reference,
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.editor-binding {
  margin-top: 8px;
}

header {
  justify-content: space-between;
  margin-bottom: 8px;
}

h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

.editor-controls,
.editor-notes,
.quick-buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.editor-controls {
  column-gap: 13px;
}

.editor-field {
  display: grid;
  gap: 5px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.value-control {
  display: flex;
  align-items: center;
  width: 135px;
  gap: 3px;
}

.value-control input {
  width: 0;
  min-width: 0;
  flex: 1;
}

.value-control select {
  flex-shrink: 0;
}

.editor-field input,
.editor-field select,
button {
  min-height: 31px;
  padding: 3px 7px;
  font: inherit;
  font-size: 13px;
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 5px;
  box-sizing: border-box;
}

button {
  cursor: pointer;
}

button:hover,
button[aria-pressed='true'] {
  color: var(--el-color-primary-dark-2, #1765a8);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.editor-notes {
  align-items: center;
  min-height: 26px;
  margin-top: 7px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.reference button {
  min-height: 25px;
  font-size: 12px;
}

.danger {
  color: var(--el-color-danger);
}
</style>
