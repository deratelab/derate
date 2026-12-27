<script setup lang="ts">
import { tr, t } from '@/composables/useLocale'
import { calculatorError } from './calculator-language'
/**
 * 通用分压 / 限流 / 采样电阻计算器。
 *
 * 复用公共 E24 / E96 标准值与封装功率档向上归档，支持电阻规格匹配双向联动与手改即脱钩。
 */
import { computed, getCurrentInstance, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import { copyCalcResult } from './copyCalcResult'
import CalcResultPanel from './CalcResultPanel.vue'
import type { InputField } from './CalcInputPanel.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import { changeDraftUnit } from './changeDraftUnit'
import { numOrRaw, readFormPreset, reportPresetSave } from './formPreset'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import {
  calculateCurrentLimit,
  calculateCurrentSense,
  calculateDivider,
  formatCurrentLimitResult,
  formatCurrentSenseResult,
  formatDividerResult,
  formatResistorNetworkCopyText,
  pairDividerResistor,
  type DividerSeries,
  type ResistorNetworkMode
} from '@/features/calculator/presentation/resistor-network'
import { formatSpecFormValue } from '@/features/calculator/presentation/e-series'
import {
  formatCurrent,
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

defineOptions({ name: 'ResistorNetworkCalculator' })

const CALCULATOR_ID = 'resistor-network-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/resistor-network'

type ResistorSlotKey = 'r1' | 'r2' | 'rLimit' | 'rSense'

const route = useRoute()
const instance = getCurrentInstance()

function currentNavigator(): LinkageNavigator | null {
  const router = instance?.appContext.config.globalProperties.$router as
    | { push?: LinkageNavigator }
    | undefined
  return typeof router?.push === 'function' ? (to) => router.push!(to) : null
}

const resUnits = [
  { label: 'mΩ', scale: 1e-3 },
  { label: 'Ω', scale: 1 },
  { label: 'kΩ', scale: 1e3 },
  { label: 'MΩ', scale: 1e6 }
]
const curUnits = [
  { label: 'mA', scale: 1e-3 },
  { label: 'A', scale: 1 }
]
const senseVoltUnits = [
  { label: 'mV', scale: 1e-3 },
  { label: 'V', scale: 1 }
]

const mode = ref<ResistorNetworkMode>('divider')
const series = ref<DividerSeries>('E96')
const derating = ref('2')

// 第一层：系统工况
const dividerCond = reactive({ vin: '12', voutTarget: '3.3' })
const limitCond = reactive({ vSupply: '5', vForward: '2.0', iTarget: '10' })
const senseCond = reactive({ iMax: '2', vSenseTarget: '100' })

// 第三层：外围电阻槽位
const parts = reactive({
  r1: '26.1',
  r2: '10',
  rLimit: '300',
  rSense: '50'
})
const scales = reactive<Record<string, number>>({
  r1: 1e3,
  r2: 1e3,
  rLimit: 1,
  rSense: 1e-3,
  iTarget: 1e-3,
  vSenseTarget: 1e-3
})

const dividerLocked = ref(true)
const dividerAnchor = ref<'r1' | 'r2'>('r2')
const boundParts = reactive<Partial<Record<ResistorSlotKey, BoundCalculatorPart>>>({})
const decoupledNotes = reactive<Partial<Record<ResistorSlotKey, string>>>({})

function decoupleSlot(slot: ResistorSlotKey, reason = '已手动修改参数，解除原厂料号绑定'): void {
  if (boundParts[slot]) {
    delete boundParts[slot]
    decoupledNotes[slot] = reason
  }
}

function clearBinding(slot: ResistorSlotKey): void {
  delete boundParts[slot]
  delete decoupledNotes[slot]
}

function readNum(raw: string, label: string, scale = 1, allowZero = false): number {
  if (classifyNumber(raw) !== 'complete') throw new Error('请填写完整数值：' + label)
  const n = Number(raw)
  const value = n * scale
  if (!Number.isFinite(value) || (n !== 0 && value === 0) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(label + (allowZero ? '须为非负有限值' : '须为正有限值'))
  }
  return value
}

function updateDividerPair(): void {
  if (mode.value !== 'divider' || !dividerLocked.value) return
  try {
    const vin = readNum(dividerCond.vin, '输入电压 Vin')
    const vout = readNum(dividerCond.voutTarget, '目标输出电压')
    const anchor = dividerAnchor.value
    const companion = anchor === 'r2' ? 'r1' : 'r2'
    const anchorVal = readNum(
      parts[anchor],
      anchor === 'r1' ? '上端电阻 R1' : '下端电阻 R2',
      scales[anchor]
    )
    const paired = pairDividerResistor(vin, vout, anchor, anchorVal, series.value)
    const nextVal = paired[companion]
    const displayed = nextVal / scales[companion]
    if (!Number.isFinite(displayed) || (nextVal > 0 && displayed === 0)) {
      scales[companion] = 1
    }
    parts[companion] = String(Number((nextVal / scales[companion]).toPrecision(4)))
    decoupleSlot(companion, '分压自动配对已更新阻值，解除原绑定料号')
  } catch {
    // 校验错误由 live 结果区展示
  }
}

function onDividerCondInput(key: keyof typeof dividerCond, val: string): void {
  dividerCond[key] = val
  updateDividerPair()
}

function onPartInput(slot: ResistorSlotKey, val: string): void {
  parts[slot] = val
  decoupleSlot(slot)
  if (slot === 'r1' || slot === 'r2') {
    dividerAnchor.value = slot
    updateDividerPair()
  }
}

function adoptStandardResistance(slot: 'rLimit' | 'rSense', nominalOhm: number): void {
  scales[slot] = nominalOhm >= 1e6 ? 1e6 : nominalOhm >= 1e3 ? 1e3 : nominalOhm >= 1 ? 1 : 1e-3
  parts[slot] = String(Number((nominalOhm / scales[slot]).toPrecision(4)))
  decoupleSlot(slot, '已采用标准阻值，解除原绑定料号')
}

function changeScale(target: Record<string, string>, key: string, nextScale: number): void {
  changeDraftUnit(target, scales, key, nextScale, 6)
}

const presetFields: InputField[] = [
  {
    key: 'mode',
    label: '计算模式',
    unit: '',
    type: 'select',
    options: [
      { label: '分压网络', value: 'divider' },
      { label: '限流电阻', value: 'current-limit' },
      { label: '电流采样', value: 'current-sense' }
    ]
  },
  {
    key: 'series',
    label: '标准序列',
    unit: '',
    type: 'select',
    options: [
      { label: 'E96 (±1%)', value: 'E96' },
      { label: 'E24 (±5%)', value: 'E24' }
    ]
  },
  { key: 'derating', label: '功率降额系数', unit: '' },
  { key: 'vin', label: '分压 Vin', unit: 'V' },
  { key: 'voutTarget', label: '分压 Vout', unit: 'V' },
  { key: 'vSupply', label: '限流供电 Vsupply', unit: 'V' },
  { key: 'vForward', label: '负载压降 Vf', unit: 'V' },
  { key: 'iTarget', label: '目标电流 Itarget', unit: 'mA', unitOptions: curUnits },
  { key: 'iMax', label: '最大采样电流 Imax', unit: 'A' },
  { key: 'vSenseTarget', label: '采样压降 Vsense', unit: 'mV', unitOptions: senseVoltUnits }
]

const presetNamespace = computed(() => resolveCalcPresetNamespace(route, CALCULATOR_ROUTE))

function presetDraft() {
  return {
    values: {
      mode: mode.value,
      series: series.value,
      derating: numOrRaw(derating.value),
      vin: numOrRaw(dividerCond.vin),
      voutTarget: numOrRaw(dividerCond.voutTarget),
      vSupply: numOrRaw(limitCond.vSupply),
      vForward: numOrRaw(limitCond.vForward),
      iTarget: numOrRaw(limitCond.iTarget),
      iMax: numOrRaw(senseCond.iMax),
      vSenseTarget: numOrRaw(senseCond.vSenseTarget)
    },
    unitScales: {
      iTarget: scales.iTarget,
      vSenseTarget: scales.vSenseTarget
    }
  }
}

const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
  useCalcPreset(
    () => presetNamespace.value,
    presetDraft,
    () => presetFields
  )

function validDerating(value: string | number): boolean {
  if (Number.isFinite(Number(value)) && Number(value) >= 1) return true
  ElMessage.error('功率降额系数须为有限数且 ≥ 1')
  return false
}

function savePreset(): void {
  if (!validDerating(derating.value)) return
  reportPresetSave(writePreset(), '已保存工况预设')
}

function restorePreset(): void {
  const payload = readFormPreset(readPreset())
  if (!payload) return
  const v = payload.values
  if (!validDerating(v.derating)) return
  mode.value = (v.mode as ResistorNetworkMode) || 'divider'
  series.value = v.series === 'E24' ? 'E24' : 'E96'
  derating.value = String(v.derating)
  dividerCond.vin = String(v.vin)
  dividerCond.voutTarget = String(v.voutTarget)
  limitCond.vSupply = String(v.vSupply)
  limitCond.vForward = String(v.vForward)
  limitCond.iTarget = String(v.iTarget)
  senseCond.iMax = String(v.iMax)
  senseCond.vSenseTarget = String(v.vSenseTarget)
  scales.iTarget = payload.unitScales.iTarget ?? 1e-3
  scales.vSenseTarget = payload.unitScales.vSenseTarget ?? 1e-3
  for (const key of ['r1', 'r2', 'rLimit', 'rSense'] as const) clearBinding(key)
  updateDividerPair()
  persistRnDraft()
  ElMessage.success('已恢复工况预设')
}

function resetDefaults(): void {
  mode.value = 'divider'
  series.value = 'E96'
  derating.value = '2'
  dividerCond.vin = '12'
  dividerCond.voutTarget = '3.3'
  limitCond.vSupply = '5'
  limitCond.vForward = '2.0'
  limitCond.iTarget = '10'
  senseCond.iMax = '2'
  senseCond.vSenseTarget = '100'
  parts.r1 = '26.1'
  parts.r2 = '10'
  parts.rLimit = '300'
  parts.rSense = '50'
  scales.r1 = 1e3
  scales.r2 = 1e3
  scales.rLimit = 1
  scales.rSense = 1e-3
  scales.iTarget = 1e-3
  scales.vSenseTarget = 1e-3
  dividerLocked.value = true
  dividerAnchor.value = 'r2'
  for (const key of ['r1', 'r2', 'rLimit', 'rSense'] as const) clearBinding(key)
  updateDividerPair()
  persistRnDraft()
}

const live = computed(() => {
  try {
    const derate = readNum(derating.value, '功率降额系数')
    if (mode.value === 'divider') {
      const result = calculateDivider(
        {
          vin: readNum(dividerCond.vin, '输入电压 Vin'),
          voutTarget: readNum(dividerCond.voutTarget, '目标输出电压'),
          series: series.value,
          derating: derate
        },
        {
          anchor: dividerAnchor.value,
          r1: readNum(parts.r1, '上端电阻 R1', scales.r1, true),
          r2: readNum(parts.r2, '下端电阻 R2', scales.r2)
        }
      )
      return {
        error: '',
        divider: result,
        limit: null,
        sense: null,
        groups: formatDividerResult(result)
      }
    }
    if (mode.value === 'current-limit') {
      const result = calculateCurrentLimit(
        {
          vSupply: readNum(limitCond.vSupply, '供电电压 Vsupply'),
          vForward: readNum(limitCond.vForward, '负载压降 Vf', 1, true),
          iTarget: readNum(limitCond.iTarget, '目标电流 Itarget', scales.iTarget),
          series: series.value,
          derating: derate
        },
        readNum(parts.rLimit, '限流电阻 R', scales.rLimit)
      )
      return {
        error: '',
        divider: null,
        limit: result,
        sense: null,
        groups: formatCurrentLimitResult(result)
      }
    }
    const result = calculateCurrentSense(
      {
        iMax: readNum(senseCond.iMax, '最大采样电流 Imax'),
        vSenseTarget: readNum(senseCond.vSenseTarget, '采样压降 Vsense', scales.vSenseTarget),
        series: series.value,
        derating: derate
      },
      readNum(parts.rSense, '采样电阻 Rsense', scales.rSense)
    )
    return {
      error: '',
      divider: null,
      limit: null,
      sense: result,
      groups: formatCurrentSenseResult(result)
    }
  } catch (err) {
    return {
      error: calculatorError(err),
      divider: null,
      limit: null,
      sense: null,
      groups: []
    }
  }
})

const displayGroups = computed(() => {
  const full = live.value.groups
  if (!full.length) return []
  // 去重仅作用于页面展示（功耗/跨压/降额档已在上方元件槽位呈现）；复制结果仍消费完整 live.groups。
  if (mode.value === 'divider') {
    return full.filter((group) => group.title !== '电阻功耗与耐压参考')
  }
  const duplicatedLabels = new Set(['电阻功耗', '满载功耗'])
  return full
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !duplicatedLabels.has(item.label))
    }))
    .filter((group) => group.items.length > 0)
})

