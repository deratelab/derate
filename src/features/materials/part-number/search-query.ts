/**
 * 搜索查询解析：上下文感知 normalization / tokenization + 结构化约束识别
 *
 * 长期契约：docs/architecture.md#candidate-contract
 * - 查询解析与分隔符 normalization（保护合法料号、数值单位与规格内部符号）
 * - 三类别约束矩阵（hard structural / compatibility-capability / text relevance）
 *
 * 说明：本模块只服务模糊搜索路径，不改变解析、规格匹配与 BOM 的既有语义。
 */
import {
  CATEGORY_SYNONYMS,
  CURRENT_VALUE as A_VALUE,
  RE_RESISTOR_FORM_CORE,
  consumeCurrentLabel,
  extractResistorSpec,
  hasAmbiguousResistorSpecColumn,
  isGrAgPartNumberToken,
  isResistorSpecColumnShape,
  isTcrLabel,
  matchCategoryName,
  mergeCurrentRequest,
  normalizeDielectricKey,
  normalizeQueryTokens,
  normalizeSeriesToken,
  parseTcrRequest,
  parseTemperatureRequest,
  readResistorSpecColumn,
  resistorPackageAliasOf,
  type CurrentDimension,
  type CurrentRequest,
  type CurrentTokenState,
  type PartCategory,
  type PartDatabaseEntry,
  type RequestError,
  type TcrValue,
  type TemperatureRequest
} from '@/domain/part-number'
import {
  parseCapacitance,
  parseCurrent,
  parseDcr,
  parseInductance,
  parsePower,
  parseVoltage,
  normalizeSpecAtomWidth,
  normalizeToleranceExpression
} from '@/shared/units'

export { normalizeQueryTokens } from '@/domain/part-number'

/** EIA 封装码（含 GR 编码使用的 0100/0105） */
const EIA_SIZE = /^(?:01005|0100|0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)$/
/** MLCC only: 2220 is in the CCTC joint matrix; do not widen resistor/inductor package tokens. */
const MLCC_EIA_SIZE = /^(?:01005|0100|0105|0201|0402|0603|0805|1206|1210|1812|2010|2512|2220)$/
/** 电感封装：EIA 码、metric/mil 四位码、双轴 mm 尺寸表达式（可选 mm 后缀） */
const INDUCTOR_SIZE =
  /^(?:01005|0201|0402|0603|0805|1206|1210|1812|2010|2512|\d{4}|\d+(?:\.\d+)?(?:\s*[×x*]\s*\d+(?:\.\d+)?)\s*(?:mm)?)$/i

/** 电感尺寸 token → 封装约束：去掉空白与完整 mm 后缀，保留双轴数值表达式。 */
function inductorPackageToken(token: string): string {
  return token.replace(/\s+/g, '').replace(/mm$/i, '')
}
const TOL_PERCENT = /^[±+]?\s*\d+(?:\.\d+)?\s*%$/
const TOL_PF = /^[±+]?\s*\d+(?:\.\d+)?\s*pF$/i
const W_VALUE = /^(?:\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?)\s*m?W$/i
/** 感值 token：微前缀接受 u / µ(U+00B5) / μ(U+03BC) 三种等价写法 */
const H_VALUE = /^\d+(?:\.\d+)?\s*[pnu\u00b5\u03bcm]?H$/i
const OHM_VALUE = /^\d+(?:\.\d+)?\s*(?:m?Ω|ohm|[kKmM]?[Rr])$/i
/** 容值 token：微前缀同样接受三种写法 */
const F_VALUE = /^\d+(?:\.\d+)?\s*[pnu\u00b5\u03bcmk]?F$/i
const V_VALUE = /^\d+(?:\.\d+)?\s*k?V$/i
/** 形似电压但携带 DC/AC 等后缀（不支持格式 → 显式诊断，不静默当自由关键词） */
const VALUE_WITH_VOLTAGE_SUFFIX = /^\d+(?:\.\d+)?\s*k?V[A-Za-z]+$/i
const DIELECTRIC = /^(?:C0G|NP0|NPO|COG|X5R|X6R|X6S|X6T|X7R|X7S|X7T|X8R|Y5V|Y5U|Z5U|U2J)$/i
/** 完整 GR/AG 料号 token */
const PN_GAINSHENG = /^(?:GR|AG)\d{4}[0-9A-Z]{6,}$/

// ═══════════════════════════════════════════
// token 边界与型号污染防护（共享）
// ═══════════════════════════════════════════

/** PN 字样原子的基础字符集；百分号后缀另按完整型号形态限定。 */
const PN_ATOM_CHARS = /^[A-Za-z0-9._/-]+$/

