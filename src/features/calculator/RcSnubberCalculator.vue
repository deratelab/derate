<script setup lang="ts">
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { capacitanceUnits, frequencyUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { calculatorError } from './calculator-error'
/**
 * RC 吸收电路 (Snubber) 计算器
 *
 * 实时计算、原子成功快照；非法或不可表示草稿立即撤销结果、波形读数、复制与选型联动资格。
 * 寄生电容辅助估算仍需用户显式采用；能量耗散估算严禁映射为电阻额定功率。
 */
import { reactive, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { calculateSnubber, type SnubberInput, type SnubberResult } from '@/domain/electrical'
import {
  checkSnubberParts,
  formatSnubberResult
} from '@/features/calculator/presentation/rc-snubber'
import { formatSpecFormValue } from './presentation/e-series'
import { quantizeESeries, recommendCapacitorVoltageV } from '@/domain/electrical'
import { useCalcInputPanel, type PanelDraft } from './useCalcInputPanel'
import CalcInputPanel, { type InputField } from './CalcInputPanel.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import RcRingingGuide from './RcRingingGuide.vue'
import RcParasiticCapacitanceEstimate from './RcParasiticCapacitanceEstimate.vue'
import type { CalcResultGroup } from '@/features/calculator/presentation/common'
import {
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart
} from '@/features/materials/calculator-linkage'
import {
  restoreCalculatorContext,
  syncRestoredPanel,
  type PanelSnapshotUi
} from './calculator-restoration'

defineOptions({ name: 'RcSnubberCalculator' })

const CALCULATOR_ID = 'rc-snubber-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/rc-snubber'

const currentNavigator = useCalculatorLinkage()

const FREQ = frequencyUnits
const CAP_PF = capacitanceUnits.slice(0, 2)

const defaults = {
  values: { fr: 50, cp: 200, vpeak: 60, vdc: 24, fsw: 100 },
  unitScales: { fr: 1e6, cp: 1e-12, fsw: 1e3 }
}
const ui = reactive<Record<string, number | string>>({ ...defaults.values })
const unitScales = reactive<Record<string, number>>({ ...defaults.unitScales })

const fields: InputField[] = [
  {
    key: 'fr',
    get label() {
      return t('calculator.ringing-frequency')
    },
    unit: 'MHz',
    unitOptions: FREQ,
    hint: '50'
  },
  {
    key: 'cp',
    get label() {
      return t('calculator.parasitic-capacitance-cp')
    },
    unit: 'pF',
    unitOptions: CAP_PF,
    hint: '200'
  },
  {
    key: 'vpeak',
    get label() {
      return t('calculator.peak-ringing-voltage')
    },
    unit: 'V',
    hint: '60'
  },
  {
    key: 'vdc',
    get label() {
      return t('calculator.dc-bus-voltage')
    },
    unit: 'V',
    hint: '24'
  },
  {
    key: 'fsw',
    get label() {
      return t('calculator.switching-frequency')
    },
    unit: 'kHz',
    unitOptions: FREQ,
    hint: '100'
  }
]

function si(k: string): number {
  return Number(ui[k]) * (unitScales[k] ?? 1)
}

function validateModelNumbers(): void {
  for (const field of fields) {
    const raw = ui[field.key]
    const n = Number(raw)
    if (raw === '' || raw === null || raw === undefined || !Number.isFinite(n)) {
      throw new Error(t('calculator.valid-field-required', { label: field.label }))
    }
    const scale = unitScales[field.key] ?? 1
    const scaleValid = field.unitOptions
      ? field.unitOptions.some((option) => option.scale === scale)
      : scale === 1
    if (!scaleValid)
      throw new Error(t('calculator.field-unit-scale-invalid', { label: field.label }))
    const siVal = n * scale
    if (!Number.isFinite(siVal) || (n !== 0 && siVal === 0)) {
      throw new Error(t('calculator.field-out-of-range', { label: field.label }))
    }
  }
}

function assembleInput(): SnubberInput {
  return {
    fr: si('fr'),
    cp: si('cp'),
    vpeak: Number(ui.vpeak),
    vdc: Number(ui.vdc),
    fsw: si('fsw')
  }
}

function buildBasis(): string {
  return fields
    .map((field) => {
      const unit =
        field.unitOptions?.find((item) => item.scale === (unitScales[field.key] ?? 1))?.label ??
        field.unit
      return field.label + '：' + String(ui[field.key]) + (unit ? ' ' + unit : '')
    })
    .join('；')
}

interface SnubberSnapshot {
  input: SnubberInput
  result: SnubberResult
  groups: CalcResultGroup[]
  basis: string
}

const boundParts = reactive<
  Partial<Record<'cs' | 'rs', BoundCalculatorPart & { selectedValue?: number }>>
>({})
const decoupledNotes = reactive<Partial<Record<'cs' | 'rs', PlainLocaleMessageKey>>>({})

interface RcSnubberSessionDraft extends PanelDraft {
  boundParts: Partial<Record<'cs' | 'rs', BoundCalculatorPart & { selectedValue?: number }>>
  decoupledNotes: Partial<Record<'cs' | 'rs', PlainLocaleMessageKey>>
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
} = useCalcInputPanel(ui, unitScales, persistSnubberDraft, () => ({ fields, defaults }), {
  onFieldEdit: () => decoupleAll(),
  onPresetRestored,
  onResetDefaults
})

const draftSession = useCalculatorSessionDraft<RcSnubberSessionDraft>(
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
function persistSnubberDraft(): void {
  draftSession.persist()
}

function onPresetRestored(): void {
  decoupleAll('calculator.restore-preset-unbound')
  persistSnubberDraft()
}

function onResetDefaults(): void {
  clearAllBindings()
  persistSnubberDraft()
}

function evaluateSnapshot(): { snapshot: SnubberSnapshot | null; error: string } {
  const panelValid = inputPanel.value ? inputPanel.value.isDraftValid() : true
  if (!draftValid.value || !panelValid) {
    return {
      snapshot: null,
      error: t('calculator.correct-missing-incomplete-or-invalid-numeric-input')
    }
  }
  try {
    validateModelNumbers()
    const input = assembleInput()
    const result = calculateSnubber(input)
    const groups = formatSnubberResult(result)
    groups.push(
      ...checkSnubberParts(input, result, {
        rs: boundParts.rs?.selectedValue,
        cs: boundParts.cs?.selectedValue
      })
    )
    return {
      snapshot: {
        input: { ...input },
        result,
        groups,
        basis: buildBasis()
      },
      error: ''
    }
  } catch (error) {
    return {
      snapshot: null,
      error: t('calculator.calculation-failed') + calculatorError(error)
    }
  }
}

// 唯一原子成功快照：实时派生，展示、波形读数、复制与选型联动共用同一有效态
const live = computed(() => evaluateSnapshot())
const snapshot = computed(() => live.value.snapshot)
const errorMessage = computed(() => live.value.error)
const hasCalculated = computed(() => snapshot.value !== null)
const results = computed(() => snapshot.value?.groups ?? [])
const basis = computed(() => snapshot.value?.basis ?? '')

function clearSelected(slot: 'cs' | 'rs') {
  delete boundParts[slot]
  delete decoupledNotes[slot]
}

const { decoupleSlot, clearBinding } = calculatorBindingActions(boundParts, decoupledNotes)
function decoupleAll(reason: PlainLocaleMessageKey = 'calculator.manual-input-unbound') {
  for (const key of ['cs', 'rs'] as const) {
    decoupleSlot(key, reason)
  }
}

function clearAllBindings() {
  for (const key of ['cs', 'rs'] as const) {
    clearBinding(key)
  }
}

function adoptEstimate(capacitance: number): void {
  const value = capacitance / unitScales.cp
  if (!inputPanel.value?.replaceNumericDraft('cp', value)) {
    ElMessage.error(t('calculator.cp-estimate-not-representable'))
    return
  }
  decoupleAll('calculator.cp-estimate-unbound')
  ElMessage.success(t('calculator.cp-estimate-applied'))
}

function canCopyResult(): boolean {
  return evaluateSnapshot().snapshot !== null
}

async function linkSlot(slot: 'cs' | 'rs') {
  // 动作回调层硬防御：再次同步校验实时有效态，不可仅依赖按钮 disabled
  const current = evaluateSnapshot()
  const snap = current.snapshot
  if (!snap) return

  const commonSnapshot = {
    calculatorId: CALCULATOR_ID,
    savedAt: Date.now(),
    conditions: { ...ui },
    chip: {},
    parts: { unitScales: { ...unitScales } },
    boundParts: { ...boundParts },
    ui: { panelDraft: readDraft(), decoupledNotes: { ...decoupledNotes } }
  }

  if (slot === 'cs') {
    const q = quantizeESeries(snap.result.cs, 'E24')
    const capStr = formatSpecFormValue(q.nominal, 'capacitance')
    const recV = snap.input.vpeak > 0 ? recommendCapacitorVoltageV(snap.input.vpeak, 1.5) : null
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: () => t('calculator.rc-snubber'),
      calculatorRoute: CALCULATOR_ROUTE,
      slotKey: 'cs',
      slotLabel: () => t('calculator.snubber-capacitor-cs'),
      category: 'mlcc',
      formFields: {
        capacitance: capStr,
        dielectric: 'C0G',
        ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
      },
      expectedReverseFields: ['capacitance', 'esr', 'voltage'],
      summaryNote: () =>
        t('calculator.linkage-snubber-cap', {
          label: t('calculator.snubber-capacitor-cs'),
          series: q.series,
          value: capStr
        }) +
        (recV ? t('calculator.linkage-voltage-recommendation', { voltage: String(recV) }) : ''),
      advisoryNote: () => t('calculator.linkage-snubber-cap-advice'),
      snapshot: commonSnapshot,
      navigator: currentNavigator()
    })
    return
  }

  // 红线：严禁将 RC Snubber 的 ΔV 能量功率估算映射为电阻额定功率（power 必须保持为空）
  const q = quantizeESeries(snap.result.rs, 'E24')
  const resStr = formatSpecFormValue(q.nominal, 'resistance')
  const originalResistance = formatSpecFormValue(snap.result.rs, 'resistance')
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: () => t('calculator.rc-snubber'),
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: 'rs',
    slotLabel: () => t('calculator.snubber-resistor-rs'),
    category: 'resistor',
    formFields: {
      resistance: resStr
    },
    expectedReverseFields: ['resistance', 'tolerance', 'power'],
    summaryNote: () =>
      t('calculator.linkage-snubber-resistor', {
        label: t('calculator.snubber-resistor-rs'),
        original: originalResistance,
        series: q.series,
        value: resStr
      }),
    advisoryNote: () => t('calculator.linkage-snubber-res-advice'),
    snapshot: commonSnapshot,
    navigator: currentNavigator()
  })
}

