/**
 * 统一维护入口：一次命令串起「来源准备 → 独立 corpus 验证 → 字段投影 →
 * Catalog Proposal → evaluator / parser 内存验证」，并产出一次维护账单。
 *
 * 本模块**只做编排与汇总**：
 * - 资格/字段裁决/四分类/evaluator 全部复用既有实现，不复制、不重写；
 * - 不代签来源 qualification，不自动批准数据真实性；
 * - `applied:false` 始终成立（不写 catalog）。
 *
 * REWORK 后的三条主线：**声明有效 → 链路执行 → 结果绑定**
 * - 声明有效：recipe/配置逐项校验并消费，不支持的组合 fail-closed；
 * - 链路执行：每个必需环节有明确的完成/失败/不适用状态，不以 null 代替通过；
 * - 结果绑定：语义指纹绑定实际 catalog 内容、相关实现身份与产物摘要。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseCapacitance, parseInductance, parseVoltage } from '../../../src/shared/units/component-units'
import { parseBusinessPartNumber } from '../../../src/domain/part-number/rule-core/business-parser'
import { bundledBusinessFacts } from '../../../src/features/materials/part-number/candidate-sources'
import { evaluateBusinessPool, type BusinessDecision } from '../../../src/features/materials/part-number/candidate-evaluation'
import type { PartCategory, PartDatabaseEntry } from '../../../src/domain/part-number/types'
import type { CandidateRequest } from '../../../src/domain/part-number/request'
import { createAllEnabledPolicySnapshot } from '../../../src/domain/part-number/manufacturer-policy'
import { buildCatalogProposal } from '../catalog-proposal'
import { readReplayFile } from '../evidence-paths'
import { prepareSeriesImport, readManifestFile } from '../prepare'
import { sourceBatchAdapterByProfile } from '../source-batch'
import {
  closedSkfbParserExpectations,
  verifyScienticCorpusIndependently
} from '../adapters/scientic-all-series-source'
import type { SeriesImportReport } from '../types'
import { canonicalPath, classifyLevel, completedChecks, type LevelDecision } from './levels'
import {
  readOracleCorpus,
  runOracleVerification,
  type ActualCase,
  type OracleCaseResult,
  type OracleCorpus,
  type OracleRunResult
} from './oracle'
import { readRecipe, readSeriesConfig, type SeriesConfig } from './recipe'
import { readSeriesConfigRegistry } from './config-registry'
import {
  consumedDependencyPaths,
  PRESET_EVIDENCE,
  relativeToRoot,
  validateRecipeAgainstInput,
  validateSeriesConfig
} from './config-validation'

export class WorkflowError extends Error {}

export interface StatusInput {
  /** 是否退出轻量流程（Level 3 / 范围未知） */
  exitLightweightFlow: boolean
  /** 实际消费来源状态 */
  sourceStatus: string | null
  /** 独立 oracle 是否通过；null 表示不适用（preset 由既有 spec 覆盖） */
  oraclePassed: boolean | null
  /** 是否产出了 proposal */
  proposalPresent: boolean
  /** evaluator 结果 */
  evaluator: { checked: number; matched: number; misses: string[]; unavailable: string[] } | null
  /** parser 字段对照结果；null 表示本次不适用 */
  parser?: {
    checked: number
    parsed: number
    unsupported: string[]
    mismatches: string[]
    notApplicable: string | null
  } | null
}

export interface StatusDecision {
  status: 'PASS' | 'FAIL' | 'BLOCKED'
  failures: string[]
  /** 合法但不完整的能力缺口（不导致失败，如实保留） */
  gaps: string[]
}

/**
 * 完成状态判定：以**实际执行结果**判定，不以 null / 无异常代替通过。
 * 单一出口，便于定向证明每条门禁各自承重。
 */
export function decideWorkflowStatus(input: StatusInput): StatusDecision {
  const failures: string[] = []
  if (input.sourceStatus === 'BLOCKED') failures.push('来源侧 BLOCKED：实际消费来源不可用，不得 PASS')
  if (input.oraclePassed === false) failures.push('独立 oracle 未通过')
  if (!input.proposalPresent) failures.push('proposal 环节缺失')
  if (input.evaluator === null || input.evaluator.unavailable.length > 0) {
    failures.push(`evaluator 不可用：${input.evaluator?.unavailable.join('; ') ?? 'N/A'}`)
  } else if (input.evaluator.misses.length > 0) {
    failures.push(`evaluator 应命中却未命中：${input.evaluator.misses.slice(0, 5).join(', ')}`)
  }

  const gaps: string[] = []
  const parser = input.parser ?? null
  if (parser !== null) {
    if (parser.notApplicable !== null && parser.notApplicable.startsWith('PARSER_UNAVAILABLE')) {
      // 执行异常：影响 Verdict，不得与「合法不支持」混为一谈
      failures.push(`parser 执行异常：${parser.notApplicable}`)
    } else if (parser.mismatches.length > 0) {
      failures.push(`parser 字段与独立 expected 不一致：${parser.mismatches.slice(0, 5).join(', ')}`)
    } else if (parser.unsupported.length > 0) {
      // EXACT_ONLY 未覆盖属合法不支持：保留 gap，不失败
      gaps.push(`parser 现有支持范围未覆盖 ${parser.unsupported.length} 条（${parser.unsupported.slice(0, 3).join(', ')}）`)
    }
    if (parser.notApplicable === 'NO_CONFIRMED_PN') {
      gaps.push('parser 字段对照：本次无 confirmed PN，不适用')
    }
  }

  const status: StatusDecision['status'] = input.exitLightweightFlow
    ? 'BLOCKED'
    : failures.length === 0
      ? 'PASS'
      : 'FAIL'
  return { status, failures, gaps }
}

/** 已登记 Scientic batch profile（沿用既有常量语义，不另立一套） */
const SCIENTIC_BATCH_PROFILE = 'scientic-all-series'

/**
 * parser 字段对照是否成立：必须真的解析过、且存在**独立 expected**。
 * 仅有解析次数（无独立对照对象）不算完成；执行异常（notApplicable）同样不成立。
 */
export function parserComparisonCompleted(
  parserResult: WorkflowReport['parser'],
  independentExpectationPresent: boolean
): boolean {
  return parserResult !== null && parserResult.notApplicable === null && independentExpectationPresent
}

