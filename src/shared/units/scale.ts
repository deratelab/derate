/** 单位倍率 */
const SI_PREFIXES: Record<string, number> = {
  f: 1e-15,
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  '': 1,
  k: 1e3,
  M: 1e6,
  G: 1e9
}

/** 将任意单位值转换为基准值 */
export function parseValue(value: number, unit: string, baseUnit: string): number {
  const prefix = unit.replace(baseUnit, '')
  const multiplier = SI_PREFIXES[prefix]
  if (multiplier === undefined) return value
  return value * multiplier
}
