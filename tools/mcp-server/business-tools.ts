import { businessErrorCode, dispatchBusiness } from '../business-cli/dispatcher'
import { boundedToolError, frameFits, type ToolContext } from './protocol'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core/business-parser'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'

type Dict = Record<string, unknown>

const trust = {
  skuVerified: false,
  eligibleForVerifiedSelection: false,
  automaticApplication: false
} as const
const disclaimer = 'Read-only rule results; the local catalog was not checked. These results grant no verification, purchasing authority or automatic selection.'

function guard(context: ToolContext): void {
  if (context.signal.aborted) throw Error('cancelled')
  if (performance.now() >= context.deadline) throw Error('timeout')
}
function only(args: Dict, keys: readonly string[]): boolean {
  return Object.keys(args).every(key => keys.includes(key))
}
function content(tool: string, value: Dict, text: string): Dict {
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      ...value,
      schemaVersion: 'derate.mcp/1.0',
      authority: 'read-only',
      grantsLocalTrust: false,
      automaticRecommendationAllowed: false,
      tool
    }
  }
}
function fits(result: Dict, context: ToolContext): boolean {
  return frameFits({
    jsonrpc: '2.0', id: context.id,
    result: context.modern ? { ...result, resultType: 'complete' } : result
  })
}
function checked(result: Dict, context: ToolContext, tool: string): Dict {
  guard(context)
  return fits(result, context) ? result : boundedToolError(tool, 'limit-exceeded')
}
function parseSummary(match: BusinessParseMatch): Dict {
  return {
    partNumber: match.partNumber, manufacturer: match.manufacturer, category: match.category,
    series: match.series, ruleId: match.ruleId, ruleVersion: match.ruleVersion, contentHash: match.contentHash,
    patternIndex: match.patternIndex, provenance: 'rule-parsed',
    parameters: match.parameters.map(p => ({ name: p.name, value: p.value })),
    ...trust
  }
}
function candidateSummary(decision: BusinessDecision): Dict {
  const { entry } = decision.fact
  const { specMatch } = decision.comparison
  return {
    partNumber: entry.partNumber, manufacturer: entry.manufacturer, category: entry.category,
    series: entry.series, provenance: 'rule-parsed', compatible: decision.compatible,
    relevance: decision.relevance,
    ...(specMatch ? { score: specMatch.score, submittedScore: specMatch.submittedScore, coverage: specMatch.coverage } : {}),
    ...trust
  }
}
const numericResults: Readonly<Record<string, readonly string[]>> = {
  buck: ['dutyCycle', 'deltaIL', 'inductance', 'iLPeak', 'iLrms', 'cin', 'cout', 'rfbt', 'rfbb', 'powerDissipation'],
  boost: ['dutyCycleMax', 'dutyCycleMin', 'inductance', 'iLPeak', 'iLrms', 'cin', 'cout', 'rfbt', 'rfbb', 'powerDissipation'],
  snubber: ['cs', 'rs', 'rsPower']
}

