<script setup lang="ts">
import { tr } from '@/composables/useLocale'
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
    <summary>{{ tr('用两次振铃测量估算 Cp', 'Estimate Cp from two ringing measurements') }}</summary>
    <div class="content">
      <p
        >{{ tr('在接入吸收支路前，于相同工况和探头接法下，先测原始频率 fr₀，再把已知 Cadd 并到同一 A–B 测量点，测 fr₁。此法假定两次测到同一振铃模态、寄生电感近似不变。', 'Before connecting the snubber, measure the original frequency fr₀ under the same operating and probe conditions; add known Cadd across the same A–B points and measure fr₁. This assumes the same ringing mode and nearly unchanged parasitic inductance.') }}</p
      >
      <div class="estimate-fields">
        <label for="rc-cp-before">{{ tr('并接前 fr₀（MHz）', 'Before adding Cadd, fr₀ (MHz)') }}</label>
        <el-input id="rc-cp-before" v-model="draft.before" type="number" step="any" />
        <label for="rc-cp-after">{{ tr('并接后 fr₁（MHz）', 'After adding Cadd, fr₁ (MHz)') }}</label>
        <el-input id="rc-cp-after" v-model="draft.after" type="number" step="any" />
        <label for="rc-cp-added">{{ tr('试验电容 Cadd（pF）', 'Test capacitor Cadd (pF)') }}</label>
        <el-input id="rc-cp-added" v-model="draft.added" type="number" step="any" />
      </div>
      <p
        >{{ tr('Cp ≈ Cadd / ((fr₀/fr₁)² − 1)。本页的 200 pF 是默认示例。', 'Cp ≈ Cadd / ((fr₀/fr₁)² − 1). 200 pF is the default example.') }}<a
          href="https://assets.nexperia.com/documents/application-note/AN11160.pdf"
          target="_blank"
          rel="noopener noreferrer"
          >Nexperia AN11160</a
        >
        {{ tr('的不同电路实例估得约 807 pF。', 'different circuit example yields about 807 pF.') }}</p
      >
      <p v-if="estimate.error" class="estimate-error" role="alert">{{ calculatorText(estimate.error) }}</p>
      <p v-else-if="estimate.capacitance !== null" data-testid="rc-cp-value" aria-live="polite">
        {{ tr('Cp 估算值', 'Estimated Cp') }} <strong>{{ numericItem('', estimate.capacitance, 'F').value }}</strong>
      </p>
      <el-button
        size="small"
        :disabled="estimate.capacitance === null"
        @click="estimate.capacitance !== null && emit('adopt', estimate.capacitance)"
      >
        {{ tr('采用估算值到 Cp', 'Use estimated Cp') }}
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
