<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorError, calculatorText } from './calculator-language'
import { computed, reactive } from 'vue'
import { estimateSnubberParasiticCapacitance } from '@/domain/electrical'
import { numericItem } from '@/features/calculator/presentation/selection-display'

const emit = defineEmits<{ (event: 'adopt', capacitance: number): void }>()
const draft = reactive({ before: '', after: '', added: '' })
const estimate = computed(() => {
  if (!draft.before || !draft.after || !draft.added) return { capacitance: null, error: '' }
  try {
    return {
      capacitance: estimateSnubberParasiticCapacitance(
        Number(draft.before) * 1e6,
        Number(draft.after) * 1e6,
        Number(draft.added) * 1e-12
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
      <p
        >{{ t('calculator.before-connecting-the-snubber-measure-the-original-frequency-fr0-under') }}</p
      >
      <div class="estimate-fields">
        <label for="rc-cp-before">{{ t('calculator.before-adding-cadd-fr0-mhz') }}</label>
        <el-input id="rc-cp-before" v-model="draft.before" type="number" step="any" />
        <label for="rc-cp-after">{{ t('calculator.after-adding-cadd-fr1-mhz') }}</label>
        <el-input id="rc-cp-after" v-model="draft.after" type="number" step="any" />
        <label for="rc-cp-added">{{ t('calculator.test-capacitor-cadd-pf') }}</label>
        <el-input id="rc-cp-added" v-model="draft.added" type="number" step="any" />
      </div>
      <p
        >{{ t('calculator.cp-cadd-fr0-fr1-2-1-200-pf-is-the') }}<a
          href="https://assets.nexperia.com/documents/application-note/AN11160.pdf"
          target="_blank"
          rel="noopener noreferrer"
          >Nexperia AN11160</a
        >
        {{ t('calculator.different-circuit-example-yields-about-807-pf') }}</p
      >
      <p v-if="estimate.error" class="estimate-error" role="alert">{{ calculatorText(estimate.error) }}</p>
      <p v-else-if="estimate.capacitance !== null" data-testid="rc-cp-value" aria-live="polite">
        {{ t('calculator.estimated-cp') }} <strong>{{ numericItem('', estimate.capacitance, 'F').value }}</strong>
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
  color: var(--el-text-color-primary, #333);
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #ddd);
  border-radius: var(--tool-radius-card, 8px);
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

a {
  color: var(--el-color-primary, #409eff);
}

.estimate-fields {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}

.estimate-error {
  color: var(--el-color-danger, #f56c6c);
}
</style>
