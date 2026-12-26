import type {PartCategory,SpecScoreBasis} from '@/domain/part-number/types'
export interface BomDecisionScore {
  /** null 表示没有可用分数；不得用其它口径字段替代。 */
  score: number | null
  /** 新MLCC口径以H保持旧动态分母阈值；其它及历史结果沿用原specMatchScore。 */
  label: string
  diagnostic?: string
}

/**
 * 保留历史评分口径以对比旧策略，不参与来源补充、默认勾选或自动应用。
 * 新MLCC的综合C改为固定分母100，历史门槛使用同次评分的已提交基础项命中率H；
 * 旧/未标basis快照及电阻/电感保持原specMatchScore语义。
 */
export function readBomDecisionScore(candidate: {category:PartCategory;basis?:SpecScoreBasis;score?:number|null;submittedScore?:number|null}): BomDecisionScore {
  if (candidate.basis === 'mlcc-fixed-100-v1') {
    if (candidate.category !== 'mlcc') {
      return {
        score: null,
        label: '已提交基础项命中率',
        diagnostic: '评分元数据口径与候选类别不一致，已阻止按分数自动补缺或应用'
      }
    }
    if (
      typeof candidate.submittedScore !== 'number' ||
      !Number.isFinite(candidate.submittedScore)
    ) {
      return {
        score: null,
        label: '已提交基础项命中率',
        diagnostic: 'MLCC固定总权重评分缺少已提交基础项命中率，已阻止按分数自动补缺或应用'
      }
    }
    return { score: candidate.submittedScore, label: '已提交基础项命中率' }
  }
  return {
    score:
      typeof candidate.score === 'number' && Number.isFinite(candidate.score)
        ? candidate.score
        : null,
    label: '基础规格匹配度'
  }
}

