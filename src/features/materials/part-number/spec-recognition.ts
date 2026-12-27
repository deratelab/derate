import type { PartCategory } from '@/domain/part-number/types'
import { matchCategoryName, normalizeCategoryLookupKey } from '@/domain/part-number/category-labels'
import {
  mapSpecWidthCharacters,
  normalizeSpecAtomWidth,
  parseBareDcrValue,
  parseDcrValue,
  formatOhm
} from '@/shared/units/component-units'
import {
  extractResistorSpec,
  hasAmbiguousResistorSpecColumn,
  isMalformedResistorCoreExpression,
  readInvalidResistorSpecColumnCore
} from '@/domain/part-number/categories/resistor/spec'
import { classifyToken, categoryDelimitedValue, isWholeResistanceValueToken } from './search-query'
import { isTcrLabel } from '@/domain/part-number/capability-model'
import { resolveBomFieldRole } from './bom-field-roles'
import { malformedUnderscoreSpecParts } from '@/domain/part-number/query-tokens'
import {
  MANUFACTURER_IDENTITIES,
  type ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
import {
  type UnsupportedDeviceKind,
  type SpecFieldName,
  type RecognizedAttribute,
  emptyQuery
} from './spec-understanding-model'

interface CategoryEvidence {
  /** 携带类别核心参数（单位/显式 0Ω/RKM）的类别 */
  core: PartCategory[]
  /** 次级证据（介质代码 / 类别名同义词） */
  secondary: PartCategory[]
}

/** DCR 标签（沿用 input-context `dcr` 字段别名，不新造单位） */
export const DCR_LABELS: ReadonlySet<string> = new Set(['dcr', 'dccr', '直流电阻'])

/** 有界已识别属性词（冻结 §5.1 列举；未建模 → 恒显示“未验证”） */
const ATTRIBUTE_WORDS: ReadonlyArray<[RecognizedAttribute['key'], readonly string[]]> = [
  ['smd', ['smd']],
  ['lf', ['lf']],
  ['tape', ['编带', '卷盘']],
  ['rohs', ['rohs', 'rosh', '环保', '无铅', '无卤']]
]

/** 别名拆分：全形 / 括号前主体 / 括号内中文名 */
function aliasParts(alias: string): string[] {
  const inner = alias.match(/[（(]([^）)]*)[）)]/)?.[1]?.trim()
  const base = alias.replace(/[（(][^）)]*[）)]/g, '').trim()
  return [alias, base, inner ?? ''].filter((part) => part.length > 0)
}

/**
 * 来源厂家词 → 稳定 ID（由冻结身份表别名**派生**的有界映射）。
 * 不扩展候选厂家身份表、不做模糊公司名授权；歧义词（多个 ID）不授权。
 */
const SOURCE_MANUFACTURER_WORDS: ReadonlyMap<string, ManufacturerId> =
  buildSourceManufacturerWords()

function buildSourceManufacturerWords(): ReadonlyMap<string, ManufacturerId> {
  const byWord = new Map<string, ManufacturerId[]>()
  for (const identity of MANUFACTURER_IDENTITIES) {
    for (const alias of identity.aliases) {
      for (const part of aliasParts(alias)) {
        const key = normalizeCategoryLookupKey(part)
        if (!key) continue
        const ids = byWord.get(key) ?? []
        if (!ids.includes(identity.id)) ids.push(identity.id)
        byWord.set(key, ids)
      }
    }
  }
  const unique = new Map<string, ManufacturerId>()
  for (const [word, ids] of byWord) {
    if (ids.length === 1) unique.set(word, ids[0])
  }
  return unique
}

/** 是否身份表别名中的已知来源词（含未唯一授权词也按来源词保留，但不给 ID） */
export function isKnownSourceWord(token: string): boolean {
  const key = normalizeCategoryLookupKey(token)
  if (!key) return false
  for (const identity of MANUFACTURER_IDENTITIES) {
    for (const alias of identity.aliases) {
      if (aliasParts(alias).some((part) => normalizeCategoryLookupKey(part) === key)) return true
    }
  }
  return false
}

