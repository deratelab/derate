/** 完整有限十进制/科学记数（不区分大小写 e 指数） */
const COMPLETE_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
/** 可能成为合法数字的未完成前缀（允许空、正负号、`.`、`1e`、`1e-` 等） */
const PARTIAL_NUMBER_RE = /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d*)?|\.)?$/

type NumericState = 'complete' | 'partial' | 'invalid'

/**
 * 判定编辑原文状态（不回写）。
 * - complete：完整有限数，可提交；非零字面量双精度下溢为 0 视为不可表示 → invalid；
 * - partial：语法上仍可能成为数字的未完成前缀（`1e`、`.`、`-` 等），不标红但不提交；
 * - invalid：空值或含永不构成数字的字符（`abc`、`1e3x`、`10k`、内部空白等）。
 */
export function classifyNumber(text: string): NumericState {
  const t = text.trim()
  if (t === '') return 'invalid'
  if (COMPLETE_NUMBER_RE.test(t)) {
    const n = Number(t)
    if (!Number.isFinite(n)) return 'invalid'
    // 非零字面量下溢为 0（如 1e-400）按不可表示拒绝，不引入精度库
    if (n === 0 && /[1-9]/.test(t.split(/[eE]/)[0])) return 'invalid'
    return 'complete'
  }
  if (PARTIAL_NUMBER_RE.test(t) && !/^[eE]/.test(t)) return 'partial'
  return 'invalid'
}

/** Finite SI product, without silently erasing a nonzero value by underflow. */
export function finiteScaledNumber(value: number, scale: number): number | null {
  const scaled = value * scale
  return Number.isFinite(scaled) && (value === 0 || scaled !== 0) ? scaled : null
}

/** Convert complete numeric input between units without losing a finite SI quantity. */
export function convertFiniteUnit(
  value: number,
  oldScale: number,
  newScale: number
): number | null {
  const si = finiteScaledNumber(value, oldScale)
  if (si === null) return null
  const next = si / newScale
  return Number.isFinite(next) && (value === 0 || next !== 0) ? next : null
}