const copyableSummaryText = computed(() => formatResistorNetworkCopyText(live.value.groups))

async function copyFullSummary(): Promise<void> {
  if (!copyableSummaryText.value) return
  await copyCalcResult(copyableSummaryText.value, '已复制完整计算结果（含功耗与耐压参考）')
}

function buildSnapshot(): CalculatorContextSnapshot {
  return {
    calculatorId: CALCULATOR_ID,
    savedAt: Date.now(),
    conditions: {
      mode: mode.value,
      series: series.value,
      derating: derating.value,
      dividerCond: { ...dividerCond },
      limitCond: { ...limitCond },
      senseCond: { ...senseCond }
    },
    chip: {},
    parts: { ...parts, scales: { ...scales } },
    boundParts: { ...boundParts },
    ui: { dividerLocked: dividerLocked.value, dividerAnchor: dividerAnchor.value }
  }
}

async function linkSlotToSelection(slot: ResistorSlotKey): Promise<void> {
  if (live.value.error) {
    ElMessage.warning('请先修正当前输入再跳转选型匹配')
    return
  }
  let resistanceOhm = 0
  let tolerance = series.value === 'E96' ? '±1%' : '±5%'
  let power = ''
  let voltage = ''
  let slotLabel = ''

  if (slot === 'r1' || slot === 'r2') {
    const d = live.value.divider
    if (!d) return
    resistanceOhm = slot === 'r1' ? d.r1 : d.r2
    const tier = slot === 'r1' ? d.r1PowerTier : d.r2PowerTier
    power = tier?.standardPower ?? ''
    const vAcross = slot === 'r1' ? d.r1VoltageV : d.r2VoltageV
    if (vAcross > 0) voltage = formatSpecFormValue(Math.ceil(vAcross), 'voltage')
    slotLabel = slot === 'r1' ? '分压上端电阻 R1' : '分压下端电阻 R2'
  } else if (slot === 'rLimit') {
    const l = live.value.limit
    if (!l) return
    resistanceOhm = l.rActual
    power = l.powerTier?.standardPower ?? ''
    if (l.voltageAcrossV > 0) voltage = formatSpecFormValue(Math.ceil(l.voltageAcrossV), 'voltage')
    slotLabel = '限流电阻 R'
  } else {
    const s = live.value.sense
    if (!s) return
    resistanceOhm = s.rActual
    tolerance = '±1%'
    power = s.powerTier?.standardPower ?? ''
    slotLabel = '电流采样电阻 Rsense'
  }

  const resStr = formatSpecFormValue(resistanceOhm, 'resistance')
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: '分压 / 限流 / 采样电阻',
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: slot,
    slotLabel,
    category: 'resistor',
    formFields: {
      resistance: resStr,
      tolerance,
      ...(power ? { power } : {}),
      ...(voltage ? { voltage } : {})
    },
    expectedReverseFields: ['resistance', 'tolerance', 'power'],
    summaryNote: `${slotLabel}：${resStr} · ${tolerance}${power ? ` · 功率档 ${power}` : ''}${voltage ? ` · 跨压参考 ${voltage}` : ''}`,
    advisoryNote: voltage
      ? '电阻电压字段仅核对封装最大工作电压（MWV）参考，不代表安全耐压选型。'
      : undefined,
    snapshot: buildSnapshot(),
    navigator: currentNavigator()
  })
}

