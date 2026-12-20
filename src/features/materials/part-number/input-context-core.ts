/**
 * 料号输入上下文分类层（`PART_NUMBER_INPUT_CONTEXT_IMPLEMENTATION`）。
 *
 * 唯一行为规格：`docs/architecture.md#input-contract`
 * （输入身份、字段角色、冲突与诊断；具体反例由对应测试保持）。
 *
 * 设计要点：
 * - **三个 context 由调用方显式传入**，共享 parser 不猜测输入来源；
 * - 复用既有 token normalization、RKM/单位解析、合法封装集合与料号 normalization
 *   （`search-query.ts` 的 `classifyToken`、`package-config.ts` 的 `PACKAGE_SIZES`），不重新实现 parser；
 * - `FULL_BOM_ROW` 是保守分类层：只解析确定性规格、裸数字降级、多封装冲突输出 ambiguity（不取第一个）、
 *   metadata / ignore 不进入候选约束与文本评分；
 * - `STRUCTURED_BOM_FIELDS` 字段身份优先：数量/行号/位号/物料编号/未知列不得跨字段解释，
 *   非法字段值报告字段错误且不回退到其它语义；
 * - TCR / 温度 / 耐压进入 capability 模型，compatible/reference 由品类定义和公共 evaluator 判定。
 */
import type { PartCategory, PartDatabaseEntry } from '@/domain/part-number/types'
import type { CatalogContext } from './catalog-context'
import { parseVoltage } from '@/shared/units/component-units'
import { resolveBomFieldRole, type BomFieldRole } from './bom-field-roles'
import { LEGAL_PACKAGES, recordItem, type Draft, type InputClassification, type PartInputContext } from './input-classification'
import { applyStructuredField } from './structured-bom-fields'
import { matchCategoryName } from '@/domain/part-number/category-labels'
import {
  applyCurrentRequest,
  applyTcrRequest,
  buildSeriesRegistry,
  classifyToken,
  consumeResistorVoltageToken,
  isCompletePartNumberToken,
  isResistorSpecAfterTcr,
  normalizeQueryTokens,
  parseSearchQuery
} from './search-query'
import {
  currentDimensionLabel,
  isTcrLabel,
  matchCurrentLabelPhrase,
  parseCurrentAmps,
  parseTcrRequest,
  parseTemperatureRequest,
  type CurrentDimension
} from '@/domain/part-number/capability-model'

export { resolveBomFieldRole, type BomFieldRole } from './bom-field-roles'
export {
  PART_INPUT_CONTEXTS,
  type PartInputContext,
  type ClassificationKind,
  type ClassifiedItem,
  type FieldError,
  type AmbiguityRecord,
  type ConflictRecord,
  type InputClassification
} from './input-classification'
export { matchCategoryName } from '@/domain/part-number/category-labels'

export interface CategoryResolution {
  category: PartCategory | null
  declared: PartCategory | null
  detected: PartCategory | null
  conflict: boolean
}

// ═══════════════════════════════════════════
// 上下文模型
// ═══════════════════════════════════════════

/** 结构化 BOM 字段（保留列名，字段身份优先于正则猜测） */
export interface StructuredBomField {
  /** 列名（原始，不归一化） */
  name: string
  /** 字段值 */
  value: string
}

/** FREE_TEXT_SEARCH：搜索框自由文本（调用方传入完整原文） */
export interface FreeTextSearchInput {
  context: 'FREE_TEXT_SEARCH'
  category: PartCategory
  text: string
}

/** FULL_BOM_ROW：一行原始 BOM 文本（可能包含列值、描述和备注） */
export interface FullBomRowInput {
  context: 'FULL_BOM_ROW'
  category: PartCategory
  text: string
}

/** STRUCTURED_BOM_FIELDS：已按列名/映射规则拆分的 BOM 字段 */
export interface StructuredBomFieldsInput {
  context: 'STRUCTURED_BOM_FIELDS'
  category: PartCategory
  fields: StructuredBomField[]
}

export type PartInput = FreeTextSearchInput | FullBomRowInput | StructuredBomFieldsInput

// ═══════════════════════════════════════════
// 词表与形态判定（全部来自既有权威来源或冻结规则列举）
// ═══════════════════════════════════════════

/** FULL_BOM_ROW 单元格分隔符（不含 `/`：`1/2W` 等规格内部符号保持原义） */
const ROW_CELL_SEPARATOR = /[,\t;；|，\r\n]+/

