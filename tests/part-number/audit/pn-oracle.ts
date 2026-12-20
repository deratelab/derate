/**
 * 料号期望值 oracle —— 独立于被测 parser / generator。
 *
 * ## 独立性声明（重要）
 *
 * 本模块**不 import** `src/` 下任何 parser / generator（`parser.ts`、旧电阻生成/展开实现、
 * `search-query.ts` 均不在依赖内）。期望料号只由以下权威依据推导：
 *
 * 1. 已冻结的 GR/AG 命名规则
 *    （docs/architecture.md#resistor-input-boundaries 与 `src/domain/part-number/rules/resistor/index.definitions.ts`
 *     所固化的结构：`(GR|AG) + 封装码 + 精度码 + 阻值码 + 包装码 + G00`）；
 * 2. 封装参数表（SPQ 包装码、额定功率）——本模块内以独立常量表重述，
 *    并由 `pn-cases.private.spec.ts` 的交叉校验用例与 `src/domain/part-number/package-config.ts` 对齐，
 *    避免两处静默漂移。
 *
 * 因此「expectedPn 由被测实现反推」这一风险被排除：oracle 的输入是描述中**显式**的
 * 封装 / 阻值 / 精度文本，输出是与实现无关的编码结果；原始数据料号只作为一致性证据。
 */

import type { DescObservation, PnBreakdown } from './types'

/** GR/AG 命名规则允许的封装码（冻结规则枚举，注意不含 0100） */
export const ORACLE_GR_SIZES: readonly string[] = [
  '0105',
  '0201',
  '0402',
  '0603',
  '0805',
  '1206',
  '1210',
  '1812',
  '2010',
  '2512'
]

/** SPQ 包装码（独立表，T + SPQ） */
export const ORACLE_SPQ_BY_SIZE: Readonly<Record<string, string>> = {
  '0100': 'B',
  '0105': 'B',
  '0201': 'B',
  '0402': 'A',
  '0603': '5',
  '0805': '5',
  '1206': '5',
  '1210': '5',
  '1812': '4',
  '2010': '4',
  '2512': '4'
}

/** 额定功率（独立表） */
export const ORACLE_POWER_BY_SIZE: Readonly<Record<string, string>> = {
  '0100': '1/32W',
  '0105': '1/32W',
  '0201': '1/20W',
  '0402': '1/16W',
  '0603': '1/10W',
  '0805': '1/8W',
  '1206': '1/4W',
  '1210': '1/2W',
  '1812': '3/4W',
  '2010': '3/4W',
  '2512': '1W'
}

/** 低阻值升档功率（独立表；仅 0805/1206） */
export const ORACLE_LOW_RESISTANCE_POWER: Readonly<Record<string, string>> = {
  '0805': '1/4W',
  '1206': '1/3W'
}

/** 低阻值阈值（Ω） */
export const ORACLE_LOW_RESISTANCE_THRESHOLD_OHM = 0.1

/** 精度码 → 精度文本（冻结映射） */
export const ORACLE_TOL_TEXT_BY_CODE: Readonly<Record<string, string>> = {
  D: '±0.5%',
  F: '±1%',
  G: '±2%',
  J: '±5%',
  K: '±10%'
}

/** 精度文本 → 精度码（ORACLE_TOL_TEXT_BY_CODE 的逆映射，仅含冻结码） */
export const ORACLE_TOL_CODE_BY_TEXT: Readonly<Record<string, string>> = Object.entries(
  ORACLE_TOL_TEXT_BY_CODE
).reduce<Record<string, string>>((acc, [code, text]) => {
  acc[text] = code
  return acc
}, {})

/** GR/AG 料号结构（与冻结规则同构，独立书写） */
export const ORACLE_GR_AG_PN_RE =
  /^(GR|AG)(0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)([DFGJK])(\d+[RKM]?\d*)(T)([45ABDE])(G)(\d{2})$/

/** 数值 → 字符串（清洗浮点噪音后去尾零） */
function numberToString(value: number): string {
  return String(parseFloat(value.toPrecision(15)))
}

/**
 * 阻值码 → Ω（冻结语义：R/K/M 夹在数字之间作小数点，位于末尾作纯乘数；3/4 位纯数字为乘幂码）。
 */