interface ResistorNetworkSessionDraft {
  mode: ResistorNetworkMode
  series: DividerSeries
  derating: string
  dividerCond: typeof dividerCond
  limitCond: typeof limitCond
  senseCond: typeof senseCond
  parts: typeof parts
  scales: Record<string, number>
  dividerLocked: boolean
  dividerAnchor: 'r1' | 'r2'
  boundParts: Partial<Record<ResistorSlotKey, BoundCalculatorPart>>
  decoupledNotes: Partial<Record<ResistorSlotKey, string>>
}

let draftReady = false

function persistRnDraft(): void {
  if (!draftReady) return
  saveCalculatorSessionDraft<ResistorNetworkSessionDraft>(CALCULATOR_ID, {
    mode: mode.value,
    series: series.value,
    derating: derating.value,
    dividerCond: { ...dividerCond },
    limitCond: { ...limitCond },
    senseCond: { ...senseCond },
    parts: { ...parts },
    scales: { ...scales },
    dividerLocked: dividerLocked.value,
    dividerAnchor: dividerAnchor.value,
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  })
}

function applyReturnPayload(): void {
  const snapshot = consumeCalculatorSnapshot(CALCULATOR_ID)
  if (snapshot) {
    const cond = snapshot.conditions as Record<string, unknown>
    if (typeof cond.mode === 'string') mode.value = cond.mode as ResistorNetworkMode
    if (cond.series === 'E24' || cond.series === 'E96') series.value = cond.series
    if (typeof cond.derating === 'string') derating.value = cond.derating
    if (cond.dividerCond && typeof cond.dividerCond === 'object')
      Object.assign(dividerCond, cond.dividerCond)
    if (cond.limitCond && typeof cond.limitCond === 'object')
      Object.assign(limitCond, cond.limitCond)
    if (cond.senseCond && typeof cond.senseCond === 'object')
      Object.assign(senseCond, cond.senseCond)
    const savedParts = snapshot.parts as Record<string, unknown>
    if (savedParts.scales && typeof savedParts.scales === 'object')
      Object.assign(scales, savedParts.scales)
    for (const key of ['r1', 'r2', 'rLimit', 'rSense'] as const) {
      const val = savedParts[key]
      if (typeof val === 'string') parts[key] = val
      delete boundParts[key]
      delete decoupledNotes[key]
    }
    Object.assign(boundParts, snapshot.boundParts)
    const ui = snapshot.ui as { dividerLocked?: boolean; dividerAnchor?: 'r1' | 'r2' } | undefined
    if (typeof ui?.dividerLocked === 'boolean') dividerLocked.value = ui.dividerLocked
    if (ui?.dividerAnchor === 'r1' || ui?.dividerAnchor === 'r2')
      dividerAnchor.value = ui.dividerAnchor
  } else {
    const sessionDraft = getCalculatorSessionDraft<ResistorNetworkSessionDraft>(CALCULATOR_ID)
    if (sessionDraft) {
      mode.value = sessionDraft.mode
      series.value = sessionDraft.series
      derating.value = sessionDraft.derating
      Object.assign(dividerCond, sessionDraft.dividerCond)
      Object.assign(limitCond, sessionDraft.limitCond)
      Object.assign(senseCond, sessionDraft.senseCond)
      Object.assign(parts, sessionDraft.parts)
      Object.assign(scales, sessionDraft.scales)
      dividerLocked.value = sessionDraft.dividerLocked
      dividerAnchor.value = sessionDraft.dividerAnchor
      for (const key of ['r1', 'r2', 'rLimit', 'rSense'] as const) clearBinding(key)
      Object.assign(boundParts, sessionDraft.boundParts)
      Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
    }
  }

  const returned = consumeSelectionReturn(CALCULATOR_ID)
  if (!returned) return
  const slot = returned.slotKey as ResistorSlotKey
  const { patch, binding } = returned
  if (patch.resistanceOhm !== undefined) {
    const r = patch.resistanceOhm
    scales[slot] = r >= 1e6 ? 1e6 : r >= 1e3 ? 1e3 : r >= 1 || r === 0 ? 1 : 1e-3
    parts[slot] = String(Number((r / scales[slot]).toPrecision(5)))
    if (slot === 'r1' || slot === 'r2') dividerLocked.value = false
  }
  boundParts[slot] = binding
  delete decoupledNotes[slot]
}

