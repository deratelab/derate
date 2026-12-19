/**
 * LDO 功耗、热耗散与外围元件计算器（三层输入分层：系统工况 / 芯片参数 / 外围元件槽位）。
 *
 * 原生支持「固定输出 / 可调输出（FB）」双模式，为后期直接导入真实 LDO 芯片参数预留平滑扩展。
 */
import {
  assertNumbers,
  checkedGroups,
  formatCapacitance,
  formatCurrent,
  formatPercent,
  formatPower,
  formatResistance,
  formatVoltage,
  positive,
  type CalcResultGroup
} from './common'
import {
  quantizeResistorPowerTier,
  recommendCapacitorVoltageV,
  type QuantizedPowerTier
} from './e-series'
import { calculateFeedback, type FeedbackResult } from './feedback'
import { formatFeedbackDeviation } from './selection-display'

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
  const { conditions, chip, parts } = input
  if (chip.mode !== 'fixed' && chip.mode !== 'adjustable') {
    throw new Error('未知 LDO 输出模式')
  }
  assertNumbers(
    {
      输入电压: conditions.vin,
      目标输出电压: conditions.vout,
      外部负载电流: conditions.iout,
      压差: chip.vdropout,
      静态电流: chip.iq,
      热阻: chip.rThetaJa,
      输入电容: parts.cin,
      输出电容: parts.cout
    },
    ['外部负载电流', '压差', '静态电流']
  )
  if (!Number.isFinite(conditions.ta) || !Number.isFinite(chip.tjMax)) {
    throw new Error('环境温度与最大结温必须为有限数值')
  }
  if (!(chip.tjMax > conditions.ta)) {
    throw new Error('最大允许结温 Tj(max) 必须高于环境温度 Ta')
  }
  if (!(conditions.vout < conditions.vin)) {
    throw new Error('目标输出电压必须低于输入电压（0 < Vout < Vin）')
  }
  if (parts.cinVoltageV !== null) positive(parts.cinVoltageV, '输入电容耐压')
  if (parts.coutVoltageV !== null) positive(parts.coutVoltageV, '输出电容耐压')

  let feedback: FeedbackResult | null = null
  let effectiveVout = conditions.vout
  let totalLoadCurrentA = conditions.iout
  let rtPowerTier: QuantizedPowerTier | null = null
  let rbPowerTier: QuantizedPowerTier | null = null

  if (chip.mode === 'adjustable') {
    positive(chip.vfb, '反馈基准电压 Vfb')
    if (!(chip.vfb <= conditions.vout)) {
      throw new Error('反馈基准电压 Vfb 不得大于目标输出电压')
    }
    assertNumbers({ 上端电阻: parts.rt, 下端电阻: parts.rb }, ['上端电阻'])
    feedback = calculateFeedback(conditions.vout, chip.vfb, parts.rt, parts.rb, conditions.iout)
    effectiveVout = feedback.voltage
    totalLoadCurrentA = feedback.totalCurrent
    if (!(effectiveVout < conditions.vin)) {
      throw new Error('可调回算输出电压必须低于输入电压 Vin')
    }
    rtPowerTier = quantizeResistorPowerTier(feedback.topPower, 2)
    rbPowerTier = quantizeResistorPowerTier(feedback.bottomPower, 2)
  }

  const headroomV = positive(conditions.vin - effectiveVout, '输入输出压差')
  const dropoutMarginV = headroomV - chip.vdropout
  const dropoutOk = dropoutMarginV >= -1e-12

  const passPowerW = headroomV * totalLoadCurrentA
  const quiescentPowerW = conditions.vin * chip.iq
  const totalPowerW = passPowerW + quiescentPowerW
  const inputCurrentA = totalLoadCurrentA + chip.iq
  const efficiency =
    conditions.iout > 0 && inputCurrentA > 0
      ? (effectiveVout * conditions.iout) / (conditions.vin * inputCurrentA)
      : 0

  const tempRiseC = totalPowerW * chip.rThetaJa
  const tjEstimatedC = conditions.ta + tempRiseC
  const tjMarginC = chip.tjMax - tjEstimatedC
  const maxAllowablePowerW = (chip.tjMax - conditions.ta) / chip.rThetaJa
  const thermalStatus: LdoThermalStatus =
    tjEstimatedC > chip.tjMax ? 'over-limit' : tjMarginC < 20 ? 'warning' : 'safe'

  assertNumbers(
    {
      effectiveVout,
      headroomV,
      totalLoadCurrentA,
      inputCurrentA,
      passPowerW,
      quiescentPowerW,
      totalPowerW,
      efficiency,
      tempRiseC,
      maxAllowablePowerW
    },
    ['totalLoadCurrentA', 'inputCurrentA', 'passPowerW', 'quiescentPowerW', 'totalPowerW', 'efficiency', 'tempRiseC']
  )
  if (!Number.isFinite(tjEstimatedC) || !Number.isFinite(tjMarginC)) {
    throw new Error('结温估算结果不可表示')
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

export function formatLdoResult(r: LdoResult, input: LdoInput): CalcResultGroup[] {
  const zeroLabels = ['压差功耗', '静态功耗', '总功耗', '温升 ΔT', '估算效率']
  const groups: CalcResultGroup[] = [
    {
      title: '压差与热耗散校核',
      items: [
        {
          label: '总功耗 Pd',
          value: formatPower(r.totalPowerW),
          unit: '',
          description: `允许最大功耗 ${formatPower(r.maxAllowablePowerW)}（基于 RθJA=${input.chip.rThetaJa} °C/W）`
        },
        {
          label: '估算结温 Tj',
          value: `${r.tjEstimatedC.toFixed(1)} °C`,
          unit: '',
          description:
            r.thermalStatus === 'over-limit'
              ? `超出 Tj(max) ${input.chip.tjMax} °C`
              : r.thermalStatus === 'warning'
                ? `余量仅 ${r.tjMarginC.toFixed(1)} °C（建议 ≥ 20 °C）`
                : `余量 ${r.tjMarginC.toFixed(1)} °C`
        },
        { label: '压差功耗', value: formatPower(r.passPowerW), unit: '' },
        { label: '静态功耗', value: formatPower(r.quiescentPowerW), unit: '' },
        { label: '温升 ΔT', value: `${r.tempRiseC.toFixed(1)} °C`, unit: '' },
        {
          label: '可用压差 Vin−Vout',
          value: formatVoltage(r.headroomV),
          unit: '',
          description: r.dropoutOk
            ? `高于 Vdropout 裕量 ${formatVoltage(Math.max(0, r.dropoutMarginV))}`
            : `低于 Vdropout（缺口 ${formatVoltage(Math.abs(r.dropoutMarginV))}）`
        },
        { label: '输入总电流', value: formatCurrent(r.inputCurrentA), unit: '' },
        { label: '估算效率', value: formatPercent(r.efficiency), unit: '' }
      ]
    },
    {
      title: '外围去耦电容参考',
      items: [
        {
          label: '输入电容 Cin',
          value: formatCapacitance(input.parts.cin),
          unit: '',
          description: r.cinRecommendedVoltageV
            ? `建议额定耐压 ≥ ${r.cinRecommendedVoltageV}V（1.5× Vin 裕量参考）`
            : '请按高压输入核对耐压'
        },
        {
          label: '输出电容 Cout',
          value: formatCapacitance(input.parts.cout),
          unit: '',
          description: r.coutRecommendedVoltageV
            ? `建议额定耐压 ≥ ${r.coutRecommendedVoltageV}V（1.5× Vout 裕量参考）`
            : '请按高压输出核对耐压'
        }
      ]
    }
  ]

  if (r.feedback) {
    groups.push({
      title: '可调输出反馈网络（E96 标称模型）',
      items: [
        { label: '回算输出电压', value: formatVoltage(r.feedback.voltage), unit: '' },
        { label: '相对目标偏差', value: formatFeedbackDeviation(r.feedback.deviation), unit: '' },
        {
          label: '上端电阻 Rt',
          value: formatResistance(r.feedback.rt),
          unit: '',
          description: r.rtPowerTier
            ? `功耗 ${formatPower(r.feedback.topPower)}，2× 降额建议 ${r.rtPowerTier.standardPower}`
            : `功耗 ${formatPower(r.feedback.topPower)}`
        },
        {
          label: '下端电阻 Rb',
          value: formatResistance(r.feedback.rb),
          unit: '',
          description: r.rbPowerTier
            ? `功耗 ${formatPower(r.feedback.bottomPower)}，2× 降额建议 ${r.rbPowerTier.standardPower}`
            : `功耗 ${formatPower(r.feedback.bottomPower)}`
        }
      ]
    })
  }

  const checked = checkedGroups(
    groups.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => item.label !== '相对目标偏差' && item.label !== '估算结温 Tj'
      )
    })),
    [...zeroLabels, '总功耗 Pd', '上端电阻 Rt']
  )
  void checked
  return groups
}
