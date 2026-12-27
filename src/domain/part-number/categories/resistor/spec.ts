/**
 * 电阻品类能力 —— 纯规格提取（R3-3）。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 边界：
 * - 只依赖叶 helper（`@/utils/units`、`package-config`）与共享 GR 精度定义（`rules/resistor/gr-tolerance`）；
 *   **不**导入 facade、routing wrapper、治理工具、Vue/UI，也不导入 composable；
 * - 该实现是电阻规格提取的**唯一实现**：`module.extractSpec`、
 *   search-query / input-context / candidate-evaluator / part-description 都消费同一份；
 * - 提取语义逐字保留（含 GR/AG 编码、通用阻值解码、精度提取、裸值识别、显式 0Ω 判定），
 *   不借迁移修正历史规则或数据缺口；
 * - `resolveSpecPower` 是提取阶段的功率兜底纯 helper：随 spec 保留内部共享实现，
 *   仍调用原 `getPower` / `parsePower`，不复制 fallback；V2 生成链同样以
 *   `package-config` 为唯一功率来源。
 */
import { PACKAGE_SIZES, getPower } from '../../package-config'
import { GR_TOLERANCE_RUNTIME, GR_TOLERANCE_RUNTIME_CLASS } from '../../rules/resistor/gr-tolerance'
import {
  mapSpecWidthCharacters,
  normalizeSpecAtomWidth,
  normalizeToleranceExpression,
  parsePower,
  parseVoltage
} from '@/shared/units/component-units'

/** 电阻结构化规格（SI：resistance=Ω、power=W） */
export interface ResistorSpec {
  package_: string
  resistance: number // Ω
  tolerance: string // "±1%"
  power: number // W
  raw: string
  /** 无单位纯数字输入（如 "10" / "4.7"），匹配层按 Ω/kΩ/MΩ 多单位展开候选（实测反馈问题 4-2） */
  unitless?: boolean
  /**
   * 是否显式指定了阻值（含 0Ω 跳线，实测反馈问题：0R/0Ω/0 输入应有匹配值）。
   * true：resistance 为有效阻值（0Ω 也是有效阻值，如 '0R'/'0Ω'/'0'，RuleCore 以 0R 编码零欧姆）；
   * false/缺省：未填写阻值（如 '0603 ±1%'，resistance=0 仅表示「无阻值」语义，
   * 由 module 层 matchResistorByDimensions 做维度匹配）。
   * 直接构造 spec 的对象未传该字段时，按 resistance>0 推断（兼容既有调用）。
   */
  resistanceSpecified?: boolean
  /**
   * 是否**显式**指定了功率（`SPEC_MATCH_SCORING_RECOVERY` §3 typed 输入边界）。
   *
   * true：输入文本含功率 token（或调用方显式构造了功率请求），是用户输入的请求依据；
   * false：`power` 是按封装从配置表推导的兜底值，**不是**用户输入（未输入不进入候选请求）；
   * 缺省：直接构造 spec 的对象未传该字段时，按 `power > 0` 处理（兼容既有 pure API 调用）。
   */
  powerSpecified?: boolean
  /**
   * 鼎声系列归属：'GR'（工业级，默认）或 'AG'（车规级）。
   * extractResistorSpec 从料号前缀（GR/AG）识别；缺省按 'GR' 处理（工业级语义不变）。
   * 规格匹配/生成链路据此输出对应前缀编码（GR… / AG…）与系列描述。
   */
  series?: 'GR' | 'AG'
  /**
   * 可选电压请求（V，B 卡）：仅当输入显式含正值 V/kV 时置位。
   * 语义是**封装 MWV 参考**的请求侧输入，不是实际额定电压，也不参与 hard/capability 过滤；
   * 由 `projection` 投影为请求 `capability.voltage`。
   */
  voltage?: number
}

/**
 * 鼎声 GR/AG 编码模式（参考 rules/resistor/index.ts 鼎声规则，允许嵌在描述文本中）。
 * 分组：1=系列前缀(GR/AG)、2=封装、3=精度码、4=阻值码、5=包装、6=包装后缀、7=特性、8=TCR。
 *
 * 精度码字符类与 parser 共用 `GR_TOLERANCE_RUNTIME_CLASS`（官方 B/D/F/J ∪ 历史兼容 G/K），
 * 不再在本文件另立一套码表。
 */
const GR_PATTERN = new RegExp(
  `(?:^|[^A-Za-z0-9])(GR|AG)(0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)([${GR_TOLERANCE_RUNTIME_CLASS}])(\\d+[RKM]?\\d*)([TB])([45ABDE]?)([GS])(\\d{2})(?:[^A-Za-z0-9]|$)`,
  'i'
)

/** GR 精度码 → 百分比文本（唯一来源：`rules/resistor/gr-tolerance.ts`，与 parser 共用） */
const GR_TOL_MAP: Readonly<Record<string, string>> = GR_TOLERANCE_RUNTIME

/** GR 阻值码 → Ω（R/K/M 小数点/乘数语义，对齐 rules/resistor parseResCode：
 *  237K→237000、4R7→4.7、4K7→4700、100K→100000、4M7→4700000、1M→1000000、1002→10k） */
