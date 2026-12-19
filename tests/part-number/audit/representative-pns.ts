/**
 * 代表 PN 选取：基于真实数据、确定性、不预设数量。
 *
 * 选取规则（用户约定）：
 *   覆盖贡献优先 → 可安全应用模板数量 → 固定 PN 排序作为 tie-break
 *
 * 实现为贪心集覆盖：目标集合 = 已核实记录在真实数据中**实际出现**的产品维度值；
 * 每轮挑选「新增覆盖权重最高」的 PN，直到没有任何候选能新增覆盖为止。
 * 因此入选数量由真实数据决定，而非预设常量。
 */
import type { AuditRecord, DimensionTarget, PnBreakdown, RepresentativeSelection, SelectedPn } from './types'
import { CONFIRMED_TEST_EXPECTATIONS } from './data-audit'
import { applicableTemplates } from './desc-templates'

/** 维度定义与权重（权重体现「覆盖贡献」的相对优先级） */
interface DimensionDef {
  dimension: string
  weight: number
  values: (bd: PnBreakdown) => string[]
}

/** 阻值量级分类 */
export function magnitudeClass(ohm: number): string {
  if (ohm === 0) return 'zero'
  const abs = Math.abs(ohm)
  if (abs < 1) return 'sub-1ohm'
  if (abs < 10) return 'ohm-1-9'
  if (abs < 1000) return 'ohm-10-999'
  if (abs < 1e6) return 'kilo'
  return 'mega'
}

/** 阻值码写法分类（编码边界） */
export function valueCodeForm(code: string): string {
  const upper = code.toUpperCase()
  if (upper === '0R') return 'zero-code'
  if (/^0R\d+$/.test(upper)) return 'sub-ohm-0Rxx'
  if (/^\d+R\d+$/.test(upper)) return 'R-decimal'
  if (/^\d+R$/.test(upper)) return 'ohms-integer'
  if (/^\d+K\d+$/.test(upper)) return 'K-decimal'
  if (/^\d+K$/.test(upper)) return 'kilo'
  if (/^\d+M\d+$/.test(upper)) return 'M-decimal'
  if (/^\d+M$/.test(upper)) return 'mega'
  if (/^\d{4}$/.test(upper)) return 'digit-4'
  if (/^\d{3}$/.test(upper)) return 'digit-3'
  return 'other'
}

const DIMENSIONS: readonly DimensionDef[] = [
  { dimension: 'correction', weight: 5, values: () => [] },
  { dimension: 'confirmedExpectation', weight: 5, values: () => [] },
  { dimension: 'valueForm', weight: 4, values: (bd) => [valueCodeForm(bd.valueCode)] },
  { dimension: 'series', weight: 3, values: (bd) => [bd.series] },
  { dimension: 'size', weight: 3, values: (bd) => [bd.size] },
  {
    dimension: 'boundary',
    weight: 3,
    values: (bd) => {
      if (bd.resistance === 0) return ['zero-ohm']
      if (bd.resistance < 1) return ['low-ohm']
      return []
    }
  },
  { dimension: 'tolerance', weight: 2, values: (bd) => [bd.tolCode] },
  { dimension: 'magnitude', weight: 2, values: (bd) => [magnitudeClass(bd.resistance)] }
]

/** 维度标志（无法由 PN 结构推出的目标） */
export interface DimensionFlags {
  /** 该 PN 存在正式订正记录证据 */
  correction: boolean
  /** 该 PN 存在已确认测试期望（既有断言）证据 */
  confirmedExpectation: boolean
}

/** 是否为已确认测试期望覆盖的料号 */
export function isConfirmedExpectationPn(pn: string): boolean {
  return CONFIRMED_TEST_EXPECTATIONS.some((item) => item.pn === pn)
}

/** 单个 PN 覆盖的维度键 */
export function dimensionKeys(bd: PnBreakdown, flags: DimensionFlags): string[] {
  const keys: string[] = []
  for (const def of DIMENSIONS) {
    if (def.dimension === 'correction') {
      if (flags.correction) keys.push('correction=yes')
      continue
    }
    if (def.dimension === 'confirmedExpectation') {
      if (flags.confirmedExpectation) keys.push('confirmedExpectation=yes')
      continue
    }
    for (const value of def.values(bd)) keys.push(`${def.dimension}=${value}`)
  }
  return keys.sort()
}

/** 维度键 → 权重 */
function weightOfKey(key: string): number {
  const dimension = key.split('=')[0]
  return DIMENSIONS.find((def) => def.dimension === dimension)?.weight ?? 0
}

