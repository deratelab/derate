/**
 * 公共标准值序列（IEC 60063 E12 / E24 / E96）与规格表单映射辅助。
 *
 * 供反馈电阻配对、LDO、分压/限流/采样电阻及所有计算器向阻/容/感「规格匹配」联动共用。
 */
import { PACKAGE_POWER_OPTIONS } from '@/data/part-number/package-config'
import { parsePower } from '@/utils/units'
import { positive } from './common'

export type ESeriesName = 'E12' | 'E24' | 'E96'

export const E12: readonly number[] = [100, 120, 150, 180, 220, 270, 330, 390, 470, 560, 680, 820]

export const E24: readonly number[] = [
  100, 110, 120, 130, 150, 160, 180, 200, 220, 240, 270, 300,
  330, 360, 390, 430, 470, 510, 560, 620, 680, 750, 820, 910
]

// IEC E96 nominal values in one decade (Vishay, https://www.vishay.com/docs/28372/e-series.pdf).
export const E96: readonly number[] = [
  100, 102, 105, 107, 110, 113, 115, 118, 121, 124, 127, 130, 133, 137, 140, 143, 147, 150, 154,
  158, 162, 165, 169, 174, 178, 182, 187, 191, 196, 200, 205, 210, 215, 221, 226, 232, 237, 243,
  249, 255, 261, 267, 274, 280, 287, 294, 301, 309, 316, 324, 332, 340, 348, 357, 365, 374, 383,
  392, 402, 412, 422, 432, 442, 453, 464, 475, 487, 499, 511, 523, 536, 549, 562, 576, 590, 604,
  619, 634, 649, 665, 681, 698, 715, 732, 750, 768, 787, 806, 825, 845, 866, 887, 909, 931, 953, 976
]

export const E_SERIES_TABLES: Readonly<Record<ESeriesName, readonly number[]>> = {
  E12,
  E24,
  E96
}

export interface ESeriesQuantization {
  series: ESeriesName
  target: number
  nominal: number
  errorPct: number
  lower: number
  upper: number
  exact: boolean
}

/** 将正实数按指定 E 系列量化为最近标准值，并返回偏差百分比与上下相邻标准值。 */
export function quantizeESeries(value: number, series: ESeriesName = 'E24'): ESeriesQuantization {
  positive(value, '待量化标称值')
  const table = E_SERIES_TABLES[series]
  if (!table) throw new Error('未知标准值序列：' + String(series))

  const power = Math.floor(Math.log10(value))
  let best = NaN
  let bestAbsError = Infinity
  let lower = -Infinity
  let upper = Infinity

  for (const decade of [power - 1, power, power + 1]) {
    for (const step of table) {
      const candidate = Number(`${step}e${decade - 2}`)
      if (!Number.isFinite(candidate) || candidate <= 0) continue
      const absErr = Math.abs(candidate - value)
      if (absErr < bestAbsError) {
        bestAbsError = absErr
        best = candidate
      }
      if (candidate <= value && candidate > lower) lower = candidate
      if (candidate >= value && candidate < upper) upper = candidate
    }
  }

  if (!Number.isFinite(best) || best <= 0) throw new Error('标准值量化结果不可表示')
  const errorPct = ((best - value) / value) * 100
  const exact = Math.abs(errorPct) < 1e-9
  return {
    series,
    target: value,
    nominal: best,
    errorPct: exact ? 0 : errorPct,
    lower: Number.isFinite(lower) ? lower : best,
    upper: Number.isFinite(upper) ? upper : best,
    exact
  }
}

export interface QuantizedPowerTier {
  actualW: number
  derating: number
  requiredW: number
  standardPower: string
  ratedW: number
}

/**
 * 将计算功耗按降额系数向上归档到电阻规格表单封闭标准功率档（PACKAGE_POWER_OPTIONS）。
 * 超过最大标准贴片档（1W）时返回 null，绝不静默截断或生成非法下拉值。
 */
