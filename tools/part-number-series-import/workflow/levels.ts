/**
 * Level 1 / 2 / 3 分级：按**实际 diff 和能力变化**判定，取命中的最高 Level。
 *
 * 数量本身不升级；调用者不能用较低 Level 跳过必要检查。
 * 未知修改范围不得自动宣称 Level 1 —— 只报告 UNKNOWN_SCOPE 要求人工核对。
 * Level 3（核心规则变更）明确退出轻量流程，不自动修改核心契约。
 *
 * REWORK2：分级基于**有效变更集合** = 声明范围 ∪ 实际消费依赖中真正改变的路径，
 * 因此 `--scope` 只能收敛「本次声明改了什么」，不能把被消费依赖的变更降级。
 */
export type MaintenanceLevel = 1 | 2 | 3

/** 核心实现：资格、字段裁决、schema/API、共享投影、evaluator/runtime 行为 */
const CORE_PATTERNS: readonly RegExp[] = [
  /^src\/(?:data|domain)\/part-number\//,
  /^src\/features\/(?:materials\/part-number|catalog-records)\//,
  /^src\/shared\/units\/component-units\.ts$/,
  /^tools\/part-number-series-import\//,
  /^tests\/part-number\//
]

/** 数据面：manifest / oracle / 系列配置 / 来源证据字节（脚本不算数据，见 isData） */
const DATA_PATTERNS: readonly RegExp[] = [
  /\.source-manifest\.v\d+\.json$/,
  /\.oracle-corpus\.json$/,
  /\.series-config\.json$/,
  /^docs\/maintenance\/evidence\//
]

/** 代码类后缀：未分类即视为实现变更，不得默认 Level 1。 */
const CODE_SUFFIXES = ['.ts', '.tsx', '.js', '.cjs', '.mjs', '.vue', '.py']

export interface LevelInput {
  /** `--base` 提供的基线；为空即无法确定范围 */
  base: string | null
  /** 本次**声明范围**内的 diff（含相关未跟踪文件） */
  changedFiles: readonly string[]
  /**
   * 被 recipe 实际消费、且相对基线**确实改变**的依赖路径。
   * 用于风险升级：其中的代码变更必须升级 Level 3，配置变更至少 Level 2。
   */
  dependencyChangedFiles?: readonly string[]
  /** 系列是否具备展示模板（仅报告用，不影响分级） */
  templateAvailable?: boolean
}

export interface LevelDecision {
  level: MaintenanceLevel | null
  /** null 表示范围未知，不得自动低级 PASS */
  scope: 'KNOWN' | 'UNKNOWN_SCOPE'
  reasons: string[]
  /** 命中的核心文件（Level 3 依据） */
  coreFiles: string[]
  /** 未识别归属的代码文件：同样视为 Level 3 依据 */
  unclassifiedCodeFiles: string[]
  /** 因配置（声明或依赖）触发的 Level 2 依据 */
  configFiles: string[]
  /** 退出轻量流程 */
  exitLightweightFlow: boolean
  requiredChecks: string[]
}

/** 本次真正执行过的检查（用于区分「已完成」与「仅列出待办」）。 */
export interface CompletedChecks {
  completed: string[]
  pending: string[]
}

const LEVEL_CHECKS: Record<MaintenanceLevel, string[]> = {
  1: [
    '本次 PN 的源字节/定位',
    'membership 与字段对照',
    '必要拒绝例',
    '四分类 / evaluator scope 验证',
    '双次回放及输入换序',
    'diff check'
  ],
  2: [
    'Level 1 全部检查',
    '配置 schema/引用与身份/范围检查',
    '通用 runner 的正反例',
    '未证实组合 / 缺字段 / 缺模板 / 类别隔离',
    '所用 preset 与受影响共享链路回归',
    '既有类型化配置需 tools 类型检查'
  ],
  3: [
    '冻结影响面与 DoD',
    'focused + affected suites',
    '相关类型检查 / scoped ESLint / 必要构建',
    '只对改变的关键不变量做有效 fail-first/变异',
    '必要时扩大回归'
  ]
}

/** 统一路径口径：去掉仓库前缀与 `./`，统一为 frontend-tauri 相对路径。 */
export function canonicalPath(file: string): string {
  return file
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^frontend-tauri\//, '')
}

function matchesAny(file: string, patterns: readonly RegExp[]): boolean {
  const normalized = canonicalPath(file)
  return patterns.some((pattern) => pattern.test(normalized))
}

function isCode(file: string): boolean {
  const normalized = canonicalPath(file).toLowerCase()
  return CODE_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
}

/** 数据面 = 命中数据路径**且不是代码**：证据目录里的脚本仍是代码，不因目录而放行。 */
function isData(file: string): boolean {
  return matchesAny(file, DATA_PATTERNS) && !isCode(file)
}

