<script setup lang="ts">
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { calculatorError } from './calculator-error'
import { computed, getCurrentInstance, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import type { InputField } from './CalcInputPanel.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import {
  classDFilters,
  classDResponse,
  referenceClassDParts,
  type ClassDTopology
} from '@/features/calculator/presentation/class-d-filter'
import { formatSpecFormValue } from '@/features/calculator/presentation/e-series'
import { numOrRaw, readFormPreset, repairHiddenNumber, reportPresetSave } from './formPreset'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import { formatLcResponseFrequency } from '@/features/calculator/presentation/lc-filter'
import {
  resolveCalcPresetNamespace,
  type CalcPresetPayload
} from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart
} from '@/features/materials/calculator-linkage'
import { restoreCalculatorContext } from './calculator-restoration'
import ClassDNetwork from './ClassDNetwork.vue'
import ClassDResponsePlot from './ClassDResponsePlot.vue'

const CALCULATOR_ID = 'class-d-lc-filter' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/class-d-lc'
const instance = getCurrentInstance()

function currentRoute(): { name?: unknown; path?: string } | null {
  return (
    (instance?.appContext.config.globalProperties.$route as
      | { name?: unknown; path?: string }
      | undefined) ?? null
  )
}

const currentNavigator = useCalculatorLinkage()

type ClassDSlotKey = 'l' | 'cbtl' | 'cg'
const boundParts = reactive<Partial<Record<ClassDSlotKey, BoundCalculatorPart>>>({})
const decoupledNotes = reactive<Partial<Record<ClassDSlotKey, PlainLocaleMessageKey>>>({})

const { decoupleSlot } = calculatorBindingActions(boundParts, decoupledNotes)

const defaultDesign = { load: '4', frequency: '40', q: '0.707' }
const defaultParts = { l: '10', cg: '0.703', cbtl: '0.68' }
const defaultLoads = ['2', '3', '4', '6', '8']

const topology = ref<ClassDTopology>('differential')
const mode = computed(() => classDFilters[topology.value])
const design = reactive({ ...defaultDesign })
const parts = reactive({ ...defaultParts })
const loads = ref([...defaultLoads])

const presetFields: InputField[] = [
  {
    key: 'topology',
    get label() {
      return t('calculator.output-filter-topology')
    },
    unit: '',
    type: 'select',
    options: Object.entries(classDFilters).map(([value, item]) => ({ label: item.name, value }))
  },
  {
    key: 'load',
    get label() {
      return t('calculator.design-load')
    },
    unit: 'Ω'
  },
  {
    key: 'frequency',
    get label() {
      return t('calculator.target-characteristic-frequency-f0')
    },
    unit: 'kHz'
  },
  {
    key: 'q',
    get label() {
      return t('calculator.target-q')
    },
    unit: ''
  },
  {
    key: 'l',
    get label() {
      return t('calculator.actual-inductance-l')
    },
    unit: 'µH'
  },
  {
    key: 'cg',
    get label() {
      return t('calculator.shunt-capacitance-cg')
    },
    unit: 'µF'
  },
  {
    key: 'cbtl',
    get label() {
      return t('calculator.differential-capacitance-c-btl')
    },
    unit: 'µF'
  }
]

const presetNamespace = computed(() => resolveCalcPresetNamespace(currentRoute(), CALCULATOR_ROUTE))

function presetDraft() {
  return {
    values: {
      topology: topology.value,
      load: numOrRaw(design.load),
      frequency: numOrRaw(design.frequency),
      q: numOrRaw(design.q),
      l: numOrRaw(parts.l),
      cg: numOrRaw(parts.cg),
      cbtl: numOrRaw(parts.cbtl)
    },
    unitScales: {}
  }
}

function presetNumber(payload: CalcPresetPayload, key: string, scale = 1) {
  return number(
    String(payload.values[key]),
    presetFields.find((field) => field.key === key)!.label,
    scale
  )
}