function grValueToOhm(code: string): number {
  const upper = code.toUpperCase()
  if (upper.includes('R')) return parseFloat(upper.replace(/R/g, '.'))
  // M 在数字之间 = 小数点 + 兆欧（4M7=4.7M）；M 在末尾 = 仅兆乘数（1M=1M）
  if (/^\d+M\d+$/.test(upper)) return parseFloat(upper.replace('M', '.')) * 1e6
  if (/^\d+M$/.test(upper)) return parseFloat(upper.replace('M', '')) * 1e6
  // K 在数字之间 = 小数点 + 千欧（4K7=4.7k）；K 在末尾 = 仅千乘数（10K=10k）
  if (/^\d+K\d+$/.test(upper)) return parseFloat(upper.replace('K', '.')) * 1e3
  if (/^\d+K$/.test(upper)) return parseFloat(upper.replace('K', '')) * 1e3
  const num = parseInt(upper, 10)
  if (Number.isNaN(num)) return 0
  const mant = Math.floor(num / 10)
  const exp = num % 10
  return mant * Math.pow(10, exp)
}

/**
 * Yageo RC/AC 卷盘包装前缀（`<size><tol>R-<reel 2 位>`，如 RC0805FR-07 / AC0603FR-13）。
 * 其后紧跟阻值码：R 码、RKM 码与单位写法共用同一前缀定义，前缀数字不得并入阻值
 * （RC0805FR-0710KL → 10kΩ，而非把 '07' 并入得到 710kΩ）。
 */
const RC_REEL_PREFIX = '(?:[AR]C\\d{4}[A-Z]R-?\\d{2})?'

/** R 码阻值（R 作小数点：4R7=4.7、49R9=49.9、10R=10、0R5=0.5；支持带小数点输入 9.95R） */
const RE_RESISTANCE_RCODE = new RegExp(`${RC_REEL_PREFIX}(\\d+(?:\\.\\d+)?)[Rr](\\d{0,3})`)
/** RKM 阻值（K/M 夹在数字之间作小数点：4K7=4.7k、4M7=4.7M、10K5=10.5k） */
const RE_RESISTANCE_RKM = new RegExp(`${RC_REEL_PREFIX}(\\d+)([KMkm])(\\d+)`)
/** 标准单位阻值（10k / 4.7K / 100Ω / 1M） */
const RE_RESISTANCE_UNIT = new RegExp(
  `${RC_REEL_PREFIX}(\\d+\\.?\\d*)\\s*(MΩ|M(?:ohm)?|kΩ|K(?:ohm)?|k|K|Ω|R|ohm)(?![0-9HhFf])`,
  'i'
)

/**
 * 表单核心字段的完整性边界（仅用于专业 form 的 resistance 字段）。
 *
 * 这里只判断字段是否被**单一**既有阻值写法完整消费；数值解释仍由
 * `parseGenericResistance` / `parseUnitlessOhm` / `isExplicitZeroOhm` 承担，
 * 不新增单位换算或第二套解析。所有既有合法分支（RKM、R 前导、mΩ、零欧姆、
 * 裸值、单位间空白）均保留；负数、前后垃圾、重复/异值表达式会被拒绝。
 */
export const RE_RESISTOR_FORM_CORE = new RegExp(
  '^(?:' +
    // 标准单位：完整单位前的空白与既有尾随点数值形式（1.R / 1. R）都保留。
    '\\d+\\.?\\d*\\s*(?:MΩ|M(?:ohm)?|kΩ|K(?:ohm)?|k|K|Ω|R|ohm)' +
    // 10kR：K/M 与尾随 R 必须相邻；完整单位前空白仍由上一分支承载。
    '|\\d+\\.?\\d*\\s*[KMkm][Rr]' +
    // R 码：整数部分 + R + 小数位；或普通小数 + R（不得再带 R 后数字）。
    '|\\d+[Rr]\\d{0,3}' +
    '|\\d+\\.\\d+[Rr]' +
    // RKM：K/M 必须夹在数字之间，内部无空白。
    '|\\d+[KMkm]\\d+' +
    // 毫欧：沿用既有尾随点数值形式与单位前空白。
    '|\\d+\\.?\\d*\\s*m(?:Ω|R|ohm)' +
    '|[Rr]\\d{1,3}' +
    '|\\d+(?:\\.\\d+)?' +
    ')$',
  'i'
)

/**
 * 合法封装 token 正则（唯一权威来源：package-config.PACKAGE_SIZES）。
 * 仅接受合法封装，拒绝把数量、编号等任意 4 位数字（1000 / 1205 / 2015）当作封装；
 * 按长度降序保证最长匹配（01005 的五位写法由 0100 承载，二者同封装）。
 */
const RE_PACKAGE_TOKEN = new RegExp(
  `(?:${[...PACKAGE_SIZES].sort((a, b) => b.length - a.length).join('|')})`,
  'g'
)