function unclassifiedCode(files: readonly string[]): string[] {
  return files.filter((file) => isCode(file) && !isData(file) && !matchesAny(file, CORE_PATTERNS))
}

export function classifyLevel(input: LevelInput): LevelDecision {
  const declared = [...new Set(input.changedFiles.map(canonicalPath))].sort()
  const dependency = [...new Set((input.dependencyChangedFiles ?? []).map(canonicalPath))].sort()
  // 有效变更集合：最高等级由它决定，scope 不能把它降级
  const effective = [...new Set([...declared, ...dependency])].sort()

  const coreFiles = effective.filter((file) => matchesAny(file, CORE_PATTERNS))
  const unclassified = unclassifiedCode(effective)
  const configFiles = effective.filter((file) => file.endsWith('.series-config.json'))

  // 范围未知：不分级、不自动 PASS
  if (input.base === null) {
    return {
      level: null,
      scope: 'UNKNOWN_SCOPE',
      reasons: ['未指定或无法解析 --base，无法确定本次 diff 范围：不得自动宣称 Level 1'],
      coreFiles,
      unclassifiedCodeFiles: unclassified,
      configFiles,
      exitLightweightFlow: true,
      requiredChecks: ['人工核对修改范围后重新运行']
    }
  }

  const reasons: string[] = []

  // Level 3：核心实现或任何未分类代码变更（含来自依赖集合的变更）
  if (coreFiles.length > 0 || unclassified.length > 0) {
    if (coreFiles.length > 0) reasons.push(`核心实现文件变更 → Level 3：${coreFiles.slice(0, 8).join(', ')}`)
    if (unclassified.length > 0) {
      reasons.push(`未分类代码文件变更 → Level 3（未知代码变更不默认 Level 1）：${unclassified.slice(0, 8).join(', ')}`)
    }
    return {
      level: 3,
      scope: 'KNOWN',
      reasons,
      coreFiles,
      unclassifiedCodeFiles: unclassified,
      configFiles,
      exitLightweightFlow: true,
      requiredChecks: LEVEL_CHECKS[3]
    }
  }

  if (declared.length === 0 && dependency.length === 0) {
    // 范围为空无法证明「只有数据变更」：不降级为 Level 1
    return {
      level: null,
      scope: 'UNKNOWN_SCOPE',
      reasons: ['本次 diff 为空：无法证明仅含数据变更，不得自动宣称 Level 1'],
      coreFiles,
      unclassifiedCodeFiles: unclassified,
      configFiles,
      exitLightweightFlow: true,
      requiredChecks: ['核对 --base 与 --scope 是否覆盖了本次实际改动']
    }
  }

  // Level 2：配置增量（声明范围内或实际消费依赖中）
  if (configFiles.length > 0) {
    reasons.push(`系列配置变更 → Level 2（配置增量）：${configFiles.join(', ')}`)
    return {
      level: 2,
      scope: 'KNOWN',
      reasons,
      coreFiles,
      unclassifiedCodeFiles: unclassified,
      configFiles,
      exitLightweightFlow: false,
      requiredChecks: LEVEL_CHECKS[2]
    }
  }

  const dataFiles = effective.filter((file) => isData(file))
  reasons.push(`数据/证据文件变更 ${dataFiles.length} 项`)
  reasons.push('既有系列、来源布局、映射与验证 preset 不变 → Level 1（数据增量）')
  return {
    level: 1,
    scope: 'KNOWN',
    reasons,
    coreFiles,
    unclassifiedCodeFiles: unclassified,
    configFiles,
    exitLightweightFlow: false,
    requiredChecks: LEVEL_CHECKS[1]
  }
}

/**
 * 计算本次**实际完成**的检查，与 `requiredChecks`（清单）分开。
 * 只登记真正执行过的动作，不把清单原样当成完成。
 */
export function completedChecks(facts: {
  gitRangeVerified: boolean
  sourcePrepared: boolean
  oracleExecuted: boolean
  proposalBuilt: boolean
  evaluatorExecuted: boolean
  parserExecuted: boolean
  replayStable: boolean
}): CompletedChecks {
  const completed: string[] = []
  const pending: string[] = []
  const record = (name: string, done: boolean): void => {
    if (done) completed.push(name)
    else pending.push(name)
  }
  record('base/scope 与 diff 范围核对', facts.gitRangeVerified)
  record('来源准备（来源字节/定位）', facts.sourcePrepared)
  record('独立 oracle 比对', facts.oracleExecuted)
  record('proposal 生成', facts.proposalBuilt)
  record('evaluator scope 验证', facts.evaluatorExecuted)
  record('parser 字段对照', facts.parserExecuted)
  record('双次回放确定性', facts.replayStable)
  return { completed, pending }
}
