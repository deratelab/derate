<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorError, calculatorText } from './calculator-language'
import { computed, reactive } from 'vue'
import { estimateSnubberParasiticCapacitance } from '@/domain/electrical'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import { numericItem } from '@/features/calculator/presentation/selection-display'

const emit = defineEmits<{ (event: 'adopt', capacitance: number): void }>()
const draft = reactive({ before: '', after: '', added: '' })
const estimate = computed(() => {
  const before = draft.before.trim()
  const after = draft.after.trim()
  const added = draft.added.trim()
  if (!before || !after || !added) return { capacitance: null, error: '' }
  if (
    classifyNumber(before) !== 'complete' ||
    classifyNumber(after) !== 'complete' ||
    classifyNumber(added) !== 'complete'
  ) {
    return {
      capacitance: null,
      error: t('calculator.check-the-highlighted-fields-for-missing-incomplete-or-invalid-values')
    }
  }
  try {
    return {
      capacitance: estimateSnubberParasiticCapacitance(
        Number(before) * 1e6,
        Number(after) * 1e6,
        Number(added) * 1e-12
      ),
      error: ''
    }
  } catch (error) {
    return { capacitance: null, error: calculatorError(error) }
  }
})
</script>

<template>
  <details class="cp-estimate" data-testid="rc-cp-estimate">
    <summary>{{ t('calculator.estimate-cp-from-two-ringing-measurements') }}</summary>
    <div class="content">
      <p>{{
        t('calculator.before-connecting-the-snubber-measure-the-original-frequency-fr0-under')
      }}</p>
      <div class="estimate-fields">
        <label for="rc-cp-before">{{ t('calculator.before-adding-cadd-fr0-mhz') }}</label>
        <el-input id="rc-cp-before" v-model="draft.before" type="text" inputmode="decimal" />
        <label for="rc-cp-after">{{ t('calculator.after-adding-cadd-fr1-mhz') }}</label>
        <el-input id="rc-cp-after" v-model="draft.after" type="text" inputmode="decimal" />
        <label for="rc-cp-added">{{ t('calculator.test-capacitor-cadd-pf') }}</label>
        <el-input id="rc-cp-added" v-model="draft.added" type="text" inputmode="decimal" />
      </div>
      <p>
        {{ t('calculator.cp-cadd-fr0-fr1-2-1-200-pf-is-the')
        }}<span class="ref-note">Nexperia AN11160</span>
        {{ t('calculator.different-circuit-example-yields-about-807-pf') }}
      </p>
      <p v-if="estimate.error" class="estimate-error" role="alert">{{
        calculatorText(estimate.error)
      }}</p>
      <p v-else-if="estimate.capacitance !== null" data-testid="rc-cp-value" aria-live="polite">
        {{ t('calculator.estimated-cp') }}
        <strong>{{ numericItem('', estimate.capacitance, 'F').value }}</strong>
      </p>
      <el-button
        size="small"
        :disabled="estimate.capacitance === null"
        @click="estimate.capacitance !== null && emit('adopt', estimate.capacitance)"
      >
        {{ t('calculator.use-estimated-cp') }}
      </el-button>
    </div>
  </details>
</template>

<style scoped>
.cp-estimate {
  padding: 12px 16px;
  margin-top: 12px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card);
}

summary {
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.content {
  font-size: 13px;
  line-height: 1.55;
}

.ref-note {
  font-weight: 500;
  color: var(--tool-wb-text-secondary);
}

.estimate-fields {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}

.estimate-error {
  color: var(--tool-wb-danger);
}
</style>
