/**
 * 厂家启用策略 —— 有限身份映射与纯资格判定。
 *
 * 契约来源：`docs/architecture.md#candidate-contract`。
 * - 稳定 ID 是本应用的**偏好键**，不是法律实体认证 / SKU 准入 / Catalog 字段更正；
 * - 只接受下表当前已观察的**字面别名与合法类别**的有限映射：不使用 includes、前缀、
 *   任意拼写纠错、模糊公司名或 PN 形态授权；
 * - raw manufacturer 与 category **同时一致**才解析出 ID；未知 / 空 / 跨类 / 冲突 → UNRESOLVED，
 *   排除候选与新增，但**不影响 parser 本身**；
 * - 本模块无状态：配置状态 / 读写 / revision 唯一属于 `useDesktopSettingsStore`。
 *
 * 冻结证据：`.agent/u-p05-freeze/identities.json`（15 ID / 24 类别×raw 覆盖 / 默认三厂）。
 */
import type { PartCategory, RuleCategory, PartDatabaseEntry } from './types'

/** 稳定厂家偏好 ID（冻结身份表，顺序即规范化序列化顺序） */
export type ManufacturerId =
  | 'giantohm'
  | 'cctc'
  | 'scientic'
  | 'fenghua'
  | 'liz'
  | 'ralec'
  | 'samsung'
  | 'uniohm'
  | 'vishay'
  | 'walsin'
  | 'yageo'
  | 'murata'
  | 'tdk'
  | 'sunlord'
  | 'wurth'

/** 单个稳定身份：显示名 / 精确 raw 别名 / 合法类别 */
export interface ManufacturerIdentity {
  readonly id: ManufacturerId
  readonly label: string
  readonly aliases: readonly string[]
  readonly categories: readonly PartCategory[]
}

/**
 * 冻结身份表（逐项来自 `.agent/u-p05-freeze/identities.json`）。
 * 变更此表须提供独立来源/消费者证据，不由本卡自动扩展。
 */
export const MANUFACTURER_IDENTITIES: readonly ManufacturerIdentity[] = [
  {
    id: 'giantohm',
    label: 'GiantOhm（鼎声微电）',
    aliases: [
      'GiantOhm (鼎声)',
      'GaintOhm (鼎声)',
      'GiantOhm(鼎声)',
      'GiantOhm (鼎声微)',
      'GiantOhm（鼎声微）',
      'GiantOhm(鼎声微电)',
      'GiantOhm（鼎声微电）',
      'giantohm'
    ],
    categories: ['resistor']
  },
  {
    id: 'cctc',
    label: 'CCTC（三环）',
    // CCTC 为英文简称，三环集团/三环为中文简称；均为同一真实厂家身份，不新增厂家。
    aliases: ['CCTC (三环)', 'CCTC', '三环集团', '三环'],
    categories: ['resistor', 'mlcc']
  },
  { id: 'scientic', label: 'Scientic（三体微）', aliases: ['Scientic'], categories: ['inductor'] },
  {
    id: 'fenghua',
    label: 'Fenghua（风华高科）',
    aliases: ['Fenghua (风华高科)'],
    categories: ['resistor']
  },
  { id: 'liz', label: 'LIZ（丽智电子）', aliases: ['LIZ (丽智电子)'], categories: ['resistor'] },
  { id: 'ralec', label: 'Ralec（旺诠）', aliases: ['Ralec (旺诠)'], categories: ['resistor'] },
  {
    id: 'samsung',
    label: 'Samsung（三星）',
    aliases: ['Samsung (三星)'],
    categories: ['resistor', 'mlcc']
  },
  { id: 'uniohm', label: 'UniOhm（厚声）', aliases: ['UniOhm (厚声)'], categories: ['resistor'] },
  { id: 'vishay', label: 'Vishay', aliases: ['Vishay'], categories: ['resistor'] },
  {
    id: 'walsin',
    label: 'Walsin（华新科）',
    aliases: ['Walsin (华新科)'],
    categories: ['resistor']
  },
  {
    id: 'yageo',
    label: 'Yageo（国巨）',
    aliases: ['Yageo (国巨)'],
    categories: ['resistor', 'mlcc']
  },
  {
    id: 'murata',
    label: 'Murata（村田）',
    aliases: ['Murata', 'Murata (村田)'],
    categories: ['mlcc', 'inductor']
  },
  { id: 'tdk', label: 'TDK', aliases: ['TDK'], categories: ['mlcc', 'inductor'] },
  {
    id: 'sunlord',
    label: 'Sunlord（顺络）',
    aliases: ['Sunlord', 'Sunlord (顺络)'],
    categories: ['inductor']
  },
  {
    id: 'wurth',
    label: 'Würth Elektronik',
    aliases: ['Würth', 'Würth Elektronik'],
    categories: ['inductor']
  }
]