/** 稳定指纹（FNV-1a 32 位十六进制；仅用于确定性断言，不用于语义） */
export function stableHash(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * 依据已核实记录，确定性选取代表 PN。
 *
 * @param verifiedRecords 审计中已核实（expectedPn 非空）的记录
 */
export function selectRepresentativePns(verifiedRecords: AuditRecord[]): RepresentativeSelection {
  // 目标集合：真实数据实际出现的维度值
  const targetMap = new Map<string, DimensionTarget>()
  const evidenceByPn = new Map<string, { breakdown: PnBreakdown; caseIds: Set<string>; correction: boolean }>()

  for (const record of verifiedRecords) {
    const breakdown = record.breakdown
    if (!breakdown || record.expectedPn === null) continue
    const keys = dimensionKeys(breakdown, {
      correction: record.isCorrection,
      confirmedExpectation: isConfirmedExpectationPn(record.expectedPn)
    })
    for (const key of keys) {
      const existing = targetMap.get(key)
      if (existing) {
        existing.contributorCaseIds.push(record.caseId)
      } else {
        targetMap.set(key, {
          key,
          dimension: key.split('=')[0],
          value: key.slice(key.indexOf('=') + 1),
          weight: weightOfKey(key),
          contributorCaseIds: [record.caseId]
        })
      }
    }
    const evidence = evidenceByPn.get(record.expectedPn)
    if (evidence) {
      evidence.caseIds.add(record.caseId)
      evidence.correction = evidence.correction || record.isCorrection
    } else {
      evidenceByPn.set(record.expectedPn, {
        breakdown,
        caseIds: new Set([record.caseId]),
        correction: record.isCorrection
      })
    }
  }

  const dimensionTargets = [...targetMap.values()]
    .map((target) => ({ ...target, contributorCaseIds: [...target.contributorCaseIds].sort() }))
    .sort((a, b) => a.key.localeCompare(b.key))

  interface Candidate {
    pn: string
    breakdown: PnBreakdown
    keys: string[]
    templateCount: number
    templateIds: string[]
    caseIds: string[]
    correction: boolean
  }

  const candidates: Candidate[] = [...evidenceByPn.entries()]
    .map(([pn, evidence]) => {
      const templates = applicableTemplates(evidence.breakdown)
      return {
        pn,
        breakdown: evidence.breakdown,
        keys: dimensionKeys(evidence.breakdown, {
          correction: evidence.correction,
          confirmedExpectation: isConfirmedExpectationPn(pn)
        }),
        templateCount: templates.length,
        templateIds: templates.map((template) => template.templateId).sort(),
        caseIds: [...evidence.caseIds].sort(),
        correction: evidence.correction
      }
    })
    .sort((a, b) => a.pn.localeCompare(b.pn))

  const covered = new Set<string>()
  const selected: SelectedPn[] = []
  const selectedPns = new Set<string>()

  for (;;) {
    let best: Candidate | null = null
    let bestWeight = -1

    for (const candidate of candidates) {
      if (selectedPns.has(candidate.pn)) continue
      const newKeys = candidate.keys.filter((key) => !covered.has(key))
      if (newKeys.length === 0) continue
      const weight = newKeys.reduce((sum, key) => sum + weightOfKey(key), 0)
      const better =
        best === null ||
        weight > bestWeight ||
        (weight === bestWeight && candidate.templateCount > best.templateCount) ||
        (weight === bestWeight &&
          candidate.templateCount === best.templateCount &&
          candidate.pn < best.pn)
      if (better) {
        best = candidate
        bestWeight = weight
      }
    }

    if (!best) break

    const newKeys = best.keys.filter((key) => !covered.has(key))
    for (const key of newKeys) covered.add(key)
    selectedPns.add(best.pn)
    selected.push({
      pn: best.pn,
      breakdown: best.breakdown,
      dimensionKeys: best.keys,
      newTargetKeys: newKeys,
      coverageWeight: bestWeight,
      applicableTemplateIds: best.templateIds,
      evidenceCaseIds: best.caseIds,
      isCorrection: best.correction,
      reason:
        `新增覆盖 ${newKeys.length} 项维度目标（权重 ${bestWeight}）：${newKeys.join(', ')}；` +
        `可安全应用模板 ${best.templateCount} 个` +
        (best.correction ? '；命中正式订正记录' : '')
    })
  }

  const notSelected = candidates
    .filter((candidate) => !selectedPns.has(candidate.pn))
    .map((candidate) => ({
      pn: candidate.pn,
      reason: '其全部维度目标已被入选 PN 覆盖，避免重复用例'
    }))

  return {
    dimensionTargets,
    selected,
    notSelected,
    deterministicKey: stableHash(
      `${selected.map((entry) => entry.pn).join(',')}|${dimensionTargets.map((t) => t.key).join(',')}`
    )
  }
}