/** 仅放行已有字母数字型号 stem 的单个百分比后缀，不将规格或备注升级为来源候选。 */
function hasPnAtomShape(value: string): boolean {
  if (PN_ATOM_CHARS.test(value)) return true
  const stem = value.match(/^([A-Za-z][A-Za-z0-9._/-]*)[-_/]\d+(?:\.\d+)?%$/)?.[1]
  return stem !== undefined && /\d/.test(stem) && !isSpecificationAtom(stem)
}

/**
 * 值是否为「PN 字样原子」：ASCII 字母与数字兼有，可含 `-._/` 或有界百分比后缀，且不是可识别规格单位表达式。
 *
 * 保守拒绝（含规格单位／空白／多值／嵌套）时整段保留为未理解残余——括号不构成隐藏已建模
 * 规格的豁免，也不把规格值升级为来源料号。
 */
export function isPnLikeAtom(value: string): boolean {
  if (!hasPnAtomShape(value)) return false
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return false
  if (isWholeResistanceValueToken(value)) return false
  if (parseCapacitance(value) > 0) return false
  if (parseInductance(value) > 0) return false
  if (parsePower(value) > 0) return false
  if (parseVoltage(value) > 0) return false
  if (parseCurrent(value) > 0) return false
  if (parseDcr(value) > 0) return false
  return true
}

/** Lexical source role only. Complete scalar/series/capability atoms keep their own roles. */
export function isPotentialSourcePnAtom(
  token: string,
  entries: readonly PartDatabaseEntry[] = []
): boolean {
  if (!hasPnAtomShape(token) || !/[A-Za-z]/.test(token) || !/\d/.test(token)) return false
  if (/^[-−–—－]/.test(token) || /^\d+\.\d+[Rr]\d+$/.test(token)) return false
  if (
    /(?:电阻|电阻器|电容|电感|resistor|capacitor|inductor|mlcc|cap|res|ind)[-−–—](?:$|[\s+\-−–—0-9])/i.test(
      token
    )
  )
    return false
  if (/^\d+(?:\.\d+)?[pnuµμmk]?[FH]$/i.test(token)) return false
  if (parseTcrRequest(token) || parseTemperatureRequest(token)) return false
  if (
    entries.some(
      (entry) => entry.series && normalizeSeriesToken(entry.series) === normalizeSeriesToken(token)
    )
  )
    return false
  return !isSpecificationAtom(token)
}

/** 复用完整字段语法；百分号后缀的 stem 不含百分号，因此不会递归拆解型号。 */
function isSpecificationAtom(token: string): boolean {
  return (['resistor', 'mlcc', 'inductor'] as const).some((category) => {
    return classifyToken(category, token, null, { allowBareUnitlessValue: false }) !== null
  })
}

/** 片段内每个空白分隔 token 都是 PN 字样原子（非空） */
export function allPnLikeAtoms(fragment: string): boolean {
  const tokens = fragment.split(/\s+/).filter((token) => token !== '')
  return tokens.length > 0 && tokens.every((token) => isPnLikeAtom(token))
}

/** 整 token 电阻规格形式（R 码 / RKM / 单位阻值；子串不算；1.2R2 不是合法 R 码） */

/** 未知「标签:值」前缀（取值部分做型号判定；已知规格标签由各分支自行处理） */
const UNKNOWN_LABEL_PREFIX = /^[A-Za-z\u4e00-\u9fa5]{1,10}\s*[:：=]\s*(.+)$/

/** 成对包裹符号（仅整段被包裹时去掉一层） */
const WRAPPING_PAIRS: readonly (readonly [string, string])[] = [
  ['(', ')'],
  ['（', '）'],
  ['"', '"'],
  ["'", "'"]
]

function stripWrapping(token: string): string {
  for (const [open, close] of WRAPPING_PAIRS) {
    if (
      token.length > open.length + close.length &&
      token.startsWith(open) &&
      token.endsWith(close)
    ) {
      return token.slice(open.length, token.length - close.length)
    }
  }
  return token
}

function labeledValueOf(token: string): string {
  return token.match(UNKNOWN_LABEL_PREFIX)?.[1]?.trim() ?? token
}

/** 整 token 是否为单一阻值核心写法（不含封装/精度/功率）；供共享理解层负值探测。 */
export function isWholeResistanceValueToken(token: string): boolean {
  return (
    RE_RESISTOR_FORM_CORE.test(token) &&
    !/^\d+(?:\.\d+)?$/.test(token) &&
    Number.isFinite(extractResistorSpec(token)?.resistance)
  )
}

/** 整 token 是否为可识别的电阻规格形式（供型号污染防护豁免） */
function isWholeResistorSpecForm(token: string): boolean {
  if (EIA_SIZE.test(token)) return true
  if (resistorPackageAliasOf(token)) return true
  if (TOL_PERCENT.test(token)) return true
  if (W_VALUE.test(token)) return true
  if (isWholeResistanceValueToken(token)) return true
  if (isGrAgPartNumberToken(token)) return true
  return PN_GAINSHENG.test(token)
}