/** 占位符取值（另含纯短横线 / 纯斜杠 / 空串，见 isPlaceholderCell） */
const PLACEHOLDER_VALUES: ReadonlySet<string> = new Set([
  'n/a',
  'na',
  'null',
  'nil',
  'none',
  'tbd',
  '无',
  '不适用'
])

/** 参与类别检测的字段角色（编号/数量等字段不得贡献类别证据） */
const DETECTION_ROLES: ReadonlySet<BomFieldRole> = new Set<BomFieldRole>([
  'category',
  'series',
  'package',
  'value',
  'description',
  'remark'
])

/**
 * 结构化 BOM 的类别检测文本：只消费允许贡献类别证据的字段。
 * 数量、行号、编号、厂商、能力、合规、未知列等不得因 token 外观间接决定类别。
 */
export function structuredCategoryDetectionText(fields: readonly StructuredBomField[]): string {
  return fields
    .filter((field) => DETECTION_ROLES.has(resolveBomFieldRole(field.name)))
    .map((field) => field.value)
    .join(' ')
}

/** 单元格前置字段标签（如 `TCR:±100ppm/℃`、`耐压：50V`） */
const FIELD_LABEL = /^[A-Za-z\u4e00-\u9fa5]{1,10}\s*[:：]\s*/
const VOLTAGE_TEXT = /^\d+(?:\.\d+)?\s*k?V(?:DC|AC)?$/i
const COMPLIANCE_TEXT = /^(?:rohs|rosh|reach|无铅|无卤|环保|halogen-?free)$/i
const AMBIGUOUS_NUMERIC = /^\d+(?:\.\d+)?$/
const FOUR_DIGIT = /^\d{4}$/

/** 空值 / 占位符判定（空白、`-`、`--`、`N/A`、`NA`、`NULL`、整字段 `/`） */
export function isPlaceholderCell(value: string): boolean {
  const t = value.trim().toLowerCase()
  if (t === '') return true
  if (/^[-–—]+$/.test(t)) return true
  if (/^\/+$/.test(t)) return true
  return PLACEHOLDER_VALUES.has(t)
}

/** 完整 BOM 行 → 单元格（不含 `/`，保证 `1/2W` 等内部符号完整） */
export function splitBomRowCells(text: string): string[] {
  return text.split(ROW_CELL_SEPARATOR)
}

/** 已登记厂商索引（来自可信库；含括号内中文名主体），避免厂商词被当作规格或文本相关度 */
function buildManufacturerIndex(entries: readonly PartDatabaseEntry[]): ReadonlySet<string> {
  const index = new Set<string>()
  for (const entry of entries) {
    const name = (entry.manufacturer ?? '').trim()
    if (!name) continue
    index.add(name.toLowerCase())
    const base = name.replace(/[（(][^）)]*[）)]/g, '').trim().toLowerCase()
    if (base) index.add(base)
    const inner = name.match(/[（(]([^）)]*)[）)]/)?.[1]?.trim().toLowerCase()
    if (inner) index.add(inner)
  }
  return index
}

// ═══════════════════════════════════════════
// 分类草稿
// ═══════════════════════════════════════════

function createDraft(context: PartInputContext, category: PartCategory, entries: readonly PartDatabaseEntry[]): Draft {
  return {
    c: {
      context,
      category,
      categoryConflict: null,
      structural: {},
      capability: {},
      metadata: { ambiguous: [], unknownColumns: [] },
      ignored: [],
      textTokens: [],
      tokens: [],
      items: [],
      fieldErrors: [],
      ambiguities: [],
      conflicts: [],
      exactPartNumber: null,
      crossCategoryPartNumber: null,
      partNumberTokens: [],
      specText: '',
      requestErrors: []
    },
    query: {
      exactPartNumber: null,
      crossCategoryPartNumber: null,
      partNumberTokens: [],
      tokens: [],
      textTokens: [],
      requestErrors: []
    },
    registry: category === 'resistor' ? null : buildSeriesRegistry(category, entries),
    manufacturerIndex: buildManufacturerIndex(entries),
    capabilityExtra: {},
    specParts: [],
    packageCandidates: []
  }
}

