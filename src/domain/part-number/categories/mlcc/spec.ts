/**
 * MLCC 品类能力 —— 纯规格提取。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 边界：
 * - 只依赖叶类型与 units helpers；**不**反向导入 module facade、routing wrapper 或 Vue/UI；
 * - 该实现是 MLCC 规格提取的**唯一实现**：`module.extractSpec` 与本目录出口同一份
 *   （保持单一实现，不保留平行匹配路径）；
 * - 提取语义逐字保留（含输入粒度、识别顺序与既有 ±1pF 缺口），不合并 search-query 的归一正则。
 */
import {
  fmtMlccSize,
  MLCC_PACKAGE_OPTIONS,
  normalizeSpecAtomWidth,
  parseCapacitance,
  parseCapacitanceValue,
  parseVoltage,
  parseVoltageValue
} from '@/shared/units'

/** MLCC 结构化规格（SI 统一：capacitance=F、voltage=V） */
export interface MlccSpec {
  /** 容值（F），如 100nF = 1e-7 */
  capacitance: number
  /** 耐压（V），如 50 */
  voltage: number
  /** 封装归一值（EIA）；仅接受现有 MLCC 封装识别集合 */
  package_: string
  /** 介质：C0G/X5R/X7R/Y5V/Z5U */
  dielectric: string
  /** 精度：±0.1pF/±0.25pF/±0.5pF/±1%/±5%/±10%/±20% */
  tolerance: string
  /** 原始描述 */
  raw: string
}

/**
 * 介质归一化：C0G(NP0) / NP0 / NPO / COG → C0G。
 *
 * 与 `normalizeDielectricKey` **不是**同一函数（输入粒度与用途不同，规划 §2 明确不合并）。
 */
export function normalizeMlccDielectric(d: string): string {
  const t = d.toUpperCase().replace(/\s+/g, '')
  if (t.includes('C0G') || t.includes('NP0') || t.includes('NPO') || t.includes('COG')) return 'C0G'
  if (t.includes('X7R')) return 'X7R'
  if (t.includes('X7T')) return 'X7T'
  if (t.includes('X6R')) return 'X6R'
  if (t.includes('X6T')) return 'X6T'
  if (t.includes('X5R')) return 'X5R'
  if (t.includes('X6S')) return 'X6S'
  if (t.includes('X7S')) return 'X7S'
  if (t.includes('X8R')) return 'X8R'
  if (t.includes('Y5V')) return 'Y5V'
  if (t.includes('Y5U')) return 'Y5U'
  if (t.includes('Z5U')) return 'Z5U'
  if (t.includes('U2J')) return 'U2J'
  return t
}

/** 已识别介质字段的归一化：C0G/NP0/NPO/COG → C0G；其余取大写。 */
export function normalizeDielectricKey(dielectric: string): string {
  const t = dielectric.toUpperCase().replace(/\s+/g, '')
  if (t.includes('C0G') || t.includes('NP0') || t.includes('NPO') || t.includes('COG')) return 'C0G'
  return t
}

/** 从描述中提取封装（EIA 或 metric → EIA） */
function extractSize(input: string | readonly string[], wholeToken = false): string {
  const fields = typeof input === 'string' ? [input] : input
  const findCode = (pattern: RegExp) =>
    fields
      .map((text) => {
        const match = text.match(pattern)
        return match && (!wholeToken || match[0] === text) ? match : null
      })
      .find((match): match is RegExpMatchArray => match !== null)
  const eia = findCode(new RegExp(`\\b(${MLCC_PACKAGE_OPTIONS.join('|')})\\b`))
  if (eia) return eia[1]
  // metric 码可能嵌在料号内（如 C1608X7R…），\b 在 \w 内不生效，故不加边界
  const metric = findCode(/(1005|1608|2012|3216|3225|5025|6432)/)
  if (metric) return fmtMlccSize(metric[1])
  return ''
}

/** 从描述中提取介质代码（归一化后返回） */
function extractDielectric(text: string): string {
  const t = text.toUpperCase()
  const codes = [
    'C0G',
    'NP0',
    'NPO',
    'COG',
    'X7R',
    'X7T',
    'X6R',
    'X6T',
    'X5R',
    'X6S',
    'X7S',
    'X8R',
    'X5V',
    'Y5V',
    'Y5U',
    'Z5U',
    'U2J'
  ]
  for (const c of codes) {
    if (t.includes(c)) return normalizeMlccDielectric(c)
  }
  return ''
}

