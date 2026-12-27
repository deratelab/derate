/**
 * 选型结果抽屉的**显示列配置**（纯数据与纯函数，不持任何状态）。
 *
 * 列配置边界（见 `docs/architecture.md` 的候选展示与选型兼容规范）：
 * - 只保留稳定 column key，固定规范顺序（本文件即唯一顺序来源，模板与配置入口同序）；
 * - 至少保留一个**数据列**：尝试隐藏最后一个可见数据列时明确阻止（`toggleColumnVisible` 返回 null）；
 * - 行号、操作始终可见（`fixed`），行数、配置入口与恢复默认始终可达（由面板常驻渲染保证）；
 * - 来源物理行号仅当集合含真实 BOM 来源快照时可用（`requiresBomSnapshot`）；
 * - 配置只改变可见列，不改变 items／id／raw／数量／来源／插入顺序／更新语义；
 *   集合级复制／CSV／XLSX 统一跟随 `resolveEffectiveColumnKeys` 的**实际有效列**；
 * - 显示配置由 desktopSettings 独立持久化；不包含结果、来源或任务。
 */

/** 稳定列 key（配置只认 key，不认下标或标签文案） */
export type SelectionColumnKey =
  | 'rowNumber'
  | 'category'
  | 'partNumber'
  | 'partDescription'
  | 'raw'
  | 'score'
  | 'manufacturer'
  | 'spec'
  | 'qty'
  | 'recommended'
  | 'source'
  | 'remark'
  | 'bomSourceRow'
  | 'actions'

export interface SelectionColumnDef {
  /** 稳定 key */
  key: SelectionColumnKey
  /** 列标签（表头与配置入口同一来源） */
  label: string
  /** 固定列：始终可见，不参与隐藏（行号／操作） */
  fixed?: boolean
  /** 数据列：参与「至少保留一个」约束（fixed 列不是数据列） */
  data?: boolean
  /** 默认可见（五数据列 + 行号 + 操作） */
  defaultVisible?: boolean
  /** 仅当集合含真实 BOM 来源快照时可用（来源物理行号） */
  requiresBomSnapshot?: boolean
}

/** 规范列顺序（唯一来源；模板表头顺序与配置入口顺序都必须与它一致） */
export const SELECTION_COLUMN_DEFS: readonly SelectionColumnDef[] = [
  { key: 'rowNumber', label: '行号', fixed: true, defaultVisible: true },
  { key: 'category', label: '类别', data: true, defaultVisible: true },
  { key: 'partNumber', label: '料号', data: true, defaultVisible: true },
  { key: 'partDescription', label: '料号描述', data: true, defaultVisible: true },
  { key: 'raw', label: '原始描述', data: true, defaultVisible: true },
  { key: 'score', label: '匹配度', data: true, defaultVisible: true },
  { key: 'manufacturer', label: '厂商', data: true },
  { key: 'spec', label: '结构规格', data: true },
  { key: 'qty', label: '数量', data: true },
  { key: 'recommended', label: '推荐', data: true },
  { key: 'source', label: '来源', data: true },
  { key: 'remark', label: '备注', data: true },
  { key: 'bomSourceRow', label: '来源行号', data: true, requiresBomSnapshot: true },
  { key: 'actions', label: '操作', fixed: true, defaultVisible: true }
]

/** Existing exports keep their display labels; import resolves aliases to stable keys. */
const selectionImportAliases: ReadonlyMap<string, SelectionColumnKey> = new Map([
  ...SELECTION_COLUMN_DEFS.filter((column) => column.key !== 'actions').flatMap((column) => [
    [column.label.toLowerCase(), column.key] as const,
    [column.key.toLowerCase(), column.key] as const
  ]),
  ['规格', 'spec'],
  ['row', 'rowNumber'],
  ['part number', 'partNumber'],
  ['mpn', 'partNumber'],
  ['original description', 'raw'],
  ['match score', 'score'],
  ['structured specifications', 'spec'],
  ['quantity', 'qty'],
  ['bom source row', 'bomSourceRow'],
  ['source row', 'bomSourceRow'],
  ['part description', 'partDescription'],
  ['notes', 'remark']
])
export function selectionImportColumn(label: string): SelectionColumnKey | undefined {
  return selectionImportAliases.get(label.trim().toLowerCase())
}

/** 默认可见列（连续集合序号 + 五数据列 + 操作；恢复默认回到本集合） */
export const DEFAULT_VISIBLE_COLUMN_KEYS: readonly SelectionColumnKey[] =
  SELECTION_COLUMN_DEFS.filter((column) => column.defaultVisible).map((column) => column.key)

