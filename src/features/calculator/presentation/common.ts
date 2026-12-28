import { t } from '@/composables/useLocale'
/**
 * 电路计算器公共模块
 *
 * 单位转换、格式化、共用类型定义
 */

// ═══════════════════════════════════════════════
// 类型定义
// ═══════════════════════════════════════════════

/** 计算结果项 */
export interface CalcResult {
  label: string
  value: string | number
  unit: string
  description?: string
  highlight?: boolean
  /** Semantic display validation; independent of translated labels. */
  numericPolicy?: 'nonnegative' | 'display-only'
  displayRole?: 'slot-dissipation'
}

/** 计算结果分组 */
export interface CalcResultGroup {
  displayRole?: 'slot-evidence'
  title: string
  items: CalcResult[]
}

// ═══════════════════════════════════════════════
// 单位转换
// ═══════════════════════════════════════════════

export { parseValue } from '@/shared/units'

/** 将基准值格式化为最优单位 */
export function formatValue(value: number, baseUnit: string, precision = 3): string {
  if (value === 0) return `0 ${baseUnit}`

  const absValue = Math.abs(value)

  let prefix = ''
  let displayValue = value

  if (absValue >= 1e6) {
    prefix = 'M'
    displayValue = value / 1e6
  } else if (absValue >= 1e3) {
    prefix = 'k'
    displayValue = value / 1e3
  } else if (absValue >= 1) {
    /* no prefix */
  } else if (absValue >= 1e-3) {
    prefix = 'm'
    displayValue = value * 1e3
  } else if (absValue >= 1e-6) {
    prefix = 'u'
    displayValue = value * 1e6
  } else if (absValue >= 1e-9) {
    prefix = 'n'
    displayValue = value * 1e9
  } else {
    prefix = 'p'
    displayValue = value * 1e12
  }

  return `${displayValue.toFixed(precision)} ${prefix}${baseUnit}`
}

/** 格式化频率 */
export function formatFreq(hz: number): string {
  if (hz >= 1e6 && hz % 1e6 === 0) return `${hz / 1e6} MHz`
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(2)} MHz`
  if (hz >= 1e3 && hz % 1e3 === 0) return `${hz / 1e3} kHz`
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(2)} kHz`
  return `${hz.toFixed(1)} Hz`
}

/** 格式化百分比 */
export function formatPercent(value: number, precision = 1): string {
  return `${(value * 100).toFixed(precision)}%`
}

/** 格式化电压 */
export function formatVoltage(v: number): string {
  return `${v.toFixed(3)} V`
}

/** 格式化电流（按量级自动切换 A / mA / µA / nA / pA，兼容既有 ≥1 mA 与零值格式） */
export function formatCurrent(a: number): string {
  if (a === 0) return '0.0 mA'
  const abs = Math.abs(a)
  if (abs >= 1) return `${a.toFixed(3)} A`
  if (abs >= 1e-3) return `${(a * 1e3).toFixed(1)} mA`
  if (abs >= 1e-6) return `${(a * 1e6).toFixed(2)} µA`
  if (abs >= 1e-9) return `${(a * 1e9).toFixed(2)} nA`
  return `${(a * 1e12).toFixed(2)} pA`
}

/** 格式化功率（按量级自动切换 W / mW / µW / nW / pW，兼容既有 ≥1 mW 与零值格式） */
export function formatPower(w: number): string {
  if (w === 0) return '0.0 mW'
  const abs = Math.abs(w)
  if (abs >= 1) return `${w.toFixed(3)} W`
  if (abs >= 1e-3) return `${(w * 1e3).toFixed(1)} mW`
  if (abs >= 1e-6) return `${(w * 1e6).toFixed(2)} µW`
  if (abs >= 1e-9) return `${(w * 1e9).toFixed(2)} nW`
  return `${(w * 1e12).toFixed(2)} pW`
}

/** 格式化电阻 */
export function formatResistance(r: number): string {
  return formatValue(r, 'Ω', 2)
}

/** 格式化电容 */
export function formatCapacitance(c: number): string {
  return formatValue(c, 'F', 2)
}

/** 格式化电感 */
export function formatInductance(l: number): string {
  return formatValue(l, 'H', 2)
}

export { assertNumbers, positive } from '@/shared/numbers'

/** 显示与复制共用同一组字符串；拒绝正值格式化归零及显示派生溢出。 */
export function checkedGroups(groups: CalcResultGroup[]): CalcResultGroup[] {
  for (const group of groups)
    for (const item of group.items) {
      if (item.numericPolicy === 'display-only') continue
      const value = Number.parseFloat(String(item.value))
      if (
        !Number.isFinite(value) ||
        (item.numericPolicy === 'nonnegative' ? value < 0 : value <= 0)
      ) {
        throw new Error(t('calculator.result-display-not-representable', { label: item.label }))
      }
    }
  return groups
}
