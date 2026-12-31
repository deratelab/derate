<script setup lang="ts">
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { capacitanceUnits, frequencyUnits, inductanceUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { calculatorError } from './calculator-error'
import { computed, onMounted, reactive } from 'vue'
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
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart
} from '@/features/materials/calculator-linkage'
import {
  restoreCalculatorContext,
  syncRestoredPanel,
  type PanelSnapshotUi
} from './calculator-restoration'

defineOptions({ name: 'LcFilterCalculator' })

const CALCULATOR_ID = 'lc-filter-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/lc-filter'

const currentNavigator = useCalculatorLinkage()

const modeField: InputField = {
  key: 'mode',
  get label() {
    return t('calculator.calculation-target')
  },
  unit: '',
  type: 'select',
  options: [
    {
      get label() {
        return t('calculator.calculate-characteristic-frequency-f0')
      },
      value: 'calc-fc'
    },
    {
      get label() {
        return t('calculator.calculate-inductance-l')
      },
      value: 'calc-l'
    },
    {
      get label() {
        return t('calculator.calculate-capacitance-c')
      },
      value: 'calc-c'
    }
  ]
}
const lcFields = {
  fc: {
    key: 'fc',
    get label() {
      return t('calculator.characteristic-frequency-f0')
    },
    unit: 'kHz',
    unitOptions: frequencyUnits
  },
  l: {
    key: 'l',
    get label() {
      return t('calculator.inductor-l')
    },
    unit: 'μH',
    unitOptions: inductanceUnits
  },
  c: {
    key: 'c',
    get label() {
      return t('calculator.capacitor-c')
    },
    unit: 'μF',
    unitOptions: capacitanceUnits
  }
}
const modeFields: Record<LcMode, InputField[]> = {
  'calc-fc': [lcFields.l, lcFields.c],
  'calc-l': [lcFields.fc, lcFields.c],
  'calc-c': [lcFields.fc, lcFields.l]
}
const loadModeField: InputField = {
  key: 'responseMode',
  get label() {
    return t('calculator.output')
  },
  unit: '',
  type: 'select',
  options: [
    {
      get label() {
        return t('calculator.resistive-load')
      },
      value: 'on'
    },
    {
      get label() {
        return t('calculator.open-circuit')
      },
      value: 'off'
    }
  ]
}
const loadField: InputField = {
  key: 'loadResistance',
  get label() {
    return t('calculator.resistive-load-r')
  },
  unit: 'Ω'
}
const presetFields = [modeField, ...Object.values(lcFields)]
const defaultLoad = 50
const base = defaultLcInput()
const defaults = {
  values: {
    mode: base.mode,
    fc: 100,
    l: 10,
    c: 0.1,
    responseMode: 'on',
    loadResistance: defaultLoad
  },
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
const decoupledNotes = reactive<Partial<Record<'l' | 'c', PlainLocaleMessageKey>>>({})

const { decoupleSlot } = calculatorBindingActions(boundParts, decoupledNotes)

function onFieldEdit(key: string) {
  if (key === 'l' || key === 'c') decoupleSlot(key)
}

interface LcSessionDraft extends PanelDraft {
  boundParts: Partial<Record<'l' | 'c', BoundCalculatorPart>>
  decoupledNotes: Partial<Record<'l' | 'c', PlainLocaleMessageKey>>
}

const {
  inputPanel,
  draftValid,
  readDraft,
  presetStatus,
  hasPreset,
  canRestore,
  refreshPreset,
  savePreset,
  restorePreset,
  resetDefaults
} = useCalcInputPanel(
  ui,
  unitScales,
  persistLcDraft,
  () => ({ fields: fields.value, persistedFields: presetFields, defaults }),
  { onFieldEdit, onPresetRestored: resetLoad, onResetDefaults: resetLoad }
)

const draftSession = useCalculatorSessionDraft<LcSessionDraft>(
  () => CALCULATOR_ID,
  () => {
    return {
      ...readDraft(),
      boundParts: { ...boundParts },
      decoupledNotes: { ...decoupledNotes }
    }
  },
  []
)
function persistLcDraft(): void {
  draftSession.persist()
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
    calculatorName: () => t('calculator.lc-filter-calculator'),
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: slot,
    slotLabel: () =>
      slot === 'l'
        ? t('calculator.linkage-filter-inductor')
        : t('calculator.linkage-filter-capacitor'),
    category: slot === 'l' ? 'inductor' : 'mlcc',
    formFields: slot === 'l' ? { inductance: formatted } : { capacitance: formatted },
    expectedReverseFields:
      slot === 'l' ? ['inductance', 'dcr', 'isat', 'irms'] : ['capacitance', 'esr', 'voltage'],
    summaryNote: () =>
      isComputedTarget && !quantized.exact
        ? t('calculator.linkage-quantized-lc', {
            original: rawFormatted,
            value: formatted,
            error: quantized.errorPct.toFixed(2)
          })
        : t('calculator.linkage-label-value', {
            label: slot === 'l' ? t('calculator.inductor-l') : t('calculator.capacitor-c'),
            value: formatted
          }),
    advisoryNote: slot === 'c' ? () => t('calculator.linkage-lc-cap-advice') : undefined,
    snapshot: {
      calculatorId: CALCULATOR_ID,
      savedAt: Date.now(),
      conditions: {
        mode: ui.mode,
        fc: ui.fc,
        responseMode: ui.responseMode,
        loadResistance: ui.loadResistance
      },
      chip: {},
      parts: { l: ui.l, c: ui.c, unitScales: { ...unitScales } },
      boundParts: { ...boundParts },
      ui: { panelDraft: readDraft(), decoupledNotes: { ...decoupledNotes } }
    },
    navigator: currentNavigator()
  })
}

