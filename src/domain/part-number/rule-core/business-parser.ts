/** Pure finite-rule parsing. V1 registration/first-match behavior is not used here. */
import type { ManufacturerRule, ParsedParam, PartCategory } from '../types'
import { businessRuleAssets } from './business-assets'
import { BUSINESS_RULE_IDENTITIES } from './business-identities'
import { matchRuleDefinitionPatterns } from './pattern-matcher'

export interface BusinessParseInput {
  readonly kind: 'parse'
  readonly partNumber: string
  readonly category?: PartCategory
}
export interface BusinessParseMatch {
  readonly ruleVersion: string
  readonly contentHash: string
  readonly sourceModule: string
  readonly ruleId: string
  readonly patternIndex: number
  readonly manufacturer: string
  readonly category: PartCategory
  readonly series: string
  readonly partNumber: string
  readonly parameters: readonly Readonly<ParsedParam>[]
  readonly provenance: 'rule-parsed'
  readonly skuVerified: false
}
/** Pattern order and explanatory copy do not change the parameter multiset. */
export function sameInterpretation(a: BusinessParseMatch, b: BusinessParseMatch): boolean {
  if (a === b) return true
  if (
    a.ruleId !== b.ruleId ||
    a.category !== b.category ||
    a.parameters.length !== b.parameters.length
  )
    return false
  const remaining = [...b.parameters]
  for (const { name, value } of a.parameters) {
    const index = remaining.findIndex((p) => p.name === name && p.value === value)
    if (index < 0) return false
    remaining.splice(index, 1)
  }
  return true
}
export interface BusinessParseResult {
  readonly status: 'matched' | 'ambiguous' | 'unknown' | 'rejected'
  readonly complete: boolean
  readonly matches: readonly BusinessParseMatch[]
  readonly conflictingCategories: readonly PartCategory[]
  readonly diagnostics: readonly string[]
}

export const existingRuleInventory = Object.freeze(
  businessRuleAssets.map((rule) =>
    Object.freeze({
      ruleId: rule.id,
      manufacturer: rule.manufacturer,
      category: rule.category,
      series: rule.series,
      patternCount: rule.patterns.length,
      parse: true as const
    })
  )
)

export function parseBusinessPartNumber(
  input: BusinessParseInput,
  assets: readonly ManufacturerRule[] = businessRuleAssets,
  identities: typeof BUSINESS_RULE_IDENTITIES = BUSINESS_RULE_IDENTITIES
): BusinessParseResult {
  if (
    input.kind !== 'parse' ||
    typeof input.partNumber !== 'string' ||
    !input.partNumber ||
    input.partNumber.length > 512 ||
    (input.category !== undefined && !['resistor', 'inductor', 'mlcc'].includes(input.category))
  ) {
    return {
      status: 'rejected',
      complete: true,
      matches: [],
      conflictingCategories: [],
      diagnostics: ['invalid-input']
    }
  }
  const matches: BusinessParseMatch[] = []
  const conflicts = new Set<PartCategory>()
  for (const rule of assets) {
    for (const { patternIndex: index, parameters } of matchRuleDefinitionPatterns(
      input.partNumber,
      rule
    )) {
      if (input.category && rule.category !== input.category) {
        conflicts.add(rule.category)
        continue
      }
      const identity = identities[rule.id]
      if (!identity) throw new Error('unversioned-rule: ' + rule.id)
      matches.push(
        Object.freeze({
          ...identity,
          ruleId: rule.id,
          patternIndex: index,
          manufacturer: rule.manufacturer,
          category: rule.category,
          series: rule.series,
          partNumber: input.partNumber,
          parameters: Object.freeze(parameters.map((p) => Object.freeze({ ...p }))),
          provenance: 'rule-parsed',
          skuVerified: false
        })
      )
    }
  }
  // Multiple source patterns can independently support the same semantic interpretation.
  // Preserve their evidence; only distinct interpretations are ambiguous.
  return {
    status: matches.some((match) => !sameInterpretation(matches[0], match))
      ? 'ambiguous'
      : matches.length
        ? 'matched'
        : conflicts.size
          ? 'rejected'
          : 'unknown',
    complete: true,
    matches: Object.freeze(matches),
    conflictingCategories: Object.freeze([...conflicts]),
    diagnostics: conflicts.size ? ['category-conflict'] : []
  }
}