/** 类别冲突报告（类别是 hard structural constraint，不得静默改写任一方） */
function applyCategoryResolution(draft: Draft, resolution: CategoryResolution): void {
  const declared = resolution.category
  if (!resolution.conflict || !declared || !resolution.detected) return
  draft.c.categoryConflict = { declared, detected: resolution.detected }
  draft.c.conflicts.push({
    kind: 'category',
    detail: `调用方类别 ${declared} 与文本检测类别 ${resolution.detected} 冲突；类别是 hard structural constraint`
  })
}

/** 歧义裸数字降级：不构成 structural/capability 约束，也不进入文本评分 */
function degradeAmbiguousNumber(draft: Draft, token: string): void {
  draft.c.metadata.ambiguous.push(token)
  recordItem(draft, 'IGNORE', 'ambiguousNumeric', token)
  if (FOUR_DIGIT.test(token) && !LEGAL_PACKAGES.has(token)) {
    const recorded = draft.c.ambiguities.some(
      (a) => a.reason === 'UNREGISTERED_PACKAGE_FORM' && a.values.includes(token)
    )
    if (!recorded) {
      draft.c.ambiguities.push({ field: 'package', values: [token], reason: 'UNREGISTERED_PACKAGE_FORM' })
    }
  }
}

/** 身份型 token（类别 / 厂商 / RoHS / TCR / 温度 / 耐压）：命中即消费，不进入规格或文本评分 */
function consumeIdentityToken(draft: Draft, token: string): boolean {
  if (matchCategoryName(token)) {
    // 电阻复用自由文本的类别冲突判断，不能在 BOM 身份消费时静默丢弃跨类标签。
    if (draft.c.category === 'resistor') classifyToken('resistor', token, draft.query)
    recordItem(draft, 'STRUCTURAL', 'category', token)
    return true
  }
  if (draft.c.metadata.manufacturer === undefined && isKnownManufacturer(draft, token)) {
    draft.c.metadata.manufacturer = token
    recordItem(draft, 'METADATA', 'manufacturer', token)
    return true
  }
  if (COMPLIANCE_TEXT.test(token)) {
    draft.c.metadata.compliance ??= token
    recordItem(draft, 'METADATA', 'compliance', token)
    return true
  }
  if (!draft.query.tcr) {
    const tcr = parseTcrRequest(token)
    if (tcr) {
      draft.query.tcr = tcr
      recordItem(draft, 'CAPABILITY', 'tcr', token)
      return true
    }
  }
  if (!draft.query.temperature) {
    const temperature = parseTemperatureRequest(token)
    if (temperature) {
      draft.query.temperature = temperature
      recordItem(draft, 'CAPABILITY', 'temperature', token)
      return true
    }
  }
  if (draft.c.category === 'resistor' && consumeResistorVoltageToken(token, draft.query)) {
    recordItem(draft, 'CAPABILITY', 'voltage', token)
    return true
  }
  if (draft.c.category !== 'resistor' && VOLTAGE_TEXT.test(token)) {
    const v = parseVoltage(token)
    if (v > 0) {
      draft.capabilityExtra.voltage ??= v
      recordItem(draft, 'CAPABILITY', 'voltage', token)
      return true
    }
  }
  return false
}

/** 已登记厂商判定（长度 < 2 的短词不参与，避免误吞） */
function isKnownManufacturer(draft: Draft, text: string): boolean {
  const t = text.trim().toLowerCase()
  if (t.length < 2) return false
  return draft.manufacturerIndex.has(t)
}

/**
 * 规格片段 token 分类（BOM 上下文）：
 * 只有携带可识别单位 / RKM / 合法封装形态的 token 才可升级为约束；
 * 其余裸数字降级 metadata，剩余词进入文本相关度。
 */
/** current 标签 token：`Irated`、`额定电流`、`Isat:1A`、`Irms=1.5A`（标签 + 值同 token） */
function parseCurrentLabel(token: string): { dim: CurrentDimension; value?: number } | null {
  const dim = currentDimensionLabel(token)
  if (dim) return { dim }
  const match = token.match(/^([A-Za-z\u4e00-\u9fa5]+)\s*[:=]\s*(.+)$/)
  if (!match) return null
  const labeled = currentDimensionLabel(match[1])
  if (!labeled) return null
  const value = parseCurrentAmps(match[2])
  return { dim: labeled, value: value > 0 ? value : undefined }
}

