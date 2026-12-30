import { materialRules } from '@/domain/part-number/rule-core'
import { parsedBusinessFact } from './candidate-sources'
import { canonicalPackageCode } from '@/shared/units'
import {
  getPackageConfig,
  isGiantohmAgParsedPart,
  normalizeDielectricKey,
  parseOhm,
  resolveManufacturerId,
  resolveGiantohmResistorSeries,
  shiftDecimal,
  type BusinessFact,
  type ParsedPart,
  type PartDatabaseEntry
} from '@/domain/part-number'

/**
 * 阻值展示文本归一（**纯文本**，不改变数值，不回写 parsed.params）。
 *
 * - 去掉数字与单位之间的空格：`10.00 kΩ` → `10.00kΩ`，`0 Ω` → `0Ω`；
 * - 仅去掉**小数点之后**的无意义尾零：`10.00kΩ` → `10kΩ`、`1.230kΩ` → `1.23kΩ`；
 *   绝不动整数部分尾零（`1230Ω` 保持 `1230Ω`，不可退化为 `123Ω`）。
 *
 * 只做文本归一而不经 `parseFloat` 重新格式化：单位选择（Ω/kΩ/MΩ/mΩ）由来源参数决定，
 * 重新推导会改变单位或引入二次舍入，违背无损约束。
 */
export function compactResistanceText(text: string): string {
  if (!text) return ''
  return text
    .replace(/\s+/g, '')
    .replace(/(\.\d*?)0+(?=[kKmM]?Ω|$)/, '$1')
    .replace(/\.(?=[kKmM]?Ω|$)/, '')
}

/** 界面阻值采用工程单位；仅移位十进制文本，不舍入、不回写规格或导出原值。 */
export function formatResistanceSummary(text: string): string {
  const quantity = parseOhm(text)
  if (!quantity || quantity.value.startsWith('-')) return compactResistanceText(text)
  const value = quantity.value
  if (value === '0') return '0Ω'
  const integer = value.split('.')[0]
  if (integer.length >= 7) return shiftDecimal(value, -6) + 'MΩ'
  if (integer.length >= 4) return shiftDecimal(value, -3) + 'kΩ'
  if (integer !== '0') return value + 'Ω'
  return shiftDecimal(value, 3) + 'mΩ'
}

/** 明确未知字段判定：空串（含纯空白）与 parser 的 `?` 未知标记。 */
function isUnknownField(text: string): boolean {
  const t = text.trim()
  return t === '' || t === '?'
}

/**
 * B 卡电阻**解析结果**标准描述：固定 `封装 阻值 精度 功率`，单 ASCII 空格连接。
 *
 * 与 `buildPartSummary`（电阻同为 `封装 阻值 精度 功率`）等公共函数**语义独立**：
 * 本函数只服务电阻已提交解析结果（字段取自 params、缺值跳过），不改这些函数的功率兜底或 AG 后缀。
 *
 * 真实性边界：
 * - 字段只取自当前已提交 `ParsedPart.params`；不重跑 extractResistorSpec、不按封装补功率、
 *   不使用 Catalog 替代原参数、不根据输入草稿推断；
 * - 缺失 / 空串 / `?` 等明确未知字段按顺序**跳过**，不伪造 0Ω / ±1% / 0W 等默认值；
 * - `0Ω` 是真实已解析零阻，必须保留；保持无损数值（1234Ω→1.234kΩ、1234000Ω→1.234MΩ）；
 * - 不加 RES 前缀、原 PN、厂家、系列、车规级或包装后缀；四字段全缺返回空串。
 */
export function buildResistorParseDescription(parsed: ParsedPart): string {
  if (parsed.category !== 'resistor') return ''
  const byName = (name: string): string => parsed.params.find((p) => p.name === name)?.value || ''
  const sizeCode = (byName('封装').match(/^(01005|\d{4})/) || [])[1] || ''
  const resistance = compactResistanceText(byName('阻值'))
  const tolerance = byName('精度').trim()
  const power = byName('功率').trim()
  const fields = [sizeCode, resistance, tolerance, power].filter((f) => !isUnknownField(f))
  return fields.join(' ')
}

/**
 * B 卡标准描述缺失字段名列表（仅用于参数区「未提供」提示，**不进入复制文本**）。
 * 四字段全缺时返回全部名称，便于说明而非伪造。
 */
export function missingResistorParseFields(parsed: ParsedPart): string[] {
  if (parsed.category !== 'resistor') return []
  const byName = (name: string): string => parsed.params.find((p) => p.name === name)?.value || ''
  // 封装与 formatter 同口径：必须能取出 01005 / 4 位尺寸码才算已提供
  const sizeCode = (byName('封装').match(/^(01005|\d{4})/) || [])[1] || ''
  const missing: string[] = []
  if (isUnknownField(sizeCode)) missing.push('封装')
  if (isUnknownField(byName('阻值'))) missing.push('阻值')
  if (isUnknownField(byName('精度'))) missing.push('精度')
  if (isUnknownField(byName('功率'))) missing.push('功率')
  return missing
}

