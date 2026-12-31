import {
  type CurrentRequest,
  type PartCategory,
  type RequestError,
  type TcrValue,
  type TemperatureRequest
} from '@/domain/part-number'
import { MLCC_PACKAGE_TOKENS, RESISTOR_PACKAGE_TOKENS } from '@/shared/units'
import type { SearchQuery, SeriesRegistry, RowTokens } from './search-query'

/** 三个输入上下文（与语料 schema `tests/part-number/corpus/case-schema.ts` 的保留枚举逐字一致） */
export const PART_INPUT_CONTEXTS = [
  'FREE_TEXT_SEARCH',
  'FULL_BOM_ROW',
  'STRUCTURED_BOM_FIELDS'
] as const
export type PartInputContext = (typeof PART_INPUT_CONTEXTS)[number]

/** 字段归类（Field Classification Matrix 的五个归属） */
export type ClassificationKind =
  | 'STRUCTURAL'
  | 'CAPABILITY'
  | 'METADATA'
  | 'TEXT_RELEVANCE'
  | 'IGNORE'

/** 分类审计项 */
export interface ClassifiedItem {
  kind: ClassificationKind
  /** 语义字段名（package / value / manufacturer / quantity / tcr / text …） */
  field: string
  /** 原始片段 */
  raw: string
}

/** 字段级错误（非法字段值不回退到其它语义） */
export interface FieldError {
  field: string
  value: string
  code: 'INVALID_PACKAGE' | 'INVALID_VALUE' | 'INVALID_SERIES'
}

/** 歧义记录（不得为获得结果而默认某个语义） */
export interface AmbiguityRecord {
  field: string
  values: string[]
  reason: 'MULTIPLE_PACKAGES' | 'UNREGISTERED_PACKAGE_FORM'
}

/** 冲突记录（只记录，不决定权威来源） */
export interface ConflictRecord {
  kind: 'category' | 'partNumberVsDescription'
  detail: string
}

/** 分类结果：结构 / 能力 / metadata / 文本 / ignore + 审计与冲突记录 */
export interface InputClassification {
  context: PartInputContext
  category: PartCategory
  /** 调用方声明类别与文本检测类别冲突（未声明或无检测结果 → null） */
  categoryConflict: { declared: PartCategory; detected: PartCategory } | null
  structural: {
    value?: number
    /** 裸数字核心值（仅 FREE_TEXT_SEARCH 沿用既有裸值候选） */
    unitlessValue?: number
    package?: string
    series?: string
    dielectric?: string
    zeroOhm?: boolean
  }
  capability: {
    tolerance?: string
    power?: number
    voltage?: number
    dcr?: number
    /** 需求电流：四维独立字段（§4.1；未输入维度为 undefined，不互相替代） */
    current?: CurrentRequest
    /** 需求温度：单值 = operating point；范围 = required operating range（§4.2） */
    temperature?: TemperatureRequest
    /** 需求 TCR：可解析上限值或 unsupported 形式（§4.3） */
    tcr?: TcrValue
  }
  /** 请求侧错误（`UNSUPPORTED_TCR_FORMAT` / `CURRENT_DIMENSION_CONFLICT`） */
  requestErrors: RequestError[]
  metadata: {
    manufacturer?: string
    compliance?: string
    itemNumber?: string
    manufacturerPartNumber?: string
    remark?: string
    /** 无法可靠归属的歧义裸数字（降级，不构成约束） */
    ambiguous: string[]
    /** 未登记列名（对应值仅作为 METADATA 审计项保留，不得跨字段解释或参与相关度） */
    unknownColumns: string[]
  }
  ignored: string[]
  textTokens: string[]
  tokens: string[]
  items: ClassifiedItem[]
  fieldErrors: FieldError[]
  ambiguities: AmbiguityRecord[]
  conflicts: ConflictRecord[]
  exactPartNumber: string | null
  crossCategoryPartNumber: string | null
  partNumberTokens: string[]
  /** 只含可确认片段的规格文本（metadata / ignore / 仅记录而不参与候选匹配的 capability 不进入） */
  specText: string
  /** 仅 FREE_TEXT_SEARCH：既有 free-text 解析结果（保证自由搜索语义与既有入口一致） */
  freeTextQuery?: SearchQuery
}

interface PackageCandidate {
  value: string
  /** `cell` = 位置型（可能是数量/编号列）；`token` = 描述/规格片段派生 */
  source: 'cell' | 'token'
}

export interface Draft {
  c: InputClassification
  query: SearchQuery
  registry: SeriesRegistry | null
  row: RowTokens
  manufacturerIndex: ReadonlySet<string>
  /** 仅记录、不参与候选匹配的能力字段 */
  capabilityExtra: { tcr?: string; temperature?: string; voltage?: number }
  invalidVoltage?: boolean
  specParts: string[]
  packageCandidates: PackageCandidate[]
}

/** Explicit input size recognition is not a resistor power/series capability. */
const oldChipCodes: ReadonlySet<string> = new Set(
  RESISTOR_PACKAGE_TOKENS.filter((code) => code !== '01005')
)
const mlccChipCodes: ReadonlySet<string> = new Set(MLCC_PACKAGE_TOKENS)
export function isInputPackageCode(category: PartCategory, value: string): boolean {
  return (category === 'mlcc' ? mlccChipCodes : oldChipCodes).has(value)
}

/** 进入 specText 的字段（TCR / 温度 / 耐压仅记录、不参与候选匹配，不进入） */
const SPEC_TEXT_FIELDS: ReadonlySet<string> = new Set([
  'value',
  'package',
  'dielectric',
  'tolerance',
  'power',
  'current',
  'dcr'
])

/** 记录审计项；可确认片段同时进入 specText（metadata / ignore / 未接入 capability 不进入） */
export function recordItem(
  draft: Draft,
  kind: ClassificationKind,
  field: string,
  raw: string
): void {
  draft.c.items.push({ kind, field, raw })
  if ((kind === 'STRUCTURAL' || kind === 'CAPABILITY') && SPEC_TEXT_FIELDS.has(field)) {
    draft.specParts.push(raw)
  }
}
