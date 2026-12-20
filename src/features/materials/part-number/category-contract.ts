/**
 * 品类契约（P0）：三品类唯一的静态定义形状。
 *
 * 边界：
 * - 不是插件框架／规则 DSL：`Record<PartCategory, CategoryDefinition>` 编译期穷尽，未知类别在编排短路；
 * - 品类负责**该品类字段**是否适用、如何从 token／表单／parser 参数读取、候选规格事实与可选原始生成；
 * - 公共层只负责身份／准入、处置、文本相关度、来源、推荐、排序／去重／limit 与结果装配；
 * - 类型层不得运行时反向导入 registry / module / evaluator。
 */
import type { CandidateRequest } from '@/domain/part-number/request'
import type { CurrentRequest, RequestError } from '@/domain/part-number/capability-model'
import type { ResistorSpec, ResistorFormFields } from '@/domain/part-number/categories/resistor/spec'
import type { InductorSpec, InductorFormFields } from './categories/inductor/spec'
import type { MlccSpec, MlccFormFields } from './categories/mlcc/spec'

export type PartSpec = ResistorSpec | InductorSpec | MlccSpec
export type CategoryFormFields = ResistorFormFields | InductorFormFields | MlccFormFields

/** 请求字段投影：只含品类字段，公共装配再补 `category` / `textTokens` */
export type CategoryRequestFields = Omit<CandidateRequest, 'category' | 'textTokens'>

/** 表单字段 → 结构化规格的结果（字段级诊断随结果返回，不静默丢弃） */
export interface CategorySpecInput<TSpec> {
  spec: TSpec
  /** 电感「电流」字段的四维解析结果（标签优先） */
  current?: CurrentRequest
  /** 字段级请求错误（同维电流冲突等）→ 原样作为 requestErrors */
  errors?: RequestError[]
  /** 电阻原字段的验证依据；不从 raw 重建。 */
  validationFields?: readonly string[]
}
