<script setup lang="ts">
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { capacitanceUnits, frequencyUnits, inductanceUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { calculatorError } from './calculator-error'
/**
 * 开关电源快速纹波验算（保留独立纹波估算模型与逻辑计算器身份）
 *
 * 容值贡献 + ESR 贡献 = 总纹波；宿主拓扑锁定（Buck 页固定 Buck，Boost 页固定 Boost）；
 * 实时计算、原子成功快照、非法输入立即撤销结果/复制/联动资格，沿用既有独立纹波预设命名空间。
 */
import { reactive, computed, watch, onMounted, onActivated, onDeactivated } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  calculateRipple,
  recommendCapacitorVoltageV,
  type RippleInput,
  type RippleResult,
  type Topology
} from '@/domain/electrical'
import { formatRippleResult } from '@/features/calculator/presentation/ripple'
import { formatSpecFormValue } from './presentation/e-series'
import type { CalcPresetPayload } from '@/features/calculator/calcPreset'
import { useCalcInputPanel, type PanelDraft } from './useCalcInputPanel'
import CalcInputPanel, { type InputField } from './CalcInputPanel.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import type { CalcResultGroup } from '@/features/calculator/presentation/common'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage
} from '@/features/materials/calculator-linkage'
import {
  RIPPLE_PRESET_NAMESPACE,
  consumeCrossTopologyRipplePreset,
  converterSubmodeRoute,
  createRippleSessionState,
  defaultRippleDraftForTopology,
  stageCrossTopologyRipplePreset
} from './converter-mode'
import { saveCalculatorSessionDraft, type CalculatorDraftKey } from './calculator-session-draft'
import {
  restoreCalculatorContext,
  syncRestoredPanel,
  type PanelSnapshotUi
} from './calculator-restoration'

defineOptions({ name: 'RippleEstimator' })

const props = withDefaults(
  defineProps<{
    /** 锁定宿主拓扑；Buck 页固定 buck，Boost 页固定 boost */
    topology?: Topology
    /** 嵌入 Buck/Boost 工作台时隐藏外层页头，由宿主统一承载 */
    embedded?: boolean
  }>(),
  {
    topology: 'buck',
    embedded: false
  }
)

const emit = defineEmits<{
  (e: 'switch-topology', target: Topology): void
}>()

const CALCULATOR_ID = 'ripple-estimator' as const

const currentNavigator = useCalculatorLinkage()

const hostTopology = computed<Topology>(() => props.topology)
const hostLabel = computed(() =>
  hostTopology.value === 'boost' ? t('calculator.boost-step-up') : t('calculator.buck-step-down')
)
const calculatorName = computed(() =>
  hostTopology.value === 'boost'
    ? t('calculator.boost-ripple-check')
    : t('calculator.buck-ripple-check')
)
const calculatorRoute = computed(() => converterSubmodeRoute(hostTopology.value, 'ripple'))

const FREQ = frequencyUnits
const IND = inductanceUnits
const CAP = capacitanceUnits

const defaults = computed(() => defaultRippleDraftForTopology(hostTopology.value))

const sessionState = reactive(createRippleSessionState(props.topology))
const ui = sessionState.ui
const unitScales = sessionState.unitScales
const boundParts = sessionState.boundParts
const decoupledNotes = sessionState.decoupledNotes
ui.topology = hostTopology.value

const fields = computed<InputField[]>(() => [
  {
    key: 'vin',
    get label() {
      return t('calculator.input-voltage')
    },
    unit: 'V',
    hint: hostTopology.value === 'boost' ? '5' : '12'
  },
  {
    key: 'vout',
    get label() {
      return t('calculator.output-voltage')
    },
    unit: 'V',
    hint: hostTopology.value === 'boost' ? '12' : '3.3'
  },
  {
    key: 'iout',
    get label() {
      return t('calculator.output-current')
    },
    unit: 'A',
    hint: hostTopology.value === 'boost' ? '1' : '2'
  },
  {
    key: 'fsw',
    get label() {
      return t('calculator.switching-frequency')
    },
    unit: 'kHz',
    unitOptions: FREQ,
    hint: '500'
  },
  {
    key: 'l',
    get label() {
      return t('calculator.inductance')
    },
    unit: 'μH',
    unitOptions: IND,
    hint: '10'
  },
  {
    key: 'cout',
    get label() {
      return t('calculator.output-capacitance')
    },
    unit: 'μF',
    unitOptions: CAP,
    hint: hostTopology.value === 'boost' ? '47' : '22'
  },
  {
    key: 'esr',
    get label() {
      return t('calculator.capacitor-esr')
    },
    unit: 'Ω',
    hint: '0.01'
  },
  {
    key: 'numCaps',
    get label() {
      return t('calculator.parallel-count')
    },
    get unit() {
      return t('calculator.part-count-unit')
    },
    hint: '1'
  }
])

