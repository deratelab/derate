/**
 * 元器件规格解析/格式化工具
 *
 * 提供「料号/描述 → 数值」与「数值 → 展示字符串」的纯函数，
 * 供品类模块与匹配引擎复用，避免各模块内联复制导致逻辑漂移。
 *
 * 与 utils/calculator/common.ts 的分工：common 面向电路计算（带空格、固定精度）；
 * 本模块面向元器件规格文本（紧凑格式、贴合规格书表述）。
 */

/** 去小数尾零：整数省略小数部分（237→'237'），非整数保留最多 maxDecimals 位（4.70→'4.7'） */
function trimDecimalZeros(n: number, maxDecimals: number): string {
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(maxDecimals).replace(/\.?0+$/, '')
}

/**
 * 阻值展示的有效小数位（唯一共享 helper，保持无损精度）。
 *
 * 按量级缩放后的数值 → 输出小数位：**至少 minDecimals**（保留各分支既有
 * 尾零风格，如正式 parser 的 `10.00 kΩ` / `100.0 kΩ` / `4.70 MΩ`），
 * 并按需扩展至能**精确表示**该数值的小数位（不四舍五入、不近似接受）。
 *
 * 先清洗浮点噪声（沿用 mΩ 分支既有 `toPrecision(15)` 做法：
 * `0.0047*1000` 可能是 `4.700000000000001`，不得产生冗余尾数，
 * 也不得把噪声误判成「需要更多小数位」）。
 *
 * @param scaled      已缩放到目标单位的数值（如 kΩ 档的 `value/1e3`）
 * @param minDecimals 分支既有最小小数位（formatOhm：kΩ 2 / MΩ 1 / mΩ 3；
 *                     parseResCode：R≥1e3 2 / R≥1e6 1 / K、M 夹数字 2 /
 *                     纯数字 >3 位 2 / mΩ 3；描述：3）
 */
export function ohmDisplayDecimals(scaled: number, minDecimals: number): number {
  const clean = Number.isFinite(scaled) ? parseFloat(scaled.toPrecision(15)) : scaled
  if (Number.isInteger(clean)) return minDecimals
  for (let d = 1; d <= 15; d++) {
    if (parseFloat(clean.toFixed(d)) === clean) return Math.max(minDecimals, d)
  }
  return Math.max(minDecimals, 15)
}

/** 阻值格式化（紧凑格式：237kΩ / 4.7kΩ / 4.7MΩ / 10mΩ；整数省略小数点） */
export function formatOhm(value: number): string {
  // 0Ω 跳线：直接显示 0Ω（原实现落入 mΩ 分支输出 '0mΩ'，误导；实测反馈问题 0R 支持）
  if (value <= 0) return '0Ω'
  if (value >= 1e6) {
    const mega = value / 1e6
    return `${trimDecimalZeros(mega, ohmDisplayDecimals(mega, 1))}MΩ`
  }
  if (value >= 1e3) {
    const kilo = value / 1e3
    return `${trimDecimalZeros(kilo, ohmDisplayDecimals(kilo, 2))}kΩ`
  }
  if (value >= 1) return `${value}Ω`
  // mΩ 分支保留实际精度（实测反馈：输入 4.7mR 悬停显示 5mΩ 错误）：
  // 原实现 toFixed(0) 把 4.7 四舍五入为 5、0.47 显示为 0；
  // 改用与 kΩ/MΩ 分支一致的 trimDecimalZeros（maxDecimals=3，保证 mΩ 级精度不丢失，
  // 极端小值允许截断）。先 toPrecision(15) 清洗浮点噪音（如 0.0047*1000=4.700000000000001）。
  const milli = parseFloat((value * 1000).toPrecision(15))
  return `${trimDecimalZeros(milli, ohmDisplayDecimals(milli, 3))}mΩ`
}

/** 功率格式化（分数风格：1/16W；≥1W 显示小数）。
 *  与 calculator/common.ts 的 formatPower（小数风格）区分命名。 */