applyReturnPayload()
draftReady = true
persistRnDraft()

watch(
  [
    mode,
    series,
    derating,
    dividerCond,
    limitCond,
    senseCond,
    parts,
    scales,
    dividerLocked,
    dividerAnchor,
    boundParts,
    decoupledNotes
  ],
  () => {
    persistRnDraft()
  },
  { deep: true }
)

onBeforeUnmount(() => {
  persistRnDraft()
})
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
              <span>{{ t('calculator.power-derating-factor-1') }}</span>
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
            {{
              tr(
                `锁定目标分压（${series} 自动配对）`,
                `Lock target divider voltage (${series} auto-pair)`
              )
            }}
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
                    ? `建议标准功率档：${live.divider.r1PowerTier.standardPower}`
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
                    ? `建议标准功率档：${live.divider.r2PowerTier.standardPower}`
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
                采用 {{ live.limit.standard.series }}{{ t('calculator.standard-value')
                }}{{ formatResistance(live.limit.standard.nominal) }})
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
                }}{{ t('calculator.deviation-2')
                }}{{ formatFeedbackDeviation(live.limit.currentErrorPct) }}）</span
              >
              <span
                >{{ t('calculator.power-2') }}{{ formatPower(live.limit.powerW) }} ·
                {{
                  live.limit.powerTier
                    ? `建议标准功率档：${live.limit.powerTier.standardPower}`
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
                采用 {{ live.sense.standard.series }}{{ t('calculator.standard-value')
                }}{{ formatResistance(live.sense.standard.nominal) }})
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
              <span
                >{{ t('calculator.full-scale-drop')
                }}{{ (live.sense.vSenseActualV * 1000).toFixed(2) }} mV（偏差
                {{ formatFeedbackDeviation(live.sense.voltageErrorPct) }}）</span
              >
              <span
                >{{ t('calculator.full-load-power') }}{{ formatPower(live.sense.powerW) }} ·
                {{
                  live.sense.powerTier
                    ? `建议标准功率档：${live.sense.powerTier.standardPower}`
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

<style scoped>
.rn-page {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  color: var(--el-text-color-primary);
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
  gap: 10px;
  margin-bottom: 10px;
}

.card-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

.derating-hint {
  margin: -4px 0 10px;
  font-size: 12px;
  color: var(--tool-wb-text-muted, var(--el-text-color-secondary));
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

.calc-field {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.control {
  display: flex;
  align-items: center;
  gap: 4px;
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
  border-radius: 5px;
  box-sizing: border-box;
}

.control input {
  width: 104px;
  min-width: 0;
}

.short-input {
  width: 56px;
}

.unit {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.slots-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
  gap: 10px;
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

.chip-btn:hover,
.preset-actions button:hover {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
}

.rn-result-section {
  display: grid;
  gap: 6px;
}

.preset-bar {
  padding: 10px 14px;
}

.preset-title {
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.preset-status {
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

.notice.danger {
  padding: 9px 12px;
  font-size: 12.5px;
  color: var(--el-color-danger-dark-2, var(--el-color-danger));
  background: var(--el-color-danger-light-9);
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: 8px;
}

.detail-body {
  margin-top: 10px;
}

.preset-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
</style>