/** 规格片段 token 分类（BOM 上下文） */
function classifySpecTokens(draft: Draft, text: string): void {
  const tokens = normalizeQueryTokens(text)
  let pendingCurrentDim: CurrentDimension | null = null
  let pendingTcr = false
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isPlaceholderCell(token)) {
      draft.c.ignored.push(token)
      continue
    }
    draft.query.tokens.push(token)

    // current 四维（§4.1）：仅电感定义电流 capability；多词标签先于单词标签
    if (draft.c.category === 'inductor') {
      const phrase = matchCurrentLabelPhrase(tokens, i)
      if (phrase) {
        pendingCurrentDim = phrase.dim
        i += phrase.span - 1
        continue
      }
      const labelToken = parseCurrentLabel(token)
      if (labelToken) {
        if (labelToken.value !== undefined) {
          applyCurrentRequest(draft.query, labelToken.dim, labelToken.value)
          pendingCurrentDim = null
        } else {
          pendingCurrentDim = labelToken.dim
        }
        continue
      }
      if (pendingCurrentDim) {
        const dim = pendingCurrentDim
        pendingCurrentDim = null
        const amps = parseCurrentAmps(token)
        if (amps > 0) {
          applyCurrentRequest(draft.query, dim, amps)
          continue
        }
      }
    }

    // TCR 标签 + 值（值无法数值化 → unsupported，终止候选判定）
    if (isTcrLabel(token)) {
      pendingTcr = true
      continue
    }
    if (pendingTcr) {
      pendingTcr = false
      if (draft.c.category !== 'resistor' || !isResistorSpecAfterTcr(token)) {
        applyTcrRequest(draft.query, token)
        recordItem(draft, 'CAPABILITY', 'tcr', token)
        continue
      }
    }

    if (consumeIdentityToken(draft, token)) continue
    const cls = classifyToken(draft.c.category, token, draft.query, draft.registry, {
      allowBareUnitlessValue: false
    })
    if (cls) {
      if (cls.field === 'package') {
        // 封装交由 packageCandidates 统一裁决（多封装冲突不得取第一个）
        const packageValue = draft.query.package ?? token
        draft.query.package = undefined
        draft.packageCandidates.push({ value: packageValue, source: 'token' })
        continue
      }
      recordItem(draft, cls.kind, cls.field, token)
      continue
    }
    if (AMBIGUOUS_NUMERIC.test(token)) {
      degradeAmbiguousNumber(draft, token)
      continue
    }
    draft.query.textTokens.push(token)
    recordItem(draft, 'TEXT_RELEVANCE', 'text', token)
  }
}

/** 仅文本：备注（不得反向覆盖或跨字段解释为结构字段） */
function pushTextOnly(draft: Draft, text: string): void {
  for (const token of normalizeQueryTokens(text)) {
    if (isPlaceholderCell(token)) continue
    draft.query.tokens.push(token)
    draft.query.textTokens.push(token)
    recordItem(draft, 'TEXT_RELEVANCE', 'text', token)
  }
}

// 仅比较已识别的电感双轴尺寸，保留原值作审计，不把小数舍入为封装码。
function inductorFootprintKey(value: string): string {
  return value.replace(/^(\d+(?:\.\d+)?)\s*[×x*]\s*(\d+(?:\.\d+)?)(?:\s*mm)?$/i, '$1×$2')
}

/**
 * 封装候选裁决：
 * - 唯一候选 → 成为 package hard structural constraint；
 * - 多封装冲突 → 输出 ambiguity，**不取第一个**，不产生 package 约束。
 */
function resolvePackageCandidates(draft: Draft): void {
  const candidates = draft.packageCandidates
  if (candidates.length === 0) return
  const distinct = new Map<string, string>()
  for (const { value } of candidates) {
    const key = draft.c.category === 'inductor' ? inductorFootprintKey(value) : value
    if (!distinct.has(key)) distinct.set(key, value)
  }
  if (distinct.size === 1) {
    draft.query.package ??= candidates[0].value
    recordItem(draft, 'STRUCTURAL', 'package', candidates[0].value)
    return
  }

  draft.c.ambiguities.push({ field: 'package', values: [...distinct.values()], reason: 'MULTIPLE_PACKAGES' })
  for (const candidate of candidates) {
    draft.c.metadata.ambiguous.push(candidate.value)
    recordItem(draft, 'IGNORE', 'package', candidate.value)
  }
}

