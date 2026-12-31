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
    const sizeRaw = formatPackageSummary(byName('封装'))
    const size = (sizeRaw.match(/^(01005|\d{4})(?=\s*\()/) || [])[1] || sizeRaw
    const dielectric = byName('介质')
    return [
      size,
      formatReactiveSummary(byName('容值')),
      byName('精度'),
      byName('耐压'),
      dielectric ? normalizeDielectricKey(dielectric) : ''
    ]
      .filter((f) => !isUnknownField(f))
      .join(' ')
  }
  if (parsed.category === 'inductor' && order === 'display') {
    const sizeRaw = formatPackageSummary(byName('封装') || byName('尺寸'))
    const size = (sizeRaw.match(/^(01005|\d{4})(?=\s*\()/) || [])[1] || sizeRaw
    const dcr = byName('DCR')
    const rated = byName('额定电流')
    const sat = byName('饱和电流')
    const rms = byName('温升电流') || byName('有效值电流')
    return [
      size,
      formatReactiveSummary(byName('电感量') || byName('感值')),
      byName('精度'),
      !isUnknownField(dcr) ? formatResistanceSummary(dcr) : '',
      !isUnknownField(rated) ? rated : '',
      !isUnknownField(sat) ? `Isat ${sat}` : '',
      !isUnknownField(rms) ? `Irms ${rms}` : ''
    ]
      .filter((f) => !isUnknownField(f))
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
const IC_TOPOLOGY_SUMMARY: Record<string, string> = {
  buck: 'Buck',
  boost: 'Boost',
  buck_boost: 'Buck-Boost'
}

const IC_CHEMISTRY_SUMMARY: Record<string, string> = {
  li_ion: 'Li-Ion',
  li_polymer: 'Li-Po',
  lifepo4: 'LiFePO4'
}

function formatByteSummary(raw: string): string {
  const bytes = Number(raw)
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2).replace(/\.?0+$/, '')}MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2).replace(/\.?0+$/, '')}KB`
  return `${bytes}B`
}

function formatFreqSummary(raw: string): string {
  const hz = Number(raw)
  if (!Number.isFinite(hz) || hz <= 0) return ''
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(3).replace(/\.?0+$/, '')}GHz`
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(3).replace(/\.?0+$/, '')}MHz`
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(3).replace(/\.?0+$/, '')}kHz`
  return `${hz}Hz`
}

function formatScaledUnitSummary(raw: string, unit: 'V' | 'A'): string {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n >= 1) return `${Number(n.toFixed(3))}${unit}`
  if (n >= 1e-3) return `${Number((n * 1e3).toFixed(3))}m${unit}`
  return `${Number((n * 1e6).toFixed(3))}μ${unit}`
}

