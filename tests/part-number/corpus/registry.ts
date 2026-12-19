/**
 * Corpus Registry / Loader（G01）。
 *
 * 冻结口径：
 * - 统一 case registry：canonical case + generated case + unresolved evidence（三者分离）；
 * - canonical case 可被多个 execution path 消费；
 * - **不因相同 caseId 合并不同 inputContext / execution path 的验证**：
 *   身份键为 `(caseId, inputContext)`，执行实例身份为稳定 `executionId`
 *   = `<caseId>::<inputContext>::<executionPath>`。
 */
import type {
  CanonicalCase,
  ExecutionInstance,
  ExecutionPath,
  GeneratedCase,
  InputContext,
  UnresolvedEvidence
} from './case-schema'
import { caseKeyOf, executionIdOf } from './case-schema'
import type { CaseIssue, ValidationContext } from './basis-validator'
import { validateCorpusItems } from './basis-validator'
import type { CorpusContext } from './context'
import { stableHash } from '../audit/representative-pns'

/** provider 输出 */
export interface CorpusProviderOutput {
  providerId: string
  cases: CanonicalCase[]
  generated: GeneratedCase[]
  unresolved: UnresolvedEvidence[]
}

/** corpus provider（每个迁移来源一个 provider） */
export interface CorpusProvider {
  providerId: string
  load(context: CorpusContext): CorpusProviderOutput
}

/** registry */
export interface CorpusRegistry {
  providerIds: string[]
  cases: CanonicalCase[]
  generated: GeneratedCase[]
  unresolved: UnresolvedEvidence[]
  /** (caseId, inputContext) → case */
  byCaseKey: Map<string, CanonicalCase | GeneratedCase>
  /** caseId → 该 id 下的全部声明（可跨 inputContext） */
  byCaseId: Map<string, Array<CanonicalCase | GeneratedCase>>
  issues: CaseIssue[]
  executionInstances: ExecutionInstance[]
  /** 确定性指纹（case 集合 + 执行实例集合） */
  deterministicKey: string
  counts: {
    providers: number
    canonical: number
    generated: number
    unresolved: number
    executionInstances: number
    oracleBearingCases: number
    /** 幂等重复声明数（同 (caseId,inputContext) 同内容），已去重 */
    idempotentDuplicates: number
  }
}

/** 该 case 适用的执行路径（测试侧消费入口） */
export function applicableExecutionPaths(item: CanonicalCase | GeneratedCase): ExecutionPath[] {
  // PART_NUMBER_RULES 需要精确期望料号作为输入，因此仅对 EXACT_PN 用例适用。
  if (item.expectation.kind === 'EXACT_PN') return ['RESISTOR_SPEC_MATCH', 'PART_NUMBER_RULES']
  return ['RESISTOR_SPEC_MATCH']
}

/** 展开执行实例（确定性排序） */
export function expandExecutionInstances(
  cases: Array<CanonicalCase | GeneratedCase>,
  generatedIds: ReadonlySet<string>
): ExecutionInstance[] {
  const instances: ExecutionInstance[] = []
  for (const item of cases) {
    for (const executionPath of applicableExecutionPaths(item)) {
      instances.push({
        executionId: executionIdOf(item.caseId, item.inputContext, executionPath),
        caseId: item.caseId,
        inputContext: item.inputContext,
        executionPath,
        kind: generatedIds.has(item.caseId) ? 'generated' : 'canonical'
      })
    }
  }
  return instances.sort((a, b) => a.executionId.localeCompare(b.executionId))
}

/** registry 构建输入 */
export interface BuildCorpusRegistryInput {
  context: CorpusContext
  providers: ReadonlyArray<CorpusProvider>
}

/** 构建 registry（含全量 schema/validator 校验，issues 为空才是合规语料） */
export function buildCorpusRegistry(input: BuildCorpusRegistryInput): CorpusRegistry {
  const outputs = input.providers.map((provider) => provider.load(input.context))

  const cases = outputs.flatMap((output) => output.cases)
  const generated = outputs.flatMap((output) => output.generated)
  const unresolved = outputs.flatMap((output) => output.unresolved)

  const validationContext: ValidationContext = {
    knownTemplateIds: new Set(input.context.templates.map((template) => template.templateId)),
    knownParentCaseIds: new Set(cases.map((item) => item.caseId))
  }

  const issues = validateCorpusItems(cases, generated, validationContext)

  // 幂等去重：同一 (caseId, inputContext) 且内容完全一致的重复声明只保留一份
  // （多个 provider 可能指向同一条 raw 记录）；内容不一致由 validator 的 DUPLICATE_CASE 报错。
  function dedupe<T extends CanonicalCase | GeneratedCase>(items: T[]): { items: T[]; dropped: number } {
    const seen = new Map<string, T>()
    let dropped = 0
    for (const item of items) {
      const key = caseKeyOf(item.caseId, item.inputContext)
      if (seen.has(key)) {
        dropped += 1
        continue
      }
      seen.set(key, item)
    }
    return { items: [...seen.values()], dropped }
  }

  const canonicalDedupe = dedupe(cases)
  const generatedDedupe = dedupe(generated)
  const uniqueCases = canonicalDedupe.items
  const uniqueGenerated = generatedDedupe.items
  const idempotentDuplicates = canonicalDedupe.dropped + generatedDedupe.dropped

  const byCaseKey = new Map<string, CanonicalCase | GeneratedCase>()
  const byCaseId = new Map<string, Array<CanonicalCase | GeneratedCase>>()
  for (const item of [...uniqueCases, ...uniqueGenerated]) {
    const key = caseKeyOf(item.caseId, item.inputContext as InputContext)
    if (!byCaseKey.has(key)) byCaseKey.set(key, item)
    const list = byCaseId.get(item.caseId) ?? []
    list.push(item)
    byCaseId.set(item.caseId, list)
  }

  const generatedIds = new Set(uniqueGenerated.map((item) => item.caseId))
  const all = [...uniqueCases, ...uniqueGenerated].sort((a, b) =>
    caseKeyOf(a.caseId, a.inputContext).localeCompare(caseKeyOf(b.caseId, b.inputContext))
  )
  const executionInstances = expandExecutionInstances(all, generatedIds)

  const deterministicKey = stableHash(
    [
      ...all.map((item) =>
        [
          item.caseId,
          item.inputContext,
          item.expectation.kind,
          item.expectationBasis,
          item.provenance.kind,
          item.input
        ].join('|')
      ),
      ...executionInstances.map((instance) => instance.executionId),
      ...unresolved.map((item) => item.evidenceId)
    ].join('\u0002')
  )

  return {
    providerIds: outputs.map((output) => output.providerId).sort(),
    cases: uniqueCases.sort((a, b) => a.caseId.localeCompare(b.caseId)),
    generated: uniqueGenerated.sort((a, b) => a.caseId.localeCompare(b.caseId)),
    unresolved: unresolved.sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)),
    byCaseKey,
    byCaseId,
    issues,
    executionInstances,
    deterministicKey,
    counts: {
      providers: outputs.length,
      canonical: uniqueCases.length,
      generated: uniqueGenerated.length,
      unresolved: unresolved.length,
      executionInstances: executionInstances.length,
      oracleBearingCases: [...uniqueCases, ...uniqueGenerated].filter(
        (item) => item.expectation.kind !== 'PARSE_NULL'
      ).length,
      idempotentDuplicates
    }
  }
}
