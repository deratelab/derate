/**
 * MLCC 品类事实层：提供权威 Decimal 十进制比较与 typed facts 契约。
 *
 * 边界：
 * - Decimal 一律保留协议原字符串；比较用十进制定点，不经浮点往返；
 * - 缺失 = unknown，不补 0、不借 typ 顶替 nominal、不按 PN 推断；
 * - 客户端无法在给定条件下证明的（频率/电压/直流偏置/温度参考）→ unsupported，
 *   由 MLCC 品类语义判定降级为 unknown，而不是当作满足。
 */

/** 十进制字符串比较（仅接受协议已校验的固定小数形式） */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const split = (raw: string): { neg: boolean; int: string; frac: string } => {
    const neg = raw.startsWith('-')
    const body = neg ? raw.slice(1) : raw
    const [rawInt, rawFrac = ''] = body.split('.')
    const int = rawInt.replace(/^0+(?=\d)/, '')
    const frac = rawFrac.replace(/0+$/, '')
    return { neg, int, frac }
  }
  const normalizeZero = (v: { neg: boolean; int: string; frac: string }) => {
    const zero = /^0*$/.test(v.int) && /^0*$/.test(v.frac)
    return { ...v, neg: v.neg && !zero }
  }
  const x = normalizeZero(split(a))
  const y = normalizeZero(split(b))
  if (x.neg !== y.neg) return x.neg ? -1 : 1
  const magnitude =
    x.int.length !== y.int.length
      ? x.int.length < y.int.length
        ? -1
        : 1
      : x.int !== y.int
        ? x.int < y.int
          ? -1
          : 1
        : x.frac === y.frac
          ? 0
          : x.frac < y.frac
            ? -1
            : 1
  return x.neg ? (magnitude === 0 ? 0 : magnitude === 1 ? -1 : 1) : magnitude
}

/** number → 十进制字符串（展开指数；用于把请求数值与权威 Decimal 对齐） */
export function decimalFromNumber(value: number): string | null {
  if (!Number.isFinite(value)) return null
  const text = String(value)
  const match = text.match(/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i)
  if (!match) return null
  const sign = match[1]
  const int = match[2]
  const frac = match[3] ?? ''
  const exp = Number(match[4] ?? 0)
  let digits = int + frac
  let point = int.length + exp
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits
    point = 1
  } else if (point > digits.length) {
    digits = digits + '0'.repeat(point - digits.length)
  }
  const nextInt = digits.slice(0, point).replace(/^0+(?=\d)/, '')
  const nextFrac = digits.slice(point).replace(/0+$/, '')
  const out = nextFrac ? nextInt + '.' + nextFrac : nextInt
  return (sign && !/^0*(\.0*)?$/.test(out) ? '-' : '') + out
}

export interface MlccTemperatureFact {
  readonly reference: 'ambient' | 'junction' | 'body'
  readonly minC?: string
  readonly maxC?: string
}

export interface MlccCatalogFacts {
  /** 容值（F，权威 Decimal 字符串）；null = unknown */
  readonly capacitanceF: string | null
  /** 允差（%，Decimal 字符串）；null = unknown */
  readonly tolerancePercent: string | null
  /** 额定电压（V，Decimal 字符串）；null = unknown */
  readonly ratedVoltageV: string | null
  readonly dielectric: { readonly code: string; readonly standard: string } | null
  readonly package: {
    readonly code: string | null
    readonly name: string | null
    readonly standard: string | null
  } | null
  readonly operatingTemperature: MlccTemperatureFact | null
  /** 客户端无法在给定条件下证明的语义（非空即整体 unknown） */
  readonly unsupported: readonly string[]
}
