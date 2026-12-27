/**
 * 料号解析 — 类型定义
 */

/** 元器件类别 */
export type RuleCategory = 'inductor' | 'resistor' | 'mlcc'
export type PartCategory = RuleCategory | 'mcu' | 'dcdc' | 'ldo' | 'charger'

/** 显式绑定的料号证据；资料出现完整 PN 不等于供货、订购或认证结论。 */
export interface PartNumberEvidence {
  readonly kind: 'manufacturer-confirmed-pn' | 'specification-derived'
  readonly document: string
  /** 仓库内证据原件相对路径 */
  readonly documentPath: string
  readonly sha256: string
  readonly pages: readonly number[]
  readonly statement: string
}

/** 解析后的参数条目 */
export interface ParsedParam {
  /** 参数名 */
  name: string
  /** 解析出的值 */
  value: string
  /** 说明 */
  description: string
}

/** 解析结果 */
export interface ParsedPart {
  /** 原始料号 */
  partNumber: string
  /** 厂商名 */
  manufacturer: string
  /** 类别 */
  category: PartCategory
  /** 系列/型号前缀 */
  series: string
  /** 解析出的参数列表 */
  params: ParsedParam[]
}

/** 厂商规则定义 */
export interface ManufacturerRule {
  /** 厂商 ID */
  id: string
  /** 厂商名 */
  manufacturer: string
  /** 类别 */
  category: PartCategory
  /** 适用系列描述 */
  series: string
  /** 正则匹配模式 */
  patterns: PartPattern[]
}

/** 单个匹配模式 */
export interface PartPattern {
  /** 正则表达式 */
  regex: RegExp
  /** 匹配后的解析函数；null 表示语法命中但联合成员无效，解析器继续后续规则 */
  parse: (match: RegExpMatchArray) => ParsedParam[] | null
}

import type { MlccCatalogFacts } from './categories/mlcc/catalog-facts'
import type { CatalogLifecycleStatus, ResistorCatalogFacts } from '.'
import type { ManufacturerId } from './manufacturer-policy'

/** 权威电感 typed facts（仅由 Catalog 投影建立，表达来源，不赋予资格）。 */
export interface InductorCatalogFacts {
  readonly dcrOhm: number | null
}

/** 型号数据库条目 (用于搜索匹配) */
export interface PartDatabaseEntry {
  /** 料号 */
  partNumber: string
  /** 厂商 */
  manufacturer: string
  /** 类别 */
  category: PartCategory
  /** 系列 */
  series: string
  /** 描述 */
  description: string
  /** 关键参数 (可搜索) */
  keywords: string[]
  /** SI 数值一经投影，缺项即未知。仅旧快照与随包文本条目允许从 specs 恢复。 */
  numeric?: {
    resistanceOhm?: number
    capacitanceF?: number
    inductanceH?: number
    ratedPowerW?: number
    ratedVoltageV?: number
    tolerancePercent?: number
    dcrOhm?: number
    ratedCurrentA?: number
    saturationCurrentA?: number
    rmsCurrentA?: number
  }
  /** 规格展示与关键词搜索 */
  specs: Record<string, string>
  /** Catalog 1.0 identity is independent of display names and legacy numeric IDs. */
  localCatalog?: {
    readonly partKey: string
    readonly manufacturerSlug: string
    readonly sourceId: string
    readonly series: string | null
    readonly seriesName: string | null
    readonly manufacturerConflict: boolean
  }
  /** 权威 MLCC 事实（Decimal 原值 + unsupported 语义）；缺省 = 随包条目 */
  catalogFacts?: MlccCatalogFacts
  /** 显式映射后的本地偏好 ID；与远端 manufacturer code/name 分离。 */
  catalogPreferenceId?: ManufacturerId
  /** 权威电阻 typed facts（Decimal 原值）；缺省 = 非权威/非电阻条目。 */
  catalogResistorFacts?: ResistorCatalogFacts
  /** 权威电感 typed facts（仅由 Catalog 投影建立，表达来源，不赋予资格）；缺省 = 非仓/非电感条目。 */
  catalogInductorFacts?: InductorCatalogFacts
  /** 权威生命周期（仅新 Catalog 条目携带）。 */
  catalogLifecycle?: { readonly status: CatalogLifecycleStatus; readonly sourceText: string | null }
  /** 有界生成候选的逐料号证据；来源/评分/recommended 不得替代此字段 */
  partNumberEvidence?: PartNumberEvidence
}

/**
 * 不兼容原因（reference 专用）：字段 / 实际值 / 要求值 / 比较方向文本。
 * 方向文本示例：`power < required`、`voltage < required`、`current < required`、`dcr > limit`、`tolerance != required`。
 *
 * 唯一声明归 domain 类型层；所有消费者直接读取本模块。
 */
export interface ReferenceReason {
  field: string
  actual: string
  required: string
  text: string
  /**
   * 结构化原因码（`PART_NUMBER_MATCH_RECOMMENDATION_IMPLEMENTATION` 最小结果元数据）：
   * 目前用于 `UNSUPPORTED_TCR_FORMAT`（候选 TCR 为厂商等级码/复合温区等无法数值化形式）。
   */
  code?: string
}

