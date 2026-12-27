import { t } from '@/composables/useLocale'
import {
  checkedGroups,
  formatCapacitance,
  formatCurrent,
  formatPercent,
  formatPower,
  formatResistance,
  formatVoltage,
  type CalcResultGroup
} from './common'
import {
  calculateLdo as calculateLdoWithPowerTiers,
  type LdoInput,
  type LdoResult
} from '@/domain/electrical'
import { quantizeResistorPowerTier } from './e-series'
import { formatFeedbackDeviation } from './selection-display'

export {
  type LdoOutputMode,
  type LdoSystemConditions,
  type LdoChipParams,
  type LdoExternalParts,
  type LdoInput,
  type LdoThermalStatus,
  type LdoResult
} from '@/domain/electrical'

/** 常见可调 LDO 反馈基准电压 Vfb 快捷档（V） */
export const LDO_VFB_PRESETS_V: readonly number[] = [0.6, 0.8, 1.2, 1.25]

export function defaultLdoInput(): LdoInput {
  return {
    conditions: {
      vin: 5,
      vout: 3.3,
      iout: 0.3,
      ta: 25
    },
    chip: {
      mode: 'adjustable',
      vdropout: 0.3,
      iq: 50e-6,
      rThetaJa: 65,
      tjMax: 125,
      vfb: 0.8
    },
    parts: {
      cin: 1e-6,
      cout: 10e-6,
      cinVoltageV: null,
      coutVoltageV: null,
      rt: 31.6e3,
      rb: 10e3
    }
  }
}

export function calculateLdo(input: LdoInput): LdoResult {
  return calculateLdoWithPowerTiers(input, quantizeResistorPowerTier)
}

export function formatLdoResult(r: LdoResult, input: LdoInput): CalcResultGroup[] {
  const groups: CalcResultGroup[] = [
    {
      title: t('calculator.dropout-and-thermal-checks'),
      items: [
        {
          label: t('calculator.total-dissipation-pd'),
          numericPolicy: 'nonnegative',
          value: formatPower(r.totalPowerW),
          unit: '',
          description: t('calculator.ldo-maximum-power', {
            power: String(formatPower(r.maxAllowablePowerW)),
            thermal: String(input.chip.rThetaJa)
          })
        },
        {
          label: t('calculator.estimated-junction-temperature-tj'),
          numericPolicy: 'display-only',
          value: `${r.tjEstimatedC.toFixed(1)} °C`,
          unit: '',
          description:
            r.thermalStatus === 'over-limit'
              ? t('calculator.ldo-over-temperature', { limit: String(input.chip.tjMax) })
              : r.thermalStatus === 'warning'
                ? t('calculator.ldo-low-temperature-margin', {
                    margin: String(r.tjMarginC.toFixed(1))
                  })
                : t('calculator.ldo-temperature-margin', { margin: String(r.tjMarginC.toFixed(1)) })
        },
        {
          label: t('calculator.dropout-dissipation'),
          numericPolicy: 'nonnegative',
          value: formatPower(r.passPowerW),
          unit: ''
        },
        {
          label: t('calculator.quiescent-dissipation'),
          numericPolicy: 'nonnegative',
          value: formatPower(r.quiescentPowerW),
          unit: ''
        },
        {
          label: t('calculator.temperature-rise-t'),
          numericPolicy: 'nonnegative',
          value: `${r.tempRiseC.toFixed(1)} °C`,
          unit: ''
        },
        {
          label: t('calculator.available-headroom-vin-vout'),
          value: formatVoltage(r.headroomV),
          unit: '',
          description: r.dropoutOk
            ? t('calculator.ldo-headroom-margin', {
                margin: String(formatVoltage(Math.max(0, r.dropoutMarginV)))
              })
            : t('calculator.ldo-headroom-deficit', {
                deficit: String(formatVoltage(Math.abs(r.dropoutMarginV)))
              })
        },
        {
          label: t('calculator.total-input-current'),
          value: formatCurrent(r.inputCurrentA),
          unit: ''
        },
        {
          label: t('calculator.estimated-efficiency'),
          numericPolicy: 'nonnegative',
          value: formatPercent(r.efficiency),
          unit: ''
        }
      ]
    },
    {
      title: t('calculator.peripheral-decoupling-capacitor-reference'),
      items: [
        {
          label: t('calculator.input-capacitor-cin'),
          value: formatCapacitance(input.parts.cin),
          unit: '',
          description: r.cinRecommendedVoltageV
            ? t('calculator.ldo-cin-voltage-reference', { value: String(r.cinRecommendedVoltageV) })
            : t('calculator.ldo-check-input-voltage')
        },
        {
          label: t('calculator.output-capacitor-cout'),
          value: formatCapacitance(input.parts.cout),
          unit: '',
          description: r.coutRecommendedVoltageV
            ? t('calculator.ldo-cout-voltage-reference', {
                value: String(r.coutRecommendedVoltageV)
              })
            : t('calculator.ldo-check-output-voltage')
        }
      ]
    }
  ]

  if (r.feedback) {
    groups.push({
      title: t('calculator.adjustable-output-feedback-network-e96-nominal-model'),
      items: [
        {
          label: t('calculator.recalculated-output-voltage'),
          value: formatVoltage(r.feedback.voltage),
          unit: ''
        },
        {
          label: t('calculator.deviation-from-target'),
          numericPolicy: 'display-only',
          value: formatFeedbackDeviation(r.feedback.deviation),
          unit: ''
        },
        {
          label: t('calculator.upper-resistor-rt'),
          numericPolicy: 'nonnegative',
          value: formatResistance(r.feedback.rt),
          unit: '',
          description: r.rtPowerTier
            ? t('calculator.feedback-power-derating', {
                power: String(formatPower(r.feedback.topPower)),
                tier: String(r.rtPowerTier.standardPower)
              })
            : t('calculator.feedback-power', { power: String(formatPower(r.feedback.topPower)) })
        },
        {
          label: t('calculator.lower-resistor-rb'),
          value: formatResistance(r.feedback.rb),
          unit: '',
          description: r.rbPowerTier
            ? t('calculator.feedback-power-derating', {
                power: String(formatPower(r.feedback.bottomPower)),
                tier: String(r.rbPowerTier.standardPower)
              })
            : t('calculator.feedback-power', { power: String(formatPower(r.feedback.bottomPower)) })
        }
      ]
    })
  }

  return checkedGroups(groups)
}