/**
 * token 是否为**未知型号/PN 污染**（不得从中截取规格字段）。
 *
 * 判定对象覆盖四种写法：裸型号、`标签:型号`、`(标签:型号)`／`（标签:型号）` 包裹，
 * 以及包裹后的 `标签:型号`。命中条件：候选形态是 PN 字样原子，且不是整串可识别的
 * 电阻规格形式（封装／封装别名／精度／功率／R 码／RKM／单位阻值／GR-AG 正式料号）。
 * 命中时按未识别处理：不构造阻值/封装/功率/精度，原文保留为未验证残余
 * （如 `(宗匠料号:01.01.RE000402F390KX)` 不得再贡献 `0402`／`390K`／`1/16W`）。
 */
export function isModelNoiseToken(token: string): boolean {
  const trimmed = token.trim()
  const unwrapped = stripWrapping(trimmed)
  const candidates = [trimmed, unwrapped, labeledValueOf(trimmed), labeledValueOf(unwrapped)]
  for (const candidate of candidates) {
    if (!candidate) continue
    if (!isPnLikeAtom(candidate)) continue
    if (isWholeResistorSpecForm(candidate)) continue
    return true
  }
  return false
}

/** 解析出的搜索查询：结构化约束 + 文本 token */
export interface SearchQuery {
  /** 命中可信库的精确料号（整串输入即本查询类别的一个库内料号） */
  exactPartNumber: string | null
  /** 整串是其它类别的库内料号（跨类别精确命中 → 类别冲突，filtered 不返回） */
  crossCategoryPartNumber: string | null
  /** 输入中出现的完整料号 token（排序时优先） */
  partNumberTokens: string[]
  /** 规范化后的全部 token */
  tokens: string[]
  /** 未识别为结构化规格的剩余文本 token（用于 strong/partial） */
  textTokens: string[]
  /** 归一化核心值（Ω / H / F） */
  value?: number
  /** 裸数字核心值（电阻：按 Ω/kΩ/MΩ 多档展开） */
  unitlessValue?: number
  /** 显式封装 */
  package?: string
  /**
   * 显式系列（hard structural constraint）。识别来源按类别区分（SERIES_SUPPORT）：
   * - resistor：既有 GR/AG 协议（GR/AG 料号 token 或面板「系列」下拉），值域仅 `GR` / `AG`；
   * - inductor / mlcc：查询 token **精确命中已登记系列**（唯一来源 = 可信库中该类条目的 `series` 字段，
   *   见 `buildSeriesRegistry`），登记写法原样保留；未命中的 series-like token 保持文本 token，
   *   不猜测、不从厂商名或规则描述文本推断。
   * 命中后由 `matchesSeriesConstraint`（fuzzy-search）作为 hard constraint 校验，系列冲突候选 filtered。
   */
  series?: string
  /** 显式介质（MLCC） */
  dielectric?: string
  /** 用户明确输入的精度 */
  tolerance?: string
  /** 需求功率（电阻，W） */
  power?: number
  /** 需求耐压（MLCC，V） */
  voltage?: number
  /** DCR 上限（电感，Ω） */
  dcrLimit?: number
  /**
   * 需求电流（电感）：四维独立字段（`effectiveCurrentLimit` / `ratedCurrent` /
   * `saturationCurrent` / `rmsCurrent`），字段不得互相替代或回填（docs/architecture.md#candidate-contract）。
   */
  current?: CurrentRequest
  /** 需求温度：单值 = operating point；范围 = required operating range（§4.2） */
  temperature?: TemperatureRequest
  /** 需求 TCR：可解析上限值；unsupported 形式终止候选判定（§4.3） */
  tcr?: TcrValue
  /** 请求侧错误（`UNSUPPORTED_TCR_FORMAT` / `CURRENT_DIMENSION_CONFLICT`） */
  requestErrors: RequestError[]
  /** 明确 0Ω 核心值 */
  zeroOhm?: boolean
}

/** 缺值TCR标签后，真实规格/非法单位片段仍交回原字段流程，不能作为TCR等级吞掉。 */
function isResistorSpecAfterTcr(token: string): boolean {
  if (parseTcrRequest(token)) return false
  if (parseTemperatureRequest(token) || matchCategoryName(token) || isWholeResistorSpecForm(token))
    return true
  if (
    parseCapacitance(token) > 0 ||
    parseInductance(token) > 0 ||
    parseVoltage(token) > 0 ||
    DIELECTRIC.test(token)
  )
    return true
  // 明确单位但无法解析的值同样必须保留，才能由原调用方报告字段错误。
  return /[%％Ω℃]|\d.*(?:W|ohms?)$/i.test(token)
}