/** 稳定 ID 的规范化顺序（冻结身份表顺序） */
export const MANUFACTURER_IDS: readonly ManufacturerId[] = MANUFACTURER_IDENTITIES.map(
  (identity) => identity.id
)

const IDENTITY_BY_ID = new Map<ManufacturerId, ManufacturerIdentity>(
  MANUFACTURER_IDENTITIES.map((identity) => [identity.id, identity])
)

/**
 * 仅用于显式白名单查表的确定性轻量归一：
 * 去首尾空白、折叠连续空白、统一全/半角括号及括号旁空白、折叠 ASCII 大小写。
 * 不做模糊匹配、拼写纠错或前缀/子串猜测；未登记厂商仍返回 null。
 */
function normalizeManufacturerLookupKey(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)/g, ')')
    .replace(/[A-Z]/g, (ch) => ch.toLowerCase())
}

const LOOKUP_BY_CATEGORY: ReadonlyMap<PartCategory, ReadonlyMap<string, ManufacturerId>> = (() => {
  const byCategory = new Map<PartCategory, Map<string, ManufacturerId>>()
  for (const identity of MANUFACTURER_IDENTITIES) {
    const keys = [identity.label, ...identity.aliases].map(normalizeManufacturerLookupKey)
    for (const category of identity.categories) {
      let table = byCategory.get(category)
      if (!table) {
        table = new Map<string, ManufacturerId>()
        byCategory.set(category, table)
      }
      for (const key of keys) if (key) table.set(key, identity.id)
    }
  }
  return byCategory
})()

/** 三个类别的固定顺序 */
export const PART_CATEGORIES: readonly RuleCategory[] = ['resistor', 'mlcc', 'inductor']

/** 每个类别可显示的已有厂家（规范化顺序），供设置页与校验使用 */
export function manufacturersForCategory(category: PartCategory): readonly ManufacturerIdentity[] {
  return MANUFACTURER_IDENTITIES.filter((identity) => identity.categories.includes(category))
}

/** 显示名（UI 用），未知 ID 回退原始 ID 文本 */
export function manufacturerLabel(id: ManufacturerId): string {
  return IDENTITY_BY_ID.get(id)?.label ?? id
}

/** 有限身份解析结果：经确定性轻量归一后精确查白名单，未命中返回 null（UNRESOLVED，绝不经猜测绕过） */
export function resolveManufacturerId(
  rawManufacturer: string,
  category: PartCategory
): ManufacturerId | null {
  if (!rawManufacturer) return null
  const key = normalizeManufacturerLookupKey(rawManufacturer)
  if (!key) return null
  return LOOKUP_BY_CATEGORY.get(category)?.get(key) ?? null
}

/** 某一类别中启用 ID 的有效集合（空数组也合法：明确当前范围为空） */
export interface ManufacturerConfig {
  resistor: ManufacturerId[]
  mlcc: ManufacturerId[]
  inductor: ManufacturerId[]
}

/** 冻结默认值：resistor=giantohm / mlcc=cctc / inductor=scientic，其余已有厂家关闭 */
export const DEFAULT_MANUFACTURER_CONFIG: ManufacturerConfig = {
  resistor: ['giantohm'],
  mlcc: ['cctc'],
  inductor: ['scientic']
}

/** 深拷贝默认配置（避免调用方共享可变引用） */
export function defaultManufacturerConfig(): ManufacturerConfig {
  return {
    resistor: [...DEFAULT_MANUFACTURER_CONFIG.resistor],
    mlcc: [...DEFAULT_MANUFACTURER_CONFIG.mlcc],
    inductor: [...DEFAULT_MANUFACTURER_CONFIG.inductor]
  }
}

/** 按规范化顺序排序 + 去重后的类别启用列表 */
function canonicalizeCategory(
  category: PartCategory,
  ids: readonly ManufacturerId[]
): ManufacturerId[] {
  const allowed = new Set(manufacturersForCategory(category).map((identity) => identity.id))
  const unique = new Set<ManufacturerId>()
  for (const id of ids) if (allowed.has(id)) unique.add(id)
  return MANUFACTURER_IDS.filter((id) => unique.has(id))
}

/** 归一化完整配置（去重 + 稳定顺序）；非法 ID 被忽略而非猜测 */
export function canonicalizeConfig(input: {
  resistor?: readonly ManufacturerId[]
  mlcc?: readonly ManufacturerId[]
  inductor?: readonly ManufacturerId[]
}): ManufacturerConfig {
  return {
    resistor: canonicalizeCategory('resistor', input.resistor ?? []),
    mlcc: canonicalizeCategory('mlcc', input.mlcc ?? []),
    inductor: canonicalizeCategory('inductor', input.inductor ?? [])
  }
}

