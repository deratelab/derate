/** Single-rule pattern matcher shared by business-parser and GR/AG RuleModule without pulling in all assets. */
import type { ManufacturerRule, ParsedParam } from '../types'

export interface RulePatternMatch {
  readonly patternIndex: number
  readonly parameters: readonly ParsedParam[]
}

export function matchRuleDefinitionPatterns(
  partNumber: string,
  rule: ManufacturerRule
): RulePatternMatch[] {
  const matches: RulePatternMatch[] = []
  for (let index = 0; index < rule.patterns.length; index += 1) {
    const pattern = rule.patterns[index]
    const matched = partNumber.match(new RegExp(pattern.regex.source, pattern.regex.flags))
    if (!matched) continue
    const parameters = pattern.parse(matched)
    if (parameters === null) continue
    matches.push({ patternIndex: index, parameters })
  }
  return matches
}