function preparePresetSave(payload: CalcPresetPayload): void {
  const filter = classDFilters[payload.values.topology as ClassDTopology]
  if (!filter.cg) {
    repairHiddenNumber(payload, 'cg', Number(defaultParts.cg), () =>
      presetNumber(payload, 'cg', 1e-6)
    )
  }
  if (!filter.cbtl) {
    repairHiddenNumber(payload, 'cbtl', Number(defaultParts.cbtl), () =>
      presetNumber(payload, 'cbtl', 1e-6)
    )
  }
}

function validatePreset(payload: CalcPresetPayload): void {
  const selected = payload.values.topology as ClassDTopology
  const load = presetNumber(payload, 'load')
  referenceClassDParts(
    selected,
    load,
    presetNumber(payload, 'frequency', 1000),
    presetNumber(payload, 'q')
  )
  classDResponse(
    selected,
    presetNumber(payload, 'l', 1e-6),
    presetNumber(payload, 'cg', 1e-6),
    presetNumber(payload, 'cbtl', 1e-6),
    load
  )
}

const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
  useCalcPreset(
    () => presetNamespace.value,
    presetDraft,
    () => presetFields,
    { prepareSave: preparePresetSave, validate: validatePreset }
  )

function clearAllBindings(): void {
  for (const key of ['l', 'cbtl', 'cg'] as const) {
    delete boundParts[key]
    delete decoupledNotes[key]
  }
}

interface ClassDSessionDraft {
  topology: ClassDTopology
  design: typeof defaultDesign
  parts: typeof defaultParts
  loads: string[]
  boundParts: Partial<Record<ClassDSlotKey, BoundCalculatorPart>>
  decoupledNotes: Partial<Record<ClassDSlotKey, PlainLocaleMessageKey>>
}

const draftSession = useCalculatorSessionDraft<ClassDSessionDraft>(
  () => CALCULATOR_ID,
  () => {
    return {
      topology: topology.value,
      design: { ...design },
      parts: { ...parts },
      loads: [...loads.value],
      boundParts: { ...boundParts },
      decoupledNotes: { ...decoupledNotes }
    }
  },
  [topology, design, parts, loads, boundParts, decoupledNotes]
)
function persistClassDDraft(): void {
  draftSession.persist()
}

function savePreset(): void {
  reportPresetSave(writePreset(), t('calculator.preset-saved'))
}

function restorePreset(): void {
  const payload = readFormPreset(readPreset())
  if (!payload) return
  const v = payload.values
  topology.value = (v.topology as ClassDTopology) || 'differential'
  design.load = String(v.load)
  design.frequency = String(v.frequency)
  design.q = String(v.q)
  parts.l = String(v.l)
  parts.cg = String(v.cg)
  parts.cbtl = String(v.cbtl)
  clearAllBindings()
  persistClassDDraft()
  ElMessage.success(t('calculator.preset-restored'))
}

function resetDefaults(): void {
  topology.value = 'differential'
  Object.assign(design, defaultDesign)
  Object.assign(parts, defaultParts)
  loads.value = [...defaultLoads]
  clearAllBindings()
  persistClassDDraft()
}

function number(raw: string, label: string, scale = 1) {
  const value = Number(raw) * scale
  if (classifyNumber(raw) !== 'complete' || !Number.isFinite(value) || value <= 0)
    throw new Error(t('calculator.positive-field-required', { label }))
  return value
}
function evaluate<T>(fn: () => T) {
  try {
    return { result: fn(), error: '' }
  } catch (e) {
    return { result: null, error: calculatorError(e) }
  }
}
function display(n: number) {
  const rounded = Number(n.toPrecision(5))
  return Number.isFinite(rounded) ? String(rounded) : n.toExponential(4)
}
function micro(si: number) {
  const value = si / 1e-6
  if (!Number.isFinite(value))
    throw new Error(t('calculator.reference-component-value-exceeds-display-unit-range'))
  return value
}
const reference = computed(() =>
  evaluate(() => {
    const r = referenceClassDParts(
      topology.value,
      number(design.load, t('calculator.design-load')),
      number(design.frequency, t('calculator.target-characteristic-frequency'), 1000),
      number(design.q, t('calculator.target-q'))
    )
    return {
      l: micro(r.l),
      cg: r.cg === null ? null : micro(r.cg),
      cbtl: r.cbtl === null ? null : micro(r.cbtl)
    }
  })
)
function adopt() {
  const r = reference.value.result
  if (!r) return
  parts.l = String(r.l)
  decoupleSlot('l', 'calculator.reference-values-unbound')
  if (r.cg !== null) {
    parts.cg = String(r.cg)
    decoupleSlot('cg', 'calculator.reference-values-unbound')
  }
  if (r.cbtl !== null) {
    parts.cbtl = String(r.cbtl)
    decoupleSlot('cbtl', 'calculator.reference-values-unbound')
  }
}

