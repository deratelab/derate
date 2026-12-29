import { ElectricalCalculationError } from './calculation-error'
/**
 * 通用分压 / 限流 / 采样电阻计算器（复用公共 E24 / E96 标准值与封装功率档归档）。
 *
 * 保持「系统工况 / 芯片或目标参数 / 外围元件槽位」三层结构，便于与选型页双向联动。
 */
import { assertNumbers, positive } from '@/shared/numbers'
import {
  E_SERIES_TABLES,
  quantizeESeries,
  type ESeriesName,
  type ESeriesQuantization
} from './e-series'
import type { PowerTierQuantizer, QuantizedPowerTier } from './power-tier'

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
  if (!(voutTarget < vin))
    throw new ElectricalCalculationError(
      'target-output-voltage-strictly-below-input',
      '目标输出电压必须小于输入电压（0 < Vout < Vin）'
    )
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
  if (!Number.isFinite(best.err))
    throw new ElectricalCalculationError(
      'divider-resistor-pair-cannot-be-represented',
      '分压电阻配对结果不可表示'
    )
  return {
    r1: best.r1,
    r2: best.r2,
    voutActual: best.vout,
    deviationPct: ((best.vout - voutTarget) / voutTarget) * 100
  }
}

export function validateDividerConditions(conditions: DividerConditions): void {
  assertNumbers({
    输入电压: conditions.vin,
    目标输出电压: conditions.voutTarget,
    降额系数: conditions.derating
  })
  if (!(conditions.voutTarget <= conditions.vin)) {
    throw new ElectricalCalculationError(
      'target-output-voltage-cannot-exceed-input-voltage',
      '目标输出电压不得高于输入电压'
    )
  }
}

export function calculateDivider(
  conditions: DividerConditions,
  parts: DividerParts,
  quantizeResistorPowerTier: PowerTierQuantizer
): DividerResult {
  validateDividerConditions(conditions)
  assertNumbers({ 上端电阻: parts.r1, 下端电阻: parts.r2 }, ['上端电阻'])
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

export function validateCurrentLimitConditions(conditions: CurrentLimitConditions) {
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
    throw new ElectricalCalculationError(
      'load-voltage-drop-vf-must-be-below-vsupply',
      '负载压降 Vf 必须小于供电电压 Vsupply'
    )
  }
  const voltageAcrossV = positive(conditions.vSupply - conditions.vForward, '电阻压降')
  const rIdeal = positive(voltageAcrossV / conditions.iTarget, '理想限流阻值')
  const standard = quantizeESeries(rIdeal, conditions.series)
  return { voltageAcrossV, rIdeal, standard }
}

export function calculateCurrentLimit(
  conditions: CurrentLimitConditions,
  actualResistance: number | undefined,
  quantizeResistorPowerTier: PowerTierQuantizer
): CurrentLimitResult {
  const { voltageAcrossV, rIdeal, standard } = validateCurrentLimitConditions(conditions)
  const rActual =
    actualResistance !== undefined ? positive(actualResistance, '实际选用阻值') : standard.nominal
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

export function validateCurrentSenseConditions(conditions: CurrentSenseConditions) {
  assertNumbers({
    最大采样电流: conditions.iMax,
    满量程采样压降: conditions.vSenseTarget,
    降额系数: conditions.derating
  })
  const rIdeal = positive(conditions.vSenseTarget / conditions.iMax, '理想采样阻值')
  const standard = quantizeESeries(rIdeal, conditions.series)
  return { rIdeal, standard }
}

export function calculateCurrentSense(
  conditions: CurrentSenseConditions,
  actualResistance: number | undefined,
  quantizeResistorPowerTier: PowerTierQuantizer
): CurrentSenseResult {
  const { rIdeal, standard } = validateCurrentSenseConditions(conditions)
  const rActual =
    actualResistance !== undefined ? positive(actualResistance, '实际采样阻值') : standard.nominal
  const vSenseActualV = positive(conditions.iMax * rActual, '实际满量程压降')
  const voltageErrorPct =
    ((vSenseActualV - conditions.vSenseTarget) / conditions.vSenseTarget) * 100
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
