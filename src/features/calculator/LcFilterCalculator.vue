<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { calculatorError, calculatorText } from './calculator-language'
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, reactive } from 'vue'
import {
  calculateLc,
  calculateLcResponse,
  defaultLcInput,
  formatLcResponseFrequency,
  formatLcResult,
  type LcInput,
  type LcMode
} from '@/features/calculator/presentation/lc-filter'
import { formatSpecFormValue, quantizeESeries } from '@/features/calculator/presentation/e-series'
import { useCalcInputPanel, type PanelDraft } from './useCalcInputPanel'
import CalcInputPanel, { type InputField } from './CalcInputPanel.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import LcSchematic from './LcSchematic.vue'
import LcResponseChart from './LcResponseChart.vue'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type LinkageNavigator
} from '@/features/materials/calculator-linkage'
import {
  getCalculatorSessionDraft,
  saveCalculatorSessionDraft
} from './calculator-session-draft'

defineOptions({ name: 'LcFilterCalculator' })

const CALCULATOR_ID = 'lc-filter-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/lc-filter'
const instance = getCurrentInstance()

function currentNavigator(): LinkageNavigator | null {
  const router = instance?.appContext.config.globalProperties.$router as
    | { push?: LinkageNavigator }
    | undefined
  return typeof router?.push === 'function' ? (to) => router.push!(to) : null
}

const frequencyUnits = [
  { label: 'Hz', scale: 1 },
  { label: 'kHz', scale: 1e3 },
  { label: 'MHz', scale: 1e6 }
]
const inductanceUnits = [
  { label: 'nH', scale: 1e-9 },
  { label: 'μH', scale: 1e-6 },
  { label: 'mH', scale: 1e-3 },
  { label: 'H', scale: 1 }
]
const capacitanceUnits = [
  { label: 'pF', scale: 1e-12 },
  { label: 'nF', scale: 1e-9 },
  { label: 'μF', scale: 1e-6 },
  { label: 'mF', scale: 1e-3 }
]
const modeField: InputField = {
  key: 'mode',
  label: '计算目标',
  unit: '',
  type: 'select',
  options: [
    { label: '求特征频率 f₀', value: 'calc-fc' },
    { label: '求电感 L', value: 'calc-l' },
    { label: '求电容 C', value: 'calc-c' }
  ]
}
const lcFields = {
  fc: { key: 'fc', label: '特征频率 f₀', unit: 'kHz', unitOptions: frequencyUnits },
  l: { key: 'l', label: '电感 L', unit: 'μH', unitOptions: inductanceUnits },
  c: { key: 'c', label: '电容 C', unit: 'μF', unitOptions: capacitanceUnits }
}
const modeFields: Record<LcMode, InputField[]> = {
  'calc-fc': [lcFields.l, lcFields.c],
  'calc-l': [lcFields.fc, lcFields.c],
  'calc-c': [lcFields.fc, lcFields.l]
}
const loadModeField: InputField = {
  key: 'responseMode',
  label: '输出端',
  unit: '',
  type: 'select',
  options: [
    { label: '纯阻负载', value: 'on' },
    { label: '开路', value: 'off' }
  ]
}
const loadField: InputField = { key: 'loadResistance', label: '纯阻负载 R', unit: 'Ω' }
const presetFields = [modeField, ...Object.values(lcFields)]
const defaultLoad = 50
const base = defaultLcInput()
const defaults = {
  values: { mode: base.mode, fc: 100, l: 10, c: 0.1, responseMode: 'on', loadResistance: defaultLoad },
  unitScales: { fc: 1e3, l: 1e-6, c: 1e-6 }
}
const ui = reactive<Record<string, number | string>>({ ...defaults.values })
const unitScales = reactive<Record<string, number>>({ ...defaults.unitScales })
const mode = computed(() => ui.mode as LcMode)
const loaded = computed(() => ui.responseMode === 'on')
const fields = computed(() => [
  modeField,
  ...(modeFields[mode.value] ?? []),
  loadModeField,
  ...(loaded.value ? [loadField] : [])
])
const boundParts = reactive<Partial<Record<'l' | 'c', BoundCalculatorPart>>>({})
const decoupledNotes = reactive<Partial<Record<'l' | 'c', string>>>({})

function decoupleSlot(slot: 'l' | 'c', reason = '已手动修改参数，解除原厂料号绑定') {
  if (boundParts[slot]) {
    delete boundParts[slot]
    decoupledNotes[slot] = reason
  }
}

function onFieldEdit(key: string) {
  if (key === 'l' || key === 'c') decoupleSlot(key)
}

