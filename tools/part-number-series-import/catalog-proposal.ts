/**
 * SI-3：confirmed set → `PartDatabaseEntry` 的字段映射与确定性差分。
 *
 * 边界见 `tools/part-number-series-import/workflow/README.md`：
 * - **只提案，不写源码**：`applied: false`。本模块不 import 也不改写任何 catalog 源码；
 *   现有条目由调用方经 `existingEntries` 注入（spec 传真实 `partDatabase`，CLI 同理）。
 * - **输入只来自 confirmed set**：逐字段事实取自 SI-1 `prepare` 的 import result
 *   （`confirmedSkuEvidence.records`）。grammar / 码表 / naming example / generator
 *   的任何输出都不参与，不做笛卡尔组合补位。
 * - **不建立第二套 evaluator**：series-import workflow 将明确标记为
 *   `bundled-unverified` 的 development facts 交给现有 V2 evaluator；提案始终 `applied: false`。
 */
import type { PartCategory, PartDatabaseEntry } from '../../src/domain/part-number/types'
import type { ConfirmedSkuRecord, FieldEvidence, SeriesImportReport } from './types'
import type { SeriesAdapter } from './adapters/types'

export type CatalogDisposition = 'ADD' | 'UNCHANGED' | 'CONFLICT' | 'DEFERRED'

export interface CatalogFieldDiff {
  field: string
  proposed: string
  existing: string | null
}

/**
 * 同一规范化 PN 的**一个来源变体**：身份（category / manufacturer）与映射后 specs。
 * 变体数量 > 1 表示跨来源不一致 → 整个 PN 分组判 `CONFLICT`。
 */
export interface CatalogVariant {
  seriesKey: string
  category: PartCategory
  manufacturer: string
  specs: Record<string, string>
  /** 该变体缺少的必需字段（不猜测补位） */
  missing: string[]
  evidenceIds: string[]
  provenance: string[]
}

export interface CatalogProposalEntry {
  /** 该 PN 分组涉及的系列（一致去重时可能多于一个） */
  seriesKey: string
  seriesKeys: string[]
  normalizedPartNumber: string
  category: PartCategory
  manufacturer: string
  disposition: CatalogDisposition
  /** 由 import result 逐字段事实映射出的 specs（确定性顺序） */
  proposedSpecs: Record<string, string>
  /** 库内同 PN 条目的 specs；不存在为 null */
  existingSpecs: Record<string, string> | null
  /** 身份或 specs 的逐字段差异（UNCHANGED 时为空） */
  fieldDiffs: CatalogFieldDiff[]
  /**
   * 仅当同一 PN 分组内出现**多于一个来源变体**时存在：列出全部分歧来源，
   * 用于「不是 first-wins / last-wins」的可复核证据。
   */
  variants?: CatalogVariant[]
  evidenceIds: string[]
  /** 参与该判定的来源证据定位，供人工复核 */
  provenance: string[]
  reasons: string[]
}

export interface CatalogProposal {
  proposalVersion: 1
  /** 本阶段只提案：不写任何 catalog 源码，不改调用方 catalog */
  applied: false
  seriesKeys: string[]
  entries: CatalogProposalEntry[]
  counts: Record<CatalogDisposition, number>
  /** 同一规范化 PN 被多处确认、且身份与字段**完全一致**时的正常去重记录 */
  duplicates: Array<{
    normalizedPartNumber: string
    /** 参与去重的确认处数（>1 才会登记；同一系列重复输入同样计入） */
    confirmations: number
    /** 涉及的系列（去重后） */
    seriesKeys: string[]
    evidenceIds: string[]
  }>
  /** 缺 SKU 或无来源证据的系列：补资料请求（不标为 catalog 全覆盖） */
  acquisitionRequests: Array<{ seriesKey: string; reason: string; requiredEvidence: string[] }>
  notes: string[]
}

/**
 * 差分实际只消费 adapter 的**系列身份**四元组；grammar / cases / readGrammar 属于 SI-2 语料层。
 *
 * SC-3 的 Scientic 来源批次是按「系列 × 来源上下文」动态分桶的（22 个详细系列，
 * 而非 SI-1 的三家 manifest），没有一一对应的 `SeriesAdapter` 实例。为了让 SC-3 复用
 * 本模块的四分类、单位归一、同 PN 聚合与 fail-closed，这里把入参放宽为身份四元组：
 * 既有调用方传入完整 `SeriesAdapter` 仍然兼容（结构上是它的父集）。
 */
