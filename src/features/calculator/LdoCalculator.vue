<script setup lang="ts">
import { tr, t } from '@/composables/useLocale'
import { calculatorError, calculatorText } from './calculator-language'
/**
 * LDO 功耗、热耗散与外围元件计算器。
 *
 * 三层输入结构：系统工况 / 芯片参数（预留后期 LDO 芯片导入接缝）/ 外围元件槽位（支持阻/容双向选型联动）。
 */
import { computed, getCurrentInstance, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import type { InputField } from './CalcInputPanel.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import { changeDraftUnit } from './changeDraftUnit'
import { numOrRaw, readFormPreset, reportPresetSave } from './formPreset'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import {
  calculateLdo,
  defaultLdoInput,
  formatLdoResult,
  LDO_VFB_PRESETS_V,
  type LdoInput,
  type LdoOutputMode
} from '@/features/calculator/presentation/ldo'
import { pairFeedback, type FeedbackAnchor, type FeedbackPairStatus } from '@/domain/electrical'
import { formatSpecFormValue } from '@/features/calculator/presentation/e-series'
import {
  formatPower,
  formatResistance,
  formatVoltage
} from '@/features/calculator/presentation/common'
import { formatFeedbackDeviation } from '@/features/calculator/presentation/selection-display'
import { resolveCalcPresetNamespace } from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type CalculatorContextSnapshot,
  type LinkageNavigator
} from '@/features/materials/calculator-linkage'
import { getCalculatorSessionDraft, saveCalculatorSessionDraft } from './calculator-session-draft'

defineOptions({ name: 'LdoCalculator' })

const CALCULATOR_ID = 'ldo-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/ldo'

type LdoSlotKey = 'cin' | 'cout' | 'rt' | 'rb'

const route = useRoute()
const instance = getCurrentInstance()

function currentNavigator(): LinkageNavigator | null {
  const router = instance?.appContext.config.globalProperties.$router as
    | { push?: LinkageNavigator }
    | undefined
  return typeof router?.push === 'function' ? (to) => router.push!(to) : null
}

const capUnits = [
  { label: 'nF', scale: 1e-9 },
  { label: 'μF', scale: 1e-6 },
  { label: 'mF', scale: 1e-3 }
]
const resUnits = [
  { label: 'Ω', scale: 1 },
  { label: 'kΩ', scale: 1e3 },
  { label: 'MΩ', scale: 1e6 }
]
const iqUnits = [
  { label: 'μA', scale: 1e-6 },
  { label: 'mA', scale: 1e-3 }
]
const currentUnits = [
  { label: 'mA', scale: 1e-3 },
  { label: 'A', scale: 1 }
]

const presetFields: InputField[] = [
  { key: 'vin', label: '输入电压 Vin', unit: 'V' },
  { key: 'vout', label: '目标输出 Vout', unit: 'V' },
  { key: 'iout', label: '负载电流 Iout', unit: 'mA', unitOptions: currentUnits },
  { key: 'ta', label: '环境温度 Ta', unit: '°C' },
  {
    key: 'mode',
    label: '输出模式',
    unit: '',
    type: 'select',
    options: [
      { label: '可调输出（FB）', value: 'adjustable' },
      { label: '固定输出', value: 'fixed' }
    ]
  },
  { key: 'vdropout', label: '压差 Vdropout', unit: 'V' },
  { key: 'iq', label: '静态电流 Iq', unit: 'μA', unitOptions: iqUnits },
  { key: 'rThetaJa', label: '热阻 RθJA', unit: '°C/W' },
  { key: 'tjMax', label: '最大结温 Tj(max)', unit: '°C' },
  { key: 'vfb', label: '反馈基准 Vfb', unit: 'V' }
]

const base = defaultLdoInput()

const conditions = reactive({
  vin: String(base.conditions.vin),
  vout: String(base.conditions.vout),
  iout: '300',
  ta: String(base.conditions.ta)
})

const chip = reactive({
  mode: base.chip.mode as LdoOutputMode,
  vdropout: String(base.chip.vdropout),
  iq: '50',
  rThetaJa: String(base.chip.rThetaJa),
  tjMax: String(base.chip.tjMax),
  vfb: String(base.chip.vfb)
})