/** 是否为同处置/同质量排序偏好的首选厂商（鼎声） */
export function isPreferredManufacturer(manufacturer: string): boolean {
  const m = manufacturer.toUpperCase()
  return m.includes('GAINTOHM') || m.includes('DINGSHENG') || m.includes('鼎声')
}

/** 已登记系列注册表（SERIES_SUPPORT） */
export interface SeriesRegistry {
  /** 归一化 token → 登记写法 */
  byToken: Map<string, string>
  /** 不参与 series 识别的归一化 token（厂商名、完整料号） */
  excluded: Set<string>
}

/**
 * 构建已登记系列注册表（inductor / mlcc）。
 *
 * - 唯一来源：传入可信库中该类条目的 `series` 字段，即「当前已登记系列」，不发明、不扩充；
 * - 不从厂商名、规则描述文本或自由描述推断系列；
 * - 厂商名（含括号前主体）与完整料号进入 excluded，避免 series 识别与
 *   manufacturer / exact part number / package 混淆（SERIES_SUPPORT 规则 5）；
 * - 本注册表只被 inductor / mlcc 的解析路径调用：resistor 的显式系列仍走既有 GR/AG 协议，
 *   不查注册表（因此 resistor 的登记 series 不会成为查询侧 series 约束）。
 */
export function buildSeriesRegistry(
  category: PartCategory,
  entries: readonly PartDatabaseEntry[]
): SeriesRegistry {
  const byToken = new Map<string, string>()
  const excluded = new Set<string>()
  for (const entry of entries) {
    if (entry.category !== category) continue
    if (entry.series) byToken.set(normalizeSeriesToken(entry.series), entry.series)
    excluded.add(normalizeSeriesToken(entry.manufacturer))
    excluded.add(normalizeSeriesToken(entry.manufacturer.replace(/\(.*?\)/g, '')))
    excluded.add(normalizeSeriesToken(entry.partNumber))
  }
  return { byToken, excluded }
}

/** token 精确命中已登记系列 → 返回登记写法；未命中（含被排除的厂商名/料号）→ null，不猜测 */
function lookupRegisteredSeries(registry: SeriesRegistry | null, token: string): string | null {
  if (!registry) return null
  const key = normalizeSeriesToken(token)
  if (registry.excluded.has(key)) return null
  return registry.byToken.get(key) ?? null
}

/** 公开 lookup（输入上下文分类层需要判定字段值是否为已登记系列，保持单一实现） */
export function lookupSeriesInRegistry(
  registry: SeriesRegistry | null,
  token: string
): string | null {
  return lookupRegisteredSeries(registry, token)
}

/**
 * 完整料号判定（唯一实现）：命中可信库料号，或符合已登记的 GR/AG 料号形态。
 * 供输入上下文分类层判断「编号格 / 编号字段」身份，避免各处复制料号正则。
 */
export function isCompletePartNumberToken(
  token: string,
  entries: readonly PartDatabaseEntry[] = []
): boolean {
  const t = token.trim()
  if (!t) return false
  if (PN_GAINSHENG.test(t)) return true
  return entries.some((e) => e.partNumber.toLowerCase() === t.toLowerCase())
}

/**
 * 单个 token 的结构化归类结果（供上下文分类层记录 `items`）。
 * `field` 为该 token 消费的**主**约束字段；由调用方决定是否应用。
 */
export interface TokenClassification extends Partial<SearchQuery> {
  resistorVoltage?: boolean
  kind: 'STRUCTURAL' | 'CAPABILITY'
  field:
    | 'category'
    | 'package'
    | 'value'
    | 'tolerance'
    | 'power'
    | 'current'
    | 'dcr'
    | 'voltage'
    | 'dielectric'
    | 'series'
}

/** token 分类选项：上下文决定 token 能否升级为结构化条件 */
export interface TokenClassifyOptions {
  /**
   * 未携带单位/RKM/合法封装形态的裸数字是否可作为既有自由搜索的裸值候选。
   * - `FREE_TEXT_SEARCH`：true（沿用既有裸阻值候选展开）；
   * - `FULL_BOM_ROW` / `STRUCTURED_BOM_FIELDS`：false（歧义裸数字不得升级为 structural/capability）。
   */
  allowBareUnitlessValue?: boolean
}

/** Exact registered label followed by one adjacent ASCII separator and one whole core atom. */
export function categoryDelimitedValue(token: string): {
  category: PartCategory
  value: string
  separator: number
  result: TokenClassification
} | null {
  const separator = token.indexOf('-')
  if (separator < 1 || token.indexOf('-', separator + 1) >= 0) return null
  const category = CATEGORY_SYNONYMS.get(token.slice(0, separator).toLowerCase())
  const value = token.slice(separator + 1)
  if (!category || !value || /\s/.test(value)) return null
  const scratch = classifyToken(category, value, null, { allowBareUnitlessValue: false })
  if (scratch?.field !== 'value') return null
  if (
    scratch.value === undefined ||
    !Number.isFinite(scratch.value) ||
    (category === 'resistor' ? scratch.value < 0 : scratch.value <= 0)
  )
    return null
  return { category, value, separator, result: scratch }
}

