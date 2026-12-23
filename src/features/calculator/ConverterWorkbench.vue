<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { calculatorError } from './calculator-language'
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, reactive, ref, unref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import type { InputField } from './CalcInputPanel.vue'
import { calculateBuck } from '@/features/calculator/presentation/buck'
import { calculateBoost } from '@/features/calculator/presentation/boost'
import { calculateFeedback, referenceFeedback } from '@/domain/electrical'
import {
  pairFeedback,
  withinFeedbackTarget,
  type FeedbackAnchor,
  type FeedbackPairStatus
} from '@/domain/electrical'
import {
  formatSpecFormValue,
  quantizeResistorPowerTier,
  recommendCapacitorVoltageV
} from '@/features/calculator/presentation/e-series'
import { formatPower } from '@/features/calculator/presentation/common'
import { changeDraftUnit } from './changeDraftUnit'
import { numOrRaw } from './formPreset'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import {
  evaluateBuckSelection,
  evaluateBoostSelection,
  type RippleCheck
} from '@/domain/electrical'
import {
  feedbackGroups,
  formatFeedbackDeviation,
  selectionGroups
} from '@/features/calculator/presentation/selection-display'
import { calcPresetErrorMessage, resolveCalcPresetNamespace } from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type CalculatorContextSnapshot,
  type LinkageNavigator
} from '@/features/materials/calculator-linkage'
import ConverterSchematic from './ConverterSchematic.vue'
import ConverterPartEditor from './ConverterPartEditor.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import RippleEstimator from './RippleEstimator.vue'
import { converterParts, isPowerPart, readout, type ConverterPartKey } from './converter-parts'
import {
  converterSubmodeRoute,
  resolveConverterSubmode,
  type ConverterSubmode
} from './converter-mode'
import {
  getCalculatorSessionDraft,
  saveCalculatorSessionDraft,
  type CalculatorDraftKey
} from './calculator-session-draft'

const props = defineProps<{ topology: 'buck' | 'boost' }>()
const boost = props.topology === 'boost'
const calculatorId = boost ? ('boost-calculator' as const) : ('buck-calculator' as const)
const calculatorRoute = boost ? '/tools/circuit-calc/boost' : '/tools/circuit-calc/buck'
const route = useRoute()
const instance = getCurrentInstance()

function currentNavigator(): LinkageNavigator | null {
  const router = instance?.appContext.config.globalProperties.$router as
    | { push?: LinkageNavigator }
    | undefined
  return typeof router?.push === 'function' ? (to) => router.push!(to) : null
}
const title = boost ? 'Boost 升压转换器计算' : 'Buck 降压转换器计算'
const designDraftKey: CalculatorDraftKey = boost
  ? 'boost-calculator:design'
  : 'buck-calculator:design'
const submode = ref<ConverterSubmode>(resolveConverterSubmode(route?.query?.mode))
const rippleRef = ref<InstanceType<typeof RippleEstimator> | null>(null)
watch(
  () => route?.query?.mode,
  (rawMode) => {
    submode.value = resolveConverterSubmode(rawMode)
  }
)
const pageTitle = computed(() =>
  submode.value === 'ripple'
    ? boost
      ? tr('Boost 快速纹波验算', 'Boost ripple check')
      : tr('Buck 快速纹波验算', 'Buck ripple check')
    : tr(title, boost ? 'Boost converter calculator' : 'Buck converter calculator')
)
const subtitle = computed(() =>
  submode.value === 'ripple'
    ? tr(`独立纹波模型 · 容值 + ESR 贡献 · 并联电容折算（固定 ${boost ? 'Boost' : 'Buck'} 拓扑）`, `Independent ripple model · capacitance + ESR · equivalent parallel capacitance (${boost ? 'Boost' : 'Buck'})`)
    : undefined
)

function switchSubmode(next: ConverterSubmode) {
  const nav = currentNavigator()
  if (nav) {
    const target = converterSubmodeRoute(props.topology, next)
    const currentMode = route?.query?.mode
    if (next === 'ripple' && currentMode === 'ripple') return
    if (next === 'design' && currentMode === undefined) return
    void nav(target)
    return
  }
  submode.value = next
}
const frequency: InputField = {
  key: 'fsw',
  label: tr('开关频率', 'Switching frequency'),
  unit: 'kHz',
  unitOptions: [
    { label: 'Hz', scale: 1 },
    { label: 'kHz', scale: 1e3 },
    { label: 'MHz', scale: 1e6 }
  ]
}
const millivolts = [
  { label: 'mV', scale: 1e-3 },
  { label: 'V', scale: 1 }
]
const workingFields: InputField[] = [
  { key: 'vout', label: tr('目标输出', 'Target output'), unit: 'V' },
  { key: 'iout', label: tr('外部负载', 'External load'), unit: 'A' },
  frequency,
  { key: 'vref', label: tr('反馈基准 Vref', 'Feedback reference Vref'), unit: 'V' }
]
const referenceFields: InputField[] = [
  { key: 'deltaIl', label: tr('电感纹波比', 'Inductor ripple ratio'), unit: '' },
  { key: 'deltaVout', label: tr('输出纹波目标', 'Output ripple target'), unit: 'mV', unitOptions: millivolts },
  ...(boost
    ? []
    : [{ key: 'deltaVin', label: tr('输入纹波目标', 'Input ripple target'), unit: 'mV', unitOptions: millivolts }])
]
const vinFields = boost
  ? [
      { key: 'vinMin', label: tr('最低输入电压 Vin', 'Minimum input voltage Vin'), unit: 'V' },
      { key: 'vinMax', label: tr('最高输入电压 Vin', 'Maximum input voltage Vin'), unit: 'V' }
    ]
  : [{ key: 'vin', label: tr('输入电压 Vin', 'Input voltage Vin'), unit: 'V' }]
