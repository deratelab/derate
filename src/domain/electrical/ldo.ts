import { ElectricalCalculationError } from './calculation-error'
/**
 * LDO 功耗、热耗散与外围元件计算器（三层输入分层：系统工况 / 芯片参数 / 外围元件槽位）。
 *
 * 原生支持「固定输出 / 可调输出（FB）」双模式，为后期直接导入真实 LDO 芯片参数预留平滑扩展。
 */
import { assertNumbers, positive } from '@/shared/numbers'
import { recommendCapacitorVoltageV } from './e-series'
import { calculateFeedback, type FeedbackResult } from './feedback'
import type { PowerTierQuantizer, QuantizedPowerTier } from './power-tier'

export type LdoOutputMode = 'fixed' | 'adjustable'

/** 第一层：系统工况 */
export interface LdoSystemConditions {
  vin: number // 输入电压 (V)
  vout: number // 目标输出电压 (V)
  iout: number // 外部负载电流 (A)
  ta: number // 环境温度 Ta (°C)
}

/** 第二层：芯片参数（面向后期真实 LDO IC 导入） */
export interface LdoChipParams {
  mode: LdoOutputMode
  vdropout: number // 压差 Vdropout (V)
  iq: number // 静态电流 Iq (A)
  rThetaJa: number // 结到环境热阻 RθJA (°C/W)
  tjMax: number // 最大允许结温 Tj(max) (°C)
  vfb: number // 可调模式反馈基准电压 Vfb (V)
}

/** 第三层：外围元件槽位 */
export interface LdoExternalParts {
  cin: number // 输入去耦电容标称值 (F)
  cout: number // 输出去耦电容标称值 (F)
  cinVoltageV: number | null // 已选输入电容耐压（选填）
  coutVoltageV: number | null // 已选输出电容耐压（选填）
  rt: number // 可调模式上端反馈电阻 (Ω)
  rb: number // 可调模式下端反馈电阻 (Ω)
}

export interface LdoInput {
  conditions: LdoSystemConditions
  chip: LdoChipParams
  parts: LdoExternalParts
}

export type LdoThermalStatus = 'safe' | 'warning' | 'over-limit'

export interface LdoResult {
  mode: LdoOutputMode
  effectiveVout: number
  headroomV: number
  dropoutOk: boolean
  dropoutMarginV: number
  totalLoadCurrentA: number
  inputCurrentA: number
  passPowerW: number
  quiescentPowerW: number
  totalPowerW: number
  efficiency: number
  tempRiseC: number
  tjEstimatedC: number
  tjMarginC: number
  maxAllowablePowerW: number
  thermalStatus: LdoThermalStatus
  cinRecommendedVoltageV: number | null
  coutRecommendedVoltageV: number | null
  cinVoltageOk: boolean | null
  coutVoltageOk: boolean | null
  feedback: FeedbackResult | null
  rtPowerTier: QuantizedPowerTier | null
  rbPowerTier: QuantizedPowerTier | null
}

export function validateLdoOperatingConditions(
  conditions: LdoSystemConditions,
  chip: LdoChipParams
) {
  if (chip.mode !== 'fixed' && chip.mode !== 'adjustable') {
    throw new ElectricalCalculationError('unknown-ldo-output-mode', '未知 LDO 输出模式')
  }
  assertNumbers(
    {
      输入电压: conditions.vin,
      目标输出电压: conditions.vout,
      外部负载电流: conditions.iout,
      压差: chip.vdropout,
      静态电流: chip.iq,
      热阻: chip.rThetaJa
    },
    ['外部负载电流', '压差', '静态电流']
  )
  if (!Number.isFinite(conditions.ta) || !Number.isFinite(chip.tjMax)) {
    throw new ElectricalCalculationError(
      'ambient-temperature-and-maximum-junction-temperature-must-be-finite',
      '环境温度与最大结温必须为有限数值'
    )
  }
  if (!(chip.tjMax > conditions.ta)) {
    throw new ElectricalCalculationError(
      'maximum-junction-temperature-tj-max-must-exceed-ambient-temperature-ta',
      '最大允许结温 Tj(max) 必须高于环境温度 Ta'
    )
  }
  if (!(conditions.vout < conditions.vin)) {
    throw new ElectricalCalculationError(
      'target-output-voltage-must-be-below-input-voltage-0-vout',
      '目标输出电压必须低于输入电压（0 < Vout < Vin）'
    )
  }
  if (chip.mode === 'adjustable') {
    positive(chip.vfb, '反馈基准电压 Vfb')
    if (!(chip.vfb <= conditions.vout)) {
      throw new ElectricalCalculationError(
        'feedback-reference-voltage-vfb-cannot-exceed-target-output-voltage',
        '反馈基准电压 Vfb 不得大于目标输出电压'
      )
    }
  }
  // These power terms are fixed by the operating point, regardless of external components.
  const quiescentPowerW = conditions.vin * chip.iq
  const maxAllowablePowerW = (chip.tjMax - conditions.ta) / chip.rThetaJa
  assertNumbers({ quiescentPowerW, maxAllowablePowerW }, ['quiescentPowerW'])
  return { quiescentPowerW, maxAllowablePowerW }
}