const parts = reactive({
  cin: '1',
  cout: '10',
  cinVoltageV: '',
  coutVoltageV: '',
  rt: '31.6',
  rb: '10'
})

const scales = reactive<Record<string, number>>({
  iout: 1e-3,
  iq: 1e-6,
  cin: 1e-6,
  cout: 1e-6,
  rt: 1e3,
  rb: 1e3
})

const linkedFb = ref(true)
const fbAnchor = ref<FeedbackAnchor>('rb')
const fbStatus = ref<FeedbackPairStatus>('matched')
const boundParts = reactive<Partial<Record<LdoSlotKey, BoundCalculatorPart>>>({})
const decoupledNotes = reactive<Partial<Record<LdoSlotKey, string>>>({})

function decoupleSlot(slot: LdoSlotKey, reason = '已手动修改参数，解除原厂料号绑定'): void {
  if (boundParts[slot]) {
    delete boundParts[slot]
    decoupledNotes[slot] = reason
  }
}

function clearBinding(slot: LdoSlotKey): void {
  delete boundParts[slot]
  delete decoupledNotes[slot]
}

function readNum(
  raw: string,
  label: string,
  scale = 1,
  allowZero = false,
  allowNegative = false
): number {
  if (classifyNumber(raw) !== 'complete') throw new Error('请填写完整数值：' + label)
  const n = Number(raw)
  const value = n * scale
  if (!Number.isFinite(value) || (n !== 0 && value === 0)) {
    throw new Error(label + '超出可表示数值范围')
  }
  if (!allowNegative && (allowZero ? value < 0 : value <= 0)) {
    throw new Error(label + (allowZero ? '须为非负数值' : '须为正数'))
  }
  return value
}

function updateFeedbackPair(): void {
  if (chip.mode !== 'adjustable' || !linkedFb.value) return
  fbStatus.value = 'unavailable'
  try {
    const vout = readNum(conditions.vout, '目标输出电压')
    const vfb = readNum(chip.vfb, '反馈基准电压 Vfb')
    const fixed = fbAnchor.value
    const companion = fixed === 'rb' ? 'rt' : 'rb'
    const fixedVal = readNum(
      parts[fixed],
      fixed === 'rt' ? '上端电阻 Rt' : '下端电阻 Rb',
      scales[fixed],
      fixed === 'rt'
    )
    const compRaw = parts[companion]
    const compVal =
      classifyNumber(compRaw) === 'complete' ? Number(compRaw) * scales[companion] : NaN
    const current = fixed === 'rb' ? { rt: compVal, rb: fixedVal } : { rt: fixedVal, rb: compVal }
    const next = pairFeedback(vout, vfb, fixed, current)
    fbStatus.value = next.status
    if (next.status !== 'unavailable' && next[companion] !== compVal) {
      const displayVal = next[companion] / scales[companion]
      if (!Number.isFinite(displayVal) || (next[companion] > 0 && displayVal === 0)) {
        scales[companion] = 1
      }
      parts[companion] = String(Number((next[companion] / scales[companion]).toPrecision(4)))
      decoupleSlot(companion, '反馈自动重算已更新阻值，解除原绑定料号')
    }
  } catch {
    // 校验错误由 live 计算结果统一展示
  }
}

function setMode(mode: LdoOutputMode): void {
  chip.mode = mode
  if (mode === 'adjustable') updateFeedbackPair()
}

function setVfbPreset(value: number): void {
  chip.vfb = String(value)
  updateFeedbackPair()
}

function onConditionInput(key: keyof typeof conditions, value: string): void {
  conditions[key] = value
  if (key === 'vout') updateFeedbackPair()
}

function onChipInput(key: 'vdropout' | 'iq' | 'rThetaJa' | 'tjMax' | 'vfb', value: string): void {
  chip[key] = value
  if (key === 'vfb') updateFeedbackPair()
}

function onPartInput(slot: LdoSlotKey, field: keyof typeof parts, value: string): void {
  parts[field] = value
  decoupleSlot(slot)
  if (slot === 'rt' || slot === 'rb') {
    fbAnchor.value = slot
    updateFeedbackPair()
  }
}

