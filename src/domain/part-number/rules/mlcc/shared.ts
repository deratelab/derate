/**
 * MLCC 料号规则共享编码映射（供 rules/mlcc/* 使用，避免四家厂商重复定义）
 *
 * 编码映射表：厂商 MLCC 料号编码段 → 展示值（耐压码 / 介质码 / 尺寸码）。
 */
import { formatCapacitance } from '@/shared/units/component-units'

/** 耐压编码 → 展示值（EIA 电压码，Murata/TDK 通用） */
export const MLCC_VOLT: Record<string, string> = {
  '0J': '6.3V',
  '1A': '10V',
  '1C': '16V',
  '1E': '25V',
  '1H': '50V',
  '1J': '63V',
  '2A': '100V',
  '2E': '250V',
  '2H': '500V',
  '3A': '1kV'
}

/** 介质编码 → 展示值（Murata 短码） */
export const MLCC_DIEL: Record<string, string> = {
  C0G: 'C0G(NP0)',
  '5C': 'C0G(NP0)',
  R6: 'X5R',
  R7: 'X7R',
  F5: 'Y5V',
  E5: 'Z5U'
}

/** 精度编码 → 展示值 */
export const MLCC_TOL: Record<string, string> = {
  B: '±0.1pF',
  C: '±0.25pF',
  D: '±0.5pF',
  F: '±1%',
  G: '±2%',
  J: '±5%',
  K: '±10%',
  M: '±20%',
  Z: '+80/-20%'
}

/**
 * 容值编码 → 可读字符串
 * - 三位编码：104 = 10×10⁴ pF = 100nF；105 = 1μF；101 = 100pF
 * - R 表示小数点：4R7 = 4.7pF；R22 = 0.22pF
 */
export function parseCapacitanceCode(code: string): string {
  if (!code) return ''
  const c = code.toUpperCase().trim()

  if (c.includes('R')) {
    const val = parseFloat(c.replace('R', '.'))
    if (!Number.isNaN(val)) return formatCapacitance(val * 1e-12)
    return code
  }

  if (/^\d{3}$/.test(c)) {
    const mantissa = parseInt(c.slice(0, 2))
    const exponent = parseInt(c.slice(2))
    const pF = mantissa * Math.pow(10, exponent)
    return formatCapacitance(pF * 1e-12)
  }

  return code
}
