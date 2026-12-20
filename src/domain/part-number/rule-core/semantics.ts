/**
 * CategorySemantics：类型化数量与单位换算；保留十进制字符串，不经浮点往返。
 * 只处理已支持品类的基础量；未知单位/条件返回 null，不猜测。
 */
export type QuantityUnit = 'ohm' | 'farad'

export interface Quantity {
  readonly value: string
  readonly unit: QuantityUnit
}

/** 十进制字符串 ×10^exponent（字符串移位，避免浮点误差）。 */
export function shiftDecimal(raw: string, exponent: number): string {
  const negative = raw.startsWith('-')
  const body = negative ? raw.slice(1) : raw
  const [intPart, rawFraction = ''] = body.split('.')
  let digits = intPart + rawFraction
  let point = intPart.length + exponent
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits
    point = 1
  } else if (point > digits.length) {
    digits = digits.padEnd(point, '0')
  }
  const nextInt = digits.slice(0, point).replace(/^0+(?=\d)/, '') || '0'
  const nextFraction = digits.slice(point).replace(/0+$/, '')
  const text = nextFraction ? nextInt + '.' + nextFraction : nextInt
  return (negative && !/^0*(\.0*)?$/.test(text) ? '-' : '') + text
}

function noExponent(text: string): boolean {
  return /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text)
}

function shiftValue(text: string, exponent: number): string | null {
  if (!noExponent(text)) return null
  return shiftDecimal(text, exponent)
}

// SI 前缀区分大小写：m = milli，M = mega，禁止 /i 让毫欧规则吞掉兆欧。
const OHM_UNITS: ReadonlyArray<[RegExp, number]> = [
  [/^(mΩ|mohm)$/, -3],
  [/^(Ω|ohm|R)$/, 0],
  [/^(kΩ|kohm|K)$/, 3],
  [/^(MΩ|Mohm|M)$/, 6]
]

const FARAD_UNITS: ReadonlyArray<[RegExp, number]> = [
  [/^(pF)$/i, -12],
  [/^(nF)$/i, -9],
  [/^(μF|uF)$/i, -6],
  [/^(mF)$/i, -3],
  [/^(F)$/i, 0]
]

function parseUnit(
  text: string,
  units: ReadonlyArray<[RegExp, number]>,
  unit: QuantityUnit
): Quantity | null {
  const match = /^\s*(-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?)\s*([A-Za-zμΩ]+)\s*$/.exec(text)
  if (!match) return null
  const [, numberText, unitText] = match
  const entry = units.find(([pattern]) => pattern.test(unitText))
  if (!entry) return null
  const value = shiftValue(numberText, entry[1])
  if (value === null) return null
  return { value, unit }
}

export function parseOhm(text: string): Quantity | null {
  return parseUnit(text, OHM_UNITS, 'ohm')
}

export function parseFarad(text: string): Quantity | null {
  return parseUnit(text, FARAD_UNITS, 'farad')
}

/** 只在展示层使用的可读格式；不回流到匹配数值。 */
export function formatQuantity(quantity: Quantity): string {
  if (quantity.unit === 'ohm') {
    const value = Number(quantity.value)
    if (value >= 1e6) return trimZero(value / 1e6) + 'MΩ'
    if (value >= 1e3) return trimZero(value / 1e3) + 'kΩ'
    return trimZero(value) + 'Ω'
  }
  const value = Number(quantity.value)
  if (value >= 1e-6) return trimZero(value * 1e6) + 'μF'
  if (value >= 1e-9) return trimZero(value * 1e9) + 'nF'
  return trimZero(value * 1e12) + 'pF'
}

function trimZero(value: number): string {
  return String(parseFloat(value.toPrecision(12)))
}
