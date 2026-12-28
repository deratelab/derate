/**
 * GiantOhm GR 普通档封装 MWV（最大工作电压）参考 —— B 卡有界来源表 + 单一判定入口。
 *
 * 唯一来源：`QA-SP-001 GR Version N`（仓库既有用户提供官方 PDF，
 * `evidence/part-number/legacy-admission/pilot/GR0603F10KT5G00/GR_QA-SP-001_GeneralPurposeThickFilmChipResistors-N-20250919.pdf`，
 * SHA-256 `e5e0b629d19f19c3af9a196ee037614143dd328ce950fc8fc64c229c58594d3b`）：
 * 印刷页 1 CHARACTERISTICS 及表下注定义 + 页 2 RATED VOLTAGE。
 *
 * 边界（`GIANTOHM_VOLTAGE_REFERENCE_CONTRACT_FREEZE.md` §2）：
 * - 本表是**系列规格参考**，不证明 exact SKU 存在/可制造/库存，也不修改 Catalog/PN/parser 返回；
 * - **只**覆盖上表 10 个 GR 普通档封装；没有未知封装默认 200V，不借用 MOV / DWV 列；
 * - 只承接「普通档」：定制品（S）、0Ω jumper、低阻、非 GR 身份、官方表未列精度档（G/K）一律不确认；
 * - 本模块只提供**一个数值表 + 一个判定入口**：不新增通用规则系统、profile 配置或 store。
 */
import type { PartCategory, PartDatabaseEntry } from '../../types'
import { extractResistorSpec } from './spec'
import { resolveManufacturerId } from '../../manufacturer-policy'
import { GR_TOLERANCE_RUNTIME } from '../../rules/resistor/gr-tolerance'
import { normalizeSize, parsePower } from '@/shared/units'
import { parseBusinessPartNumber } from '../../rule-core/business-parser'
import { resolveGiantohmResistorSeries } from '../../rule-core/capabilities'

import { GR_MWV_SOURCE, GR_MWV_TABLE } from './gr-voltage-table'
export { GR_MWV_SOURCE, GR_MWV_TABLE, type GrMwvRow } from './gr-voltage-table'

/** 官方精度码 → 精度文本（复用共享映射，不另立码表） */
const TOL_TEXT_BY_CODE: Readonly<Record<string, string>> = GR_TOLERANCE_RUNTIME

/** 资格判定结果：确认 → 封装 MWV；无法确认 → 明确原因（调用方据此显示「电压未验证」） */
export type GrVoltageScopeResult =
  | { ok: true; size: string; mwvV: number; source: string }
  | { ok: false; reason: string }

/** 判定所需的最小候选身份（不读请求侧、不读当前表单） */
export interface GrVoltageScopeCandidate {
  category: PartCategory
  manufacturer: string
  partNumber: string
  /** 候选登记的额定功率文本（普通档校验用；缺失视为无法确认） */
  numeric?: PartDatabaseEntry['numeric']
  powerText?: string
  sizeText?: string
  resistanceText?: string
  toleranceText?: string
  seriesText?: string
}

/** GR 编码尾部特性位：`[GS]` 后必须紧跟两位 TCR，才视为已确认的 GR 结构 */
const GR_FEATURE_TAIL = /([GS])\d{2}$/

/**
 * 单一的 GR 封装 MWV 资格判定入口。
 *
 * 全部结论来自**候选实际身份**：类别 + `resolveManufacturerId`(=giantohm) + 正式提取器解析出的
 * GR 系列/封装/精度/阻值 + GR 尾部特性位 + 普通档额定功率。任一环节无法确认即 `ok:false`，
 * 不猜、不回退到默认电压、不把请求侧输入当作身份。
 */