/** 数据列 key 集合（「至少保留一个」约束的判定对象；fixed 列不是数据列） */
const DATA_COLUMN_KEYS: ReadonlySet<SelectionColumnKey> = new Set(
  SELECTION_COLUMN_DEFS.filter((column) => column.data).map((column) => column.key)
)

/** 已知 key 集合（拒绝未知 key 进入可见状态） */
const KNOWN_COLUMN_KEYS: ReadonlySet<SelectionColumnKey> = new Set(
  SELECTION_COLUMN_DEFS.map((column) => column.key)
)

/** 默认可见集合的只读副本（页面局部状态初始值） */
export function defaultColumnSelection(): SelectionColumnKey[] {
  return [...DEFAULT_VISIBLE_COLUMN_KEYS]
}

/** 该列当前是否可用（来源物理行号仅在集合含真实 BOM 来源快照时可用） */
export function columnAvailable(def: SelectionColumnDef, hasBomSnapshot: boolean): boolean {
  return def.requiresBomSnapshot ? hasBomSnapshot : true
}

/**
 * 切换某一列可见性（纯函数）。
 *
 * @param visible   当前可见 key 列表（调用方持有的页面局部状态）
 * @param key       目标列 key
 * @param available 该列当前是否可用（来源行号需要真实 BOM 快照；不可用列一律拒绝）
 * @returns 新的可见 key 列表（保持规范顺序）；`null` = 被明确阻止
 *           （未知 key / 固定列 / 不可用列 / 隐藏最后一个可见数据列）
 */
export function toggleColumnVisible(
  visible: readonly SelectionColumnKey[],
  key: SelectionColumnKey,
  available = true
): SelectionColumnKey[] | null {
  const def = SELECTION_COLUMN_DEFS.find((column) => column.key === key)
  if (!def || def.fixed) return null
  if (!available) return null
  const current = visible.filter((item) => KNOWN_COLUMN_KEYS.has(item))
  if (current.includes(key)) {
    // 隐藏数据列：至少保留一个可见数据列，否则明确阻止
    if (def.data && current.filter((item) => DATA_COLUMN_KEYS.has(item)).length <= 1) return null
    return current.filter((item) => item !== key)
  }
  // 显示列：保持规范顺序（不记忆用户勾选顺序）
  const next = new Set([...current, key])
  return SELECTION_COLUMN_DEFS.filter((column) => next.has(column.key)).map((column) => column.key)
}

/** 当前可见集合是否已等于默认（恢复默认按钮的可用判定） */
export function isDefaultColumnSelection(visible: readonly SelectionColumnKey[]): boolean {
  if (visible.length !== DEFAULT_VISIBLE_COLUMN_KEYS.length) return false
  return DEFAULT_VISIBLE_COLUMN_KEYS.every((key, index) => visible[index] === key)
}

/** 按规范顺序过滤出可见列定义（模板渲染唯一入口） */
export function visibleColumnDefs(
  visible: readonly SelectionColumnKey[]
): readonly SelectionColumnDef[] {
  const visibleSet = new Set(visible)
  return SELECTION_COLUMN_DEFS.filter((column) => visibleSet.has(column.key))
}

/**
 * 把页面偏好与集合可用性解析成**实际有效列**。
 *
 * 这是界面表头、复制 TSV、CSV、XLSX 共用的**唯一有效列投影**（不再各自派生）：
 * - 固定列（行号／操作）始终参与；
 * - 来源物理行号只在集合含真实 BOM 快照时可用，否则被过滤掉；
 * - 过滤后若没有任何数据列（例如移除最后一个 BOM 行后偏好只剩来源行号），
 *   临时回落默认集合——只影响本次投影，不修改实例偏好、集合或导出业务数据。
 *
 * 顺序恒为 `SELECTION_COLUMN_DEFS` 的规范顺序；`操作` 由输出层排除，不在此处特判。
 */
export function resolveEffectiveColumnKeys(
  visible: readonly SelectionColumnKey[],
  hasBomSnapshot: boolean
): SelectionColumnKey[] {
  const available = SELECTION_COLUMN_DEFS.filter(
    (column) =>
      (column.fixed || visible.includes(column.key)) && columnAvailable(column, hasBomSnapshot)
  )
  return available.some((column) => column.data)
    ? available.map((column) => column.key)
    : defaultColumnSelection()
}
