/**
 * 电感品类能力 —— typed 规格投影。
 *
 * 本模块持有电感字段投影，module 仅分派；公共上下文尾部复用 field-semantics。
 *
 * 冻结契约：
 * - `dcr` 只进 `capability.dcrLimit`（**不是** current 维度）；
 * - 已解析的 `parsed.current` 优先且**四维保持独立**（effective / rated / saturation / rms 不互相替代）；
 * - 仅当没有已解析标签维度时，标量 `satCurrent` 走 capability fallback 且**只写 `effective`**；
 * - 缺省字段不写回请求（未输入即不构成约束）；`spec.raw` 不进入任何约束或文本 token。
 */
import type { CurrentRequest } from '@/domain/part-number/capability-model'
import { currentDimensionLabel, parseCurrentAmps } from '@/domain/part-number/capability-model'
import type { CategoryRequestFields } from '@/features/materials/part-number/category-contract'
import {
  applyRequestContext,
  firstNamedParams
} from '@/features/materials/part-number/field-semantics'
import type { RequestContext } from '@/domain/part-number/request'
import { parseDcrValue, parseInductance } from '@/shared/units/component-units'
import type { ParsedParam, PartDatabaseEntry } from '@/domain/part-number/types'
import type { InductorSpec } from './spec'

/** 投影所需的最小已解析上下文（结构上兼容 `SearchQuery`） */
export interface InductorTypedContext {
  current?: CurrentRequest
}

/** 电感 typed 投影结果 */
export interface InductorTypedProjection {
  coreValue?: number
  package?: string
  capability: {
    tolerance?: string
    dcrLimit?: number
    current?: CurrentRequest
  }
}

/** 原始 typed spec + 入口上下文 → 电感请求字段（唯一投影位置） */
export function projectInductorRequest(
  spec: InductorSpec,
  context: RequestContext | null
): CategoryRequestFields {
  const fields: CategoryRequestFields = projectInductorTypedSpec(spec, context)
  applyRequestContext(fields, context)
  return fields
}

/** 原始 typed spec → 电感请求分支字段 */
export function projectInductorTypedSpec(
  spec: InductorSpec,
  parsed: InductorTypedContext | null
): InductorTypedProjection {
  const projection: InductorTypedProjection = { capability: {} }
  if (spec.inductance > 0) projection.coreValue = spec.inductance
  if (spec.package_) projection.package = spec.package_
  if (spec.tolerance) projection.capability.tolerance = spec.tolerance
  if (spec.dcr !== undefined && spec.dcr > 0) projection.capability.dcrLimit = spec.dcr

  const parsedCurrent = parsed?.current
  if (parsedCurrent && Object.keys(parsedCurrent).length > 0) {
    // 标签维度优先：四维原样保留，不被标量 fallback 覆盖
    projection.capability.current = { ...parsedCurrent }
  } else if (spec.satCurrent !== undefined && spec.satCurrent > 0) {
    // 面板「电流」为无修饰电流输入 → 仅 effective（不得当作 Isat/Irms/rated）
    projection.capability.current = { effective: spec.satCurrent }
  }
  return projection
}

/** 单个 parser 参数解码结果（保持出现顺序） */
export type InductorParamEntry =
  | { field: 'value'; display: string; value: number }
  | { field: 'package'; display: string; value: string }
  | { field: 'tolerance'; display: string; value: string }
  | { field: 'dcr'; display: string; value: number }
  | { field: 'current'; display: string; value: CurrentRequest }

// Keep one label when a structured column already identifies the DCR value.
export function dcrFieldAtom(text: string): string {
  return text
    .trim()
    .replace(/^(?:DCR|直流电阻)\s*[:：=]?\s*/i, '')
    .replace(/\s+(m?Ω)$/i, '$1')
}

export function parseDcrField(text: string): number | null {
  const value = parseDcrValue(dcrFieldAtom(text))
  return value > 0 ? value : null
}

/** Shared source diagnostic; a text zero or a missing DCR is not a catalog zero. */
export function inductorDcrWarning(
  entry: PartDatabaseEntry,
  invalidDcr = false
): 'zero-dcr' | 'invalid-dcr' | null {
  if (entry.category !== 'inductor') return null
  const value = entry.catalogInductorFacts?.dcrOhm
  if (
    invalidDcr ||
    (value !== undefined &&
      value !== null &&
      (typeof value !== 'number' || !Number.isFinite(value) || value < 0))
  )
    return 'invalid-dcr'
  return value === 0 ? 'zero-dcr' : null
}
export function readInductorDcr(entry: PartDatabaseEntry): number | null {
  if (entry.catalogInductorFacts !== undefined) {
    const value = entry.catalogInductorFacts.dcrOhm
    return value !== null && Number.isFinite(value) && value >= 0 ? value : null
  }
  if (entry.localCatalog) return null
  return parseDcrField(entry.specs.dcr ?? '')
}

