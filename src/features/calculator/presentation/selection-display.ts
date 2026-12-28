import { t } from '@/composables/useLocale'
import { checkedGroups, formatValue, type CalcResultGroup, type CalcResult } from './common'
import type { FeedbackResult, RippleCheck, SelectionResult } from '@/domain/electrical'
/** 分压的微安/微瓦也须通过现有显示归零保护。 */
export function numericItem(label: string, n: number, unit: string, precision = 3): CalcResult {
  const formatted = unit ? formatValue(Math.abs(n), unit, precision) : String(Math.abs(n))
  const value =
    n !== 0 && Number.parseFloat(formatted) === 0
      ? Math.abs(n).toExponential(3) + (unit ? ' ' + unit : '')
      : formatted
  checkedGroups([
    {
      title: '',
      items: [
        { label, value, unit: '', ...(n === 0 ? { numericPolicy: 'nonnegative' as const } : {}) }
      ]
    }
  ])
  return { label, value: n < 0 ? '-' + value : value, unit: '' }
}
export function formatCcmRatio(ratio: number, ccm: boolean): string {
  if (!Number.isFinite(ratio) || ratio < 0) {
    throw new Error(t('calculator.invalid-maximum-ccm-ripple-ratio'))
  }
  if (ratio === 0) return '0'
  if (ratio < 0.0005) return ratio.toExponential(3)
  if (ratio >= 1000) return ratio.toPrecision(4)
  const rounded = ratio.toFixed(3)
  // 底层严格以 ratio < 2 判 CCM；临近边界（如 1.9998）不得四舍五入显示为 2.000 而与结论矛盾。
  if (ccm && ratio < 2 && Number(rounded) >= 2) {
    return (Math.floor(ratio * 1000) / 1000).toFixed(3)
  }
  return rounded
}

export function formatFeedbackDeviation(deviation: number): string {
  const value =
    deviation === 0
      ? '0'
      : Math.abs(deviation) < 0.0005
        ? deviation.toExponential(3)
        : deviation.toFixed(3)
  return (deviation > 0 ? '+' : '') + value + '%'
}

export function feedbackGroups(f: FeedbackResult): CalcResultGroup[] {
  return [
    {
      title: t('calculator.feedback-load-nominal'),
      items: [
        numericItem(t('calculator.output-voltage'), f.voltage, 'V'),
        {
          label: t('calculator.deviation-from-target'),
          value: formatFeedbackDeviation(f.deviation),
          unit: ''
        },
        numericItem(t('calculator.external-load-current'), f.externalCurrent, 'A'),
        numericItem(t('calculator.divider-current'), f.dividerCurrent, 'A'),
        {
          ...numericItem(t('calculator.total-power-stage-output-current'), f.totalCurrent, 'A', 6),
          description: t('calculator.load-plus-divider-current')
        },
        numericItem(t('calculator.upper-resistor-dissipation'), f.topPower, 'W'),
        numericItem(t('calculator.lower-resistor-dissipation'), f.bottomPower, 'W'),
        numericItem(t('calculator.divider-network-dissipation'), f.dividerPower, 'W')
      ]
    }
  ]
}
function rippleGroup(title: string, r: RippleCheck): CalcResultGroup {
  const items: CalcResult[] = [numericItem(t('calculator.estimated-operating-vin'), r.vin, 'V')]
  if (!r.applicable)
    items.push({
      label: t('calculator.model-applicability'),
      value: t('calculator.simplified-model-not-applicable'),
      unit: '',
      description: t('calculator.ccm-capacitor-crossing-condition')
    })
  else {
    if (r.capacitive !== null)
      items.push(numericItem(t('calculator.capacitive-ripple-contribution'), r.capacitive, 'V'))
    items.push(
      r.esr === null
        ? {
            label: t('calculator.esr-contribution'),
            value: t('calculator.ripple-total-unchecked'),
            unit: ''
          }
        : numericItem(t('calculator.esr-ripple-contribution'), r.esr, 'V')
    )
    if (r.total !== null)
      items.push(numericItem(t('calculator.conservative-ripple-estimate'), r.total, 'V'))
    if (r.target !== null)
      items.push(numericItem(t('calculator.ripple-target'), r.target, 'V'), {
        label: t('calculator.target-comparison'),
        value:
          r.meetsTarget === null
            ? t('calculator.not-checked')
            : r.meetsTarget
              ? t('calculator.estimate-meets-target')
              : t('calculator.estimate-exceeds-target'),
        unit: ''
      })
    else
      items.push({
        label: t('calculator.target-comparison'),
        value: t('calculator.input-ripple-target-not-set'),
        unit: ''
      })
  }
  return { title, items }
}
export function selectionGroups(
  r: SelectionResult,
  basis = { cin: r.parts.capacityBasis, cout: r.parts.capacityBasis }
): CalcResultGroup[] {
  return [
    {
      title: t('calculator.selected-power-stage-ccm'),
      items: [
        numericItem(t('calculator.actual-use-l'), r.parts.l, 'H'),
        numericItem(t('calculator.actual-use-cin'), r.parts.cin, 'F'),
        numericItem(t('calculator.actual-use-cout'), r.parts.cout, 'F'),
        {
          label: t('calculator.cin-capacitance-basis'),
          value:
            basis.cin === 'effective'
              ? t('calculator.effective-capacitance-at-operating-conditions')
              : t('calculator.assume-nominal-capacitance'),
          unit: ''
        },
        {
          label: t('calculator.cout-capacitance-basis'),
          value:
            basis.cout === 'effective'
              ? t('calculator.effective-capacitance-at-operating-conditions')
              : t('calculator.assume-nominal-capacitance'),
          unit: ''
        },
        numericItem(t('calculator.maximum-peak-to-peak-inductor-current'), r.deltaIL, 'A'),
        numericItem(t('calculator.worst-ripple-vin'), r.deltaVinAt, 'V'),
        ...(r.ccm
          ? [
              numericItem(t('calculator.peak-inductor-current'), r.iPeak, 'A'),
              numericItem(t('calculator.valley-current-ccm'), r.iValley, 'A'),
              numericItem(t('calculator.rms-inductor-current'), r.iRms, 'A'),
              numericItem(t('calculator.peak-rms-vin'), r.peakVin, 'V')
            ]
          : []),
        {
          label: t('calculator.maximum-ccm-ripple-ratio'),
          value: formatCcmRatio(r.ccmRatio, r.ccm),
          unit: ''
        },
        numericItem(t('calculator.worst-ccm-vin'), r.ccmVin, 'V'),
        {
          label: t('calculator.ccm-applicability'),
          value: r.ccm
            ? t('calculator.full-input-ccm')
            : t('calculator.full-input-ccm-not-maintained'),
          unit: ''
        }
      ]
    },
    rippleGroup(t('calculator.input-ripple-check'), r.inputRipple),
    rippleGroup(t('calculator.output-ripple-check'), r.outputRipple)
  ]
}