async function linkSlot(slot: ClassDSlotKey) {
  if (!actual.value.result) return
  const valSi =
    slot === 'l'
      ? Number(parts.l) * 1e-6
      : slot === 'cbtl'
        ? Number(parts.cbtl) * 1e-6
        : Number(parts.cg) * 1e-6
  if (!Number.isFinite(valSi) || valSi <= 0) return
  const formatted = formatSpecFormValue(valSi, slot === 'l' ? 'inductance' : 'capacitance')
  const label = () =>
    slot === 'l'
      ? t('calculator.inductor-l')
      : slot === 'cbtl'
        ? t('calculator.differential-capacitance-c-btl')
        : t('calculator.shunt-capacitance-cg')
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: () => t('calculator.linkage-class-d-name'),
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: slot,
    slotLabel: label,
    category: slot === 'l' ? 'inductor' : 'mlcc',
    formFields: slot === 'l' ? { inductance: formatted } : { capacitance: formatted },
    expectedReverseFields:
      slot === 'l' ? ['inductance', 'dcr', 'isat', 'irms'] : ['capacitance', 'esr', 'voltage'],
    summaryNote: () => t('calculator.linkage-label-value', { label: label(), value: formatted }),
    advisoryNote: slot !== 'l' ? () => t('calculator.linkage-class-d-cap-advice') : undefined,
    snapshot: {
      calculatorId: CALCULATOR_ID,
      savedAt: Date.now(),
      conditions: { topology: topology.value, design: { ...design }, loads: [...loads.value] },
      chip: {},
      parts: { ...parts },
      boundParts: { ...boundParts },
      ui: { decoupledNotes: { ...decoupledNotes } }
    },
    navigator: currentNavigator()
  })
}

draftSession.restore(() =>
  restoreCalculatorContext<ClassDSessionDraft>({
    calculatorId: CALCULATOR_ID,
    draftKey: CALCULATOR_ID,
    restoreSnapshot(initialSnapshot) {
      const cond = initialSnapshot.conditions as {
        topology?: ClassDTopology
        design?: typeof design
        loads?: string[]
      }
      if (cond.topology) topology.value = cond.topology
      if (cond.design) Object.assign(design, cond.design)
      if (Array.isArray(cond.loads)) loads.value = [...cond.loads]
      Object.assign(parts, initialSnapshot.parts)
      clearAllBindings()
      Object.assign(boundParts, initialSnapshot.boundParts)
      const ui = initialSnapshot.ui as
        | { decoupledNotes?: ClassDSessionDraft['decoupledNotes'] }
        | undefined
      Object.assign(decoupledNotes, ui?.decoupledNotes)
    },
    restoreDraft(sessionDraft) {
      topology.value = sessionDraft.topology
      Object.assign(design, sessionDraft.design)
      Object.assign(parts, sessionDraft.parts)
      loads.value = [...sessionDraft.loads]
      clearAllBindings()
      Object.assign(boundParts, sessionDraft.boundParts)
      Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
    },
    applyReturn(initialReturned) {
      const slot = initialReturned.slotKey
      if (slot !== 'l' && slot !== 'cbtl' && slot !== 'cg') return
      if (slot === 'l' && initialReturned.patch.inductanceH !== undefined) {
        parts.l = String(Number((initialReturned.patch.inductanceH / 1e-6).toPrecision(5)))
      } else if (
        (slot === 'cbtl' || slot === 'cg') &&
        initialReturned.patch.capacitanceF !== undefined
      ) {
        parts[slot] = String(Number((initialReturned.patch.capacitanceF / 1e-6).toPrecision(5)))
      }
      boundParts[slot] = initialReturned.binding
      delete decoupledNotes[slot]
    }
  })
)

