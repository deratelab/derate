import { describe, fail } from './editable-source'

export type Json = Record<string, unknown>

export function asObject(value: unknown, file: string, where: string): Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(file, where, `必须为对象，实际为 ${describe(value)}`)
  }
  return value as Json
}

export function expectExactKeys(
  object: Json,
  allowed: readonly string[],
  required: readonly string[],
  file: string,
  where: string
): void {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      fail(file, where, `未知字段 "${key}"（允许：${allowed.join(', ')}）`)
    }
  }
  for (const key of required) {
    if (!(key in object)) fail(file, where, `缺少必填字段 "${key}"`)
  }
}

export function expectNonEmptyString(value: unknown, file: string, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(file, where, `必须为非空字符串，实际为 ${describe(value)}`)
  }
  return value
}

/** 允许显式空串（受控条目的 series/description 等字段，空值合法）。 */
export function expectString(value: unknown, file: string, where: string): string {
  if (typeof value !== 'string') fail(file, where, `必须为字符串，实际为 ${describe(value)}`)
  return value
}

export function expectStringArray(value: unknown, file: string, where: string, allowEmpty = false): string[] {
  if (!Array.isArray(value)) fail(file, where, `必须为字符串数组，实际为 ${describe(value)}`)
  if (!allowEmpty && value.length === 0) fail(file, where, '数组不得为空')
  for (const item of value) {
    if (typeof item !== 'string') fail(file, where, `数组项必须为字符串，实际为 ${describe(item)}`)
  }
  return value as string[]
}

export function registerCaseId(seen: Set<string>, value: unknown, file: string, where: string): string {
  const caseId = expectNonEmptyString(value, file, where)
  if (seen.has(caseId)) fail(file, where, `重复身份 caseId="${caseId}"（跨分片/跨阶段同样拒绝）`)
  seen.add(caseId)
  return caseId
}

export function assertNumber(value: unknown, file: string, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(file, where, `必须为有限数字，实际为 ${describe(value)}`)
  }
  return value
}

// ── 阶段数组 ────────────────────────────────────────────────────────────────

export function expectCategory(value: unknown, file: string, where: string): 'resistor' | 'mlcc' | 'inductor' {
  const category = expectNonEmptyString(value, file, where)
  if (!['resistor', 'mlcc', 'inductor'].includes(category)) {
    fail(file, where, `未知品类 "${category}"`)
  }
  return category as 'resistor' | 'mlcc' | 'inductor'
}

export function validateRequestShape(file: string, request: Json, where: string): void {
  expectExactKeys(
    request,
    [
      'category',
      'coreValue',
      'coreValueBranches',
      'package',
      'series',
      'dielectric',
      'textTokens',
      'capability',
      'exactPartNumber'
    ],
    [],
    file,
    where
  )
  if ('capability' in request) {
    const capability = asObject(request.capability, file, `${where}.capability`)
    expectExactKeys(
      capability,
      ['tolerance', 'power', 'voltage', 'current', 'temperature', 'tcr', 'dcrLimit'],
      [],
      file,
      `${where}.capability`
    )
    if ('current' in capability) {
      const current = asObject(capability.current, file, `${where}.capability.current`)
      expectExactKeys(current, ['effective', 'rated', 'saturation', 'rms'], [], file, `${where}.capability.current`)
    }
    if ('temperature' in capability) {
      const temperature = asObject(capability.temperature, file, `${where}.capability.temperature`)
      expectExactKeys(temperature, ['point', 'min', 'max'], [], file, `${where}.capability.temperature`)
    }
  }
}

/** input 与 matching 共用同一分片 caseId namespace；parser slug、pn-parse、generation 各自独立。 */
export const seenShardCaseIds = new Set<string>()

export function validateCoreValueApproximation(value: unknown, file: string, where: string): void {
  const approximation = asObject(value, file, where)
  expectExactKeys(approximation, ['value', 'precision'], ['value', 'precision'], file, where)
  const expectedValue = assertNumber(approximation.value, file, `${where}.value`)
  if (!Number.isFinite(expectedValue)) fail(file, `${where}.value`, '必须为有限数值')
  const precision = assertNumber(approximation.precision, file, `${where}.precision`)
  if (!Number.isInteger(precision) || precision < 1 || precision > 15) {
    fail(file, `${where}.precision`, '必须为 1..15 的整数')
  }
}