/** 从描述中提取精度 */
function extractTolerance(input: string | readonly string[], includeSmallAbsolute = false): string {
  const fields = typeof input === 'string' ? [input] : input
  // The dedicated tolerance form offers source code A (±0.05pF). Keep it opt-in here so
  // free-text extraction does not broaden its historical interpretation of raw values.
  if (includeSmallAbsolute && fields.some((text) => /±\s*0\.05\s*pF/i.test(text))) return '±0.05pF'
  if (fields.some((text) => /±\s*0\.1\s*pF|0\.1\s*pF/i.test(text))) return '±0.1pF'
  if (fields.some((text) => /±\s*0\.25\s*pF|0\.25\s*pF/i.test(text))) return '±0.25pF'
  if (fields.some((text) => /±\s*0\.5\s*pF|0\.5\s*pF/i.test(text))) return '±0.5pF'
  const signed = fields.map((text) => text.match(/±\s*(\d+(?:\.\d+)?)\s*%/)).find(Boolean)
  if (signed) return `±${signed[1]}%`
  const unsigned = fields.map((text) => text.match(/(\d+(?:\.\d+)?)\s*%/)).find(Boolean)
  if (unsigned) return `±${unsigned[1]}%`
  return ''
}

/** 从描述提取 MLCC 规格 */
export function extractMlccSpec(desc: string): MlccSpec | null {
  const raw = desc.trim()
  if (!raw) return null

  const capacitance = parseCapacitance(raw)
  const voltage = parseVoltage(raw)
  const package_ = extractSize(raw)
  const dielectric = extractDielectric(raw)
  const tolerance = extractTolerance(raw)

  // 至少命中容值/封装/介质之一，否则视为非 MLCC 描述
  if (!capacitance && !package_ && !dielectric) return null

  return { capacitance, voltage, package_, dielectric, tolerance, raw }
}

/** 规格表单字段（与 `SpecFormState` 对应；`raw` 仅用于展示/来源快照，不参与判定） */
export interface MlccFormFields {
  /** 容值（如 100nF / 10uF / 100pF） */
  capacitance: string
  /** 封装（下拉 EIA 码；空＝不限） */
  package: string
  /** 精度（下拉纯文本，如 ±10% / ±0.1pF） */
  tolerance: string
  /** 耐压（如 50V / 16V / 1kV） */
  voltage: string
  /** 介质（下拉码，如 X7R / C0G） */
  dielectric: string
  /** 展示/来源快照文本（提交时的 desc；本函数不解析它） */
  raw: string
}

/**
 * 表单核心容值字段的完整性边界：完整消费单一既有单位写法。
 *
 * 数值解释仍由 `parseCapacitanceValue` 承担；负数、前后垃圾、重复/异值表达式
 * 不进入字段请求，也不取子串。
 */
const RE_MLCC_FORM_CORE = /^\d+(?:\.\d+)?\s*(?:pF|nF|μF|µF|uF|mF|F)$/i

/**
 * 规格表单字段 → MLCC 结构化规格（表单直接构造，不经 desc → extractSpec 回环）。
 *
 * 逐字段复用既有能力：容值/耐压解析、EIA↔metric 封装归一、介质码归一、精度文本；有效性与
 * `extractMlccSpec` 一致（容值/封装/介质至少命中一项，否则 null）。
 *
 * 容值字段非空但不是完整单值时，不产生 coreValue；其它合法字段仍保留，
 * 由 form 入口统一报 INVALID_FORM_FIELD。
 */
export function specFromMlccFormFields(fields: MlccFormFields): MlccSpec | null {
  // 字段身份由表单控件决定：只有容值字段能提供核心容值，只有精度字段能提供容差。
  // 不从容差回填容值，也不从容值文本推导容差。
  // U2：只对完整明确字段做有限全角字符等价读取；fields/source 与错误 raw 仍保留原文。
  const widthText = (value: string): string => normalizeSpecAtomWidth(value) ?? value
  const capacitanceText = widthText(fields.capacitance).trim()
  const capacitanceComplete = !capacitanceText || RE_MLCC_FORM_CORE.test(capacitanceText)
  const parsedCapacitance = capacitanceComplete ? parseCapacitanceValue(capacitanceText) : null
  // 超长数字可被 Number 提升为 Infinity；非有限值不是合法核心值。
  const capacitanceValid =
    capacitanceComplete && (parsedCapacitance === null || Number.isFinite(parsedCapacitance))
  const capacitance = capacitanceValid ? (parsedCapacitance ?? 0) : 0
  const voltage = parseVoltageValue(fields.voltage)
  const packageValue = widthText(fields.package).trim()
  const package_ = packageValue ? extractSize(packageValue, true) : ''
  const dielectric = extractDielectric(fields.dielectric)
  const tolerance = extractTolerance(widthText(fields.tolerance), true)
  if (capacitanceText && !capacitanceValid) {
    return { capacitance: 0, voltage, package_, dielectric, tolerance, raw: fields.raw }
  }
  if (!capacitance && !package_ && !dielectric) return null
  return { capacitance, voltage, package_, dielectric, tolerance, raw: fields.raw }
}