/** 行内共用词法结果，保留 BOM 与自由文本对裸数字的不同裁决。 */
export function createRowTokens(entries: readonly PartDatabaseEntry[]) {
  const registries = new Map<PartCategory, SeriesRegistry>()
  const tokens = new Map<PartCategory, Map<string, TokenClassification | null>>()
  function registry(category: PartCategory) {
    if (category === 'resistor') return null
    let value = registries.get(category)
    if (!value) {
      value = buildSeriesRegistry(category, entries)
      registries.set(category, value)
    }
    return value
  }
  function read(category: PartCategory, token: string, bare = true) {
    let results = tokens.get(category)
    if (!results) {
      results = new Map()
      tokens.set(category, results)
    }
    let result = results.get(token)
    if (result === undefined) {
      result = classifyToken(category, token)
      results.set(token, result)
    }
    if (!bare && result?.unitlessValue !== undefined) return null
    return result
  }
  return {
    registry,
    read,
    resolve(category: PartCategory, token: string, bare = true) {
      const result = read(category, token, bare)
      if (result || category === 'resistor') return result
      return seriesToken(registry(category), normalizeSpecAtomWidth(token) ?? token)
    }
  }
}

function seriesToken(registry: SeriesRegistry | null, atom: string): TokenClassification | null {
  const series = lookupRegisteredSeries(registry, atom)
  return series ? { kind: 'STRUCTURAL', field: 'series', series } : null
}

export type RowTokens = ReturnType<typeof createRowTokens>

export function consumeTcrLabel(
  category: PartCategory,
  token: string,
  state: { pendingTcr: boolean },
  apply: (raw: string) => void,
  missing?: () => void
) {
  if (isTcrLabel(token)) {
    state.pendingTcr = true
    return true
  }
  if (!state.pendingTcr) return false
  state.pendingTcr = false
  if (category === 'resistor' && isResistorSpecAfterTcr(token)) {
    missing?.()
    return false
  }
  apply(token)
  return true
}

export function applyToken(query: SearchQuery, result: TokenClassification | null) {
  if (!result) return null
  if (result.requestErrors) query.requestErrors.push(...result.requestErrors)
  if (result.current?.effective !== undefined)
    applyCurrentRequest(query, 'effective', result.current.effective)
  if (result.voltage !== undefined) {
    if (result.resistorVoltage) applyVoltageRequest(query, result.voltage)
    else query.voltage ??= result.voltage
  }
  if (result.package !== undefined) query.package ??= result.package
  if (result.value !== undefined) query.value ??= result.value
  if (result.unitlessValue !== undefined) query.unitlessValue ??= result.unitlessValue
  if (result.zeroOhm) query.zeroOhm = true
  if (result.power !== undefined) query.power ??= result.power
  if (result.tolerance !== undefined) query.tolerance ??= result.tolerance
  if (result.series !== undefined) query.series ??= result.series
  if (result.dielectric !== undefined) query.dielectric ??= result.dielectric
  if (result.dcrLimit !== undefined) query.dcrLimit ??= result.dcrLimit
  return result
}

