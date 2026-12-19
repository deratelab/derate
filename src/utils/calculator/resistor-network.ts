/**
 * 通用分压 / 限流 / 采样电阻计算器（复用公共 E24 / E96 标准值与封装功率档归档）。
 *
 * 保持「系统工况 / 芯片或目标参数 / 外围元件槽位」三层结构，便于与选型页双向联动。
 */
import {
  assertNumbers,
  checkedGroups,
  formatCurrent,
  formatPower,
  formatResistance,
  formatVoltage,
  positive,
  type CalcResultGroup
} from './common'
import {
  E_SERIES_TABLES,
  quantizeESeries,
  quantizeResistorPowerTier,
  type ESeriesName,
  type ESeriesQuantization,
  type QuantizedPowerTier
} from './e-series'
import { formatFeedbackDeviation } from './selection-display'

export type ResistorNetworkMode = 'divider' | 'current-limit' | 'current-sense'
export type DividerSeries = Extract<ESeriesName, 'E24' | 'E96'>

export interface DividerConditions {
  vin: number
  voutTarget: number
  series: DividerSeries
  derating: number
}

export interface DividerParts {
  anchor: 'r1' | 'r2'
  r1: number
  r2: number
}

export interface DividerResult {
  r1: number
  r2: number
  voutActual: number
  deviationPct: number
  dividerCurrentA: number
  r1VoltageV: number
  r2VoltageV: number
  r1PowerW: number
  r2PowerW: number
  totalPowerW: number
  r1PowerTier: QuantizedPowerTier | null
  r2PowerTier: QuantizedPowerTier | null
  suggestedTolerance: string
}

/** 按指定 E24 / E96 系列为分压网络选配伴随电阻 */
export function pairDividerResistor(
  vin: number,
  voutTarget: number,
  anchor: 'r1' | 'r2',
  anchorValue: number,
  series: DividerSeries
): { r1: number; r2: number; voutActual: number; deviationPct: number } {
  assertNumbers({ 输入电压: vin, 目标分压: voutTarget, 固定阻值: anchorValue })
  if (!(voutTarget < vin)) throw new Error('目标输出电压必须小于输入电压（0 < Vout < Vin）')
  const ratio = (vin - voutTarget) / voutTarget // R1 / R2
  const ideal = anchor === 'r2' ? anchorValue * ratio : anchorValue / ratio
  positive(ideal, '理想伴随阻值')
  const table = E_SERIES_TABLES[series]
  const power = Math.floor(Math.log10(ideal))
  let best = { r1: anchorValue, r2: anchorValue, vout: NaN, err: Infinity }
  for (const decade of [power - 1, power, power + 1]) {
    for (const step of table) {
      const candidate = Number(`${step}e${decade - 2}`)
      if (!Number.isFinite(candidate) || candidate <= 0) continue
      const r1 = anchor === 'r1' ? anchorValue : candidate
      const r2 = anchor === 'r2' ? anchorValue : candidate
      const vout = (vin * r2) / (r1 + r2)
      if (!Number.isFinite(vout)) continue
      const err = Math.abs(vout - voutTarget)
      if (err < best.err) best = { r1, r2, vout, err }
    }
  }
  if (!Number.isFinite(best.err)) throw new Error('分压电阻配对结果不可表示')
  return {
    r1: best.r1,
    r2: best.r2,
    voutActual: best.vout,
    deviationPct: ((best.vout - voutTarget) / voutTarget) * 100
  }
}