export type CatalogSeriesIdentity = Pick<SeriesAdapter, 'seriesKey' | 'manufacturer' | 'category' | 'series'>

export interface SeriesCatalogInput {
  adapter: CatalogSeriesIdentity
  report: SeriesImportReport
  existingEntries: readonly PartDatabaseEntry[]
  /**
   * 该系列是否具备 ADD 所需的**展示模板**（description / keywords）。
   *
   * 缺省 `true`：既有 SI-1/2/3 调用方均有模板，行为与本次改动前逐字节一致。
   * 显式 `false`：字段完整、库内不存在的 PN **不判 ADD**，改判 `DEFERRED`
   * （reason 标注缺展示模板），**不擅自编造** description / keywords。
   */
  templateAvailable?: boolean
}

/** 各类别的 catalog specs 字段（有序：保证输出确定性） */
export const CATEGORY_SPEC_FIELDS: Readonly<Record<PartCategory, readonly string[]>> = {
  mcu: [], dcdc: [], ldo: [], charger: [],
  mlcc: ['capacitance', 'voltage', 'size', 'dielectric', 'tolerance'],
  inductor: ['inductance', 'tolerance', 'size', 'dcr'],
  resistor: ['resistance', 'tolerance', 'size', 'power']
}

/**
 * catalog 展示用单位归一：**只**登记证据里实际出现、且 catalog 约定写法不同的项。
 * 例：承认书 ⑥额定电压写作 `50 VDC`，catalog 既有约定为 `50V`。
 */
const DISPLAY_UNIT: Readonly<Record<string, string>> = { VDC: 'V' }

/** 描述/关键词模板：仅用于 ADD 提案，按该系列既有 catalog 书写约定生成，不是来源事实 */
export const ENTRY_TEMPLATES: Readonly<
  Record<string, (partNumber: string, specs: Record<string, string>) => { description: string; keywords: string[] }>
