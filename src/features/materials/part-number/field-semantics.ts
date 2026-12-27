/**
 * 字段语义叶层：字段适用性、能力裁剪与请求字段投影的**唯一**实现。
 *
 * 边界：
 * - 叶层：只依赖 `types` / `request` / `capability-model` 的类型，不导入
 *   `module` / `fuzzy-search` / `spec-understanding` / evaluator / 品类注册表（AST 守护取证）；
 * - 只做「字段是否适用于该品类 + 空白/零值/正值门槛 + 请求字段拷贝」；
 *   文本语法、字段识别与来源政策仍归 parser / 品类字段能力 / 各入口；
 * - 输入值已由调用方解析；本层不新增单位或文本解析实现。
 */
import type { PartCategory, ParsedParam } from '@/domain/part-number/types'
import type {
  CapabilityRequest,
  CandidateRequest,
  RequestContext
} from '@/domain/part-number/request'

/** capability 字段名（与 `CapabilityRequest` 一一对应） */
export type CapabilityField = keyof CapabilityRequest

/**
 * 品类字段适用性（三品类唯一声明）。
 *
 * 新增字段时只在此表与 `CapabilityRequest` 声明两处维护，不再到多个入口重复裁剪。
 */
export const CAPABILITY_FIELD_APPLICABILITY: Readonly<
  Record<PartCategory, readonly CapabilityField[]>
> = {
  mcu: [],
  dcdc: [],
  ldo: [],
  charger: [],
  resistor: ['tolerance', 'power', 'voltage', 'temperature', 'tcr'],
  inductor: ['tolerance', 'dcrLimit', 'current', 'temperature', 'tcr'],
  mlcc: ['tolerance', 'voltage', 'temperature', 'tcr']
}

/** 能力字段来源（各入口已解析的值；缺省＝未输入） */
export interface CapabilityFieldSource extends CapabilityRequest {}

/** Parse 身份请求按参数名取首项；非法首项也保留，不能被后续有效值掩盖。 */
export function firstNamedParams(params: readonly ParsedParam[]): ParsedParam[] {
  const names = new Set<string>()
  return params.filter((param) => {
    if (names.has(param.name)) return false
    names.add(param.name)
    return true
  })
}

/** 单值门槛（既有口径）：tolerance 用 truthy，数值字段用 > 0，四维电流用非空对象 */
function capabilityValueOf(
  field: CapabilityField,
  source: CapabilityFieldSource
): CapabilityRequest[CapabilityField] | undefined {
  const value = source[field]
  if (value === undefined) return undefined
  if (field === 'tolerance') return value ? value : undefined
  if (field === 'current') {
    const current = value as CapabilityRequest['current']
    return current && Object.keys(current).length > 0 ? { ...current } : undefined
  }
  if (field === 'temperature' || field === 'tcr') return value
  return typeof value === 'number' && value > 0 ? value : undefined
}

/** 按品类裁剪 capability（功率仅电阻、DCR/电流仅电感、耐压按品类；温度/TCR 三品类共用） */
export function projectCapability(
  category: PartCategory,
  source: CapabilityFieldSource
): CapabilityRequest {
  const capability: CapabilityRequest = {}
  for (const field of CAPABILITY_FIELD_APPLICABILITY[category]) {
    const value = capabilityValueOf(field, source)
    if (value !== undefined) {
      ;(capability as Record<string, unknown>)[field] = value
    }
  }
  return capability
}

/**
 * 查询字段证据（结构上兼容 `SearchQuery`；本层不导入查询实现，保持叶层边界）。
 *
 * 文本识别、身份判定与系列登记仍由查询/分类层完成；这里只读取已确认字段。
 */
export interface QueryFieldEvidence extends CapabilityFieldSource {
  value?: number
  unitlessValue?: number
  package?: string
  dielectric?: string
  series?: string
  exactPartNumber?: string | null
  partNumberTokens: readonly string[]
  /** 文本相关度 token（自由文本入口提供；描述行走由调用方决定是否保留） */
  textTokens?: readonly string[]
}

/** 查询证据 → 请求字段（free-text 与描述行走共用；身份/系列是否采用由 options 决定） */
export interface QueryProjectionOptions {
  /** 调用方显式系列（覆盖查询内系列，不引入缺失系列） */
  series?: 'GR' | 'AG'
  /** 是否采用整串精确料号与料号 token（描述行走不使用来源 PN 身份） */
  includeIdentity: boolean
}