onMounted(() =>
  draftSession.restore(() => {
    let raw: PanelDraft | undefined
    let restored = false
    const updatedFields: string[] = []
    const restoreBindings = (
      parts: LcSessionDraft['boundParts'],
      notes?: LcSessionDraft['decoupledNotes']
    ) => {
      delete boundParts.l
      delete boundParts.c
      delete decoupledNotes.l
      delete decoupledNotes.c
      Object.assign(boundParts, parts)
      Object.assign(decoupledNotes, notes)
    }
    restoreCalculatorContext<LcSessionDraft>({
      calculatorId: CALCULATOR_ID,
      draftKey: CALCULATOR_ID,
      restoreSnapshot(snapshot) {
        Object.assign(ui, snapshot.conditions)
        const savedParts = snapshot.parts as Record<string, unknown>
        if (savedParts.l !== undefined) ui.l = savedParts.l as number | string
        if (savedParts.c !== undefined) ui.c = savedParts.c as number | string
        if (savedParts.unitScales && typeof savedParts.unitScales === 'object')
          Object.assign(unitScales, savedParts.unitScales)
        const snapshotUi = snapshot.ui as PanelSnapshotUi<'l' | 'c'> | undefined
        raw = snapshotUi?.panelDraft
        if (raw) {
          Object.assign(ui, raw.values)
          Object.assign(unitScales, raw.unitScales)
        }
        restoreBindings(snapshot.boundParts, snapshotUi?.decoupledNotes)
        restored = true
      },
      restoreDraft(draft) {
        Object.assign(ui, draft.values)
        Object.assign(unitScales, draft.unitScales)
        restoreBindings(draft.boundParts, draft.decoupledNotes)
        raw = draft
      },
      applyReturn(returned) {
        if (returned.slotKey === 'l' && returned.patch.inductanceH !== undefined) {
          if (ui.mode === 'calc-l') ui.mode = 'calc-fc'
          unitScales.l = returned.patch.inductanceH >= 1e-3 ? 1e-3 : 1e-6
          ui.l = Number((returned.patch.inductanceH / unitScales.l).toPrecision(5))
          boundParts.l = returned.binding
          delete decoupledNotes.l
          updatedFields.push('l')
          restored = true
        } else if (returned.slotKey === 'c' && returned.patch.capacitanceF !== undefined) {
          if (ui.mode === 'calc-c') ui.mode = 'calc-fc'
          unitScales.c = returned.patch.capacitanceF >= 1e-6 ? 1e-6 : 1e-9
          ui.c = Number((returned.patch.capacitanceF / unitScales.c).toPrecision(5))
          boundParts.c = returned.binding
          delete decoupledNotes.c
          updatedFields.push('c')
          restored = true
        }
      }
    })
    syncRestoredPanel(inputPanel.value, ui, unitScales, raw, updatedFields, restored)
  })
)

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
  if (!draftValid.value)
    return { data: null, error: t('calculator.complete-or-correct-the-current-input') }
  try {
    const result = calculateLc(readInput())
    const groups = formatLcResult(result)
    const resistance = loaded.value ? si('loadResistance') : null
    // Present invalid user load input specifically; the numerical response still
    // enforces its own finite/positive domain boundary for every caller.
    if (resistance !== null && (!Number.isFinite(resistance) || resistance <= 0)) {
      return {
        data: null,
        error: t('calculator.resistive-load') + t('calculator.must-be-finite-and-positive')
      }
    }
    const response = resistance === null ? null : calculateLcResponse(result, resistance)
    const characteristic = formatLcResponseFrequency(result.fc)
    const halfPower = response ? formatLcResponseFrequency(response.cutoffFrequency) : '—'
    const gain = response ? formatGain(response.gainAt20kHz) : '—'
    if (response) {
      groups.push({
        get title() {
          return t('calculator.ideal-response-with-a-resistive-load')
        },
        items: [
          {
            get label() {
              return t('calculator.load-resistance')
            },
            value: resistance + ' Ω',
            unit: ''
          },
          {
            get label() {
              return t('calculator.half-power-point-3-db')
            },
            value: halfPower,
            unit: ''
          },
          {
            get label() {
              return t('calculator.20-khz-gain')
            },
            value: gain,
            unit: ''
          }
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
  <CalculatorPageLayout :title="t('calculator.lc-filter-calculator')">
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
        :controller="inputPanel"
        hide-presets
        :fields="fields"
        :persisted-fields="presetFields"
        :model-value="ui"
        :unit-scales="unitScales"
        :defaults="defaults"
      />
      <p
        v-if="live.error"
        class="notice warning"
        role="status"
        data-testid="calculator-validity-error"
      >
        {{ live.error }}
      </p>
      <dl class="readouts" :aria-label="t('calculator.key-results')">
        <div>
          <dt>{{ t('calculator.lc-characteristic-frequency-f0') }}</dt>
          <dd data-result="f0">{{ live.data?.characteristic ?? '—' }}</dd>
          <dd class="readout-note">{{ t('calculator.determined-by-l-and-c') }}</dd>
        </div>
        <div>
          <dt>{{ t('calculator.half-power-point-3-db') }}</dt>
          <dd data-result="half-power">{{ live.data?.halfPower ?? '—' }}</dd>
          <dd class="readout-note">{{ t('calculator.relative-to-low-frequency-gain') }}</dd>
        </div>
        <div>
          <dt>{{ t('calculator.20-khz-gain') }}</dt>
          <dd data-result="gain-at-20khz">{{ live.data?.gain ?? '—' }}</dd>
        </div>
      </dl>
      <section class="lc-linkage" :aria-label="t('calculator.component-selection')">
        <span class="lc-linkage-title">{{ t('calculator.select-peripheral-components') }}</span>
        <div class="lc-linkage-actions">
          <CalcLinkButton
            variant="bar"
            :slot-label="t('calculator.inductor-l')"
            test-id="lc-link-l"
            :disabled="!live.data"
            :bound-part-number="boundParts.l?.partNumber"
            @click="linkSlot('l')"
          />
          <CalcLinkButton
            variant="bar"
            :slot-label="t('calculator.capacitor-c')"
            test-id="lc-link-c"
            :disabled="!live.data"
            :bound-part-number="boundParts.c?.partNumber"
            @click="linkSlot('c')"
          />
        </div>
        <BoundPartBadge
          slot-key="l"
          :slot-label="t('calculator.inductor-l')"
          :binding="boundParts.l"
          :decoupled-note="decoupledNotes.l"
          @clear="delete boundParts.l"
        />
        <BoundPartBadge
          slot-key="c"
          :slot-label="t('calculator.capacitor-c')"
          :binding="boundParts.c"
          :decoupled-note="decoupledNotes.c"
          @clear="delete boundParts.c"
        />
      </section>
      <LcResponseChart v-if="live.data?.response" :response="live.data.response" />
      <p v-else-if="live.data && !loaded" class="notice" data-testid="lc-open-load">
        {{ t('calculator.with-an-open-load-calculate-any-of-l-c-and') }}
      </p>
      <details class="details">
        <summary>{{ t('calculator.detailed-calculation-and-model') }}</summary>
        <div class="details-body">
          <CalcResultPanel v-if="live.data" :groups="live.data.groups" />
          <p>{{ t('calculator.the-model-assumes-an-ideal-voltage-source-series-l-and') }}</p>
          <p>{{ t('calculator.characteristic-frequency-f0-1-2-lc-the-half-power-point') }}</p>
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
  border-radius: var(--tool-radius-card);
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
  border-radius: var(--tool-radius-card);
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
  color: var(--el-color-warning-dark-2);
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