const legacyFields: InputField[] = [...vinFields, ...workingFields, ...referenceFields]
const labels = {
  ...Object.fromEntries(legacyFields.map(({ key, label }) => [key, label])),
  isat: tr('饱和电流 Isat', 'Saturation current Isat'),
  irms: tr('温升电流 Irms', 'Thermal RMS current Irms'),
  dcr: tr('直流电阻 DCR', 'DC resistance DCR'),
  esrIn: tr('输入电容 ESR', 'Input capacitor ESR'),
  esrOut: tr('输出电容 ESR', 'Output capacitor ESR')
} as Record<string, string>
const defaultValues: Record<string, number> = {
  ...(boost ? { vinMin: 3.3, vinMax: 5 } : { vin: 12, deltaVin: 60 }),
  vout: boost ? 12 : 3.3,
  iout: boost ? 1 : 2,
  fsw: 500,
  vref: 0.6,
  deltaIl: 0.3,
  deltaVout: boost ? 120 : 33
}
const defaultScales = { fsw: 1e3, deltaVout: 1e-3, ...(boost ? {} : { deltaVin: 1e-3 }) }
const defaultParts = {
  l: '10',
  cin: '22',
  cout: '22',
  rt: '0',
  rb: '10',
  isat: '',
  irms: '',
  dcr: '',
  esrIn: '',
  esrOut: ''
}
const partScales = { l: 1e-6, cin: 1e-6, cout: 1e-6, rt: 1e3, rb: 1e3 }
const drafts = reactive<Record<string, string>>({})
const scales = reactive<Record<string, number>>({})
const linked = ref(true)
const anchor = ref<FeedbackAnchor>('rb')
const pairStatus = ref<FeedbackPairStatus>('unavailable')
interface CapacitorDraft {
  basis: 'effective' | 'nominal'
  esrKnown: boolean
}
const capacitors = reactive<Record<'cin' | 'cout', CapacitorDraft>>({
  cin: { basis: 'nominal', esrKnown: false },
  cout: { basis: 'nominal', esrKnown: false }
})
const boundParts = reactive<Partial<Record<ConverterPartKey, BoundCalculatorPart>>>({})
const decoupledNotes = reactive<Partial<Record<ConverterPartKey, string>>>({})
const activePart = ref<ConverterPartKey | null>(null)
let opener: SVGElement | undefined

function slotForFieldKey(key: string): ConverterPartKey | null {
  if (key === 'l' || key === 'isat' || key === 'irms' || key === 'dcr') return 'l'
  if (key === 'cin' || key === 'esrIn') return 'cin'
  if (key === 'cout' || key === 'esrOut') return 'cout'
  if (key === 'rt') return 'rt'
  if (key === 'rb') return 'rb'
  return null
}

function decoupleSlot(slot: ConverterPartKey, reason = tr('已手动修改参数，解除原厂料号绑定', 'Manual edit disconnected the original part binding')): void {
  if (boundParts[slot]) {
    delete boundParts[slot]
    decoupledNotes[slot] = reason
  }
}

function clearSlotBinding(slot: ConverterPartKey): void {
  delete boundParts[slot]
  delete decoupledNotes[slot]
}

function readValue(key: string, allowZero = false): number {
  const raw = drafts[key] ?? ''
  const label =
    labels[key] ?? (key in converterParts ? converterParts[key as ConverterPartKey].label : key)
  if (classifyNumber(raw) !== 'complete') throw Error(tr('请填写完整数值：', 'Enter a complete number for: ') + label)
  const n = Number(raw)
  const value = n * (scales[key] ?? 1)
  if (!Number.isFinite(value) || (n !== 0 && value === 0) || (allowZero ? value < 0 : value <= 0))
    throw Error(label + (allowZero ? tr('须为有限的非负数值', ' must be finite and nonnegative') : tr('须为有限的正数值', ' must be finite and positive')))
  return value
}

function updatePair() {
  if (!linked.value) return
  pairStatus.value = 'unavailable'
  try {
    const fixed = anchor.value
    const companion = fixed === 'rb' ? 'rt' : 'rb'
    const amount = readValue(fixed, fixed === 'rt')
    const raw = drafts[companion]
    const companionValue =
      classifyNumber(raw) === 'complete' ? Number(raw) * scales[companion] : NaN
    const current =
      fixed === 'rb' ? { rt: companionValue, rb: amount } : { rt: amount, rb: companionValue }
    const next = pairFeedback(readValue('vout'), readValue('vref'), fixed, current)
    pairStatus.value = next.status
    if (next.status !== 'unavailable' && next[companion] !== companionValue) {
      const value = next[companion] / scales[companion]
      if (!Number.isFinite(value) || (next[companion] > 0 && value === 0)) scales[companion] = 1
      drafts[companion] = String(next[companion] / scales[companion])
      decoupleSlot(companion, tr('反馈自动选配已更新阻值，解除原绑定料号', 'Automatic feedback pairing updated the resistance and cleared its original binding'))
    }
  } catch {
    // The live results report the incomplete or invalid input. Keep the existing companion.
  }
}

function resetSession(
  values: Record<string, string | number> = defaultValues,
  units: Record<string, number> = defaultScales
) {
  Object.assign(
    drafts,
    defaultParts,
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]))
  )
  Object.assign(scales, defaultScales, units, partScales)
  capacitors.cin = { basis: 'nominal', esrKnown: false }
  capacitors.cout = { basis: 'nominal', esrKnown: false }
  linked.value = true
  anchor.value = 'rb'
  activePart.value = null
  for (const key of ['l', 'cin', 'cout', 'rt', 'rb'] as const) clearSlotBinding(key)
  updatePair()
}
resetSession()

function updateDraft(key: string, text: string) {
  drafts[key] = text
  const slot = slotForFieldKey(key)
  if (slot) decoupleSlot(slot)
  if (key === 'rt' || key === 'rb') anchor.value = key
  if (key === 'rt' || key === 'rb' || key === 'vref' || key === 'vout') updatePair()
}

function changeScale(key: string, nextScale: number) {
  changeDraftUnit(drafts, scales, key, nextScale)
}

function setLink(enabled: boolean) {
  linked.value = enabled
  if (enabled) updatePair()
}

const load = computed(() => {
  try {
    return readValue('iout', true)
  } catch {
    return null
  }
})
const loadStep = 0.1
function stepLoad(direction: number) {
  if (load.value === null) return
  const next = Math.max(0, load.value + direction * loadStep)
  if (next !== load.value && Number.isFinite(next))
    drafts.iout = String(Number(next.toPrecision(15)))
}
function handleWorkingKey(event: KeyboardEvent, key: string) {
  if (key !== 'iout' || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  stepLoad(event.key === 'ArrowUp' ? 1 : -1)
}

const presetNamespace = computed(() =>
  resolveCalcPresetNamespace(route, '/tools/circuit-calc/' + props.topology)
)

function presetDraft() {
  return {
    values: Object.fromEntries(
      legacyFields.map(({ key }) => [key, numOrRaw(drafts[key])])
    ),
    unitScales: Object.fromEntries(
      legacyFields.filter((field) => field.unitOptions).map(({ key }) => [key, scales[key]])
    )
  }
}
const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } = useCalcPreset(
  () => presetNamespace.value,
  presetDraft,
  () => legacyFields
)

