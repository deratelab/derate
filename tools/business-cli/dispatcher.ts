import { calculateBuck, calculateBoost, calculateSnubber } from '@/domain/electrical'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { RuleCategory } from '@/domain/part-number/types'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { evaluateBusinessPoolAsync } from '@/features/materials/part-number/candidate-evaluation'

export const BUSINESS_MAX_PARTS = 500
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
export interface BusinessDispatchOptions {
  /** Absolute deadline in the same time domain as now (monotonic by default). */
  readonly deadline: number
  readonly signal: { readonly aborted: boolean }
  readonly maxParts?: number
  readonly now?: () => number
}

export type BusinessErrorCode = 'invalid-input' | 'unsupported-command' | 'limit-exceeded' | 'timeout' | 'cancelled'
const BUSINESS_ERROR_CODES: ReadonlySet<string> = new Set<BusinessErrorCode>([
  'invalid-input', 'unsupported-command', 'limit-exceeded', 'timeout', 'cancelled'
])

/** Never expose arbitrary exception text at a CLI or protocol boundary. */
export function businessErrorCode(cause: unknown): BusinessErrorCode {
  const message = cause instanceof Error ? cause.message : ''
  return BUSINESS_ERROR_CODES.has(message) ? message as BusinessErrorCode : 'invalid-input'
}

async function execute(input: unknown, options: BusinessDispatchOptions, guard: () => void) {
  const maxParts = options.maxParts ?? BUSINESS_MAX_PARTS
  const now = options.now ?? (() => performance.now())
  if (!Number.isSafeInteger(maxParts) || maxParts < 1 || maxParts > BUSINESS_MAX_PARTS) fail('invalid-input')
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
      if (command.partNumbers.length > maxParts) fail('limit-exceeded')
      const partNumbers = [...new Set(command.partNumbers.map(value => str(value)))]
      const facts = []
      let sliceStarted = performance.now()
      const excluded: Array<{ partNumber: string; status: string }> = []
      for (const partNumber of partNumbers) {
        if (performance.now() - sliceStarted >= 8) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          sliceStarted = performance.now()
        }
        guard()
        const parsed = parseBusinessPartNumber({ kind: 'parse', category: kind, partNumber })
        if (parsed.status === 'matched') facts.push(...parsed.matches.map(parsedBusinessFact))
        else excluded.push({ partNumber, status: parsed.status })
      }
      guard()
      // The existing evaluator uses a wall-clock deadline. Its cancellation hook also
      // observes the caller's monotonic deadline; the outer guard determines the cause.
      const evaluatorSignal = { get aborted() { return options.signal.aborted || now() >= options.deadline } }
      const pool = await evaluateBusinessPoolAsync({
        request: { category: kind, coreValue, package: command.package === undefined ? undefined : str(command.package, 32),
          textTokens: [], capability: {} },
        mode: 'spec', facts, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete: true
      }, { signal: evaluatorSignal, deadline: Date.now() + Math.max(0, options.deadline - now()) })
      guard()
      const candidates = pool.page(0, maxParts)
      return { complete: pool.complete, totalCount: pool.totalCount, availableCount: pool.availableCount,
        returnedCount: candidates.length, excluded, rejected: pool.rejected, candidates }
    }
    default: fail('unsupported-command')
  }
}

/** Shared business-only entry; importing this module starts no I/O or listeners. */
export async function dispatchBusiness(input: unknown, options: BusinessDispatchOptions) {
  const now = options.now ?? (() => performance.now())
  const guard = () => {
    if (options.signal.aborted) fail('cancelled')
    if (!(now() < options.deadline)) fail('timeout')
  }
  try {
    guard()
    const result = await execute(input, options, guard)
    guard()
    return result
  } catch (cause) {
    guard()
    throw new Error(businessErrorCode(cause))
  }
}