/** 来源厂家词识别（整 token 归一化精确匹配；未授权歧义词返回 null） */
export function sourceManufacturerWord(token: string): ManufacturerId | null {
  return SOURCE_MANUFACTURER_WORDS.get(normalizeCategoryLookupKey(token)) ?? null
}

/** 有界属性识别 */
export function recognizeAttribute(token: string): RecognizedAttribute['key'] | null {
  const key = normalizeCategoryLookupKey(token)
  for (const [attribute, words] of ATTRIBUTE_WORDS) {
    if (words.some((word) => normalizeCategoryLookupKey(word) === key)) return attribute
  }
  return null
}

// ═══════════════════════════════════════════
// 明确特殊器件类型（普通电阻目录不覆盖）
// ═══════════════════════════════════════════

/** 有界器件名称（仅覆盖已确认的类型；不扩成所有传感器或“大功率不支持”） */
const SPECIAL_DEVICE_NAMES: readonly {
  device: UnsupportedDeviceKind
  label: string
  /** 归一化后 token 中出现的器件名片段 */
  fragment: string
}[] = [
  { device: 'thermistor', label: '热敏电阻', fragment: '热敏电阻' },
  { device: 'varistor', label: '压敏电阻', fragment: '压敏电阻' }
]

/**
 * 识别描述/类别/规格文本中的**明确器件类型证据**。
 *
 * - 只接受 `热敏电阻`／`压敏电阻` 器件名片段，或独立 `NTC`／`PTC` 类型词；
 * - 不根据 PN、编号、数量、厂家、未知元数据或字母子串推断；调用方剔除完整来源 PN，
 *   明确元数据标签在本函数中按既有字段角色排除；
 * - TCR 标签后的字段值不承担器件类别（`TCR NTC` 不是器件证据）；
 * - 返回首个命中的器件类型与全部原始证据 token（原文保留，不归一化展示）。
 */
export function detectUnsupportedDevice(
  tokens: readonly string[]
): { device: UnsupportedDeviceKind; label: string; evidence: string[] } | null {
  let pendingTcrValue = false
  let pendingMetadataValue = false
  let found: { device: UnsupportedDeviceKind; label: string; evidence: string[] } | null = null
  for (const token of tokens) {
    // 仅在类型判定投影中去括号边界，不能像类别同义词归一化那样删除括号内容。
    // 仍读取原token展示证据；不改变既有规格/来源注记解析。
    const text = token.replace(/[()（）]/g, '')
    const labeled = text.match(/^([^:：=]+)[:：=](.*)$/)
    if (pendingMetadataValue) {
      pendingMetadataValue = false
      if (!labeled) continue
    }
    if (labeled) {
      const role = resolveBomFieldRole(labeled[1])
      if (
        isTcrLabel(labeled[1]) ||
        [
          'manufacturerPartNumber',
          'manufacturer',
          'compliance',
          'quantity',
          'lineNumber',
          'referenceDesignator',
          'itemNumber',
          'unknown'
        ].includes(role)
      ) {
        pendingTcrValue = false
        pendingMetadataValue = !isTcrLabel(labeled[1]) && !labeled[2]
        continue
      }
    }
    if (isTcrLabel(text)) {
      pendingTcrValue = true
      continue
    }
    const key = normalizeCategoryLookupKey(labeled ? labeled[2] : text)
    if (pendingTcrValue) {
      pendingTcrValue = false
      // TCR的NTC/PTC值不是类型证据；明确的中文器件名称不因此被吞掉。
      if (!SPECIAL_DEVICE_NAMES.some((entry) => key.includes(entry.fragment))) continue
    }
    if (!key) continue
    const named = SPECIAL_DEVICE_NAMES.find((entry) => key.includes(entry.fragment))
    if (named) {
      found ??= { device: named.device, label: named.label, evidence: [] }
      if (!found.evidence.includes(token)) found.evidence.push(token)
      continue
    }
    // 独立 NTC/PTC 类型词（整 token；`SDNT1005...` 等 PN 子串不算）
    if (key === 'ntc' || key === 'ptc') {
      found ??= { device: 'thermistor', label: '热敏电阻', evidence: [] }
      if (!found.evidence.includes(token)) found.evidence.push(token)
    }
  }
  return found
}