/**
 * 料号描述（紧凑工程参数风格）：各字段以空格分隔。
 * - **电阻 display**：`封装 阻值 精度 功率`；**MLCC display**：`封装 容值 精度 耐压 介质`；
 *   其余字段和 `export` 沿原顺序。仅为展示层投影，回写数值仍取自 ParsedPart.params，不改请求／score／raw。
 * - 字段取自 ParsedPart.params（封装取尺寸码如 '0402'；阻值去除「数字与单位间空格」如 '200 kΩ' → '200kΩ'）；
 * - 仅在已确认鼎声电阻 AG 明确系列证据时末尾追加「 车规级」，不据此授予认证，也不按子串猜测；
 * - 只显示当前类别已有字段，不从 PN 补造缺失规格；电容/电感无对应字段时返回空串。
 */
// export 仅供 BOM 备注兼容投影，不影响 params 的标准十列序列化。
export function buildPartSummary(
  parsed: ParsedPart,
  order: 'display' | 'export' = 'display'
): string {
  const byName = (name: string): string => parsed.params.find((p) => p.name === name)?.value || ''
  if (parsed.category === 'mlcc' && order === 'display') {
    const dielectric = byName('介质')
    return [
      byName('封装'),
      byName('容值'),
      byName('精度'),
      byName('耐压'),
      dielectric ? normalizeDielectricKey(dielectric) : ''
    ]
      .filter(Boolean)
      .join(' ')
  }
  const sizeRaw = byName('封装')
  const sizeCode = (formatPackageSummary(sizeRaw).match(/^(01005|\d{4})/) || [])[1] || ''
  const power = order === 'display' ? formatPowerSummary(byName('功率')) : byName('功率')
  const tolerance = byName('精度')
  const resistance =
    order === 'display'
      ? formatResistanceSummary(byName('阻值'))
      : compactResistanceText(byName('阻值'))
  const fields = (
    parsed.category === 'resistor' && order === 'display'
      ? [sizeCode, resistance, tolerance, power]
      : [sizeCode, power, tolerance, resistance]
  ).filter(Boolean)
  if (fields.length === 0) return ''
  const isAg = isGiantohmAgParsedPart(parsed)
  return `${fields.join(' ')}${isAg ? ' 车规级' : ''}`
}

/**
 * 编带数量编码文本：`A（10000 只/卷）`。
 * - 输入为 EIA 封装尺寸码（'0402'；'01005' 为标准写法，归一为配置表收录键 0100/0105）；
 * - 未收录封装返回 ''（调用方不展示「编带」项）。
 * 数据源：package-config.ts 封装配置表（SPQ 编带编码 + 编带数量，电阻 GR/AG 系列唯一权威）。
 */
export function buildPackingText(sizeRaw: string): string {
  if (!sizeRaw) return ''
  const sizeCode = (sizeRaw.match(/^(01005|\d{4})/) || [])[1] || ''
  if (!sizeCode) return ''
  // EIA 标准写法 01005 → 配置表收录键 0100/0105（两者配置相同）
  const key = sizeCode === '01005' ? '0100' : sizeCode
  const config = getPackageConfig(key)
  if (!config) return ''
  return `${config.spq}（${config.reelCount} 只/卷）`
}

/**
 * 匹配条目料号描述（紧凑工程参数风格）：各字段以空格分隔。
 * - **电阻 display**：`封装 阻值 精度 功率`；**MLCC display**：`封装 容值 精度 耐压 介质`；
 *   其它字段和 `export` 沿原顺序。仅为展示层投影，回写数值仍取自 entry.specs，不改请求／score／raw 或十列「规格」字符串。
 * - 字段取自 entry.specs（size/power/tolerance/resistance 均为字符串），缺失字段跳过
 *   （如 `0402 200kΩ ±5% 1/16W`）；
 * - 仅在已确认鼎声电阻 AG 明确系列证据（本地仓只读规范 series 字段）时末尾追加「 车规级」，不按 PN 前缀或展示名子串猜测；
 * - specs 四字段全缺 → 回退 entry.description（库内旧条目无结构化规格）。
 * 与 buildPartSummary（ParsedPart 版）互补：本函数面向 MatchResult/PartDatabaseEntry，
 * 仅做展示层转换，不改动 entry.description 数据本身。
 */
