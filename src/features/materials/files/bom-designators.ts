/** Physical reference identities are case-insensitive; digit spelling belongs to the source. */
interface Interval {
  readonly start: bigint
  readonly end: bigint
}
interface DesignatorInterval extends Interval {
  readonly firstWidth: number
  readonly lastWidth: number
  readonly paddedWidth: number
}

type Quantity = Readonly<{ display: string; rawValue: string | number | boolean | null }>

/** Compare interval endpoints, never materialize every reference of a range. */
export function assessBomDesignators(
  references: readonly string[],
  quantities: readonly Quantity[]
) {
  const prefixes = new Map<string, DesignatorInterval[]>()
  let unresolved = false
  for (const reference of references) {
    const tokens = reference
      .replace(/\s*-\s*/g, '-')
      .split(/[\s,;，；]+/)
      .filter(Boolean)
    if (!tokens.length) unresolved = true
    for (const token of tokens) {
      const match = /^([A-Z]+)(\d+)(?:-([A-Z]+)(\d+))?$/i.exec(token)
      if (!match) {
        unresolved = true
        continue
      }
      const [, firstPrefix, first, lastPrefix = firstPrefix, last = first] = match
      const prefix = firstPrefix.toUpperCase()
      const start = BigInt(first)
      const end = BigInt(last)
      const padded = (digits: string) => digits.length > 1 && digits.startsWith('0')
      const paddedWidth = padded(first) || padded(last) ? first.length : 0
      if (
        prefix !== lastPrefix.toUpperCase() ||
        start > end ||
        (paddedWidth !== 0 && first.length !== last.length)
      ) {
        unresolved = true
        continue
      }
      const intervals = prefixes.get(prefix) ?? []
      intervals.push({ start, end, firstWidth: first.length, lastWidth: last.length, paddedWidth })
      prefixes.set(prefix, intervals)
    }
  }
  let duplicate = false
  let count = 0n
  for (const intervals of prefixes.values()) {
    const paddedWidths = new Set(intervals.map((span) => span.paddedWidth).filter(Boolean))
    // Mixed width or spelling is ambiguous even if the numeric endpoints coincide.
    // Natural-width R9-R10 stays valid, as does a consistent padded R09-R10.
    if (paddedWidths.size > 1) unresolved = true
    if (paddedWidths.size === 1) {
      const width = [...paddedWidths][0]
      if (intervals.some((span) => span.firstWidth !== width || span.lastWidth !== width))
        unresolved = true
    }
    const spellingGroups = new Map<number, Interval[]>()
    const add = (width: number, start: bigint, end: bigint) => {
      const spans = spellingGroups.get(width) ?? []
      spans.push({ start, end })
      spellingGroups.set(width, spans)
    }
    const thresholds = new Map<number, bigint>()
    for (const span of intervals) {
      if (!span.paddedWidth) {
        add(0, span.start, span.end)
        continue
      }
      // Above this threshold the padded and natural spelling are identical.
      // Splitting at most once preserves known overlaps even in mixed input.
      let threshold = thresholds.get(span.paddedWidth)
      if (threshold === undefined) {
        threshold = 10n ** BigInt(span.paddedWidth - 1)
        thresholds.set(span.paddedWidth, threshold)
      }
      if (span.start < threshold)
        add(span.paddedWidth, span.start, span.end < threshold ? span.end : threshold - 1n)
      if (span.end >= threshold) add(0, span.start < threshold ? threshold : span.start, span.end)
    }
    for (const spans of spellingGroups.values()) {
      spans.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
      let end: bigint | undefined
      for (const span of spans) {
        if (end !== undefined && span.start <= end) {
          duplicate = true
          if (span.end > end) {
            count += span.end - end
            end = span.end
          }
        } else {
          count += span.end - span.start + 1n
          end = span.end
        }
      }
    }
  }
  const issues: string[] = []
  if (duplicate) issues.push('reference-designator-duplicate')
  if (unresolved) issues.push('reference-designator-unresolved')
  // Only an explicitly known quantity and a completely countable reference set
  // can establish a mismatch; duplicates never masquerade as distinct designs.
  if (references.length && quantities.length) {
    const quantity = quantities[0]
    const value =
      quantities.length !== 1
        ? undefined
        : typeof quantity.rawValue === 'number'
          ? Number.isSafeInteger(quantity.rawValue) && quantity.rawValue >= 0
            ? BigInt(quantity.rawValue)
            : undefined
          : /^\d+$/.test(quantity.display.trim())
            ? BigInt(quantity.display.trim())
            : undefined
    if (value === undefined) issues.push('quantity-format-unresolved')
    else if (!unresolved && value !== count) issues.push('quantity-reference-conflict')
  }
  return issues
}