export function formatFractionalPower(value: number): string {
  // 守卫：0/负数/非有限值统一视为无功率，避免产出 1/InfinityW 或 1/NaNW
  if (!Number.isFinite(value) || value <= 0) return '0W'
  if (value >= 1) return `${value}W`
  // 常见规格书分数映射：避免 0.75 被 Math.round(1/0.75)=1 误算为 1/1W（1812/2010→3/4W）
  const common: Array<[number, string]> = [
    [1 / 32, '1/32W'],
    [1 / 20, '1/20W'],
    [1 / 16, '1/16W'],
    [1 / 10, '1/10W'],
    [1 / 8, '1/8W'],
    [1 / 4, '1/4W'],
    [1 / 3, '1/3W'],
    [1 / 2, '1/2W'],
    [3 / 4, '3/4W']
  ]
  for (const [v, s] of common) {
    if (Math.abs(value - v) < 1e-9) return s
  }
  return `1/${Math.round(1 / value)}W`
}

/**
 * 解析功率文本为 W（支持 1/16W 分数与 mW/W 小数）。
 *
 * 只接受**边界完整**的功率表达，不从更长串中截取：
 * - 分数 `1/16W`／`1/16w`／`1 / 16W` 等价，按分子/分母实际数值计算；
 * - 分母为 0 或结果非有限 → 视为无功率（不从 `1/0W` 猜值）；
 * - `/10W`（缺分子）、`1/16`（缺单位）、PN 内的 `06W` 等返回 0，不猜 10W / 1/16W / 6W；
 * - mW 与 W 语义保持；大小写等价仅限单位字母。
 */