/** 带单位的阻值前缀（如 1206Ω、1206kΩ、1206R、1206mΩ、1206.5Ω、12060Ω），不得误提取为封装码。 */
const RE_RESISTANCE_WITH_UNIT_HEAD =
  /^\d+(?:\.\d+)?(?:\s*(?:MΩ|M(?:ohm)?|kΩ|K(?:ohm)?|k|K|Ω|R|ohm|m(?:Ω|R|ohm)|[KMkm][Rr])|[Rr]\d{1,3}|[KMkm]\d+)(?![0-9A-Za-z])/i

function extractPackageToken(raw: string): string {
  RE_PACKAGE_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = RE_PACKAGE_TOKEN.exec(raw)) !== null) {
    const start = match.index
    if (start > 0 && /[\d.]/.test(raw[start - 1])) continue
    const precedingChar = start > 0 ? raw[start - 1] : ''
    if (!/[A-Za-z]/.test(precedingChar) && RE_RESISTANCE_WITH_UNIT_HEAD.test(raw.slice(start))) {
      continue
    }
    return match[0]
  }
  return ''
}

/**
 * M1（Owner 追加）：电阻封装别名 token（`R0402`／`r0603`／`R0100`）。
 *
 * 仅**整 token** 命中「R/r + 合法封装码」才归一化为标准封装码；不是别名返回 null。
 * 合法封装码唯一来源仍是 `package-config.PACKAGE_SIZES`，不新增封装形态，
 * 也不从完整 PN、型号、厂家或来源注记中截取（调用方按整 token 判定）。
 */
const RE_RESISTOR_PACKAGE_ALIAS = new RegExp(
  `^[Rr](?:${[...PACKAGE_SIZES].sort((a, b) => b.length - a.length).join('|')})$`
)

/** 封装别名 → 标准封装码（非别名返回 null；仅电阻语境使用） */
export function resistorPackageAliasOf(token: string): string | null {
  const matched = token.trim().match(RE_RESISTOR_PACKAGE_ALIAS)
  return matched ? matched[0].slice(1) : null
}

/**
 * M1 §5.1-3：整 token 是否为 GR/AG 编码料号（正式 PN 语法形态）。
 *
 * 用于「未知型号污染防护」的豁免判定：正式 GR/AG 料号是可识别规格形式，
 * 不按未知型号降级；不新增 PN 语法，也不确认任何身份（身份仍由 parser/Catalog 路径负责）。
 */
export function isGrAgPartNumberToken(token: string): boolean {
  const padded = ` ${token.trim()} `
  const matched = padded.match(GR_PATTERN)
  return matched !== null && matched[0].length === padded.length
}

/** 通用文本阻值 → Ω（毫欧 → R 码小数点 → RKM 小数点 → 标准单位） */
function parseGenericResistance(raw: string): number {
  // 毫欧优先匹配（无 /i，只匹配小写 m），对齐 encodeToGR
  const mOhmMatch = raw.match(/(\d+\.?\d*)\s*m(?:Ω|R|ohm)/)
  if (mOhmMatch) return parseFloat(mOhmMatch[1]) / 1000
  // R 码（R 作小数点，含 Yageo 卷盘前缀排除；整数/小数部分支持带小数点输入，
  // 修复 9.95 被回溯误吞为 95 的实测反馈问题）
  const rCode = raw.match(RE_RESISTANCE_RCODE)
  if (rCode) {
    // `1.2R2` 同时含小数点与 R 后数字，没有唯一合法阻值语义；
    // 禁止 parseFloat 只截取 `1.2` 造成部分读取。
    if (rCode[1].includes('.') && rCode[2] !== '') return 0
    return parseFloat(rCode[2] ? `${rCode[1]}.${rCode[2]}` : rCode[1])
  }
  // R 开头形式（R10=0.1Ω）：R 前无数字（或前邻非字母数字）时整数部分缺省按 0，
  // R 作小数点还原（参考 parseResCode/resToOhm 语义：'R10'.replace('R','.') → 0.10）。
  // 末尾 `(?![0-9])` 必需：`R` + 4 位封装写法（'R0201'，厚声/描述中的封装列）
  // 曾被本分支吞掉并解析为 0.02Ω，覆盖同串中显式阻值（如 '22Ω R0201 ±1% SMD ROHS' → 0.02Ω）。
  // 加边界后 'R02'(0.02Ω) 仍成立，'R0201' 因后随数字不成立，由封装提取与标准单位分支正常处理。
  const rLead = raw.match(/(?:^|[^0-9A-Za-z])[Rr](\d{1,3})(?![0-9])/)
  if (rLead) return parseFloat(`0.${rLead[1]}`)
  // RKM 小数记法（IEEE）：K/M 夹在数字之间作小数点（4K7=4.7kΩ、4M7=4.7MΩ、10K5=10.5kΩ）；
  // 位于末尾时作纯乘数（10K=10kΩ、4M=4MΩ），由下方标准单位分支处理。
  // 语义与 grValueToOhm 的阻值码还原保持一致，避免同一含义两种结果
  // （'4K7' 曾被标准单位分支按 '4' + 单位 'K' 解析为 4000Ω）。
  const rkm = raw.match(RE_RESISTANCE_RKM)
  if (rkm) return parseFloat(`${rkm[1]}.${rkm[3]}`) * (rkm[2].toUpperCase() === 'K' ? 1e3 : 1e6)
  // UniOhm tight PN suffix (0201WMF200KTEE): the final K is a multiplier immediately
  // followed by the reel suffix. Keep this narrow exception so prose such as 4.7mH
  // cannot be consumed as a resistance value.
  const tightSuffix = raw.match(/(\d+\.?\d*)([KM])(?=TEE(?:$|[^A-Za-z]))/i)
  if (tightSuffix)
    return parseFloat(tightSuffix[1]) * (tightSuffix[2].toUpperCase() === 'K' ? 1e3 : 1e6)
  // 标准单位（同样排除卷盘前缀，避免前缀数字并入阻值）
  const rMatch = raw.match(RE_RESISTANCE_UNIT)
  if (rMatch) {
    const v = parseFloat(rMatch[1])
    const u = rMatch[2].toUpperCase()
    if (u === 'MΩ' || u === 'M' || u === 'MOHM') return v * 1e6
    if (u === 'KΩ' || u === 'K' || u === 'KOHM') return v * 1e3
    return v
  }
  return 0
}