export function valueCodeToOhm(code: string): number {
  const upper = code.toUpperCase()
  if (upper.includes('R')) {
    const replaced = upper.replace(/R/g, '.')
    const val = parseFloat(replaced.startsWith('.') ? `0${replaced}` : replaced)
    return Number.isNaN(val) ? 0 : val
  }
  if (/^\d+M\d+$/.test(upper)) return parseFloat(upper.replace('M', '.')) * 1e6
  if (/^\d+M$/.test(upper)) return parseFloat(upper.replace('M', '')) * 1e6
  if (/^\d+K\d+$/.test(upper)) return parseFloat(upper.replace('K', '.')) * 1e3
  if (/^\d+K$/.test(upper)) return parseFloat(upper.replace('K', '')) * 1e3
  const num = parseInt(upper, 10)
  if (Number.isNaN(num)) return 0
  if (upper.length <= 3 && num < 100) return num
  const mant = Math.floor(num / 10)
  const exp = num % 10
  return mant * Math.pow(10, exp)
}

/**
 * Ω → 阻值码（valueCodeToOhm 的逆，冻结语义）。
 * 不变量：`valueCodeToOhm(ohmToValueCode(x)) === x`（由自洽用例覆盖）。
 */
export function ohmToValueCode(ohm: number): string {
  if (ohm === 0) return '0R'
  const abs = Math.abs(ohm)

  if (abs < 1) {
    // 0R + 小数位（去掉尾部零，保留有效位）
    const digits = ohm.toFixed(6).split('.')[1] ?? ''
    const trimmed = digits.replace(/0+$/, '')
    return `0R${trimmed}`
  }

  if (abs < 10) {
    const s = numberToString(ohm)
    return s.includes('.') ? s.replace('.', 'R') : `${s}R`
  }

  if (abs < 1000) {
    const s = numberToString(ohm)
    return s.includes('.') ? s.replace('.', 'R') : `${s}R`
  }

  if (abs < 1e6) {
    const k = numberToString(ohm / 1000)
    return k.includes('.') ? k.replace('.', 'K') : `${k}K`
  }

  const m = numberToString(ohm / 1e6)
  return m.includes('.') ? m.replace('.', 'M') : `${m}M`
}

/** 解码 GR/AG 料号；结构不符返回 null */
export function decodePn(pn: string): PnBreakdown | null {
  const normalized = pn.trim().toUpperCase()
  const match = normalized.match(ORACLE_GR_AG_PN_RE)
  if (!match) return null
  const [, series, size, tolCode, valueCode, packingPrefix, spqCode] = match
  return {
    pn: normalized,
    series: series === 'AG' ? 'AG' : 'GR',
    size,
    tolCode,
    tolText: ORACLE_TOL_TEXT_BY_CODE[tolCode],
    valueCode,
    resistance: valueCodeToOhm(valueCode),
    packaging: `${packingPrefix}${spqCode}`
  }
}

/** 编码输入 */
export interface PnEncodeInput {
  series: 'GR' | 'AG'
  size: string
  tolText: string
  resistance: number
}

/**
 * 由「系列 + 封装 + 精度文本 + 阻值」编码出 GR/AG 料号。
 * 封装不在冻结规则集合内、或精度文本无冻结码时返回 null（不猜测、不降级）。
 */
export function encodePn(input: PnEncodeInput): string | null {
  if (!ORACLE_GR_SIZES.includes(input.size)) return null
  const tolCode = ORACLE_TOL_CODE_BY_TEXT[input.tolText]
  if (!tolCode) return null
  const spq = ORACLE_SPQ_BY_SIZE[input.size]
  if (!spq) return null
  return `${input.series}${input.size}${tolCode}${ohmToValueCode(input.resistance)}T${spq}G00`
}

/** 额定功率文本（唯一权威来源为封装配置表；本模块独立重述） */
export function oraclePower(size: string, resistance: number): string {
  const low = ORACLE_LOW_RESISTANCE_POWER[size]
  if (low && resistance < ORACLE_LOW_RESISTANCE_THRESHOLD_OHM) return low
  return ORACLE_POWER_BY_SIZE[size] ?? ''
}