export function parsePower(text: string): number {
  if (!text) return 0
  const fraction = text.match(
    /(?:^|[^0-9A-Za-z/._-])(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*W(?![0-9A-Za-z_-])/i
  )
  if (fraction) {
    const start = (fraction.index ?? 0) + fraction[0].indexOf(fraction[1])
    if (/[/-]$/.test(text.slice(0, start).trimEnd())) return 0
    const numerator = parseFloat(fraction[1])
    const denominator = parseFloat(fraction[2])
    if (!(denominator > 0)) return 0
    const value = numerator / denominator
    return Number.isFinite(value) ? value : 0
  }
  const decimal = text.match(/(?:^|[^0-9A-Za-z/._-])(\d+(?:\.\d+)?)\s*(m?W)(?![0-9A-Za-z_-])/i)
  if (decimal) {
    const start = (decimal.index ?? 0) + decimal[0].indexOf(decimal[1])
    // 缺分子/负值即使有空白也不能只截出末尾正数；连字符/点号型号仍是完整原子。
    if (/[/-]$/.test(text.slice(0, start).trimEnd())) return 0
    const value =
      decimal[2].toLowerCase() === 'mw' ? parseFloat(decimal[1]) / 1000 : parseFloat(decimal[1])
    return Number.isFinite(value) ? value : 0
  }
  return 0
}

/** 解析感值文本为 H（支持 μH / µH / uH / mH / nH / H；µ 与 μ 两种微符号等价） */
export function parseInductance(text: string): number {
  if (!text) return 0
  const m = text.match(/(\d+\.?\d*)\s*([μµu]H|mH|nH|H)/i)
  if (!m) return 0
  const value = parseFloat(m[1])
  // 统一 μ（U+03BC）与 µ（U+00B5）为 μ 再比较（同 parseCapacitance 的处理）
  const unit = m[2].toLowerCase().replace('µ', 'μ')
  if (unit === 'mh') return value * 1e-3
  if (unit === 'μh' || unit === 'uh') return value * 1e-6
  if (unit === 'nh') return value * 1e-9
  return value
}

/** 解析 DCR 文本为 Ω（支持 mΩ/Ω，兼容「DCR：」前缀） */
export function parseDcr(text: string): number {
  if (!text) return 0
  const m = text.match(/(?:DCR|直流电阻)\s*[:：]?\s*(\d+\.?\d*)\s*(m?Ω)/i)
  if (m) return m[2].toLowerCase() === 'mω' ? parseFloat(m[1]) / 1000 : parseFloat(m[1])
  const fallback = text.match(/(\d+(?:\.\d+)?)\s*mΩ/i)
  return fallback ? parseFloat(fallback[1]) / 1000 : 0
}

/** 已知 DCR 角色的完整单值形状：十进制 mΩ/Ω；不扩单位，不接受符号/垃圾/多表达式。 */
const DCR_VALUE_SHAPE = /^\d+(?:\.\d+)?\s*m?Ω$/i
const BARE_DCR_MILLIOHM_SHAPE = /^\d+(?:\.\d+)?\s*mΩ$/i

/**
 * 已知 DCR 角色的完整值读取（mΩ/Ω）。
 *
 * 先做完整单值/有限/正值边界，再复用唯一 `normalizeSpecAtomWidth` 与 `parseDcr`
 * 的标签读取；避免 `parseDcr` 裸 fallback 截取整数子串，也避免负号/垃圾/多表达式
 * 被绝对值化或部分读取。支持单位集合不变。
 */
export function parseDcrValue(text: string): number {
  if (!text) return 0
  const mapped = normalizeSpecAtomWidth(text) ?? text.trim()
  if (!DCR_VALUE_SHAPE.test(mapped)) return 0
  const value = parseDcr(`DCR ${mapped}`)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 已知电感上下文中的裸 DCR 值只接受 mΩ；裸 Ω 仍保留既有电阻消歧。 */
export function parseBareDcrValue(text: string): number {
  if (!text) return 0
  const mapped = normalizeSpecAtomWidth(text) ?? text.trim()
  return BARE_DCR_MILLIOHM_SHAPE.test(mapped) ? parseDcrValue(mapped) : 0
}

const CURRENT_LABEL_PATTERN =
  /(?:^|[^0-9A-Za-z._-])(?:额定电流|饱和电流|温升电流|有效电流|电流|Irated|Isat|Irms|rated\s*current|saturation\s*current|heat\s*rating\s*current)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*(u|µ|μ|m)?A(?![0-9A-Za-z_-])/i
const CURRENT_BARE_PATTERN = /(?:^|[^0-9A-Za-z._-])(\d+(?:\.\d+)?)\s*(u|µ|μ|m)?A(?![0-9A-Za-z_-])/i

function currentScaleExponent(prefix: string | undefined): number {
  if (!prefix) return 0
  const lower = prefix.toLowerCase()
  if (lower === 'm') return -3
  if (lower === 'u' || lower === 'µ' || lower === 'μ') return -6
  return 0
}

/** 解析电流文本为 A（统一支持 uA/µA/μA/mA/A 与额定/饱和/温升电流前缀，防止型号误匹配） */
export function parseCurrent(text: string): number {
  if (!text) return 0
  const labeled = text.match(CURRENT_LABEL_PATTERN)
  if (labeled) {
    const value = Number(`${labeled[1]}e${currentScaleExponent(labeled[2])}`)
    return Number.isFinite(value) && value > 0 ? value : 0
  }
  const bare = text.match(CURRENT_BARE_PATTERN)
  if (!bare) return 0
  const start = (bare.index ?? 0) + bare[0].indexOf(bare[1])
  if (/[-−－]$/.test(text.slice(0, start).trimEnd())) return 0
  const value = Number(`${bare[1]}e${currentScaleExponent(bare[2])}`)
  return Number.isFinite(value) && value > 0 ? value : 0
}

// ═══════════════════════════════════════════════════════
// 电容（MLCC）单位解析 / 格式化（SI 统一为 F、V）
// ═══════════════════════════════════════════════════════

/** 解析容值文本为 F（支持 pF/nF/μF/µF/uF/mF/F） */
export function parseCapacitance(text: string): number {
  return parseCapacitanceValue(text) ?? 0
}

/** 容值字段：未识别返回 null，显式 0F 返回 0，供字段入口保留原首个匹配语义。 */
export function parseCapacitanceValue(text: string): number | null {
  if (!text) return null
  const m = text.match(/(\d+(?:\.\d+)?)\s*(pF|nF|μF|µF|uF|mF|F)\b/i)
  if (!m) return null
  // 统一 μ（希腊字母 U+03BC）与 µ（微米符号 U+00B5）为 u 再比较
  const unit = m[2].toLowerCase().replace('µ', 'u').replace('μ', 'u')
  // 用原始十进制文本移位后一次转 number，避免乘法尾差；不截断有效数字，
  // 防止不同容值被舍入成相同的权威 Decimal 匹配请求。
  const exponent =
    unit === 'pf' ? -12 : unit === 'nf' ? -9 : unit === 'uf' ? -6 : unit === 'mf' ? -3 : 0
  return Number(`${m[1]}e${exponent}`)
}

/** 格式化容值（F → 紧凑可读字符串：100nF / 4.7μF / 10pF） */
export function formatCapacitance(farads: number): string {
  if (!Number.isFinite(farads) || farads <= 0) return '0F'
  if (farads >= 1e-3) return `${trimNum(farads * 1e3)}mF`
  if (farads >= 1e-6) return `${trimNum(farads * 1e6)}μF`
  if (farads >= 1e-9) return `${trimNum(farads * 1e9)}nF`
  return `${trimNum(farads * 1e12)}pF`
}

function voltageInVolts(digits: string, unit: string): number {
  const value = parseFloat(digits)
  return unit.toLowerCase() === 'kv' ? value * 1000 : value
}

/** 解析描述中的耐压文本为 V；保留既有首个匹配与自由文本语法。 */
export function parseVoltage(text: string): number {
  if (!text) return 0
  const m = text.match(/(\d+(?:\.\d+)?)\s*(k?V)/i)
  return m ? voltageInVolts(m[1], m[2]) : 0
}

/** 明确独立电压值：完整消费一个有限正值，不从表达式、注记或型号中截取。 */
export function parseVoltageValue(text: string): number {
  const atom = normalizeSpecAtomWidth(text) ?? text.trim()
  const m = atom.match(/^(\d+(?:\.\d+)?)\s*(k?V)(?:DC)?$/i)
  if (!m) return 0
  const value = voltageInVolts(m[1], m[2])
  return Number.isFinite(value) && value > 0 ? value : 0
}

// ═══════════════════════════════════════════════════════
// 封装尺寸归一化（电阻/电感/MLCC 共用）
// ═══════════════════════════════════════════════════════

/** Physical chip dimensions, distinct from vendor series and resistor power tables. */
export const MLCC_PACKAGE_OPTIONS = [
  '01005',
  '0201',
  '0402',
  '0603',
  '0805',
  '1206',
  '1210',
  '1808',
  '1812',
  '2010',
  '2220',
  '2512'
] as const
export const RESISTOR_PACKAGE_OPTIONS = MLCC_PACKAGE_OPTIONS.filter(
  (code) => code !== '01005' && code !== '1808' && code !== '2220'
)
/** Legacy resistor spelling remains recognized, but is not a form option. */
export const RESISTOR_PACKAGE_TOKENS = [
  '01005',
  '0100',
  '0105',
  ...RESISTOR_PACKAGE_OPTIONS
] as const
export const MLCC_PACKAGE_TOKENS = [...MLCC_PACKAGE_OPTIONS, '0100', '0105'] as const

/** Explicit pair evidence only. 4520 is MLCC-specific (TDK C4520 / EIA 1808). */
export const CHIP_EIA_METRIC_PAIRS: ReadonlyMap<string, string> = new Map([
  ['01005', '0402'],
  ['0201', '0603'],
  ['0402', '1005'],
  ['0603', '1608'],
  ['0805', '2012'],
  ['1206', '3216'],
  ['1210', '3225'],
  ['1812', '4532'],
  ['2010', '5025'],
  ['2220', '5750'],
  ['2512', '6432']
])
export const MLCC_1808_METRIC = '4520'
/** Existing generic recognition order (including inductor dimensions). */
const EIA_SIZE_CODES: readonly string[] = [...MLCC_PACKAGE_OPTIONS, '2520', '2828', '3030']

/**
 * metric 尺寸码 → EIA 码
 * 注：不含 '0603'（避免与 EIA 0603 歧义；metric 0603=0201 属少见写法，按 EIA 0603 优先处理）
 */
const METRIC_TO_EIA: Readonly<Record<string, string>> = Object.fromEntries(
  [...CHIP_EIA_METRIC_PAIRS]
    .filter(([inch]) => !['01005', '0201', '1812', '2220'].includes(inch))
    .map(([inch, metric]) => [metric, inch])
)

/** Murata 等厂商的两位尺寸短码 → EIA 码 */
const SHORT_SIZE_TO_EIA: Record<string, string> = {
  '03': '0201',
  '15': '0402',
  '18': '0603',
  '21': '0805',
  '31': '1206',
  '32': '1210',
  '42': '1808',
  '43': '1812',
  '55': '2220'
}

/** 容值/尺寸等格式化用：去尾零 */
function trimNum(n: number): string {
  const rounded = Math.round(n * 1000) / 1000
  return String(rounded)
}

/** MLCC 封装码 → EIA 码（metric→EIA，如 1608→0603；短码如 18→0603） */
export function fmtMlccSize(code: string): string {
  if (!code) return ''
  const c = code.toUpperCase().trim()
  if (SHORT_SIZE_TO_EIA[c]) return SHORT_SIZE_TO_EIA[c]
  if (EIA_SIZE_CODES.includes(c)) return c
  if (METRIC_TO_EIA[c]) return METRIC_TO_EIA[c]
  return c
}

/**
 * 尺寸归一化：把各种尺寸写法（EIA 码 / metric 码 / mm 尺寸 / 短码）归一为统一 token。
 * - "0603" → "0603"
 * - "1608" → "0603"
 * - "2.5×2.0mm" → "2520"
 * - "3225 (1210)" → "1210"
 */
export function normalizeSize(text: string): string {
  if (!text) return ''
  const t = text.toUpperCase().trim()

  // 1) 直接命中 EIA 码（含 mm 码 token）
  for (const e of EIA_SIZE_CODES) {
    if (t.includes(e)) return e
  }
  // 2) metric → EIA
  for (const metric of Object.keys(METRIC_TO_EIA)) {
    if (t.includes(metric)) return METRIC_TO_EIA[metric]
  }
  // 3) 整串两位短码
  const short = t.match(/^(\d{2})$/)
  if (short && SHORT_SIZE_TO_EIA[short[1]]) return SHORT_SIZE_TO_EIA[short[1]]
  // 4) mm 尺寸 → mil 码（2.5×2.0 → 2520；2.5×2.0×1.0 → 252010）
  const dims = t.match(/(\d+(?:\.\d+)?)\s*[X×*]\s*(\d+(?:\.\d+)?)(?:\s*[X×*]\s*(\d+(?:\.\d+)?))?/)
  if (dims) {
    // 每维补零到 2 位：0.8 → '08'、0.5 → '05'。
    // 原实现直接 String(round(v*10))，会把 '1.6×0.8mm' 拼成 '168'（应为 mil 码 '1608'），
    // 使 mm 尺寸永远无法落到 metric 码上（D-2 修复）。
    const mil = [dims[1], dims[2], dims[3]]
      .filter(Boolean)
      .map((v) => String(Math.round(parseFloat(v) * 10)).padStart(2, '0'))
      .join('')
    // mil 码与 metric 码是同一物理尺寸的两种写法，须收敛到同一 token：
    // 原实现直接返回 mil 码，导致 '3.2×2.5mm'→'3225' 而 '3225'→'1210'（metric→EIA）不一致，
    // 同一封装两种写法归一结果不同，尺寸槽位得分为 0（D-2 修复）。
    return METRIC_TO_EIA[mil] ?? mil
  }
  // 5) 兜底：去非字母数字
  return t.replace(/[^A-Z0-9]/g, '')
}

/**
 * 精度文本归一化（去 ±/空格并小写），便于电感/MLCC 精度槽位比对。
 *
 * A02-6：同一实现归 units 叶层（纯函数，无领域反向依赖）；
 * 所有消费者直接读取本模块；不保留 Legacy 再导出。
 * 语义逐字节不变：先去掉全部 `±`，再压缩所有空白，最后小写。
 */
export function normalizeToleranceKey(tolerance: string): string {
  return tolerance.replace(/±/g, '').replace(/\s+/g, '').toLowerCase()
}

/**
 * 数值精度百分比（`±0.5%` / `0.5%` / `±1%` → 0.5 / 1）；非数值或异单位形式返回 null。
 *
 * `SPEC_MATCH_SCORING_RECOVERY` §4：同单位数值精度按**实际允差 ≤ 要求允差**比较
 * （±0.5% 满足 ±1%，±5% 不满足 ±1%）。不可比较形式（字母等级码、pF 等）返回 null，
 * 由调用方回落到既有归一化相等口径并保留 unknown/reference，不新造等级换算。
 */
export function tolerancePercentOf(tolerance: string): number | null {
  const matched = tolerance.replace(/\s+/g, '').match(/^[±+]?(\d+(?:\.\d+)?)%$/i)
  return matched ? Number(matched[1]) : null
}

/**
 * 电阻容差片段的**窄兼容**投影。
 *
 * 容差表达内的全角数字与全角百分号与 ASCII 等价：`±５％` → `±5%`。
 * 只转换容差表达本身：不做全局 NFKC、不把 PN/内部编号转数字、不改变 m/M 大小写语义，
 * 也不把全角未知编号、裸值或 metadata 升格为规格。非容差片段返回 null。
 */
export function normalizeToleranceExpression(text: string): string | null {
  const mapped = normalizeSpecAtomWidth(text) ?? text.trim()
  const matched = mapped.match(/^[±+]?\s*(\d+(?:\.\d+)?)\s*%$/)
  if (!matched) return null
  return `±${matched[1]}%`
}

// ═══════════════════════════════════════════
// U2：规格原子全角字符等价（单一有限映射）
// ═══════════════════════════════════════════

/**
 * 规格原子字符映射：全角数字、十进制点、既有单位语法用到的 Latin 字母、百分号。
 *
 * 只映射字符本身，保留大小写；不映射全角符号（负号/加号/斜杠等）与全角 PN 字母，
 * 因此不会把任意全角串改写为 ASCII 或新造语法。`x/X` 仅服务既有尺寸表达式。
 */
const SPEC_WIDTH_MAP = new Map<string, string>(
  (() => {
    const entries: Array<[string, string]> = [
      ['．', '.'],
      ['％', '%'],
      ['＊', '*']
    ]
    for (let code = 0xff10; code <= 0xff19; code++) {
      entries.push([String.fromCharCode(code), String.fromCharCode(code - 0xfee0)])
    }
    for (const letter of ['A', 'F', 'H', 'K', 'M', 'N', 'O', 'P', 'R', 'U', 'V', 'W', 'X']) {
      const code = letter.charCodeAt(0)
      entries.push([String.fromCharCode(code + 0xfee0), letter])
      entries.push([String.fromCharCode(code + 0x20 + 0xfee0), letter.toLowerCase()])
    }
    return entries
  })()
)

/**
 * 一对一全角规格字符投影（不改变字符串长度）。
 *
 * 只用于规格原子边界查找（tokenizer shadow）与 `normalizeSpecAtomWidth` 的有限形状判定；
 * 调用方必须仍使用原串做身份/来源/展示。不做 NFKC，也不改写全角符号或 PN 字母。
 */
export function mapSpecWidthCharacters(text: string): string {
  let mapped = ''
  for (const char of text) mapped += SPEC_WIDTH_MAP.get(char) ?? char
  return mapped
}

/** 完整数值规格原子的有限形状：只判断是否被单一既有语法完整消费，不做数值解释。 */
const SPEC_ATOM_SHAPE = new RegExp(
  '^(?:' +
    // 百分比容差（与既有 ±/+/空白语义一致）
    '[±+]?\\s*\\d+(?:\\.\\d+)?\\s*%' +
    // 电阻标准单位（含 1.R / 1. R / 10kR 的既有尾随点与单位前空白）
    '|\\d+\\.?\\d*\\s*(?:MΩ|M(?:ohm)?|kΩ|K(?:ohm)?|k|K|Ω|R|ohm)' +
    '|\\d+\\.?\\d*\\s*[KMkm][Rr]' +
    // R 码：整数 + R + 小数位，或普通小数 + R；不再接受 1.2R2 这类多小数语义
    '|\\d+[Rr]\\d{0,3}' +
    '|\\d+\\.\\d+[Rr]' +
    // RKM（4K7 / 4M7 / 10K5）：K/M 必须夹在整数之间，不接受小数前置
    '|\\d+[KMkm]\\d+' +
    // 毫欧（小写 m，与既有 parseGenericResistance 一致）
    '|\\d+\\.?\\d*\\s*m(?:Ω|R|ohm)' +
    // R 前导（R10 / R02）
    '|[Rr]\\d{1,3}' +
    // 分数功率（1/16W；仅 ASCII 斜杠属于既有语法）
    '|\\d+(?:\\.\\d+)?\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*m?[Ww]' +
    // 既有数值单位：H/F/V/A/W（含 mH/mF 与三种微前缀；大小写在映射时保留）
    '|\\d+(?:\\.\\d+)?\\s*(?:[pPnNuUmMµμ]?[FH]|[uUmMµμ]?[Aa]|[mM]?[Ww]|[kK]?[Vv])' +
    // 尺寸表达式（4×4 / 2.5×2.0mm；x 的大写形式仅用于既有尺寸写法）
    '|\\d+(?:\\.\\d+)?(?:\\s*[xX×*]\\s*\\d+(?:\\.\\d+)?){1,2}(?:\\s*mm)?' +
    // 裸数字（裸封装/裸值沿用既有分类；不在此处升格）
    '|\\d+(?:\\.\\d+)?' +
    ')$',
  // 与下游既有 units/regex 一致的大小写接受度；映射结果保持原大小写，不做 lowercase。
  'i'
)

/** 规格原子内的十进制数值必须有限：超长数字不得由本映射升格为 Infinity 请求。 */
function hasFiniteSpecNumbers(mapped: string): boolean {
  for (const run of mapped.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!Number.isFinite(Number(run))) return false
  }
  return true
}

/**
 * U2 单一有限全角规格映射：**仅当**输入是完整的明确数值规格原子/专业字段，
 * 且含可映射全角字符时，返回保留大小写的 ASCII 投影；否则返回 null。
 *
 * - 不处理完整输入/PN/来源注记/系列/介质/任意词；不在 token 内截取子串。
 * - 负号、多表达式、垃圾、全角 PN 字母、非有限写法不被转换（仍由既有校验拒绝）。
 * - 调用方保留原文；该投影只用于已知规格语义的等价读取。
 */
export function normalizeSpecAtomWidth(text: string): string | null {
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  const mapped = mapSpecWidthCharacters(trimmed)
  if (mapped === trimmed) return null
  if (!SPEC_ATOM_SHAPE.test(mapped)) return null
  return hasFiniteSpecNumbers(mapped) ? mapped : null
}

/** Only the explicit EIA presentation prefix is interchangeable; preserve every other package name. */
export function canonicalPackageCode(value: string): string {
  return value.replace(/^EIA[-\s]*(?=\d{4,5}$)/i, '')
}