function changeScale(target: Record<string, string>, key: string, nextScale: number): void {
  changeDraftUnit(target, scales, key, nextScale, 6)
}

function resetDefaults(): void {
  conditions.vin = String(base.conditions.vin)
  conditions.vout = String(base.conditions.vout)
  conditions.iout = '300'
  conditions.ta = String(base.conditions.ta)
  chip.mode = base.chip.mode
  chip.vdropout = String(base.chip.vdropout)
  chip.iq = '50'
  chip.rThetaJa = String(base.chip.rThetaJa)
  chip.tjMax = String(base.chip.tjMax)
  chip.vfb = String(base.chip.vfb)
  parts.cin = '1'
  parts.cout = '10'
  parts.cinVoltageV = ''
  parts.coutVoltageV = ''
  parts.rt = '31.6'
  parts.rb = '10'
  scales.iout = 1e-3
  scales.iq = 1e-6
  scales.cin = 1e-6
  scales.cout = 1e-6
  scales.rt = 1e3
  scales.rb = 1e3
  linkedFb.value = true
  fbAnchor.value = 'rb'
  for (const key of ['cin', 'cout', 'rt', 'rb'] as const) clearBinding(key)
  updateFeedbackPair()
}

const presetNamespace = computed(() => resolveCalcPresetNamespace(route, CALCULATOR_ROUTE))

function presetDraft() {
  return {
    values: {
      vin: numOrRaw(conditions.vin),
      vout: numOrRaw(conditions.vout),
      iout: numOrRaw(conditions.iout),
      ta: numOrRaw(conditions.ta),
      mode: chip.mode,
      vdropout: numOrRaw(chip.vdropout),
      iq: numOrRaw(chip.iq),
      rThetaJa: numOrRaw(chip.rThetaJa),
      tjMax: numOrRaw(chip.tjMax),
      vfb: numOrRaw(chip.vfb)
    },
    unitScales: {
      iout: scales.iout,
      iq: scales.iq
    }
  }
}

const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
  useCalcPreset(
    () => presetNamespace.value,
    presetDraft,
    () => presetFields
  )

function savePreset(): void {
  reportPresetSave(writePreset(), '已保存系统工况与芯片参数预设', {
    invalid: '工况或芯片参数存在未完成或非法数值'
  })
}

function restorePreset(): void {
  const payload = readFormPreset(readPreset())
  if (!payload) return
  const v = payload.values
  conditions.vin = String(v.vin)
  conditions.vout = String(v.vout)
  conditions.iout = String(v.iout)
  conditions.ta = String(v.ta)
  chip.mode = v.mode === 'fixed' ? 'fixed' : 'adjustable'
  chip.vdropout = String(v.vdropout)
  chip.iq = String(v.iq)
  chip.rThetaJa = String(v.rThetaJa)
  chip.tjMax = String(v.tjMax)
  chip.vfb = String(v.vfb)
  scales.iout = payload.unitScales.iout ?? 1e-3
  scales.iq = payload.unitScales.iq ?? 1e-6
  for (const key of ['cin', 'cout', 'rt', 'rb'] as const) clearBinding(key)
  updateFeedbackPair()
  persistLdoDraft()
  ElMessage.success('已恢复工况与芯片参数预设')
}

