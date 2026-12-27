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
