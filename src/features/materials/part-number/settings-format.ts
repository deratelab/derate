import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import {
  canonicalizeConfig,
  PART_CATEGORIES,
  manufacturersForCategory,
  type ManufacturerConfig,
  type ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
/** 冻结存储 key */
export const DESKTOP_SETTINGS_STORAGE_KEY = 'tool-desktop-settings:v1'

/** 存储交互状态（不把技术 revision / Pinia / 内部别名展示给用户） */
export type SettingsStorageStatus =
  | 'uninitialized'
  /** 内存配置与已持久化值一致 */
  | 'persisted'
  /** 有效新配置仅在本次会话生效（写失败），可显式重试 */
  | 'session-only'
  /** storage getter / getItem 不可用或被拒 */
  | 'read-unavailable'
  /** 存储坏值 / 未支持 schema → 采用默认可信配置并保留原文 */
  | 'recovered-invalid'

/** 校验结果 */
type ParsedStoredSettings =
  | { status: 'missing' }
  | { status: 'valid'; config: ManufacturerConfig }
  | { status: 'invalid'; reason: string }

/** 解析三个类别数组：缺失 / 非数组 / 含非法 ID（含错类）→ invalid；重复静默去重 */
function parseCategory(value: unknown, category: PartCategory): ManufacturerId[] | null {
  if (!Array.isArray(value)) return null
  const allowed = new Set(manufacturersForCategory(category).map((identity) => identity.id))
  const seen = new Set<ManufacturerId>()
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item as ManufacturerId)) return null
    seen.add(item as ManufacturerId)
  }
  return canonicalizeConfig({ [category]: [...seen] } as Partial<
    Record<PartCategory, ManufacturerId[]>
  >)[category]
}

/** 解析已持久化 JSON（null/missing、合法 v1、坏值三分） */
export function parseStoredSettings(raw: string | null): ParsedStoredSettings {
  if (raw === null) return { status: 'missing' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'invalid', reason: 'JSON 解析失败' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { status: 'invalid', reason: '顶层不是对象' }
  }
  const record = parsed as Record<string, unknown>
  if (record.schemaVersion !== 1) {
    return { status: 'invalid', reason: `不支持的 schemaVersion：${String(record.schemaVersion)}` }
  }
  const manufacturers = record.manufacturers
  if (typeof manufacturers !== 'object' || manufacturers === null || Array.isArray(manufacturers)) {
    return { status: 'invalid', reason: '缺少 manufacturers 对象' }
  }
  const source = manufacturers as Record<string, unknown>
  const config = {} as ManufacturerConfig
  for (const category of PART_CATEGORIES) {
    const list = parseCategory(source[category], category)
    if (list === null)
      return { status: 'invalid', reason: `类别 ${category} 缺省、非数组或含未知/错类 ID` }
    config[category] = list
  }
  return { status: 'valid', config }
}

/** 序列化：稳定字段顺序与规范化 ID 顺序（不写入 raw 公司名） */
export function serializeSettings(config: ManufacturerConfig): string {
  const canonical = canonicalizeConfig(config)
  return JSON.stringify({
    schemaVersion: 1,
    manufacturers: {
      resistor: canonical.resistor,
      mlcc: canonical.mlcc,
      inductor: canonical.inductor
    }
  })
}