onMounted(() =>
  draftSession.restore(() => {
    let raw: PanelDraft | undefined
    let restored = false
    let returnedSlot: 'cs' | 'rs' | undefined
    restoreCalculatorContext<RcSnubberSessionDraft>({
      calculatorId: CALCULATOR_ID,
      draftKey: CALCULATOR_ID,
      restoreSnapshot(saved) {
        Object.assign(ui, saved.conditions)
        const savedParts = saved.parts as { unitScales?: Record<string, number> }
        if (savedParts.unitScales) Object.assign(unitScales, savedParts.unitScales)
        const snapshotUi = saved.ui as PanelSnapshotUi<'cs' | 'rs'> | undefined
        raw = snapshotUi?.panelDraft
        if (raw) {
          Object.assign(ui, raw.values)
          Object.assign(unitScales, raw.unitScales)
        }
        clearAllBindings()
        Object.assign(boundParts, saved.boundParts)
        Object.assign(decoupledNotes, snapshotUi?.decoupledNotes)
        restored = true
      },
      restoreDraft(draft) {
        Object.assign(ui, draft.values)
        Object.assign(unitScales, draft.unitScales)
        clearAllBindings()
        Object.assign(boundParts, draft.boundParts)
        Object.assign(decoupledNotes, draft.decoupledNotes)
        raw = draft
      },
      applyReturn(returned) {
        if (returned.slotKey !== 'cs' && returned.slotKey !== 'rs') return
        const selectedValue =
          returned.slotKey === 'rs' ? returned.patch.resistanceOhm : returned.patch.capacitanceF
        boundParts[returned.slotKey] = { ...returned.binding, selectedValue }
        delete decoupledNotes[returned.slotKey]
        returnedSlot = returned.slotKey
        restored = true
      }
    })
    syncRestoredPanel(inputPanel.value, ui, unitScales, raw, [], restored)
    if (returnedSlot) {
      const check = evaluateSnapshot()
      if (!check.snapshot) {
        delete boundParts[returnedSlot]
        ElMessage.error(t('calculator.candidate-not-bound') + check.error)
      }
    }
  })
)
defineExpose({ ui, unitScales, linkSlot, canCopyResult })
</script>