const activePresetStatus = computed(() =>
  submode.value === 'ripple' ? String(unref(rippleRef.value?.presetStatus) ?? '') : presetStatus.value
)
const activeHasPreset = computed(() =>
  submode.value === 'ripple' ? Boolean(unref(rippleRef.value?.hasPreset)) : hasPreset.value
)
const activeCanRestore = computed(() =>
  submode.value === 'ripple' ? Boolean(unref(rippleRef.value?.canRestore)) : canRestore.value
)

function onPresetMenuOpen() {
  if (submode.value === 'ripple') rippleRef.value?.refreshPreset?.()
  else refreshPreset()
}
function onPresetMenuSave() {
  if (submode.value === 'ripple') rippleRef.value?.savePreset?.()
  else savePreset()
}
function onPresetMenuRestore() {
  if (submode.value === 'ripple') void rippleRef.value?.restorePreset?.()
  else restorePreset()
}
function onPresetMenuReset() {
  if (submode.value === 'ripple') rippleRef.value?.resetDefaults?.()
  else {
    resetSession()
    persistDesignDraft()
  }
}

function savePreset() {
  const result = writePreset()
  if (result.ok) {
    ElMessage.success(tr('已保存工况和纹波目标', 'Operating conditions and ripple targets saved'))
    return
  }
  if (result.reason === 'invalid') {
    ElMessage.error(tr('保存预设失败：工况或纹波目标包含未完成或非法数值', 'Operating conditions or ripple targets contain incomplete or invalid values'))
    return
  }
  const detail =
    result.reason === 'storage' ? calcPresetErrorMessage(result.error) : tr('参数数据不完整', 'Incomplete parameter data')
  ElMessage.error(tr('保存预设失败：', 'Could not save preset: ') + detail)
}
function restorePreset() {
  const result = readPreset()
  if (!result.ok) {
    if (result.reason === 'empty') {
      ElMessage.info(tr('暂无已保存的预设', 'No saved preset'))
    } else if (result.reason === 'storage') {
      ElMessage.error(tr('读取预设失败：', 'Could not read preset: ') + calcPresetErrorMessage(result.error))
    } else {
      ElMessage.error(tr('恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入', 'The preset is invalid for this tool; current inputs were kept'))
    }
    return
  }
  resetSession(result.payload.values, result.payload.unitScales)
  persistDesignDraft()
  ElMessage.success(tr('已恢复工况和纹波目标，元件已恢复会话默认值', 'Operating conditions and ripple targets restored; parts reset to session defaults'))
}

function errorText(error: unknown) {
  return calculatorError(error)
}

function readConditions() {
  const target = readValue('vout')
  const vref = readValue('vref')
  const external = readValue('iout', true)
  const deltaIl = readValue('deltaIl')
  if (!(deltaIl < 2)) throw Error(tr('电感纹波比必须小于 2', 'Inductor ripple ratio must be less than 2'))
  const common = { vref, fsw: readValue('fsw'), deltaIl, deltaVout: readValue('deltaVout') }
  const vin = readValue(boost ? 'vinMin' : 'vin')
  const vinMax = boost ? readValue('vinMax') : vin
  if (boost && vin > vinMax) throw Error(tr('最低输入电压须小于或等于最高输入电压', 'Minimum input voltage must not exceed the maximum'))
  const input = boost
    ? { ...common, vinMin: vin, vinMax }
    : { ...common, vin, deltaVin: readValue('deltaVin') }
  return { target, vref, external, vin, vinMax, input }
}

const reference = computed(() => {
  try {
    const { target, vref, external, input } = readConditions()
    const rb = readValue('rb')
    const feedback = referenceFeedback(target, vref, rb, external)
    const parameters = { ...input, vout: target, iout: feedback.totalCurrent }
    const result =
      'vinMin' in parameters ? calculateBoost(parameters, rb) : calculateBuck(parameters, rb)
    return {
      parts: { l: result.inductance, cin: result.cin, cout: result.cout },
      error: ''
    }
  } catch (error) {
    return { parts: null, error: errorText(error) }
  }
})

function dutyLabel(duty: number): string {
  const percent = duty * 100
  const rounded = percent.toFixed(1)
  if (rounded === '0.0') return percent.toPrecision(3) + '%'
  if (rounded === '100.0') {
    const precise = Number(percent.toPrecision(7))
    return precise < 100 ? precise + '%' : '<100%'
  }
  return rounded + '%'
}

const live = computed(() => {
  try {
    const { target, vref, external, vin, vinMax, input } = readConditions()
    const rt = readValue('rt', true)
    const rb = readValue('rb')
    const feedback = calculateFeedback(target, vref, rt, rb, external)
    const parts = {
      l: readValue('l'),
      cin: readValue('cin'),
      cout: readValue('cout'),
      esrIn: capacitors.cin.esrKnown ? readValue('esrIn', true) : null,
      esrOut: capacitors.cout.esrKnown ? readValue('esrOut', true) : null,
      capacityBasis:
        capacitors.cin.basis === capacitors.cout.basis ? capacitors.cin.basis : ('nominal' as const)
    }
    const isat = drafts.isat.trim() ? readValue('isat') : null
    const irms = drafts.irms.trim() ? readValue('irms') : null
    const dcr = drafts.dcr.trim() ? readValue('dcr', true) : null
    const parameters = { ...input, vout: feedback.voltage, iout: feedback.totalCurrent }
    let domainError = ''
    if (boost && !(vinMax < feedback.voltage)) domainError = tr('Boost 要求最高 Vin 低于标称回算输出', 'Boost requires maximum Vin below nominal calculated output')
    if (!boost && !(feedback.voltage < vin)) domainError = tr('Buck 要求标称回算输出低于 Vin', 'Buck requires nominal calculated output below Vin')
    const result = domainError
      ? null
      : 'vinMin' in parameters
        ? evaluateBoostSelection(parameters, parts)
        : evaluateBuckSelection(parameters, parts)

    const isatWarning = !!result?.ccm && isat !== null && isat <= result.iPeak
    const irmsWarning = !!result?.ccm && irms !== null && irms < result.iRms
    const compare =
      result?.ccm && isat !== null
        ? isat > result.iPeak
          ? tr('峰值低于 Isat', 'Peak current below Isat')
          : tr('峰值达到或超过 Isat', 'Peak current meets or exceeds Isat')
        : ''
    const irmsCompare =
      result?.ccm && irms !== null
        ? irms >= result.iRms
          ? tr('RMS 电流在 Irms 内', 'RMS current within Irms')
          : tr('RMS 电流超过 Irms', 'RMS current exceeds Irms')
        : ''
    const dcrLossNote =
      result?.ccm && dcr !== null
        ? tr('电感铜损估算（Irms²·DCR）：', 'Estimated inductor copper loss (Irms²·DCR): ') + formatPower(result.iRms * result.iRms * dcr)
        : ''
    const groups = feedbackGroups(feedback)
    if (result?.ccm)
      groups.push(
        ...selectionGroups(result, { cin: capacitors.cin.basis, cout: capacitors.cout.basis })
      )
    const graph = {
      vin:
        boost && vinMax !== vin
          ? readout(vin, 'V') + ' – ' + readout(vinMax, 'V')
          : readout(vin, 'V'),
      vout: readout(feedback.voltage, 'V', 5),
      error: formatFeedbackDeviation(feedback.deviation),
      l: readout(parts.l, 'H'),
      cin: readout(parts.cin, 'F'),
      cout: readout(parts.cout, 'F'),
      rt: readout(rt, 'Ω'),
      rb: readout(rb, 'Ω'),
      peak: result?.ccm ? readout(result.iPeak, 'A') : '',
      peakVin: boost && result?.ccm ? readout(result.peakVin, 'V') : '',
      isatWarning
    }
    const duty = result?.ccm
      ? result.dutyMin === result.dutyMax
        ? dutyLabel(result.dutyMax)
        : dutyLabel(result.dutyMin) + ' – ' + dutyLabel(result.dutyMax)
      : '—'
    return {
      error: domainError,
      data: {
        graph,
        result,
        feedback,
        parts,
        vin,
        vinMax,
        groups,
        duty,
        compare,
        irmsCompare,
        isatWarning,
        irmsWarning,
        dcrLossNote,
        direct: rt === 0,
        within: withinFeedbackTarget(target, feedback.voltage)
      }
    }
  } catch (error) {
    return { error: errorText(error), data: null }
  }
})