> = {
  'cctc-tcc': (_partNumber, specs) => ({
    description: `MLCC ${specs.capacitance} ${specs.tolerance} ${specs.voltage} ${specs.dielectric} ${specs.size}`,
    keywords: [specs.capacitance, specs.size, specs.voltage, specs.dielectric, specs.tolerance, 'CCTC', '三环', '电容', 'MLCC']
  }),
  'scientic-skfb': (partNumber, specs) => ({
    description: `Scientic 模压功率电感 ${specs.inductance} ${specs.tolerance} ${specs.size}`,
    keywords: [
      specs.inductance,
      specs.inductance.replace('μH', 'uH'),
      partNumber.slice(4, 10),
      'Scientic',
      'SKFB',
      '模压',
      '功率'
    ]
  }),
  'giantohm-gr': (_partNumber, specs) => ({
    description: `厚膜电阻 ${specs.resistance} ${specs.tolerance}`,
    keywords: [specs.resistance, specs.tolerance, 'GaintOhm', '鼎声', '电阻']
  })
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function factToSpec(fact: FieldEvidence): string {
  const unit = fact.unit ? (DISPLAY_UNIT[fact.unit] ?? fact.unit) : ''
  return `${fact.normalizedValue}${unit}`
}

/** 从 confirmed record 映射 specs；缺必需字段时返回缺失清单（不猜测补位） */
export function mapConfirmedRecordToSpecs(
  record: ConfirmedSkuRecord,
  category: PartCategory
): { specs: Record<string, string>; missing: string[] } {
  const firstFact = new Map<string, FieldEvidence>()
  for (const field of record.fields) {
    const fact = field.facts[0]
    if (fact) firstFact.set(field.field, fact)
  }
  const specs: Record<string, string> = {}
  const missing: string[] = []
  for (const name of CATEGORY_SPEC_FIELDS[category]) {
    const fact = firstFact.get(name)
    if (!fact || fact.normalizedValue.trim() === '') {
      missing.push(name)
      continue
    }
    specs[name] = factToSpec(fact)
  }
  return { specs, missing }
}

/** 用来源字段构造拟写入条目（仅 ADD 使用；description/keywords 为展示模板） */
export function buildProposedEntry(
  adapter: CatalogSeriesIdentity,
  partNumber: string,
  specs: Record<string, string>
): PartDatabaseEntry | null {
  const template = ENTRY_TEMPLATES[adapter.seriesKey]
  if (!template) return null
  const { description, keywords } = template(partNumber, specs)
  return {
    partNumber,
    manufacturer: adapter.manufacturer,
    category: adapter.category,
    series: adapter.series,
    description,
    keywords,
    specs: { ...specs }
  }
}

function diffSpecs(
  category: PartCategory,
  proposed: Record<string, string>,
  existing: Record<string, string>
): CatalogFieldDiff[] {
  const diffs: CatalogFieldDiff[] = []
  for (const field of CATEGORY_SPEC_FIELDS[category]) {
    const left = proposed[field] ?? null
    const right = existing[field] ?? null
    if (left !== right) diffs.push({ field, proposed: left ?? '', existing: right })
  }
  return diffs
}

/** 变体的身份 + 规范化字段指纹：相同才允许去重 */
function variantKey(variant: CatalogVariant): string {
  return JSON.stringify([variant.category, variant.manufacturer, variant.specs])
}

/** 数组规范化：去重后按字典序排序，消除对输入遍历顺序的依赖 */
function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

/**
 * 变体的**全序**比较。
 *
 * 仅按 `variantKey` 排序时，同一 key 下的多个确认（身份与字段一致、但证据不同）会退化成
 * 依赖输入遍历顺序 —— 不同排列会产出不同的 `variants` 数组，破坏「逐字节一致」。
 * 因此在 key 之后追加 `seriesKey → evidenceIds → provenance` 三个稳定兜底条件；
 * 这三个数组在构造与合并时均已 `uniqueSorted`，比较不依赖其原始顺序。
 */
function compareVariants(left: CatalogVariant, right: CatalogVariant): number {
  return (
    compareText(variantKey(left), variantKey(right)) ||
    compareText(left.seriesKey, right.seriesKey) ||
    compareText(left.evidenceIds.join('\u0000'), right.evidenceIds.join('\u0000')) ||
    compareText(left.provenance.join('\u0000'), right.provenance.join('\u0000'))
  )
}

/**
 * 对一组系列执行确定性差分。
 *
 * 同 PN 的处理顺序（修复 first-wins/last-wins）：
 * 1. **先聚合**全部输入中该规范化 PN 的所有确认；
 * 2. 按 (category, manufacturer, 规范化 specs) 归类为**变体**；
 * 3. 变体唯一 → 允许去重并合并全部 source / evidence；变体多于一个 → 整个 PN 分组判
 *    `CONFLICT`（`variants` 列出全部分歧来源），**暂停该 PN 的 ADD**。
 *
 * 其它不变量：
 * - 输入顺序无关：内部按 `seriesKey` 排序后聚合；变体用 `compareVariants` 做**全序**排序
 *   （key 之后追加 `seriesKey → evidenceIds → provenance` 兜底），证据 / provenance /
 *   seriesKeys 均先去重再排序，条目按 PN 排序——任意输入排列产出逐字节一致的 proposal；
 * - 不产生新增 SKU：`ADD` 仅对变体唯一、字段齐全、且库内不存在的 PN 成立；
 * - 库内条目由调用方注入，多个输入视为共享同一份库（同一 PN 取排序后首个输入的条目）。
 */
export function buildCatalogProposal(inputs: readonly SeriesCatalogInput[]): CatalogProposal {
  const ordered = [...inputs].sort((left, right) => compareText(left.adapter.seriesKey, right.adapter.seriesKey))

  const existingByPn = new Map<string, PartDatabaseEntry>()
  for (const input of ordered) {
    for (const entry of input.existingEntries) {
      const key = entry.partNumber.toUpperCase()
      if (!existingByPn.has(key)) existingByPn.set(key, entry)
    }
  }

  const acquisitionRequests: CatalogProposal['acquisitionRequests'] = []
  const variantsByPn = new Map<string, CatalogVariant[]>()
  /**
   * 每个 PN 的展示模板可得性：同一 PN 只要**任一**来源输入声明有模板即可 ADD。
   * 未声明 `templateAvailable` 的输入按 `true` 处理（缺省兼容既有调用方）。
   */
  const templateAvailableByPn = new Map<string, boolean>()

  for (const input of ordered) {
    const { adapter, report } = input
    if (report.confirmedSkuEvidence.records.length === 0) {
      acquisitionRequests.push({
        seriesKey: adapter.seriesKey,
        reason: 'NO_DIRECT_CONFIRMED_SKU_EVIDENCE',
        requiredEvidence: ['official source explicitly defining SKU-list scope', 'source-backed full part numbers and field rows']
      })
    }
    for (const record of report.confirmedSkuEvidence.records) {
      const { specs, missing } = mapConfirmedRecordToSpecs(record, adapter.category)
      const variant: CatalogVariant = {
        seriesKey: adapter.seriesKey,
        category: adapter.category,
        manufacturer: adapter.manufacturer,
        specs,
        missing,
        // 先规范化再参与排序：去重 + 字典序，避免同一证据在字段/事实层面重复出现时影响顺序
        evidenceIds: uniqueSorted(record.evidenceIds),
        provenance: uniqueSorted(
          record.fields.flatMap((field) =>
            field.facts.map((fact) => `${field.field}@${fact.sourceRef.sourceId}:${fact.sourceRef.locator}`)
          )
        )
      }
      const key = record.normalizedPartNumber
      variantsByPn.set(key, [...(variantsByPn.get(key) ?? []), variant])
      const templateAvailable = input.templateAvailable !== false
      templateAvailableByPn.set(key, (templateAvailableByPn.get(key) ?? false) || templateAvailable)
    }
  }

  const entries: CatalogProposalEntry[] = []
  const duplicates: CatalogProposal['duplicates'] = []

  for (const partNumber of [...variantsByPn.keys()].sort(compareText)) {
    const collected = variantsByPn.get(partNumber) ?? []
    const sorted = [...collected].sort(compareVariants)
    const variantGroups = new Map<string, CatalogVariant[]>()
    for (const variant of sorted) {
      const key = variantKey(variant)
      variantGroups.set(key, [...(variantGroups.get(key) ?? []), variant])
    }

    const mergedEvidenceIds = uniqueSorted(sorted.flatMap((variant) => variant.evidenceIds))
    const mergedProvenance = uniqueSorted(sorted.flatMap((variant) => variant.provenance))
    const mergedSeriesKeys = uniqueSorted(sorted.map((variant) => variant.seriesKey))
    const representative = sorted[0]
    if (!representative) continue
    const existing = existingByPn.get(partNumber) ?? null

    // —— 变体多于一个：整个 PN 分组冲突，暂停 ADD ——
    if (variantGroups.size > 1) {
      entries.push({
        seriesKey: representative.seriesKey,
        seriesKeys: mergedSeriesKeys,
        normalizedPartNumber: partNumber,
        category: representative.category,
        manufacturer: representative.manufacturer,
        disposition: 'CONFLICT',
        proposedSpecs: { ...representative.specs },
        existingSpecs: existing ? { ...existing.specs } : null,
        fieldDiffs: [],
        variants: sorted.map((variant) => ({
          ...variant,
          specs: { ...variant.specs },
          missing: [...variant.missing],
          evidenceIds: [...variant.evidenceIds],
          provenance: [...variant.provenance]
        })),
        evidenceIds: mergedEvidenceIds,
        provenance: mergedProvenance,
        reasons: [
          `同一规范化 PN 存在 ${variantGroups.size} 个来源变体（按 category / manufacturer / 规范化字段归类），整组暂停，不做去重也不允许 ADD`
        ]
      })
      continue
    }

    // —— 变体唯一：允许去重，合并全部 source / evidence ——
    // 判定依据是「该 PN 被确认了多处」而不是「涉及几个 seriesKey」：同一系列重复输入同样属去重。
    if (sorted.length > 1) {
      duplicates.push({
        normalizedPartNumber: partNumber,
        confirmations: sorted.length,
        seriesKeys: mergedSeriesKeys,
        evidenceIds: mergedEvidenceIds
      })
    }

    if (representative.missing.length > 0) {
      entries.push({
        seriesKey: representative.seriesKey,
        seriesKeys: mergedSeriesKeys,
        normalizedPartNumber: partNumber,
        category: representative.category,
        manufacturer: representative.manufacturer,
        disposition: 'DEFERRED',
        proposedSpecs: { ...representative.specs },
        existingSpecs: existing ? { ...existing.specs } : null,
        fieldDiffs: [],
        evidenceIds: mergedEvidenceIds,
        provenance: mergedProvenance,
        reasons: [`confirmed 记录缺必需字段（${representative.missing.join(', ')}），不猜测补位，不提案`]
      })
      continue
    }

    if (!existing) {
      // 展示模板门禁：字段齐备但该系列无模板时不得 ADD（不编造 description / keywords）。
      if (templateAvailableByPn.get(partNumber) === false) {
        entries.push({
          seriesKey: representative.seriesKey,
          seriesKeys: mergedSeriesKeys,
          normalizedPartNumber: partNumber,
          category: representative.category,
          manufacturer: representative.manufacturer,
          disposition: 'DEFERRED',
          proposedSpecs: { ...representative.specs },
          existingSpecs: null,
          fieldDiffs: [],
          evidenceIds: mergedEvidenceIds,
          provenance: mergedProvenance,
          reasons: [
            '该系列缺展示模板（description / keywords）：字段虽已齐备仍不 ADD，等待模板而不编造展示文本'
          ]
        })
        continue
      }
      entries.push({
        seriesKey: representative.seriesKey,
        seriesKeys: mergedSeriesKeys,
        normalizedPartNumber: partNumber,
        category: representative.category,
        manufacturer: representative.manufacturer,
        disposition: 'ADD',
        proposedSpecs: { ...representative.specs },
        existingSpecs: null,
        fieldDiffs: [],
        evidenceIds: mergedEvidenceIds,
        provenance: mergedProvenance,
        reasons: ['来源确认且库内不存在：仅作为提案（本阶段不写 catalog）']
      })
      continue
    }

    const identityDiffs: CatalogFieldDiff[] = []
    if (existing.category !== representative.category) {
      identityDiffs.push({ field: 'category', proposed: representative.category, existing: existing.category })
    }
    if (existing.manufacturer !== representative.manufacturer) {
      identityDiffs.push({ field: 'manufacturer', proposed: representative.manufacturer, existing: existing.manufacturer })
    }
    const specDiffs = diffSpecs(representative.category, representative.specs, existing.specs)
    if (identityDiffs.length > 0 || specDiffs.length > 0) {
      entries.push({
        seriesKey: representative.seriesKey,
        seriesKeys: mergedSeriesKeys,
        normalizedPartNumber: partNumber,
        category: representative.category,
        manufacturer: representative.manufacturer,
        disposition: 'CONFLICT',
        proposedSpecs: { ...representative.specs },
        existingSpecs: { ...existing.specs },
        fieldDiffs: [...identityDiffs, ...specDiffs],
        evidenceIds: mergedEvidenceIds,
        provenance: mergedProvenance,
        reasons: ['来源确认事实与库内既有条目不一致：整条暂停，不覆盖既有条目']
      })
      continue
    }

    entries.push({
      seriesKey: representative.seriesKey,
      seriesKeys: mergedSeriesKeys,
      normalizedPartNumber: partNumber,
      category: representative.category,
      manufacturer: representative.manufacturer,
      disposition: 'UNCHANGED',
      proposedSpecs: { ...representative.specs },
      existingSpecs: { ...existing.specs },
      fieldDiffs: [],
      evidenceIds: mergedEvidenceIds,
      provenance: mergedProvenance,
      reasons: ['来源确认事实与库内既有条目逐字段一致']
    })
  }

  entries.sort((left, right) => compareText(left.normalizedPartNumber, right.normalizedPartNumber))
  duplicates.sort((left, right) => compareText(left.normalizedPartNumber, right.normalizedPartNumber))

  const counts: Record<CatalogDisposition, number> = { ADD: 0, UNCHANGED: 0, CONFLICT: 0, DEFERRED: 0 }
  for (const entry of entries) counts[entry.disposition] += 1

  return {
    proposalVersion: 1,
    applied: false,
    seriesKeys: ordered.map((input) => input.adapter.seriesKey),
    entries,
    counts,
    duplicates,
    acquisitionRequests: acquisitionRequests.sort((left, right) => compareText(left.seriesKey, right.seriesKey)),
    notes: [
      '本阶段只产出提案：不写任何 catalog 源码，catalog 内容与总数由调用方输入保持不变',
      '同 PN 先聚合全部输入再判定：按 category / manufacturer / 规范化 specs 归类变体，变体唯一才允许去重；出现多个变体时整组 CONFLICT 并暂停 ADD，不做 first-wins / last-wins',
      '比较范围：category / manufacturer 身份 + 各类别登记的 specs 字段；description / keywords 是展示与检索辅助，不参与比较',
      '单位归一仅登记证据实际出现且 catalog 约定不同的项（VDC → V）；不做跨单位换算，不做数值四舍五入',
      'ADD 只是候选：入库需独立授权；SKFB252010PL2R2M 的 corpus-only 状态在本次未被改变',
      '展示模板门禁：`templateAvailable === false` 的系列即使字段齐备也不判 ADD，改判 DEFERRED（缺省 true，既有调用方行为不变）',
      'matching 验证由 workflow 将 bundled-unverified development facts 交给 V2 evaluateBusinessPool；提案保持 applied=false，不授予 Catalog 信任'
    ]
  }
}