/** 带单位阻值文本（`1.4KΩ` / `5.1Ω` / `0Ω` / `2MΩ`） */
export function formatOhmWithUnit(ohm: number): string {
  if (ohm === 0) return '0Ω'
  const abs = Math.abs(ohm)
  if (abs < 1000) return `${numberToString(ohm)}Ω`
  if (abs < 1e6) return `${numberToString(ohm / 1000)}KΩ`
  return `${numberToString(ohm / 1e6)}MΩ`
}

/** 裸阻值文本（`14K` / `10` / `470` / `2.2` / `0`） */
export function formatBareValue(ohm: number): string {
  const abs = Math.abs(ohm)
  if (abs >= 1e6) return `${numberToString(ohm / 1e6)}M`
  if (abs >= 1e3) return `${numberToString(ohm / 1000)}K`
  return numberToString(ohm)
}

/** `ohm` 后缀写法的数值文本（`1` / `1.5` / `24K` / `178K` / `2.2`） */
export function formatOhmSuffixValue(ohm: number): string {
  const abs = Math.abs(ohm)
  if (abs >= 1e3) return `${numberToString(ohm / 1000)}K`
  return numberToString(ohm)
}

/**
 * 自带单位尾码的数值文本（`100R` / `2.2R` / `18R` / `1K` / `2.55K` / `1.47M` / `0R`）。
 * 用于「值|精度|封装|功率」这类不带独立单位词的形态（真实数据即 `18R` / `1K`）。
 */
export function formatUnitTailValue(ohm: number): string {
  const abs = Math.abs(ohm)
  if (abs >= 1e6) return `${numberToString(ohm / 1e6)}M`
  if (abs >= 1e3) return `${numberToString(ohm / 1000)}K`
  return `${numberToString(ohm)}R`
}

/** 裸精度文本（去掉 `±`，`±1%` → `1%`） */
export function formatToleranceBare(tolText: string): string {
  return tolText.replace(/±/g, '')
}

/** 陶瓷/合金描述族使用的阻值文本（≥1k 用 K，其余用 Ω） */
export function formatCeramicValue(ohm: number): string {
  const abs = Math.abs(ohm)
  if (abs >= 1000) return `${numberToString(ohm / 1000)}K`
  return `${numberToString(ohm)}Ω`
}