// export 保留既有 BOM 备注字段顺序；其他调用默认使用界面顺序。
export function buildEntrySummary(
  entry: PartDatabaseEntry,
  order: 'display' | 'export' = 'display'
): string {
  if (
    entry.category === 'mcu' ||
    entry.category === 'dcdc' ||
    entry.category === 'ldo' ||
    entry.category === 'charger'
  ) {
    return entry.description || ''
  }
  if (entry.category === 'mlcc' && order === 'display') {
    const dielectric = entry.specs.dielectric ?? ''
    const summary = [
      formatPackageSummary(entry.specs.size ?? ''),
      formatReactiveSummary(entry.specs.capacitance ?? ''),
      entry.specs.tolerance ?? '',
      entry.specs.voltage ?? '',
      dielectric ? normalizeDielectricKey(dielectric) : ''
    ]
      .filter(Boolean)
      .join(' ')
    return summary || entry.description
  }
  if (entry.category === 'inductor' && order === 'display')
    return (
      [
        formatPackageSummary(entry.specs.size ?? ''),
        formatReactiveSummary(entry.specs.inductance ?? ''),
        entry.specs.tolerance ?? '',
        entry.specs.dcr ?? '',
        entry.specs.ratedCurrent ?? ''
      ]
        .filter(Boolean)
        .join(' ') || entry.description
    )
  const { size: rawSize = '', power: rawPower = '', tolerance = '' } = entry.specs
  const size = order === 'display' ? formatPackageSummary(rawSize) : rawSize
  const power = order === 'display' ? formatPowerSummary(rawPower) : rawPower
  const resistance =
    order === 'display'
      ? formatResistanceSummary(entry.specs.resistance ?? '')
      : compactResistanceText(entry.specs.resistance ?? '')
  const fields = (
    entry.category === 'resistor' && order === 'display'
      ? [size, resistance, tolerance, power]
      : [size, power, tolerance, resistance]
  ).filter(Boolean)
  if (fields.length === 0) return entry.description
  const isAg = resolveGiantohmResistorSeries(entry) === 'AG'
  return `${fields.join(' ')}${isAg ? ' 车规级' : ''}`
}

/** Display normalization only; matching and exports retain canonical original values. */
export function formatPackageSummary(value: string): string {
  return canonicalPackageCode(value)
}
export function formatPowerSummary(value: string): string {
  const compact = value.replace(/\s+/g, '')
  const powers: Record<string, string> = {
    '0.03125W': '1/32W',
    '0.05W': '1/20W',
    '0.0625W': '1/16W',
    '0.1W': '1/10W',
    '0.125W': '1/8W',
    '0.25W': '1/4W',
    '0.5W': '1/2W'
  }
  return powers[compact] ?? compact
}

/** Exact decimal shifts for common F/H engineering units; never round or alter source parameters. */
export function formatReactiveSummary(value: string): string {
  const match = /^(\d+(?:\.\d+)?)([munpμµ]?)([FH])$/.exec(value.replace(/\s+/g, ''))
  if (!match) return value
  const shifts: Record<string, number> = { '': 0, m: -3, u: -6, μ: -6, µ: -6, n: -9, p: -12 }
  const scalar = shiftDecimal(match[1], shifts[match[2]])
  const magnitude = Number(scalar)
  const power =
    magnitude >= 1 || magnitude === 0
      ? 0
      : magnitude >= 1e-3
        ? -3
        : magnitude >= 1e-6
          ? -6
          : magnitude >= 1e-9
            ? -9
            : -12
  const prefix: Record<number, string> = { 0: '', [-3]: 'm', [-6]: 'μ', [-9]: 'n', [-12]: 'p' }
  return shiftDecimal(scalar, -power) + prefix[power] + match[3]
}

/** Description projection only. Never mutate source facts or synthesize a rating from a request. */
export function partDescription(entry: PartDatabaseEntry, source?: BusinessFact['source']): string {
  const ruleDerived = source === 'rule-generated' || source === 'rule-parsed'
  if (source === 'history-only' || (!ruleDerived && !isUnknownField(entry.description)))
    return entry.description
  const known = Object.fromEntries(
    Object.entries(entry.specs).filter(([, value]) => !isUnknownField(value))
  )
  // Rule-generated and rule-parsed power is derived from package tables, not a verified rating.
  if (ruleDerived) delete known.power
  const summary = buildEntrySummary({ ...entry, description: '', specs: known })
  if (summary) return summary
  if (entry.category !== 'resistor' && entry.category !== 'mlcc' && entry.category !== 'inductor')
    return ''
  const manufacturer = resolveManufacturerId(entry.manufacturer, entry.category)
  if (!manufacturer) return ''
  const parsed = materialRules.parse?.({
    kind: 'parse',
    partNumber: entry.partNumber,
    category: entry.category
  })
  if (!parsed || !parsed.complete || parsed.status !== 'matched' || parsed.matches.length !== 1)
    return ''
  const match = parsed.matches[0]
  if (resolveManufacturerId(match.manufacturer, match.category) !== manufacturer) return ''
  // The matched rule has no per-field provenance for derived ratings. Keep
  // the encoded identifiers and main value only, not power/current/voltage.
  const specs = parsedBusinessFact(match).entry.specs
  const main =
    entry.category === 'resistor'
      ? formatResistanceSummary(specs.resistance ?? '')
      : formatReactiveSummary(
          (entry.category === 'mlcc' ? specs.capacitance : specs.inductance) ?? ''
        )
  const encoded = [
    formatPackageSummary(specs.size ?? ''),
    main,
    specs.tolerance ?? '',
    entry.category === 'mlcc' ? (specs.dielectric ?? '') : ''
  ]
    .filter((value) => !isUnknownField(value))
    .join(' ')
  // Neutral PN source notation is identical for display, copy and export.
  return encoded ? 'PN: ' + encoded : ''
}