/**
 * 精度提取：% 文本优先，其次单字母码（D/F/G/J/K）。
 * 单字母码仅在「独立 token」时生效（前后不紧邻其它字母/数字），
 * 避免把厂商名等普通词里的字母当作精度码（YAGEO 的 G 曾被识别为 ±2%）。
 *
 * M1 §5.1-1：容差表达内的全角数字与全角百分号等价（`±５％` → `±5%`）；
 * 只转换容差片段，不做全局 NFKC，不影响 PN/编号。
 */
function extractToleranceText(raw: string): string {
  // M1：全角容差表达（±５％ / ±5％ / ±５%）优先归一为 ASCII 投影
  const expressions =
    raw.match(/[±+]?\s*[\uFF10-\uFF19\d]+(?:\.[\uFF10-\uFF19\d]+)?\s*[%\uFF05]/g) ?? []
  for (const expression of expressions) {
    if (!/[\uFF10-\uFF19\uFF05]/.test(expression)) continue
    const normalized = normalizeToleranceExpression(expression)
    if (normalized) return normalized
  }
  if (raw.includes('0.5%') || raw.includes('±0.5%')) return '±0.5%'
  // 0.1% 必须先于 1% 判断（'10 0.1%' 含 '1%' 子串，避免误判为 ±1%）。
  // 0.1% 已是官方精度码 B（`QA-SP-001` Version N，见 rules/resistor/gr-tolerance.ts），
  // 但**不在生成集合内**：`±0.1%` 仍不生成料号（既有冻结行为），不得降级为 F。
  if (raw.includes('0.1%')) return '±0.1%'
  if (raw.includes('1%') || raw.includes('±1%')) return '±1%'
  if (raw.includes('2%') || raw.includes('±2%')) return '±2%'
  if (raw.includes('5%') || raw.includes('±5%')) return '±5%'
  if (raw.includes('10%') || raw.includes('±10%')) return '±10%'
  // Yageo RC/AC：精度码紧跟 4 位封装码（RC0100FR-0749R9L 的 F / RC0805FR-0710KL 的 F），
  // 前缀均为数字，独立 token 分支抓不到，需单独匹配。
  const yageoTol = raw.match(/(?:[AR]C)\d{4}([DFGJK])/i)?.[1]
  if (yageoTol && GR_TOL_MAP[yageoTol]) return GR_TOL_MAP[yageoTol]
  // 独立单字母码：前后不得紧邻字母或数字（'0603 10k F' 命中；'YAGEO' 不命中）
  const code = raw.match(/(?:^|[^A-Za-z0-9])([DFGJK])(?![A-Za-z0-9])/)?.[1]
  return (code && GR_TOL_MAP[code]) || ''
}

/**
 * 解析电阻功率（W）：
 *  - 输入文本带功率（'1/16W' 等）→ 直接解析；
 *  - 文本无功率（GR 编码等）→ 按封装尺寸从封装配置表推导（0402→1/16W、0201→1/20W；
 *    0805/1206 按阻值分支），避免输出 0W。
 * 配置表 package-config.ts 为功率唯一权威来源。
 *
 * 提取阶段的功率兜底纯 helper：随 category 保留内部共享实现，
 * 与 RuleCore 一样以 `package-config` 为唯一权威来源，不复制 fallback。
 */
export function resolveSpecPower(
  package_: string,
  resistance: number,
  powerFromText: number
): number {
  if (powerFromText > 0) return powerFromText
  const powerText = getPower(package_, resistance)
  return powerText ? parsePower(powerText) : 0
}

