export const RECENT_INPUT_KEY = 'derate-recent-inputs:v1'
const maxBytes = 8 * 1024
const buckets = [
  'auto',
  'parse/auto',
  'fuzzy/resistor',
  'fuzzy/mlcc',
  'fuzzy/inductor',
  'parse/resistor',
  'parse/mlcc',
  'parse/inductor'
] as const
type Bucket = (typeof buckets)[number]
type History = Partial<Record<Bucket, string[]>>
const byteLength = (text: string) => new TextEncoder().encode(text).byteLength
// Only an absent key may be initialized. Preserve unreadable data until explicit clear.
function loadRecentInputs(): History | null {
  try {
    const raw = localStorage.getItem(RECENT_INPUT_KEY)
    if (raw === null) return {}
    if (byteLength(raw) > maxBytes) return null
    const value = JSON.parse(raw) as Record<string, unknown> | null
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const result: History = {}
    for (const bucket of buckets) {
      const list = value[bucket]
      if (list === undefined) continue
      if (!Array.isArray(list) || !list.every((item): item is string => typeof item === 'string'))
        return null
      result[bucket] = [...new Set(list.map((item) => item.trim()).filter(Boolean))].slice(0, 5)
    }
    return result
  } catch {
    return null
  }
}
export function readRecentInputs(): History {
  return loadRecentInputs() ?? {}
}
export function recordRecentInput(bucket: Bucket, text: string): void {
  const value = text.trim()
  if (!value || byteLength(value) > maxBytes / 2) return
  const history = loadRecentInputs()
  if (!history) return
  history[bucket] = [value, ...(history[bucket] ?? []).filter((old) => old !== value)].slice(0, 5)
  while (byteLength(JSON.stringify(history)) > maxBytes) {
    const largest = buckets
      .filter((key) => key !== bucket)
      .sort((a, b) => (history[b]?.length ?? 0) - (history[a]?.length ?? 0))
      .find((key) => history[key]?.length)
    if (largest) history[largest]?.pop()
    else if (history[bucket]!.length > 1) history[bucket]?.pop()
    else return
  }
  try {
    localStorage.setItem(RECENT_INPUT_KEY, JSON.stringify(history))
  } catch {
    /* memory remains usable */
  }
}
export function clearStoredRecentInputs(): void {
  try {
    localStorage.removeItem(RECENT_INPUT_KEY)
  } catch {
    /* memory remains usable */
  }
}