function response(load: number) {
  return classDResponse(
    topology.value,
    number(parts.l, t('calculator.inductance-per-arm-l'), 1e-6),
    mode.value.cg ? number(parts.cg, t('calculator.each-shunt-capacitor-cg'), 1e-6) : 0,
    mode.value.cbtl ? number(parts.cbtl, t('calculator.differential-capacitance-c-btl'), 1e-6) : 0,
    load
  )
}
const actual = computed(() =>
  evaluate(() => response(number(design.load, t('calculator.design-load'))))
)
const comparison = computed(() =>
  evaluate(() => {
    const unique = new Set(
      loads.value.flatMap((v, i) =>
        v.trim() ? [number(v, t('calculator.comparison-load') + (i + 1))] : []
      )
    )
    return [...unique].map(response)
  })
)
const formatDb = (db: number) =>
  (Math.abs(db) > 0 && Math.abs(db) < 0.0005 ? db.toExponential(2) : db.toFixed(3)) + ' dB'
const error = computed(() =>
  [
    ...new Set([reference.value.error, actual.value.error, comparison.value.error].filter(Boolean))
  ].join('。')
)
</script>
<template>
  <CalculatorPageLayout :title="t('calculator.class-d-audio-lc')">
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
    <div class="designer">
      <section class="surface design" :aria-label="t('calculator.filter-design-conditions')">
        <label
          >{{ t('calculator.output-filter-topology')
          }}<select v-model="topology" :aria-label="t('calculator.output-filter-topology')"
            ><option v-for="(m, key) in classDFilters" :key="key" :value="key">{{
              m.name
            }}</option></select
          ></label
        >
        <label
          >{{ t('calculator.design-load')
          }}<span class="field"
            ><input
              v-model="design.load"
              :aria-label="t('calculator.design-load')"
              inputmode="decimal"
            /><span>Ω</span></span
          ></label
        >
        <label
          >{{ t('calculator.target-characteristic-frequency-f0')
          }}<span class="field"
            ><input
              v-model="design.frequency"
              :aria-label="t('calculator.target-characteristic-frequency')"
              inputmode="decimal"
            /><span>kHz</span></span
          ></label
        >
        <label
          >{{ t('calculator.target-q')
          }}<span class="field"
            ><input
              v-model="design.q"
              :aria-label="t('calculator.target-q')"
              inputmode="decimal" /></span
        ></label>
      </section>
      <section class="surface network" :aria-label="t('calculator.actual-output-network')">
        <div class="circuit">
          <h3>{{ t('calculator.output-network') }}</h3>
          <div class="network-viewport">
            <ClassDNetwork :topology="topology" />
          </div>
        </div>
        <div class="selection">
          <h3>{{ t('calculator.actual-component-values') }}</h3>
          <label
            >{{ mode.bridge ? t('calculator.inductance-per-arm-l') : t('calculator.inductor-l')
            }}<span class="field"
              ><input
                v-model="parts.l"
                :aria-label="t('calculator.actual-inductance')"
                inputmode="decimal"
                @input="decoupleSlot('l')"
              /><span>µH</span></span
            ></label
          >
          <label v-if="mode.cbtl"
            >{{ t('calculator.differential-capacitor-c') }}<sub>BTL</sub
            ><span class="field"
              ><input
                v-model="parts.cbtl"
                :aria-label="t('calculator.actual-differential-capacitance')"
                inputmode="decimal"
                @input="decoupleSlot('cbtl')"
              /><span>µF</span></span
            ></label
          >
          <label v-if="mode.cg"
            >{{ t('calculator.each-shunt-capacitor-cg')
            }}<span class="field"
              ><input
                v-model="parts.cg"
                :aria-label="t('calculator.actual-shunt-capacitance')"
                inputmode="decimal"
                @input="decoupleSlot('cg')"
              /><span>µF</span></span
            ></label
          >
          <div class="classd-links">
            <CalcLinkButton
              variant="bar"
              :slot-label="t('calculator.inductor-l')"
              test-id="classd-link-l"
              :disabled="!actual.result"
              :bound-part-number="boundParts.l?.partNumber"
              @click="linkSlot('l')"
            />
            <CalcLinkButton
              v-if="mode.cbtl"
              variant="bar"
              :slot-label="t('calculator.capacitor-c-btl')"
              test-id="classd-link-cbtl"
              :disabled="!actual.result"
              :bound-part-number="boundParts.cbtl?.partNumber"
              @click="linkSlot('cbtl')"
            />
            <CalcLinkButton
              v-if="mode.cg"
              variant="bar"
              :slot-label="t('calculator.capacitor-cg')"
              test-id="classd-link-cg"
              :disabled="!actual.result"
              :bound-part-number="boundParts.cg?.partNumber"
              @click="linkSlot('cg')"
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
            v-if="mode.cbtl"
            slot-key="cbtl"
            :slot-label="t('calculator.capacitor-c-btl')"
            :binding="boundParts.cbtl"
            :decoupled-note="decoupledNotes.cbtl"
            @clear="delete boundParts.cbtl"
          />
          <BoundPartBadge
            v-if="mode.cg"
            slot-key="cg"
            :slot-label="t('calculator.capacitor-cg')"
            :binding="boundParts.cg"
            :decoupled-note="decoupledNotes.cg"
            @clear="delete boundParts.cg"
          />
        </div>
        <div class="reference" :aria-label="t('calculator.design-reference')"
          ><span>{{ t('calculator.design-reference') }}</span>
          <template v-if="reference.result">
            <strong>L {{ display(reference.result.l) }} µH</strong>
            <strong v-if="reference.result.cbtl !== null"
              >C<sub>BTL</sub> {{ display(reference.result.cbtl) }} µF</strong
            >
            <strong v-if="reference.result.cg !== null"
              >Cg {{ display(reference.result.cg) }} µF</strong
            >
            <button type="button" @click="adopt">{{
              t('calculator.use-reference-values')
            }}</button> </template
          ><span v-else>—</span>
        </div>
      </section>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <dl
        class="surface metrics"
        :aria-label="t('calculator.response-of-actual-components-at-design-load')"
      >
        <div
          ><dt>{{ t('calculator.actual-characteristic-frequency-f0') }}</dt
          ><dd data-result="natural-frequency">{{
            actual.result ? formatLcResponseFrequency(actual.result.naturalFrequency) : '—'
          }}</dd></div
        >
        <div
          ><dt>{{ t('calculator.actual-q') }}</dt
          ><dd data-result="q">{{ actual.result ? display(actual.result.q) : '—' }}</dd></div
        >
        <div
          ><dt>{{ t('calculator.half-power-frequency') }}</dt
          ><dd data-result="half-power">{{
            actual.result ? formatLcResponseFrequency(actual.result.cutoffFrequency) : '—'
          }}</dd></div
        >
        <div
          ><dt>{{ t('calculator.20-khz-gain') }}</dt
          ><dd data-result="gain-at-20khz">{{
            actual.result ? formatDb(actual.result.gainAt20kHz) : '—'
          }}</dd></div
        >
      </dl>
      <section class="surface chart">
        <ClassDResponsePlot :responses="comparison.result ?? []" />
        <fieldset
          ><legend>{{ t('calculator.comparison-loads') }}</legend
          ><input
            v-for="(_, i) in loads"
            :key="i"
            v-model="loads[i]"
            :aria-label="t('calculator.comparison-load') + (i + 1)"
            inputmode="decimal"
            :placeholder="t('calculator.optional')"
        /></fieldset>
      </section>
      <details class="surface notes"
        ><summary>{{ t('calculator.model-and-load-readings') }}</summary>
        <table v-if="comparison.result?.length"
          ><thead
            ><tr
              ><th>{{ t('calculator.load') }}</th
              ><th>Q</th><th>{{ t('calculator.half-power-frequency') }}</th
              ><th>20 kHz</th></tr
            ></thead
          >
          <tbody
            ><tr v-for="r in comparison.result" :key="r.load"
              ><td>{{ r.load }} Ω</td><td>{{ display(r.q) }}</td
              ><td>{{ formatLcResponseFrequency(r.cutoffFrequency) }}</td
              ><td>{{ formatDb(r.gainAt20kHz) }}</td></tr
            ></tbody
          >
        </table>
        <p
          >{{
            mode.bridge
              ? t('calculator.the-curve-shows-differential-voltage-gain-between-the-outputs-each')
              : t('calculator.the-curve-shows-output-to-ground-voltage-gain-with-the')
          }}
          {{ t('calculator.the-half-power-point-is-3-0103-db-relative-to') }}</p
        >
        <p v-if="topology === 'hybrid'">{{
          t('calculator.the-mixed-topology-follows-the-reference-workbook-each-cg-is')
        }}</p>
      </details>
    </div>
  </CalculatorPageLayout>
