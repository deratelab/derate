import type { PartCategory, ParsedPart } from '@/domain/part-number/types'
import type { CatalogContext } from './catalog-context'
import type { SearchQuery } from './search-query'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { RequestError } from '@/domain/part-number/capability-model'
import type { BomFieldRole } from './bom-field-roles'
import type { ManufacturerId } from '@/domain/part-number/manufacturer-policy'

/** 统一理解意图（冻结 §2） */
export type SmartIntent = 'PN_ONLY' | 'DESCRIPTION_SPEC' | 'KEYWORD_SEARCH'

/** 明确特殊器件类型（不新增 PartCategory 枚举） */
export type UnsupportedDeviceKind = 'thermistor' | 'varistor'

/** 可回退/可诊断的规格字段（与 SearchQuery 的结构化字段对应） */
export type SpecFieldName =
  | 'value'
  | 'package'
  | 'tolerance'
  | 'power'
  | 'voltage'
  | 'dielectric'
  | 'dcr'
  | 'current'
  | 'series'
  | 'temperature'
  | 'tcr'

/** 字段来源：描述值 / PN 按字段回退（冻结 §3） */
export interface FieldOrigin {
  field: SpecFieldName
  source: 'description' | 'pn-fallback'
  /** 采用值的展示文本（原文片段或 PN 派生值） */
  display: string
  /** PN 回退时的来源 PN */
  partNumber?: string
  ruleVersion?: string
  reason?: 'missing-allowed-field'
  requestVersion?: 2
}

/** 诊断（只报告不掩盖；非法/歧义停止该描述规格匹配） */
export type SpecDiagnostic =
  | { kind: 'AMBIGUOUS_CATEGORY'; detail: string }
  | { kind: 'CROSS_CATEGORY_LABEL'; detail: string }
  | { kind: 'CATEGORY_CONFLICT_SOURCE_PN'; detail: string; description: PartCategory; partNumber: PartCategory }
  | { kind: 'FIELD_CONFLICT'; field: SpecFieldName; description: string; partNumber: string }
  | { kind: 'FIELD_SOURCE_DIFF'; field: SpecFieldName; description: string; partNumber: string }
  | { kind: 'PN_FALLBACK_CONFLICT'; field: SpecFieldName; values: string[] }
  | { kind: 'INVALID_FIELD'; field: SpecFieldName; detail: string }
  | { kind: 'MISSING_CORE_PARAMETER' }
  | { kind: 'UNCONFIRMED_PN'; detail: string }
  | { kind: 'SOURCE_MANUFACTURER_MISMATCH'; detail: string }
  /** 描述类别与调用方固定类别冲突（含 PN_ONLY 原件类别不符）→ 停止候选，不重标 */
  | { kind: 'FIXED_CATEGORY_CONFLICT'; required: PartCategory; detected: PartCategory | null; detail: string }
  /** 调用方显式系列条件与输入显式声明的系列冲突 → 停止，不静默覆盖 */
  | { kind: 'SERIES_CONDITION_CONFLICT'; required: string; declared: string; detail: string }
  /**
   * 有效 DESCRIPTION_SPEC 中未理解的附加文本。
   * 只报告，不作为候选硬过滤；原文保留。
   */
  | { kind: 'UNVERIFIED_RESIDUAL'; detail: string; tokens: string[] }
  /**
   * 显式来源料号陈述未确认（括号注记或 MPN 角色列）。
   * 仅保存原文／证据，不进目标请求、不补缺、不取得 SKU 证据、不自动确认。
   */
  | {
      kind: 'UNVERIFIED_SOURCE_PN'
      detail: string
      raw: string
      value: string
      label: string | null
    }
  /**
   * 明确的特殊器件类型（NTC/PTC 热敏电阻、热敏电阻、压敏电阻）。
   *
   * 普通电阻目录不覆盖这些器件：不生成普通电阻替代候选、不自动填写、不授予推荐。
   * 证据只来自描述/类别/规格文本中的明确器件名或类型词；PN、编号、数量、厂家、
   * 未知元数据与字母子串不作为类型推断（见 `detectUnsupportedDevice`）。
   */
  | {
      kind: 'UNSUPPORTED_DEVICE_TYPE'
      device: UnsupportedDeviceKind
      label: string
      /** 原始证据 token（保留原文） */
      evidence: string[]
      detail: string
    }
  /**
   * 电阻 TCR 暂不参与本次匹配（非阻断依据）。
   *
   * 合法／裸 ppm／格式未支持／缺值等 TCR 本身都不构成阻断、候选过滤、reference 原因、
   * 推荐限制或默认填写资格限制；这里只保留真实原文并说明“未参与”，不把旧
   * “非法 TCR 不能匹配”的警告继续呈现给用户。其他品类不走本诊断。
   */
  | { kind: 'TCR_NOT_APPLIED'; raw: string; detail: string }

