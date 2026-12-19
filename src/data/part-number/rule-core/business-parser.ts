/** Pure finite-rule parsing. V1 registration/first-match behavior is not used here. */
import type { ManufacturerRule, ParsedParam, PartCategory } from '../types'
import { businessRuleAssets } from './business-assets'
import { BUSINESS_RULE_IDENTITIES } from './business-identities'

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
    for (let index = 0; index < rule.patterns.length; index += 1) {
      const pattern = rule.patterns[index]
      const matched = input.partNumber.match(new RegExp(pattern.regex.source, pattern.regex.flags))
      if (!matched) continue
      const parameters = pattern.parse(matched)
      if (parameters === null) continue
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
  const interpretations = new Set(
    matches.map((match) =>
      JSON.stringify([
        match.ruleId,
        match.category,
        match.parameters
          .map((p) => [p.name, p.value])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      ])
    )
  )
  return {
    status:
      interpretations.size > 1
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