/** 语义指纹要绑定的实现身份（相对仓库根目录）。 */
const IMPLEMENTATION_FILES: readonly string[] = [
  // 离线 proposal 输入由调用方显式注入（不再内置静态 catalog 文件）
  'src/domain/part-number/types.ts',
  'src/domain/part-number/candidate-facts.ts',
  // 实际使用的 V2 decoder / evaluator 与明确的事实资格
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/domain/part-number/rule-core/business-assets.ts',
  'src/domain/part-number/rule-core/descriptions.ts',
  'src/domain/part-number/rule-core/index.ts',
  'src/domain/part-number/rule-core/types.ts',
  'src/domain/part-number/rule-core/registry.ts',
  'src/domain/part-number/rule-core/budget.ts',
  'src/domain/part-number/rule-core/gr-ag.ts',
  'src/domain/part-number/rule-core/mlcc-cctc.ts',
  'src/domain/part-number/rule-core/defaults.ts',
  'src/domain/part-number/categories/resistor/encoding.ts',
  'src/domain/part-number/categories/resistor/expansion-policy.ts',
  'src/shared/units/scale.ts',
  'src/domain/part-number/categories/inductor/dcr.ts',
  'src/domain/part-number/categories/inductor/spec.ts',
  'src/shared/catalog/index.ts',
  'src/shared/labels/index.ts',
  'src/shared/units/index.ts',
  'src/shared/immutable/index.ts',
  'src/domain/part-number/rule-core/business-identities.ts',
  'src/domain/part-number/rule-core/capabilities.ts',
  'src/domain/part-number/rule-core/pattern-matcher.ts',
  'src/features/materials/part-number/candidate-evaluation.ts',
  'src/features/materials/part-number/candidate-ranking.ts',
  'src/features/materials/part-number/candidate-sources.ts',
  'src/domain/part-number/category-labels.ts',
  'src/features/catalog-records/verification.ts',
  'src/features/catalog-records/events.ts',
  'src/features/catalog-records/local-catalog-projection.ts',
  'src/features/catalog-records/local-catalog.ts',
  'src/features/catalog-records/record-facts.ts',
  'src/domain/part-number/request.ts',
  'src/domain/part-number/manufacturer-policy.ts',
  // V2 comparison semantics and typed projections
  'src/domain/part-number/categories/resistor/semantics.ts',
  'src/domain/part-number/categories/inductor/semantics.ts',
  'src/domain/part-number/categories/mlcc/semantics.ts',
  'src/features/materials/part-number/categories/resistor/projection.ts',
  'src/features/materials/part-number/categories/inductor/projection.ts',
  'src/features/materials/part-number/categories/mlcc/projection.ts',
  'src/domain/part-number/categories/mlcc/catalog-facts.ts',
  'src/shared/units/component-units.ts',
  // 实际进入 V2 facts/evaluator esbuild 闭包的共享叶层（防止清单再次遗漏运行依赖）。
  'src/domain/part-number/package-config.ts',
  'src/features/materials/part-number/field-semantics.ts',
  'src/domain/part-number/query-tokens.ts',
  'src/domain/part-number/capability-model.ts',
  'src/domain/part-number/category-capabilities.ts',
  'src/domain/part-number/index.ts',
  'src/domain/part-number/categories/resistor/spec.ts',
  'src/domain/part-number/categories/resistor/voltage-reference.ts',
  'src/domain/part-number/categories/resistor/gr-voltage-table.ts',
  'src/domain/part-number/categories/mlcc/spec.ts',
  'src/domain/part-number/rule-core/semantics.ts',
  'src/domain/part-number/rules/mlcc/cctc-tcc-matrix.ts',
  'tools/part-number-series-import/prepare.ts',
  'tools/part-number-series-import/evidence-paths.ts',
  'tools/part-number-series-import/source-batch.ts',
  'tools/part-number-series-import/catalog-proposal.ts',
  'tools/part-number-series-import/field-defaults-override.ts',
  'tools/part-number-series-import/scientic-catalog-proposal.ts',
  'tools/part-number-series-import/types.ts',
  'tools/part-number-series-import/cli/series-import.cjs',
  'tools/shared/cli-bundle.cjs',
  'tools/part-number-series-import/workflow/recipe.ts',
  'tools/part-number-series-import/workflow/config-registry.ts',
  'tools/part-number-series-import/workflow/config-validation.ts',
  'tools/part-number-series-import/workflow/oracle.ts',
  'tools/part-number-series-import/workflow/levels.ts',
  'tools/part-number-series-import/workflow/run.ts',
]

export interface WorkflowRunInput {
  frontendRoot: string
  recipePath: string
  outputDirectory: string
  /** 显式现有 catalog 条目；缺省为空输入，不隐式读取任意静态库。 */
  catalogEntries: readonly PartDatabaseEntry[]
  /** `--base`：基线 commit；为空即范围未知 */
  base: string | null
  /** 本次相关 diff（含相关未跟踪文件） */
  changedFiles: readonly string[]
  /** 未收敛的完整 diff：只用于判定被消费依赖是否真的改变（风险升级） */
  fullChangedFiles?: readonly string[]
  /** 当前 HEAD；由 CLI 传入，报告不自行猜测 */
  head: string | null
}

export interface FingerprintInput {
  name: string
  digest: string
  /** BOUND：有真实摘要；NOT_APPLICABLE：本次不适用（摘要为空，不补造数据） */
  status: 'BOUND' | 'NOT_APPLICABLE'
  /** 组成该摘要的输入来源（便于复核，不新增第二套模型） */
  inputs: string[]
  files?: string[]
}

export interface WorkflowReport {
  schemaVersion: 1
  status: 'PASS' | 'FAIL' | 'BLOCKED'
  binding: {
    base: string | null
    head: string | null
    changedFileCount: number
    changedFiles: string[]
    recipePath: string
    recipeDigest: string
    seriesConfigPath: string | null
    seriesConfigDigest: string | null
    oracleId: string | null
    oracleDigest: string | null
    sourceDigests: Array<{ sourceId: string; sha256: string }>
    fingerprints: { manifest: string | null; source: string | null; resolution: string | null }
    catalogBaseline: { entries: number; applied: false }
    /** 绑定了实际消费内容的语义指纹（不含执行噪声） */
    semanticFingerprint: string
    fingerprintInputs: FingerprintInput[]
  }
  level: LevelDecision & { checks: { completed: string[]; pending: string[] } }
  native: {
    kind: 'MANIFEST' | 'BATCH'
    seriesKey: string
    manifestFingerprint: string | null
    sourceStatus: string | null
    artifacts: string[]
  }
  oracle: OracleRunResult | null
  proposal: {
    applied: false
    counts: Record<string, number> | null
    note: string | null
  }
  evaluator: {
    checked: number
    matched: number
    misses: string[]
    unavailable: string[]
  } | null
  parser: {
    checked: number
    parsed: number
    /** 合法未覆盖：保留 gap，不失败 */
    unsupported: string[]
    /** 与独立 expected 不一致：失败 */
    mismatches: string[]
    /** 不适用（no-confirmed）或执行异常（PARSER_UNAVAILABLE） */
    notApplicable: string | null
  } | null
  gaps: string[]
  replay: {
    execution: {
      command: string
      node: string
      /** 只用于诊断：不进入语义指纹 */
      generatedAtIncluded: false
    }
    deterministicKeys: string[]
  }
}