/** 精确料号与描述冲突：只记录，不决定权威来源 */
function recordPartNumberConflicts(draft: Draft): void {
  const q = draft.query
  if (q.partNumberTokens.length === 0) return
  const hasDescriptionSpec =
    q.value !== undefined ||
    q.unitlessValue !== undefined ||
    q.package !== undefined ||
    q.dielectric !== undefined ||
    q.tolerance !== undefined ||
    (q.power ?? 0) > 0 ||
    (q.current !== undefined && Object.keys(q.current).length > 0) ||
    (q.dcrLimit ?? 0) > 0
  if (!hasDescriptionSpec) return
  draft.c.conflicts.push({
    kind: 'partNumberVsDescription',
    detail: '同时检测到料号和描述中的规格，请核对两者是否一致'
  })
}

/** 草稿 → 分类结果（结构/能力/metadata/文本/ignore + 审计） */
function finalize(draft: Draft): InputClassification {
  const { c, query } = draft
  c.structural = {
    value: query.value,
    unitlessValue: query.unitlessValue,
    package: query.package,
    series: query.series,
    dielectric: query.dielectric,
    zeroOhm: query.zeroOhm
  }
  c.capability = {
    tolerance: query.tolerance,
    power: query.power,
    voltage: draft.capabilityExtra.voltage ?? query.voltage,
    dcr: query.dcrLimit,
    current: query.current,
    temperature: query.temperature,
    tcr: query.tcr
  }
  c.requestErrors = [...query.requestErrors]
  c.tokens = [...query.tokens]
  c.textTokens = [...query.textTokens]
  c.partNumberTokens = [...query.partNumberTokens]
  c.exactPartNumber = query.exactPartNumber
  c.crossCategoryPartNumber = query.crossCategoryPartNumber
  c.specText = draft.specParts.join(' ').trim()
  return c
}

// ═══════════════════════════════════════════
// 三上下文分类
// ═══════════════════════════════════════════

/**
 * 分类入口：调用方必须显式声明 context。
 *
 * @param catalog 显式 Catalog 视图（调用方提供；本层不再回退随包库）
 */
// ═══════════════════════════════════════════
// 三上下文分类
// ═══════════════════════════════════════════
/**
 * 分类入口：调用方必须显式声明 context。
 *
 * @param catalog 显式 Catalog 视图（调用方提供；本层不再回退随包库）
 */
export function classifyInputWithResolver(input: PartInput, catalog: CatalogContext, resolveCategory: CategoryResolver): InputClassification {
    const entries = catalog.entries;
    if (input.context === 'FREE_TEXT_SEARCH')
        return classifyFreeText(input, entries, resolveCategory);
    if (input.context === 'FULL_BOM_ROW')
        return classifyFullBomRow(input, entries, resolveCategory);
    return classifyStructuredFields(input, entries, resolveCategory);
}

/**
 * FREE_TEXT_SEARCH：沿用既有 free-text 解析（`parseSearchQuery`），
 * 未带字段身份的裸数字仍是既有裸值候选，不被解释为数量/行号/料号。
 */
/**
 * FREE_TEXT_SEARCH：沿用既有 free-text 解析（`parseSearchQuery`），
 * 未带字段身份的裸数字仍是既有裸值候选，不被解释为数量/行号/料号。
 */
function classifyFreeText(input: FreeTextSearchInput, entries: readonly PartDatabaseEntry[], resolveCategory: CategoryResolver): InputClassification {
    const raw = input.text.trim();
    const query = parseSearchQuery(input.category, raw, entries);
    const draft = createDraft('FREE_TEXT_SEARCH', input.category, entries);
    draft.query = query;
    applyCategoryResolution(draft, resolveCategory(raw, input.category));
    // 审计回放：按既有 token 分类记录 items（不改变 query 语义）
    const scratch = createDraft('FREE_TEXT_SEARCH', input.category, entries);
    for (const token of query.tokens) {
        if (isCompletePartNumberToken(token, entries)) {
            recordItem(draft, 'STRUCTURAL', 'partNumber', token);
            continue;
        }
        const cls = classifyToken(input.category, token, scratch.query, scratch.registry, {
            allowBareUnitlessValue: true
        });
        if (cls) {
            recordItem(draft, cls.kind, cls.field, token);
            continue;
        }
        if (query.textTokens.includes(token)) {
            recordItem(draft, 'TEXT_RELEVANCE', 'text', token);
        }
        else {
            recordItem(draft, 'IGNORE', 'unclassified', token);
        }
    }
    const result = finalize(draft);
    result.specText = raw;
    return result;
}