interface LcSessionDraft extends PanelDraft {
  boundParts: Partial<Record<'l' | 'c', BoundCalculatorPart>>
  decoupledNotes: Partial<Record<'l' | 'c', string>>
}

const {
  inputPanel, draftValid, readDraft, onUpdateModelValue, onUpdateUnitScales, onDraftValidity,
  presetStatus, hasPreset, canRestore, refreshPreset, savePreset, restorePreset, resetDefaults
} = useCalcInputPanel(ui, unitScales, persistLcDraft)

let draftReady = false

function persistLcDraft(): void {
  if (!draftReady) return
  saveCalculatorSessionDraft<LcSessionDraft>(CALCULATOR_ID, {
    ...readDraft(),
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  })
}

function resetLoad() {
  ui.responseMode = 'on'
  ui.loadResistance = defaultLoad
  delete boundParts.l
  delete boundParts.c
  delete decoupledNotes.l
  delete decoupledNotes.c
  persistLcDraft()
}

async function linkSlot(slot: 'l' | 'c') {
  const data = live.value.data
  if (!data) return
  const rawVal = slot === 'l' ? data.result.l : data.result.c
  const isComputedTarget =
    (slot === 'l' && mode.value === 'calc-l') || (slot === 'c' && mode.value === 'calc-c')
  const quantized = quantizeESeries(rawVal, 'E24')
  const targetVal = isComputedTarget && !quantized.exact ? quantized.nominal : rawVal
  const formatted = formatSpecFormValue(targetVal, slot === 'l' ? 'inductance' : 'capacitance')
  const rawFormatted = formatSpecFormValue(rawVal, slot === 'l' ? 'inductance' : 'capacitance')
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: 'LC 滤波器计算',
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: slot,
    slotLabel: slot === 'l' ? '滤波电感 L' : '滤波电容 C',
    category: slot === 'l' ? 'inductor' : 'mlcc',
    formFields: slot === 'l' ? { inductance: formatted } : { capacitance: formatted },
    expectedReverseFields:
      slot === 'l' ? ['inductance', 'dcr', 'isat', 'irms'] : ['capacitance', 'esr', 'voltage'],
    summaryNote:
      isComputedTarget && !quantized.exact
        ? `理论计算 ${rawFormatted}，已按 E24 量化为标准值 ${formatted}（偏差 ${quantized.errorPct.toFixed(2)}%）`
        : `${slot === 'l' ? '电感 L' : '电容 C'}：${formatted}`,
    advisoryNote:
      slot === 'c'
        ? '规格匹配按标称容值精确查找；实际高频/直流偏置下的有效容值请结合介质与耐压复核。'
        : undefined,
    snapshot: {
      calculatorId: CALCULATOR_ID,
      savedAt: Date.now(),
      conditions: { mode: ui.mode, fc: ui.fc, responseMode: ui.responseMode, loadResistance: ui.loadResistance },
      chip: {},
      parts: { l: ui.l, c: ui.c, unitScales: { ...unitScales } },
      boundParts: { ...boundParts }
    },
    navigator: currentNavigator()
  })
}

onMounted(() => {
  const snapshot = consumeCalculatorSnapshot(CALCULATOR_ID)
  let restoredRawDraft: LcSessionDraft | null = null
  let changed = false
  if (snapshot) {
    Object.assign(ui, snapshot.conditions)
    const savedParts = snapshot.parts as Record<string, unknown>
    if (savedParts.l !== undefined) ui.l = savedParts.l as number | string
    if (savedParts.c !== undefined) ui.c = savedParts.c as number | string
    if (savedParts.unitScales && typeof savedParts.unitScales === 'object') {
      Object.assign(unitScales, savedParts.unitScales)
    }
    Object.assign(boundParts, snapshot.boundParts)
    changed = true
  } else {
    const sessionDraft = getCalculatorSessionDraft<LcSessionDraft>(CALCULATOR_ID)
    if (sessionDraft) {
      Object.assign(ui, sessionDraft.values)
      Object.assign(unitScales, sessionDraft.unitScales)
      delete boundParts.l
      delete boundParts.c
      delete decoupledNotes.l
      delete decoupledNotes.c
      Object.assign(boundParts, sessionDraft.boundParts)
      Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
      restoredRawDraft = sessionDraft
    }
  }
  const returned = consumeSelectionReturn(CALCULATOR_ID)
  if (returned) {
    if (returned.slotKey === 'l' && returned.patch.inductanceH !== undefined) {
      if (ui.mode === 'calc-l') ui.mode = 'calc-fc'
      unitScales.l = returned.patch.inductanceH >= 1e-3 ? 1e-3 : 1e-6
      ui.l = Number((returned.patch.inductanceH / unitScales.l).toPrecision(5))
      boundParts.l = returned.binding
      delete decoupledNotes.l
      changed = true
    } else if (returned.slotKey === 'c' && returned.patch.capacitanceF !== undefined) {
      if (ui.mode === 'calc-c') ui.mode = 'calc-fc'
      unitScales.c = returned.patch.capacitanceF >= 1e-6 ? 1e-6 : 1e-9
      ui.c = Number((returned.patch.capacitanceF / unitScales.c).toPrecision(5))
      boundParts.c = returned.binding
      delete decoupledNotes.c
      changed = true
    }
  }
  if (changed && inputPanel.value) {
    inputPanel.value.applyExternalDraft({
      values: { ...ui },
      unitScales: { ...unitScales }
    })
  } else if (restoredRawDraft && inputPanel.value) {
    inputPanel.value.restoreRawDraft({
      values: { ...ui },
      textFields: restoredRawDraft.textFields,
      unitScales: { ...unitScales }
    })
  }
  draftReady = true
  persistLcDraft()
})