function sha256Of(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex').toUpperCase()
}

function fileDigest(absolute: string): string | null {
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return null
  return sha256Of(readFileSync(absolute))
}

/** 与键顺序无关的稳定序列化：用于指纹，避免无关顺序变化影响绑定。 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))
      )
    }
    return item
  })
}

function digestOf(value: unknown): string {
  return sha256Of(stableJson(value))
}

// ────────────────────────── 实际侧（actual）构造 ──────────────────────────

/**
 * 从 SI-1 prepare 报告抽取 actual：confirmed 记录 + corpusCases 中的未确认项。
 * 只读取报告，不重新裁决资格；单位与取值一并参与对照（避免漏掉单位错误）。
 */
function actualsFromReport(report: SeriesImportReport): ActualCase[] {
  const cases: ActualCase[] = []
  for (const record of report.confirmedSkuEvidence.records) {
    const fields: Record<string, string | null> = {}
    for (const field of record.fields) {
      const usable = field.facts.find((fact) => fact.normalizedValue !== null && fact.normalizedValue !== '')
      if (!usable) {
        fields[field.field] = null
        continue
      }
      const unit =
        typeof (usable as { unit?: string | null }).unit === 'string' ? (usable as { unit: string }).unit : null
      fields[field.field] = `${usable.normalizedValue}${unit ?? ''}`
    }
    cases.push({
      partNumber: record.normalizedPartNumber,
      membership: 'CONFIRMED',
      fields,
      evidenceIds: [...record.evidenceIds]
    })
  }
  for (const item of report.corpusCases) {
    if (item.membership !== 'UNCONFIRMED') continue
    if (cases.some((existing) => existing.partNumber === item.rawValue)) continue
    cases.push({
      partNumber: item.rawValue,
      membership: 'UNCONFIRMED',
      fields: {},
      evidenceIds: [...item.evidenceIds]
    })
  }
  return cases
}

function actualsFromBatchCorpus(corpus: unknown): ActualCase[] {
  const root = corpus as {
    membershipCases?: Array<{ partNumber: string; membershipStatus: string; fields?: unknown }>
  }
  const list = Array.isArray(root?.membershipCases) ? root.membershipCases : []
  return list.map((item) => {
    const confirmed = item.membershipStatus === 'CONFIRMED'
    const fields: Record<string, string | null> = {}
    const fieldList = Array.isArray(item.fields)
      ? (item.fields as Array<{ field: string; status: string; usableValue: string | null }>)
      : []
    for (const field of fieldList) {
      if (field.status !== 'AVAILABLE') continue
      fields[field.field] = field.usableValue
    }
    return {
      partNumber: item.partNumber,
      membership: confirmed ? ('CONFIRMED' as const) : ('UNCONFIRMED' as const),
      fields,
      evidenceIds: []
    }
  })
}

// ────────────────────────── 实现身份与语义指纹 ──────────────────────────

/** 共享实现集合：风险升级与指纹绑定共用，避免两套清单不一致。 */
function sharedImplementationFiles(frontendRoot: string): string[] {
  const files: string[] = [...IMPLEMENTATION_FILES]
  const adapterDirectory = path.join(frontendRoot, 'tools/part-number-series-import/adapters')
  if (existsSync(adapterDirectory)) {
    for (const name of readdirSync(adapterDirectory).sort()) {
      if (name.endsWith('.ts')) files.push(`tools/part-number-series-import/adapters/${name}`)
    }
  }
  const rulesDirectory = path.join(frontendRoot, 'src/domain/part-number/rules')
  if (existsSync(rulesDirectory)) {
    // Bind finite V2 definition assets and tabular evidence, not V1 registration wrappers.
    const walk = (directory: string, prefix: string): void => {
      for (const name of readdirSync(directory).sort()) {
        const full = path.join(directory, name)
        if (statSync(full).isDirectory()) walk(full, `${prefix}/${name}`)
        else if (name.endsWith('.definitions.ts') || name === 'gr-tolerance.ts' || name === 'shared.ts' ||
          (prefix.includes('/mlcc/cctc-tcc-matrix') && name.endsWith('.ts'))) files.push(`${prefix}/${name}`)
      }
    }
    walk(rulesDirectory, 'src/domain/part-number/rules')
  }
  return [...new Set(files)].sort()
}

function implementationIdentity(frontendRoot: string): { digest: string; files: string[] } {
  const unique = sharedImplementationFiles(frontendRoot)
  return {
    digest: implementationDigestOf(unique, (file) => fileDigest(path.join(frontendRoot, file))),
    files: unique
  }
}

/**
 * catalog 内容摘要：绑定**内容**而非条数。
 * 导出以便定向验证「同计数不同规格必须改变绑定」。
 */
export function catalogDigestOf(entries: readonly Record<string, unknown>[]): string {
  const canonical = entries.map((entry) => ({
    partNumber: entry.partNumber,
    manufacturer: entry.manufacturer,
    category: entry.category,
    series: entry.series,
    // 展示字段同样被内存 evaluator 消费（free-text / 排序），必须纳入绑定
    description: entry.description,
    keywords: entry.keywords,
    specs: entry.specs
  }))
  return digestOf(canonical)
}

/** 实现身份摘要：绑定被消费实现文件的实际字节。 */
export function implementationDigestOf(
  files: readonly string[],
  readDigest: (file: string) => string | null
): string {
  const digests = [...new Set(files)]
    .sort()
    .map((file) => ({ file, sha256: readDigest(file) ?? 'MISSING' }))
  return digestOf(digests)
}

/** 语义指纹：由各绑定输入摘要确定性派生（顺序无关，不含执行噪声）。 */
export function semanticFingerprintOf(inputs: readonly FingerprintInput[]): string {
  return digestOf([...inputs].sort((left, right) => (left.name < right.name ? -1 : 1)))
}

function catalogContentIdentity(entries: readonly PartDatabaseEntry[]): { digest: string; entries: number } {
  return { digest: catalogDigestOf(entries as unknown as Array<Record<string, unknown>>), entries: entries.length }
}

// ────────────────────────── 主流程 ──────────────────────────