<template>
  <CalculatorPageLayout
    :title="t('calculator.rc-snubber')"
    :subtitle="
      t('calculator.switch-node-ringing-and-series-rc-snubber-parameters-live-calculation')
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
        @reset="resetDefaults"
      />
    </template>
    <RcRingingGuide :input="snapshot?.input ?? null" :stale="false" />
    <el-row :gutter="16" class="calc-grid">
      <el-col :xs="24" :md="10" :xl="8" class="calc-input-col">
        <CalcInputPanel
          :controller="inputPanel"
          hide-presets
          :fields="fields"
          :model-value="ui"
          :unit-scales="unitScales"
          :defaults="defaults"
        />
        <RcParasiticCapacitanceEstimate @adopt="adoptEstimate" />
      </el-col>
      <el-col :xs="24" :md="14" :xl="16" class="calc-result-col">
        <template v-if="hasCalculated">
          <CalcResultPanel :groups="results" :basis="basis" :can-copy="canCopyResult" />
          <div class="snubber-linkage" :aria-label="t('calculator.snubber-component-selection')">
            <div class="snubber-linkage-actions">
              <CalcLinkButton
                variant="bar"
                :slot-label="t('calculator.snubber-capacitor-cs')"
                test-id="snubber-link-cs"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.cs?.partNumber"
                @click="linkSlot('cs')"
              />
              <CalcLinkButton
                variant="bar"
                :slot-label="t('calculator.snubber-resistor-rs')"
                test-id="snubber-link-rs"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.rs?.partNumber"
                @click="linkSlot('rs')"
              />
            </div>
            <BoundPartBadge
              slot-key="cs"
              :slot-label="t('calculator.snubber-capacitor-cs')"
              :binding="boundParts.cs"
              :decoupled-note="decoupledNotes.cs"
              @clear="clearSelected('cs')"
            />
            <BoundPartBadge
              slot-key="rs"
              :slot-label="t('calculator.snubber-resistor-rs')"
              :binding="boundParts.rs"
              :decoupled-note="decoupledNotes.rs"
              @clear="clearSelected('rs')"
            />
          </div>
        </template>
        <template v-else>
          <el-alert
            v-if="errorMessage"
            data-testid="calculator-validity-error"
            type="error"
            :closable="false"
            show-icon
            :title="errorMessage"
          />
          <el-empty
            class="calc-empty"
            :description="
              errorMessage
                ? t('calculator.current-input-cannot-produce-results-correct-the-parameters')
                : t('calculator.enter-valid-parameters')
            "
            :image-size="80"
          />
        </template>
      </el-col>
    </el-row>
  </CalculatorPageLayout>
</template>

<style scoped>
.calc-input-col {
  align-self: flex-start;
}

.calc-result-col {
  min-width: 0;
}

.calc-empty {
  padding: 48px 0;
}

.snubber-linkage {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}

.snubber-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
