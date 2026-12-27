/**
 * MLCC 品类能力 —— typed 规格投影。
 *
 * 本模块持有 MLCC 字段投影，module 仅分派；公共上下文尾部复用 field-semantics。
 *
 * 等价性：与迁移前 `module.ts` 内联分支逐条一致（`> 0` / truthy 判据不变，介质复用既有
 * 品类 spec 的 normalizeDielectricKey 编码 helper，不新增归一逻辑）。
 */
import { parseCapacitance, parseVoltage } from '@/shared/units/component-units'
import type { CategoryRequestFields } from '@/features/materials/part-number/category-contract'
import {
  applyRequestContext,
  firstNamedParams
} from '@/features/materials/part-number/field-semantics'
import type { RequestContext } from '@/domain/part-number/request'
import type { ParsedParam } from '@/domain/part-number/types'
import { normalizeDielectricKey, type MlccSpec } from './spec'

/** MLCC typed 投影结果（缺省字段不写回请求，避免把「未输入」变成约束） */
export interface MlccTypedProjection {
  coreValue?: number
  package?: string
  dielectric?: string
  capability: {
    tolerance?: string
    voltage?: number
  }
}

/** 原始 typed spec + 入口上下文 → MLCC 请求字段（唯一投影位置） */
export function projectMlccRequest(
  spec: MlccSpec,
  context: RequestContext | null
): CategoryRequestFields {
  const fields: CategoryRequestFields = projectMlccTypedSpec(spec)
  applyRequestContext(fields, context)
  return fields
}

/** 原始 typed spec → MLCC 请求分支字段 */
export function projectMlccTypedSpec(spec: MlccSpec): MlccTypedProjection {
  const projection: MlccTypedProjection = { capability: {} }
  if (spec.capacitance > 0) projection.coreValue = spec.capacitance
  if (spec.package_) projection.package = spec.package_
  if (spec.dielectric) projection.dielectric = normalizeDielectricKey(spec.dielectric)
  if (spec.tolerance) projection.capability.tolerance = spec.tolerance
  if (spec.voltage > 0) projection.capability.voltage = spec.voltage
  return projection
}

/** 单个 parser 参数解码结果（保持出现顺序） */
export type MlccParamEntry =
  | { field: 'value'; display: string; value: number }
  | { field: 'package'; display: string; value: string }
  | { field: 'tolerance'; display: string; value: string }
  | { field: 'voltage'; display: string; value: number }
  | { field: 'dielectric'; display: string; value: string }

/** 正式 parser 参数 → 有序字段条目（唯一读取实现） */
export function readMlccParamSequence(params: readonly ParsedParam[]): MlccParamEntry[] {
  const entries: MlccParamEntry[] = []
  for (const param of params) {
    const text = param.value?.trim() ?? ''
    if (!text) continue
    if (param.name === '容值') {
      const value = parseCapacitance(text)
      if (value > 0) entries.push({ field: 'value', display: text, value })
    } else if (param.name === '封装' || param.name === '封装代号') {
      entries.push({ field: 'package', display: text, value: text })
    } else if (param.name === '精度') {
      entries.push({ field: 'tolerance', display: text, value: text })
    } else if (param.name === '耐压') {
      const value = parseVoltage(text)
      if (value > 0) entries.push({ field: 'voltage', display: text, value })
    } else if (param.name === '介质') {
      entries.push({ field: 'dielectric', display: text, value: normalizeDielectricKey(text) })
    }
  }
  return entries
}

/** parser 参数读取结果（首项优先） */
export interface MlccParamFields {
  value?: { value: number; display: string }
  package?: string
  tolerance?: string
  voltage?: { value: number; display: string }
  dielectric?: string
}

export function readMlccParams(params: readonly ParsedParam[]): MlccParamFields {
  const fields: MlccParamFields = {}
  // 封装代号仅为来源补缺读取，不扩展 Parse 身份请求的原白名单。
  for (const entry of readMlccParamSequence(
    firstNamedParams(params).filter((param) => param.name !== '封装代号')
  )) {
    if (entry.field === 'value' && !fields.value) {
      fields.value = { value: entry.value, display: entry.display }
    } else if (entry.field === 'package' && !fields.package) fields.package = entry.value
    else if (entry.field === 'tolerance' && !fields.tolerance) fields.tolerance = entry.value
    else if (entry.field === 'voltage' && !fields.voltage) {
      fields.voltage = { value: entry.value, display: entry.display }
    } else if (entry.field === 'dielectric' && !fields.dielectric) fields.dielectric = entry.value
  }
  return fields
}

/** parser 参数 → MLCC 请求字段（Parse 入口；身份比较仍在调用方） */
export function projectMlccParams(
  params: readonly ParsedParam[],
  context: RequestContext | null
): CategoryRequestFields {
  const read = readMlccParams(params)
  const fields: CategoryRequestFields = { capability: {} }
  if (read.value) fields.coreValue = read.value.value
  if (read.package) fields.package = read.package
  if (read.tolerance) fields.capability.tolerance = read.tolerance
  if (read.voltage !== undefined) fields.capability.voltage = read.voltage.value
  if (read.dielectric) fields.dielectric = read.dielectric
  applyRequestContext(fields, context)
  return fields
}