export async function businessTool(name: string, args: Dict, context: ToolContext): Promise<Dict> {
  try {
    guard(context)
    if (name === 'calculate_circuit') {
      if (!only(args, ['calculator', 'input']) || typeof args.calculator !== 'string' ||
        !Object.hasOwn(numericResults, args.calculator)) return boundedToolError(name, 'invalid-input')
      const result = await dispatchBusiness({ command: 'calculate', ...args }, context)
      const values: Dict = {}
      for (const key of numericResults[args.calculator]) {
        const value = (result as unknown as Dict)[key]
        if (typeof value !== 'number' || !Number.isFinite(value)) return boundedToolError(name, 'invalid-input')
        values[key] = value
      }
      const summary = Object.entries(values).map(([key, value]) => key + '=' + value).join(', ')
      const ripple = args.calculator === 'snubber' ? '' :
        ' Input deltaIl is a dimensionless ripple ratio.' + (args.calculator === 'buck' ? ' Output deltaIL is peak-to-peak current in amperes.' : '')
      return checked(content(name, { calculator: args.calculator, result: values, complete: true },
        `Read-only ${args.calculator} calculation (SI units): ${summary}.${ripple} No component verification or automatic selection.`), context, name)
    }
    if (name !== 'parse_part_number') return boundedToolError(name, 'unsupported-command')
    const isSingle = Object.hasOwn(args, 'partNumber')
    if (!only(args, isSingle ? ['partNumber', 'category'] : ['category', 'coreValue', 'package', 'partNumbers'])) {
      return boundedToolError(name, 'invalid-input')
    }
    if (!isSingle && (!Array.isArray(args.partNumbers) || args.partNumbers.length < 1)) {
      return boundedToolError(name, 'invalid-input')
    }
    const inputCount = isSingle ? 1 : (args.partNumbers as unknown[]).length
    const result = await dispatchBusiness({ command: isSingle ? 'parse' : 'match', ...args }, { ...context, maxParts: 200 })
    let matches: Dict[]
    let excluded: Dict[]
    let total: number | null
    let complete: boolean
    let status: unknown
    let rejected: Dict | undefined
    let conflicts: readonly string[] = []
    let diagnostics: readonly string[] = []
    if (isSingle && 'matches' in result) {
      matches = result.matches.map(parseSummary)
      excluded = []
      complete = result.complete
      total = complete ? matches.length : null
      status = result.status
      conflicts = result.conflictingCategories
      diagnostics = result.diagnostics
    } else if (!isSingle && 'candidates' in result) {
      matches = result.candidates.map(candidateSummary)
      excluded = result.excluded.map(x => ({ partNumber: x.partNumber, status: x.status }))
      complete = result.complete
      total = result.totalCount
      status = 'evaluated'
      rejected = { hard: result.rejected.hard, policy: result.rejected.policy, text: result.rejected.text }
    } else {
      return boundedToolError(name, 'tool-failed')
    }
    const initialExclusions = excluded.length
    // Candidate count measures results, not input PNs. Deduplicated PNs share
    // evaluation, and unmatched or ambiguous inputs are not omitted candidates.
    const checkedCount = inputCount
    const baseReasons: string[] = complete ? [] : ['enumeration-incomplete']
    function build(): Dict {
      const omittedCount = total === null ? null : Math.max(0, total - matches.length)
      const omittedExclusionCount = initialExclusions - excluded.length
      const reasons = [...baseReasons]
      if (omittedCount !== null && omittedCount > 0) reasons.push('candidate-results-truncated')
      if (omittedExclusionCount > 0) reasons.push('exclusion-details-truncated')
      const allComplete = complete && reasons.length === 0
      const text = allComplete
        ? 'Rule evaluation completed: '
        : `Results are incomplete: ${reasons.join(', ')}; `
      const coverage = `${checkedCount}/${inputCount} submitted part numbers processed; ${matches.length} candidate entries shown${total === null ? '; candidate total is unknown' : ' of ' + total}`
      const limitations = allComplete ? '.' : `; ${omittedCount === null ? 'omitted candidate count unknown' : omittedCount + ' candidate entries not shown'}; ${omittedExclusionCount} exclusion details omitted. Reduce the submitted scope and retry.`
      const preview = matches.slice(0, 3).map(match => {
        const params = Array.isArray(match.parameters)
          ? match.parameters.map(({ name, value }) => name + '=' + JSON.stringify(value)).join(', ')
          : ''
        return [match.category, match.manufacturer, JSON.stringify(match.partNumber), params].filter(Boolean).join(' ')
      }).join('; ')
      return content(name, {
        mode: isSingle ? 'parse' : 'match', status,
        inputCount, checkedCount, returnedCount: matches.length, total, omittedCount, omittedExclusionCount,
        complete: allComplete, ...(allComplete ? {} : { incompleteReasons: reasons }),
        ...(isSingle ? { matches } : { candidates: matches }), excluded,
        ...(rejected ? { rejected } : {}), conflictingCategories: conflicts, diagnostics,
        localCatalogCheck: 'not-checked'
      }, text + coverage + limitations + ' Status: ' + status + (preview ? '. Preview: ' + preview : '') + '. ' + disclaimer)
    }
    let response = build()
    while (!fits(response, context)) {
      guard(context)
      if (matches.length > 1) matches = matches.slice(0, -1)
      else if (excluded.length > 0) excluded = excluded.slice(0, -1)
      else return boundedToolError(name, 'limit-exceeded')
      response = build()
    }
    guard(context)
    return response
  } catch (cause) {
    return boundedToolError(name, businessErrorCode(cause))
  }
}
