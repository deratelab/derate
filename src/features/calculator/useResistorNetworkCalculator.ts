import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { currentUnits, resistanceUnits, voltageUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { calculatorError } from './calculator-error'
import { computed, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { copyCalcResult } from './copyCalcResult'
import type { InputField } from './calculator-input-types'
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
import { resolveCalcPresetNamespace } from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type CalculatorContextSnapshot
} from '@/features/materials/calculator-linkage'
import { getCalculatorSessionDraft } from './calculator-session-draft'

export function useResistorNetworkCalculator() {
  /**
   * 通用分压 / 限流 / 采样电阻计算器。
   *
   * 复用公共 E24 / E96 标准值与封装功率档向上归档，支持电阻规格匹配双向联动与手改即脱钩。
   */

  const CALCULATOR_ID = 'resistor-network-calculator' as const
  const CALCULATOR_ROUTE = '/tools/circuit-calc/resistor-network'

  type ResistorSlotKey = 'r1' | 'r2' | 'rLimit' | 'rSense'

  const route = useRoute()

  const currentNavigator = useCalculatorLinkage()

  const resUnits = resistanceUnits
  const curUnits = currentUnits
  const senseVoltUnits = voltageUnits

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
  const decoupledNotes = reactive<Partial<Record<ResistorSlotKey, PlainLocaleMessageKey>>>({})

  const { decoupleSlot, clearBinding } = calculatorBindingActions(boundParts, decoupledNotes)

  function readNum(raw: string, label: string, scale = 1, allowZero = false): number {
    if (classifyNumber(raw) !== 'complete')
      throw new Error(t('calculator.enter-a-complete-number') + label)
    const n = Number(raw)
    const value = n * scale
    if (
      !Number.isFinite(value) ||
      (n !== 0 && value === 0) ||
      (allowZero ? value < 0 : value <= 0)
    ) {
      throw new Error(
        label +
          (allowZero
            ? t('calculator.must-be-nonnegative-finite')
            : t('calculator.must-be-positive-finite'))
      )
    }
    return value
  }

  function updateDividerPair(): void {
    if (mode.value !== 'divider' || !dividerLocked.value) return
    try {
      const vin = readNum(dividerCond.vin, t('calculator.input-voltage-vin'))
      const vout = readNum(dividerCond.voutTarget, t('calculator.target-output-voltage'))
      const anchor = dividerAnchor.value
      const companion = anchor === 'r2' ? 'r1' : 'r2'
      const anchorVal = readNum(
        parts[anchor],
        anchor === 'r1' ? t('calculator.upper-resistor-r1') : t('calculator.lower-resistor-r2'),
        scales[anchor]
      )
      const paired = pairDividerResistor(vin, vout, anchor, anchorVal, series.value)
      const nextVal = paired[companion]
      const displayed = nextVal / scales[companion]
      if (!Number.isFinite(displayed) || (nextVal > 0 && displayed === 0)) {
        scales[companion] = 1
      }
      parts[companion] = String(Number((nextVal / scales[companion]).toPrecision(4)))
      decoupleSlot(companion, 'calculator.divider-pair-unbound')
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
    decoupleSlot(slot, 'calculator.standard-resistance-unbound')
  }

  function changeScale(target: Record<string, string>, key: string, nextScale: number): void {
    changeDraftUnit(target, scales, key, nextScale, 6)
  }

  const presetFields: InputField[] = [
    {
      key: 'mode',
      get label() {
        return t('calculator.calculation-mode')
      },
      unit: '',
      type: 'select',
      options: [
        {
          get label() {
            return t('calculator.voltage-divider')
          },
          value: 'divider'
        },
        {
          get label() {
            return t('calculator.current-limiting-resistor')
          },
          value: 'current-limit'
        },
        {
          get label() {
            return t('calculator.current-sensing')
          },
          value: 'current-sense'
        }
      ]
    },
    {
      key: 'series',
      get label() {
        return t('calculator.standard-series')
      },
      unit: '',
      type: 'select',
      options: [
        { label: 'E96 (±1%)', value: 'E96' },
        { label: 'E24 (±5%)', value: 'E24' }
      ]
    },
    {
      key: 'derating',
      get label() {
        return t('calculator.power-derating-factor')
      },
      unit: ''
    },
    {
      key: 'vin',
      get label() {
        return t('calculator.divider-input-vin')
      },
      unit: 'V'
    },
    {
      key: 'voutTarget',
      get label() {
        return t('calculator.divider-output-vout')
      },
      unit: 'V'
    },
    {
      key: 'vSupply',
      get label() {
        return t('calculator.current-limiter-supply-vsupply')
      },
      unit: 'V'
    },
    {
      key: 'vForward',
      get label() {
        return t('calculator.load-voltage-drop-vf')
      },
      unit: 'V'
    },
    {
      key: 'iTarget',
      get label() {
        return t('calculator.target-current-itarget')
      },
      unit: 'mA',
      unitOptions: curUnits
    },
    {
      key: 'iMax',
      get label() {
        return t('calculator.maximum-sensing-current-imax')
      },
      unit: 'A'
    },
    {
      key: 'vSenseTarget',
      get label() {
        return t('calculator.sense-voltage-vsense')
      },
      unit: 'mV',
      unitOptions: senseVoltUnits
    }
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
    ElMessage.error(t('calculator.power-derating-factor-must-be-finite-and-1'))
    return false
  }

  function savePreset(): void {
    if (!validDerating(derating.value)) return
    reportPresetSave(writePreset(), t('calculator.operating-presets-saved'))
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
    ElMessage.success(t('calculator.operating-presets-restored'))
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
      const derate = readNum(derating.value, t('calculator.power-derating-factor'))
      if (mode.value === 'divider') {
        const result = calculateDivider(
          {
            vin: readNum(dividerCond.vin, t('calculator.input-voltage-vin')),
            voutTarget: readNum(dividerCond.voutTarget, t('calculator.target-output-voltage')),
            series: series.value,
            derating: derate
          },
          {
            anchor: dividerAnchor.value,
            r1: readNum(parts.r1, t('calculator.upper-resistor-r1'), scales.r1, true),
            r2: readNum(parts.r2, t('calculator.lower-resistor-r2'), scales.r2)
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
            vSupply: readNum(limitCond.vSupply, t('calculator.supply-voltage-vsupply')),
            vForward: readNum(limitCond.vForward, t('calculator.load-voltage-drop-vf'), 1, true),
            iTarget: readNum(
              limitCond.iTarget,
              t('calculator.target-current-itarget'),
              scales.iTarget
            ),
            series: series.value,
            derating: derate
          },
          readNum(parts.rLimit, t('calculator.current-limiting-resistor-r'), scales.rLimit)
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
          iMax: readNum(senseCond.iMax, t('calculator.maximum-sensing-current-imax')),
          vSenseTarget: readNum(
            senseCond.vSenseTarget,
            t('calculator.sense-voltage-vsense'),
            scales.vSenseTarget
          ),
          series: series.value,
          derating: derate
        },
        readNum(parts.rSense, t('calculator.sense-resistor-rsense'), scales.rSense)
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
      return full.filter((group) => group.displayRole !== 'slot-evidence')
    }
    return full
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.displayRole !== 'slot-dissipation')
      }))
      .filter((group) => group.items.length > 0)
  })

  const copyableSummaryText = computed(() => formatResistorNetworkCopyText(live.value.groups))

  async function copyFullSummary(): Promise<void> {
    if (!copyableSummaryText.value) return
    await copyCalcResult(copyableSummaryText.value, t('calculator.linkage-copy-full-result'))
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
      ElMessage.warning(t('calculator.correct-the-current-input-before-component-selection'))
      return
    }
    let resistanceOhm = 0
    let tolerance = series.value === 'E96' ? '±1%' : '±5%'
    let power = ''
    let voltage = ''
    let slotLabel: () => string

    if (slot === 'r1' || slot === 'r2') {
      const d = live.value.divider
      if (!d) return
      resistanceOhm = slot === 'r1' ? d.r1 : d.r2
      const tier = slot === 'r1' ? d.r1PowerTier : d.r2PowerTier
      power = tier?.standardPower ?? ''
      const vAcross = slot === 'r1' ? d.r1VoltageV : d.r2VoltageV
      if (vAcross > 0) voltage = formatSpecFormValue(Math.ceil(vAcross), 'voltage')
      slotLabel = () =>
        slot === 'r1'
          ? t('calculator.linkage-divider-upper')
          : t('calculator.linkage-divider-lower')
    } else if (slot === 'rLimit') {
      const l = live.value.limit
      if (!l) return
      resistanceOhm = l.rActual
      power = l.powerTier?.standardPower ?? ''
      if (l.voltageAcrossV > 0)
        voltage = formatSpecFormValue(Math.ceil(l.voltageAcrossV), 'voltage')
      slotLabel = () => t('calculator.current-limiting-resistor-r')
    } else {
      const s = live.value.sense
      if (!s) return
      resistanceOhm = s.rActual
      tolerance = '±1%'
      power = s.powerTier?.standardPower ?? ''
      slotLabel = () => t('calculator.current-sense-resistor-rsense')
    }

    const resStr = formatSpecFormValue(resistanceOhm, 'resistance')
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: () => t('calculator.linkage-resistor-network-name'),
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
      summaryNote: () =>
        t('calculator.linkage-label-value', { label: slotLabel(), value: resStr }) +
        ' · ' +
        tolerance +
        (power ? t('calculator.linkage-power-tier', { value: power }) : '') +
        (voltage ? t('calculator.linkage-voltage-reference', { voltage }) : ''),
      advisoryNote: voltage ? () => t('calculator.linkage-resistor-voltage-advice') : undefined,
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
    decoupledNotes: Partial<Record<ResistorSlotKey, PlainLocaleMessageKey>>
  }

  const draftSession = useCalculatorSessionDraft<ResistorNetworkSessionDraft>(
    () => CALCULATOR_ID,
    () => {
      return {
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
      }
    },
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
    ]
  )
  function persistRnDraft(): void {
    draftSession.persist()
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
  draftSession.activate()
  return {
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
  }
}
