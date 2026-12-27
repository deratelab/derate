/**
 * 电感品类能力 —— 纯规格提取。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 边界：
 * - 只依赖 `@/utils/units` 叶 helper；**不**导入 facade、routing wrapper、治理工具或 Vue/UI；
 * - 该实现是电感规格提取的**唯一实现**：facade 与治理消费者读取同一实现；
 * - 提取语义逐字保留（含 mm 尺寸正则、精度文本、`dcr`/`satCurrent` 判据），不借迁移修复既有 DCR 数据缺口。
 */
import {
  normalizeSpecAtomWidth,
  parseCurrent,
  parseDcr,
  parseDcrValue,
  parseInductance
} from '@/shared/units/component-units'
import {
  parseCurrentField,
  type CurrentRequest,
  type RequestError
} from '@/domain/part-number/capability-model'

/** 电感结构化规格（SI：inductance=H、dcr=Ω、satCurrent=A） */
export interface InductorSpec {
  inductance: number // H
  package_?: string
  dcr?: number // Ω
  tolerance?: string
  satCurrent?: number // A
  raw: string
}

/** 从描述提取电感规格（与迁移前 `usePartMatch.extractInductorSpec` 逐字一致） */
export function extractInductorSpec(desc: string): InductorSpec | null {
  const raw = desc.trim()
  if (!raw) return null

  const inductance = parseInductance(raw)
  const pkg = parsePackage(raw)
  const dcr = parseDcr(raw)
  const satCurrent = parseCurrent(raw)
  const tolerance = parseTolerance(raw)

  return { inductance, package_: pkg, dcr, tolerance, satCurrent, raw }
}

/** 电感封装 mm 尺寸：完整保留两轴（可带第三轴）小数，仅接受 mm 形式 */
const MM_SIZE_PATTERN = /(\d+(?:\.\d+)?(?:\s*[x×]\s*\d+(?:\.\d+)?){1,2})\s*mm/i

function parsePackage(text: string, entireField = false): string {
  const value = text.trim()
  const match = value.match(MM_SIZE_PATTERN)
  if (!match || (entireField && (match.index !== 0 || match[0].length !== value.length))) return ''
  // An explicit package is a two-axis footprint; description evidence may retain a height.
  if (entireField && match[1].split(/[x×]/i).length !== 2) return ''
  return match[1].replace(/\s+/g, '')
}

function parseTolerance(text: string): string {
  return text.match(/±?\s*(\d+)\s*%/)?.[0]?.trim() || ''
}

/** 规格表单字段（与 `SpecFormState` 对应；`raw` 仅用于展示/来源快照，不参与判定） */
export interface InductorFormFields {
  /** 感值（如 10uH / 4.7uH / 100nH） */
  inductance: string
  /** 封装（如 3225 / 2.5×2.0mm） */
  package: string
  /** DCR（如 240mΩ） */
  dcr: string
  /** 精度（下拉纯文本，如 ±20%） */
  tolerance: string
  /** 电流（如 0.85A / Isat:2A / Isat 2A Irms 1.5A） */
  current: string
  /** 展示/来源快照文本（提交时的 desc；本函数不解析它） */
  raw: string
}

/** 电感表单结构化结果：spec + 电流四维解析 + 字段级冲突错误 */
export interface InductorFormSpec {
  spec: InductorSpec
  /** 电流字段四维（标签优先；无标签 → effective）；未输入时缺省 */
  current?: CurrentRequest
  /** 同维电流冲突等字段级请求错误（调用方按 requestErrors 终止判定，不静默丢弃） */
  errors: RequestError[]
}

/**
 * 表单核心感值字段的完整性边界：完整消费单一既有单位写法。
 *
 * 数值解释仍由 `parseInductance` 承担；负数、前后垃圾、重复/异值表达式
 * 不进入字段请求，也不取子串。
 */
const RE_INDUCTOR_FORM_CORE = /^\d+\.?\d*\s*(?:[μµu]H|mH|nH|H)$/i

/**
 * 规格表单字段 → 电感结构化规格（表单直接构造，不经 desc → extractSpec 回环）。
 *
 * 逐字段复用既有能力：感值/DCR/电压式数值解析、mm 封装正则、精度百分比文本；「电流」字段
 * 同时走既有四维标签规则（`parseCurrentField`，与 free-text 同一实现），标量 `satCurrent`
 * 仍按既有 fallback 只写 `effective`。
 *
 * 感值字段非空但不是完整单值时，不产生 coreValue；其它合法字段仍保留，
 * 由 form 入口统一报 INVALID_FORM_FIELD。
 */
export function specFromInductorFormFields(fields: InductorFormFields): InductorFormSpec {
  const current = parseCurrentField(fields.current)
  // U2：只对完整明确字段做有限全角字符等价读取；fields/source 与错误 raw 仍保留原文。
  const widthText = (value: string): string => normalizeSpecAtomWidth(value) ?? value
  const inductanceText = widthText(fields.inductance).trim()
  const parsedInductance =
    inductanceText && RE_INDUCTOR_FORM_CORE.test(inductanceText)
      ? parseInductance(inductanceText)
      : 0
  // 超长数字可被 parseFloat 提升为 Infinity；非有限值不是合法核心值。
  const inductance = Number.isFinite(parsedInductance) ? parsedInductance : 0
  return {
    spec: {
      inductance,
      package_: parsePackage(widthText(fields.package), true),
      dcr: parseDcrValue(fields.dcr),
      tolerance: parseTolerance(widthText(fields.tolerance)),
      satCurrent: parseCurrent(fields.current),
      raw: fields.raw
    },
    current: current.current,
    errors: current.errors
  }
}
