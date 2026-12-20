export interface QuantizedPowerTier {
  actualW: number
  derating: number
  requiredW: number
  standardPower: string
  ratedW: number
}

export type PowerTierQuantizer = (actualW: number, derating: number) => QuantizedPowerTier | null

/**
 * 按调用方提供的有序额定功率档向上归档。找不到满足要求的档位时返回 null。
 */
export function selectResistorPowerTier(
  actualW: number,
  derating: number,
  ratings: Iterable<{ readonly option: string; readonly ratedW: number }>
): QuantizedPowerTier | null {
  if (!Number.isFinite(actualW) || actualW < 0) throw new Error('电阻功耗必须为非负有限值')
  if (!Number.isFinite(derating) || derating < 1) throw new Error('功率降额系数须为有限数且 ≥ 1')
  const requiredW = actualW * derating
  if (!Number.isFinite(requiredW)) throw new Error('降额后所需功率不可表示')
  for (const { option, ratedW } of ratings) {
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
