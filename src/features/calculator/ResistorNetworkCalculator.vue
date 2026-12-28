<script setup lang="ts">
import { t } from '@/composables/useLocale'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import {
  formatCurrent,
  formatPower,
  formatResistance,
  formatVoltage
} from '@/features/calculator/presentation/common'
import { formatFeedbackDeviation } from '@/features/calculator/presentation/selection-display'
import { useResistorNetworkCalculator } from './useResistorNetworkCalculator'
defineOptions({ name: 'ResistorNetworkCalculator' })
const {
  resUnits,
  curUnits,
  senseVoltUnits,
  mode,
  series,
  derating,
  dividerCond,
  limitCond,
  senseCond,
  parts,
  scales,
  dividerLocked,
  boundParts,
  decoupledNotes,
  clearBinding,
  updateDividerPair,
  onDividerCondInput,
  onPartInput,
  adoptStandardResistance,
  changeScale,
  presetStatus,
  hasPreset,
  canRestore,
  refreshPreset,
  savePreset,
  restorePreset,
  resetDefaults,
  live,
  displayGroups,
  copyFullSummary,
  linkSlotToSelection
} = useResistorNetworkCalculator()
</script>

<template>
  <CalculatorPageLayout
    :title="t('calculator.divider-current-limiting-sense-resistor-calculator')"
    :subtitle="t('calculator.e24-e96-matching-derated-standard-power-ratings-component-selection')"
  >
    <template #header-extra>
      <CalcPresetMenu
        :status="presetStatus"
        :has-preset="hasPreset"
        :can-restore="canRestore"
        @open="refreshPreset"
        @save="savePreset"
        @restore="restorePreset"
        @reset="resetDefaults"
      />
    </template>
    <div class="rn-page">
      <!-- 模式与标准序列 -->
      <section
        class="calc-card"
        :aria-label="t('calculator.operating-conditions-and-mode')"
        data-testid="rn-layer-conditions"
      >
        <div class="card-head">
          <div
            class="mode-switch"
            role="tablist"
            :aria-label="t('calculator.resistor-calculation-mode')"
          >
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'divider'"
              data-testid="rn-mode-divider"
              @click="mode = 'divider'"
            >
              {{ t('calculator.voltage-divider') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'current-limit'"
              data-testid="rn-mode-limit"
              @click="mode = 'current-limit'"
            >
              {{ t('calculator.current-limiting-resistor') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'current-sense'"
              data-testid="rn-mode-sense"
              @click="mode = 'current-sense'"
            >
              {{ t('calculator.current-sensing') }}
            </button>
          </div>
          <div class="global-opts">
            <label class="inline-opt">
              <span>{{ t('calculator.standard-series') }}</span>
              <select
                :aria-label="t('calculator.standard-series')"
                v-model="series"
                @change="updateDividerPair"
              >
                <option value="E96">E96 (±1%)</option>
                <option value="E24">E24 (±5%)</option>
              </select>
            </label>
            <label class="inline-opt">
              <span>{{ t('calculator.power-derating-factor-minimum') }}</span>
              <input
                v-model="derating"
                data-field="derating"
                :aria-label="t('calculator.power-derating-factor')"
                type="text"
                inputmode="decimal"
                class="short-input"
              />
              <span>×</span>
            </label>
          </div>
        </div>
        <p class="derating-hint" data-testid="rn-derating-hint">
          {{
            t(
              'calculator.derating-affects-the-recommended-standard-power-rating-and-selection-threshold'
            )
          }}
        </p>

        <div v-if="mode === 'divider'" class="field-grid">
          <label class="calc-field">
            <span>{{ t('calculator.input-voltage-vin') }}</span>
            <span class="control">
              <input
                :value="dividerCond.vin"
                data-field="vin"
                :aria-label="t('calculator.input-voltage-vin')"
                type="text"
                inputmode="decimal"
                @input="onDividerCondInput('vin', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.target-output-voltage-vout') }}</span>
            <span class="control">
              <input
                :value="dividerCond.voutTarget"
                data-field="voutTarget"
                :aria-label="t('calculator.target-output-voltage-vout')"
                type="text"
                inputmode="decimal"
                @input="onDividerCondInput('voutTarget', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">V</span>
            </span>
          </label>
        </div>

        <div v-else-if="mode === 'current-limit'" class="field-grid">
          <label class="calc-field">
            <span>{{ t('calculator.supply-voltage-vsupply') }}</span>
            <span class="control">
              <input
                v-model="limitCond.vSupply"
                data-field="vSupply"
                :aria-label="t('calculator.supply-voltage-vsupply')"
                type="text"
                inputmode="decimal"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.load-voltage-drop-vf') }}</span>
            <span class="control">
              <input
                v-model="limitCond.vForward"
                data-field="vForward"
                :aria-label="t('calculator.load-voltage-drop-vf')"
                type="text"
                inputmode="decimal"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.target-current-itarget') }}</span>
            <span class="control">
              <input
                v-model="limitCond.iTarget"
                data-field="iTarget"
                :aria-label="t('calculator.target-current-itarget')"
                type="text"
                inputmode="decimal"
              />
              <select
                :aria-label="t('calculator.target-current-unit')"
                :value="scales.iTarget"
                @change="
                  changeScale(
                    limitCond,
                    'iTarget',
                    Number(($event.target as HTMLSelectElement).value)
                  )
                "
              >
                <option v-for="u in curUnits" :key="u.scale" :value="u.scale">{{ u.label }}</option>
              </select>
            </span>
          </label>
        </div>

        <div v-else class="field-grid">
          <label class="calc-field">
            <span>{{ t('calculator.maximum-sensing-current-imax') }}</span>
            <span class="control">
              <input
                v-model="senseCond.iMax"
                data-field="iMax"
                :aria-label="t('calculator.maximum-sensing-current-imax')"
                type="text"
                inputmode="decimal"
              />
              <span class="unit">A</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.target-full-scale-drop-vsense') }}</span>
            <span class="control">
              <input
                v-model="senseCond.vSenseTarget"
                data-field="vSenseTarget"
                :aria-label="t('calculator.target-sense-voltage-vsense')"
                type="text"
                inputmode="decimal"
              />
              <select
                :aria-label="t('calculator.sense-voltage-unit')"
                :value="scales.vSenseTarget"
                @change="
                  changeScale(
                    senseCond,
                    'vSenseTarget',
                    Number(($event.target as HTMLSelectElement).value)
                  )
                "
              >
                <option v-for="u in senseVoltUnits" :key="u.scale" :value="u.scale">{{
                  u.label
                }}</option>
              </select>
            </span>
          </label>
        </div>
      </section>

      <div
        v-if="live.error"
        class="notice danger"
        role="status"
        data-testid="calculator-validity-error"
      >
        {{ live.error }}
      </div>

      <!-- 元件槽位与实时结果 -->
      <section
        class="calc-card"
        :aria-label="t('calculator.resistor-slots-and-selection')"
        data-testid="rn-layer-parts"
      >
        <div class="card-head">
          <h3>{{ t('calculator.component-values-and-selection') }}</h3>
          <label v-if="mode === 'divider'" class="lock-toggle">
            <input type="checkbox" v-model="dividerLocked" @change="updateDividerPair" />
            {{ t('calculator.lock-target-divider-voltage-auto-pair', { series: String(series) }) }}
          </label>
        </div>

        <!-- 分压双电阻槽位 -->
        <div v-if="mode === 'divider'" class="slots-grid">
          <div class="slot-card" data-testid="rn-slot-r1">
            <div class="slot-head">
              <strong>{{ t('calculator.upper-resistor-r1-to-vin') }}</strong>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.upper-resistor-r1')"
                test-id="rn-link-r1"
                :disabled="Boolean(live.error)"
                :bound-part-number="boundParts.r1?.partNumber"
                @click="linkSlotToSelection('r1')"
              />
            </div>
            <div class="slot-inputs">
              <label class="calc-field">
                <span>{{ t('calculator.r1-resistance') }}</span>
                <span class="control">
                  <input
                    :value="parts.r1"
                    data-field="r1"
                    :aria-label="t('calculator.upper-resistor-r1')"
                    type="text"
                    inputmode="decimal"
                    @input="onPartInput('r1', ($event.target as HTMLInputElement).value)"
                  />
                  <select
                    :aria-label="t('calculator.r1-unit')"
                    :value="scales.r1"
                    @change="
                      changeScale(parts, 'r1', Number(($event.target as HTMLSelectElement).value))
                    "
                  >
                    <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                      u.label
                    }}</option>
                  </select>
                </span>
              </label>
              <div v-if="live.divider" class="slot-meta">
                <span
                  >{{ t('calculator.voltage') }}{{ formatVoltage(live.divider.r1VoltageV)
                  }}{{ t('calculator.power') }}{{ formatPower(live.divider.r1PowerW) }}</span
                >
                <span>{{
                  live.divider.r1PowerTier
                    ? t('calculator.recommended-standard-power-tier', {
                        tier: String(live.divider.r1PowerTier.standardPower)
                      })
                    : t('calculator.exceeds-typical-1-w-smd-rating')
                }}</span>
              </div>
            </div>
            <BoundPartBadge
              slot-key="r1"
              :binding="boundParts.r1"
              :decoupled-note="decoupledNotes.r1"
              @clear="clearBinding('r1')"
            />
          </div>

          <div class="slot-card" data-testid="rn-slot-r2">
            <div class="slot-head">
              <strong>{{ t('calculator.lower-resistor-r2-to-ground') }}</strong>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.lower-resistor-r2')"
                test-id="rn-link-r2"
                :disabled="Boolean(live.error)"
                :bound-part-number="boundParts.r2?.partNumber"
                @click="linkSlotToSelection('r2')"
              />
            </div>
            <div class="slot-inputs">
              <label class="calc-field">
                <span>{{ t('calculator.r2-resistance') }}</span>
                <span class="control">
                  <input
                    :value="parts.r2"
                    data-field="r2"
                    :aria-label="t('calculator.lower-resistor-r2')"
                    type="text"
                    inputmode="decimal"
                    @input="onPartInput('r2', ($event.target as HTMLInputElement).value)"
                  />
                  <select
                    :aria-label="t('calculator.r2-unit')"
                    :value="scales.r2"
                    @change="
                      changeScale(parts, 'r2', Number(($event.target as HTMLSelectElement).value))
                    "
                  >
                    <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                      u.label
                    }}</option>
                  </select>
                </span>
              </label>
              <div v-if="live.divider" class="slot-meta">
                <span
                  >{{ t('calculator.voltage') }}{{ formatVoltage(live.divider.r2VoltageV)
                  }}{{ t('calculator.power') }}{{ formatPower(live.divider.r2PowerW) }}</span
                >
                <span>{{
                  live.divider.r2PowerTier
                    ? t('calculator.recommended-standard-power-tier', {
                        tier: String(live.divider.r2PowerTier.standardPower)
                      })
                    : t('calculator.exceeds-typical-1-w-smd-rating')
                }}</span>
              </div>
            </div>
            <BoundPartBadge
              slot-key="r2"
              :binding="boundParts.r2"
              :decoupled-note="decoupledNotes.r2"
              @clear="clearBinding('r2')"
            />
          </div>
        </div>

        <!-- 限流电阻槽位 -->
        <div v-else-if="mode === 'current-limit'" class="slot-card" data-testid="rn-slot-rLimit">
          <div class="slot-head">
            <strong>{{ t('calculator.current-limiting-resistor-r') }}</strong>
            <div class="slot-head-actions">
              <button
                v-if="live.limit"
                type="button"
                class="chip-btn"
                data-testid="rn-adopt-limit"
                @click="adoptStandardResistance('rLimit', live.limit.standard.nominal)"
              >
                {{
                  t('calculator.adopt-standard-value', {
                    series: live.limit.standard.series,
                    value: formatResistance(live.limit.standard.nominal)
                  })
                }}
              </button>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.current-limiting-resistor-r')"
                test-id="rn-link-rLimit"
                :disabled="!live.limit"
                :bound-part-number="boundParts.rLimit?.partNumber"
                @click="linkSlotToSelection('rLimit')"
              />
            </div>
          </div>
          <div class="slot-inputs">
            <label class="calc-field">
              <span>{{ t('calculator.actual-selected-resistance') }}</span>
              <span class="control">
                <input
                  :value="parts.rLimit"
                  data-field="rLimit"
                  :aria-label="t('calculator.current-limiting-resistance')"
                  type="text"
                  inputmode="decimal"
                  @input="onPartInput('rLimit', ($event.target as HTMLInputElement).value)"
                />
                <select
                  :aria-label="t('calculator.current-limiting-resistance-unit')"
                  :value="scales.rLimit"
                  @change="
                    changeScale(parts, 'rLimit', Number(($event.target as HTMLSelectElement).value))
                  "
                >
                  <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                    u.label
                  }}</option>
                </select>
              </span>
            </label>
            <div v-if="live.limit" class="slot-meta">
              <span
                >{{ t('calculator.actual-current') }}{{ formatCurrent(live.limit.iActualA)
                }}{{ t('calculator.deviation-parenthesis')
                }}{{ formatFeedbackDeviation(live.limit.currentErrorPct) }}）</span
              >
              <span
                >{{ t('calculator.power-prefix') }}{{ formatPower(live.limit.powerW) }} ·
                {{
                  live.limit.powerTier
                    ? t('calculator.recommended-standard-power-tier', {
                        tier: String(live.limit.powerTier.standardPower)
                      })
                    : t('calculator.exceeds-typical-1-w-smd-rating')
                }}</span
              >
            </div>
          </div>
          <BoundPartBadge
            slot-key="rLimit"
            :binding="boundParts.rLimit"
            :decoupled-note="decoupledNotes.rLimit"
            @clear="clearBinding('rLimit')"
          />
        </div>

        <!-- 电流采样电阻槽位 -->
        <div v-else class="slot-card" data-testid="rn-slot-rSense">
          <div class="slot-head">
            <strong>{{ t('calculator.current-sense-resistor-rsense') }}</strong>
            <div class="slot-head-actions">
              <button
                v-if="live.sense"
                type="button"
                class="chip-btn"
                data-testid="rn-adopt-sense"
                @click="adoptStandardResistance('rSense', live.sense.standard.nominal)"
              >
                {{
                  t('calculator.adopt-standard-value', {
                    series: live.sense.standard.series,
                    value: formatResistance(live.sense.standard.nominal)
                  })
                }}
              </button>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.current-sense-resistor-rsense')"
                test-id="rn-link-rSense"
                :disabled="!live.sense"
                :bound-part-number="boundParts.rSense?.partNumber"
                @click="linkSlotToSelection('rSense')"
              />
            </div>
          </div>
          <div class="slot-inputs">
            <label class="calc-field">
              <span>{{ t('calculator.actual-sense-resistance') }}</span>
              <span class="control">
                <input
                  :value="parts.rSense"
                  data-field="rSense"
                  :aria-label="t('calculator.sense-resistance')"
                  type="text"
                  inputmode="decimal"
                  @input="onPartInput('rSense', ($event.target as HTMLInputElement).value)"
                />
                <select
                  :aria-label="t('calculator.sense-resistance-unit')"
                  :value="scales.rSense"
                  @change="
                    changeScale(parts, 'rSense', Number(($event.target as HTMLSelectElement).value))
                  "
                >
                  <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                    u.label
                  }}</option>
                </select>
              </span>
            </label>
            <div v-if="live.sense" class="slot-meta">
              <span>{{
                t('calculator.full-scale-sense-with-error', {
                  value: (live.sense.vSenseActualV * 1000).toFixed(2),
                  error: formatFeedbackDeviation(live.sense.voltageErrorPct)
                })
              }}</span>
              <span
                >{{ t('calculator.full-load-power') }}{{ formatPower(live.sense.powerW) }} ·
                {{
                  live.sense.powerTier
                    ? t('calculator.recommended-standard-power-tier', {
                        tier: String(live.sense.powerTier.standardPower)
                      })
                    : t('calculator.exceeds-typical-1-w-smd-rating')
                }}</span
              >
            </div>
          </div>
          <BoundPartBadge
            slot-key="rSense"
            :binding="boundParts.rSense"
            :decoupled-note="decoupledNotes.rSense"
            @clear="clearBinding('rSense')"
          />
        </div>
      </section>

      <section
        v-if="displayGroups.length"
        class="rn-result-section"
        :aria-label="t('calculator.calculation-summary')"
      >
        <CalcResultPanel :groups="displayGroups">
          <template #header-actions>
            <button
              type="button"
              class="chip-btn"
              data-testid="rn-copy-summary"
              @click="copyFullSummary"
            >
              {{ t('calculator.copy-full-results') }}
            </button>
          </template>
        </CalcResultPanel>
      </section>
    </div>
  </CalculatorPageLayout>
</template>

<style scoped src="./calculator-form-shared.css"></style>

<style scoped>
.rn-page {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  color: var(--el-text-color-primary);
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.derating-hint {
  margin: -4px 0 10px;
  font-size: 12px;
  color: var(--tool-wb-text-muted, var(--el-text-color-secondary));
}

.global-opts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}

.inline-opt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--el-text-color-regular);
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 10px 14px;
}

.control input,
.control select,
.inline-opt input,
.inline-opt select {
  min-height: 31px;
  padding: 3px 7px;
  font: inherit;
  font-size: 13px;
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
  box-sizing: border-box;
}

.short-input {
  width: 56px;
}

.slots-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
  gap: 10px;
}

.slot-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.slot-head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.chip-btn:hover {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.rn-result-section {
  display: grid;
  gap: 6px;
}

.notice.danger {
  padding: 9px 12px;
  font-size: 12.5px;
  color: var(--el-color-danger-dark-2, var(--el-color-danger));
  background: var(--el-color-danger-light-9);
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: var(--tool-radius-card);
}

.detail-body {
  margin-top: 10px;
}
</style>