const linkMessage = computed(() => {
  if (!linked.value) return tr('两只阻值可独立调整', 'The two resistor values are independently adjustable')
  if (pairStatus.value === 'direct') return tr('直接反馈', 'Direct feedback')
  if (!live.value.data) return ''
  return pairStatus.value === 'unavailable'
    ? tr('无法配平，保留当前阻值', 'No valid pair; existing resistances kept')
    : !live.value.data.within
      ? tr('最接近的 E96 阻值仍超出 ±1%', 'Closest E96 resistance is outside ±1%')
      : tr('E96 选配 · 标称偏差在 ±1% 内', 'E96 pair · nominal error within ±1%')
})

const lockWarning = computed(
  () =>
    linked.value &&
    (pairStatus.value === 'unavailable' || (live.value.data && !live.value.data.within))
)

function rippleSummary(ripple: RippleCheck | undefined) {
  if (!ripple) return { main: '—', sub: '' }
  if (!ripple.applicable) return { main: tr('未核查', 'Not checked'), sub: tr('简化纹波模型不适用', 'Simplified ripple model does not apply') }
  if (ripple.total === null)
    return { main: readout(ripple.capacitive!, 'V'), sub: tr('仅容性项 · ESR 未知', 'Capacitive contribution only · ESR unknown') }
  return {
    main: readout(ripple.total, 'V'),
    sub:
      ripple.meetsTarget === null
        ? tr('保守估算', 'Conservative estimate')
        : ripple.meetsTarget
          ? tr('估算不超过目标', 'Estimate within target')
          : tr('估算超过目标', 'Estimate exceeds target')
  }
}

const readouts = computed(() => {
  const data = live.value.data
  const result = data?.result
  return [
    { key: 'duty', label: tr('占空比', 'Duty cycle'), main: data?.duty ?? '—', sub: '' },
    { key: 'input-ripple', label: tr('输入纹波', 'Input ripple'), ...rippleSummary(result?.inputRipple) },
    { key: 'output-ripple', label: tr('输出纹波', 'Output ripple'), ...rippleSummary(result?.outputRipple) },
    {
      key: 'ccm',
      label: tr('连续导通 CCM', 'Continuous conduction CCM'),
      main: result ? (result.ccm ? tr('成立', 'Valid') : tr('不适用', 'Not applicable')) : '—',
      sub: result
        ? result.ccm
          ? boost
            ? tr('全输入范围', 'Entire input range')
            : tr('当前工况', 'Current operating conditions')
          : boost
            ? tr('最不利 Vin ', 'Worst-case Vin ') + readout(result.ccmVin, 'V')
            : tr('当前工况无法保持 CCM', 'CCM cannot be maintained at these conditions')
        : ''
    }
  ]
})

function openPart(key: ConverterPartKey, element: SVGElement) {
  opener = element
  activePart.value = key
}
function closePart() {
  activePart.value = null
  nextTick(() => opener?.focus({ preventScroll: true }))
}
function useReference(key: ConverterPartKey) {
  if (!isPowerPart(key) || !reference.value.parts) return
  const value = reference.value.parts[key]
  const displayed = value / scales[key]
  if (!Number.isFinite(displayed) || displayed <= 0) {
    ElMessage.error(tr('参考值在当前单位下不可表示', 'Reference cannot be represented in this unit'))
    return
  }
  drafts[key] = String(displayed)
  decoupleSlot(key, tr('已采用理论参考值，解除原厂料号绑定', 'Applied theoretical reference and cleared original part binding'))
}
function useQuickValue(key: ConverterPartKey, value: number) {
  scales[key] = 1e-6
  drafts[key] = String(value)
  decoupleSlot(key)
}
function updateCapacitorBasis(slot: 'cin' | 'cout', basis: 'nominal' | 'effective') {
  capacitors[slot].basis = basis
  decoupleSlot(slot)
}
function updateCapacitorEsrKnown(slot: 'cin' | 'cout', known: boolean) {
  capacitors[slot].esrKnown = known
  decoupleSlot(slot)
}

function buildSnapshot(): CalculatorContextSnapshot {
  const conditionKeys = boost
    ? ['vinMin', 'vinMax', 'vout', 'iout', 'deltaIl', 'deltaVout']
    : ['vin', 'vout', 'iout', 'deltaIl', 'deltaVout', 'deltaVin']
  const chipKeys = ['fsw', 'vref']
  return {
    calculatorId,
    sourceTopology: props.topology,
    sourceSubmode: 'design',
    savedAt: Date.now(),
    conditions: Object.fromEntries(conditionKeys.map((k) => [k, drafts[k]])),
    chip: Object.fromEntries(chipKeys.map((k) => [k, drafts[k]])),
    parts: {
      l: drafts.l,
      cin: drafts.cin,
      cout: drafts.cout,
      rt: drafts.rt,
      rb: drafts.rb,
      isat: drafts.isat,
      irms: drafts.irms,
      dcr: drafts.dcr,
      esrIn: drafts.esrIn,
      esrOut: drafts.esrOut,
      scales: { ...scales },
      capacitors: {
        cin: { ...capacitors.cin },
        cout: { ...capacitors.cout }
      }
    },
    boundParts: { ...boundParts },
    ui: { linked: linked.value, anchor: anchor.value, activePart: activePart.value }
  }
}