/**
 * 无单位纯数字阻值解析（unitless 语义，实测反馈问题 1/2）：
 * 去掉已提取的封装 token 与精度 token 后，剩余文本若为纯数字则按 Ω 解析（返回 >0 的 Ω 阻值），
 * 否则返回 null。支持「纯数字 + 封装/精度」组合（如 '10 0603'、'10 0402 1%'、'10 0603 1%'）；
 * '10k' / '10Ω 0603' / '10R 0603' 等带单位输入剩余文本含单位 → 返回 null，
 * 由 parseGenericResistance 按 kΩ/Ω 解析（保持非 unitless 语义）。
 */
function parseUnitlessOhm(raw: string | readonly string[], package_: string): number | null {
  const parts = typeof raw === 'string' ? [raw] : raw
  const remaining = parts
    .map((part) => {
      let rest = part
      // 去掉已提取的封装 token（按词边界，避免误删阻值数字内的子串）
      if (package_) {
        rest = rest.replace(new RegExp(`(^|\\s)${package_}(?=\\s|$)`, 'g'), '$1')
      }
      // 去掉精度 token（'±1%' / '1%' / '0.1%' 等；M1：容差内全角数字与全角百分号等价）
      rest = rest.replace(
        /\s*[±+]?\s*[\uFF10-\uFF19\d]+(?:\.[\uFF10-\uFF19\d]+)?\s*[%\uFF05]/g,
        ' '
      )
      return rest.trim()
    })
    .filter(Boolean)
  if (remaining.length !== 1) return null
  const m = remaining[0].match(/^(\d+(?:\.\d+)?)$/)
  if (!m) return null
  const val = parseFloat(m[1])
  return val > 0 ? val : null
}

/**
 * 显式 0Ω 判定（实测反馈问题：0R/0Ω/0 输入是 0Ω 跳线电阻，非「未填阻值」）：
 * '0R' / '0Ω' / '0' / '0ohm' / '0R0'（R 作小数点且小数位全 0 / '0.0Ω'），
 * 以及携带封装/精度 token 的 '0603 0R' / '0R 0603 1%' 等。
 * '0R5'（0.5Ω）等非零阻值不命中（由 parseGenericResistance 正常解析）。
 */
function isExplicitZeroOhm(raw: string, standalone = true): boolean {
  const t = raw.trim()
  // 完整合法单位/RKM 原子中的全零数值同为 0Ω；不从描述或 PN 子串判零。
  const digits = t.match(/\d/g)
  if (
    RE_RESISTOR_FORM_CORE.test(t) &&
    !/^\d+(?:\.\d+)?$/.test(t) &&
    digits?.every((digit) => digit === '0')
  )
    return true
  // 纯 0 / 0R / 0R0 / 0.0Ω / 0Ω / 0ohm（整体输入）
  if (standalone && /^0+(?:\.0+)?(?:\s*R\s*0*)?(?:\s*(?:Ω|ohm))?$/i.test(t)) return true
  // 独立 0R/0Ω token（可携带封装/精度等其它 token）。
  // 注意不能依赖 \b：Ω（U+03A9）非 ASCII 单词字符，'0Ω 0603' 中 Ω 与空格间无词边界，
  // 故改用「后跟非数字字符或结尾」前瞻：'0Ω±5%/0402' 中 0Ω 后跟 ±（非数字）命中
  // （实测反馈问题：模糊匹配 0Ω 带精度/封装连写时被漏判为「未填阻值」）；
  // '0R5' 后跟数字不命中（保持 0.5Ω 语义，由 parseGenericResistance 正常解析）。
  return /(?:^|\s)0+\s*(?:R|Ω|ohm)(?=[^0-9]|$)/i.test(raw)
}

/** 表单核心字段读取结果：数值解释沿用既有叶 helper，`null` 表示空值或非完整单值。 */
interface ResistorFormCore {
  resistance: number
}

/**
 * 专业 form 的 resistance 字段：只接受完整消费的单一合法阻值。
 *
 * 空字段由调用方按「未提供」处理；非空但非完整单值返回 null，不取子串、不取绝对值。
 * 合法封装码（如 `0603`）保持既有「字段可携带封装 token」语义，不升级为裸阻值。
 */
function readResistorFormCore(text: string): ResistorFormCore | null {
  const value = text.trim()
  if (!value) return null
  if (PACKAGE_SIZES.includes(value)) return null
  if (!RE_RESISTOR_FORM_CORE.test(value)) return null
  const resistance = parseGenericResistance(value)
  const unitlessOhm = parseUnitlessOhm(value, '')
  // 超长数字可被 parseFloat 提升为 Infinity；非有限值不是合法核心值。
  if (!Number.isFinite(resistance) || (unitlessOhm !== null && !Number.isFinite(unitlessOhm)))
    return null
  return { resistance }
}

/**
 * 从描述提取电阻参数（与迁移前 `usePartMatch.extractResistorSpec` 逐字一致）。
 *
 * §3 typed 输入边界：`powerSpecified` 记录文本功率是否为**显式输入**；无功率 token 时
 * `power` 仍是封装推导值（供生成/描述等既有消费者使用），但 typed 候选请求不采用。
 */