const live = computed(() => {
  try {
    const input: LdoInput = {
      conditions: {
        vin: readNum(conditions.vin, '输入电压 Vin'),
        vout: readNum(conditions.vout, '目标输出 Vout'),
        iout: readNum(conditions.iout, '负载电流 Iout', scales.iout, true),
        ta: readNum(conditions.ta, '环境温度 Ta', 1, true, true)
      },
      chip: {
        mode: chip.mode,
        vdropout: readNum(chip.vdropout, '压差 Vdropout', 1, true),
        iq: readNum(chip.iq, '静态电流 Iq', scales.iq, true),
        rThetaJa: readNum(chip.rThetaJa, '热阻 RθJA'),
        tjMax: readNum(chip.tjMax, '最大允许结温 Tj(max)', 1, true, true),
        vfb: chip.mode === 'adjustable' ? readNum(chip.vfb, '反馈基准 Vfb') : base.chip.vfb
      },
      parts: {
        cin: readNum(parts.cin, '输入电容 Cin', scales.cin),
        cout: readNum(parts.cout, '输出电容 Cout', scales.cout),
        cinVoltageV: parts.cinVoltageV.trim() ? readNum(parts.cinVoltageV, 'Cin 额定耐压') : null,
        coutVoltageV: parts.coutVoltageV.trim()
          ? readNum(parts.coutVoltageV, 'Cout 额定耐压')
          : null,
        rt: chip.mode === 'adjustable' ? readNum(parts.rt, '上端电阻 Rt', scales.rt, true) : 0,
        rb: chip.mode === 'adjustable' ? readNum(parts.rb, '下端电阻 Rb', scales.rb) : 10e3
      }
    }
    const result = calculateLdo(input)
    const groups = formatLdoResult(result, input)
    return { data: { input, result, groups }, error: '' }
  } catch (err) {
    return { data: null, error: calculatorError(err) }
  }
})

function buildSnapshot(): CalculatorContextSnapshot {
  return {
    calculatorId: CALCULATOR_ID,
    savedAt: Date.now(),
    conditions: { ...conditions },
    chip: { ...chip },
    parts: { ...parts, scales: { ...scales } },
    boundParts: { ...boundParts },
    ui: { linkedFb: linkedFb.value, fbAnchor: fbAnchor.value }
  }
}

async function linkSlotToSelection(slot: LdoSlotKey): Promise<void> {
  const current = live.value.data
  if (!current) {
    ElMessage.warning('请先修正当前输入再跳转选型匹配')
    return
  }
  const { input, result } = current
  if (slot === 'cin' || slot === 'cout') {
    const capVal = slot === 'cin' ? input.parts.cin : input.parts.cout
    const recV = slot === 'cin' ? result.cinRecommendedVoltageV : result.coutRecommendedVoltageV
    const label = slot === 'cin' ? '输入电容 Cin' : '输出电容 Cout'
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: 'LDO 功耗与热耗散',
      calculatorRoute: CALCULATOR_ROUTE,
      slotKey: slot,
      slotLabel: label,
      category: 'mlcc',
      formFields: {
        capacitance: formatSpecFormValue(capVal, 'capacitance'),
        ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
      },
      expectedReverseFields: ['capacitance', 'esr', 'voltage'],
      summaryNote: `${label}：容值 ${formatSpecFormValue(capVal, 'capacitance')}${recV ? ` · 建议耐压 ≥ ${recV}V` : ''}`,
      advisoryNote:
        '电容规格匹配按标称容值精确查找；MLCC 直流偏置下的有效容值低于标称值，请结合耐压与介质留足余量。',
      snapshot: buildSnapshot(),
      navigator: currentNavigator()
    })
    return
  }

  if (chip.mode !== 'adjustable' || !result.feedback) return
  const rVal = slot === 'rt' ? input.parts.rt : input.parts.rb
  const tier = slot === 'rt' ? result.rtPowerTier : result.rbPowerTier
  const label = slot === 'rt' ? '反馈上端电阻 Rt' : '反馈下端电阻 Rb'
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: 'LDO 功耗与热耗散',
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: slot,
    slotLabel: label,
    category: 'resistor',
    formFields: {
      resistance: formatSpecFormValue(rVal, 'resistance'),
      tolerance: '±1%',
      ...(tier ? { power: tier.standardPower } : {})
    },
    expectedReverseFields: ['resistance', 'tolerance', 'power'],
    summaryNote: `${label}：阻值 ${formatSpecFormValue(rVal, 'resistance')} · ±1%${tier ? ` · 功率档 ${tier.standardPower}` : ''}`,
    snapshot: buildSnapshot(),
    navigator: currentNavigator()
  })
}

interface LdoSessionDraft {
  conditions: typeof conditions
  chip: typeof chip
  parts: typeof parts
  scales: Record<string, number>
  linkedFb: boolean
  fbAnchor: FeedbackAnchor
  boundParts: Partial<Record<LdoSlotKey, BoundCalculatorPart>>
  decoupledNotes: Partial<Record<LdoSlotKey, string>>
}

