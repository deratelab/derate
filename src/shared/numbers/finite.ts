/** Stable boundary signal; preserve the diagnostic string for domain callers. */
export class FiniteNumberError extends Error {}

/** 有限双精度计算边界；不把不可表示的中间量当作正常零。 */
export function positive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new FiniteNumberError(label + '必须为正的有限值（计算结果不可表示时请调整参数）')
  return value
}

export function assertNumbers(values: object, zeroKeys: string[] = []): void {
  for (const [key, value] of Object.entries(values)) {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (zeroKeys.includes(key) ? value < 0 : value <= 0)
    ) {
      throw new FiniteNumberError('计算结果不可表示：' + key)
    }
  }
}