/**
 * 尺寸表达式（`5.2×5.0mm` / `2.5×2.0×1.0mm` / `5.2×5.0`）。
 * 尺寸不是任何类别的核心参数：不得按电阻阻值解释（冻结 §2.4 角色分离）。
 */
export const SIZE_FORM =
  /^\d+(?:\.\d+)?\s*[×x*]\s*\d+(?:\.\d+)?(?:\s*[×x*]\s*\d+(?:\.\d+)?)?\s*(?:mm)?$/i

/**
 * 可显式声明的电阻系列码（与专业页可见系列下拉「GR 工业级／AG 车规级」一致）。
 * 仅用于**调用方显式系列条件**的冲突识别；A 默认调用不进入该判定，也不改变既有文本 token 语义。
 */
const EXPLICIT_RESISTOR_SERIES: readonly string[] = ['GR', 'AG']

/** 检查所有显式系列，不以首个一致声明掩盖后续冲突（整 token 匹配，不扩 grammar）。 */
export function conflictingResistorSeries(
  tokens: readonly string[],
  required: 'GR' | 'AG'
): string | null {
  for (const token of tokens) {
    const code = token.trim().toUpperCase()
    if (EXPLICIT_RESISTOR_SERIES.includes(code) && code !== required) return code
  }
  return null
}

/** DCR 标签前缀（与 `parseDcr` 既有语法一致）；只用于切出值片段，不映射标签本身。 */
const DCR_VALUE_PREFIX = /^(?:DCR|直流电阻)\s*[:：=]?\s*/i

/** 裸 mΩ 值片段形状（含非法符号/尾随垃圾）；用于在已知电感上下文内先按 DCR 角色消费。 */
const BARE_MILLIOHM_LIKE = /^[+\-－＋]?\s*\d*\.?\d+\s*mΩ/i

export function isBareMilliohmLike(token: string): boolean {
  return BARE_MILLIOHM_LIKE.test(mapSpecWidthCharacters(token.trim()))
}

/** DCR 标签 + 值同 token 形式（`DCR:0.05Ω` / `DCR:２４０ｍΩ`） */
export function dcrValueOfToken(token: string): number {
  const trimmed = token.trim()
  const labeled = trimmed.match(DCR_VALUE_PREFIX)
  if (labeled) return parseDcrValue(trimmed.slice(labeled[0].length))
  return parseBareDcrValue(trimmed)
}

/**
 * 同 token 是否**显式**带 DCR 值角色（标签后确有值片段）。
 *
 * 单独的 `DCR` 标签仍交给既有 pendingDcr 分支消费；这里只判定“标签+值”形态，
 * 避免把标签本身当作非法 DCR 值提前阻断。
 */
export function hasDcrValueToken(token: string): boolean {
  const trimmed = token.trim()
  // 先走既有真正标签边界：DCRX / DCRDATA 等未知标识不能被当作 DCR 字段。
  if (!hasExplicitDcrLabel(trimmed)) return false
  const labeled = trimmed.match(DCR_VALUE_PREFIX)
  return labeled !== null && trimmed.slice(labeled[0].length).trim() !== ''
}

/**
 * 同 token 是否**显式**带 DCR 角色。
 *
 * `parseDcr` 为兼容历史描述保留了「任意裸 mΩ」fallback；仅凭它无法区分
 * `DCR:0.05Ω` 与合法电阻 `360mΩ`。类别证据收集必须先看角色，再决定是否跳过。
 */
function hasExplicitDcrLabel(token: string): boolean {
  return /(?:^|[^A-Za-z])DCR(?:\s*[:：=]|\s|$|\d)/i.test(token) || token.includes('直流电阻')
}

/** DCR 标签与值分离形式（`DCR` `0.05Ω` / `DCR` `２４０ｍΩ`）：值片段必须是完整合法单值 */
export function dcrValueOfLabeled(token: string): number {
  return parseDcrValue(token)
}