export function calculateLdo(
  input: LdoInput,
  quantizeResistorPowerTier: PowerTierQuantizer
): LdoResult {
  const { conditions, chip, parts } = input
  const { quiescentPowerW, maxAllowablePowerW } = validateLdoOperatingConditions(conditions, chip)
  assertNumbers({ 输入电容: parts.cin, 输出电容: parts.cout })
  if (parts.cinVoltageV !== null) positive(parts.cinVoltageV, '输入电容耐压')
  if (parts.coutVoltageV !== null) positive(parts.coutVoltageV, '输出电容耐压')

  let feedback: FeedbackResult | null = null
  let effectiveVout = conditions.vout
  let totalLoadCurrentA = conditions.iout
  let rtPowerTier: QuantizedPowerTier | null = null
  let rbPowerTier: QuantizedPowerTier | null = null

  if (chip.mode === 'adjustable') {
    assertNumbers({ 上端电阻: parts.rt, 下端电阻: parts.rb }, ['上端电阻'])
    feedback = calculateFeedback(conditions.vout, chip.vfb, parts.rt, parts.rb, conditions.iout)
    effectiveVout = feedback.voltage
    totalLoadCurrentA = feedback.totalCurrent
    if (!(effectiveVout < conditions.vin)) {
      throw new ElectricalCalculationError(
        'calculated-adjustable-output-voltage-must-be-below-vin',
        '可调回算输出电压必须低于输入电压 Vin'
      )
    }
    rtPowerTier = quantizeResistorPowerTier(feedback.topPower, 2)
    rbPowerTier = quantizeResistorPowerTier(feedback.bottomPower, 2)
  }

  const headroomV = positive(conditions.vin - effectiveVout, '输入输出压差')
  const dropoutMarginV = headroomV - chip.vdropout
  const dropoutOk = dropoutMarginV >= -1e-12

  const passPowerW = headroomV * totalLoadCurrentA
  const totalPowerW = passPowerW + quiescentPowerW
  const inputCurrentA = totalLoadCurrentA + chip.iq
  const efficiency =
    conditions.iout > 0 && inputCurrentA > 0
      ? (effectiveVout * conditions.iout) / (conditions.vin * inputCurrentA)
      : 0

  const tempRiseC = totalPowerW * chip.rThetaJa
  const tjEstimatedC = conditions.ta + tempRiseC
  const tjMarginC = chip.tjMax - tjEstimatedC
  const thermalStatus: LdoThermalStatus =
    tjEstimatedC > chip.tjMax ? 'over-limit' : tjMarginC < 20 ? 'warning' : 'safe'

  assertNumbers(
    {
      effectiveVout,
      headroomV,
      totalLoadCurrentA,
      inputCurrentA,
      passPowerW,
      totalPowerW,
      efficiency,
      tempRiseC
    },
    ['totalLoadCurrentA', 'inputCurrentA', 'passPowerW', 'totalPowerW', 'efficiency', 'tempRiseC']
  )
  if (!Number.isFinite(tjEstimatedC) || !Number.isFinite(tjMarginC)) {
    throw new ElectricalCalculationError(
      'estimated-junction-temperature-cannot-be-represented',
      '结温估算结果不可表示'
    )
  }

  const cinRecommendedVoltageV = recommendCapacitorVoltageV(conditions.vin, 1.5)
  const coutRecommendedVoltageV = recommendCapacitorVoltageV(effectiveVout, 1.5)
  const cinVoltageOk =
    parts.cinVoltageV === null ? null : parts.cinVoltageV >= conditions.vin * 1.5 - 1e-9
  const coutVoltageOk =
    parts.coutVoltageV === null ? null : parts.coutVoltageV >= effectiveVout * 1.5 - 1e-9

  return {
    mode: chip.mode,
    effectiveVout,
    headroomV,
    dropoutOk,
    dropoutMarginV,
    totalLoadCurrentA,
    inputCurrentA,
    passPowerW,
    quiescentPowerW,
    totalPowerW,
    efficiency,
    tempRiseC,
    tjEstimatedC,
    tjMarginC,
    maxAllowablePowerW,
    thermalStatus,
    cinRecommendedVoltageV,
    coutRecommendedVoltageV,
    cinVoltageOk,
    coutVoltageOk,
    feedback,
    rtPowerTier,
    rbPowerTier
  }
}
