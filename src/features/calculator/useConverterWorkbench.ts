import { useCalculatorSessionDraft } from './useCalculatorSessionDraft'
import { frequencyUnits, voltageUnits } from './calculator-units'
import { useCalculatorLinkage, calculatorBindingActions } from './useCalculatorLinkage'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { calculatorError } from './calculator-error'
import { computed, nextTick, reactive, ref, unref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { InputField } from './calculator-input-types'
import {
  calculateBuck,
  calculateBoost,
  calculateFeedback,
  referenceFeedback
} from '@/domain/electrical'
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
import { numOrRaw, readFormPreset, reportPresetSave } from './formPreset'
import {
  classifyNumber,
  finiteScaledNumber
} from '@/features/calculator/presentation/numeric-draft'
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
import { resolveCalcPresetNamespace } from '@/features/calculator/calcPreset'
import { useCalcPreset } from './useCalcPreset'
import {
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type CalculatorContextSnapshot
} from '@/features/materials/calculator-linkage'
import RippleEstimator from './RippleEstimator.vue'
import { converterParts, isPowerPart, readout, type ConverterPartKey } from './converter-parts'
import {
  converterSubmodeRoute,
  resolveConverterSubmode,
  type ConverterSubmode
} from './converter-mode'
import { getCalculatorSessionDraft, type CalculatorDraftKey } from './calculator-session-draft'
import { restoreCalculatorContext } from './calculator-restoration'

export function useConverterWorkbench(props: { topology: 'buck' | 'boost' }) {
  const boost = props.topology === 'boost'
  const calculatorId = boost ? ('boost-calculator' as const) : ('buck-calculator' as const)
  const calculatorRoute = boost ? '/tools/circuit-calc/boost' : '/tools/circuit-calc/buck'
  const route = useRoute()

  const currentNavigator = useCalculatorLinkage()
  const title = () =>
    boost ? t('calculator.boost-converter-calculator') : t('calculator.buck-converter-calculator')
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
        ? t('calculator.boost-ripple-check')
        : t('calculator.buck-ripple-check')
      : boost
        ? t('calculator.boost-converter-calculator')
        : t('calculator.buck-converter-calculator')
  )
  const subtitle = computed(() =>
    submode.value === 'ripple'
      ? t('calculator.independent-ripple-model-capacitance-esr-equivalent-parallel-capacitance', {
          value: String(boost ? 'Boost' : 'Buck')
        })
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
    get label() {
      return t('calculator.switching-frequency')
    },
    unit: 'kHz',
    unitOptions: frequencyUnits
  }
  const millivolts = voltageUnits
  const workingFields: InputField[] = [
    {
      key: 'vout',
      get label() {
        return t('calculator.target-output')
      },
      unit: 'V'
    },
    {
      key: 'iout',
      get label() {
        return t('calculator.external-load')
      },
      unit: 'A'
    },
    frequency,
    {
      key: 'vref',
      get label() {
        return t('calculator.feedback-reference-vref')
      },
      unit: 'V'
    }
  ]
  const referenceFields: InputField[] = [
    {
      key: 'deltaIl',
      get label() {
        return t('calculator.inductor-ripple-ratio')
      },
      unit: ''
    },
    {
      key: 'deltaVout',
      get label() {
        return t('calculator.output-ripple-target')
      },
      unit: 'mV',
      unitOptions: millivolts
    },
    ...(boost
      ? []
      : [
          {
            key: 'deltaVin',
            get label() {
              return t('calculator.input-ripple-target')
            },
            unit: 'mV',
            unitOptions: millivolts
          }
        ])
  ]
  const vinFields = boost
    ? [
        {
          key: 'vinMin',
          get label() {
            return t('calculator.minimum-input-voltage-vin')
          },
          unit: 'V'
        },
        {
          key: 'vinMax',
          get label() {
            return t('calculator.maximum-input-voltage-vin')
          },
          unit: 'V'
        }
      ]
    : [
        {
          key: 'vin',
          get label() {
            return t('calculator.input-voltage-vin')
          },
          unit: 'V'
        }
      ]
  const legacyFields: InputField[] = [...vinFields, ...workingFields, ...referenceFields]
  const labels = computed(
    () =>
      ({
        ...Object.fromEntries(legacyFields.map(({ key, label }) => [key, label])),
        isat: t('calculator.saturation-current-isat'),
        irms: t('calculator.thermal-rms-current-irms'),
        dcr: t('calculator.dc-resistance-dcr'),
        esrIn: t('calculator.input-capacitor-esr'),
        esrOut: t('calculator.output-capacitor-esr')
      }) as Record<string, string>
  )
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
  const decoupledNotes = reactive<Partial<Record<ConverterPartKey, PlainLocaleMessageKey>>>({})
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

  const { decoupleSlot, clearBinding: clearSlotBinding } = calculatorBindingActions(
    boundParts,
    decoupledNotes
  )

  function readValue(key: string, allowZero = false): number {
    const raw = drafts[key] ?? ''
    const label =
      labels.value[key] ??
      (key in converterParts ? converterParts[key as ConverterPartKey].label : key)
    if (classifyNumber(raw) !== 'complete')
      throw Error(t('calculator.enter-a-complete-number-for') + label)
    const value = finiteScaledNumber(Number(raw), scales[key] ?? 1)
    if (value === null || (allowZero ? value < 0 : value <= 0))
      throw Error(
        label +
          (allowZero
            ? t('calculator.must-be-finite-and-nonnegative')
            : t('calculator.must-be-finite-and-positive'))
      )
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
        decoupleSlot(
          companion,
          'calculator.automatic-feedback-pairing-updated-the-resistance-and-cleared-its-original'
        )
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

  function changeScale(key: string, select: HTMLSelectElement) {
    changeDraftUnit(drafts, scales, key, select)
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
      values: Object.fromEntries(legacyFields.map(({ key }) => [key, numOrRaw(drafts[key])])),
      unitScales: Object.fromEntries(
        legacyFields.filter((field) => field.unitOptions).map(({ key }) => [key, scales[key]])
      )
    }
  }
  const { presetStatus, hasPreset, canRestore, readPreset, writePreset, refreshPreset } =
    useCalcPreset(
      () => presetNamespace.value,
      presetDraft,
      () => legacyFields
    )

  const activePresetStatus = computed(() =>
    submode.value === 'ripple'
      ? String(unref(rippleRef.value?.presetStatus) ?? '')
      : presetStatus.value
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
    if (!result.ok && result.reason === 'invalid') {
      ElMessage.error(
        t('calculator.operating-conditions-or-ripple-targets-contain-incomplete-or-invalid-values')
      )
      return
    }
    reportPresetSave(result, t('calculator.operating-conditions-and-ripple-targets-saved'), {
      serialize: t('calculator.incomplete-parameter-data')
    })
  }
  function restorePreset() {
    const payload = readFormPreset(readPreset())
    if (!payload) return
    resetSession(payload.values, payload.unitScales)
    persistDesignDraft()
    ElMessage.success(
      t('calculator.operating-conditions-and-ripple-targets-restored-parts-reset-to-session')
    )
  }

  function readConditions() {
    const target = readValue('vout')
    const vref = readValue('vref')
    const external = readValue('iout', true)
    const deltaIl = readValue('deltaIl')
    if (!(deltaIl < 2)) throw Error(t('calculator.inductor-ripple-ratio-must-be-less-than-2'))
    const common = { vref, fsw: readValue('fsw'), deltaIl, deltaVout: readValue('deltaVout') }
    const vin = readValue(boost ? 'vinMin' : 'vin')
    const vinMax = boost ? readValue('vinMax') : vin
    if (boost && vin > vinMax)
      throw Error(t('calculator.minimum-input-voltage-must-not-exceed-the-maximum'))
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
      return { parts: null, error: calculatorError(error) }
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
          capacitors.cin.basis === capacitors.cout.basis
            ? capacitors.cin.basis
            : ('nominal' as const)
      }
      const isat = drafts.isat.trim() ? readValue('isat') : null
      const irms = drafts.irms.trim() ? readValue('irms') : null
      const dcr = drafts.dcr.trim() ? readValue('dcr', true) : null
      const parameters = { ...input, vout: feedback.voltage, iout: feedback.totalCurrent }
      let domainError = ''
      if (boost && !(vinMax < feedback.voltage))
        domainError = t('calculator.boost-requires-maximum-vin-below-nominal-calculated-output')
      if (!boost && !(feedback.voltage < vin))
        domainError = t('calculator.buck-requires-nominal-calculated-output-below-vin')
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
            ? t('calculator.peak-current-below-isat')
            : t('calculator.peak-current-meets-or-exceeds-isat')
          : ''
      const irmsCompare =
        result?.ccm && irms !== null
          ? irms >= result.iRms
            ? t('calculator.rms-current-within-irms')
            : t('calculator.rms-current-exceeds-irms')
          : ''
      const dcrLossNote =
        result?.ccm && dcr !== null
          ? t('calculator.estimated-inductor-copper-loss-irms2-dcr') +
            formatPower(result.iRms * result.iRms * dcr)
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
      return { error: calculatorError(error), data: null }
    }
  })

  const linkMessage = computed(() => {
    if (!linked.value) return t('calculator.the-two-resistor-values-are-independently-adjustable')
    if (pairStatus.value === 'direct') return t('calculator.direct-feedback')
    if (!live.value.data) return ''
    return pairStatus.value === 'unavailable'
      ? t('calculator.no-valid-pair-existing-resistances-kept')
      : !live.value.data.within
        ? t('calculator.closest-e96-resistance-is-outside-1')
        : t('calculator.e96-pair-nominal-error-within-1')
  })

  const lockWarning = computed(
    () =>
      linked.value &&
      (pairStatus.value === 'unavailable' || (live.value.data && !live.value.data.within))
  )

  function rippleSummary(ripple: RippleCheck | undefined) {
    if (!ripple) return { main: '—', sub: '' }
    if (!ripple.applicable)
      return {
        main: t('calculator.not-checked'),
        sub: t('calculator.simplified-ripple-model-does-not-apply')
      }
    if (ripple.total === null)
      return {
        main: readout(ripple.capacitive!, 'V'),
        sub: t('calculator.capacitive-contribution-only-esr-unknown')
      }
    return {
      main: readout(ripple.total, 'V'),
      sub:
        ripple.meetsTarget === null
          ? t('calculator.conservative-estimate')
          : ripple.meetsTarget
            ? t('calculator.estimate-within-target')
            : t('calculator.estimate-exceeds-target')
    }
  }

  const readouts = computed(() => {
    const data = live.value.data
    const result = data?.result
    return [
      { key: 'duty', label: t('calculator.duty-cycle'), main: data?.duty ?? '—', sub: '' },
      {
        key: 'input-ripple',
        label: t('calculator.input-ripple'),
        ...rippleSummary(result?.inputRipple)
      },
      {
        key: 'output-ripple',
        label: t('calculator.output-ripple'),
        ...rippleSummary(result?.outputRipple)
      },
      {
        key: 'ccm',
        label: t('calculator.continuous-conduction-ccm'),
        main: result ? (result.ccm ? t('calculator.valid') : t('calculator.not-applicable')) : '—',
        sub: result
          ? result.ccm
            ? boost
              ? t('calculator.entire-input-range')
              : t('calculator.current-operating-conditions')
            : boost
              ? t('calculator.worst-case-vin-prefix') + readout(result.ccmVin, 'V')
              : t('calculator.ccm-cannot-be-maintained-at-these-conditions')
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
      ElMessage.error(t('calculator.reference-cannot-be-represented-in-this-unit'))
      return
    }
    drafts[key] = String(displayed)
    decoupleSlot(key, 'calculator.applied-theoretical-reference-and-cleared-original-part-binding')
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
      ui: {
        linked: linked.value,
        anchor: anchor.value,
        activePart: activePart.value,
        decoupledNotes: { ...decoupledNotes }
      }
    }
  }

  async function linkPartToSelection(key: ConverterPartKey) {
    const data = live.value.data
    if (!data) {
      ElMessage.warning(t('calculator.correct-the-current-input-before-opening-part-selection'))
      return
    }
    const slotLabel = () => converterParts[key].label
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
        summaryNote: () =>
          t('calculator.linkage-inductance', { label: slotLabel(), value: indStr }) +
          (currentTokens.length
            ? t('calculator.linkage-current-requirement', { value: currentTokens.join(' / ') })
            : ''),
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
          ? () =>
              t(
                'calculator.this-input-uses-effective-capacitance-at-operating-conditions-selection-searches'
              )
          : () =>
              t(
                'calculator.selection-matches-nominal-capacitance-mlcc-effective-capacitance-falls-under-dc'
              )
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
        summaryNote: () =>
          t('calculator.linkage-capacitance', { label: slotLabel(), value: capStr }) +
          (recV ? t('calculator.linkage-voltage-recommendation', { voltage: String(recV) }) : ''),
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
      summaryNote: () =>
        t('calculator.linkage-resistance', { label: slotLabel(), value: rStr }) +
        ' · ±1%' +
        (tier ? t('calculator.linkage-derated-power-tier', { value: tier.standardPower }) : ''),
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
    decoupledNotes: Partial<Record<ConverterPartKey, PlainLocaleMessageKey>>
  }

  const draftSession = useCalculatorSessionDraft<ConverterDesignDraft>(
    () => designDraftKey,
    () => {
      return {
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
      }
    },
    [drafts, scales, capacitors, linked, anchor, boundParts, decoupledNotes]
  )
  function persistDesignDraft(): void {
    draftSession.persist()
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
    draftSession.restore(() =>
      restoreCalculatorContext<ConverterDesignDraft>({
        calculatorId,
        draftKey: designDraftKey,
        context: { topology: props.topology, submode: 'design' },
        allowSessionDraft,
        restoreSnapshot(snapshot) {
          Object.assign(drafts, snapshot.conditions, snapshot.chip)
          const savedParts = snapshot.parts as Record<string, unknown>
          for (const k of [
            'l',
            'cin',
            'cout',
            'rt',
            'rb',
            'isat',
            'irms',
            'dcr',
            'esrIn',
            'esrOut'
          ] as const) {
            const val = savedParts[k]
            if (typeof val === 'string') drafts[k] = val
          }
          if (savedParts.scales && typeof savedParts.scales === 'object') {
            Object.assign(scales, savedParts.scales)
          }
          const savedCaps = savedParts.capacitors as
            | Record<'cin' | 'cout', CapacitorDraft>
            | undefined
          if (savedCaps?.cin) Object.assign(capacitors.cin, savedCaps.cin)
          if (savedCaps?.cout) Object.assign(capacitors.cout, savedCaps.cout)
          for (const k of ['l', 'cin', 'cout', 'rt', 'rb'] as const) clearSlotBinding(k)
          Object.assign(boundParts, snapshot.boundParts)
          const ui = snapshot.ui as
            | {
                linked?: boolean
                anchor?: FeedbackAnchor
                activePart?: ConverterPartKey | null
                decoupledNotes?: ConverterDesignDraft['decoupledNotes']
              }
            | undefined
          if (typeof ui?.linked === 'boolean') linked.value = ui.linked
          if (ui?.anchor === 'rt' || ui?.anchor === 'rb') anchor.value = ui.anchor
          if (ui?.activePart !== undefined) activePart.value = ui.activePart
          Object.assign(decoupledNotes, ui?.decoupledNotes)
        },
        restoreDraft: applyDesignSessionDraft,
        applyReturn(returned) {
          const slot = returned.slotKey
          if (slot !== 'l' && slot !== 'cin' && slot !== 'cout' && slot !== 'rt' && slot !== 'rb')
            return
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
              drafts[slot === 'cin' ? 'esrIn' : 'esrOut'] = String(
                Number(patch.esrOhm.toPrecision(4))
              )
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
        }
      })
    )
  }

  let designHydrated = false

  if (submode.value === 'design') {
    restoreLinkageContext(true)
    designHydrated = true
  } else {
    draftSession.restore(() => {
      const sessionDraft = getCalculatorSessionDraft<ConverterDesignDraft>(designDraftKey)
      if (sessionDraft) applyDesignSessionDraft(sessionDraft)
    })
    designHydrated = true
  }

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
  return {
    boost,
    title,
    submode,
    rippleRef,
    pageTitle,
    subtitle,
    switchSubmode,
    workingFields,
    referenceFields,
    vinFields,
    drafts,
    scales,
    linked,
    capacitors,
    boundParts,
    decoupledNotes,
    activePart,
    clearSlotBinding,
    updateDraft,
    changeScale,
    setLink,
    load,
    stepLoad,
    handleWorkingKey,
    activePresetStatus,
    activeHasPreset,
    activeCanRestore,
    onPresetMenuOpen,
    onPresetMenuSave,
    onPresetMenuRestore,
    onPresetMenuReset,
    reference,
    live,
    linkMessage,
    lockWarning,
    readouts,
    openPart,
    closePart,
    useReference,
    useQuickValue,
    updateCapacitorBasis,
    updateCapacitorEsrKnown,
    linkPartToSelection,
    partReference
  }
}