export function runWorkflow(input: WorkflowRunInput): WorkflowReport {
  const { frontendRoot } = input
  const recipePath = path.resolve(input.recipePath)
  const recipe = readRecipe(recipePath)
  const recipeDirectory = path.dirname(recipePath)
  const resolveFromRecipe = (relative: string): string => path.resolve(recipeDirectory, relative)
  const recipeDigest = fileDigest(recipePath) ?? ''
  const outputDirectory = path.resolve(input.outputDirectory)
  mkdirSync(outputDirectory, { recursive: true })

  const gaps: string[] = []
  const artifacts: string[] = []
  const write = (name: string, value: unknown): void => {
    writeFileSync(path.join(outputDirectory, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    artifacts.push(name)
  }

  const kind: 'MANIFEST' | 'BATCH' = recipe.input.manifestPath !== undefined ? 'MANIFEST' : 'BATCH'

  // R2：不支持的声明组合直接拒绝（不静默忽略）
  validateRecipeAgainstInput(recipe, kind)

  let seriesKey = ''
  let manifestFingerprint: string | null = null
  let sourceStatus: string | null = null
  let oracleResult: OracleRunResult | null = null
  let proposalCounts: Record<string, number> | null = null
  let proposalNote: string | null = null
  let proposalForDigest: unknown = null
  let configPath: string | null = null
  let configDigest: string | null = null
  let oracleId: string | null = null
  let oracleDigest: string | null = null
  let sourceDigests: Array<{ sourceId: string; sha256: string }> = []
  let resolutionFingerprint: string | null = null
  let actuals: ActualCase[] = []
  let category = 'mlcc'
  /** 被消费的实现/配置依赖（用于风险升级判定） */
  const consumedCodeCandidates: string[] = []
  let inMemoryEntries: Array<PartDatabaseEntry & { inProposal?: true }> | null = null
  /** 检查目标：每个 PN 用**自身类别**验证，不用全局硬编码类别 */
  let checkTargets: Array<{ partNumber: string; category: string }> = []
  /** parser 字段对照的独立 expected（来自 oracle corpus）；null 表示本次无独立 expected */
  let parserExpectations: Array<{ partNumber: string; fields: Record<string, string | null> }> | null = null
  /** 指纹绑定：manifest 输入字节与声明的来源范围 */
  let manifestInputDigest: string | null = null
  let manifestScope: string | null = null
  /** 指纹绑定：oracle 实际对照的字段集合（删字段必须改变摘要） */
  let oracleComparedFields: string[] = []
  /** batch 产出的 corpus（供独立 corpus 核对） */
  let producedBatchCorpus: unknown = null

  if (kind === 'MANIFEST') {
    const manifestPath = resolveFromRecipe(recipe.input.manifestPath as string)
    if (!existsSync(manifestPath)) throw new WorkflowError(`manifest 不存在：${manifestPath}`)
    const raw = readManifestFile(manifestPath)
    const prepared = prepareSeriesImport(raw, frontendRoot)
    const report = prepared.report
    seriesKey = report.seriesKey
    manifestFingerprint = report.manifestFingerprint
    sourceStatus = report.status
    category = report.normalizedSourceMetadata.category
    sourceDigests = report.normalizedSourceMetadata.sources.map((item) => ({
      sourceId: item.sourceId,
      sha256: String((item as { sha256?: string }).sha256 ?? '')
    }))
    manifestInputDigest = fileDigest(manifestPath)
    manifestScope = report.normalizedSourceMetadata.scope
    write('normalized-manifest.json', prepared.normalizedManifest)
    write('import-report.json', report)

    // 系列配置：直接 manifest 路径必需
    const configRelative = recipe.seriesConfigPath as string
    configPath = resolveFromRecipe(configRelative)
    if (!existsSync(configPath)) throw new WorkflowError(`系列配置路径不存在：${configRelative}`)
    let config: SeriesConfig
    if (statSync(configPath).isDirectory()) {
      const registry = readSeriesConfigRegistry(configPath)
      const found = registry.configs.find((item) => item.seriesKey === seriesKey)
      if (!found) throw new WorkflowError(`registry ${configRelative} 不含 seriesKey=${seriesKey} 的系列配置`)
      config = found
      configDigest = digestOf(registry.configs)
    } else {
      config = readSeriesConfig(configPath)
      configDigest = fileDigest(configPath)
    }
    // R2：配置必须被真实验证（身份 / runtime 引用 / preset / 字段映射）
    validateSeriesConfig(config, report, (relative) => path.resolve(frontendRoot, relative))
    // 被消费的 runtime 实现也是依赖：它变了同样必须升 Level 3
    consumedCodeCandidates.push(config.runtimeBinding.adapterPath)
    if (!config.templateAvailable) gaps.push(`系列 ${seriesKey} 无展示模板：字段齐备仍可能 DEFERRED`)
    category = config.category

    actuals = actualsFromReport(report)
    checkTargets = actuals
      .filter((item) => item.membership === 'CONFIRMED')
      .map((item) => ({ partNumber: item.partNumber, category }))

    const identity = {
      seriesKey: config.seriesKey,
      manufacturer: config.manufacturer,
      category: config.category,
      series: config.series
    }
    const catalogEntries = input.catalogEntries
    const proposal = buildCatalogProposal([
      {
        adapter: identity as never,
        report,
        existingEntries: catalogEntries,
        templateAvailable: config.templateAvailable
      }
    ])
    write('catalog-proposal.json', proposal)
    proposalCounts = { ...(proposal.counts as Record<string, number>) }
    proposalForDigest = proposal
    proposalNote = null
    inMemoryEntries = buildInMemoryEntries(
      catalogEntries,
      proposal.entries as unknown as Array<Record<string, unknown>>
    )
  } else {
    const profile = recipe.input.batchProfile as string
    const adapter = sourceBatchAdapterByProfile(profile)
    if (!adapter) throw new WorkflowError(`不支持的 batch profile：${profile}`)
    const output = adapter.prepare(frontendRoot)
    seriesKey = profile
    manifestFingerprint = output.fingerprint
    sourceStatus = output.status
    sourceDigests =
      (output.contract as { sourceMetadata?: Array<{ sourceId: string; sha256: string }> }).sourceMetadata?.map(
        (item) => ({ sourceId: item.sourceId, sha256: String(item.sha256) })
      ) ?? []
    manifestInputDigest = digestOf(output.contract)
    manifestScope = String(
      (output.contract as { normalizedSourceMetadata?: { scope?: string } }).normalizedSourceMetadata?.scope ?? ''
    )
    write('source-contract.json', output.contract)
    write('source-corpus.json', output.corpus)
    write('import-report.json', output.report)
    actuals = actualsFromBatchCorpus(output.corpus)
    producedBatchCorpus = output.corpus

    // R4：统一入口必须产出 proposal —— 复用无补充的 Scientic proposal builder
    if (profile !== SCIENTIC_BATCH_PROFILE) {
      throw new WorkflowError(`batch profile ${profile} 尚无 proposal 能力：统一入口不得静默缺失该环节`)
    }
    // Same ordinary esbuild loader, scoped to this isolated worktree.
    const { loadToolModule } = require(path.join(frontendRoot, 'tools', 'shared', 'cli-bundle.cjs'))
    const scienticProposal = loadToolModule(
      frontendRoot, path.join(frontendRoot, 'tools', 'part-number-series-import', 'scientic-catalog-proposal.ts')
    ) as {
      buildScienticCatalogProposal: (
        root: string,
        entries: unknown[],
        options?: { supplements?: unknown[] }
      ) => {
        counts: Record<string, number>
        applied: false
        resolutionFingerprint?: string
        entries?: unknown[]
      }
    }
    const catalogEntries = input.catalogEntries
    let supplements: unknown[] = []
    if (recipe.supplements && recipe.supplements.length > 0) {
      const fieldDefaultsOverride = loadToolModule(
        frontendRoot, path.join(frontendRoot, 'tools', 'part-number-series-import', 'field-defaults-override.ts')
      ) as { loadSupplement: (root: string, file: string) => unknown }
      supplements = recipe.supplements.map((file) =>
        fieldDefaultsOverride.loadSupplement(frontendRoot, resolveFromRecipe(file))
      )
      gaps.push('batch 路径显式传入 supplements：沿用 SC-4 消费路径')
    }
    const proposal = scienticProposal.buildScienticCatalogProposal(frontendRoot, [...catalogEntries], {
      supplements
    })
    write('catalog-proposal.json', proposal)
    proposalCounts = { ...proposal.counts }
    proposalForDigest = proposal
    proposalNote = null
    resolutionFingerprint = proposal.resolutionFingerprint ?? null
    inMemoryEntries = buildInMemoryEntries(
      catalogEntries,
      (proposal.entries ?? []) as Array<Record<string, unknown>>
    )
    // batch：只检查提案中确实进入 catalog 的条目，类别取自条目自身（不硬编码 mlcc）
    const inMemory = inMemoryEntries
    checkTargets = inMemory
      .filter((entry) => entry.inProposal === true)
      .map((entry) => ({
        partNumber: String(entry.partNumber),
        category: String(entry.category ?? '')
      }))
      .filter((item) => item.partNumber !== '' && item.category !== '')
  }

  // ── 独立 oracle 校验 ──
  if (recipe.oracle.corpusPath !== undefined) {
    const oraclePath = resolveFromRecipe(recipe.oracle.corpusPath)
    const corpus: OracleCorpus = readOracleCorpus(oraclePath)
    oracleDigest = fileDigest(oraclePath)
    oracleId = corpus.oracleId
    oracleResult = runOracleVerification(corpus, actuals, seriesKey)
    // 绑定实际对照的字段集合：删除任一对照字段都会改变 oracle 摘要
    oracleComparedFields = corpus.expectations
      .flatMap((item) => [
        `${item.partNumber}:membership`,
        ...Object.keys(item.fields).map((field) => `${item.partNumber}:${field}`)
      ])
      .sort()
    parserExpectations = corpus.expectations.map((item) => ({
      partNumber: item.partNumber,
      fields: { ...item.fields }
    }))
    write('oracle-verification.json', oracleResult)
  } else {
    const preset = recipe.oracle.preset as string
    // 未登记 preset 一律拒绝（与配置侧同一登记表）
    if (preset !== 'scientic-source-contract-corpus') throw new WorkflowError(`未登记的 oracle preset：${preset}`)
    if (kind !== 'BATCH' || seriesKey !== SCIENTIC_BATCH_PROFILE) {
      throw new WorkflowError(`oracle preset ${preset} 仅适用于 ${SCIENTIC_BATCH_PROFILE} batch`)
    }
    // parser 的独立 expected 来自**已关闭 SI-1（SKFB）直证 manifest**，独立于 parser 输出；
    // 无独立 expected 时 parser 字段对照不得登记为完成（见 completedChecks）。
    const skfbExpectations = closedSkfbParserExpectations(frontendRoot)
    const applicableExpectations = skfbExpectations.filter((item) =>
      checkTargets.some((target) => target.partNumber === item.partNumber)
    )
    parserExpectations = applicableExpectations.length > 0 ? applicableExpectations : null
    // 执行独立 corpus 核对（membership / confirmed 身份 / 字段阻断 / expectedCounts）作为主 oracle，
    // 归档 SC-1 对账产物计数仅作补充外部证据；不以两个总数代替独立 oracle。
    const presetCheck = runScienticBatchOracle(frontendRoot, preset, producedBatchCorpus)
    oracleResult = presetCheck.result
    oracleId = preset
    oracleDigest = presetCheck.evidenceDigest
    oracleComparedFields = presetCheck.comparedDimensions
    write('oracle-verification.json', oracleResult)
    if (!presetCheck.result.passed) gaps.push(`preset ${preset} 独立 corpus 核对未通过`)
  }

  // ── evaluator / parser 内存验证（只读既有实现）──
  const evaluatorResult = runEvaluatorCheck(inMemoryEntries, checkTargets)
  const parserResult = runParserCheck(checkTargets, parserExpectations)
  // parser 字段对照只有在**独立 expected 实际存在**时才成立；否则如实记 gap，不登记为完成
  const parserIndependentExpectationPresent = parserExpectations !== null
  if (parserResult !== null && parserResult.checked > 0 && !parserIndependentExpectationPresent) {
    gaps.push('parser 字段对照缺少独立 expected（独立对照未成立，不登记为完成）')
  }

  // ── R1：被 recipe 实际消费的依赖恒并集进范围（用户声明不能抹去必需变更）──
  // 被消费依赖 = recipe 引用 + 配置 runtime 引用 + 共享实现（与指纹共用同一清单）
  const consumed = [
    ...consumedDependencyPaths(recipe).map((relative) => relativeToRoot(frontendRoot, resolveFromRecipe(relative))),
    ...consumedCodeCandidates.map((relative) => relativeToRoot(frontendRoot, path.resolve(frontendRoot, relative))),
    ...sharedImplementationFiles(frontendRoot)
  ].map(canonicalPath)
  const declaredFiles = [...new Set(input.changedFiles.map(canonicalPath))].sort()
  // 依赖只在**确实改变**时参与风险升级：避免把未变动的核心文件误升到 Level 3
  const fullChanged = new Set((input.fullChangedFiles ?? input.changedFiles).map(canonicalPath))
  // 目录式依赖（如 registry）展开为**实际选中的子文件**，让配置/来源子文件按其真实类型参与定级
  const dependencyFiles = [
    ...new Set(
      consumed.flatMap((file) => {
        const absolute = path.join(frontendRoot, file)
        if (existsSync(absolute) && statSync(absolute).isDirectory()) {
          return [...fullChanged].filter((changed) => changed.startsWith(`${file}/`))
        }
        return fullChanged.has(file) ? [file] : []
      })
    )
  ].sort()
  const effectiveChangedFiles = [...new Set([...declaredFiles, ...dependencyFiles])].sort()
  // 配置增量只看**声明范围**；依赖并集只用于风险升级（见 classifyLevel）
  const level = classifyLevel({
    base: input.base,
    changedFiles: declaredFiles,
    dependencyChangedFiles: dependencyFiles,
    templateAvailable: kind === 'MANIFEST'
  })

  const checks = completedChecks({
    gitRangeVerified: input.base !== null && effectiveChangedFiles.length > 0,
    sourcePrepared: sourceStatus !== null,
    oracleExecuted: oracleResult !== null,
    proposalBuilt: proposalCounts !== null,
    evaluatorExecuted: evaluatorResult !== null && evaluatorResult.checked > 0,
    // parser 字段对照必须是「与独立 expected 的真实对照」，仅有解析次数不算完成
    parserExecuted: parserComparisonCompleted(parserResult, parserIndependentExpectationPresent),
    // 单次运行不做双跑；双次回放由定向测试与 CLI 回放覆盖
    replayStable: false
  })

  // ── R4：以实际结果判定 PASS ──
  const exits = level.exitLightweightFlow || level.level === 3 || level.level === null
  const { status, failures, gaps: verdictGaps } = decideWorkflowStatus({
    exitLightweightFlow: exits,
    sourceStatus,
    oraclePassed: oracleResult === null ? null : oracleResult.passed,
    proposalPresent: proposalCounts !== null,
    evaluator: evaluatorResult,
    parser: parserResult
  })

  // ── R5：语义指纹（绑定实际消费内容，不含执行噪声）──
  const catalogIdentity = catalogContentIdentity(input.catalogEntries)
  const implementation = implementationIdentity(frontendRoot)
  // 8 项名称保持稳定；每项摘要都由**实际消费的对象**组成。
  // batch 无 seriesConfig 时显式 NOT_APPLICABLE（摘要为空、不补造数据）。
  const fingerprintInputs: FingerprintInput[] = [
    {
      name: 'catalog',
      digest: catalogIdentity.digest,
      status: 'BOUND' as const,
      inputs: ['catalog entries（identity + specs + description + keywords）']
    },
    {
      name: 'implementation',
      digest: digestOf({ files: implementation.digest, parser: parserResult }),
      status: 'BOUND' as const,
      inputs: ['实际加载的实现文件字节', 'parser 语义输出与字段对照结果'],
      files: implementation.files
    },
    {
      name: 'proposal',
      digest: digestOf(proposalForDigest),
      status: 'BOUND' as const,
      inputs: ['catalog-proposal 原生产物']
    },
    {
      name: 'evaluator',
      digest: digestOf(evaluatorResult),
      status: 'BOUND' as const,
      inputs: ['evaluator 逐目标判定结果（checked/matched/misses）']
    },
    {
      name: 'oracle',
      digest: digestOf({
        evidence: oracleDigest,
        comparedFields: oracleComparedFields,
        result: oracleResult
      }),
      status: (oracleResult === null ? 'NOT_APPLICABLE' : 'BOUND') as 'BOUND' | 'NOT_APPLICABLE',
      inputs: ['oracle 输入摘要', '实际对照字段集合', 'oracle 校验结果']
    },
    {
      name: 'source',
      digest: digestOf({ sourceDigests, manifest: manifestInputDigest, scope: manifestScope }),
      status: 'BOUND' as const,
      inputs: ['来源字节摘要', 'manifest/contract 输入摘要', 'manifest 声明的来源范围']
    },
    {
      name: 'recipe',
      digest: recipeDigest,
      status: 'BOUND' as const,
      inputs: ['recipe 输入摘要']
    },
    {
      name: 'seriesConfig',
      digest: configDigest ?? '',
      status: (configDigest === null ? 'NOT_APPLICABLE' : 'BOUND') as 'BOUND' | 'NOT_APPLICABLE',
      inputs: configDigest === null ? ['batch 路径无系列配置'] : ['系列配置摘要']
    }
  ].sort((left, right) => (left.name < right.name ? -1 : 1))
  const semanticFingerprint = semanticFingerprintOf(fingerprintInputs)

  const report: WorkflowReport = {
    schemaVersion: 1,
    status,
    binding: {
      base: input.base,
      head: input.head,
      changedFileCount: effectiveChangedFiles.length,
      changedFiles: effectiveChangedFiles,
      recipePath: relativeToRoot(frontendRoot, recipePath),
      recipeDigest,
      seriesConfigPath: configPath ? relativeToRoot(frontendRoot, configPath) : null,
      seriesConfigDigest: configDigest,
      oracleId,
      oracleDigest,
      sourceDigests,
      fingerprints: {
        manifest: manifestFingerprint,
        source: kind === 'BATCH' ? manifestFingerprint : null,
        resolution: resolutionFingerprint
      },
      catalogBaseline: { entries: catalogIdentity.entries, applied: false },
      semanticFingerprint,
      fingerprintInputs
    },
    level: { ...level, checks },
    native: { kind, seriesKey, manifestFingerprint, sourceStatus, artifacts },
    oracle: oracleResult,
    proposal: { applied: false, counts: proposalCounts, note: proposalNote },
    evaluator: evaluatorResult,
    parser: parserResult,
    gaps: [...gaps, ...verdictGaps, ...failures],
    replay: {
      execution: { command: 'series-import workflow', node: process.version, generatedAtIncluded: false },
      deterministicKeys: [
        'binding.recipeDigest',
        'binding.seriesConfigDigest',
        'binding.oracleDigest',
        'binding.sourceDigests',
        'binding.fingerprints',
        'binding.semanticFingerprint',
        'level.level',
        'level.scope',
        'native.manifestFingerprint',
        'oracle.counts',
        'proposal.counts',
        'evaluator'
      ]
    }
  }
  write('workflow-report.json', report)
  return report
}

/**
 * 构造临时内存库：既有 catalog + 提案中 ADD/UNCHANGED 的条目。
 * 只用于本轮 evaluator 验证，不写 catalog。
 */
function buildInMemoryEntries(
  catalog: readonly PartDatabaseEntry[],
  proposed: readonly Record<string, unknown>[]
): Array<PartDatabaseEntry & { inProposal?: true }> {
  const byPartNumber = new Map<string, PartDatabaseEntry & { inProposal?: true }>()
  for (const entry of catalog) {
    byPartNumber.set(String(entry.partNumber), entry)
  }
  for (const entry of proposed) {
    const disposition = String(entry.disposition ?? '')
    if (disposition !== 'ADD' && disposition !== 'UNCHANGED') continue
    const partNumber = String(entry.normalizedPartNumber ?? '')
    if (partNumber === '') continue
    const existing = byPartNumber.get(partNumber)
    const manufacturer = existing?.manufacturer ?? entry.manufacturer
    const category = existing?.category ?? entry.category
    const series = existing?.series ?? (Array.isArray(entry.seriesKeys) ? entry.seriesKeys[0] : '')
    const specs = entry.proposedSpecs ?? existing?.specs ?? {}
    if (
      typeof manufacturer !== 'string' || !manufacturer ||
      !['resistor', 'inductor', 'mlcc'].includes(String(category)) ||
      typeof series !== 'string' ||
      !specs || typeof specs !== 'object' || Array.isArray(specs) ||
      Object.values(specs as Record<string, unknown>).some((value) => typeof value !== 'string')
    ) throw new WorkflowError(`proposal entry 无法安全投影到 V2 development fact：${partNumber}`)
    byPartNumber.set(partNumber, {
      ...(existing ?? {}),
      partNumber,
      manufacturer,
      category: category as PartCategory,
      series,
      description: existing?.description ?? '',
      keywords: existing?.keywords ?? [],
      specs: { ...(specs as Record<string, string>) },
      // 该条目来自本次提案（ADD / UNCHANGED）：纳入 evaluator 检查范围
      inProposal: true
    })
  }
  return [...byPartNumber.values()].sort((left, right) =>
    String(left.partNumber) < String(right.partNumber) ? -1 : 1
  )
}

/**
 * 既有 evaluator 内存验证：显式传入内存库（既有 `entries` 参数），
 * 类别取自实际配置而非硬编码；应命中的 confirmed PN 未命中即记为 miss。
 */
export function runEvaluatorCheck(
  entries: Array<PartDatabaseEntry & { inProposal?: true }> | null,
  targets: ReadonlyArray<{ partNumber: string; category: string }>
): WorkflowReport['evaluator'] {
  const unavailable: string[] = []
  let checked = 0
  let matched = 0
  const misses: string[] = []
  if (entries === null) return null
  try {
    const proposalPn = new Set(entries.filter((entry) => entry.inProposal).map((entry) => entry.partNumber))
    const factsInput = entries.map((entry) => {
      const fact = { ...entry }
      delete fact.inProposal
      return fact
    })
    const digestInput = factsInput.map((entry) => ({
      partNumber: entry.partNumber,
      manufacturer: entry.manufacturer,
      category: entry.category,
      series: entry.series,
      description: entry.description,
      keywords: entry.keywords,
      specs: entry.specs
    }))
    const facts = bundledBusinessFacts(factsInput, {
      module: 'tools/part-number-series-import/workflow/inMemoryEntries',
      sha256: catalogDigestOf(digestInput)
    }).map((fact) => ({
      ...fact,
      evidence: {
        ...fact.evidence,
        proposalEntry: proposalPn.has(fact.entry.partNumber),
        trust: 'unverified-development-input'
      }
    }))
    const policy = createAllEnabledPolicySnapshot()
    for (const target of targets) {
      checked += 1
      if (!['resistor', 'inductor', 'mlcc'].includes(target.category)) {
        unavailable.push(`不支持 evaluator 类别：${target.category}`)
        continue
      }
      const request: CandidateRequest = {
        category: target.category as PartCategory,
        exactPartNumber: target.partNumber,
        textTokens: [],
        capability: {}
      }
      const out = evaluateBusinessPool({
        request,
        mode: 'identity',
        facts,
        policy,
        preferredManufacturers: [],
        enumerationComplete: true
      })
      let hit: BusinessDecision | undefined
      for (let offset = 0; offset < out.availableCount; offset += 1000) {
        const page = out.page(offset, Math.min(1000, out.availableCount - offset))
        hit = page.find(
          (decision) => decision.fact.entry.partNumber === target.partNumber && decision.compatible
        )
        if (hit) break
      }
      if (hit && hit.fact.source === 'bundled-unverified') matched += 1
      else misses.push(`${target.partNumber}(${target.category})`)
    }
  } catch (error) {
    unavailable.push(`evaluator 不可用：${error instanceof Error ? error.message : String(error)}`)
  }
  return { checked, matched, misses, unavailable }
}

/**
 * 归档计数 × 当前输出计数的确定性对照（导出以便定向验证漂移可被检出）。
 *
 * 归档产物是 SC-1 阶段 PDF × workbook 的独立对账结果：
 *   placeholderUniqueStrings ←→ 模板数；uniquePartNumberStrings ←→ 候选 PN + 模板
 */
export function buildPresetComparisons(
  expected: Readonly<Record<string, number>>,
  liveCounts: Readonly<Record<string, number>>
): Array<{ dimension: string; expected: number | undefined; actual: number | undefined; matches: boolean }> {
  const pairs: Array<{ dimension: string; expected: number | undefined; actual: number | undefined }> = [
    {
      dimension: 'placeholderUniqueStrings',
      expected: expected.placeholderUniqueStrings,
      actual: liveCounts.templateCount
    },
    {
      dimension: 'uniquePartNumberStrings',
      expected: expected.uniquePartNumberStrings,
      actual:
        liveCounts.brochureCandidateCount === undefined || liveCounts.templateCount === undefined
          ? undefined
          : liveCounts.brochureCandidateCount + liveCounts.templateCount
    }
  ]
  // 逐计数判定「归档独立证据仍与当前输出一致」；任一侧缺失即不算一致
  return pairs.map((item) => ({
    ...item,
    matches: item.expected !== undefined && item.actual !== undefined && item.expected === item.actual
  }))
}

/**
 * 已登记 Scientic batch preset 的实际执行：
 *
 * 1. **主 oracle**：`verifyScienticCorpusIndependently` —— 从 SC-1 归档原始行独立重算
 *    membership / confirmed 身份 / seriesKey / 字段阻断 / expectedCounts，与产出 corpus 逐项对照。
 *    membership、confirmed 状态、字段状态真实进入 checker，不是两个总数。
 * 2. **补充**：归档 SC-1 对账产物（PDF × workbook）的计数维度，作为外部证据额外核对。
 *
 * 任一维度不一致 → 非 PASS。独立 corpus 核对无法执行（输入缺失）时抛错，不得静默通过。
 */
export function runScienticBatchOracle(
  frontendRoot: string,
  preset: string,
  producedCorpus: unknown,
  env: NodeJS.ProcessEnv = process.env
): { result: OracleRunResult; evidenceDigest: string; comparedDimensions: string[] } {
  if (producedCorpus === null) throw new WorkflowError(`preset ${preset} 缺少产出 corpus，无法独立核对`)

  // 主 oracle：独立 corpus 核对（不采用产出 corpus 的 membershipCase 结论）
  const independent = verifyScienticCorpusIndependently(frontendRoot, producedCorpus)
  const cases: OracleCaseResult[] = independent.cases.map((item) => ({
    caseId: item.caseId,
    partNumber: item.partNumber,
    verdict: item.verdict,
    mismatches: item.mismatches
  }))

  // 补充外部证据：经受控归档根一次读取并校验已钉扎的对账计数
  const evidenceRelative = PRESET_EVIDENCE[preset]
  if (!evidenceRelative) throw new WorkflowError(`preset ${preset} 未登记独立证据文件`)
  const evidenceBytes = readReplayFile(evidenceRelative, env, frontendRoot)
  const archivedDigest = createHash('sha256').update(evidenceBytes).digest('hex').toUpperCase()
  const corpusRoot = producedCorpus as { expectedCounts?: Record<string, number> }
  const liveCounts = corpusRoot.expectedCounts ?? null
  if (liveCounts === null) throw new WorkflowError(`preset ${preset} 缺少当前输出计数，无法对照`)
  const archived = JSON.parse(evidenceBytes.toString('utf8')) as { pdfExtractionCounts?: Record<string, number> }
  const comparisons = buildPresetComparisons(archived.pdfExtractionCounts ?? {}, liveCounts)
  for (const item of comparisons) {
    cases.push({
      caseId: `${preset}:${item.dimension}`,
      partNumber: item.dimension,
      verdict: item.matches ? 'MATCH' : 'MISMATCH',
      mismatches: item.matches
        ? []
        : [{ dimension: item.dimension, expected: String(item.expected ?? 'N/A'), actual: String(item.actual ?? 'N/A') }]
    })
  }

  const counts: Record<OracleCaseResult['verdict'], number> = { MATCH: 0, MISMATCH: 0, MISSING: 0, UNEXPECTED: 0 }
  for (const item of cases) counts[item.verdict] += 1
  const comparedDimensions = [
    // 独立重算并对照的维度：逐 PN membership/seriesKey/身份 + 字段阻断 + expectedCounts 计数键
    ...independent.cases.flatMap((item) => item.mismatches.map((mismatch) => `${item.partNumber}:${mismatch.dimension}`)),
    ...Object.keys(liveCounts).map((key) => `expectedCounts:${key}`),
    ...comparisons.map((item) => `archived:${item.dimension}`)
  ].sort()
  return {
    result: {
      oracleId: preset,
      seriesKey: SCIENTIC_BATCH_PROFILE,
      cases,
      counts,
      passed: independent.passed && counts.MISMATCH === 0 && counts.MISSING === 0 && counts.UNEXPECTED === 0
    },
    evidenceDigest: digestOf({ independent: independent.evidenceDigest, archived: archivedDigest }),
    comparedDimensions
  }
}

/**
 * parser 字段对照：用既有 parser 解析 confirmed PN，并与独立 expected 逐字段比对。
 * - 合法未覆盖（EXACT_ONLY 未支持）→ unsupported，保留 gap；
 * - 执行异常 → PARSER_UNAVAILABLE，影响 Verdict。
 */
/** 解析器参数名 → 来源列名（既有 parser 的中文参数名，仅用于字段对照）。 */
const PARSER_PARAM_FIELDS: Readonly<Record<string, string>> = {
  封装: 'size',
  尺寸: 'size',
  容值: 'capacitance',
  电感量: 'inductance',
  耐压: 'voltage',
  介质: 'dielectric',
  精度: 'tolerance'
}

/** 数值感知比较：`50VDC` 与 `50V` 视为同值；非数值则文本比较。 */
export function compareParserFields(
  partNumber: string,
  params: ReadonlyArray<{ name: string; value: string }>,
  expectedFields: Readonly<Record<string, string | null>>
): string[] {
  const actual = new Map<string, string>()
  for (const param of params) {
    const field = PARSER_PARAM_FIELDS[param.name]
    if (field) actual.set(field, param.value)
  }
  const normalize = (text: string): string => text.replace(/\s+/g, '').replace(/×/g, 'x').toUpperCase()
  const parsers: Readonly<Record<string, (text: string) => number>> = {
    capacitance: parseCapacitance, inductance: parseInductance, voltage: parseVoltage
  }
  const mismatches: string[] = []
  for (const [field, expected] of Object.entries(expectedFields)) {
    if (expected === null || !Object.values(PARSER_PARAM_FIELDS).includes(field)) continue
    const value = actual.get(field)
    let equal = value !== undefined && normalize(value) === normalize(expected)
    const parse = parsers[field]
    if (!equal && value !== undefined && parse) {
      const left = parse(value), right = parse(expected)
      equal = left > 0 && right > 0 && Math.abs(left - right) <= Math.max(left, right) * 1e-12
    }
    if (!equal) mismatches.push(`${partNumber}:${field}(parser=${value ?? 'MISSING'}, expected=${expected})`)
  }
  return mismatches
}

function runParserCheck(
  targets: ReadonlyArray<{ partNumber: string; category: string }>,
  expectations: ReadonlyArray<{ partNumber: string; fields: Record<string, string | null> }> | null
): WorkflowReport['parser'] {
  if (targets.length === 0) {
    return { checked: 0, parsed: 0, unsupported: [], mismatches: [], notApplicable: 'NO_CONFIRMED_PN' }
  }
  try {
    const expectedByPn = new Map((expectations ?? []).map((item) => [item.partNumber, item.fields]))
    const unsupported: string[] = []
    const mismatches: string[] = []
    let parsed = 0
    for (const target of targets) {
      if (!['resistor', 'inductor', 'mlcc'].includes(target.category)) {
        unsupported.push(`${target.partNumber}(${target.category}):rejected`)
        continue
      }
      const outcome = parseBusinessPartNumber({
        kind: 'parse',
        partNumber: target.partNumber,
        category: target.category as PartCategory
      })
      const interpretations = new Set(outcome.matches.map((match) => JSON.stringify([
        match.ruleId,
        match.category,
        match.parameters.map((param) => [param.name, param.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      ])))
      if (outcome.status !== 'matched' || interpretations.size !== 1) {
        unsupported.push(`${target.partNumber}(${target.category}):${outcome.status}`)
        continue
      }
      parsed += 1
      const expectedFields = expectedByPn.get(target.partNumber)
      if (!expectedFields) continue
      mismatches.push(...compareParserFields(target.partNumber, outcome.matches[0].parameters, expectedFields))
    }
    return { checked: targets.length, parsed, unsupported, mismatches, notApplicable: null }
  } catch (error) {
    return {
      checked: targets.length,
      parsed: 0,
      unsupported: [],
      mismatches: [],
      notApplicable: `PARSER_UNAVAILABLE:${error instanceof Error ? error.message : String(error)}`
    }
  }
}
