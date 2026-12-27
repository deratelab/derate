/**
 * 测试侧最小 V2 装配：只组装真实 RuleRegistry / BusinessEngine / RuleCore。
 *
 * 本模块不复制生成规则、不返回旧 `{ entry, grPn }` 形状，也不承担生产兼容门面；
 * 用例的 expected 仍来自 `audit` 独立 oracle 或字面证据。
 */
import { BusinessEngine, type BusinessInput, type BusinessRunView } from '@/features/materials/engine'
import { bundledBusinessFacts } from '@/features/materials/part-number/candidate-sources'
import { evaluateBusinessPool, type BusinessDecision, type BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import { hasCategoryCore } from '@/domain/part-number/candidate-facts'
import { understandBusinessBom, understandBusinessText } from '@/features/materials/part-number/input-understanding'
import type { BusinessBomInput } from '@/features/materials/part-number/input-understanding'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import type { RuleGenerateOutcome } from '@/domain/part-number/rule-core/types'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { ManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { partDatabase } from './reference-catalog'
import type { PartCategory, PartDatabaseEntry } from '@/domain/part-number/types'
import type { CandidateRequest } from '@/domain/part-number/request'
import type { RequestError } from '@/domain/part-number/capability-model'
import { createHash } from 'node:crypto'
import { createCatalogContext } from '@/features/materials/part-number/catalog-context'
import { collectCategorySignalsWithParser } from '@/features/materials/part-number/category-signals'
import { classifyInputWithResolver, type PartInput } from '@/features/materials/part-number/input-context-core'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'
import { buildCandidateRequest } from '@/features/materials/part-number/field-semantics'
import { projectResistorTypedSpec } from '@/features/materials/part-number/categories/resistor/projection'
import type { ResistorSpec } from '@/domain/part-number/categories/resistor/spec'
import { projectInductorTypedSpec } from '@/features/materials/part-number/categories/inductor/projection'
import type { InductorSpec } from '@/features/materials/part-number/categories/inductor/spec'
import { projectMlccTypedSpec } from '@/features/materials/part-number/categories/mlcc/projection'
import type { MlccSpec } from '@/features/materials/part-number/categories/mlcc/spec'

export const materialGrRule = createGrAgRule('GR')
export const materialAgRule = createGrAgRule('AG')
export const materialRegistry = createRuleRegistry([cctcRule, materialGrRule, materialAgRule])

/**
 * 类别证据解析：只要全部解释的 category 一致就返回代表解析。
 * 规则级歧义仍由 parseBusinessPartNumber 保留，不能被类别信号吞掉或按顺序选首条。
 */
function parseMaterialCategoryEvidence(text: string) {
  const outcome = parseBusinessPartNumber({ kind: 'parse', partNumber: text })
  if (!outcome.matches.length) return null
  if (new Set(outcome.matches.map((match) => match.category)).size !== 1) return null
  const match = outcome.matches[0]
  return {
    partNumber: match.partNumber,
    manufacturer: match.manufacturer,
    category: match.category,
    series: match.series,
    params: match.parameters.map(({ name, value, description }) => ({ name, value, description }))
  }
}

export function collectMaterialCategorySignals(text: string) {
  return collectCategorySignalsWithParser(text, parseMaterialCategoryEvidence)
}

export interface ResistorRuleFields {
  readonly resistanceOhm: number | string
  readonly package?: string
  readonly tolerance?: string
  readonly series?: 'GR' | 'AG'
}

/** 直接调用真实 GR/AG RuleCore；不查 Catalog、不拼装候选事实。 */
export function generateResistorRule(
  series: 'GR' | 'AG',
  fields: ResistorRuleFields,
  limit = 16
): RuleGenerateOutcome {
  const rule = series === 'GR' ? materialGrRule : materialAgRule
  return rule.generate(fields as unknown as Readonly<Record<string, unknown>>, { limit })
}

/** 单候选料号（非法/有损组合返回 null，不伪造兜底）。 */
export function generatedResistorPn(series: 'GR' | 'AG', fields: ResistorRuleFields): string | null {
  return generateResistorRule(series, fields, 1).candidates[0]?.partNumber ?? null
}

let runSequence = 0

export interface BusinessRunResult {
  readonly engine: BusinessEngine
  readonly view: BusinessRunView
  readonly decisions: readonly BusinessDecision[]
}

export interface MaterialLibraryEvaluation {
  readonly request: CandidateRequest | null
  readonly blocked: boolean
  readonly pool: ReturnType<typeof evaluateBusinessPool> | null
  readonly requestErrors: readonly RequestError[]
  readonly missingCore: boolean
  readonly complete: boolean
  readonly totalCount: number | null
  readonly decisions: readonly BusinessDecision[]
}

export interface CandidateMatchView {
  readonly entry: PartDatabaseEntry
  readonly source: 'library' | 'generated'
  readonly compatible: boolean
  readonly disposition: 'compatible' | 'reference'
  readonly automaticApplication: boolean
  readonly relevance: BusinessDecision['relevance']
  readonly referenceReasons: BusinessDecision['comparison']['capabilityReasons']
  readonly score: number
}

/** 共享强类型候选投影：仅映射已公开的 BusinessDecision 字段，不含私有数据或模式开关。 */
export function candidateView(decision: BusinessDecision): CandidateMatchView {
  return {
    entry: decision.fact.entry,
    source: decision.fact.source === 'rule-generated' ? 'generated' : 'library',
    compatible: decision.compatible,
    disposition: decision.compatible ? 'compatible' : 'reference',
    automaticApplication: decision.automaticApplication,
    relevance: decision.relevance,
    referenceReasons: decision.comparison.capabilityReasons,
    score: decision.comparison.specMatch?.score ?? 0
  }
}

/**
 * 真实 BusinessEngine 装配；facts 显式传入（缺省为空，不使用隐式全局库）。
 *
 * 无 pool（request=null / blocked）时 availableCount=0，不调用 engine.page，
 * 让 view 的 blocked/request/complete/totalCount 保持可观测；有 pool 时按公开
 * availableCount 完整分页，不把前 1000 条当全池，也不 catch pool-not-found。
 */
export async function runMaterialBusiness(
  input: BusinessInput,
  facts: readonly BusinessFact[] = []
): Promise<BusinessRunResult> {
  runSequence += 1
  const engine = new BusinessEngine(materialRegistry)
  const view = await engine.run(
    {
      id: `v2-test-${runSequence}`,
      input,
      facts,
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      budgetMs: 10_000
    },
    { aborted: false }
  )
  const decisions: BusinessDecision[] = []
  for (let offset = 0; offset < view.availableCount; offset += 1000) {
    decisions.push(...engine.page(view.id, offset, Math.min(1000, view.availableCount - offset)))
  }
  return { engine, view, decisions }
}

export function createMaterialCatalogHarness(partDatabase: readonly PartDatabaseEntry[]) {
  const libraryDigest = createHash('sha256').update(JSON.stringify(partDatabase)).digest('hex').toUpperCase()
  const materialBundledLibraryFacts = bundledBusinessFacts(partDatabase, {
    module: 'tests/part-number/support/material-business.ts',
    sha256: libraryDigest
  })

  function libraryFacts(entries: readonly PartDatabaseEntry[]) {
    if (entries === partDatabase) return materialBundledLibraryFacts
    return bundledBusinessFacts(entries, {
      module: 'tests/part-number/support/material-business.ts/explicit-rows',
      sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex').toUpperCase()
    })
  }

  /** Input classification through the same finite RuleRegistry used by V2 understanding. */
  function classifyMaterialInput(input: PartInput, entries: readonly PartDatabaseEntry[] = partDatabase) {
    const resolveCategory = (text: string, declared?: PartCategory | null) => {
      const signals = collectMaterialCategorySignals(text)
      const detected = signals[0]?.category ?? null
      return {
        category: declared ?? detected,
        declared: declared ?? null,
        detected,
        conflict: Boolean(declared && detected && declared !== detected)
      }
    }
    return classifyInputWithResolver(input, createCatalogContext(entries), resolveCategory)
  }

  /** Production V2 Worker path over explicit local reference facts, always unverified. */
  function runMaterialLibraryInput(input: BusinessInput): Promise<BusinessRunResult> {
    return runMaterialBusiness(input, materialBundledLibraryFacts)
  }

  /** Direct V2 pool evaluation for a typed request and explicitly supplied rows. */
  function evaluateMaterialLibraryRequest(
    request: CandidateRequest,
    entries: readonly PartDatabaseEntry[] = partDatabase,
    mode: 'identity' | 'spec' | 'text' = 'spec',
    policy: ManufacturerPolicySnapshot = createAllEnabledPolicySnapshot()
  ) {
    const facts = libraryFacts(entries)
    return evaluateBusinessPool({
      request,
      mode,
      facts,
      policy,
      preferredManufacturers: [],
      enumerationComplete: true
    })
  }

  /**
   * Unit assembly: real understanding + explicit reference-fact pool, without changing its request.
   * Does not model Engine keyword/PN routing or generation; use runMaterialBusiness for application behavior.
   */
  function evaluateMaterialLibraryText(
    text: string,
    category?: import('@/domain/part-number/types').PartCategory,
    entries: readonly PartDatabaseEntry[] = partDatabase
  ) {
    const facts = libraryFacts(entries)
    const understood = understandBusinessText(text, {
      registry: materialRegistry,
      facts,
      fixedCategory: category
    })
    const request = understood.understanding.request
    const pool = request && !understood.understanding.blocked
      ? evaluateBusinessPool({
          request,
          mode: 'spec',
          facts,
          policy: createAllEnabledPolicySnapshot(),
          preferredManufacturers: [],
          enumerationComplete: true
        })
      : null
    return {
      understanding: understood.understanding,
      request,
      blocked: understood.understanding.blocked,
      pool,
      requestErrors: pool?.requestErrors ?? understood.understanding.requestErrors,
      missingCore: pool?.missingCore ?? Boolean(understood.understanding.blocked && request && !hasCategoryCore(request)),
      complete: pool?.complete ?? false,
      totalCount: pool?.totalCount ?? null,
      decisions: pool?.page(0, Math.min(1000, Math.max(1, pool.availableCount))) ?? []
    }
  }

  /** BOM understanding/pool unit assembly; application lifecycle and Worker behavior use runMaterialBusiness. */
  function evaluateMaterialLibraryBom(input: BusinessBomInput & {
    readonly category: import('@/domain/part-number/types').PartCategory
  }, entries: readonly PartDatabaseEntry[] = partDatabase) {
    const facts = libraryFacts(entries)
    const understood = understandBusinessBom(input, { registry: materialRegistry, facts })
    const pool = !understood.blocked && understood.request ? evaluateBusinessPool({
      request: understood.request,
      mode: 'spec',
      facts,
      policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [],
      enumerationComplete: true
    }) : null
    return {
      blocked: understood.blocked,
      understanding: understood.understanding,
      classification: understood.classification,
      sourcePns: understood.sourcePns,
      request: understood.request,
      pool,
      requestErrors: pool?.requestErrors ?? [
        ...understood.understanding.requestErrors,
        ...(understood.classification?.requestErrors ?? [])
      ],
      missingCore: pool?.missingCore ?? false,
      complete: pool?.complete ?? false,
      totalCount: pool?.totalCount ?? null,
      decisions: pool?.page(0, Math.min(1000, Math.max(1, pool.availableCount))) ?? []
    }
  }

  /** Typed projection/pool unit assembly, without raw/PN identity inference; not a form/Engine surrogate. */
  function evaluateMaterialLibrarySpec(
    category: CandidateRequest['category'],
    spec: object,
    entries: readonly PartDatabaseEntry[] = partDatabase,
    policy: ManufacturerPolicySnapshot = createAllEnabledPolicySnapshot()
  ) {
    const projected = category === 'resistor'
      ? projectResistorTypedSpec(spec as ResistorSpec)
      : category === 'inductor'
        ? projectInductorTypedSpec(spec as InductorSpec, null)
        : projectMlccTypedSpec(spec as MlccSpec)
    const request = buildCandidateRequest(category, projected, [])
    const pool = evaluateMaterialLibraryRequest(request, entries, 'spec', policy)
    return {
      request,
      blocked: false,
      pool,
      requestErrors: pool.requestErrors,
      missingCore: pool.missingCore,
      complete: pool.complete,
      totalCount: pool.totalCount,
      decisions: pool.page(0, Math.min(1000, Math.max(1, pool.availableCount)))
    }
  }

  return { classifyMaterialInput, materialBundledLibraryFacts, runMaterialLibraryInput, evaluateMaterialLibraryRequest, evaluateMaterialLibraryText, evaluateMaterialLibraryBom, evaluateMaterialLibrarySpec }
}

export const { classifyMaterialInput, materialBundledLibraryFacts, runMaterialLibraryInput, evaluateMaterialLibraryRequest, evaluateMaterialLibraryText, evaluateMaterialLibraryBom, evaluateMaterialLibrarySpec } = createMaterialCatalogHarness(partDatabase)
