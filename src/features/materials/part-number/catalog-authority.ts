/** 冻结生命周期策略：仅 NRND/EOL/Obsolete 默认排除自动推荐；unknown 不额外禁用。 */
export function lifecycleAllowsAutoRecommendation(entry: {
  readonly catalogLifecycle?: { readonly status?: string }
}): boolean {
  const status = entry.catalogLifecycle?.status
  return status !== 'nrnd' && status !== 'eol' && status !== 'obsolete'
}
