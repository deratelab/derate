import { t } from '@/composables/useLocale'
import {
  checkedGroups,
  formatCurrent,
  formatPower,
  formatResistance,
  formatVoltage,
  type CalcResultGroup
} from './common'
import {
  calculateDivider as calculateDividerWithPowerTiers,
  calculateCurrentLimit as calculateCurrentLimitWithPowerTiers,
  calculateCurrentSense as calculateCurrentSenseWithPowerTiers,
  type DividerConditions,
  type DividerParts,
  type DividerResult,
  type CurrentLimitConditions,
  type CurrentLimitResult,
  type CurrentSenseConditions,
  type CurrentSenseResult
} from '@/domain/electrical'
import { quantizeResistorPowerTier } from './e-series'
import { formatFeedbackDeviation } from './selection-display'

export {
  type ResistorNetworkMode,
  type DividerSeries,
  type DividerConditions,
  type DividerParts,
  type DividerResult,
  type CurrentLimitConditions,
  type CurrentLimitResult,
  type CurrentSenseConditions,
  type CurrentSenseResult,
  pairDividerResistor
} from '@/domain/electrical'

export function calculateDivider(
  conditions: DividerConditions,
  parts: DividerParts
): DividerResult {
  return calculateDividerWithPowerTiers(conditions, parts, quantizeResistorPowerTier)
}

export function calculateCurrentLimit(
  conditions: CurrentLimitConditions,
  actualResistance?: number
): CurrentLimitResult {
  return calculateCurrentLimitWithPowerTiers(
    conditions,
    actualResistance,
    quantizeResistorPowerTier
  )
}

export function calculateCurrentSense(
  conditions: CurrentSenseConditions,
  actualResistance?: number
): CurrentSenseResult {
  return calculateCurrentSenseWithPowerTiers(
    conditions,
    actualResistance,
    quantizeResistorPowerTier
  )
}

export function formatDividerResult(r: DividerResult): CalcResultGroup[] {
  const groups: CalcResultGroup[] = [
    {
      title: t('calculator.voltage-divider-results'),
      items: [
        {
          label: t('calculator.actual-output-voltage'),
          value: formatVoltage(r.voutActual),
          unit: ''
        },
        {
          label: t('calculator.deviation-from-target'),
          numericPolicy: 'display-only',
          value: formatFeedbackDeviation(r.deviationPct),
          unit: ''
        },
        {
          label: t('calculator.divider-quiescent-current'),
          value: formatCurrent(r.dividerCurrentA),
          unit: ''
        },
        {
          label: t('calculator.total-network-dissipation'),
          value: formatPower(r.totalPowerW),
          unit: ''
        }
      ]
    },
    {
      title: t('calculator.resistor-power-and-voltage-reference'),
      displayRole: 'slot-evidence',
      items: [
        {
          label: t('calculator.upper-resistor-r1'),
          numericPolicy: 'nonnegative',
          value: formatResistance(r.r1),
          unit: '',
          description:
            t('calculator.resistor-terminal-voltage-power', {
              voltage: String(formatVoltage(r.r1VoltageV)),
              power: String(formatPower(r.r1PowerW))
            }) +
            (r.r1PowerTier
              ? t('calculator.resistor-recommended-tier-suffix', {
                  tier: String(r.r1PowerTier.standardPower)
                })
              : t('calculator.resistor-above-smd-tier'))
        },
        {
          label: t('calculator.lower-resistor-r2'),
          value: formatResistance(r.r2),
          unit: '',
          description:
            t('calculator.resistor-terminal-voltage-power', {
              voltage: String(formatVoltage(r.r2VoltageV)),
              power: String(formatPower(r.r2PowerW))
            }) +
            (r.r2PowerTier
              ? t('calculator.resistor-recommended-tier-suffix', {
                  tier: String(r.r2PowerTier.standardPower)
                })
              : t('calculator.resistor-above-smd-tier'))
        }
      ]
    }
  ]
  return checkedGroups(groups)
}

export function formatCurrentLimitResult(r: CurrentLimitResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: t('calculator.current-limiting-resistor-results'),
      items: [
        {
          label: t('calculator.theoretical-resistance'),
          value: formatResistance(r.rIdeal),
          unit: ''
        },
        {
          label: t('calculator.recommended-standard-value', { series: String(r.standard.series) }),
          highlight: true,
          value: formatResistance(r.standard.nominal),
          unit: '',
          description: t('calculator.standard-value-deviation', {
            error: String(formatFeedbackDeviation(r.standard.errorPct))
          })
        },
        {
          label: t('calculator.actual-current-label'),
          value: formatCurrent(r.iActualA),
          unit: '',
          description: t('calculator.resistor-relative-target', {
            error: String(formatFeedbackDeviation(r.currentErrorPct))
          })
        },
        {
          label: t('calculator.resistor-dissipation'),
          displayRole: 'slot-dissipation',
          value: formatPower(r.powerW),
          unit: '',
          description: r.powerTier
            ? t('calculator.resistor-terminal-voltage-derating', {
                voltage: String(formatVoltage(r.voltageAcrossV)),
                tier: String(r.powerTier.standardPower)
              })
            : t('calculator.resistor-voltage-above-smd', {
                voltage: String(formatVoltage(r.voltageAcrossV))
              })
        }
      ]
    }
  ])
}

export function formatCurrentSenseResult(r: CurrentSenseResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: t('calculator.current-sense-resistor-results'),
      items: [
        {
          label: t('calculator.theoretical-resistance'),
          value: formatResistance(r.rIdeal),
          unit: ''
        },
        {
          label: t('calculator.recommended-standard-value', { series: String(r.standard.series) }),
          highlight: true,
          value: formatResistance(r.standard.nominal),
          unit: '',
          description: t('calculator.standard-value-deviation', {
            error: String(formatFeedbackDeviation(r.standard.errorPct))
          })
        },
        {
          label: t('calculator.full-scale-sense-voltage'),
          value: `${(r.vSenseActualV * 1000).toFixed(2)} mV`,
          unit: '',
          description: t('calculator.resistor-relative-target', {
            error: String(formatFeedbackDeviation(r.voltageErrorPct))
          })
        },
        {
          label: t('calculator.full-load-dissipation'),
          displayRole: 'slot-dissipation',
          value: formatPower(r.powerW),
          unit: '',
          description: r.powerTier
            ? t('calculator.resistor-derating-tier', { tier: String(r.powerTier.standardPower) })
            : t('calculator.resistor-check-high-power-sense')
        }
      ]
    }
  ])
}

/** 将完整计算结果分组序列化为可复制的工程摘要文本（保留所有电阻功耗、跨压与降额建议）。 */
export function formatResistorNetworkCopyText(groups: readonly CalcResultGroup[]): string {
  return groups
    .map((group) => {
      const lines = group.items.map((item) => {
        const value = `${item.value}${item.unit ? ' ' + item.unit : ''}`
        return item.description
          ? `${item.label}：${value}（${item.description}）`
          : `${item.label}：${value}`
      })
      return [`【${group.title}】`, ...lines].join('\n')
    })
    .join('\n\n')
}