async function linkPartToSelection(key: ConverterPartKey) {
  const data = live.value.data
  if (!data) {
    ElMessage.warning(tr('请先修正当前输入再跳转选型匹配', 'Correct the current input before opening part selection'))
    return
  }
  const slotLabel = converterParts[key].label
  if (key === 'l') {
    const indStr = formatSpecFormValue(data.parts.l, 'inductance')
    const currentTokens: string[] = []
    if (data.result?.ccm) {
      currentTokens.push(`Isat ${formatSpecFormValue(data.result.iPeak, 'current')}`)
      currentTokens.push(`Irms ${formatSpecFormValue(data.result.iRms, 'current')}`)
    }
    await startCalculatorToSelectionLinkage({
      calculatorId,
      calculatorName: title,
      calculatorRoute,
      sourceTopology: props.topology,
      sourceSubmode: 'design',
      slotKey: 'l',
      slotLabel,
      category: 'inductor',
      formFields: {
        inductance: indStr,
        ...(currentTokens.length ? { current: currentTokens.join(' ') } : {})
      },
      expectedReverseFields: ['inductance', 'dcr', 'isat', 'irms'],
      summaryNote: `${slotLabel}：感值 ${indStr}${currentTokens.length ? ` · 电流需求 ${currentTokens.join(' / ')}` : ''}`,
      snapshot: buildSnapshot(),
      navigator: currentNavigator()
    })
    return
  }
  if (key === 'cin' || key === 'cout') {
    const capVal = key === 'cin' ? data.parts.cin : data.parts.cout
    const capStr = formatSpecFormValue(capVal, 'capacitance')
    const workingV = key === 'cin' ? data.vinMax : data.feedback.voltage
    const recV = recommendCapacitorVoltageV(workingV, 1.5)
    const basisNote =
      capacitors[key].basis === 'effective'
        ? tr('当前电容输入按工作条件有效容值设定；规格匹配按标称容值查找，MLCC 存在直流偏置降容，请适当增大标称容值或提高耐压。', 'This input uses effective capacitance at operating conditions. Selection searches nominal capacitance; allow for MLCC DC-bias derating by increasing nominal capacitance or voltage rating.')
        : tr('规格匹配按标称容值精确查找；MLCC 直流偏置下有效容值会下降，请结合耐压与介质留足余量。', 'Selection matches nominal capacitance. MLCC effective capacitance falls under DC bias; allow margin for voltage rating and dielectric.')
    await startCalculatorToSelectionLinkage({
      calculatorId,
      calculatorName: title,
      calculatorRoute,
      sourceTopology: props.topology,
      sourceSubmode: 'design',
      slotKey: key,
      slotLabel,
      category: 'mlcc',
      formFields: {
        capacitance: capStr,
        ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
      },
      expectedReverseFields: ['capacitance', 'esr', 'voltage'],
      summaryNote: `${slotLabel}：容值 ${capStr}${recV ? ` · 建议耐压 ≥ ${recV}V` : ''}`,
      advisoryNote: basisNote,
      snapshot: buildSnapshot(),
      navigator: currentNavigator()
    })
    return
  }
  const rVal = key === 'rt' ? data.feedback.rt : data.feedback.rb
  const rStr = formatSpecFormValue(rVal, 'resistance')
  const powerW = key === 'rt' ? data.feedback.topPower : data.feedback.bottomPower
  const tier = quantizeResistorPowerTier(powerW, 2)
  await startCalculatorToSelectionLinkage({
    calculatorId,
    calculatorName: title,
    calculatorRoute,
    sourceTopology: props.topology,
    sourceSubmode: 'design',
    slotKey: key,
    slotLabel,
    category: 'resistor',
    formFields: {
      resistance: rStr,
      tolerance: '±1%',
      ...(tier ? { power: tier.standardPower } : {})
    },
    expectedReverseFields: ['resistance', 'tolerance', 'power'],
    summaryNote: `${slotLabel}：阻值 ${rStr} · ±1%${tier ? ` · 2×降额功率档 ${tier.standardPower}` : ''}`,
    snapshot: buildSnapshot(),
    navigator: currentNavigator()
  })
}

interface ConverterDesignDraft {
  drafts: Record<string, string>
  scales: Record<string, number>
  capacitors: Record<'cin' | 'cout', CapacitorDraft>
  linked: boolean
  anchor: FeedbackAnchor
  boundParts: Partial<Record<ConverterPartKey, BoundCalculatorPart>>
  decoupledNotes: Partial<Record<ConverterPartKey, string>>
}

let draftReady = false

function persistDesignDraft() {
  if (!draftReady) return
  saveCalculatorSessionDraft<ConverterDesignDraft>(designDraftKey, {
    drafts: { ...drafts },
    scales: { ...scales },
    capacitors: {
      cin: { ...capacitors.cin },
      cout: { ...capacitors.cout }
    },
    linked: linked.value,
    anchor: anchor.value,
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  })
}

function applyDesignSessionDraft(saved: ConverterDesignDraft) {
  Object.assign(drafts, saved.drafts)
  Object.assign(scales, saved.scales)
  if (saved.capacitors?.cin) Object.assign(capacitors.cin, saved.capacitors.cin)
  if (saved.capacitors?.cout) Object.assign(capacitors.cout, saved.capacitors.cout)
  linked.value = saved.linked
  anchor.value = saved.anchor
  for (const k of ['l', 'cin', 'cout', 'rt', 'rb'] as const) clearSlotBinding(k)
  Object.assign(boundParts, saved.boundParts)
  Object.assign(decoupledNotes, saved.decoupledNotes)
}