let draftReady = false

function persistLdoDraft(): void {
  if (!draftReady) return
  saveCalculatorSessionDraft<LdoSessionDraft>(CALCULATOR_ID, {
    conditions: { ...conditions },
    chip: { ...chip },
    parts: { ...parts },
    scales: { ...scales },
    linkedFb: linkedFb.value,
    fbAnchor: fbAnchor.value,
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  })
}

function resetDefaultsAndDraft(): void {
  resetDefaults()
  persistLdoDraft()
}

function applyReturnPayload(): void {
  const snapshot = consumeCalculatorSnapshot(CALCULATOR_ID)
  if (snapshot) {
    Object.assign(conditions, snapshot.conditions)
    Object.assign(chip, snapshot.chip)
    const savedParts = snapshot.parts as Record<string, unknown>
    if (savedParts.scales && typeof savedParts.scales === 'object') {
      Object.assign(scales, savedParts.scales)
    }
    for (const key of ['cin', 'cout', 'cinVoltageV', 'coutVoltageV', 'rt', 'rb'] as const) {
      const val = savedParts[key]
      if (typeof val === 'string') parts[key] = val
    }
    for (const key of ['cin', 'cout', 'rt', 'rb'] as const) {
      delete boundParts[key]
      delete decoupledNotes[key]
    }
    Object.assign(boundParts, snapshot.boundParts)
    const ui = snapshot.ui as { linkedFb?: boolean; fbAnchor?: FeedbackAnchor } | undefined
    if (typeof ui?.linkedFb === 'boolean') linkedFb.value = ui.linkedFb
    if (ui?.fbAnchor === 'rt' || ui?.fbAnchor === 'rb') fbAnchor.value = ui.fbAnchor
  } else {
    const sessionDraft = getCalculatorSessionDraft<LdoSessionDraft>(CALCULATOR_ID)
    if (sessionDraft) {
      Object.assign(conditions, sessionDraft.conditions)
      Object.assign(chip, sessionDraft.chip)
      Object.assign(parts, sessionDraft.parts)
      Object.assign(scales, sessionDraft.scales)
      linkedFb.value = sessionDraft.linkedFb
      fbAnchor.value = sessionDraft.fbAnchor
      for (const key of ['cin', 'cout', 'rt', 'rb'] as const) clearBinding(key)
      Object.assign(boundParts, sessionDraft.boundParts)
      Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
    }
  }

  const returned = consumeSelectionReturn(CALCULATOR_ID)
  if (!returned) return
  const slot = returned.slotKey as LdoSlotKey
  const { patch, binding } = returned

  // 严格局部合并：仅更新候选提供的电性字段，缺失字段保留原值
  if (slot === 'cin' || slot === 'cout') {
    if (patch.capacitanceF !== undefined) {
      scales[slot] = patch.capacitanceF >= 1e-6 ? 1e-6 : 1e-9
      parts[slot] = String(Number((patch.capacitanceF / scales[slot]).toPrecision(5)))
    }
    if (patch.ratedVoltageV !== undefined) {
      parts[slot === 'cin' ? 'cinVoltageV' : 'coutVoltageV'] = String(patch.ratedVoltageV)
    }
    boundParts[slot] = binding
    delete decoupledNotes[slot]
  } else if (slot === 'rt' || slot === 'rb') {
    if (patch.resistanceOhm !== undefined) {
      scales[slot] = patch.resistanceOhm >= 1e3 ? 1e3 : 1
      parts[slot] = String(Number((patch.resistanceOhm / scales[slot]).toPrecision(5)))
      // 反向带回真实阻值时关闭自动锁定配对，避免立即被覆盖
      linkedFb.value = false
    }
    boundParts[slot] = binding
    delete decoupledNotes[slot]
  }
}

applyReturnPayload()
draftReady = true
persistLdoDraft()

watch(
  [conditions, chip, parts, scales, linkedFb, fbAnchor, boundParts, decoupledNotes],
  () => {
    persistLdoDraft()
  },
  { deep: true }
)

