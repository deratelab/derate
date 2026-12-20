import type {PartCategory} from '@/domain/part-number/types'
export type SelectionSource = 'parse' | 'match' | 'bom'
import {PART_CATEGORY_LABELS} from '@/domain/part-number/category-labels'
/** 选型结果来源 → 中文标签（对齐 10 列契约） */
const SOURCE_LABELS: Record<SelectionSource, string> = {
  parse: '解析',
  match: '规格匹配',
  bom: 'BOM匹配'
}

/** 单条选型条目 → 10 列导出行 */
export function partToRow(input: {
  /** P2：新版 BOM 来源记录允许未知类别（null）→ 类别列为空，不伪造类别 */
  category: PartCategory | null
  partNumber?: string
  manufacturer?: string
  spec?: { name: string; value: string }[]
  score?: number
  /**
   * 基础规格匹配度快照（`SPEC_MATCH_SCORING_RECOVERY` §7）：
   * 缺省 = 历史记录（十列沿用旧 score）；显式 null = 本次未评估（列为空）；
   * 有效数值 = 本次真实计算（两位小数）。
   */
  specMatchScore?: number | null
  recommended?: boolean
  qty?: number
  source: SelectionSource
  raw: string
  remark?: string
}): Record<string, string> {
  // 推荐只取调用方给出的结论（统一 evaluator 的 recommended 公式）；
  // 不再以 score 阈值推导推荐（docs/architecture.md#selection-compatibility：recommended 不是 score 阈值别名）。
  const recommended = input.recommended === true
  // 新记录有有效 specMatchScore 时第 5 列输出真实规格分；显式 null 为空；
  //     旧记录无新字段时保留原数值与历史兼容，不重写历史行、不冒充新口径。
  const specMatchCell =
    input.specMatchScore === undefined
      ? input.score != null
        ? input.score.toFixed(2)
        : ''
      : input.specMatchScore === null
        ? ''
        : input.specMatchScore.toFixed(2)

  return {
    '类别': input.category ? PART_CATEGORY_LABELS[input.category] : '',
    '料号': input.partNumber ?? '',
    '厂商': input.manufacturer ?? '',
    '规格': (input.spec ?? []).map((p) => `${p.name}=${p.value}`).join(';'),
    '匹配度': specMatchCell,
    '推荐': recommended ? '是' : '否',
    '数量': input.qty != null ? String(input.qty) : '',
    '来源': SOURCE_LABELS[input.source],
    '原始描述': input.raw ?? '',
    '备注': input.remark ?? ''
  }
}