function restoreLinkageContext(allowSessionDraft = false) {
  if (submode.value !== 'design') return
  const context = { topology: props.topology, submode: 'design' as const }
  const snapshot = consumeCalculatorSnapshot(calculatorId, context)
  if (snapshot) {
    Object.assign(drafts, snapshot.conditions, snapshot.chip)
    const savedParts = snapshot.parts as Record<string, unknown>
    for (const k of ['l', 'cin', 'cout', 'rt', 'rb', 'isat', 'irms', 'dcr', 'esrIn', 'esrOut'] as const) {
      const val = savedParts[k]
      if (typeof val === 'string') drafts[k] = val
    }
    if (savedParts.scales && typeof savedParts.scales === 'object') {
      Object.assign(scales, savedParts.scales)
    }
    const savedCaps = savedParts.capacitors as Record<'cin' | 'cout', CapacitorDraft> | undefined
    if (savedCaps?.cin) Object.assign(capacitors.cin, savedCaps.cin)
    if (savedCaps?.cout) Object.assign(capacitors.cout, savedCaps.cout)
    for (const k of ['l', 'cin', 'cout', 'rt', 'rb'] as const) clearSlotBinding(k)
    Object.assign(boundParts, snapshot.boundParts)
    const ui = snapshot.ui as { linked?: boolean; anchor?: FeedbackAnchor; activePart?: ConverterPartKey | null } | undefined
    if (typeof ui?.linked === 'boolean') linked.value = ui.linked
    if (ui?.anchor === 'rt' || ui?.anchor === 'rb') anchor.value = ui.anchor
    if (ui?.activePart) activePart.value = ui.activePart
  } else if (allowSessionDraft) {
    const sessionDraft = getCalculatorSessionDraft<ConverterDesignDraft>(designDraftKey)
    if (sessionDraft) applyDesignSessionDraft(sessionDraft)
  }

  const returned = consumeSelectionReturn(calculatorId, context)
  if (!returned) return
  const slot = returned.slotKey as ConverterPartKey
  const { patch, binding } = returned

  // 严格局部合并：仅更新候选实际提供的电性字段，缺失字段保留原值
  if (slot === 'l') {
    if (patch.inductanceH !== undefined) {
      scales.l = patch.inductanceH >= 1e-3 ? 1e-3 : 1e-6
      drafts.l = String(Number((patch.inductanceH / scales.l).toPrecision(5)))
    }
    if (patch.saturationCurrentA !== undefined) {
      drafts.isat = String(Number(patch.saturationCurrentA.toPrecision(4)))
    }
    if (patch.rmsCurrentA !== undefined) {
      drafts.irms = String(Number(patch.rmsCurrentA.toPrecision(4)))
    }
    if (patch.dcrOhm !== undefined) {
      drafts.dcr = String(Number(patch.dcrOhm.toPrecision(4)))
    }
  } else if (slot === 'cin' || slot === 'cout') {
    if (patch.capacitanceF !== undefined) {
      scales[slot] = patch.capacitanceF >= 1e-6 ? 1e-6 : 1e-9
      drafts[slot] = String(Number((patch.capacitanceF / scales[slot]).toPrecision(5)))
    }
    if (patch.esrOhm !== undefined) {
      capacitors[slot].esrKnown = true
      drafts[slot === 'cin' ? 'esrIn' : 'esrOut'] = String(Number(patch.esrOhm.toPrecision(4)))
    }
  } else if (slot === 'rt' || slot === 'rb') {
    if (patch.resistanceOhm !== undefined) {
      scales[slot] = patch.resistanceOhm >= 1e6 ? 1e6 : patch.resistanceOhm >= 1e3 ? 1e3 : 1
      drafts[slot] = String(Number((patch.resistanceOhm / scales[slot]).toPrecision(5)))
      linked.value = false
    }
  }

  boundParts[slot] = binding
  delete decoupledNotes[slot]
  activePart.value = slot
  persistDesignDraft()
}

let designHydrated = false

if (submode.value === 'design') {
  restoreLinkageContext(true)
  designHydrated = true
} else {
  const sessionDraft = getCalculatorSessionDraft<ConverterDesignDraft>(designDraftKey)
  if (sessionDraft) applyDesignSessionDraft(sessionDraft)
  designHydrated = true
}
draftReady = true
persistDesignDraft()

watch(
  [drafts, scales, capacitors, linked, anchor, boundParts, decoupledNotes],
  () => {
    persistDesignDraft()
  },
  { deep: true }
)

onBeforeUnmount(() => {
  persistDesignDraft()
})

watch(submode, (next) => {
  if (next === 'design') {
    restoreLinkageContext(!designHydrated)
    designHydrated = true
  }
})

const partReference = computed(() => {
  const key = activePart.value
  return key && isPowerPart(key) && reference.value.parts
    ? readout(reference.value.parts[key], converterParts[key].unit)
    : ''
})
</script>