export function classifyToken(
  category: PartCategory,
  token: string,
  registry: SeriesRegistry | null = null,
  options: TokenClassifyOptions = {}
): TokenClassification | null {
  // U2：只在整 token 是完整明确数值规格原子/专业字段时做有限全角字符等价解释；
  // 原文（token）仍用于错误 raw / 调用方 display，不参与 tokenizer 或身份判定。
  const delimited = categoryDelimitedValue(token)
  if (delimited) {
    if (delimited.category !== category) {
      return {
        kind: 'STRUCTURAL',
        field: 'category',
        requestErrors: [{ code: 'CATEGORY_LABEL_CONFLICT', field: 'category', raw: token }]
      }
    }
    return delimited.result
  }
  const atom = normalizeSpecAtomWidth(token) ?? token
  // 确定性类别标签（唯一权威表 `CATEGORY_SYNONYMS`）：同类标签冗余消费，不进入文本相关度；
  // 跨类标签是「已声明类型 vs 标签」的显式冲突 → 记录请求错误（不得当冗余词静默消失）。
  const labelCategory = category === 'resistor' ? matchCategoryName(atom) : null
  if (labelCategory) {
    if (labelCategory !== category) {
      return {
        kind: 'STRUCTURAL',
        field: 'category',
        requestErrors: [{ code: 'CATEGORY_LABEL_CONFLICT', field: 'category', raw: token.trim() }]
      }
    }
    return { kind: 'STRUCTURAL', field: 'category' }
  }

  if (category === 'resistor') {
    // U3-B/U3-R1：完整已知规格列（封装-阻值-精度）才允许把单连字符解释为字段分隔；
    // 重复连字符或已知列中的非法核心都不读值（由理解层给既有 INVALID_FIELD）。
    // 形似完整列但读取失败时不回退到整串子串读取（含非有限值）。
    if (hasAmbiguousResistorSpecColumn(atom)) return null
    if (isResistorSpecColumnShape(atom)) {
      const column = readResistorSpecColumn(atom)
      if (!column) return null
      const result: TokenClassification = { kind: 'STRUCTURAL', field: 'value' }
      applyResistorSpec(result, column)
      return result
    }
    if (EIA_SIZE.test(atom)) {
      return { kind: 'STRUCTURAL', field: 'package', package: atom }
    }
    // 封装别名 token（`R0402`／`r0603`）→ 标准封装码。
    // 仅限**整 token** 命中合法封装码：不从完整 PN、型号、厂家或来源注记中截取。
    const packageAlias = resistorPackageAliasOf(atom)
    if (packageAlias) {
      return { kind: 'STRUCTURAL', field: 'package', package: packageAlias }
    }
    const tolerance = resistorToleranceText(atom)
    if (tolerance) {
      return { kind: 'CAPABILITY', field: 'tolerance', tolerance: tolerance }
    }
    // 未知型号/PN 原子不得贡献规格字段（`06W`／`200K`／`1206R05` 等子串
    // 不得构造成阻值/封装/功率/精度）。整 token（含「标签:值」的值部分）是 PN 字样
    // 原子且不是整串可识别规格形式时，按未识别处理（调用方保留为未验证残余）。
    if (isModelNoiseToken(atom)) return null
    if (W_VALUE.test(atom)) {
      const p = parsePower(atom)
      if (p > 0) {
        return { kind: 'CAPABILITY', field: 'power', power: p }
      }
    }
    // 电阻语境的电压请求（B 卡：可选 MWV 参考；本字段不参与 hard/capability 过滤）。
    // 复用既有正值 V/kV token 能力；同值幂等，不同值显式冲突并拒绝本次查询。
    const voltage = resistorVoltageToken(atom)
    if (voltage) return voltage
    // 仅当 token 明确携带核心值（含显式 0Ω）时才按结构化阻值处理：
    // 避免把 'CD-1234' 这类含字母的文本误识别为封装/精度（错误拆分与误判防护）
    if (!isWholeResistanceValueToken(atom) && !/^\d+(?:\.\d+)?$/.test(atom)) return null
    const spec = extractResistorSpec(atom)
    if (spec && (spec.resistance > 0 || spec.resistanceSpecified)) {
      // BOM 上下文：无单位/RKM/封装形态的裸数字不得升级为规格
      if (spec.unitless && options.allowBareUnitlessValue === false) return null
      const result: TokenClassification = { kind: 'STRUCTURAL', field: 'value' }
      applyResistorSpec(result, spec)
      return result
    }
    return null
  }

  if (category === 'inductor') {
    if (TOL_PERCENT.test(atom)) {
      return { kind: 'CAPABILITY', field: 'tolerance', tolerance: toleranceText(atom) }
    }
    if (A_VALUE.test(atom) && !OHM_VALUE.test(atom)) {
      const a = parseCurrent(atom)
      if (a > 0) {
        // 无修饰电流值 → `effectiveCurrentLimit`（不得自动改成 ratedCurrent，docs/architecture.md#candidate-contract）
        return { kind: 'CAPABILITY', field: 'current', current: { effective: a } }
      }
    }
    if (OHM_VALUE.test(atom) && !A_VALUE.test(atom)) {
      const dcr = parseDcr(atom)
      if (dcr > 0) {
        return { kind: 'CAPABILITY', field: 'dcr', dcrLimit: dcr }
      }
    }
    if (H_VALUE.test(atom)) {
      const h = parseInductance(atom)
      if (h > 0 && Number.isFinite(h)) {
        return { kind: 'STRUCTURAL', field: 'value', value: h }
      }
    }
    if (INDUCTOR_SIZE.test(atom)) {
      return { kind: 'STRUCTURAL', field: 'package', package: inductorPackageToken(atom) }
    }
    // 系列识别放在结构化字段之后：封装/感值/精度/电流/DCR 的解释优先，
    // 只有精确命中已登记系列的 token 才成为 series hard constraint
    return seriesToken(registry, atom)
  }

  // mlcc
  if (F_VALUE.test(atom)) {
    const f = parseCapacitance(atom)
    if (f > 0 && Number.isFinite(f)) {
      return { kind: 'STRUCTURAL', field: 'value', value: f }
    }
  }
  if (V_VALUE.test(atom)) {
    const v = parseVoltage(atom)
    if (v > 0) {
      return { kind: 'CAPABILITY', field: 'voltage', voltage: v }
    }
  }
  if (DIELECTRIC.test(atom)) {
    return { kind: 'STRUCTURAL', field: 'dielectric', dielectric: normalizeDielectricKey(atom) }
  }
  if (MLCC_EIA_SIZE.test(atom)) {
    return { kind: 'STRUCTURAL', field: 'package', package: atom }
  }
  if (TOL_PERCENT.test(atom) || TOL_PF.test(atom)) {
    return { kind: 'CAPABILITY', field: 'tolerance', tolerance: toleranceText(atom) }
  }
  // 系列识别放在结构化字段之后（容值/耐压/介质/封装/精度解释优先）
  return seriesToken(registry, atom)
}