/** Classify the valid suffix with the existing token grammar; never parse or apply a joined value. */
export function malformedUnderscoreFieldOfToken(token: string): SpecFieldName | null {
  const parts = malformedUnderscoreSpecParts(token)
  if (!parts) return null
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    const classification = classifyToken(category, parts.right, emptyQuery(), null, {
      allowBareUnitlessValue: false
    })
    if (classification && !['category', 'dielectric', 'series'].includes(classification.field))
      return classification.field as SpecFieldName
  }
  return null
}

/**
 * 完整输入是否提供了电感上下文（顺序无关）。
 *
 * 裸 mΩ 的角色是**整行语义**，不能由「令牌扫描到它时是否已见过电感证据」决定。
 * 预扫描全部 token，识别既有电感能力（`10μH` 等核心值）与既有类别名证据（`电感`）；
 * 不新增 parser，也不把裸 mΩ 本身当作电感证据。
 */
function hasInductorContext(tokens: readonly string[]): boolean {
  for (const token of tokens) {
    if (DCR_LABELS.has(normalizeCategoryLookupKey(token))) return true
    if (matchCategoryName(token) === 'inductor') return true
    const inductorScratch = emptyQuery()
    if (
      classifyToken('inductor', token, inductorScratch, null, { allowBareUnitlessValue: false })
        ?.field === 'value'
    ) {
      return true
    }
  }
  return false
}

/** 角色感知的核心参数证据收集（消费既有标准规格能力，不新增第二套类别扫描） */
export function collectCategoryEvidence(
  tokens: readonly string[],
  options: { fixedCategory?: PartCategory | null } = {}
): CategoryEvidence {
  const core = new Set<PartCategory>()
  const secondary = new Set<PartCategory>()
  // 先在完整上下文里确定 DCR 角色，再逐 token 收集证据。
  // 固定电感上下文（调用方已声明类别）同样属于整行上下文，不能反过来制造跨类核心。
  const dcrContext = options.fixedCategory === 'inductor' || hasInductorContext(tokens)
  let pendingDcr = false
  for (const token of tokens) {
    // DCR 标签后的下一个 token 就是 DCR 值；成功或失败都按角色消费，不贡献电阻核心。
    if (pendingDcr) {
      pendingDcr = false
      continue
    }
    if (DCR_LABELS.has(normalizeCategoryLookupKey(token))) {
      pendingDcr = true
      continue
    }
    // DCR 角色：显式 DCR 标签 token，或整行存在电感上下文/固定电感类别时的裸 mΩ
    //（包括非法值，避免部分读取为电阻核心）；无这些上下文的合法毫欧电阻
    // 交给下方既有类别核心分类（冻结 §2，不全局改 parseDcr）。
    if (hasExplicitDcrLabel(token) || (dcrContext && isBareMilliohmLike(token))) continue
    // 尺寸表达式不是核心参数（不得按电阻阻值解释）
    if (SIZE_FORM.test(token)) continue
    const delimitedCategory = categoryDelimitedValue(token)?.category
    if (delimitedCategory) {
      core.add(delimitedCategory)
      continue
    }
    const named = matchCategoryName(token)
    if (named) {
      secondary.add(named)
      continue
    }
    // 介质代码 → MLCC 结构证据（X7R 不是电阻 R 码）
    const mlccScratch = emptyQuery()
    if (
      classifyToken('mlcc', token, mlccScratch, null, { allowBareUnitlessValue: false })?.field ===
      'dielectric'
    ) {
      secondary.add('mlcc')
      continue
    }
    // 三类核心参数（仅单位/显式形式；裸数字不是类别证据）
    const resistorScratch = emptyQuery()
    if (
      classifyToken('resistor', token, resistorScratch, null, { allowBareUnitlessValue: false })
        ?.field === 'value'
    ) {
      core.add('resistor')
      continue
    }
    const capacitorScratch = emptyQuery()
    if (
      classifyToken('mlcc', token, capacitorScratch, null, { allowBareUnitlessValue: false })
        ?.field === 'value'
    ) {
      core.add('mlcc')
      continue
    }
    const inductorScratch = emptyQuery()
    if (
      classifyToken('inductor', token, inductorScratch, null, { allowBareUnitlessValue: false })
        ?.field === 'value'
    ) {
      core.add('inductor')
    }
  }
  return { core: [...core], secondary: [...secondary] }
}