/** 引号字符（真实数据存在 `"RES,..."` 形态） */
const QUOTE_RE = /["'“”]/g

/** 描述归一化：去引号、全角分隔符统一（不改变任何数值/单位语义） */
function normalizeDesc(desc: string): string {
  return desc.replace(QUOTE_RE, ' ').replace(/[，、]/g, ',').replace(/；/g, ';').replace(/[（(]/g, ' ')
}

/** CJK 字符（中文词从不构成阻值/封装/精度 token，可安全剥离） */
const CJK_RE = /[\u4e00-\u9fff]/g

/**
 * 单位重复书写折叠（真实数据存在 `3.6ohmohm` / `137Kohmohm` 这类重复单位写法）：
 * 当后缀由两个大小写不敏感相等的半段构成时，取前半段。规则与任何具体行无关。
 */
function collapseDuplicatedUnit(rest: string): string {
  if (rest.length % 2 !== 0) return rest
  const half = rest.length / 2
  const first = rest.slice(0, half)
  const second = rest.slice(half)
  return first.toLowerCase() === second.toLowerCase() ? first : rest
}

/** 单位后缀 → 倍率（毫欧只识别小写 m，避免与兆欧混淆） */
function unitFactor(raw: string): number | null {
  const rest = collapseDuplicatedUnit(raw)
  if (rest === 'm') return 1e-3
  if (/^m(Ω|ohm|Ohm|OHM|R)$/.test(rest)) return 1e-3
  const upper = rest.toUpperCase()
  if (upper === 'M' || upper === 'MΩ' || upper === 'MOHM') return 1e6
  if (upper === 'KΩ' || upper === 'KOHM' || upper === 'K') return 1e3
  if (upper === 'Ω' || upper === 'OHM' || upper === 'R') return 1
  return null
}

/** 单 token 阻值读取（按优先级：带单位 → RKM 内嵌 → R 前缀 → 纯数字） */
function readTokenOhm(token: string, allowBareNumber: boolean): number | null {
  const unitMatch = token.match(/^(\d+(?:\.\d+)?)(.+)$/)
  if (unitMatch) {
    const factor = unitFactor(unitMatch[2])
    if (factor !== null) return parseFloat(unitMatch[1]) * factor
  }
  const rkm = token.match(/^(\d+)([KMkm])(\d+)$/)
  if (rkm) return parseFloat(`${rkm[1]}.${rkm[3]}`) * (rkm[2].toUpperCase() === 'K' ? 1e3 : 1e6)
  const rCode = token.match(/^(\d+)[Rr](\d+)$/)
  if (rCode) return parseFloat(`${rCode[1]}.${rCode[2]}`)
  const rLead = token.match(/^[Rr](\d{1,3})$/)
  if (rLead) return parseFloat(`0.${rLead[1]}`)
  if (allowBareNumber && /^\d+(?:\.\d+)?$/.test(token)) return parseFloat(token)
  return null
}

/** 独立描述观测用：GR 合法封装 + 0100（描述侧合法 EIA 写法） */
const OBSERVABLE_SIZES: readonly string[] = [...ORACLE_GR_SIZES, '0100']

/**
 * EIA 五位写法 `01005`（与 0100/0105 同封装）。描述侧观测归一到 `0100`：
 * 该形态不是冻结 GR 封装码，因此可被审计判定为「不可编码/冲突」，而不是被静默忽略。
 */
const DESC_SIZE_5DIGIT_RE = /(?:^|[^0-9A-Za-z])R?(01005)(?![0-9])/

/** 封装候选正则：要求左侧为分隔符/串首，允许单个 R 前缀（`R0201`） */
const DESC_SIZE_RE = new RegExp(
  `(?:^|[^0-9A-Za-z])R?(${[...OBSERVABLE_SIZES]
    .sort((a, b) => b.length - a.length)
    .join('|')})(?![0-9])`
)

/**
 * 从真实描述中**独立**读出「封装 / 阻值 / 精度」。
 *
 * 约束：与实现无关的窄规则；读不出即返回 null（由审计裁决为 UNRESOLVED），不猜测。
 * - 封装：分隔符/串首左侧且允许单个 `R` 前缀，避免命中 `RC0201FR` 内部数字；
 * - 阻值：按 token 优先级读取，纯数字仅在描述中存在独立单位词（`OHM`/`ohm`/`Ω`）时接受；
 * - 精度：描述内第一个 `%` 前缀数字，统一为 `±X%`。
 */
export function readDescObservation(desc: string): DescObservation {
  const normalized = normalizeDesc(desc)

  const fiveDigitSize = normalized.match(DESC_SIZE_5DIGIT_RE)
  const sizeMatch = normalized.match(DESC_SIZE_RE)
  const sizeToken = fiveDigitSize
    ? fiveDigitSize[0].replace(/^[^0-9A-Za-z]/, '')
    : sizeMatch
      ? sizeMatch[0].replace(/^[^0-9A-Za-z]/, '')
      : null
  const size = fiveDigitSize ? '0100' : sizeMatch ? sizeMatch[1] : null

  // 分隔符含 `-`：真实数据存在 `片式厚膜电阻器-0.5W-82ohm-+/-1%-1210` 这类短横分隔行；
  // `-` 不是任何数值/单位的一部分，拆分后逐 token 读取仍然只接受带单位或带单位词的阻值。
  const tokenSource = normalized.replace(CJK_RE, ' ')
  const tokens = tokenSource.split(/[\s,;|_-]+/).filter(Boolean)
  const hasUnitWord = tokens.some((t) => /^(OHM|ohm|Ohm|Ω)$/.test(t))

  let ohm: number | null = null
  let valueToken: string | null = null
  for (const token of tokens) {
    if (sizeToken && token === sizeToken) continue
    if (size && token === size) continue
    if (!/\d/.test(token)) continue
    const parsed = readTokenOhm(token, hasUnitWord)
    if (parsed === null) continue
    ohm = parsed
    valueToken = token
    break
  }

  const tolMatch = normalized.match(/(\d+(?:\.\d+)?)\s*%/)
  const tolerance = tolMatch ? `±${tolMatch[1]}%` : null

  return { size, sizeToken, ohm, valueToken, tolerance, tolToken: tolMatch ? tolMatch[0] : null }
}