/** 查询证据 → 请求字段（唯一投影；文本 token 由调用方决定） */
export function projectQueryFields(
  category: PartCategory,
  query: QueryFieldEvidence,
  options: QueryProjectionOptions
): Omit<CandidateRequest, 'category' | 'textTokens'> {
  const fields: Omit<CandidateRequest, 'category' | 'textTokens'> = {
    capability: projectCapability(category, query)
  }
  if (query.unitlessValue !== undefined && query.value === undefined) {
    // 裸数字：Ω / kΩ / MΩ 多分支，每个分支独立接受约束校验（§3 边界）
    fields.coreValueBranches = [
      query.unitlessValue,
      query.unitlessValue * 1e3,
      query.unitlessValue * 1e6
    ]
  } else if (query.value !== undefined) {
    fields.coreValue = query.value
  }
  if (query.package) fields.package = query.package
  if (query.dielectric) fields.dielectric = query.dielectric
  const series = options.series ?? query.series
  if (series) fields.series = series
  if (options.includeIdentity) {
    if (query.exactPartNumber) fields.exactPartNumber = query.exactPartNumber
    if (query.partNumberTokens.length > 0) fields.partNumberTokens = [...query.partNumberTokens]
  }
  return fields
}

/** 入口身份/维度上下文 → 请求字段的公共尾部（品类投影之后调用） */
export function applyRequestContext(
  fields: Omit<CandidateRequest, 'category' | 'textTokens'>,
  context: RequestContext | null
): void {
  if (!context) return
  if (context.series && !fields.series) fields.series = context.series
  if (context.temperature) fields.capability.temperature = context.temperature
  if (context.tcr) fields.capability.tcr = context.tcr
  if (context.exactPartNumber) fields.exactPartNumber = context.exactPartNumber
  if (context.partNumberTokens && context.partNumberTokens.length > 0) {
    fields.partNumberTokens = [...context.partNumberTokens]
  }
}

/**
 * 分类证据（结构上兼容 `InputClassification`；本层不导入分类实现，避免反向依赖）。
 *
 * 分类入口已按上下文决定字段身份与降级方式；这里只做字段投影，不重新识别 token。
 */
export interface ClassificationEvidence {
  structural: {
    value?: number
    unitlessValue?: number
    package?: string
    dielectric?: string
    series?: string
  }
  capability: Omit<CapabilityFieldSource, 'dcrLimit'> & {
    dcr?: number
  }
  exactPartNumber: string | null
  partNumberTokens: readonly string[]
  textTokens: readonly string[]
}

/** 分类证据 → canonical 请求（替代 classification→SearchQuery→request 中转） */
export function projectClassificationRequest(
  category: PartCategory,
  evidence: ClassificationEvidence,
  series?: 'GR' | 'AG'
): CandidateRequest {
  // 只适配证据的命名/形状，字段门槛、裸值分支、身份拷贝复用唯一投影。
  return requestFromQuery(
    category,
    {
      ...evidence.structural,
      ...evidence.capability,
      dcrLimit: evidence.capability.dcr,
      exactPartNumber: evidence.exactPartNumber,
      partNumberTokens: evidence.partNumberTokens,
      textTokens: evidence.textTokens
    },
    { series, includeIdentity: true }
  )
}

/** 组装 canonical 请求（`category` / `textTokens` 是唯一由公共层补的槽） */
export function buildCandidateRequest(
  category: PartCategory,
  fields: Omit<CandidateRequest, 'category' | 'textTokens'>,
  textTokens: readonly string[]
): CandidateRequest {
  return {
    category,
    ...fields,
    textTokens: [...textTokens]
  }
}

/** SearchQuery → canonical 请求（free-text / 分类结果共用；文本 token 由调用方给定） */
export function requestFromQuery(
  category: PartCategory,
  query: QueryFieldEvidence,
  options: QueryProjectionOptions & { textTokens?: readonly string[] }
): CandidateRequest {
  return buildCandidateRequest(
    category,
    projectQueryFields(category, query, options),
    options.textTokens ?? query.textTokens ?? []
  )
}
