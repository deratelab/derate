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
      title: '分压网络结果',
      items: [
        { label: '实际输出电压', value: formatVoltage(r.voutActual), unit: '' },
        { label: '相对目标偏差', value: formatFeedbackDeviation(r.deviationPct), unit: '' },
        { label: '分压静态电流', value: formatCurrent(r.dividerCurrentA), unit: '' },
        { label: '网络总功耗', value: formatPower(r.totalPowerW), unit: '' }
      ]
    },
    {
      title: '电阻功耗与耐压参考',
      items: [
        {
          label: '上端电阻 R1',
          value: formatResistance(r.r1),
          unit: '',
          description: `跨压 ${formatVoltage(r.r1VoltageV)} · 功耗 ${formatPower(r.r1PowerW)}${r.r1PowerTier ? ` · 建议 ${r.r1PowerTier.standardPower}` : ' · 超出贴片 1W 档'}`
        },
        {
          label: '下端电阻 R2',
          value: formatResistance(r.r2),
          unit: '',
          description: `跨压 ${formatVoltage(r.r2VoltageV)} · 功耗 ${formatPower(r.r2PowerW)}${r.r2PowerTier ? ` · 建议 ${r.r2PowerTier.standardPower}` : ' · 超出贴片 1W 档'}`
        }
      ]
    }
  ]
  checkedGroups(
    groups.map((group) => ({
      ...group,
      items: group.items.filter((item) => item.label !== '相对目标偏差')
    })),
    ['上端电阻 R1']
  )
  return groups
}

export function formatCurrentLimitResult(r: CurrentLimitResult): CalcResultGroup[] {
  return checkedGroups(
    [
      {
        title: '限流电阻结果',
        items: [
          { label: '理论阻值', value: formatResistance(r.rIdeal), unit: '' },
          {
            label: `推荐 ${r.standard.series} 标准值`,
            highlight: true,
            value: formatResistance(r.standard.nominal),
            unit: '',
            description: `偏差 ${formatFeedbackDeviation(r.standard.errorPct)}`
          },
          {
            label: '实际电流',
            value: formatCurrent(r.iActualA),
            unit: '',
            description: `相对目标 ${formatFeedbackDeviation(r.currentErrorPct)}`
          },
          {
            label: '电阻功耗',
            value: formatPower(r.powerW),
            unit: '',
            description: r.powerTier
              ? `跨压 ${formatVoltage(r.voltageAcrossV)} · 降额建议 ${r.powerTier.standardPower}`
              : `跨压 ${formatVoltage(r.voltageAcrossV)} · 超出贴片 1W 档`
          }
        ]
      }
    ],
    []
  )
}

export function formatCurrentSenseResult(r: CurrentSenseResult): CalcResultGroup[] {
  return checkedGroups(
    [
      {
        title: '电流采样电阻结果',
        items: [
          { label: '理论阻值', value: formatResistance(r.rIdeal), unit: '' },
          {
            label: `推荐 ${r.standard.series} 标准值`,
            highlight: true,
            value: formatResistance(r.standard.nominal),
            unit: '',
            description: `偏差 ${formatFeedbackDeviation(r.standard.errorPct)}`
          },
          {
            label: '满量程采样压降',
            value: `${(r.vSenseActualV * 1000).toFixed(2)} mV`,
            unit: '',
            description: `相对目标 ${formatFeedbackDeviation(r.voltageErrorPct)}`
          },
          {
            label: '满载功耗',
            value: formatPower(r.powerW),
            unit: '',
            description: r.powerTier
              ? `降额建议 ${r.powerTier.standardPower}`
              : '超出贴片 1W 档，请核对大功率采样电阻'
          }
        ]
      }
    ],
    []
  )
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