export function extractResistorSpec(desc: string): ResistorSpec | null {
  const raw = desc.trim()
  if (!raw) return null

  // 可选电压请求（B 卡）：只从显式正值 V/kV 提取，不推断、不设默认值
  const voltageV = parseVoltage(raw)
  const voltage = voltageV > 0 ? voltageV : undefined
  // §3 typed 输入边界：文本功率 token 才是用户输入；无 token 时 resolveSpecPower 的封装推导值不算输入
  const powerFromText = parsePower(raw)

  let package_ = ''
  let resistance = 0
  let tolerance = ''
  // 系列归属：GR/AG 编码料号从前缀识别（AG=车规级）；通用描述文本无系列（按 GR 处理）
  let series: 'GR' | 'AG' | undefined

  const grMatch = raw.match(GR_PATTERN)
  if (grMatch) {
    // GR/AG 编码：封装/精度直接取自编码段，阻值按码语义还原，系列取前缀
    package_ = grMatch[2]
    tolerance = GR_TOL_MAP[grMatch[3]] || ''
    resistance = grValueToOhm(grMatch[4])
    series = grMatch[1].toUpperCase() === 'AG' ? 'AG' : 'GR'
  } else {
    // 通用描述/料号：封装不要求 \b 词边界（兼容 RC0100FR-0749R9L / 0201WMF200KTEE 连写料号），
    // 但仅接受 package-config 的合法封装 token，且排除带单位的阻值数字（如 1206Ω / 2512Ω）。
    package_ = extractPackageToken(raw)
    resistance = parseGenericResistance(raw)
    tolerance = extractToleranceText(raw)
  }

  return assembleResistorSpec(
    { package_, resistance, tolerance, raw, series, voltage },
    powerFromText,
    isExplicitZeroOhm(raw),
    parseUnitlessOhm(raw, package_),
    extractToleranceText(raw)
  )
}

/** 文本与字段入口共用的规格装配：零值、裸值、部分规格与功率来源只在这里决定。 */
function assembleResistorSpec(
  values: Pick<
    ResistorSpec,
    'package_' | 'resistance' | 'tolerance' | 'raw' | 'series' | 'voltage'
  >,
  powerFromText: number,
  explicitZero: boolean,
  unitlessOhm: number | null,
  valueTolerance = values.tolerance,
  invalidCore = false
): ResistorSpec | null {
  const { package_, resistance, tolerance, raw, series, voltage } = values

  // 无明确单位阻值（parseGenericResistance 未解析出带单位阻值）时：
  // 纯数字（可携带封装/精度 token）默认按 Ω 解析并标记 unitless，
  // 供匹配层做 Ω/kΩ/MΩ 多单位候选展开（实测反馈问题 4-2）；
  // '10' / '4.7' / '10 0.1%' / '10 0603' / '10 0402 1%' 均走此分支（封装/精度正常提取，实测反馈问题 1/2），
  // '10k' / '10Ω 0603' / '10R 0603' 等带单位输入由 parseGenericResistance 解析，不受影响。
  if (resistance === 0) {
    // 显式 0Ω（'0R'/'0Ω'/'0'，0Ω 跳线电阻，实测反馈问题）：resistance=0 是有效阻值，
    // 标记 resistanceSpecified=true，供匹配层生成 GR0R 编码（RuleCore 以 0R 编码零欧姆），
    // 而不是按「未填阻值」走 matchResistorByDimensions 维度匹配。
    if (explicitZero) {
      return {
        package_,
        resistance: 0,
        tolerance: valueTolerance,
        power: resolveSpecPower(package_, 0, powerFromText),
        raw,
        resistanceSpecified: true,
        powerSpecified: powerFromText > 0,
        series,
        voltage
      }
    }
    if (unitlessOhm !== null) {
      return {
        package_,
        resistance: unitlessOhm,
        tolerance: valueTolerance,
        power: resolveSpecPower(package_, unitlessOhm, powerFromText),
        raw,
        unitless: true,
        resistanceSpecified: true,
        powerSpecified: powerFromText > 0,
        series,
        voltage
      }
    }
    // 无阻值但有其它筛选条件（精度文本/功率文本）：返回 resistance=0 的部分规格，
    // 供匹配层按封装/精度/功率维度筛选（规格匹配「未填写阻值」场景，实测反馈问题）——
    // 面板据此不弹「请至少填写一个有效规格」误报，而提示按全部阻值匹配并继续执行。
    // 仅封装（如 '0603'）不视为有效规格（保持 null：既避免误把封装码当阻值，也避免无意义全量匹配）。
    // 非空但非法的核心字段同样保留其他合法条件，交由 form 入口报 INVALID_FORM_FIELD；
    // 此时不得从字段文本推导 coreValue。
    if (tolerance || powerFromText > 0 || invalidCore) {
      return {
        package_,
        resistance: 0,
        tolerance,
        power: resolveSpecPower(package_, 0, powerFromText),
        raw,
        resistanceSpecified: false,
        powerSpecified: powerFromText > 0,
        series,
        voltage
      }
    }
    // 既无带单位阻值，也无纯数字阻值，也无其它筛选条件 → 无有效规格
    return null
  }
  // 功率：文本优先；文本缺失（GR 编码等）时按封装尺寸从配置表推导，避免 0W
  const power = resolveSpecPower(package_, resistance, powerFromText)
  return {
    package_,
    resistance,
    tolerance,
    power,
    raw,
    resistanceSpecified: true,
    powerSpecified: powerFromText > 0,
    series,
    voltage
  }
}