/**
 * 未确认的来源料号证据（只读；不进入 `CandidateRequest`）。
 *
 * `from='labeled-note'` 来自共享层括号注记分段；`from='bom-mpn-field'` 来自 BOM
 * `manufacturerPartNumber` 角色列。
 */
export interface UnverifiedSourcePn {
  /** 来源原文片段（注记含标签；字段列仅值） */
  raw: string
  /** 注记标签（`创新料号`／`厂商料号`／`MPN`）；字段列或裸值为 null */
  label: string | null
  /** 料号字样原子 */
  value: string
  from: 'labeled-note' | 'bom-mpn-field'
  /** BOM 字段列名（`from='bom-mpn-field'` 时提供） */
  field?: string
}

/** 有界已识别属性（冻结 §5.1：输入陈述，不等于候选已合规） */
export interface RecognizedAttribute {
  key: 'smd' | 'lf' | 'tape' | 'rohs'
  raw: string
}

/** 来源 PN 身份（只读展示；catalog exact 不伪造 ParsedPart） */
export interface SourceIdentity {
  partNumber: string
  from: 'parser' | 'catalog-exact'
  manufacturer: string | null
  category: PartCategory | null
  series: string | null
  /** 原 PN 参数（parser params 或 catalog specs 投影） */
  params: { name: string; value: string }[]
}

/** 统一理解结果（纯函数输出；raw 完整保留） */
export interface SpecUnderstanding {
  raw: string
  intent: SmartIntent
  category: PartCategory | null
  /** 类别证据角色（冻结 §2.4/§2.5；调用方固定类别约束 `fixed`） */
  categoryEvidence: { from: 'description' | 'partNumber' | 'fixed' | 'none'; detail: string }
  /** 目标匹配请求（DESCRIPTION_SPEC 非空；PN_ONLY / KEYWORD_SEARCH 为 null） */
  request: CandidateRequest | null
  /** 请求侧错误（current 维度冲突 / 电压冲突等既有机制） */
  requestErrors: RequestError[]
  /** 未识别为结构化规格的剩余文本 token（未知词保留，现有文本相关度约束不变） */
  textTokens: string[]
  /**
   * 未理解的附加文本（有效 DESCRIPTION_SPEC 子集内由 `textTokens` 移入）。
   * 仅作未验证提示，不作为候选硬过滤；无有效规格／blocked 时仍走 `textTokens`。
   */
  residualTokens: string[]
  /** 未确认的显式来源料号证据（不进目标请求、不补缺、不自动确认） */
  unverifiedSourcePns: UnverifiedSourcePn[]
  fieldOrigins: FieldOrigin[]
  diagnostics: SpecDiagnostic[]
  attributes: RecognizedAttribute[]
  /** 输入中出现的完整 PN token（含整串） */
  sourcePartNumbers: string[]
  /**
   * **全部**明确来源 PN 证据（确认 + 未确认；大小写去重、保持出现顺序）。
   *
   * 与 `sourcePartNumbers` 严格区分——后者是「可靠身份」集合，只能用于字段补缺；
   * 原件**唯一性判定**必须看本集合。未确认来源 PN 不升级为可靠身份，
   * 但也不得因未确认而从歧义前件中消失，否则「可靠 PN + 未知来源 PN 并存」会被误判为唯一。
   */
  allSourcePartNumbers: string[]
  /** 来源 PN 身份（PN_ONLY 非空） */
  sourceIdentity: SourceIdentity | null
  /** 来源厂家词（描述中的厂家词；不限制目标候选） */
  sourceManufacturer: { raw: string; id: ManufacturerId | null } | null
  /** 描述规格匹配被诊断停止（不宽泛生成候选） */
  blocked: boolean
  blockReason: string | null
}

/**
 * 理解入口的可选调用方约束（三专业页 fixed fuzzy 复用）。
 * 省略时行为与 A 卡默认调用**完全一致**。
 */
