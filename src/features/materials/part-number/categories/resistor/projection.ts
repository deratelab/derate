/**
 * 电阻品类能力 —— typed 规格投影。
 *
 * 本模块持有电阻字段投影，module 仅分派；公共上下文尾部复用 field-semantics。
 *
 * 冻结契约：
 * - 裸值（`unitless && resistanceSpecified`）→ `coreValueBranches = [Ω, kΩ, MΩ]`（原顺序），显式单位不展开；
 * - 否则 `resistance > 0 || resistanceSpecified` → `coreValue = resistance`（0Ω 亦为有效值）；
 * - `package_` / `series` 仅 truthy（非空）时写回；typed 字段优先，`parsed.series` 只补缺；
 * - capability 仅投影 `tolerance`（truthy）与**显式输入**的 `power`（`> 0` 且 `powerSpecified !== false`）；
 * - `spec.raw` 不进入任何约束或文本 token。
 */
import { parsePower } from '@/shared/units/component-units'
import type { CategoryRequestFields } from '@/features/materials/part-number/category-contract'
import {
  applyRequestContext,
  firstNamedParams
} from '@/features/materials/part-number/field-semantics'
import type { RequestContext } from '@/domain/part-number/request'
import type { ParsedParam } from '@/domain/part-number/types'
import {
  extractResistorSpec,
  type ResistorSpec
} from '@/domain/part-number/categories/resistor/spec'

/** 电阻 typed 投影结果 */
export interface ResistorTypedProjection {
  coreValue?: number
  coreValueBranches?: number[]
  package?: string
  series?: 'GR' | 'AG'
  capability: {
    tolerance?: string
    power?: number
    /** 可选电压请求（V，B 卡）：只投影显式正值输入，空值不写回（避免把「未输入」变成约束） */
    voltage?: number
  }
}

/** 原始 typed spec + 入口上下文 → 电阻请求字段（唯一投影位置） */
export function projectResistorRequest(
  spec: ResistorSpec,
  context: RequestContext | null
): CategoryRequestFields {
  const fields: CategoryRequestFields = projectResistorTypedSpec(spec)
  applyRequestContext(fields, context)
  return fields
}

/** 原始 typed spec → 电阻请求分支字段 */
export function projectResistorTypedSpec(spec: ResistorSpec): ResistorTypedProjection {
  const projection: ResistorTypedProjection = { capability: {} }
  if (spec.unitless && spec.resistanceSpecified) {
    // 裸数字：Ω / kΩ / MΩ 多分支（§3 边界，原顺序）
    projection.coreValueBranches = [spec.resistance, spec.resistance * 1e3, spec.resistance * 1e6]
  } else if (spec.resistance > 0 || spec.resistanceSpecified) {
    projection.coreValue = spec.resistance
  }
  if (spec.package_) projection.package = spec.package_
  if (spec.series) projection.series = spec.series
  if (spec.tolerance) projection.capability.tolerance = spec.tolerance
  // §3 typed 输入边界：封装推导的 `power`（`powerSpecified === false`）不是用户输入，不进入请求；
  // 直接构造 spec 时缺省按 `power > 0` 处理（公开 pure API 显式提供的字段仍是其请求依据）。
  if (spec.power > 0 && spec.powerSpecified !== false) projection.capability.power = spec.power
  if (spec.voltage !== undefined && spec.voltage > 0) projection.capability.voltage = spec.voltage
  return projection
}

/** 单个 parser 参数解码结果（保持参数出现顺序，供请求投影与来源补缺共用） */
export type ResistorParamEntry =
  | { field: 'value'; display: string; spec: ResistorSpec }
  | { field: 'package'; display: string; value: string }
  | { field: 'tolerance'; display: string; value: string }
  | { field: 'power'; display: string; value: number }

/** 正式 parser 参数 → 有序字段条目（唯一读取实现；不猜字段、不扩语法） */
export function readResistorParamSequence(params: readonly ParsedParam[]): ResistorParamEntry[] {
  const entries: ResistorParamEntry[] = []
  for (const param of params) {
    const text = param.value?.trim() ?? ''
    if (!text) continue
    if (param.name === '阻值') {
      const spec = extractResistorSpec(text)
      if (spec && (spec.resistance > 0 || spec.resistanceSpecified)) {
        entries.push({ field: 'value', display: spec.resistance === 0 ? '0Ω' : text, spec })
      }
    } else if (param.name === '封装') {
      // parser 参数形如 \`1206 (3.2×1.6mm)\`：取前置 EIA 码（不新造封装形态）
      const code = text.match(/^\d{4,5}/)?.[0]
      if (code) entries.push({ field: 'package', display: code, value: code })
    } else if (param.name === '精度') {
      entries.push({ field: 'tolerance', display: text, value: text })
    } else if (param.name === '功率') {
      const power = parsePower(text)
      if (power > 0) entries.push({ field: 'power', display: text, value: power })
    }
  }
  return entries
}

/** parser 参数读取结果（首项优先，与既有 \`param(name)\` 语义一致） */
export interface ResistorParamFields {
  value?: { spec: ResistorSpec; display: string }
  package?: string
  tolerance?: string
  power?: { value: number; display: string }
}

export function readResistorParams(params: readonly ParsedParam[]): ResistorParamFields {
  const fields: ResistorParamFields = {}
  for (const entry of readResistorParamSequence(firstNamedParams(params))) {
    if (entry.field === 'value' && !fields.value) {
      fields.value = { spec: entry.spec, display: entry.display }
    } else if (entry.field === 'package' && !fields.package) fields.package = entry.value
    else if (entry.field === 'tolerance' && !fields.tolerance) fields.tolerance = entry.value
    else if (entry.field === 'power' && !fields.power) {
      fields.power = { value: entry.value, display: entry.display }
    }
  }
  return fields
}

/** parser 参数 → 电阻请求字段（Parse 入口；身份比较仍在调用方） */
export function projectResistorParams(
  params: readonly ParsedParam[],
  context: RequestContext | null
): CategoryRequestFields {
  const read = readResistorParams(params)
  const fields: CategoryRequestFields = { capability: {} }
  if (read.value) {
    if (read.value.spec.unitless) {
      fields.coreValueBranches = [
        read.value.spec.resistance,
        read.value.spec.resistance * 1e3,
        read.value.spec.resistance * 1e6
      ]
    } else {
      fields.coreValue = read.value.spec.resistance
    }
  }
  if (read.package) fields.package = read.package
  if (read.tolerance) fields.capability.tolerance = read.tolerance
  if (read.power !== undefined) fields.capability.power = read.power.value
  applyRequestContext(fields, context)
  return fields
}