export function quantizeResistorPowerTier(
  actualW: number,
  derating = 2
): QuantizedPowerTier | null {
  if (!Number.isFinite(actualW) || actualW < 0) throw new Error('电阻功耗必须为非负有限值')
  if (!Number.isFinite(derating) || derating < 1) throw new Error('功率降额系数须为有限数且 ≥ 1')
  const requiredW = actualW * derating
  if (!Number.isFinite(requiredW)) throw new Error('降额后所需功率不可表示')
  for (const option of PACKAGE_POWER_OPTIONS) {
    const ratedW = parsePower(option)
    if (ratedW > 0 && ratedW >= requiredW) {
      return {
        actualW,
        derating,
        requiredW,
        standardPower: option,
        ratedW
      }
    }
  }
  return null
}

/** 常用 MLCC 标准耐压档位（V） */
export const STANDARD_CAPACITOR_VOLTAGES_V: readonly number[] = [
  6.3, 10, 16, 25, 35, 50, 63, 100, 250, 500, 1000
]

/** 按工作电压与裕量倍数向上推荐 MLCC 标准耐压档（超出 1000V 返回 null） */
export function recommendCapacitorVoltageV(workingVoltageV: number, marginFactor = 1.5): number | null {
  positive(workingVoltageV, '电容工作电压')
  positive(marginFactor, '电容耐压裕量系数')
  const required = workingVoltageV * marginFactor
  for (const tier of STANDARD_CAPACITOR_VOLTAGES_V) {
    if (tier >= required - 1e-9) return tier
  }
  return null
}

function cleanNumberString(value: number, sigDigits = 4): string {
  const rounded = Number(value.toPrecision(sigDigits))
  if (!Number.isFinite(rounded)) return value.toExponential(2)
  return String(rounded)
}

/** 格式化为阻/容/感「规格匹配」表单可直接解析的紧凑单位文本 */
export function formatSpecFormValue(
  siValue: number,
  kind: 'resistance' | 'capacitance' | 'inductance' | 'voltage' | 'current' | 'dcr'
): string {
  if (!Number.isFinite(siValue)) return ''
  if (kind === 'resistance') {
    if (siValue === 0) return '0Ω'
    if (siValue < 0) return ''
    if (siValue >= 1e6) return `${cleanNumberString(siValue / 1e6)}MΩ`
    if (siValue >= 1e3) return `${cleanNumberString(siValue / 1e3)}kΩ`
    if (siValue >= 1) return `${cleanNumberString(siValue)}Ω`
    return `${cleanNumberString(siValue * 1e3)}mΩ`
  }
  if (siValue <= 0) return ''
  if (kind === 'capacitance') {
    if (siValue >= 1e-6) return `${cleanNumberString(siValue * 1e6)}uF`
    if (siValue >= 1e-9) return `${cleanNumberString(siValue * 1e9)}nF`
    return `${cleanNumberString(siValue * 1e12)}pF`
  }
  if (kind === 'inductance') {
    if (siValue >= 1) return `${cleanNumberString(siValue)}H`
    if (siValue >= 1e-3) return `${cleanNumberString(siValue * 1e3)}mH`
    if (siValue >= 1e-6) return `${cleanNumberString(siValue * 1e6)}uH`
    return `${cleanNumberString(siValue * 1e9)}nH`
  }
  if (kind === 'voltage') {
    if (siValue >= 1000) return `${cleanNumberString(siValue / 1000)}kV`
    return `${cleanNumberString(siValue)}V`
  }
  if (kind === 'dcr') {
    if (siValue >= 1) return `${cleanNumberString(siValue)}Ω`
    return `${cleanNumberString(siValue * 1e3)}mΩ`
  }
  // current
  if (siValue >= 1) return `${cleanNumberString(siValue, 3)}A`
  return `${cleanNumberString(siValue * 1e3, 3)}mA`
}