/**
 * U3-A：已证实的多小数 R 码表达（`1.2R2`）。
 *
 * 只用于完整值/token 的明确非法诊断，不扫描未知 PN 或普通型号子串；
 * 不扩展到其它数字+字母组合。
 */
const RE_MALFORMED_RCODE_DECIMAL = /^\d+\.\d+[Rr]\d+$/

export function isMalformedResistorCoreExpression(text: string): boolean {
  return RE_MALFORMED_RCODE_DECIMAL.test(text.trim())
}

/** 完整规格列的单段容差（可带 ±/+；数值与 % 之间空白沿用既有语义） */
const RE_COLUMN_TOLERANCE = /^[±+]?\s*\d+(?:\.\d+)?\s*%$/

/** 单段有限全角投影：只对该段使用既有字符映射，正文/展示仍用原文 */
function columnPartText(part: string): string {
  return normalizeSpecAtomWidth(part) ?? part
}

function columnPackageOf(part: string): string | null {
  const text = columnPartText(part)
  return PACKAGE_SIZES.includes(text) ? text : null
}

interface ColumnResistanceCore {
  resistance: number
  explicitZero: boolean
}

function columnResistanceOf(part: string): ColumnResistanceCore | null {
  const text = columnPartText(part)
  // 完整消费：整段必须是既有单一阻值写法，不接受子串/垃圾/unitless 多单位展开。
  if (!RE_RESISTOR_FORM_CORE.test(text)) return null
  const spec = extractResistorSpec(text)
  if (!spec || spec.unitless || !(spec.resistance > 0 || spec.resistanceSpecified)) return null
  // 与既有 form 核心同一有限性规则：超长数字不得成为 Infinity 请求。
  if (!Number.isFinite(spec.resistance)) return null
  return {
    resistance: spec.resistance,
    // 0R/0Ω 的显式零欧姆身份由单段完整消费给出；复合串不再二次重读覆盖。
    explicitZero: spec.resistance === 0 && spec.resistanceSpecified === true
  }
}

function columnToleranceOf(part: string): string | null {
  const text = columnPartText(part)
  if (!RE_COLUMN_TOLERANCE.test(text)) return null
  return normalizeToleranceExpression(text)
}

/**
 * U3-B：完整已知规格列 `封装-阻值-精度`（如 `0402-10kR-1%`）。
 *
 * - 只接受**整 token** 且恰好三段；每段必须被既有叶能力完整消费，不取子串；
 * - 全角仅经既有有限字符映射逐段投影，保留原文用于错误/展示；
 * - 不是通用分隔语法：不拆 PN、描述或任意含 `-` 的 token。
 */
export function readResistorSpecColumn(token: string): ResistorSpec | null {
  const trimmed = token.trim()
  if (!trimmed || trimmed.includes('--') || !trimmed.includes('-')) return null
  const parts = trimmed.split('-')
  if (parts.length !== 3) return null
  const [packagePart, resistancePart, tolerancePart] = parts
  const package_ = columnPackageOf(packagePart)
  const core = columnResistanceOf(resistancePart)
  const tolerance = columnToleranceOf(tolerancePart)
  if (!package_ || core === null || !tolerance) return null
  // 已验证段仍由既有装配决定功率/裸值/零值语义；不再把复合串交给会丢失 0R 身份的读取。
  const spec = assembleResistorSpec(
    {
      package_,
      resistance: core.resistance,
      tolerance,
      raw: trimmed,
      series: undefined,
      voltage: undefined
    },
    parsePower(parts.map(columnPartText).join('-')),
    core.explicitZero,
    null,
    tolerance
  )
  if (!spec || spec.unitless || spec.package_ !== package_ || spec.resistance !== core.resistance)
    return null
  return spec
}

/**
 * U3-R1：完整列外形（合法封装段 + 合法精度段 + 恰好三段），不要求核心段合法。
 *
 * 只有满足该外形才进入列读取；读取失败（非法核心/非有限值）时调用方不得回退为
 * 整串子串读取，避免已验证列被旧解析路径重新赋予数值。
 */
export function isResistorSpecColumnShape(token: string): boolean {
  const trimmed = token.trim()
  if (!trimmed || trimmed.includes('--') || !trimmed.includes('-')) return false
  const parts = trimmed.split('-')
  if (parts.length !== 3) return false
  return columnPackageOf(parts[0]) !== null && columnToleranceOf(parts[2]) !== null
}

/**
 * U3-R1：已知三段列中的明确非法核心（与裸 `1.2R2` 同一判据）。
 *
 * 只有封装/精度段本身合法、中间段是已证实的多小数 R 码时才成立；
 * 全角仅在该段做诊断投影，不进入正常请求，也不放宽 R 码原子/全文映射。
 */
