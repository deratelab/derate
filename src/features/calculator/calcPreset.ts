/**
 * 计算器参数预设
 *
 * 纯函数与轻量存储读写：预设 key 构造 / 命名空间推导 / 序列化 / 解析 / 校验 / 存取，
 * 供通用输入面板与 Buck/Boost 工作台按 `calc-preset:{namespace}` v1 契约持久化参数。
 */

/** 预设存储前缀 */
export const CALC_PRESET_PREFIX = 'calc-preset'

/** 预设载荷：字段值 + 单位倍率（单位 scale 决定显示单位） */
export interface CalcPresetPayload {
  values: Record<string, number | string>
  unitScales: Record<string, number>
}

/** 构造预设存储 key：calc-preset:{namespace} */
export function buildCalcPresetKey(namespace: string): string {
  return `${CALC_PRESET_PREFIX}:${namespace}`
}

/**
 * 序列化预设（含版本号与保存时间，便于未来迁移 / 展示）。
 * 空 namespace 视为非法，返回 null。
 */
export function serializeCalcPreset(
  values: Record<string, number | string>,
  unitScales: Record<string, number>,
  version = 1,
  savedAt = Date.now()
): string | null {
  if (!isRecord(values)) return null
  if (!isRecord(unitScales)) return null
  return JSON.stringify({
    version,
    savedAt,
    values,
    unitScales
  })
}

/** 解析预设 JSON；非法 / 缺字段 / 类型不符返回 null */
export function parseCalcPreset(raw: string | null): CalcPresetPayload | null {
  return parseStoredCalcPreset(raw)?.payload ?? null
}

function parseStoredCalcPreset(
  raw: string | null
): { payload: CalcPresetPayload; savedAt: number | null } | null {
  if (!raw) return null
  try {
    const obj: unknown = JSON.parse(raw)
    if (!isRecord(obj)) return null
    const record = obj as Record<string, unknown>
    if (
      (record.version !== undefined && record.version !== 1) ||
      !isRecord(record.values) ||
      !isRecord(record.unitScales)
    )
      return null
    const timestamp = record.savedAt
    const savedAt =
      typeof timestamp === 'number' && timestamp >= 0 && timestamp <= 8.64e15 ? timestamp : null
    return {
      payload: {
        values: record.values as Record<string, number | string>,
        unitScales: record.unitScales as Record<string, number>
      },
      savedAt
    }
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 工具已有字段定义提供完整上下文，包括当前模式隐藏的字段。 */
export interface PresetField {
  key: string
  type?: 'number' | 'select'
  unitOptions?: { scale: number }[]
  options?: { value: string | number }[]
}

export function validatePresetCandidate(
  payload: CalcPresetPayload,
  fields: PresetField[]
): boolean {
  for (const field of fields) {
    const value = payload.values[field.key]
    if (field.type === 'select') {
      if (!field.options?.some((option) => option.value === value)) return false
      continue
    }
    if (typeof value !== 'number' && typeof value !== 'string') return false
    if (
      typeof value === 'string' &&
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())
    )
      return false
    const numeric = Number(value)
    if (!Number.isFinite(numeric)) return false
    if (numeric === 0 && typeof value === 'string' && /[1-9]/.test(value.trim().split(/[eE]/)[0]))
      return false
    const scale = payload.unitScales[field.key] ?? 1
    if (
      field.unitOptions ? !field.unitOptions.some((option) => option.scale === scale) : scale !== 1
    )
      return false
    if (!Number.isFinite(numeric * scale) || (numeric !== 0 && numeric * scale === 0)) return false
  }
  for (const [key, value] of Object.entries(payload.values)) {
    if (typeof value !== 'number' && typeof value !== 'string') return false
    if (typeof value === 'number' && !Number.isFinite(value)) return false
    if (!fields.some((field) => field.key === key)) return false
  }
  return Object.entries(payload.unitScales).every(([key, scale]) => {
    const field = fields.find((item) => item.key === key)
    return (
      !!field &&
      (field.unitOptions ? field.unitOptions.some((option) => option.scale === scale) : scale === 1)
    )
  })
}

/** 推导预设命名空间：优先路由 name，回退 path / fallbackPath（/tools/circuit-calc/buck → circuit-calc-buck），再回退 calculator */
export function resolveCalcPresetNamespace(
  route?: { name?: unknown; path?: string } | null,
  fallbackPath?: string
): string {
  const name = route?.name
  if (typeof name === 'string' && name) return name
  const path = route?.path && route.path !== '/' ? route.path : fallbackPath
  if (typeof path === 'string' && path && path !== '/') {
    const normalized = path.replace(/^\//, '').replace(/\//g, '-')
    if (normalized) return normalized
  }
  return 'calculator'
}

export type SaveCalcPresetResult =
  | { ok: true; savedAt: number }
  | { ok: false; reason: 'invalid' | 'serialize' | 'storage'; error?: unknown }

export type LoadCalcPresetResult =
  | { ok: true; payload: CalcPresetPayload; savedAt: number | null }
  | { ok: false; reason: 'empty' | 'invalid' | 'storage'; error?: unknown }

/** 校验（可选）、序列化并写入 localStorage 预设 */
export function saveCalcPresetToStorage(
  namespace: string,
  candidate: CalcPresetPayload,
  validateFields?: PresetField[],
  storage?: Pick<Storage, 'setItem'>
): SaveCalcPresetResult {
  if (validateFields && !validatePresetCandidate(candidate, validateFields)) {
    return { ok: false, reason: 'invalid' }
  }
  const savedAt = Date.now()
  const raw = serializeCalcPreset(candidate.values, candidate.unitScales, 1, savedAt)
  if (raw === null) return { ok: false, reason: 'serialize' }
  try {
    const target = storage ?? localStorage
    target.setItem(buildCalcPresetKey(namespace), raw)
    return { ok: true, savedAt }
  } catch (error) {
    return { ok: false, reason: 'storage', error }
  }
}

/** 从 localStorage 读取、合并当前草稿并按工具完整字段校验预设 */
export function loadCalcPresetFromStorage(
  namespace: string,
  current: CalcPresetPayload,
  fields: PresetField[],
  storage?: Pick<Storage, 'getItem'>
): LoadCalcPresetResult {
  let raw: string | null
  try {
    raw = (storage ?? localStorage).getItem(buildCalcPresetKey(namespace))
  } catch (error) {
    return { ok: false, reason: 'storage', error }
  }
  if (raw === null) return { ok: false, reason: 'empty' }
  const saved = parseStoredCalcPreset(raw)
  if (!saved) return { ok: false, reason: 'invalid' }
  const candidate = {
    values: { ...current.values, ...saved.payload.values },
    unitScales: { ...current.unitScales, ...saved.payload.unitScales }
  }
  if (!validatePresetCandidate(candidate, fields)) {
    return { ok: false, reason: 'invalid' }
  }
  return { ok: true, payload: candidate, savedAt: saved.savedAt }
}

export function calcPresetErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
