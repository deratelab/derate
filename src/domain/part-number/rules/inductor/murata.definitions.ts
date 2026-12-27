/**
 * Murata 村田电感料号规则
 *
 * 常见系列: LQH, LQW, LQM, LQP, DFE, DEM 等
 */

import type { ManufacturerRule, ParsedParam } from '../../types'

// ═══════════════════════════════════════════════════════
// LQH 系列 (绕线功率电感)
// 例: LQH32PN100MGR0 → 3225, 10μH, ±20%
// ═══════════════════════════════════════════════════════

const LQH_SIZE: Record<string, string> = {
  '2': '0805',
  '3': '1210',
  '32': '1210',
  '43': '1812',
  '5': '2020',
  '55': '2220',
  '6': '2525',
  '66': '3030'
}

const murataLqhRule: ManufacturerRule = {
  id: 'murata-lqh',
  manufacturer: 'Murata (村田)',
  category: 'inductor',
  series: 'LQH 绕线功率电感',
  patterns: [
    {
      // 电感量段支持两种编码：三位整数（100 → 10μH）与 R 记法（4R7 → 4.7μH）
      regex: /^(LQH)(\d+)([A-Z]+)(\d+(?:R\d+)?)M([A-Z0-9]*)$/i,
      parse: (m) => {
        const sizeCode = LQH_SIZE[m[2]] || `${m[2]}xx`
        const params: ParsedParam[] = [
          { name: '系列', value: `${m[1]}${m[2]}${m[3]}`, description: '绕线功率电感' },
          { name: '封装', value: sizeCode, description: 'EIA 封装尺寸' },
          { name: '电感量', value: parseInductanceCode(m[4]), description: '标称电感值' },
          { name: '精度', value: '±20%', description: 'M 档' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// LQW 系列 (绕线高频电感)
// 例: LQW15AN10NJ00D → 0402, 10nH, ±5%
// ═══════════════════════════════════════════════════════

const LQW_SIZE: Record<string, string> = { '15': '0402', '18': '0603', '2': '0805' }

function parseLqwInductance(code: string): number | null {
  const upper = code.toUpperCase()
  if (upper.includes('N')) {
    const decimal = upper.endsWith('N') ? upper.slice(0, -1) : upper.replace('N', '.')
    const value = Number(decimal)
    return Number.isFinite(value) && value > 0 ? value * 1e-9 : null
  }
  if (upper.includes('R')) {
    const decimal = upper.startsWith('R') ? `0.${upper.slice(1)}` : upper.replace('R', '.')
    const value = Number(decimal)
    return Number.isFinite(value) && value > 0 ? value * 1e-6 : null
  }
  return null
}

const murataLqwRule: ManufacturerRule = {
  id: 'murata-lqw',
  manufacturer: 'Murata (村田)',
  category: 'inductor',
  series: 'LQW 绕线高频电感',
  patterns: [
    {
      // 结构: LQW + 尺寸(15/18/2) + 系列(AN/DN等) + 感值(10N/4N7/R10/1R0) + 精度码(1位字母) + 规格与包装后缀(2~4位)
      regex: /^(LQW)(\d{1,2})([A-Z]{2,3})(\d+N\d*|\d*R\d+)([A-Z])([A-Z0-9]{2,4})$/i,
      parse: (m) => {
        const sizeCode = LQW_SIZE[m[2]] || `${m[2]}xx`
        const lVal = parseLqwInductance(m[4])
        if (lVal === null) return null
        const params: ParsedParam[] = [
          { name: '系列', value: `${m[1]}${m[2]}${m[3]}`, description: '绕线高频电感' },
          { name: '封装', value: sizeCode, description: 'EIA 封装尺寸' },
          { name: '电感量', value: formatInductance(lVal), description: '高频绕线' },
          { name: '精度', value: getTolerance(m[5]), description: '精度等级' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// Murata 通用电感数字料号
// 例: LQM18PN100MG0 → 0603, 10μH
// ═══════════════════════════════════════════════════════

const murataGeneral: ManufacturerRule = {
  id: 'murata-general-inductor',
  manufacturer: 'Murata (村田)',
  category: 'inductor',
  series: '通用料号',
  patterns: [
    {
      // 中间段限定为字母（系列/结构码），避免惰性前缀吞掉 `4R7` 之类的
      // 有效数字段而把尾随的孤立数字误当核心值（B1 静默错值根因）。
      // 电感量段与 LQH 一致支持三位整数与 R 记法。
      regex: /^(LQ[A-Z])(\d+)([A-Z]*)(\d+(?:R\d+)?)M([A-Z0-9]*)$/i,
      parse: (m) => {
        const params: ParsedParam[] = [
          { name: '系列', value: m[1] + m[2], description: 'Murata 功率电感' },
          { name: '电感量', value: parseInductanceCode(m[4]), description: '标称值' },
          { name: '精度', value: '±20%', description: 'M 档' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════════════════

function parseInductanceCode(code: string): string {
  // R 记法：R 作为小数点（4R7 → 4.7μH、R47 → 0.47μH）
  if (/R/i.test(code)) {
    const val = parseFloat(code.toUpperCase().replace('R', '.'))
    if (!isNaN(val)) return formatInductance(val * 1e-6)
    return `? ${code}`
  }
  const val = parseInt(code)
  if (isNaN(val)) return `? ${code}`
  if (val >= 100) {
    // 三位编码：前两位为有效数字，末位为 10 的幂（单位 μH），如 100 → 10μH、470 → 47μH、101 → 100μH
    const mantissa = Math.floor(val / 10)
    const exponent = val % 10
    const lVal = mantissa * Math.pow(10, exponent) // μH
    return formatInductance(lVal * 1e-6)
  }
  return `${val} μH`
}

/** 数值 → 显示（去掉无意义尾随零，但保留 R 记法产生的有效小数，如 4.7） */
function trimNumber(value: number, maxDecimals: number): string {
  return parseFloat(value.toFixed(maxDecimals)).toString()
}

function formatInductance(h: number): string {
  if (h >= 1e-3) return `${trimNumber(h * 1e3, 3)} mH`
  if (h >= 1e-6) return `${trimNumber(h * 1e6, 3)} μH`
  if (h >= 1e-9) return `${trimNumber(h * 1e9, 3)} nH`
  return `${h.toExponential(1)} H`
}

function getTolerance(code: string): string {
  const t: Record<string, string> = {
    J: '±5%',
    K: '±10%',
    M: '±20%',
    D: '±0.5%',
    F: '±1%',
    G: '±2%'
  }
  return t[code.toUpperCase()] || `码: ${code}`
}

// 注册

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([
  murataLqhRule,
  murataLqwRule,
  murataGeneral
])
