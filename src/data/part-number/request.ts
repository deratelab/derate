/**
 * 归一化候选请求（canonical request contract，P0）。
 *
 * 边界：
 * - 本文件是**叶层**：只允许类型依赖 `types` / `capability-model`，不得导入
 *   `module` / `fuzzy-search` / `search-query` / `spec-understanding` / `candidate-evaluator` /
 *   品类注册表或任何入口（由 AST 守护测试取证）。
 * - 字段与取值语义逐字保持既有契约：入口只负责字段来源与残余文本政策，装配结果不在这里变化。
 */
import type { PartCategory } from './types'
import type { CurrentRequest, TemperatureRequest, TcrValue } from './capability-model'

/** capability 请求（只包含用户明确输入且成功解析的字段） */
export interface CapabilityRequest {
  tolerance?: string
  power?: number
  dcrLimit?: number
  voltage?: number
  current?: CurrentRequest
  temperature?: TemperatureRequest
  tcr?: TcrValue
}

/** 归一化后的候选请求（三类别共用；context 只决定字段身份，不改变约束语义） */
export interface CandidateRequest {
  category: PartCategory
  /** 核心参数（Ω / H / F） */
  coreValue?: number
  /** 电阻裸数字多分支（Ω / kΩ / MΩ），每个分支独立接受约束校验 */
  coreValueBranches?: number[]
  package?: string
  series?: string
  dielectric?: string
  /** 精确料号（整串命中）：identity hard structural constraint */
  exactPartNumber?: string
  /** 料号 token（排序优先；不构成约束） */
  partNumberTokens?: string[]
  textTokens: string[]
  capability: CapabilityRequest
}

/**
 * 请求装配时由**入口**提供的身份／维度上下文（结构兼容 `SearchQuery` 的对应子集）。
 *
 * 只承载入口已取得的证据（整串解析、表单字段电流四维），不在这里解析文本、
 * 不补齐来源 PN，也不改变字段身份。
 */
export interface RequestContext {
  series?: string
  current?: CurrentRequest
  temperature?: TemperatureRequest
  tcr?: TcrValue
  exactPartNumber?: string | null
  partNumberTokens?: string[]
}