<template>
  <CalculatorPageLayout :title="pageTitle" :subtitle="subtitle">
    <template v-if="submode === 'ripple'" #header-back>
      <button
        type="button"
        class="converter-back-btn"
        data-testid="converter-back-design"
        @click="switchSubmode('design')"
      >
        {{ tr(`← 返回 ${boost ? 'Boost' : 'Buck'} 设计计算`, `← Back to ${boost ? 'Boost' : 'Buck'} design`) }}
      </button>
    </template>
    <template #header-extra>
      <CalcPresetMenu
        :status="activePresetStatus"
        :has-preset="activeHasPreset"
        :can-restore="activeCanRestore"
        @open="onPresetMenuOpen"
        @save="onPresetMenuSave"
        @restore="onPresetMenuRestore"
        @reset="onPresetMenuReset"
      />
    </template>

    <div v-if="submode === 'design'" class="converter" data-testid="converter-design-panel">
      <section class="conditions" :aria-label="tr('工作条件', 'Operating conditions')">
        <div class="working-field">
          <span class="field-label">{{ boost ? tr('输入电压 Vin 范围', 'Input voltage range Vin') : tr('输入电压 Vin', 'Input voltage Vin') }}</span>
          <div class="field-control vin">
            <template v-for="(field, index) in vinFields" :key="field.key">
              <span v-if="index" class="range-separator" aria-hidden="true">–</span>
              <input
                :data-field="field.key"
                :aria-label="field.label"
                :value="drafts[field.key]"
                type="text"
                inputmode="decimal"
                @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
              />
            </template>
            <span class="field-unit">V</span>
          </div>
        </div>
        <div v-for="field in workingFields" :key="field.key" class="working-field">
          <span class="field-label">{{ field.label }}</span>
          <span class="field-control">
            <button
              v-if="field.key === 'iout'"
              class="step"
              type="button"
              :aria-label="tr('外部负载减少 0.1 A', 'Decrease external load by 0.1 A')"
              :disabled="load === null || load === 0"
              @click="stepLoad(-1)"
              >−</button
            >
            <input
              :data-field="field.key"
              :aria-label="field.label"
              :value="drafts[field.key]"
              type="text"
              inputmode="decimal"
              @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
              @keydown="handleWorkingKey($event, field.key)"
            />
            <button
              v-if="field.key === 'iout'"
              class="step"
              type="button"
              :aria-label="tr('外部负载增加 0.1 A', 'Increase external load by 0.1 A')"
              :disabled="load === null"
              @click="stepLoad(1)"
              >+</button
            >
            <select
              v-if="field.unitOptions"
              :aria-label="field.label + tr('单位', ' unit')"
              :value="scales[field.key]"
              @change="changeScale(field.key, Number(($event.target as HTMLSelectElement).value))"
            >
              <option v-for="unit in field.unitOptions" :key="unit.scale" :value="unit.scale">
                {{ unit.label }}
              </option>
            </select>
            <span v-else class="field-unit">{{ field.unit }}</span>
          </span>
        </div>
      </section>

      <section class="drawing" :aria-label="tr('转换器电路图', 'Converter circuit')">
        <div class="drawing-toolbar">
          <p>{{ tr('点选元件改值', 'Select a component to edit its value') }}</p>
          <p class="narrow-output">
            <strong>VOUT {{ live.data?.graph.vout ?? '—' }}</strong>
            <span>{{ tr('标称偏差', 'Nominal error') }} {{ live.data?.graph.error ?? '—' }}</span>
          </p>
          <div class="lock">
            <span
              v-if="linkMessage"
              class="lock-note"
              :class="{ warning: lockWarning }"
              role="status"
              >{{ linkMessage }}</span
            >
            <label class="lock-toggle">
              <input
                type="checkbox"
                role="switch"
                :checked="linked"
                @change="setLink(($event.target as HTMLInputElement).checked)"
              />
              {{ tr('锁定目标电压', 'Lock target voltage') }}
            </label>
          </div>
        </div>
        <ConverterSchematic
          :topology="topology"
          :values="live.data?.graph ?? null"
          :active-part="activePart"
          @edit-part="openPart"
        />
      </section>

      <div
        v-if="live.error"
        class="notice warning"
        role="status"
        data-testid="converter-validity-error"
        >{{ live.error }}</div
      >
      <div
        v-if="live.data?.direct"
        class="notice warning"
        role="status"
        :data-testid="topology + '-direct-feedback-warning'"
      >
        {{ tr('直接反馈（Rt = 0 Ω）。核对芯片的数据手册、FB 引脚要求和环路稳定性。', 'Direct feedback (Rt = 0 Ω). Check the IC datasheet, FB pin requirements, and loop stability.') }}
      </div>
      <div v-if="live.data?.result && !live.data.result.ccm" class="notice warning" role="status">
        {{
          boost ? tr('输入区间内存在非 CCM 工况', 'Part of the input range is outside CCM') : tr('当前工况无法保持 CCM', 'CCM cannot be maintained at these conditions')
        }}{{ tr('。占空比、电感峰值与纹波估算暂停。', '. Duty cycle, inductor peak current, and ripple estimates are paused.') }}
      </div>

      <dl class="readouts" :aria-label="tr('关键结果', 'Key results')" data-testid="converter-results">
        <div v-for="item in readouts" :key="item.key" :data-result="item.key">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.main }}</dd>
          <dd v-if="item.sub" class="readout-note">{{ item.sub }}</dd>
          <dd v-if="item.key === 'output-ripple'" class="readout-action">
            <button
              type="button"
              class="ripple-drill-btn"
              data-testid="converter-open-ripple"
              @click="switchSubmode('ripple')"
            >
              {{ tr('ESR/并联验算 →', 'Check ESR / parallel capacitors →') }}
            </button>
          </dd>
        </div>
      </dl>

      <ConverterPartEditor
        v-if="activePart"
        :key="activePart"
        :part="activePart"
        :value="drafts[activePart]"
        :scale="scales[activePart]"
        :basis="
          activePart === 'cin' || activePart === 'cout' ? capacitors[activePart].basis : undefined
        "
        :esr-known="
          activePart === 'cin' || activePart === 'cout' ? capacitors[activePart].esrKnown : false
        "
        :esr="activePart === 'cin' ? drafts.esrIn : drafts.esrOut"
        :isat="drafts.isat"
        :dcr="drafts.dcr"
        :irms="drafts.irms"
        :comparison="live.data?.compare ?? ''"
        :comparison-warning="live.data?.isatWarning"
        :irms-warning="live.data?.irmsWarning"
        :irms-comparison="live.data?.irmsCompare ?? ''"
        :dcr-loss-note="live.data?.dcrLossNote ?? ''"
        :reference="partReference"
        :reference-error="reference.error"
        :can-link-selection="Boolean(live.data)"
        :bound-part="boundParts[activePart] ?? null"
        :decoupled-note="decoupledNotes[activePart]"
        @value="updateDraft(activePart, $event)"
        @scale="changeScale(activePart, $event)"
        @quick="useQuickValue(activePart, $event)"
        @basis="
          activePart === 'cin' || activePart === 'cout'
            ? updateCapacitorBasis(activePart, $event)
            : undefined
        "
        @esr-known="
          activePart === 'cin' || activePart === 'cout'
            ? updateCapacitorEsrKnown(activePart, $event)
            : undefined
        "
        @esr="updateDraft(activePart === 'cin' ? 'esrIn' : 'esrOut', $event)"
        @isat="updateDraft('isat', $event)"
        @dcr="updateDraft('dcr', $event)"
        @irms="updateDraft('irms', $event)"
        @adopt="useReference(activePart)"
        @link-selection="linkPartToSelection(activePart)"
        @clear-binding="clearSlotBinding(activePart)"
        @close="closePart"
      />

      <section class="slot-linkage-bar" :aria-label="tr('外围元件选型联动', 'Linked component selection')">
        <span class="slot-linkage-title">{{ tr('外围元件联动选型', 'Find matching components') }}</span>
        <div class="slot-linkage-actions">
          <CalcLinkButton
            v-for="key in (['l', 'cin', 'cout', 'rt', 'rb'] as const)"
            :key="key"
            variant="bar"
            :slot-label="converterParts[key].label"
            :test-id="`converter-quick-link-${key}`"
            :disabled="!live.data"
            :bound-part-number="boundParts[key]?.partNumber"
            @click="linkPartToSelection(key)"
          />
        </div>
        <div v-if="!activePart && Object.keys(boundParts).length" class="slot-bound-summary">
          <BoundPartBadge
            v-for="(binding, key) in boundParts"
            :key="key"
            :slot-key="String(key)"
            :slot-label="converterParts[key as ConverterPartKey]?.label"
            :binding="binding"
            @clear="clearSlotBinding(key as ConverterPartKey)"
          />
        </div>
      </section>

      <details class="details">
        <summary>{{ tr('详细计算与说明', 'Detailed calculations and notes') }}</summary>
        <div class="detail-body">
          <div class="detail-tools">
            <label v-for="field in referenceFields" :key="field.key" class="working-field">
              <span class="field-label">{{ field.label }}</span>
              <span class="field-control">
                <input
                  :data-field="field.key"
                  :aria-label="field.label"
                  :value="drafts[field.key]"
                  type="text"
                  inputmode="decimal"
                  @input="updateDraft(field.key, ($event.target as HTMLInputElement).value)"
                />
                <select
                  v-if="field.unitOptions"
                  :aria-label="field.label + tr('单位', ' unit')"
                  :value="scales[field.key]"
                  @change="
                    changeScale(field.key, Number(($event.target as HTMLSelectElement).value))
                  "
                >
                  <option v-for="unit in field.unitOptions" :key="unit.scale" :value="unit.scale">{{
                    unit.label
                  }}</option>
                </select>
              </span>
            </label>
          </div>
          <CalcResultPanel v-if="live.data" :groups="live.data.groups" />
          <p>{{ tr('电容值及 ESR 均为该位置合成值。', 'Capacitance and ESR are combined values at this position.') }}</p>
          <p v-if="boost"
            > {{ tr('Boost 使用理想占空比及 85% 效率的平均电流预算。输入电容参考沿用 2 × Cout 经验值。', 'Boost uses an ideal duty cycle and an average-current budget at 85% efficiency. The input capacitance reference uses the 2 × Cout rule of thumb.') }}</p
          >
          <p
            > {{ tr('纹波模型假设上游主要提供平均电流，保守估算为容性与 ESR 项相加。工作电感和有效容量应使用相应偏置与温度下的数值。未核查器件额定能力、源阻抗、ESL、开关尖峰、瞬态或环路稳定性。', 'The ripple model assumes the source mainly supplies average current. The conservative estimate adds capacitive and ESR contributions. Use inductance and effective capacitance at the applicable bias and temperature. Ratings, source impedance, ESL, switching spikes, transients and loop stability are not checked.') }}</p
          >
          <p
            > {{ tr('输出与偏差为标称分压模型。±1% 是锁定选配的标称偏差阈值。Vref 与电阻容差、FB 偏置电流及漏电未核查。', 'Output and error use the nominal divider model. ±1% is the nominal pairing threshold. Vref tolerance, resistance tolerance, FB bias current and leakage are not checked.') }}</p
          >
        </div>
      </details>
    </div>

    <!-- 仅在当前拓扑工作台内保留输入框原文，避免未完成草稿在切换时退回旧的合法数值。 -->
    <KeepAlive>
      <RippleEstimator
        v-if="submode === 'ripple'"
        ref="rippleRef"
        embedded
        :topology="props.topology"
      />
    </KeepAlive>
  </CalculatorPageLayout>
