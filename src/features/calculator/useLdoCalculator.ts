import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { capacitanceUnits, currentUnits, resistanceUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { calculatorError } from './calculator-error'
import { computed, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { InputField } from './calculator-input-types'
import { changeDraftUnit } from './changeDraftUnit'
import { numOrRaw, readFormPreset, repairHiddenNumber, reportPresetSave } from './formPreset'
import {
  classifyNumber,
  finiteScaledNumber
} from '@/features/calculator/presentation/numeric-draft'
import {
  calculateLdo,
  defaultLdoInput,
  formatLdoResult,
  type LdoInput,
  type LdoOutputMode
} from '@/features/calculator/presentation/ldo'
import {
  pairFeedback,
  validateLdoOperatingConditions,
  type FeedbackAnchor,
  type FeedbackPairStatus
} from '@/domain/electrical'
import { formatSpecFormValue } from '@/features/calculator/presentation/e-series'
import {
  resolveCalcPresetNamespace,
  type CalcPresetPayload
} from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type CalculatorContextSnapshot
} from '@/features/materials/calculator-linkage'
import { restoreCalculatorContext } from './calculator-restoration'

export function useLdoCalculator() {
  /**
   * LDO 功耗、热耗散与外围元件计算器。
   *
   * 三层输入结构：系统工况 / 芯片参数（预留后期 LDO 芯片导入接缝）/ 外围元件槽位（支持阻/容双向选型联动）。
   */

  const CALCULATOR_ID = 'ldo-calculator' as const
  const CALCULATOR_ROUTE = '/tools/circuit-calc/ldo'

  type LdoSlotKey = 'cin' | 'cout' | 'rt' | 'rb'

  const route = useRoute()

  const currentNavigator = useCalculatorLinkage()

  const capUnits = capacitanceUnits.slice(1)
  const resUnits = resistanceUnits.slice(1)
  const iqUnits = [
    { label: 'μA', scale: 1e-6 },
    { label: 'mA', scale: 1e-3 }
  ]

  const presetFields: InputField[] = [
    {
      key: 'vin',
      get label() {
        return t('calculator.input-voltage-vin')
      },
      unit: 'V'
    },
    {
      key: 'vout',
      get label() {
        return t('calculator.target-output-vout')
      },
      unit: 'V'
    },
    {
      key: 'iout',
      get label() {
        return t('calculator.load-current-iout')
      },
      unit: 'mA',
      unitOptions: currentUnits
    },
    {
      key: 'ta',
      get label() {
        return t('calculator.ambient-temperature-ta')
      },
      unit: '°C'
    },
    {
      key: 'mode',
      get label() {
        return t('calculator.output-mode')
      },
      unit: '',
      type: 'select',
      options: [
        {
          get label() {
            return t('calculator.adjustable-output-fb')
          },
          value: 'adjustable'
        },
        {
          get label() {
            return t('calculator.fixed-output')
          },
          value: 'fixed'
        }
      ]
    },
    {
      key: 'vdropout',
      get label() {
        return t('calculator.dropout-voltage-vdropout')
      },
      unit: 'V'
    },
    {
      key: 'iq',
      get label() {
        return t('calculator.quiescent-current-iq')
      },
      unit: 'μA',
      unitOptions: iqUnits
    },
    {
      key: 'rThetaJa',
      get label() {
        return t('calculator.thermal-resistance-r-ja')
      },
      unit: '°C/W'
    },
    {
      key: 'tjMax',
      get label() {
        return t('calculator.maximum-junction-temperature-tj-max')
      },
      unit: '°C'
    },
    {
      key: 'vfb',
      get label() {
        return t('calculator.feedback-reference-vfb')
      },
      unit: 'V'
    }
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
  const decoupledNotes = reactive<Partial<Record<LdoSlotKey, PlainLocaleMessageKey>>>({})

  const { decoupleSlot, clearBinding } = calculatorBindingActions(boundParts, decoupledNotes)

  function readNum(
    raw: string,
    label: string,
    scale = 1,
    allowZero = false,
    allowNegative = false
  ): number {
    if (classifyNumber(raw) !== 'complete')
      throw new Error(t('calculator.enter-a-complete-number') + label)
    const value = finiteScaledNumber(Number(raw), scale)
    if (value === null) {
      throw new Error(label + t('calculator.exceeds-representable-numeric-range'))
    }
    if (!allowNegative && (allowZero ? value < 0 : value <= 0)) {
      throw new Error(
        label +
          (allowZero
            ? t('calculator.must-be-nonnegative-value')
            : t('calculator.must-be-positive-value'))
      )
    }
    return value
  }

  function updateFeedbackPair(): void {
    if (chip.mode !== 'adjustable' || !linkedFb.value) return
    fbStatus.value = 'unavailable'
    try {
      const vout = readNum(conditions.vout, t('calculator.target-output-voltage'))
      const vfb = readNum(chip.vfb, t('calculator.feedback-reference-voltage-vfb'))
      const fixed = fbAnchor.value
      const companion = fixed === 'rb' ? 'rt' : 'rb'
      const fixedVal = readNum(
        parts[fixed],
        fixed === 'rt'
          ? t('calculator.upper-feedback-resistor-rt')
          : t('calculator.lower-feedback-resistor-rb'),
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
        decoupleSlot(companion, 'calculator.feedback-recalculation-unbound')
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

  function changeScale(
    target: Record<string, string>,
    key: string,
    select: HTMLSelectElement
  ): void {
    changeDraftUnit(target, scales, key, select)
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

  function readOperating(payload: CalcPresetPayload, mode = payload.values.mode as LdoOutputMode) {
    const v = payload.values
    const s = payload.unitScales
    return {
      conditions: {
        vin: readNum(String(v.vin), t('calculator.input-voltage-vin')),
        vout: readNum(String(v.vout), t('calculator.target-output-vout')),
        iout: readNum(String(v.iout), t('calculator.load-current-iout'), s.iout, true),
        ta: readNum(String(v.ta), t('calculator.ambient-temperature-ta'), 1, true, true)
      },
      chip: {
        mode,
        vdropout: readNum(String(v.vdropout), t('calculator.dropout-voltage-vdropout'), 1, true),
        iq: readNum(String(v.iq), t('calculator.quiescent-current-iq'), s.iq, true),
        rThetaJa: readNum(String(v.rThetaJa), t('calculator.thermal-resistance-r-ja')),
        tjMax: readNum(
          String(v.tjMax),
          t('calculator.maximum-allowed-junction-temperature'),
          1,
          true,
          true
        ),
        vfb:
          mode === 'adjustable'
            ? readNum(String(v.vfb), t('calculator.feedback-reference-vfb'))
            : base.chip.vfb
      }
    }
  }

  function validateOperating(payload: CalcPresetPayload, mode?: LdoOutputMode) {
    const input = readOperating(payload, mode)
    // Fixed output does not depend on feedback parts; use the existing calculation
    // with normal default peripherals only for representability. Warnings are not gates.
    if (input.chip.mode === 'fixed') calculateLdo({ ...input, parts: base.parts })
    else validateLdoOperatingConditions(input.conditions, input.chip)
    return input.conditions
  }

  function preparePresetSave(payload: CalcPresetPayload): void {
    const conditions = validateOperating(payload)
    if (payload.values.mode === 'fixed') {
      repairHiddenNumber(payload, 'vfb', Math.min(base.chip.vfb, conditions.vout), () =>
        validateOperating(payload, 'adjustable')
      )
    }
  }

  function validatePreset(payload: CalcPresetPayload): void {
    validateOperating(payload)
    if (payload.values.mode === 'fixed') validateOperating(payload, 'adjustable')
  }

  const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
    useCalcPreset(
      () => presetNamespace.value,
      presetDraft,
      () => presetFields,
      { prepareSave: preparePresetSave, validate: validatePreset }
    )

  function savePreset(): void {
    reportPresetSave(writePreset(), t('calculator.operating-and-ic-presets-saved'), {
      invalid: t('calculator.operating-ic-invalid-values')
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
    ElMessage.success(t('calculator.operating-and-ic-presets-restored'))
  }

  const live = computed(() => {
    try {
      const input: LdoInput = {
        ...readOperating(presetDraft()),
        parts: {
          cin: readNum(parts.cin, t('calculator.input-capacitor-cin'), scales.cin),
          cout: readNum(parts.cout, t('calculator.output-capacitor-cout'), scales.cout),
          cinVoltageV: parts.cinVoltageV.trim()
            ? readNum(parts.cinVoltageV, t('calculator.cin-rated-voltage'))
            : null,
          coutVoltageV: parts.coutVoltageV.trim()
            ? readNum(parts.coutVoltageV, t('calculator.cout-rated-voltage'))
            : null,
          rt:
            chip.mode === 'adjustable'
              ? readNum(parts.rt, t('calculator.upper-resistor-rt'), scales.rt, true)
              : 0,
          rb:
            chip.mode === 'adjustable'
              ? readNum(parts.rb, t('calculator.lower-resistor-rb'), scales.rb)
              : 10e3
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
      ui: {
        linkedFb: linkedFb.value,
        fbAnchor: fbAnchor.value,
        decoupledNotes: { ...decoupledNotes }
      }
    }
  }

  async function linkSlotToSelection(slot: LdoSlotKey): Promise<void> {
    const current = live.value.data
    if (!current) {
      ElMessage.warning(t('calculator.correct-the-current-input-before-component-selection'))
      return
    }
    const { input, result } = current
    if (slot === 'cin' || slot === 'cout') {
      const capVal = slot === 'cin' ? input.parts.cin : input.parts.cout
      const recV = slot === 'cin' ? result.cinRecommendedVoltageV : result.coutRecommendedVoltageV
      const label = () =>
        slot === 'cin' ? t('calculator.input-capacitor-cin') : t('calculator.output-capacitor-cout')
      await startCalculatorToSelectionLinkage({
        calculatorId: CALCULATOR_ID,
        calculatorName: () => t('calculator.linkage-ldo-name'),
        calculatorRoute: CALCULATOR_ROUTE,
        slotKey: slot,
        slotLabel: label,
        category: 'mlcc',
        formFields: {
          capacitance: formatSpecFormValue(capVal, 'capacitance'),
          ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
        },
        expectedReverseFields: ['capacitance', 'esr', 'voltage'],
        summaryNote: () =>
          t('calculator.linkage-capacitance', {
            label: label(),
            value: formatSpecFormValue(capVal, 'capacitance')
          }) +
          (recV ? t('calculator.linkage-voltage-recommendation', { voltage: String(recV) }) : ''),
        advisoryNote: () => t('calculator.linkage-ldo-cap-advice'),
        snapshot: buildSnapshot(),
        navigator: currentNavigator()
      })
      return
    }

    if (chip.mode !== 'adjustable' || !result.feedback) return
    const rVal = slot === 'rt' ? input.parts.rt : input.parts.rb
    const tier = slot === 'rt' ? result.rtPowerTier : result.rbPowerTier
    const label = () =>
      slot === 'rt'
        ? t('calculator.upper-feedback-resistor-rt')
        : t('calculator.lower-feedback-resistor-rb')
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: () => t('calculator.linkage-ldo-name'),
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
      summaryNote: () =>
        t('calculator.linkage-resistance', {
          label: label(),
          value: formatSpecFormValue(rVal, 'resistance')
        }) +
        ' · ±1%' +
        (tier ? t('calculator.linkage-power-tier', { value: tier.standardPower }) : ''),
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
    decoupledNotes: Partial<Record<LdoSlotKey, PlainLocaleMessageKey>>
  }

  const draftSession = useCalculatorSessionDraft<LdoSessionDraft>(
    () => CALCULATOR_ID,
    () => {
      return {
        conditions: { ...conditions },
        chip: { ...chip },
        parts: { ...parts },
        scales: { ...scales },
        linkedFb: linkedFb.value,
        fbAnchor: fbAnchor.value,
        boundParts: { ...boundParts },
        decoupledNotes: { ...decoupledNotes }
      }
    },
    [conditions, chip, parts, scales, linkedFb, fbAnchor, boundParts, decoupledNotes]
  )
  function persistLdoDraft(): void {
    draftSession.persist()
  }

  function resetDefaultsAndDraft(): void {
    resetDefaults()
    persistLdoDraft()
  }

  function applyReturnPayload(): void {
    restoreCalculatorContext<LdoSessionDraft>({
      calculatorId: CALCULATOR_ID,
      draftKey: CALCULATOR_ID,
      restoreSnapshot(snapshot) {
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
        const ui = snapshot.ui as
          | {
              linkedFb?: boolean
              fbAnchor?: FeedbackAnchor
              decoupledNotes?: LdoSessionDraft['decoupledNotes']
            }
          | undefined
        Object.assign(decoupledNotes, ui?.decoupledNotes)
        if (typeof ui?.linkedFb === 'boolean') linkedFb.value = ui.linkedFb
        if (ui?.fbAnchor === 'rt' || ui?.fbAnchor === 'rb') fbAnchor.value = ui.fbAnchor
      },
      restoreDraft(sessionDraft) {
        Object.assign(conditions, sessionDraft.conditions)
        Object.assign(chip, sessionDraft.chip)
        Object.assign(parts, sessionDraft.parts)
        Object.assign(scales, sessionDraft.scales)
        linkedFb.value = sessionDraft.linkedFb
        fbAnchor.value = sessionDraft.fbAnchor
        for (const key of ['cin', 'cout', 'rt', 'rb'] as const) clearBinding(key)
        Object.assign(boundParts, sessionDraft.boundParts)
        Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
      },
      applyReturn(returned) {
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
    })
  }

  draftSession.restore(applyReturnPayload)
  return {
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
  }
}