onBeforeUnmount(() => {
  persistLcDraft()
})
function si(key: string) {
  return Number(ui[key]) * (unitScales[key] ?? 1)
}
function readInput(): LcInput {
  return {
    mode: mode.value,
    fc: mode.value === 'calc-fc' ? 0 : si('fc'),
    l: mode.value === 'calc-l' ? 0 : si('l'),
    c: mode.value === 'calc-c' ? 0 : si('c'),
    z: base.z
  }
}
function formatGain(gain: number): string {
  const text = gain !== 0 && Math.abs(gain) < 0.001 ? gain.toExponential(3) : gain.toFixed(3)
  return text + ' dB'
}

const live = computed(() => {
  if (!draftValid.value) return { data: null, error: '请补全或修正当前输入' }
  try {
    const result = calculateLc(readInput())
    const groups = formatLcResult(result)
    const resistance = loaded.value ? si('loadResistance') : null
    const response = resistance === null ? null : calculateLcResponse(result, resistance)
    const characteristic = formatLcResponseFrequency(result.fc)
    const halfPower = response ? formatLcResponseFrequency(response.cutoffFrequency) : '—'
    const gain = response ? formatGain(response.gainAt20kHz) : '—'
    if (response) {
      groups.push({
        title: '纯阻负载下的理想频响',
        items: [
          { label: '负载电阻', value: resistance + ' Ω', unit: '' },
          { label: '半功率点（−3 dB）', value: halfPower, unit: '' },
          { label: '20 kHz 增益', value: gain, unit: '' }
        ]
      })
    }
    return {
      data: { result, response, resistance, characteristic, halfPower, gain, groups },
      error: ''
    }
  } catch (error) {
    return { data: null, error: calculatorError(error) }
  }
})
</script>