export function calculateDivider(
  conditions: DividerConditions,
  parts: DividerParts
): DividerResult {
  assertNumbers(
    {
      输入电压: conditions.vin,
      目标输出电压: conditions.voutTarget,
      降额系数: conditions.derating,
      上端电阻: parts.r1,
      下端电阻: parts.r2
    },
    ['上端电阻']
  )
  if (!(conditions.voutTarget <= conditions.vin)) {
    throw new Error('目标输出电压不得高于输入电压')
  }
  const totalR = positive(parts.r1 + parts.r2, '串联总阻值')
  const dividerCurrentA = positive(conditions.vin / totalR, '分压电流')
  const r1VoltageV = dividerCurrentA * parts.r1
  const r2VoltageV = dividerCurrentA * parts.r2
  const voutActual = r2VoltageV
  const deviationPct = ((voutActual - conditions.voutTarget) / conditions.voutTarget) * 100
  const r1PowerW = dividerCurrentA * dividerCurrentA * parts.r1
  const r2PowerW = dividerCurrentA * dividerCurrentA * parts.r2
  const totalPowerW = r1PowerW + r2PowerW
  assertNumbers(
    { voutActual, dividerCurrentA, r1VoltageV, r2VoltageV, r1PowerW, r2PowerW, totalPowerW },
    ['r1VoltageV', 'r1PowerW']
  )
  return {
    r1: parts.r1,
    r2: parts.r2,
    voutActual,
    deviationPct,
    dividerCurrentA,
    r1VoltageV,
    r2VoltageV,
    r1PowerW,
    r2PowerW,
    totalPowerW,
    r1PowerTier: quantizeResistorPowerTier(r1PowerW, conditions.derating),
    r2PowerTier: quantizeResistorPowerTier(r2PowerW, conditions.derating),
    suggestedTolerance: conditions.series === 'E96' ? '±1%' : '±5%'
  }
}

export interface CurrentLimitConditions {
  vSupply: number
  vForward: number
  iTarget: number
  series: DividerSeries
  derating: number
}

export interface CurrentLimitResult {
  rIdeal: number
  standard: ESeriesQuantization
  rActual: number
  voltageAcrossV: number
  iActualA: number
  currentErrorPct: number
  powerW: number
  powerTier: QuantizedPowerTier | null
  suggestedTolerance: string
}

export function calculateCurrentLimit(
  conditions: CurrentLimitConditions,
  actualResistance?: number
): CurrentLimitResult {
  assertNumbers(
    {
      供电电压: conditions.vSupply,
      负载压降: conditions.vForward,
      目标电流: conditions.iTarget,
      降额系数: conditions.derating
    },
    ['负载压降']
  )
  if (!(conditions.vForward < conditions.vSupply)) {
    throw new Error('负载压降 Vf 必须小于供电电压 Vsupply')
  }
  const voltageAcrossV = positive(conditions.vSupply - conditions.vForward, '电阻压降')
  const rIdeal = positive(voltageAcrossV / conditions.iTarget, '理想限流阻值')
  const standard = quantizeESeries(rIdeal, conditions.series)
  const rActual = actualResistance !== undefined ? positive(actualResistance, '实际选用阻值') : standard.nominal
  const iActualA = positive(voltageAcrossV / rActual, '实际电流')
  const currentErrorPct = ((iActualA - conditions.iTarget) / conditions.iTarget) * 100
  const powerW = positive(iActualA * iActualA * rActual, '电阻功耗')
  return {
    rIdeal,
    standard,
    rActual,
    voltageAcrossV,
    iActualA,
    currentErrorPct,
    powerW,
    powerTier: quantizeResistorPowerTier(powerW, conditions.derating),
    suggestedTolerance: conditions.series === 'E96' ? '±1%' : '±5%'
  }
}

export interface CurrentSenseConditions {
  iMax: number
  vSenseTarget: number
  series: DividerSeries
  derating: number
}

export interface CurrentSenseResult {
  rIdeal: number
  standard: ESeriesQuantization
  rActual: number
  vSenseActualV: number
  voltageErrorPct: number
  powerW: number
  powerTier: QuantizedPowerTier | null
  suggestedTolerance: string
}

export function calculateCurrentSense(
  conditions: CurrentSenseConditions,
  actualResistance?: number
): CurrentSenseResult {
  assertNumbers({
    最大采样电流: conditions.iMax,
    满量程采样压降: conditions.vSenseTarget,
    降额系数: conditions.derating
  })
  const rIdeal = positive(conditions.vSenseTarget / conditions.iMax, '理想采样阻值')
  const standard = quantizeESeries(rIdeal, conditions.series)
  const rActual = actualResistance !== undefined ? positive(actualResistance, '实际采样阻值') : standard.nominal
  const vSenseActualV = positive(conditions.iMax * rActual, '实际满量程压降')
  const voltageErrorPct = ((vSenseActualV - conditions.vSenseTarget) / conditions.vSenseTarget) * 100
  const powerW = positive(conditions.iMax * conditions.iMax * rActual, '采样电阻功耗')
  return {
    rIdeal,
    standard,
    rActual,
    vSenseActualV,
    voltageErrorPct,
    powerW,
    powerTier: quantizeResistorPowerTier(powerW, conditions.derating),
    suggestedTolerance: '±1%'
  }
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