export function readInvalidResistorSpecColumnCore(token: string): boolean {
  if (!isResistorSpecColumnShape(token)) return false
  const parts = token.trim().split('-')
  // 仅对该段做诊断投影；不接受映射后原子，也不影响原文/正常读取。
  return isMalformedResistorCoreExpression(mapSpecWidthCharacters(parts[1]))
}

/**
 * U3-B：完整已知规格列语境下的重复连字符（`0402--10kR-1%`）。
 *
 * 只有去重后恰好是可完整识别的 `封装-阻值-精度` 三段时才成立；
 * 含 `--` 的厂家 PN/普通型号不满足完整列，不被拒绝。
 */
export function hasAmbiguousResistorSpecColumn(token: string): boolean {
  const trimmed = token.trim()
  if (!trimmed.includes('--')) return false
  const parts = trimmed.split(/-+/)
  if (parts.length !== 3 || parts.some((part) => part === '')) return false
  return readResistorSpecColumn(parts.join('-')) !== null
}

/** 规格表单字段（与 `SpecFormState` 对应；`raw` 仅用于展示/来源快照，不参与判定） */
export interface ResistorFormFields {
  /** 阻值表达式（如 10k / 4.7k / 100R / 0R / 10） */
  resistance: string
  /** 封装（下拉合法封装码；空＝不限） */
  package: string
  /** 精度（下拉纯文本，如 ±1%；空＝不限） */
  tolerance: string
  /** 功率（下拉文本，如 1/16W；空＝不限） */
  power: string
  /** 可选电压请求（如 50V；空＝不设） */
  voltage: string
  /** 显式系列（仅电阻；空＝未指定，按既有 GR 处理） */
  series?: 'GR' | 'AG' | ''
  /** 展示/来源快照文本（提交时的 desc；本函数不解析它） */
  raw: string
}

export interface ResistorFormSpec {
  spec: ResistorSpec
  /** 原字段保留边界，正式入口复用既有类别冲突及电压诊断。 */
  validationFields: readonly string[]
}

/**
 * 规格表单字段 → 电阻结构化规格（表单直接构造，不经 desc → extractSpec 回环）。
 *
 * 逐字段复用既有能力：阻值（`parseGenericResistance` / 显式 0Ω / 裸值 unitless）、合法封装 token、
 * 精度文本归一、功率解析与封装推导、电压解析；分支与 `extractResistorSpec` 逐条对齐（含返回 null 的
 * 「既无阻值也无精度/功率」条件）。不新增阻值语法，也不把其它字段内容当阻值。
 *
 * resistance 字段先做完整单值边界校验：非空但不完整的字段不会进入部分匹配，也不会产生 coreValue；
 * 其它字段仍按既有能力保留，由 form 入口统一报 INVALID_FORM_FIELD。
 */
export function specFromResistorFormFields(fields: ResistorFormFields): ResistorFormSpec | null {
  // U2：只对完整明确字段做有限全角字符等价读取；fields/source 与错误 raw 仍保留原文。
  const widthText = (value: string): string => normalizeSpecAtomWidth(value) ?? value
  const resistanceText = widthText(fields.resistance)
  const packageText = widthText(fields.package)
  const toleranceText = widthText(fields.tolerance)
  const powerText = widthText(fields.power)
  const voltageText = widthText(fields.voltage)
  const package_ = extractPackageToken(resistanceText) || extractPackageToken(packageText)
  const tolerance = extractToleranceText(toleranceText)
  const powerFromText = parsePower(powerText)
  const voltageV = parseVoltage(voltageText)
  const voltage = voltageV > 0 ? voltageV : undefined
  const series = fields.series === 'GR' || fields.series === 'AG' ? fields.series : undefined
  // 原裸值门槛只剥离封装和精度；功率/电压文本存在时不能将裸数字升级为有效阻值。
  // 具名 resistance 字段中的显式 0 是零欧姆，与其他字段是否填写无关。
  // 非零裸值继续保留现有多单位/功率门槛，不借零值修复扩展该语义。
  const validationFields = [
    fields.resistance,
    fields.package,
    fields.tolerance,
    fields.power,
    fields.voltage
  ]
  const coreText = resistanceText.trim()
  const core = coreText ? readResistorFormCore(coreText) : null
  const invalidCore = coreText.length > 0 && core === null
  // 恢复既有裸值门槛：功率/电压文本存在时，纯数字不得升级为有效阻值。
  const unitlessOhm = core
    ? parseUnitlessOhm(
        [resistanceText, packageText, toleranceText, powerText, voltageText],
        package_
      )
    : null
  const spec = assembleResistorSpec(
    {
      package_,
      resistance: core?.resistance ?? 0,
      tolerance,
      raw: fields.raw,
      series,
      voltage
    },
    powerFromText,
    core ? isExplicitZeroOhm(resistanceText, true) : false,
    unitlessOhm,
    tolerance,
    invalidCore
  )
  return spec
    ? {
        spec,
        validationFields
      }
    : null
}