/**
 * 解析查询：整串精确料号识别 → token 化 → 结构化约束识别。
 *
 * **本函数是 `FREE_TEXT_SEARCH` 的解析入口**，不承担 structured BOM 语义：
 * BOM 行 / BOM 字段的字段身份与降级规则见 `input-context.ts`（由其显式声明 context 后调用同一 token 分类）。
 *
 * @param series 面板显式系列（电阻），优先级与查询内 GR/AG 料号一致，均为 hard structural constraint
 */
export function parseSearchQuery(
  category: PartCategory,
  text: string,
  entries: readonly PartDatabaseEntry[],
  series?: 'GR' | 'AG',
  row = createRowTokens(entries)
): SearchQuery {
  const raw = text.trim()
  const query: SearchQuery = {
    exactPartNumber: null,
    crossCategoryPartNumber: null,
    partNumberTokens: [],
    tokens: [],
    textTokens: [],
    requestErrors: []
  }
  if (!raw) return query

  // 1) 整串精确料号查询：先于分隔符拆分（合法料号内部的 `/`、`-`、`_` 不被拆分）
  const exact = entries.find((e) => e.partNumber.toLowerCase() === raw.toLowerCase())
  const tokens = normalizeQueryTokens(raw)
  if (exact && exact.category === category) {
    // 整串即本查询类别的库内料号：内部 `/`、`-`、`_` 一律不拆分。
    // 显式系列（面板「系列」下拉）仍是 hard structural constraint，由调用方校验，不得因精确命中绕过。
    query.exactPartNumber = exact.partNumber
    query.tokens = tokens
    if (series) query.series = series
    return query
  }
  if (exact) {
    // 整串是其它类别的库内料号：类别是 hard structural constraint → 类别冲突，调用方 filtered
    query.crossCategoryPartNumber = exact.partNumber
    query.tokens = tokens
    return query
  }

  query.tokens = tokens
  if (series) query.series = series

  // 2) 逐 token 识别结构化约束，未识别者进入文本 token。
  //    完整 GR/AG 料号 token 延后到循环之后处理：用户显式 token 优先，料号派生值仅用于补齐缺口，
  //    避免料号内部结构值静默覆盖或抵消用户显式输入，使 hard structural constraint 冲突被绕过。
  const pnTokens: string[] = []
  const currentState: CurrentTokenState = { pending: null }
  const tcrState = { pendingTcr: false }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (category === 'resistor' && PN_GAINSHENG.test(token)) {
      pnTokens.push(token)
      currentState.pending = null
      tcrState.pendingTcr = false
      continue
    }

    // current 四维（§4.1）：仅电感定义电流 capability（§3 三类别矩阵），其他类别不解释电流标签。
    // 多词标签（rated current / saturation current / heat rating current）必须先于单词标签判断，
    // 否则 'rated current' 会被 'current' 覆盖为 effectiveCurrentLimit。
    const currentSpan =
      category === 'inductor'
        ? consumeCurrentLabel(tokens, i, currentState, (dim, value) =>
            applyCurrentRequest(query, dim, value)
          )
        : 0
    if (currentSpan) {
      i += currentSpan - 1
      continue
    }

    // TCR（§4.3）：`标签 + 值`（值不可解析 → unsupported）与自描述 ppm 形式
    if (consumeTcrLabel(category, token, tcrState, (raw) => applyTcrRequest(query, raw))) continue
    if (!query.tcr) {
      const tcr = parseTcrRequest(token)
      if (tcr) {
        query.tcr = tcr
        continue
      }
    }

    // 温度（§4.2）：单值 = operating point；`a~b℃` = required operating range
    const temperature = parseTemperatureRequest(token)
    if (temperature) {
      query.temperature ??= temperature
      continue
    }

    // 自由文本：未带单位的裸数字仍按既有行为成为裸值候选
    if (applyToken(query, row.resolve(category, token))) continue
    query.textTokens.push(token)
  }

  // 3) GR/AG 料号 token：记录身份（排序优先桶），派生结构值仅补齐用户未显式输入的部分
  for (const token of pnTokens) {
    const pnSpec = extractResistorSpec(token)
    if (!pnSpec) {
      query.textTokens.push(token)
      continue
    }
    query.partNumberTokens.push(token)
    applyResistorSpec(query, pnSpec)
  }

  return query
}