/** 预设完整字段（含隐藏 topology 字段，100% 兼容既有独立纹波预设 v1 存储） */
const topologyPresetField: InputField = {
  key: 'topology',
  get label() {
    return t('calculator.topology')
  },
  unit: '',
  type: 'select',
  options: [
    {
      get label() {
        return t('calculator.buck-step-down')
      },
      value: 'buck'
    },
    {
      get label() {
        return t('calculator.boost-step-up')
      },
      value: 'boost'
    }
  ]
}
const presetFields = computed<InputField[]>(() => [topologyPresetField, ...fields.value])

const keyForTopology = (topology: Topology): CalculatorDraftKey =>
  topology === 'boost' ? 'ripple-estimator:boost' : 'ripple-estimator:buck'
const draftKey = computed(() => keyForTopology(hostTopology.value))

interface RippleSessionDraft extends PanelDraft {
  boundParts: Partial<
    Record<'l' | 'cout', import('@/features/materials/calculator-linkage').BoundCalculatorPart>
  >
  decoupledNotes: Partial<Record<'l' | 'cout', PlainLocaleMessageKey>>
}

const {
  inputPanel,
  draftValid,
  readDraft,
  onUpdateModelValue,
  onUpdateUnitScales,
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
  persistRippleDraft,
  () => ({
    fields: fields.value,
    presetFields: presetFields.value,
    presetNamespace: RIPPLE_PRESET_NAMESPACE,
    beforeRestorePreset: handleBeforeRestorePreset,
    defaults: defaults.value
  }),
  {
    normalizeModel: (next) => ({ ...next, topology: hostTopology.value }),
    onFieldEdit,
    onPresetRestored,
    onResetDefaults
  }
)

const draftSession = useCalculatorSessionDraft<RippleSessionDraft>(
  () => draftKey.value,
  () => snapshotRippleDraft(hostTopology.value),
  []
)
function snapshotRippleDraft(topology: Topology): RippleSessionDraft {
  const raw = readDraft()
  return {
    ...raw,
    values: { ...raw.values, topology },
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  }
}
function persistRippleDraft(): void {
  draftSession.persist()
}

watch(hostTopology, (next, previous) => {
  saveCalculatorSessionDraft(keyForTopology(previous), snapshotRippleDraft(previous))
  draftSession.restore(() => {
    clearAllBindings()
    inputPanel.value.applyExternalDraft(defaultRippleDraftForTopology(next))
    restorePendingContexts()
  })
})

function si(k: string): number {
  return Number(ui[k]) * (unitScales[k] ?? 1)
}