export interface SpecUnderstandingOptions {
  /** 显式 Catalog 视图（调用方装配；本层不再回退随包库） */
  catalog: CatalogContext
  /**
   * 调用方固定的专业类别约束（仅 `CategorySelectionPanel` 传 `fixedCategory` 时提供）。
   * 进入理解过程（类别判定与描述行走），不篡改 raw、不事后重标；与描述明确的
   * 跨类核心量冲突时给可读诊断并停止候选（冻结 §2.2）。
   */
  fixedCategory?: PartCategory
  /**
   * 调用方显式系列条件（仅电阻可见系列下拉；`''`＝不限，不引入系列约束）。
   * 输入文本已显式声明不同系列时报告冲突、不静默覆盖（冻结 §3）。
   */
  fixedSeries?: '' | 'GR' | 'AG'
  /**
   * BOM 行上下文（`manufacturerPartNumber` 角色列的全部来源 PN 证据）。
   *
   * `sourcePns` 中每个来源 PN 保留身份收集与跨类/歧义诊断（按字段补缺统一由
   * `input-understanding.ts` 的 `supplementBusinessInput` 承担）；未确认时仅保存原文／字段证据与
   * 「来源料号未验证」诊断，**不进目标请求、不补缺、不供类别判定、不取得 SKU 证据、不自动确认**
   * （§10.2.3）。多列**全部**参与、重复同身份归一，多个不同身份保留为多重来源证据（不取第一颗）。
   * 规格列与描述列由调用方按角色装配为文本。
   */
  bomContext?: {
    sourcePns?: readonly string[]
    sourcePnField?: string | null
    /**
     * 结构化规格列的角色与原文范围。token grammar 保持原样；范围只绑定字段及诊断，
     * 不通过标签内容恢复角色，也不把多 token 整格交给宽松数值解析器。
     */
    fieldSpans?: readonly BomSpecFieldSpan[]
  }
}

/** 结构化列在装配原文中的范围；角色由列身份给出，范围仅绑定原文与诊断。 */
export interface BomSpecFieldSpan {
  role: BomFieldRole
  start: number
  valueStart: number
  end: number
}
export type InputParsePort = (partNumber: string, category?: PartCategory) => ParsedPart | null

export function emptyQuery(): SearchQuery {
  return {
    exactPartNumber: null,
    crossCategoryPartNumber: null,
    partNumberTokens: [],
    tokens: [],
    textTokens: [],
    requestErrors: []
  }
}

/** 字段展示名（按类别） */
export function specFieldLabel(field: SpecFieldName, category: PartCategory | null): string {
  if (field === 'value') {
    if (category === 'mlcc') return '容值'
    if (category === 'inductor') return '感值'
    return '阻值'
  }
  const labels: Record<Exclude<SpecFieldName, 'value'>, string> = {
    package: '封装',
    tolerance: '精度',
    power: '功率',
    voltage: category === 'mlcc' ? '耐压' : '电压',
    dielectric: '介质',
    dcr: 'DCR',
    current: '电流',
    series: '系列',
    temperature: '温度',
    tcr: 'TCR'
  }
  return labels[field]
}

/** 诊断人类可读文本（UI 展示） */
export function specDiagnosticText(diagnostic: SpecDiagnostic): string {
  switch (diagnostic.kind) {
    case 'AMBIGUOUS_CATEGORY':
      return diagnostic.detail
    case 'CROSS_CATEGORY_LABEL':
      return diagnostic.detail
    case 'CATEGORY_CONFLICT_SOURCE_PN':
      return diagnostic.detail
    case 'FIELD_CONFLICT':
      return `字段冲突：${specFieldLabel(diagnostic.field, null)} 采用描述值 ${diagnostic.description}（来源 PN 为 ${diagnostic.partNumber}）`
    case 'FIELD_SOURCE_DIFF':
      return `字段来源差异：${specFieldLabel(diagnostic.field, null)} 采用描述值 ${diagnostic.description}（来源 PN 为 ${diagnostic.partNumber}）`
    case 'PN_FALLBACK_CONFLICT':
      return `多个来源 PN 的${specFieldLabel(diagnostic.field, null)}不一致（${diagnostic.values.join('、')}）；不任取第一颗`
    case 'INVALID_FIELD':
      return `字段无效：${specFieldLabel(diagnostic.field, null)} ${diagnostic.detail}`
    case 'MISSING_CORE_PARAMETER':
      return '没有类别核心参数且不能可靠回退，不生成候选'
    case 'UNCONFIRMED_PN':
      return diagnostic.detail
    case 'SOURCE_MANUFACTURER_MISMATCH':
      return diagnostic.detail
    case 'FIXED_CATEGORY_CONFLICT':
      return diagnostic.detail
    case 'SERIES_CONDITION_CONFLICT':
      return diagnostic.detail
    case 'UNVERIFIED_RESIDUAL':
      return diagnostic.detail
    case 'UNVERIFIED_SOURCE_PN':
      return diagnostic.detail
    case 'UNSUPPORTED_DEVICE_TYPE':
      return diagnostic.detail
    case 'TCR_NOT_APPLIED':
      return diagnostic.detail
  }
}
