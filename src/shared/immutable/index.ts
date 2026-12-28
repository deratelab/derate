/** Equality for acyclic data snapshots, independent of object key order. */
export const equal = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length && a.every((value: unknown, index: number) => equal(value, b[index]))
    )
  }
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) ||
    Array.isArray(b)
  )
    return false
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return (
    keys.length === Object.keys(y).length &&
    keys.every((k) => Object.prototype.hasOwnProperty.call(y, k) && equal(x[k], y[k]))
  )
}

const frozen = new WeakSet<object>()
export function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !frozen.has(value)) {
    Object.freeze(value)
    frozen.add(value)
    for (const child of Object.values(value)) freeze(child)
  }
  return value
}
export function stringBytes(value: string): number {
  let bytes = 2
  for (let i = 0; i < value.length; i++) {
    const char = value.charCodeAt(i)
    if (
      char === 34 ||
      char === 92 ||
      char === 8 ||
      char === 9 ||
      char === 10 ||
      char === 12 ||
      char === 13
    )
      bytes += 2
    else if (char < 32) bytes += 6
    else if (char < 128) bytes++
    else if (char < 2048) bytes += 2
    else if (
      char >= 0xd800 &&
      char <= 0xdbff &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    ) {
      bytes += 4
      i++
    } else bytes += char >= 0xd800 && char <= 0xdfff ? 6 : 3
  }
  return bytes
}
/** Account for JSON bytes without allocating serialized pool strings or UTF-8 buffers. */
export function serializedBytes(value: unknown, memo: WeakMap<object, number>): number {
  if (typeof value === 'string') return stringBytes(value)
  if (value === null || value === undefined) return 4
  if (typeof value === 'number') return Number.isFinite(value) ? String(value).length : 4
  if (typeof value === 'boolean') return value ? 4 : 5
  if (typeof value !== 'object') throw new Error('business-pool-value-invalid')
  const previous = memo.get(value)
  if (previous !== undefined) return previous
  let bytes = 2
  if (Array.isArray(value)) {
    bytes += Math.max(0, value.length - 1)
    for (const item of value) bytes += serializedBytes(item, memo)
  } else {
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      bytes += serializedBytes(key, memo) + 1 + serializedBytes(item, memo) + Number(count++ > 0)
    }
  }
  memo.set(value, bytes)
  return bytes
}