/**
 * FULL_BOM_ROW：保守分类层。
 *
 * - 只有类别、厂商、RoHS、TCR、温度、耐压等**确定性片段**与
 *   携带单位/RKM/合法封装形态的 token 才进入规格解析；
 * - 前导数量/行号/编号类裸数字（`1`、`1000`）降级 metadata，不成为阻值或封装；
 * - 未登记的四位数字（`1205`/`2015`/`0800`）不得升级为封装，记录 ambiguity；
 * - 多封装冲突输出 ambiguity，不取第一个；
 * - metadata / ignore 不进入候选约束与文本评分。
 */
/**
 * FULL_BOM_ROW：保守分类层。
 *
 * - 只有类别、厂商、RoHS、TCR、温度、耐压等**确定性片段**与
 *   携带单位/RKM/合法封装形态的 token 才进入规格解析；
 * - 前导数量/行号/编号类裸数字（`1`、`1000`）降级 metadata，不成为阻值或封装；
 * - 未登记的四位数字（`1205`/`2015`/`0800`）不得升级为封装，记录 ambiguity；
 * - 多封装冲突输出 ambiguity，不取第一个；
 * - metadata / ignore 不进入候选约束与文本评分。
 */
function classifyFullBomRow(input: FullBomRowInput, entries: readonly PartDatabaseEntry[], resolveCategory: CategoryResolver): InputClassification {
    const draft = createDraft('FULL_BOM_ROW', input.category, entries);
    const raw = input.text.trim();
    applyCategoryResolution(draft, resolveCategory(raw, input.category));
    // 整行即一个库内料号：进入既有完整料号查询流程（内部 `/`、`-`、`_` 不拆分）
    const whole = entries.find((entry) => entry.partNumber.toLowerCase() === raw.toLowerCase());
    if (whole) {
        draft.query.tokens = normalizeQueryTokens(raw);
        if (whole.category === input.category) {
            draft.query.exactPartNumber = whole.partNumber;
            draft.query.partNumberTokens.push(whole.partNumber);
            draft.c.items.push({ kind: 'STRUCTURAL', field: 'partNumber', raw: whole.partNumber });
        }
        else {
            draft.query.crossCategoryPartNumber = whole.partNumber;
        }
        return finalize(draft);
    }
    for (const cell of splitBomRowCells(raw)) {
        const cleaned = cell.replace(FIELD_LABEL, '').trim();
        if (cleaned === '')
            continue;
        if (isPlaceholderCell(cleaned)) {
            draft.c.ignored.push(cleaned);
            continue;
        }
        if (consumeIdentityToken(draft, cleaned))
            continue;
        if (LEGAL_PACKAGES.has(cleaned)) {
            draft.query.tokens.push(cleaned);
            draft.packageCandidates.push({ value: cleaned, source: 'cell' });
            continue;
        }
        // 编号格：保留原文 metadata，不拆解为规格
        if (isCompletePartNumberToken(cleaned, entries)) {
            draft.query.partNumberTokens.push(cleaned);
            draft.c.metadata.itemNumber ??= cleaned;
            recordItem(draft, 'METADATA', 'itemNumber', cleaned);
            continue;
        }
        classifySpecTokens(draft, cleaned);
    }
    resolvePackageCandidates(draft);
    recordPartNumberConflicts(draft);
    return finalize(draft);
}

function classifyStructuredFields(
  input: StructuredBomFieldsInput,
  entries: readonly PartDatabaseEntry[],
  resolveCategory: CategoryResolver
): InputClassification {
  const draft = createDraft('STRUCTURED_BOM_FIELDS', input.category, entries)
  const detectionText = structuredCategoryDetectionText(input.fields)
  applyCategoryResolution(draft, resolveCategory(detectionText, input.category))
  for (const field of input.fields) {
    const role = resolveBomFieldRole(field.name)
    const value = field.value.trim()
    if (isPlaceholderCell(value)) {
      if (value) draft.c.ignored.push(value)
      continue
    }
    applyStructuredField(draft, role, field.name, value, classifySpecTokens, pushTextOnly)
  }
  resolvePackageCandidates(draft)
  recordPartNumberConflicts(draft)
  return finalize(draft)
}

// ═══════════════════════════════════════════
// 搜索消费
// ═══════════════════════════════════════════

export type CategoryResolver=(text:string,declared?:PartCategory|null)=>CategoryResolution
