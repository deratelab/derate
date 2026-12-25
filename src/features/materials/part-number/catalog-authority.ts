import { isDiscontinuedLifecycleStatus } from '@/features/catalog-records/record-facts'

/** 冻结生命周期策略：仅 NRND/EOL/Obsolete 默认排除自动推荐；unknown 不额外禁用。 */
export function lifecycleAllowsAutoRecommendation(entry: {
  readonly catalogLifecycle?: { readonly status?: string }
}): boolean {
  return !isDiscontinuedLifecycleStatus(entry.catalogLifecycle?.status)
}