/** 语义等价（顺序经规范化后比较） */
export function configsEqual(a: ManufacturerConfig, b: ManufacturerConfig): boolean {
  const left = canonicalizeConfig(a)
  const right = canonicalizeConfig(b)
  return (
    left.resistor.join(',') === right.resistor.join(',') &&
    left.mlcc.join(',') === right.mlcc.join(',') &&
    left.inductor.join(',') === right.inductor.join(',')
  )
}

/**
 * 不可变策略快照：唯一 store 提供，域逻辑只消费值（不导入 Pinia、不读 localStorage）。
 * `enabled` 为已启用 ID 集合，`revision` 标识配置语义版本。
 */
export interface ManufacturerPolicySnapshot {
  readonly revision: number
  readonly enabled: Readonly<Record<RuleCategory, readonly ManufacturerId[]>>
}

/** 构造不可变快照（内部再规范化并按值冻结） */
export function createManufacturerPolicySnapshot(
  config: ManufacturerConfig,
  revision: number
): ManufacturerPolicySnapshot {
  const value = canonicalizeConfig(config)
  return Object.freeze({
    revision,
    enabled: Object.freeze({
      resistor: Object.freeze(value.resistor),
      mlcc: Object.freeze(value.mlcc),
      inductor: Object.freeze(value.inductor)
    })
  })
}

/** 全部已有厂家启用（仅用于独立 oracle / 旧基线对照，不作为产品默认） */
export function createAllEnabledPolicySnapshot(revision = 0): ManufacturerPolicySnapshot {
  return createManufacturerPolicySnapshot(allEnabledManufacturerConfig(), revision)
}

/** 全启用配置（测试/oracle 用于隔离非策略语义；产品默认见 `defaultManufacturerConfig`） */
export function allEnabledManufacturerConfig(): ManufacturerConfig {
  return {
    resistor: manufacturersForCategory('resistor').map((identity) => identity.id),
    mlcc: manufacturersForCategory('mlcc').map((identity) => identity.id),
    inductor: manufacturersForCategory('inductor').map((identity) => identity.id)
  }
}

/** 某类别内该 ID 是否已启用 */
export function isManufacturerEnabled(
  policy: ManufacturerPolicySnapshot,
  category: PartCategory,
  id: ManufacturerId
): boolean {
  return (
    (policy.enabled as Partial<Record<PartCategory, readonly ManufacturerId[]>>)[
      category
    ]?.includes(id) ?? false
  )
}

/**
 * 库条目资格：raw manufacturer + category 解析出的已知 ID 必须已启用。
 * 未知 / 空 / 跨类（UNRESOLVED）一律不放行（不得猜测或绕过）。
 */
export function isEntryEligible(
  policy: ManufacturerPolicySnapshot,
  entry: PartDatabaseEntry
): boolean {
  const id = resolveEntryManufacturerId(entry)
  return id !== null && isManufacturerEnabled(policy, entry.category, id)
}

export function resolveEntryManufacturerId(entry: PartDatabaseEntry): ManufacturerId | null {
  const mapped = entry.catalogPreferenceId
  return mapped !== undefined &&
    manufacturersForCategory(entry.category).some((identity) => identity.id === mapped)
    ? mapped
    : resolveManufacturerId(entry.manufacturer, entry.category)
}

/**
 * 多来源身份核对（BOM 新增等场景）：仅当所有**已知**来源解析出一致 ID 时给出该 ID。
 * - 全部未知 → `{ id: null, conflict: false }`（未知，不放行）；
 * - 已知来源互相冲突 → `{ id: null, conflict: true }`（拒绝，不用任意首个身份）；
 * - 已知一致 → 该 ID。
 */
export function reconcileManufacturerIdentity(
  category: PartCategory,
  rawManufacturers: readonly (string | null | undefined)[]
): { id: ManufacturerId | null; conflict: boolean } {
  const ids: ManufacturerId[] = []
  for (const raw of rawManufacturers) {
    if (!raw) continue
    const id = resolveManufacturerId(raw, category)
    if (id !== null) ids.push(id)
  }
  if (ids.length === 0) return { id: null, conflict: false }
  const first = ids[0]
  const conflict = ids.some((id) => id !== first)
  return { id: conflict ? null : first, conflict }
}

/** Display/merge identity only; raw producer names and selection identities remain unchanged. */
export function canonicalManufacturerName(name: string, category: PartCategory): string {
  const id = resolveManufacturerId(name, category)
  return id ? manufacturerLabel(id) : name.trim()
}
export function candidatePartKey(
  entry: Pick<PartDatabaseEntry, 'manufacturer' | 'category' | 'partNumber'>
): string {
  return JSON.stringify([
    entry.category,
    canonicalManufacturerName(entry.manufacturer, entry.category),
    entry.partNumber.trim()
  ])
}