</template>
<style scoped>
.designer {
  display: grid;
  gap: 10px;
  max-width: 1080px;
  margin-top: 12px;
  color: var(--el-text-color-primary);
  container: class-d / inline-size;
}

.surface {
  min-width: 0;
  margin: 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card);
}

.classd-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.design,
.selection {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  align-items: end;
}

.design,
.chart,
.notes {
  padding: 12px 16px;
}

label {
  display: block;
  min-width: 0;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.design label {
  flex: 1 1 105px;
}

.design label:first-child {
  flex: 1.5 1 150px;
}

.field,
select,
fieldset input {
  display: flex;
  margin-top: 4px;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-control);
  box-sizing: border-box;
  align-items: center;
}

.field input,
select,
fieldset input {
  width: 100%;
  min-width: 0;
  padding: 6px 8px;
  font: inherit;
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.field input {
  background: transparent;
  border: 0;
  outline: 0;
}

.field:focus-within {
  outline: 1px solid var(--el-color-primary);
}

.field span {
  padding-right: 7px;
  color: var(--el-text-color-secondary);
}

.network {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
}

.circuit,
.selection {
  min-width: 0;
  padding: 12px 16px;
}

.network-viewport {
  overflow-x: auto;
}

.selection {
  border-left: 1px solid var(--el-border-color-light);
  align-content: center;
}

.selection h3 {
  width: 100%;
}

.selection label {
  flex: 1 1 95px;
  max-width: 155px;
}

h3 {
  margin: 0;
  font-size: 15px;
}

.reference {
  display: flex;
  padding: 6px 16px;
  font-size: 12px;
  border-top: 1px solid var(--el-border-color-light);
  grid-column: 1/-1;
  align-items: center;
  gap: 8px 14px;
  flex-wrap: wrap;
}

.reference button {
  padding: 4px 8px;
  color: var(--el-color-primary);
  cursor: pointer;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color);
  border-radius: var(--tool-radius-sm);
}

.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.metrics div {
  padding: 10px 14px;
}

dt {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

dd {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 600;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.chart fieldset {
  display: flex;
  padding: 4px 0 0;
  margin: 12px 0 0;
  border: 0;
  border-top: 1px solid var(--el-border-color-light);
  gap: 6px;
  flex-wrap: wrap;
}

fieldset legend,
.notes,
.error {
  font-size: 13px;
}

fieldset input {
  width: 65px;
}

.notes summary {
  font-weight: 600;
  cursor: pointer;
}

.notes p {
  line-height: 1.55;
  color: var(--el-text-color-regular);
}

table {
  width: 100%;
  margin-top: 8px;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}

th,
td {
  padding: 5px 2px;
  text-align: left;
  border-bottom: 1px solid var(--el-border-color-light);
}

.error {
  margin: 0;
  color: var(--el-color-danger);
}

@container class-d (max-width:630px) {
  .network {
    grid-template-columns: minmax(0, 1fr);
  }

  .selection {
    border-top: 1px solid var(--el-border-color-light);
    border-left: 0;
  }

  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
