<script setup lang="ts">
import { currentUnits } from './calculator-units'
import { t } from '@/composables/useLocale'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import { LDO_VFB_PRESETS_V } from '@/features/calculator/presentation/ldo'
import {
  formatPower,
  formatResistance,
  formatVoltage
} from '@/features/calculator/presentation/common'
import { formatFeedbackDeviation } from '@/features/calculator/presentation/selection-display'
import { useLdoCalculator } from './useLdoCalculator'
defineOptions({ name: 'LdoCalculator' })
const {
  capUnits,
  resUnits,
  iqUnits,
  conditions,
  chip,
  parts,
  scales,
  linkedFb,
  boundParts,
  decoupledNotes,
  clearBinding,
  updateFeedbackPair,
  setMode,
  setVfbPreset,
  onConditionInput,
  onChipInput,
  onPartInput,
  changeScale,
  presetStatus,
  hasPreset,
  canRestore,
  refreshPreset,
  savePreset,
  restorePreset,
  live,
  linkSlotToSelection,
  resetDefaultsAndDraft
} = useLdoCalculator()
</script>

<template>
  <CalculatorPageLayout
    :title="t('calculator.ldo-power-and-thermal-calculator')"
    :subtitle="
      t('calculator.fixed-or-adjustable-output-dropout-and-junction-checks-resistor-capacitor')
    "
  >
    <template #header-extra>
      <CalcPresetMenu
        :status="presetStatus"
        :has-preset="hasPreset"
        :can-restore="canRestore"
        @open="refreshPreset"
        @save="savePreset"
        @restore="restorePreset"
        @reset="resetDefaultsAndDraft"
      />
    </template>
    <div class="ldo-page">
      <!-- 第一层：系统工况 -->
      <section
        class="calc-card"
        :aria-label="t('calculator.system-operating-conditions')"
        data-testid="ldo-layer-conditions"
      >
        <div class="card-head">
          <h3>{{ t('calculator.1-operating-conditions') }}</h3>
        </div>
        <div class="field-grid">
          <label class="calc-field">
            <span>{{ t('calculator.input-voltage-vin') }}</span>
            <span class="control">
              <input
                :value="conditions.vin"
                data-field="vin"
                :aria-label="t('calculator.input-voltage-vin')"
                type="text"
                inputmode="decimal"
                @input="onConditionInput('vin', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.target-output-vout') }}</span>
            <span class="control">
              <input
                :value="conditions.vout"
                data-field="vout"
                :aria-label="t('calculator.target-output-vout')"
                type="text"
                inputmode="decimal"
                @input="onConditionInput('vout', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.load-current-iout') }}</span>
            <span class="control">
              <input
                :value="conditions.iout"
                data-field="iout"
                :aria-label="t('calculator.load-current-iout')"
                type="text"
                inputmode="decimal"
                @input="onConditionInput('iout', ($event.target as HTMLInputElement).value)"
              />
              <select
                :aria-label="t('calculator.load-current-unit')"
                :value="scales.iout"
                @change="
                  changeScale(
                    conditions,
                    'iout',
                    Number(($event.target as HTMLSelectElement).value)
                  )
                "
              >
                <option v-for="u in currentUnits" :key="u.scale" :value="u.scale">{{
                  u.label
                }}</option>
              </select>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.ambient-temperature-ta') }}</span>
            <span class="control">
              <input
                :value="conditions.ta"
                data-field="ta"
                :aria-label="t('calculator.ambient-temperature-ta')"
                type="text"
                inputmode="decimal"
                @input="onConditionInput('ta', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">°C</span>
            </span>
          </label>
        </div>
      </section>

      <!-- 第二层：芯片参数（预留后期芯片导入） -->
      <section
        class="calc-card"
        :aria-label="t('calculator.ic-parameters')"
        data-testid="ldo-layer-chip"
      >
        <div class="card-head">
          <h3>{{ t('calculator.2-ic-parameters') }}</h3>
          <div class="mode-switch" role="tablist" :aria-label="t('calculator.ldo-output-mode')">
            <button
              type="button"
              role="tab"
              :aria-selected="chip.mode === 'fixed'"
              data-testid="ldo-mode-fixed"
              @click="setMode('fixed')"
            >
              {{ t('calculator.fixed-output') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="chip.mode === 'adjustable'"
              data-testid="ldo-mode-adjustable"
              @click="setMode('adjustable')"
            >
              {{ t('calculator.adjustable-output-fb') }}
            </button>
          </div>
        </div>
        <div class="field-grid">
          <label class="calc-field">
            <span>{{ t('calculator.dropout-voltage-vdropout') }}</span>
            <span class="control">
              <input
                :value="chip.vdropout"
                data-field="vdropout"
                :aria-label="t('calculator.dropout-voltage-vdropout')"
                type="text"
                inputmode="decimal"
                @input="onChipInput('vdropout', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">V</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.quiescent-current-iq') }}</span>
            <span class="control">
              <input
                :value="chip.iq"
                data-field="iq"
                :aria-label="t('calculator.quiescent-current-iq')"
                type="text"
                inputmode="decimal"
                @input="onChipInput('iq', ($event.target as HTMLInputElement).value)"
              />
              <select
                :aria-label="t('calculator.quiescent-current-unit')"
                :value="scales.iq"
                @change="
                  changeScale(chip, 'iq', Number(($event.target as HTMLSelectElement).value))
                "
              >
                <option v-for="u in iqUnits" :key="u.scale" :value="u.scale">{{ u.label }}</option>
              </select>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.thermal-resistance-r-ja') }}</span>
            <span class="control">
              <input
                :value="chip.rThetaJa"
                data-field="rThetaJa"
                :aria-label="t('calculator.thermal-resistance-r-ja')"
                type="text"
                inputmode="decimal"
                @input="onChipInput('rThetaJa', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">°C/W</span>
            </span>
          </label>
          <label class="calc-field">
            <span>{{ t('calculator.maximum-junction-temperature-tj-max') }}</span>
            <span class="control">
              <input
                :value="chip.tjMax"
                data-field="tjMax"
                :aria-label="t('calculator.maximum-junction-temperature-tj-max')"
                type="text"
                inputmode="decimal"
                @input="onChipInput('tjMax', ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">°C</span>
            </span>
          </label>
          <div
            v-if="chip.mode === 'adjustable'"
            class="calc-field vfb-field"
            data-testid="ldo-vfb-section"
          >
            <span>{{ t('calculator.feedback-reference-vfb') }}</span>
            <div class="vfb-row">
              <span class="control">
                <input
                  :value="chip.vfb"
                  data-field="vfb"
                  :aria-label="t('calculator.feedback-reference-vfb')"
                  type="text"
                  inputmode="decimal"
                  @input="onChipInput('vfb', ($event.target as HTMLInputElement).value)"
                />
                <span class="unit">V</span>
              </span>
              <div class="preset-chips">
                <button
                  v-for="v in LDO_VFB_PRESETS_V"
                  :key="v"
                  type="button"
                  class="chip-btn"
                  :aria-pressed="Number(chip.vfb) === v"
                  @click="setVfbPreset(v)"
                >
                  {{ v }}V
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 核心校核状态与读数 -->
      <div
        v-if="live.error"
        class="notice danger"
        role="status"
        data-testid="calculator-validity-error"
      >
        {{ live.error }}
      </div>
      <template v-else-if="live.data">
        <div
          v-if="!live.data.result.dropoutOk"
          class="notice danger"
          role="alert"
          data-testid="ldo-dropout-warning"
        >
          {{
            t('calculator.insufficient-headroom-vin-vout-below-vdropout-shortfall', {
              value: String(formatVoltage(live.data.result.headroomV)),
              value2: String(formatVoltage(Math.abs(live.data.result.dropoutMarginV)))
            })
          }}
        </div>
        <div
          v-if="live.data.result.thermalStatus !== 'safe'"
          class="notice"
          :class="live.data.result.thermalStatus === 'over-limit' ? 'danger' : 'warning'"
          role="alert"
          data-testid="ldo-thermal-warning"
        >
          {{
            live.data.result.thermalStatus === 'over-limit'
              ? t('calculator.junction-temperature-exceeds-limit-estimated-tj-c-tj-max-c', {
                  value: String(live.data.result.tjEstimatedC.toFixed(1)),
                  tjMax: String(live.data.input.chip.tjMax)
                })
              : t('calculator.low-thermal-margin-estimated-tj-c-only-c-below-tj', {
                  value: String(live.data.result.tjEstimatedC.toFixed(1)),
                  value2: String(live.data.result.tjMarginC.toFixed(1))
                })
          }}
        </div>

        <dl
          class="readouts"
          :aria-label="t('calculator.key-thermal-and-electrical-readings')"
          data-testid="ldo-readouts"
        >
          <div data-result="power">
            <dt>{{ t('calculator.total-dissipation-pd') }}</dt>
            <dd>{{ formatPower(live.data.result.totalPowerW) }}</dd>
            <dd class="note"
              >{{ t('calculator.limit') }}{{ formatPower(live.data.result.maxAllowablePowerW) }}</dd
            >
          </div>
          <div data-result="tj">
            <dt>{{ t('calculator.estimated-junction-temperature-tj') }}</dt>
            <dd>{{ live.data.result.tjEstimatedC.toFixed(1) }} °C</dd>
            <dd class="note"
              >{{ t('calculator.rise') }}{{ live.data.result.tempRiseC.toFixed(1) }} °C</dd
            >
          </div>
          <div data-result="headroom">
            <dt>{{ t('calculator.available-headroom') }}</dt>
            <dd>{{ formatVoltage(live.data.result.headroomV) }}</dd>
            <dd class="note">{{
              live.data.result.dropoutOk
                ? t('calculator.meets-vdropout')
                : t('calculator.below-vdropout')
            }}</dd>
          </div>
          <div data-result="vout-actual">
            <dt>{{
              chip.mode === 'adjustable'
                ? t('calculator.recalculated-output-voltage')
                : t('calculator.fixed-output-voltage')
            }}</dt>
            <dd>{{ formatVoltage(live.data.result.effectiveVout) }}</dd>
            <dd v-if="live.data.result.feedback" class="note">
              {{ t('calculator.deviation') }}
              {{ formatFeedbackDeviation(live.data.result.feedback.deviation) }}
            </dd>
          </div>
        </dl>
      </template>

      <!-- 第三层：外围元件槽位与双向联动 -->
      <section
        class="calc-card"
        :aria-label="t('calculator.peripheral-component-slots')"
        data-testid="ldo-layer-parts"
      >
        <div class="card-head">
          <h3>{{ t('calculator.3-peripheral-components-and-selection') }}</h3>
          <label v-if="chip.mode === 'adjustable'" class="lock-toggle">
            <input type="checkbox" v-model="linkedFb" @change="updateFeedbackPair" />
            {{ t('calculator.lock-target-voltage-e96-auto-pair') }}
          </label>
        </div>

        <div
          class="slots-grid"
          data-testid="ldo-slots-grid"
          :data-layout="chip.mode === 'fixed' ? 'two-column' : 'two-by-two'"
        >
          <!-- Cin -->
          <div class="slot-card" data-testid="ldo-slot-cin">
            <div class="slot-head">
              <strong>{{ t('calculator.input-capacitor-cin') }}</strong>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.input-capacitor-cin')"
                test-id="ldo-link-cin"
                :disabled="!live.data"
                :bound-part-number="boundParts.cin?.partNumber"
                @click="linkSlotToSelection('cin')"
              />
            </div>
            <div class="slot-inputs">
              <label class="calc-field">
                <span>{{ t('calculator.nominal-capacitance-label') }}</span>
                <span class="control">
                  <input
                    :value="parts.cin"
                    data-field="cin"
                    :aria-label="t('calculator.input-capacitor-cin')"
                    type="text"
                    inputmode="decimal"
                    @input="onPartInput('cin', 'cin', ($event.target as HTMLInputElement).value)"
                  />
                  <select
                    :aria-label="t('calculator.input-capacitor-unit')"
                    :value="scales.cin"
                    @change="
                      changeScale(parts, 'cin', Number(($event.target as HTMLSelectElement).value))
                    "
                  >
                    <option v-for="u in capUnits" :key="u.scale" :value="u.scale">{{
                      u.label
                    }}</option>
                  </select>
                </span>
              </label>
              <label class="calc-field">
                <span>{{ t('calculator.voltage-rating-check-optional') }}</span>
                <span class="control">
                  <input
                    :value="parts.cinVoltageV"
                    data-field="cinVoltageV"
                    :aria-label="t('calculator.cin-voltage-rating')"
                    type="text"
                    inputmode="decimal"
                    :placeholder="
                      live.data?.result.cinRecommendedVoltageV
                        ? t('calculator.recommended', {
                            cinRecommendedVoltageV: String(live.data.result.cinRecommendedVoltageV)
                          })
                        : t('calculator.optional-field')
                    "
                    @input="
                      onPartInput('cin', 'cinVoltageV', ($event.target as HTMLInputElement).value)
                    "
                  />
                  <span class="unit">V</span>
                </span>
              </label>
            </div>
            <BoundPartBadge
              slot-key="cin"
              :binding="boundParts.cin"
              :decoupled-note="decoupledNotes.cin"
              @clear="clearBinding('cin')"
            />
          </div>

          <!-- Cout -->
          <div class="slot-card" data-testid="ldo-slot-cout">
            <div class="slot-head">
              <strong>{{ t('calculator.output-capacitor-cout') }}</strong>
              <CalcLinkButton
                variant="slot"
                :slot-label="t('calculator.output-capacitor-cout')"
                test-id="ldo-link-cout"
                :disabled="!live.data"
                :bound-part-number="boundParts.cout?.partNumber"
                @click="linkSlotToSelection('cout')"
              />
            </div>
            <div class="slot-inputs">
              <label class="calc-field">
                <span>{{ t('calculator.nominal-capacitance-label') }}</span>
                <span class="control">
                  <input
                    :value="parts.cout"
                    data-field="cout"
                    :aria-label="t('calculator.output-capacitor-cout')"
                    type="text"
                    inputmode="decimal"
                    @input="onPartInput('cout', 'cout', ($event.target as HTMLInputElement).value)"
                  />
                  <select
                    :aria-label="t('calculator.output-capacitor-unit')"
                    :value="scales.cout"
                    @change="
                      changeScale(parts, 'cout', Number(($event.target as HTMLSelectElement).value))
                    "
                  >
                    <option v-for="u in capUnits" :key="u.scale" :value="u.scale">{{
                      u.label
                    }}</option>
                  </select>
                </span>
              </label>
              <label class="calc-field">
                <span>{{ t('calculator.voltage-rating-check-optional') }}</span>
                <span class="control">
                  <input
                    :value="parts.coutVoltageV"
                    data-field="coutVoltageV"
                    :aria-label="t('calculator.cout-voltage-rating')"
                    type="text"
                    inputmode="decimal"
                    :placeholder="
                      live.data?.result.coutRecommendedVoltageV
                        ? t('calculator.recommended-ldo-calculator', {
                            coutRecommendedVoltageV: String(
                              live.data.result.coutRecommendedVoltageV
                            )
                          })
                        : t('calculator.optional-field')
                    "
                    @input="
                      onPartInput('cout', 'coutVoltageV', ($event.target as HTMLInputElement).value)
                    "
                  />
                  <span class="unit">V</span>
                </span>
              </label>
            </div>
            <BoundPartBadge
              slot-key="cout"
              :binding="boundParts.cout"
              :decoupled-note="decoupledNotes.cout"
              @clear="clearBinding('cout')"
            />
          </div>

          <!-- 可调模式 FB 分压电阻区（固定模式完全隐藏） -->
          <template v-if="chip.mode === 'adjustable'">
            <div class="slot-card" data-testid="ldo-fb-section">
              <div class="slot-head">
                <strong>{{ t('calculator.upper-feedback-resistor-rt-to-vout') }}</strong>
                <CalcLinkButton
                  variant="slot"
                  :slot-label="t('calculator.upper-feedback-resistor-rt')"
                  test-id="ldo-link-rt"
                  :disabled="!live.data"
                  :bound-part-number="boundParts.rt?.partNumber"
                  @click="linkSlotToSelection('rt')"
                />
              </div>
              <div class="slot-inputs">
                <label class="calc-field">
                  <span>{{ t('calculator.rt-resistance') }}</span>
                  <span class="control">
                    <input
                      :value="parts.rt"
                      data-field="rt"
                      :aria-label="t('calculator.upper-feedback-resistor-rt')"
                      type="text"
                      inputmode="decimal"
                      @input="onPartInput('rt', 'rt', ($event.target as HTMLInputElement).value)"
                    />
                    <select
                      :aria-label="t('calculator.rt-unit')"
                      :value="scales.rt"
                      @change="
                        changeScale(parts, 'rt', Number(($event.target as HTMLSelectElement).value))
                      "
                    >
                      <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                        u.label
                      }}</option>
                    </select>
                  </span>
                </label>
                <div v-if="live.data?.result.feedback" class="slot-meta">
                  <span
                    >{{ t('calculator.nominal')
                    }}{{ formatResistance(live.data.result.feedback.rt) }}</span
                  >
                  <span v-if="live.data.result.rtPowerTier">
                    {{ t('calculator.2-derated-rating')
                    }}{{ live.data.result.rtPowerTier.standardPower }}
                  </span>
                </div>
              </div>
              <BoundPartBadge
                slot-key="rt"
                :binding="boundParts.rt"
                :decoupled-note="decoupledNotes.rt"
                @clear="clearBinding('rt')"
              />
            </div>

            <div class="slot-card" data-testid="ldo-slot-rb">
              <div class="slot-head">
                <strong>{{ t('calculator.lower-feedback-resistor-rb-to-ground') }}</strong>
                <CalcLinkButton
                  variant="slot"
                  :slot-label="t('calculator.lower-feedback-resistor-rb')"
                  test-id="ldo-link-rb"
                  :disabled="!live.data"
                  :bound-part-number="boundParts.rb?.partNumber"
                  @click="linkSlotToSelection('rb')"
                />
              </div>
              <div class="slot-inputs">
                <label class="calc-field">
                  <span>{{ t('calculator.rb-resistance') }}</span>
                  <span class="control">
                    <input
                      :value="parts.rb"
                      data-field="rb"
                      :aria-label="t('calculator.lower-feedback-resistor-rb')"
                      type="text"
                      inputmode="decimal"
                      @input="onPartInput('rb', 'rb', ($event.target as HTMLInputElement).value)"
                    />
                    <select
                      :aria-label="t('calculator.rb-unit')"
                      :value="scales.rb"
                      @change="
                        changeScale(parts, 'rb', Number(($event.target as HTMLSelectElement).value))
                      "
                    >
                      <option v-for="u in resUnits" :key="u.scale" :value="u.scale">{{
                        u.label
                      }}</option>
                    </select>
                  </span>
                </label>
                <div v-if="live.data?.result.feedback" class="slot-meta">
                  <span
                    >{{ t('calculator.nominal')
                    }}{{ formatResistance(live.data.result.feedback.rb) }}</span
                  >
                  <span v-if="live.data.result.rbPowerTier">
                    {{ t('calculator.2-derated-rating')
                    }}{{ live.data.result.rbPowerTier.standardPower }}
                  </span>
                </div>
              </div>
              <BoundPartBadge
                slot-key="rb"
                :binding="boundParts.rb"
                :decoupled-note="decoupledNotes.rb"
                @clear="clearBinding('rb')"
              />
            </div>
          </template>
        </div>
      </section>

      <details class="details">
        <summary>{{ t('calculator.detailed-calculation-and-notes') }}</summary>
        <div class="detail-body">
          <CalcResultPanel v-if="live.data" :groups="live.data.groups" />
        </div>
      </details>
    </div>
  </CalculatorPageLayout>
</template>

<style scoped src="./calculator-form-shared.css"></style>

<style scoped>
.ldo-page {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  color: var(--el-text-color-primary);
  container-type: inline-size;
  container-name: ldo-page;
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px 14px;
}

.vfb-field {
  grid-column: span 2;
}

.vfb-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.control input,
.control select {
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

.preset-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.chip-btn[aria-pressed='true'],
.chip-btn:hover {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.notice {
  padding: 9px 12px;
  font-size: 12.5px;
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-card);
}

.notice.warning {
  color: var(--el-color-warning-dark-2, var(--el-color-warning));
  background: var(--el-color-warning-light-9);
  border-color: var(--el-color-warning-light-5);
}

.notice.danger {
  color: var(--el-color-danger-dark-2, var(--el-color-danger));
  background: var(--el-color-danger-light-9);
  border-color: var(--el-color-danger-light-5);
}

.readouts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin: 0;
}

.readouts > div {
  padding: 10px 12px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
}

.readouts dt {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.readouts dd {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 600;
}

.readouts dd.note {
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}

.slots-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@container ldo-page (max-width: 640px) {
  .slots-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.slot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.detail-body {
  display: grid;
  gap: 10px;
  margin-top: 10px;
}
</style>