/**
 * 电阻封装 MWV（最大工作电压）参考 —— **只读展示元数据**（B 卡）。
 *
 * 冻结语义（`GIANTOHM_VOLTAGE_REFERENCE_CONTRACT_FREEZE.md` §1/§4）：
 * - 只核对**封装最大工作电压**，不表示实际额定电压、不表示安全选型，不进 hard/capability 过滤；
 * - 不影响 `compatible` / `disposition` / `recommended` / `score` / 排序 / `source`；
 * - 用户未输入电压时不产生本字段（不新增提示、不解析候选电压）。
 */
export interface VoltageReference {
  /** 本请求输入的电压（V），表内比较用原数值，不舍入到参考阈值 */
  requestedV: number
  /** 已确认的封装 MWV（V）；无法确认身份时为 null */
  mwvV: number | null
  /** satisfied = 请求 ≤ MWV；unsatisfied = 请求 > MWV；unverified = 身份/字段无法确认 */
  status: 'satisfied' | 'unsatisfied' | 'unverified'
  /** `unverified` 的具体原因（其余状态为空串） */
  reason: string
  /** 来源定位（供详情回溯） */
  source: string
}

/**
 * 基础规格评分字段（`SPEC_MATCH_SCORING_RECOVERY` §3）。
 *
 * 只含三类别的**基础规格**字段；TCR、工作温度、显式系列/身份及其他已建模必要条件
 * 仍是独立约束，不进入基础权重、也不被基础分掩盖。
 */
export type SpecScoreField =
  | 'value'
  | 'package'
  | 'tolerance'
  | 'power'
  | 'voltage'
  | 'dielectric'
  | 'dcr'
  | 'current'

/** 新评分记录的固定总权重口径；缺省表示历史或仍沿用动态口径。 */
export type SpecScoreBasis = 'resistor-fixed-90-v1' | 'mlcc-fixed-100-v1'
/** 用户显式提交的规格与候选关系；不等同于能力状态中的 `met`。 */
export type SpecFieldRelation = 'equal' | 'satisfied-different' | 'not-satisfied' | 'unknown'

/** 单个基础规格字段的计分依据（有界 breakdown；可解释实际计分字段/未输入/unknown） */
export interface SpecScoreItem {
  field: SpecScoreField
  /** 基础相对权重（电阻 60:10:10:10；MLCC 60:10:10:10:10） */
  weight: number
  /**
   * 本次请求是否明确提供该槽（含按既有规则获准的 PN 补缺）。
   * 电阻固定分母 90 与 MLCC 固定分母 100 时所有有界槽都会列出：`false` 表示「未指定」，不得读成候选不满足。
   */
  requested?: boolean
  /** met = 满足；unmet = 不满足；unknown = 已请求但候选缺值/无法证明；未指定槽不参与计分 */
  status: 'met' | 'unmet' | 'unknown'
  /** 当前请求中确由用户提交，而非 PN 按字段补缺。仅新结果可携带。 */
  explicitlySubmitted?: boolean
  /** MLCC typed 比较事实；历史记录缺省时展示为未提供。 */
  relation?: SpecFieldRelation
  required: string
  actual: string
}

/**
 * 匹配结果（三列模式 / 候选表的公共载荷）。
 *
 * 唯一声明归 domain 类型层，字段与可选性保持不变。
 */
export interface MatchResult {
  entry: PartDatabaseEntry
  grPn: string
  score: number
  recommended: boolean
  details: string[]
  /** 命中的匹配项 (阻值, 封装, 精度, 功率...) */
  matchedItems: string[]
  /**
   * 基础规格匹配度（0–1）：本次**实际规格比较**的加权符合率（§3 公式）。
   * 缺省 / null = 未评估（没有有效请求/目标对照）；不得用旧 `score` 或库收录补成新分。
   */
  specMatchScore?: number | null
  /**
   * 评分口径标记：新算电阻固定分母90与MLCC固定分母100记录分别携带对应 basis；
   * 缺省表示历史/其他口径，不得按当前实现猜测或重算。
   */
  specMatchBasis?: SpecScoreBasis
  /** 已提交基础项的加权命中率 H；与综合分及覆盖率来自同一次字段比较。 */
  specMatchSubmittedScore?: number | null
  /** 已提交基础项权重占固定总预算的覆盖率 K；仅固定分母口径携带。 */
  specMatchCoverage?: number | null
  /** 基础规格逐字段计分依据（同一比较事实产出；未评估时缺省） */
  specMatchBreakdown?: SpecScoreItem[]
  /** 文本相关度命中率（与 `relevance` 同源投影；无文本条件时为 null） */
  textRelevanceScore?: number | null
  /**
   * 以下为模糊搜索元数据（仅 `fuzzySearch` 产出，其它来源不设置）：
   * 候选处置、文本相关度、兼容性、不兼容原因与候选来源，均为独立维度。
   */
  compatible?: boolean
  disposition?: 'compatible' | 'reference'
  relevance?: 'strong' | 'partial'
  referenceReasons?: ReferenceReason[]
  source?: 'library' | 'generated'
  /** 电阻封装 MWV 只读参考（仅电阻且请求含电压时产出；见 `VoltageReference`） */
  voltageReference?: VoltageReference
}
