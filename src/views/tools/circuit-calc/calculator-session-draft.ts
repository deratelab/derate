/**
 * 电路计算器运行期同会话内存草稿存储。
 *
 * 严格约束：
 * - 纯内存保存，绝不写入 localStorage / sessionStorage / URL query，重启自动清空恢复出厂默认；
 * - Buck 设计、Boost 设计、Buck 快速纹波、Boost 快速纹波及各独立计算器使用独立键彻底隔离；
 * - 状态生效优先级由各页面按「物料选型反向带回补丁 > 运行期内存草稿 > 出厂默认」严格执行。
 */
export type CalculatorDraftKey =
  | 'buck-calculator:design'
  | 'boost-calculator:design'
  | 'ripple-estimator:buck'
  | 'ripple-estimator:boost'
  | 'ldo-calculator'
  | 'lc-filter-calculator'
  | 'class-d-lc-filter'
  | 'rc-snubber-calculator'
  | 'resistor-network-calculator'

const sessionDrafts = new Map<CalculatorDraftKey, unknown>()

function cloneDraft<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // 回退 JSON 深拷贝
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

export function saveCalculatorSessionDraft<T>(key: CalculatorDraftKey, draft: T): void {
  sessionDrafts.set(key, cloneDraft(draft))
}

export function getCalculatorSessionDraft<T>(key: CalculatorDraftKey): T | null {
  if (!sessionDrafts.has(key)) return null
  return cloneDraft(sessionDrafts.get(key) as T)
}

export function clearCalculatorSessionDraft(key?: CalculatorDraftKey): void {
  if (key === undefined) {
    sessionDrafts.clear()
    return
  }
  sessionDrafts.delete(key)
}
