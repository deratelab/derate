/** 规则生成中的协作停止点：只读取预算输入，不决定任务终态。 */
import type { RuleBudget } from './types'

export function ruleBudgetStopped(budget: RuleBudget): boolean {
  if (budget.signal?.aborted) return true
  const now = budget.now ?? Date.now
  return budget.deadline !== undefined && now() >= budget.deadline
}