<template>
  <CalculatorPageLayout :title="tr('LC 滤波器计算', 'LC filter calculator')">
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
    <div class="lc-workbench">
      <LcSchematic
        :mode="mode"
        :result="live.data?.result ?? null"
        :show-load="loaded"
        :resistance="live.data?.resistance ?? null"
        @focus-field="inputPanel?.focusField($event)"
      />
      <CalcInputPanel
        ref="inputPanel"
        live
        hide-presets
        :fields="fields"
        :persisted-fields="presetFields"
        :model-value="ui"
        :unit-scales="unitScales"
        :defaults="defaults"
        @update:model-value="onUpdateModelValue"
        @update:unit-scales="onUpdateUnitScales"
        @draft-validity="onDraftValidity"
        @field-edit="onFieldEdit"
        @preset-restored="resetLoad"
        @reset-defaults="resetLoad"
      />
      <p
        v-if="live.error"
        class="notice warning"
        role="status"
        data-testid="calculator-validity-error"
      >
        {{ calculatorText(live.error) }}
      </p>
      <dl class="readouts" :aria-label="tr('关键结果', 'Key results')">
        <div>
          <dt>{{ tr('LC 特征频率 f₀', 'LC characteristic frequency f₀') }}</dt>
          <dd data-result="f0">{{ live.data?.characteristic ?? '—' }}</dd>
          <dd class="readout-note">{{ tr('由 L 和 C 决定', 'Determined by L and C') }}</dd>
        </div>
        <div>
          <dt>{{ tr('半功率点（−3 dB）', 'Half-power point (−3 dB)') }}</dt>
          <dd data-result="half-power">{{ live.data?.halfPower ?? '—' }}</dd>
          <dd class="readout-note">{{ tr('相对低频增益', 'Relative to low-frequency gain') }}</dd>
        </div>
        <div>
          <dt>{{ tr('20 kHz 增益', '20 kHz gain') }}</dt>
          <dd data-result="gain-at-20khz">{{ live.data?.gain ?? '—' }}</dd>
        </div>
      </dl>
      <section class="lc-linkage" :aria-label="tr('元件选型联动', 'Component selection')">
        <span class="lc-linkage-title">{{ tr('外围元件联动选型', 'Select peripheral components') }}</span>
        <div class="lc-linkage-actions">
          <CalcLinkButton
            variant="bar"
            :slot-label="tr('电感 L', 'Inductor L')"
            test-id="lc-link-l"
            :disabled="!live.data"
            :bound-part-number="boundParts.l?.partNumber"
            @click="linkSlot('l')"
          />
          <CalcLinkButton
            variant="bar"
            :slot-label="tr('电容 C', 'Capacitor C')"
            test-id="lc-link-c"
            :disabled="!live.data"
            :bound-part-number="boundParts.c?.partNumber"
            @click="linkSlot('c')"
          />
        </div>
        <BoundPartBadge slot-key="l" :slot-label="tr('电感 L', 'Inductor L')" :binding="boundParts.l" :decoupled-note="decoupledNotes.l" @clear="delete boundParts.l" />
        <BoundPartBadge slot-key="c" :slot-label="tr('电容 C', 'Capacitor C')" :binding="boundParts.c" :decoupled-note="decoupledNotes.c" @clear="delete boundParts.c" />
      </section>
      <LcResponseChart v-if="live.data?.response" :response="live.data.response" />
      <p v-else-if="live.data && !loaded" class="notice" data-testid="lc-open-load">
        {{ tr('开路时可互算 L、C 和 f₀。选择纯阻负载可查看理想幅频曲线与半功率点。', 'With an open load, calculate any of L, C and f₀. Choose a resistive load for the ideal response and half-power point.') }}
      </p>
      <details class="details">
        <summary>{{ tr('详细计算与模型', 'Detailed calculation and model') }}</summary>
        <div class="details-body">
          <CalcResultPanel v-if="live.data" :groups="live.data.groups" />
          <p
            >{{ tr('模型采用理想电压源，串联 L，C 与纯阻负载并联。实际频率响应受负载阻抗和元件损耗影响。', 'The model assumes an ideal voltage source, series L and C in parallel with a resistive load. Actual response depends on load impedance and component losses.') }}</p
          >
          <p
            >{{ tr('特征频率 f₀ = 1/(2π√LC)。半功率点由频响曲线与 −3.01 dB 相交得到。预设保存计算目标及 L、C、f₀ 原值和单位，恢复后负载回到 50 Ω。', 'Characteristic frequency f₀ = 1/(2π√LC). The half-power point is the intersection with −3.01 dB. Presets retain the target, values and units of L, C and f₀; restoring resets the load to 50 Ω.') }}</p
          >
        </div>
      </details>
    </div>
  </CalculatorPageLayout>
</template>

<style scoped>
.lc-workbench {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  min-width: 0;
  margin-top: 14px;
  container: lc-workbench / inline-size;
}

.lc-linkage {
  display: grid;
  padding: 10px 12px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
  gap: 8px;
}

.lc-linkage-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.lc-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.lc-workbench :deep(.calc-input-panel) {
  padding: 12px;
}

.lc-workbench :deep(.calc-input-grid) {
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 10px;
}

.readouts,
.details {
  min-width: 0;
  margin: 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
}

.readouts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.readouts > div {
  display: grid;
  align-content: start;
  gap: 3px;
  min-width: 0;
  padding: 10px 12px;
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

.readouts .readout-note,
.notice,
.details p {
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-regular);
}

.notice {
  padding: 3px 2px;
  margin: 0;
}

.notice.warning {
  color: var(--el-color-warning-dark-2, #8c5212);
}

.details summary {
  padding: 10px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.details-body {
  padding: 0 12px 12px;
}

@container lc-workbench (max-width: 425px) {
  .lc-workbench :deep(.calc-input-grid) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .lc-workbench :deep(.input-item[data-field='mode']) {
    grid-column: 1 / -1;
  }

  .readouts > div {
    padding: 8px;
  }

  .readouts dd {
    font-size: 15px;
  }

  .readouts .readout-note {
    font-size: 11px;
  }
}
</style>