export function resolveGiantohmGrVoltageScope(
  candidate: GrVoltageScopeCandidate
): GrVoltageScopeResult {
  if (candidate.category !== 'resistor') return { ok: false, reason: '非电阻类别' }
  if (resolveManufacturerId(candidate.manufacturer, 'resistor') !== 'giantohm') {
    return { ok: false, reason: '非 GiantOhm 鼎声身份' }
  }

  const parsed = parseBusinessPartNumber({
    kind: 'parse',
    partNumber: candidate.partNumber,
    category: 'resistor'
  })
  const unique = parsed.status === 'matched' && parsed.complete ? parsed.matches[0] : undefined
  if (!unique || resolveManufacturerId(unique.manufacturer, 'resistor') !== 'giantohm') {
    return { ok: false, reason: '完整 GR 料号身份无法确认' }
  }
  const spec = extractResistorSpec(candidate.partNumber)
  if (!spec || spec.series !== 'GR') {
    return { ok: false, reason: '非 GR 工业级标准料号身份' }
  }
  if (candidate.sizeText) {
    const registeredSize = normalizeSize(candidate.sizeText)
    const isConfirmed0105Display = spec.package_ === '0105' && registeredSize === '01005'
    if (!isConfirmed0105Display && registeredSize !== normalizeSize(spec.package_)) {
      return { ok: false, reason: '登记封装与 GR 料号冲突' }
    }
  }
  if (candidate.numeric) {
    if (candidate.numeric.resistanceOhm !== spec.resistance) {
      return { ok: false, reason: '登记阻值与 GR 料号冲突或无法确认' }
    }
  } else if (candidate.resistanceText) {
    const registered = extractResistorSpec(candidate.resistanceText)
    if (!registered?.resistanceSpecified || registered.resistance !== spec.resistance) {
      return { ok: false, reason: '登记阻值与 GR 料号冲突或无法确认' }
    }
  }
  if (candidate.toleranceText && candidate.toleranceText.trim() !== spec.tolerance) {
    return { ok: false, reason: '登记精度与 GR 料号冲突或无法确认' }
  }
  if (candidate.seriesText && !/\bGR\b/i.test(candidate.seriesText)) {
    return { ok: false, reason: '登记系列与 GR 料号冲突或无法确认' }
  }
  const feature = GR_FEATURE_TAIL.exec(candidate.partNumber)?.[1]
  if (!feature) return { ok: false, reason: 'GR 尾部结构无法确认（特性位缺失）' }
  if (feature !== 'G') return { ok: false, reason: '定制品（非标准品 G 特性）不适用普通档参考' }

  const row = GR_MWV_TABLE.find((entry) => entry.size === spec.package_)
  if (!row) return { ok: false, reason: '该封装无受来源支持的 MWV' }

  const code = (Object.keys(TOL_TEXT_BY_CODE) as string[]).find(
    (key) => TOL_TEXT_BY_CODE[key] === spec.tolerance
  )
  if (!code) return { ok: false, reason: '精度无法确认' }
  const range = row.ranges.find((entry) => entry.code === code)
  if (!range) return { ok: false, reason: '该精度档不在受来源支持的普通档范围' }

  if (!spec.resistanceSpecified || !(spec.resistance > 0)) {
    return { ok: false, reason: '阻值身份无法确认（含 0Ω jumper / 未指定阻值）' }
  }
  if (spec.resistance < range.minOhm || spec.resistance > range.maxOhm) {
    return { ok: false, reason: '阻值超出该封装/精度档的来源范围' }
  }

  const power = candidate.numeric
    ? candidate.numeric.ratedPowerW
    : parsePower(candidate.powerText ?? '')
  if (!power) return { ok: false, reason: '额定功率缺失，无法确认普通档' }
  if (power !== parsePower(row.power)) {
    return { ok: false, reason: '额定功率非受来源支持的普通档' }
  }

  return { ok: true, size: row.size, mwvV: row.mwvV, source: GR_MWV_SOURCE }
}

/** 便捷入口：直接从库内/生成候选条目判定 */
export function resolveEntryVoltageScope(entry: PartDatabaseEntry): GrVoltageScopeResult {
  const series = entry.localCatalog ? resolveGiantohmResistorSeries(entry) : entry.series
  if (series === null) {
    return { ok: false, reason: '登记系列与 GR 料号冲突或无法确认' }
  }
  return resolveGiantohmGrVoltageScope({
    category: entry.category,
    manufacturer: entry.manufacturer,
    partNumber: entry.partNumber,
    numeric: entry.numeric,
    powerText: entry.specs?.power,
    sizeText: entry.specs?.size,
    resistanceText: entry.specs?.resistance,
    toleranceText: entry.specs?.tolerance,
    seriesText: series
  })
}