</template>

<style scoped>
.converter-back-btn {
  display: inline-flex;
  padding: 4px 10px 4px 8px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--tool-wb-text-secondary, var(--el-text-color-regular));
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: 6px;
  transition: background-color 0.14s, border-color 0.14s, color 0.14s;
  appearance: none;
  align-items: center;
  gap: 4px;
}

.converter-back-btn:hover {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover);
  border-color: var(--tool-wb-control-border);
}

.converter-back-btn:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.converter {
  display: grid;
  gap: 12px;
  max-width: 1080px;
  margin-top: 14px;
  container: converter / inline-size;
  color: var(--el-text-color-primary);
}

.conditions,
.drawing,
.readouts,
.details {
  min-width: 0;
  margin: 0;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
}

.conditions {
  display: grid;
  grid-template-columns:
    minmax(124px, 1.25fr) minmax(108px, 1fr) minmax(130px, 1.2fr) minmax(115px, 1fr)
    minmax(108px, 1fr);
  gap: 12px;
  padding: 12px;
}

.working-field {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 5px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-regular);
}

.field-control {
  display: flex;
  min-width: 0;
  min-height: 34px;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  align-items: center;
}

.field-control:focus-within {
  border-color: var(--el-color-primary);
}

.field-control input {
  width: 100%;
  min-width: 0;
  padding: 6px 7px;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  outline: 0;
  font-variant-numeric: tabular-nums;
}

.field-control select {
  font: inherit;
  font-size: 12px;
  color: var(--el-text-color-regular);
  background: transparent;
  border: 0;
}

.field-unit,
.range-separator {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.field-unit {
  padding-right: 8px;
}

.drawing-toolbar {
  display: flex;
  min-height: 41px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 4px 10px;
}

.drawing-toolbar p {
  margin: 0;
  color: var(--el-text-color-secondary);
}

.drawing-toolbar .narrow-output {
  display: none;
}

.narrow-output strong {
  color: var(--el-text-color-primary);
}

.lock,
.lock-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
}

.lock {
  flex-wrap: wrap-reverse;
}

.lock-toggle {
  font-weight: 600;
  cursor: pointer;
}

.lock-toggle input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--el-color-primary);
}

.lock-note,
.readout-note {
  color: var(--el-text-color-secondary);
}

.warning {
  color: var(--el-color-warning-dark-2, #8c5212);
}

.notice {
  padding: 5px 2px;
  font-size: 13px;
}

.readouts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.readouts > div {
  display: grid;
  min-width: 0;
  padding: 10px 12px;
  align-content: start;
  gap: 3px;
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

.readouts .readout-note {
  font-size: 11px;
  font-weight: 400;
}

.readouts .readout-action {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 500;
}

.converter button.ripple-drill-btn {
  display: inline-flex;
  padding: 2px 6px;
  margin-left: -6px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: transparent;
  border: 0;
  border-radius: 4px;
  align-items: center;
}

.converter button.ripple-drill-btn:hover:not(:disabled) {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-selected);
}

.details summary {
  padding: 10px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.detail-body {
  padding: 0 12px 12px;
}

.slot-linkage-bar {
  display: grid;
  padding: 10px 12px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
  gap: 8px;
}

.slot-linkage-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.slot-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.slot-bound-summary {
  display: grid;
  gap: 6px;
}

.detail-body p {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.detail-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.detail-tools .working-field {
  width: 122px;
}

.preset-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.converter button {
  padding: 5px 9px;
  font: inherit;
  font-size: 12px;
  color: inherit;
  cursor: pointer;
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 5px;
}

.converter button:hover:not(:disabled) {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.converter button:disabled {
  cursor: default;
  opacity: 0.5;
}

.converter .step {
  padding: 3px 5px;
  font-size: 15px;
  border: 0;
}

@container converter (max-width: 660px) {
  .conditions {
    grid-template-columns: repeat(auto-fit, minmax(116px, 1fr));
  }
}

@container converter (max-width: 550px) {
  .drawing-toolbar .narrow-output {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 3px 10px;
    width: 100%;
    order: 1;
  }

  .readouts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .readouts > div:nth-child(3) {
    border-left: 0;
  }

  .readouts > div:nth-child(n + 3) {
    border-top: 1px solid var(--el-border-color-extra-light);
  }
}
</style>
