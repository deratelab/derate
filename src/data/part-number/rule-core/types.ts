/**
 * RuleCore 契约（F02/F06）：纯函数、静态、显式版本；不依赖网络、存储、Catalog 或 Vue。
 */
export interface RuleIdentity {
  readonly ruleId: string
  readonly ruleVersion: string
  /** 规则数据/常量摘要；用于证据链，不作为签名。 */
  readonly contentHash: string
  readonly manufacturerId: string
  readonly seriesCode: string
  readonly categoryId: string
}

export interface RuleEvidence {
  readonly kind: 'manufacturer-confirmed-pn' | 'specification-derived'
  readonly document?: string
  readonly pages?: readonly number[]
  readonly statement?: string
}

export interface RuleCandidate {
  readonly fieldSources?: Readonly<Record<string, 'input' | 'default' | 'rule-derived'>>
  readonly partNumber: string
  readonly manufacturerId: string
  readonly categoryId: string
  readonly seriesCode: string
  readonly fields: Readonly<Record<string, string>>
  /** 生成时采用的枚举/默认假设，必须随结果保留。 */
  readonly assumptions: readonly string[]
  readonly evidence: RuleEvidence | null
}

export type RuleRejectionCode =
  | 'rule-unsupported'
  | 'invalid-input'
  | 'out-of-range'
  | 'encoding-loss'
  | 'matrix-miss'

export interface RuleRejection {
  readonly code: RuleRejectionCode
  readonly message: string
}

export type RuleParseOutcome =
  | {
      readonly ok: true
      readonly partNumber: string
      readonly fields: Readonly<Record<string, string>>
      readonly assumptions: readonly string[]
    }
  | { readonly ok: false; readonly code: RuleRejectionCode; readonly message: string }

export interface RuleGenerateOutcome {
  readonly candidates: readonly RuleCandidate[]
  readonly rejected: readonly RuleRejection[]
}

/** 可中断生成的最小批次；runtime 在每个批次之间让出并复查取消/预算。 */
export interface RuleChunk {
  /** Total derived candidates before a requested page/limit, when known. */
  readonly totalCount?: number
  readonly candidates: readonly RuleCandidate[]
  readonly rejected: readonly RuleRejection[]
}

export interface RuleBudget {
  /** 最多返回的候选数；实现必须确定性排序后截断。 */
  readonly limit: number
  readonly signal?: { readonly aborted: boolean }
  /** 绝对截止时间（epoch ms）；与 signal 一起由规则在长循环中协作检查。 */
  readonly deadline?: number
  readonly now?: () => number
}

export interface RuleGenerationPlan {
  readonly fields: Readonly<Record<string, unknown>>
  readonly defaults: readonly string[]
}
export interface RuleCapability {
  readonly ruleId: string
  readonly category: import('../types').PartCategory
  readonly manufacturerId: import('../manufacturer-policy').ManufacturerId | null
  readonly manufacturerLabel: string
  readonly seriesCode: string
  readonly decode: 'supported'
  readonly encode: 'supported' | 'unsupported'
  readonly specificationMatch: 'encoded-and-decoded-fields' | 'decoded-fields-only'
  readonly bomMatch: 'encoded-and-decoded-fields' | 'decoded-fields-only'
  readonly catalogVerification: 'signed-fact-required' | 'opaque-only'
  readonly limitations: readonly string[]
  readonly dielectrics: readonly string[]
}
export interface RuleModule {
  readonly decoderRuleId?: string
  readonly preferenceDielectrics?: readonly string[]

  /** Only registered encoders declare generation. Parser-only assets have no such capability. */
  readonly plan?: (request: import('../request').CandidateRequest) => readonly RuleGenerationPlan[]

  readonly identity: RuleIdentity
  parse(partNumber: string): RuleParseOutcome
  generate(fields: Readonly<Record<string, unknown>>, budget: RuleBudget): RuleGenerateOutcome
  /** 同步迭代、按有限工作单元让出；runtime 负责在批次之间异步让出。 */
  generateChunked(
    fields: Readonly<Record<string, unknown>>,
    budget: RuleBudget
  ): Iterable<RuleChunk>
}

export interface RuleQuery {
  readonly manufacturerId?: string
  readonly seriesCode?: string
  readonly categoryId?: string
}

export interface RuleRegistry {
  readonly parse?: typeof import('./business-parser').parseBusinessPartNumber
  readonly capabilities: readonly RuleCapability[]
  readonly rules: readonly RuleModule[]
  find(query: RuleQuery): readonly RuleModule[]
  get(ruleId: string, ruleVersion: string): RuleModule | null
}