/** Package is a two-dimensional footprint. A three-axis L×W×T rule fact must not become a hard package constraint. */
function isFootprintPackage(value: string): boolean {
  const normalized = value.trim()
  if (/^\d{4}$/.test(normalized)) return true
  const axes = normalized.split(/[×xX]/)
  return axes.length === 2 && axes.every((axis) => /^\s*\d+(?:\.\d+)?\s*(?:mm)?\s*$/i.test(axis))
}

/** 正式 parser 参数 → 有序字段条目（四维电流按已知标签名，不猜维度） */
export function readInductorParamSequence(params: readonly ParsedParam[]): InductorParamEntry[] {
  const entries: InductorParamEntry[] = []
  const current: CurrentRequest = {}
  for (const param of params) {
    const text = param.value?.trim() ?? ''
    if (!text) continue
    if (param.name === '电感量' || param.name === '感值') {
      const value = parseInductance(text)
      if (value > 0) entries.push({ field: 'value', display: text, value })
    } else if ((param.name === '尺寸' || param.name === '封装') && isFootprintPackage(text)) {
      entries.push({ field: 'package', display: text, value: text })
    } else if (param.name === '精度') {
      entries.push({ field: 'tolerance', display: text, value: text })
    } else if (param.name === 'DCR') {
      const value = parseDcrField(text)
      if (value !== null) entries.push({ field: 'dcr', display: text, value })
    } else {
      const dimension = currentDimensionLabel(param.name)
      if (!dimension || current[dimension] !== undefined) continue
      const amps = parseCurrentAmps(text)
      if (amps > 0) {
        current[dimension] = amps
        entries.push({
          field: 'current',
          display: text,
          value: { [dimension]: amps }
        })
      }
    }
  }
  return entries
}

/** parser 参数读取结果（首项优先） */
export interface InductorParamFields {
  value?: { value: number; display: string }
  package?: string
  tolerance?: string
  dcr?: number
  current?: CurrentRequest
}

export function readInductorParams(params: readonly ParsedParam[]): InductorParamFields {
  const fields: InductorParamFields = {}
  const first = firstNamedParams(params)
  const preferred = (primary: string, alias: string): ParsedParam | undefined =>
    first.find((param) => param.name === primary && param.value?.trim()) ??
    first.find((param) => param.name === alias)
  const selected = [
    preferred('电感量', '感值'),
    preferred('尺寸', '封装'),
    ...first.filter((param) => param.name === '精度' || param.name === 'DCR'),
    // 电流维度的旧策略为首个有效值；独立于标量参数的首项/别名优先级。
    ...params.filter((param) => currentDimensionLabel(param.name))
  ].filter((param): param is ParsedParam => param !== undefined)
  for (const entry of readInductorParamSequence(selected)) {
    if (entry.field === 'value' && !fields.value) {
      fields.value = { value: entry.value, display: entry.display }
    } else if (entry.field === 'package' && !fields.package) fields.package = entry.value
    else if (entry.field === 'tolerance' && !fields.tolerance) fields.tolerance = entry.value
    else if (entry.field === 'dcr' && fields.dcr === undefined) fields.dcr = entry.value
    else if (entry.field === 'current') {
      fields.current = { ...(fields.current ?? {}), ...entry.value }
    }
  }
  return fields
}

/** parser 参数 → 电感请求字段（Parse 入口；身份比较仍在调用方） */
export function projectInductorParams(
  params: readonly ParsedParam[],
  context: RequestContext | null
): CategoryRequestFields {
  const read = readInductorParams(params)
  const fields: CategoryRequestFields = { capability: {} }
  if (read.value) fields.coreValue = read.value.value
  if (read.package) fields.package = read.package
  if (read.tolerance) fields.capability.tolerance = read.tolerance
  if (read.dcr !== undefined) fields.capability.dcrLimit = read.dcr
  if (read.current) fields.capability.current = { ...read.current }
  applyRequestContext(fields, context)
  return fields
}