function buildIcEntrySummary(entry: PartDatabaseEntry): string {
  const s = entry.specs ?? {}
  const pkg = !isUnknownField(s.size ?? '')
    ? formatPackageSummary(s.size).replace(/^JEDEC-/i, '')
    : ''
  if (entry.category === 'mcu') {
    const flash = s.flashBytes ? formatByteSummary(s.flashBytes) : ''
    const sram = s.sramBytes ? formatByteSummary(s.sramBytes) : ''
    const freq = s.maxFrequencyHz ? formatFreqSummary(s.maxFrequencyHz) : ''
    return [
      pkg,
      !isUnknownField(s.coreArchitecture ?? '') ? s.coreArchitecture.trim() : '',
      flash ? `${flash} Flash` : '',
      sram ? `${sram} RAM` : '',
      freq
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (entry.category === 'dcdc') {
    const topo = IC_TOPOLOGY_SUMMARY[s.topology ?? ''] ?? s.topology ?? ''
    const vin = s.inputVoltageMaxV ? formatScaledUnitSummary(s.inputVoltageMaxV, 'V') : ''
    const voutFixed = s.outputVoltageV ? formatScaledUnitSummary(s.outputVoltageV, 'V') : ''
    const voutMin = s.outputVoltageMinV ? formatScaledUnitSummary(s.outputVoltageMinV, 'V') : ''
    const voutMax = s.outputVoltageMaxV ? formatScaledUnitSummary(s.outputVoltageMaxV, 'V') : ''
    const vout = voutFixed || (voutMin && voutMax ? `${voutMin}~${voutMax}` : voutMin || voutMax)
    const iout = s.outputCurrentMaxA ? formatScaledUnitSummary(s.outputCurrentMaxA, 'A') : ''
    return [pkg, topo, vin ? `Vin≤${vin}` : '', vout ? `Vout ${vout}` : '', iout]
      .filter((v) => !isUnknownField(v))
      .join(' ')
  }
  if (entry.category === 'ldo') {
    const vin = s.inputVoltageMaxV ? formatScaledUnitSummary(s.inputVoltageMaxV, 'V') : ''
    const vout = s.outputVoltageV ? formatScaledUnitSummary(s.outputVoltageV, 'V') : ''
    const iout = s.outputCurrentTypA ? formatScaledUnitSummary(s.outputCurrentTypA, 'A') : ''
    const drop = s.dropoutTypV ? formatScaledUnitSummary(s.dropoutTypV, 'V') : ''
    return [pkg, vin ? `Vin≤${vin}` : '', vout, iout, drop ? `Vdo ${drop}` : '']
      .filter(Boolean)
      .join(' ')
  }
  if (entry.category === 'charger') {
    const chem = IC_CHEMISTRY_SUMMARY[s.batteryChemistry ?? ''] ?? s.batteryChemistry ?? ''
    const cells =
      s.cellCount && Number.isFinite(Number(s.cellCount)) && Number(s.cellCount) > 0
        ? `${Number(s.cellCount)}S`
        : ''
    const ichg = s.chargeCurrentMaxA ? formatScaledUnitSummary(s.chargeCurrentMaxA, 'A') : ''
    const vterm = s.terminationVoltageV ? formatScaledUnitSummary(s.terminationVoltageV, 'V') : ''
    return [pkg, chem, cells, ichg, vterm].filter((v) => !isUnknownField(v)).join(' ')
  }
  return ''
}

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
    return (
      (!isUnknownField(entry.description) ? entry.description : '') || buildIcEntrySummary(entry)
    )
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
  if (entry.category === 'inductor' && order === 'display') {
    const dcr = entry.specs.dcr ?? ''
    const rated = entry.specs.ratedCurrent ?? ''
    const sat = entry.specs.saturationCurrent ?? ''
    const rms = entry.specs.rmsCurrent ?? ''
    return (
      [
        formatPackageSummary(entry.specs.size ?? ''),
        formatReactiveSummary(entry.specs.inductance ?? ''),
        entry.specs.tolerance ?? '',
        dcr ? formatResistanceSummary(dcr) : '',
        rated,
        sat ? `Isat ${sat}` : '',
        rms ? `Irms ${rms}` : ''
      ]
        .filter(Boolean)
        .join(' ') || entry.description
    )
  }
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

/** Resistor rule IDs whose part number directly encodes rated power (not package-table derived). */
const ENCODED_RESISTOR_POWER_RULES = new Set(['uniohm-std', 'cr-13-series'])

/**
 * Whether a candidate's resistor power value comes from package-table derivation rather than
 * a verified catalog record or an explicit power code in the part number itself.
 */
export function isDerivedResistorPowerFact(
  fact: Pick<BusinessFact, 'source' | 'entry' | 'evidence'>
): boolean {
  if (fact.entry.category !== 'resistor') return false
  if (isUnknownField(fact.entry.specs.power ?? '')) return false
  if (fact.source === 'rule-generated') return true
  if (fact.source === 'rule-parsed') {
    const ruleId = (fact.evidence.match as { ruleId?: string } | undefined)?.ruleId
    return !ruleId || !ENCODED_RESISTOR_POWER_RULES.has(ruleId)
  }
  return false
}

/** Description projection only. Never mutate source facts or synthesize a rating from a request. */
export function partDescription(entry: PartDatabaseEntry, source?: BusinessFact['source']): string {
  const ruleDerived = source === 'rule-generated' || source === 'rule-parsed'
  if (source === 'history-only' || (!ruleDerived && !isUnknownField(entry.description)))
    return entry.description
  const known = Object.fromEntries(
    Object.entries(entry.specs).filter(([, value]) => !isUnknownField(value))
  )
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
  if (!parsed || !parsed.complete || parsed.status !== 'matched' || parsed.matches.length === 0)
    return ''
  const match = parsed.matches[0]
  if (resolveManufacturerId(match.manufacturer, match.category) !== manufacturer) return ''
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
    entry.category === 'resistor' && specs.power ? formatPowerSummary(specs.power) : '',
    entry.category === 'mlcc' ? (specs.voltage ?? '') : '',
    entry.category === 'mlcc' && specs.dielectric ? normalizeDielectricKey(specs.dielectric) : ''
  ]
    .filter((value) => !isUnknownField(value))
    .join(' ')
  // Neutral PN source notation is identical for display, copy and export.
  return encoded ? 'PN: ' + encoded : ''
}
