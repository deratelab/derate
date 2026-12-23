import { calculateBuck, calculateBoost, calculateSnubber } from '@/domain/electrical'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { RuleCategory } from '@/domain/part-number/types'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { evaluateBusinessPoolAsync } from '@/features/materials/part-number/candidate-evaluation'

const MAX_BYTES = 256 * 1024
const MAX_PARTS = 500
const TIMEOUT_MS = 5000
type JsonRecord = Record<string, unknown>
function fail(code: string): never { throw new Error(code) }
function object(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('invalid-input')
  return value as JsonRecord
}
function exact(value: JsonRecord, keys: readonly string[]) {
  if (Object.keys(value).some(k => !keys.includes(k))) fail('invalid-input')
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('invalid-input')
  return value
}
function str(value: unknown, max = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('invalid-input')
  return value
}
function category(value: unknown): RuleCategory {
  if (value !== 'resistor' && value !== 'mlcc' && value !== 'inductor') fail('invalid-input')
  return value
}
function numbers<T extends object>(value: unknown, names: readonly (keyof T & string)[]): T {
  const input = object(value)
  exact(input, names)
  return Object.fromEntries(names.map(key => [key, number(input[key])])) as T
}
async function dispatch(input: unknown, deadline: number, signal: { aborted: boolean }) {
  const command = object(input)
  switch (command.command) {
    case 'calculate': {
      exact(command, ['command', 'calculator', 'input'])
      switch (command.calculator) {
        case 'buck': return calculateBuck(numbers<Parameters<typeof calculateBuck>[0]>(command.input,
          ['vin', 'vout', 'iout', 'fsw', 'deltaIl', 'deltaVout', 'deltaVin', 'vref']))
        case 'boost': return calculateBoost(numbers<Parameters<typeof calculateBoost>[0]>(command.input,
          ['vinMin', 'vinMax', 'vout', 'iout', 'fsw', 'deltaIl', 'deltaVout', 'vref']))
        case 'snubber': return calculateSnubber(numbers<Parameters<typeof calculateSnubber>[0]>(command.input,
          ['fr', 'cp', 'vpeak', 'vdc', 'fsw']))
        default: fail('unsupported-command')
      }
    }
    case 'parse': {
      exact(command, ['command', 'partNumber', 'category'])
      return parseBusinessPartNumber({
        kind: 'parse', partNumber: str(command.partNumber),
        category: command.category === undefined ? undefined : category(command.category)
      })
    }
    case 'match': {
      exact(command, ['command', 'category', 'coreValue', 'package', 'partNumbers'])
      const kind = category(command.category)
      const coreValue = number(command.coreValue)
      if (kind === 'resistor' ? coreValue < 0 : coreValue <= 0) fail('invalid-input')
      if (!Array.isArray(command.partNumbers)) fail('invalid-input')
      if (command.partNumbers.length > MAX_PARTS) fail('limit-exceeded')
      const partNumbers = [...new Set(command.partNumbers.map(value => str(value)))]
      const facts = []
      const excluded: Array<{ partNumber: string; status: string }> = []
      for (const partNumber of partNumbers) {
        if (signal.aborted) fail('cancelled')
        if (Date.now() >= deadline) fail('timeout')
        const parsed = parseBusinessPartNumber({ kind: 'parse', category: kind, partNumber })
        if (parsed.status === 'matched') facts.push(...parsed.matches.map(parsedBusinessFact))
        else excluded.push({ partNumber, status: parsed.status })
      }
      const pool = await evaluateBusinessPoolAsync({
        request: { category: kind, coreValue, package: command.package === undefined ? undefined : str(command.package, 32),
          textTokens: [], capability: {} },
        mode: 'spec', facts, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete: true
      }, { signal, deadline })
      if (signal.aborted) fail('cancelled')
      if (Date.now() >= deadline) fail('timeout')
      const candidates = pool.page(0, MAX_PARTS)
      return { complete: pool.complete, totalCount: pool.totalCount, availableCount: pool.availableCount,
        returnedCount: candidates.length, excluded, rejected: pool.rejected, candidates }
    }
    default: fail('unsupported-command')
  }
}
const codes: Readonly<Record<string, number>> = {
  'invalid-input': 2, 'unsupported-command': 2, 'limit-exceeded': 3, timeout: 3, cancelled: 130
}
function error(code: string): void {
  process.stdout.write(JSON.stringify({ ok: false, error: { code } }) + '\n')
  process.exitCode = codes[code] ?? 1
}
async function main() {
  if (process.argv.length > 2) { error('invalid-input'); return }
  const signal = { aborted: false }
  process.on('SIGINT', () => { signal.aborted = true; process.stdin.destroy() })
  process.on('SIGTERM', () => { signal.aborted = true; process.stdin.destroy() })
  const chunks: Buffer[] = []
  let bytes = 0
  const timer = setTimeout(() => process.stdin.destroy(new Error('timeout')), TIMEOUT_MS)
  try {
    for await (const chunk of process.stdin) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += data.length
      if (bytes > MAX_BYTES) fail('limit-exceeded')
      chunks.push(data)
    }
    if (signal.aborted) fail('cancelled')
    clearTimeout(timer)
    let input: unknown
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
    catch { fail('invalid-input') }
    const value = await dispatch(input, Date.now() + TIMEOUT_MS, signal)
    process.stdout.write(JSON.stringify({ ok: true, result: value }) + '\n')
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : ''
    error(signal.aborted ? 'cancelled' : Object.hasOwn(codes, message) ? message : 'invalid-input')
  } finally { clearTimeout(timer) }
}
void main()