onBeforeUnmount(() => {
  persistLdoDraft()
})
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
        :aria-label="t('calculator.operating-conditions-2')"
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
        {{ calculatorText(live.error) }}
      </div>
      <template v-else-if="live.data">
        <div
          v-if="!live.data.result.dropoutOk"
          class="notice danger"
          role="alert"
          data-testid="ldo-dropout-warning"
        >
          {{
            tr(
              `压差不足：Vin − Vout = ${formatVoltage(live.data.result.headroomV)}，低于 Vdropout（缺口 ${formatVoltage(Math.abs(live.data.result.dropoutMarginV))}）。`,
              `Insufficient headroom: Vin − Vout = ${formatVoltage(live.data.result.headroomV)}, below Vdropout (shortfall ${formatVoltage(Math.abs(live.data.result.dropoutMarginV))}).`
            )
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
              ? tr(
                  `结温超限：估算 Tj = ${live.data.result.tjEstimatedC.toFixed(1)} °C > Tj(max) ${live.data.input.chip.tjMax} °C，请降低压差/电流或改善散热。`,
                  `Junction temperature exceeds limit: estimated Tj = ${live.data.result.tjEstimatedC.toFixed(1)} °C > Tj(max) ${live.data.input.chip.tjMax} °C. Reduce dropout/current or improve cooling.`
                )
              : tr(
                  `热余量偏紧：估算 Tj = ${live.data.result.tjEstimatedC.toFixed(1)} °C，距 Tj(max) 仅余 ${live.data.result.tjMarginC.toFixed(1)} °C（建议 ≥ 20 °C）。`,
                  `Low thermal margin: estimated Tj = ${live.data.result.tjEstimatedC.toFixed(1)} °C, only ${live.data.result.tjMarginC.toFixed(1)} °C below Tj(max) (≥ 20 °C recommended).`
                )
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
                <span>{{ t('calculator.nominal-capacitance-2') }}</span>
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
                        ? tr(
                            `建议 ≥ ${live.data.result.cinRecommendedVoltageV}`,
                            `Recommended ≥ ${live.data.result.cinRecommendedVoltageV}`
                          )
                        : t('calculator.optional-2')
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
                <span>{{ t('calculator.nominal-capacitance-2') }}</span>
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
                        ? tr(
                            `建议 ≥ ${live.data.result.coutRecommendedVoltageV}`,
                            `Recommended ≥ ${live.data.result.coutRecommendedVoltageV}`
                          )
                        : t('calculator.optional-2')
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

<style scoped>
.ldo-page {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  color: var(--el-text-color-primary);
  container-type: inline-size;
  container-name: ldo-page;
}

.calc-card,
.details {
  padding: 12px 14px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.card-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

.mode-switch {
  display: inline-flex;
  overflow: hidden;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
}

.mode-switch button {
  padding: 4px 10px;
  font-size: 12px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  background: var(--el-fill-color-blank);
  border: 0;
}

.mode-switch button[aria-selected='true'] {
  color: var(--tool-wb-accent-contrast);
  background: var(--el-color-primary);
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px 14px;
}

.calc-field {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--el-text-color-regular);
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

.control {
  display: flex;
  align-items: center;
  gap: 4px;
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
  border-radius: 5px;
  box-sizing: border-box;
}

.control input {
  width: 104px;
  min-width: 0;
}

.unit {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.preset-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.chip-btn,
.preset-actions button {
  min-height: 28px;
  padding: 3px 9px;
  font-size: 12px;
  color: var(--el-text-color-primary);
  cursor: pointer;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 5px;
}

.chip-btn[aria-pressed='true'],
.chip-btn:hover,
.preset-actions button:hover {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.notice {
  padding: 9px 12px;
  font-size: 12.5px;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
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
  border-radius: 9px;
}

.readouts dt {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.readouts dd {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 650;
}

.readouts dd.note {
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}

.lock-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--el-text-color-regular);
  cursor: pointer;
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

.slot-card {
  display: grid;
  padding: 10px 12px;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  gap: 8px;
}

.slot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.slot-inputs {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px 14px;
}

.slot-meta {
  display: grid;
  gap: 2px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.detail-body {
  display: grid;
  gap: 10px;
  margin-top: 10px;
}

.preset-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.preset-hint {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
