/** 不可变规则注册表：静态、显式版本、身份唯一。 */
import type { RuleModule, RuleQuery, RuleRegistry } from '@/domain/part-number/rule-core/types'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { capabilitiesForRules } from './capabilities'

function assertIdentity(rule: RuleModule): void {
  const { ruleId, ruleVersion, contentHash, manufacturerId, seriesCode, categoryId } = rule.identity
  for (const [field, value] of Object.entries({
    ruleId,
    ruleVersion,
    contentHash,
    manufacturerId,
    seriesCode,
    categoryId
  })) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error('规则身份缺少 ' + field)
    }
  }
}

export function createRuleRegistry(modules: readonly RuleModule[]): RuleRegistry {
  const frozen = modules.map((rule) => {
    assertIdentity(rule)
    Object.freeze(rule.identity)
    return Object.freeze(rule)
  })
  const seen = new Set<string>()
  for (const rule of frozen) {
    const key = rule.identity.ruleId + '@' + rule.identity.ruleVersion
    if (seen.has(key)) throw new Error('规则重复注册: ' + key)
    seen.add(key)
  }
  const all = Object.freeze(frozen)
  return Object.freeze({
    parse: parseBusinessPartNumber,
    rules: all,
    capabilities: capabilitiesForRules(all),
    find(query: RuleQuery) {
      return all.filter(
        (rule) =>
          (query.manufacturerId === undefined ||
            rule.identity.manufacturerId === query.manufacturerId) &&
          (query.seriesCode === undefined || rule.identity.seriesCode === query.seriesCode) &&
          (query.categoryId === undefined || rule.identity.categoryId === query.categoryId)
      )
    },
    get(ruleId: string, ruleVersion: string) {
      return (
        all.find(
          (rule) => rule.identity.ruleId === ruleId && rule.identity.ruleVersion === ruleVersion
        ) ?? null
      )
    }
  })
}