/**
 * 明确负核心值探测（电阻自由文本）：token 起始负号，或已绑定 value 标签的
 * 值以负号开头，且去掉负号后是既有完整阻值写法。
 *
 * 负号识别仅限 ASCII `-` 与全角 `－`（U+FF0D）：后者只在此明确负值路径视为非法符号，
 * 不进入全局宽度映射，也不改写原文；form 仍严格拒绝。其余宽字符符号/垃圾不猜测。
 * 返回值只用于诊断文案与“疑似正值”，绝不写入请求、fieldOrigins 或 PN 补缺。
 * 不按任意内部 `-` 判断负值，也不改全局分隔符/PN tokenization。
 */
const NEGATIVE_CORE_LABEL = /^([^\s:：=]{1,12})[:：=]\s*(.+)$/

/** 去掉明确负号（ASCII 或全角）；不是负值返回 null。 */
function withoutNegativeSign(value: string): string | null {
  if (value.startsWith('-') || value.startsWith('－')) return value.slice(1)
  return null
}

export function negativeResistorCoreOfToken(token: string): { suggestion: string } | null {
  const trimmed = token.trim()
  let value: string | null = withoutNegativeSign(trimmed)
  if (value === null) {
    const labeled = trimmed.match(NEGATIVE_CORE_LABEL)
    if (!labeled || resolveBomFieldRole(labeled[1]) !== 'value') return null
    value = withoutNegativeSign(labeled[2].trim())
    if (value === null) return null
  }
  const normalized = normalizeSpecAtomWidth(value) ?? value
  if (!isWholeResistanceValueToken(normalized)) return null
  const spec = extractResistorSpec(normalized)
  if (!spec || !(spec.resistance > 0 || spec.resistanceSpecified)) return null
  return { suggestion: formatOhm(spec.resistance) }
}

/** 已绑定 value 标签的值部分；非标签 token 原样返回（只消费既有角色表）。 */
function coreValueTextOfToken(token: string): string {
  const trimmed = token.trim()
  const labeled = trimmed.match(NEGATIVE_CORE_LABEL)
  if (labeled && resolveBomFieldRole(labeled[1]) === 'value') return labeled[2].trim()
  return trimmed
}

/**
 * 明确非法/歧义的阻值核心表达式。
 *
 * - `1.2R2`：已证实多小数 R 码，不能按 `1.2` 部分读取；
 * - 已知三段列中的同一非法核心：与裸值同一诊断，列内全角仅用于识别；
 * - 完整已知规格列中的重复连字符：含义不唯一，要求手动澄清。
 *
 * 只识别完整值/token；不扫描未知 PN、厂家型号或任意含 `-` 的文本。
 * 宽度映射只用于识别非法表达式，诊断保留原文。
 */
export function invalidResistorCoreOfToken(token: string): { detail: string } | null {
  const value = coreValueTextOfToken(token)
  // 仅做一对一诊断投影判断；不接受映射结果作为合法原子，也不把投影交给正值读取。
  if (isMalformedResistorCoreExpression(mapSpecWidthCharacters(value))) {
    return { detail: `${token}：阻值表达式含多个小数位含义，不能唯一解释，请手动修改后重新提交` }
  }
  if (readInvalidResistorSpecColumnCore(value)) {
    return { detail: `${token}：阻值表达式含多个小数位含义，不能唯一解释，请手动修改后重新提交` }
  }
  if (hasAmbiguousResistorSpecColumn(value)) {
    return { detail: `${token}：完整规格列的分隔符重复，无法唯一解释，请手动澄清后重新提交` }
  }
  return null
}