function validateModelNumbers(): void {
  for (const field of fields.value) {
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

function assembleInput(): RippleInput {
  return {
    topology: hostTopology.value,
    vin: Number(ui.vin),
    vout: Number(ui.vout),
    iout: Number(ui.iout),
    fsw: si('fsw'),
    l: si('l'),
    cout: si('cout'),
    esr: Number(ui.esr),
    numCaps: Number(ui.numCaps)
  }
}

function buildBasis(): string {
  const parts = [
    t('calculator.linkage-label-value', { label: t('calculator.topology'), value: hostLabel.value })
  ]
  for (const field of fields.value) {
    const unit =
      field.unitOptions?.find((item) => item.scale === (unitScales[field.key] ?? 1))?.label ??
      field.unit
    parts.push(`${field.label}：${String(ui[field.key])}${unit ? ' ' + unit : ''}`)
  }
  return parts.join('；')
}

interface RippleSnapshot {
  input: RippleInput
  result: RippleResult
  groups: CalcResultGroup[]
  basis: string
  coutEff: number
  esrEff: number
}

function evaluateSnapshot(): { snapshot: RippleSnapshot | null; error: string } {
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
    const result = calculateRipple(input)
    const groups = formatRippleResult(result)
    const coutEff = input.cout * input.numCaps
    const esrEff = input.esr / input.numCaps
    return {
      snapshot: {
        input: { ...input },
        result,
        groups,
        basis: buildBasis(),
        coutEff,
        esrEff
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

// 唯一原子成功快照：实时派生，展示、复制、等效摘要与选型联动共用同一合法态
const live = computed(() => evaluateSnapshot())
const snapshot = computed(() => live.value.snapshot)
const errorMessage = computed(() => live.value.error)
const hasCalculated = computed(() => snapshot.value !== null)
const results = computed(() => snapshot.value?.groups ?? [])
const basis = computed(() => snapshot.value?.basis ?? '')

const effectiveSummary = computed(() => {
  const snap = snapshot.value
  if (!snap) return null
  const capText = formatSpecFormValue(snap.coutEff, 'capacitance')
  const esrText =
    snap.esrEff === 0
      ? '0 Ω'
      : snap.esrEff < 1
        ? `${Number((snap.esrEff * 1000).toPrecision(4))} mΩ`
        : `${Number(snap.esrEff.toPrecision(4))} Ω`
  return {
    numCaps: snap.input.numCaps,
    coutEffText: capText,
    esrEffText: esrText
  }
})

const { decoupleSlot } = calculatorBindingActions(boundParts, decoupledNotes)

function clearAllBindings(reason?: PlainLocaleMessageKey) {
  for (const slot of ['l', 'cout'] as const) {
    if (reason && boundParts[slot]) {
      decoupleSlot(slot, reason)
    } else {
      delete boundParts[slot]
      delete decoupledNotes[slot]
    }
  }
}

function onFieldEdit(key: string) {
  if (key === 'l') decoupleSlot('l')
  if (key === 'cout' || key === 'esr') decoupleSlot('cout')
}

function applyModelUpdate(next: Record<string, number | string>) {
  onUpdateModelValue({ ...next, topology: hostTopology.value })
}

function onPresetRestored() {
  clearAllBindings('calculator.restore-preset-unbound')
  persistRippleDraft()
}

function onResetDefaults() {
  clearAllBindings()
  persistRippleDraft()
}

/** 跨拓扑恢复旧纹波预设前先确认：取消保留当前输入，确认则切换至目标拓扑后原子恢复 */
async function handleBeforeRestorePreset(payload: CalcPresetPayload): Promise<boolean | 'handled'> {
  const presetTopology = payload.values.topology
  if (presetTopology !== 'buck' && presetTopology !== 'boost') return false
  if (presetTopology === hostTopology.value) return true

  const targetName = presetTopology === 'boost' ? 'Boost' : 'Buck'
  try {
    await ElMessageBox.confirm(
      t('calculator.switch-ripple-preset-confirm', { topology: targetName }),
      t('calculator.switch-topology-and-restore'),
      {
        confirmButtonText: t('calculator.switch-and-restore'),
        cancelButtonText: t('materials.cancel'),
        type: 'warning'
      }
    )
  } catch {
    return false
  }

  const discard = stageCrossTopologyRipplePreset(presetTopology, payload)
  const nav = currentNavigator()
  if (nav) {
    try {
      // Vue Router 在导航被取消或拦截时返回失败对象。
      if (await nav(converterSubmodeRoute(presetTopology, 'ripple'))) {
        discard()
        return false
      }
    } catch {
      discard()
      ElMessage.error(t('calculator.switch-topology-restore-failed'))
      return false
    }
  }
  emit('switch-topology', presetTopology)
  return 'handled'
}

function canCopyResult(): boolean {
  return evaluateSnapshot().snapshot !== null
}

async function linkSlot(slot: 'l' | 'cout') {
  // 动作回调层硬防御：再次同步校验实时有效态，不可仅依赖按钮 disabled
  const current = evaluateSnapshot()
  const snap = current.snapshot
  if (!snap) return

  const topology = hostTopology.value
  const name = () =>
    topology === 'boost' ? t('calculator.boost-ripple-check') : t('calculator.buck-ripple-check')
  const linkageContext = {
    sourceTopology: topology,
    sourceSubmode: 'ripple' as const
  }
  const commonSnapshot = {
    calculatorId: CALCULATOR_ID,
    ...linkageContext,
    savedAt: Date.now(),
    conditions: { ...ui, topology: hostTopology.value },
    chip: {},
    parts: { unitScales: { ...unitScales } },
    boundParts: { ...boundParts },
    ui: { panelDraft: readDraft(), decoupledNotes: { ...decoupledNotes } }
  }

  if (slot === 'l') {
    const indStr = formatSpecFormValue(snap.input.l, 'inductance')
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: name,
      calculatorRoute: calculatorRoute.value,
      ...linkageContext,
      slotKey: 'l',
      slotLabel: () => t('calculator.linkage-power-inductor'),
      category: 'inductor',
      formFields: { inductance: indStr },
      expectedReverseFields: ['inductance', 'dcr', 'isat', 'irms'],
      summaryNote: () =>
        name() +
        ' · ' +
        t('calculator.linkage-label-value', {
          label: t('calculator.linkage-power-inductor'),
          value: indStr
        }),
      snapshot: commonSnapshot,
      navigator: currentNavigator()
    })
    return
  }

  const capStr = formatSpecFormValue(snap.input.cout, 'capacitance')
  const recV = recommendCapacitorVoltageV(snap.input.vout, 1.5)
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: name,
    calculatorRoute: calculatorRoute.value,
    ...linkageContext,
    slotKey: 'cout',
    slotLabel: () => t('calculator.output-capacitor-cout'),
    category: 'mlcc',
    formFields: {
      capacitance: capStr,
      ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
    },
    expectedReverseFields: ['capacitance', 'esr', 'voltage'],
    summaryNote: () =>
      name() +
      ' · ' +
      t('calculator.linkage-label-value', {
        label: t('calculator.output-capacitor-cout'),
        value: capStr
      }) +
      (recV ? t('calculator.linkage-voltage-recommendation', { voltage: String(recV) }) : ''),
    advisoryNote: () => t('calculator.linkage-ripple-cap-advice'),
    snapshot: commonSnapshot,
    navigator: currentNavigator()
  })
}

function restorePendingContexts(allowSessionDraft = true) {
  const context = { topology: hostTopology.value, submode: 'ripple' as const }
  const stagedPreset = consumeCrossTopologyRipplePreset(hostTopology.value)
  if (stagedPreset) {
    // A deliberate preset restore supersedes older handoff material for this
    // topology only. It cannot unexpectedly reappear at the next mount.
    consumeCalculatorSnapshot(CALCULATOR_ID, context)
    consumeSelectionReturn(CALCULATOR_ID, context)
    clearAllBindings('calculator.restore-preset-unbound')
    const normalized: CalcPresetPayload = {
      values: { ...stagedPreset.values, topology: hostTopology.value },
      unitScales: { ...stagedPreset.unitScales }
    }
    if (inputPanel.value) inputPanel.value.applyExternalDraft(normalized)
    else {
      onUpdateUnitScales(normalized.unitScales)
      applyModelUpdate(normalized.values)
    }
    ElMessage.success(
      t('calculator.ripple-preset-restored', {
        topology: hostTopology.value === 'boost' ? 'Boost' : 'Buck'
      })
    )
    return
  }
  let raw: PanelDraft | undefined
  let restored = false
  const updatedFields: string[] = []
  restoreCalculatorContext<RippleSessionDraft>({
    calculatorId: CALCULATOR_ID,
    draftKey: draftKey.value,
    context,
    allowSessionDraft,
    restoreSnapshot(saved) {
      Object.assign(ui, saved.conditions, { topology: hostTopology.value })
      const savedParts = saved.parts as { unitScales?: Record<string, number> }
      if (savedParts.unitScales) Object.assign(unitScales, savedParts.unitScales)
      const snapshotUi = saved.ui as PanelSnapshotUi<'l' | 'cout'> | undefined
      raw = snapshotUi?.panelDraft
      if (raw) {
        Object.assign(ui, raw.values, { topology: hostTopology.value })
        Object.assign(unitScales, raw.unitScales)
      }
      clearAllBindings()
      Object.assign(boundParts, saved.boundParts)
      Object.assign(decoupledNotes, snapshotUi?.decoupledNotes)
      restored = true
    },
    restoreDraft(draft) {
      Object.assign(ui, draft.values, { topology: hostTopology.value })
      Object.assign(unitScales, draft.unitScales)
      clearAllBindings()
      Object.assign(boundParts, draft.boundParts)
      Object.assign(decoupledNotes, draft.decoupledNotes)
      raw = draft
    },
    applyReturn(returned) {
      if (!raw && !restored && !allowSessionDraft) raw = readDraft()
      if (returned.slotKey === 'l') {
        if (returned.patch.inductanceH !== undefined) {
          unitScales.l = returned.patch.inductanceH >= 1e-3 ? 1e-3 : 1e-6
          ui.l = Number((returned.patch.inductanceH / unitScales.l).toPrecision(5))
          updatedFields.push('l')
        }
        boundParts.l = returned.binding
        delete decoupledNotes.l
        restored = true
      } else if (returned.slotKey === 'cout') {
        if (returned.patch.capacitanceF !== undefined) {
          unitScales.cout = returned.patch.capacitanceF >= 1e-6 ? 1e-6 : 1e-9
          ui.cout = Number((returned.patch.capacitanceF / unitScales.cout).toPrecision(5))
          updatedFields.push('cout')
        }
        if (returned.patch.esrOhm !== undefined) {
          ui.esr = Number(returned.patch.esrOhm.toPrecision(4))
          updatedFields.push('esr')
        }
        boundParts.cout = returned.binding
        delete decoupledNotes.cout
        restored = true
      }
    }
  })
  syncRestoredPanel(
    inputPanel.value,
    { ...ui, topology: hostTopology.value },
    unitScales,
    raw,
    updatedFields,
    restored
  )
}

onMounted(() => draftSession.restore(() => restorePendingContexts()))
let activated = false
onActivated(() => {
  if (!activated) {
    activated = true
    return
  }
  draftSession.restore(() => restorePendingContexts(false))
})

onDeactivated(() => {
  persistRippleDraft()
})

defineExpose({
  ui,
  unitScales,
  linkSlot,
  canCopyResult,
  handleBeforeRestorePreset,
  presetStatus,
  hasPreset,
  canRestore,
  refreshPreset,
  savePreset,
  restorePreset,
  resetDefaults
})
</script>

<template>
  <component
    :is="embedded ? 'div' : CalculatorPageLayout"
    v-bind="
      embedded
        ? { class: 'ripple-embedded', 'data-testid': `ripple-workbench-${hostTopology}` }
        : {
            title: calculatorName,
            subtitle: t(
              'calculator.independent-ripple-model-capacitance-and-esr-contributions-parallel-capacitance-fixed',
              { hostLabel: String(hostLabel) }
            )
          }
    "
  >
    <template v-if="!embedded" #header-extra>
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
    <el-row :gutter="16" class="calc-grid">
      <el-col :xs="24" :md="10" :xl="8" class="calc-input-col">
        <div class="ripple-topology-chip" data-testid="ripple-locked-topology">
          <span class="chip-label">{{ t('calculator.lock-topology') }}</span>
          <strong>{{ hostLabel }}</strong>
          <span class="chip-note">{{
            t('calculator.independent-ripple-model-live-calculation')
          }}</span>
        </div>
        <CalcInputPanel
          :controller="inputPanel"
          hide-presets
          :preset-namespace="RIPPLE_PRESET_NAMESPACE"
          :before-restore-preset="handleBeforeRestorePreset"
          :fields="fields"
          :preset-fields="presetFields"
          :model-value="ui"
          :unit-scales="unitScales"
          :defaults="defaults"
        />
      </el-col>
      <el-col :xs="24" :md="14" :xl="16" class="calc-result-col">
        <template v-if="hasCalculated">
          <div
            v-if="effectiveSummary"
            class="ripple-effective-bar"
            data-testid="ripple-effective-summary"
          >
            <span
              >{{ t('calculator.effective-output-capacitance')
              }}<strong>{{ effectiveSummary.coutEffText }}</strong
              >{{
                t('calculator.parallel-capacitor-count', {
                  count: String(effectiveSummary.numCaps)
                })
              }}</span
            >
            <span
              >{{ t('calculator.equivalent-esr')
              }}<strong>{{ effectiveSummary.esrEffText }}</strong></span
            >
          </div>
          <CalcResultPanel :groups="results" :basis="basis" :can-copy="canCopyResult" />
          <div class="ripple-linkage" :aria-label="t('calculator.ripple-component-selection')">
            <div class="ripple-linkage-actions">
              <CalcLinkButton
                variant="bar"
                :slot-label="t('calculator.inductor-l')"
                test-id="ripple-link-l"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.l?.partNumber"
                @click="linkSlot('l')"
              />
              <CalcLinkButton
                variant="bar"
                :slot-label="t('calculator.output-capacitor-cout')"
                test-id="ripple-link-cout"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.cout?.partNumber"
                @click="linkSlot('cout')"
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
              slot-key="cout"
              :slot-label="t('calculator.output-capacitor-cout')"
              :binding="boundParts.cout"
              :decoupled-note="decoupledNotes.cout"
              @clear="delete boundParts.cout"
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
  </component>
</template>

<style scoped>
.ripple-embedded {
  max-width: 1080px;
  margin-top: 14px;
}

.ripple-topology-chip {
  display: flex;
  padding: 8px 12px;
  margin-bottom: 10px;
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card, 10px);
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ripple-topology-chip .chip-label {
  color: var(--el-text-color-secondary);
}

.ripple-topology-chip .chip-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.ripple-effective-bar {
  display: flex;
  padding: 8px 12px;
  margin-bottom: 10px;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-card, 10px);
  flex-wrap: wrap;
  gap: 6px 18px;
}

.ripple-effective-bar strong {
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
}

.calc-input-col {
  position: sticky;
  top: 16px;
  align-self: flex-start;
}

.calc-result-col {
  min-width: 0;
}

.calc-empty {
  padding: 48px 0;
}

.ripple-linkage {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}

.ripple-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
