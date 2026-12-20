import type { LocalCatalogRules } from '../../data/catalog/local-catalog-projection'
import type { BusinessFact } from '../../data/part-number/candidate-evaluation'
import type { ManufacturerId, ManufacturerPolicySnapshot } from '../../data/part-number/manufacturer-policy'
import type { AutoRecommendationNamespace, AutoRecommendationSnapshot } from '../../data/part-number/auto-recommendation-preferences'

export interface BusinessContext {
  readonly facts: readonly BusinessFact[]
  readonly catalogRules?: LocalCatalogRules
  readonly policy: ManufacturerPolicySnapshot
  readonly preferredManufacturers: readonly ManufacturerId[]
  /** 唯一设置 owner 的不可变偏好快照；每次提交捕获一次，结果标签/默认选择/自动应用共用。 */
  readonly recommendation: AutoRecommendationSnapshot
  readonly recommendationNamespace: AutoRecommendationNamespace
}
export const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** 当前会话选型历史的硬上限（validateSessionSnapshot 同源约束）。 */
export const SELECTION_HISTORY_LIMIT = 16