/**
 * 把电阻规格合并进查询约束（先到者优先，后续 token 不覆盖已识别的显式约束）。
 * 导出让输入上下文分类层在「value 字段」等已知字段身份处复用同一合并语义。
 */
export function applyResistorSpec(
  query: Partial<SearchQuery>,
  spec: {
    package_: string
    resistance: number
    tolerance: string
    power: number
    unitless?: boolean
    resistanceSpecified?: boolean
    series?: 'GR' | 'AG'
  }
): void {
  if (spec.package_) query.package ??= spec.package_
  if (spec.tolerance) query.tolerance ??= spec.tolerance
  if (spec.power > 0) query.power ??= spec.power
  if (spec.series) query.series ??= spec.series
  if (spec.resistanceSpecified) {
    if (spec.unitless) {
      query.unitlessValue ??= spec.resistance
    } else {
      query.value ??= spec.resistance
      if (spec.resistance === 0) query.zeroOhm = true
    }
  }
}

/** 精度 token → 展示形式（补 ± 前缀，保证与 GR 精度码表同源可比） */
function toleranceText(token: string): string {
  const t = token.trim()
  return t.startsWith('±') ? t : `±${t.replace(/^\+/, '')}`
}

/**
 * 电阻容差 token → 展示投影（ASCII `±5%`）。
 *
 * 兼容容差表达内的全角数字与全角百分号（`±５％` → `±5%`）；不做全局 NFKC，
 * 不改变 PN/编号/大小写语义。非容差 token 返回 null（由调用方按未识别处理）。
 */
function resistorToleranceText(token: string): string | null {
  if (TOL_PERCENT.test(token)) return toleranceText(token)
  return normalizeToleranceExpression(token)
}

/** 数值同值判定（相对误差；重复相同电压幂等） */
function sameNumber(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  return scale > 0 && Math.abs(a - b) / scale <= 1e-9
}

/**
 * 写入电阻电压请求（B 卡）：首次写入即生效；重复相同值幂等；
 * **多个不同电压值** → 记录请求错误并拒绝本次查询（不取第一个或最后一个）。
 */
export function applyVoltageRequest(query: SearchQuery, value: number): void {
  if (query.voltage === undefined) {
    query.voltage = value
    return
  }
  if (!sameNumber(query.voltage, value)) {
    query.requestErrors.push({
      code: 'VOLTAGE_CONFLICT',
      field: 'voltage',
      raw: `${query.voltage}V / ${value}V`
    })
  }
}

/** 自由文本与 BOM 共用的电阻电压消费入口；不另立单位或冲突规则。 */
export function consumeResistorVoltageToken(token: string, query: SearchQuery): boolean {
  return applyToken(query, resistorVoltageToken(token)) !== null
}

function resistorVoltageToken(token: string): TokenClassification | null {
  const validUnit = V_VALUE.test(token)
  if (!validUnit && !VALUE_WITH_VOLTAGE_SUFFIX.test(token)) return null
  const voltage = validUnit ? parseVoltage(token) : 0
  return voltage > 0
    ? { kind: 'CAPABILITY', field: 'voltage', voltage, resistorVoltage: true }
    : {
        kind: 'CAPABILITY',
        field: 'voltage',
        requestErrors: [{ code: 'UNSUPPORTED_VOLTAGE_FORMAT', field: 'voltage', raw: token.trim() }]
      }
}

// ═══════════════════════════════════════════
// current 四维 / temperature / TCR 请求写入（docs/architecture.md#candidate-contract）
// ═══════════════════════════════════════════

/** 取（或初始化）四维电流请求容器 */
export function currentRequestOf(query: SearchQuery): CurrentRequest {
  query.current ??= {}
  return query.current
}

/** 写入四维电流请求：同维度互相冲突 → 记录请求错误（停止自动判定，不任取其一） */
export function applyCurrentRequest(
  query: SearchQuery,
  dim: CurrentDimension,
  value: number
): void {
  const error = mergeCurrentRequest(currentRequestOf(query), dim, value)
  if (error) query.requestErrors.push(error)
}

/** 写入 TCR 请求：无法数值化（等级码/复合温区）→ unsupported（调用方终止候选判定） */
export function applyTcrRequest(query: SearchQuery, raw: string): void {
  if (query.tcr) return
  query.tcr = parseTcrRequest(raw) ?? {
    kind: 'unsupported',
    raw: raw.trim(),
    code: 'UNSUPPORTED_TCR_FORMAT'
  }
}
