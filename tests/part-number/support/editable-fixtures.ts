/**
 * Owner 可编辑测试数据：固定形状与最小结构校验。
 *
 * 边界（`docs/architecture.md#testing-contract`）：
 * - 只校验 fixture 外壳（文件/数组/必填字段/未知字段/重复身份/空数组），不校验业务输入；
 *   故意脏的业务值（boolean/数组/null/非法字符串）必须原样传给真实 SUT。
 * - 不生成 expected、不复制生产判定、不提供通用 path/operator DSL。
 * - JSON 无法表达的 NaN/Infinity/undefined/函数/RegExp 仍留在 TS 测试中。
 *
 * 分片（见 tests/fixtures/part-number/editable/README.md）：
 * - 阶段由固定目录决定（input/<stage>、matching/<stage>），目录下递归收集全部 JSON，
 *   按相对路径排序后合并为原有数组；品类目录只便于人维护，不参与业务输入。
 * - 只创建有案例的分片；阶段聚合为空、阶段外 JSON、未知阶段目录、空分片、
 *   跨分片重复身份、失效 factSet 引用都会直接失败，不静默跳过。
 * - 每个案例附加 `sourceFile`（实际分片路径）仅供失败定位；历史 `source` 原样保留。
 */
import { freezeInput } from './readonly-input'
import { fail } from './editable-source'
import { parserCorrectness, textParseCases, textGenerationCases, bomUnderstandCases, textUnderstandCases, formCases } from './editable-input'
import { pnParamCases, pnBusinessParseCases, pnForcedCategoryCases } from './editable-part-number'
import { generationCases } from './editable-generation'
import { factSets, representativePns } from './editable-context'
import { poolCases, engineCases } from './editable-matching'

export { parserCorrectness, textParseCases, textGenerationCases, bomUnderstandCases, textUnderstandCases, formCases }
export type { ExpectedSpecFields, ParserCorrectnessExpectation, ParserCorrectnessCase, TextParseCase, TextGenerationCase, BomUnderstandCase, TextUnderstandOptions, CoreValueApproximation, TextUnderstandCase, FormCase } from './editable-input'
export { pnParamCases, pnBusinessParseCases, pnForcedCategoryCases }
export type { PnParamExpectation, PnParamCase, PnBusinessParseCase, PnForcedCategoryCase } from './editable-part-number'
export { generationCases }
export type { GenerationCase } from './editable-generation'
export { factSets, representativePns }
export type { ControlledEntry } from './editable-context'
export { poolCases, engineCases }
export type { CandidatePoolCandidateExpectation, CandidatePoolCase, EngineViewExpectation, EngineDecisionExpectation, EngineOrderSelector, EngineRuleEvidenceExpectation, CandidateEngineCase } from './editable-matching'
export { parserCorrectness as parserCorrectnessCases }

// ── 跨文件引用校验（模块末尾执行，factSets 已解析） ─────────────────────────

for (const item of textUnderstandCases) {
  const factSet = item.options?.factSet
  if (factSet === undefined || factSet === 'none') continue
  if (!factSets[factSet]) {
    fail(
      item.sourceFile,
      `caseId=${item.caseId}.options.factSet`,
      `未知事实集 "${factSet}"（不静默回退空库）`
    )
  }
}

freezeInput({
  parserCorrectness, textParseCases, textGenerationCases, bomUnderstandCases, textUnderstandCases,
  formCases, pnParamCases, pnBusinessParseCases, pnForcedCategoryCases, generationCases,
  factSets, representativePns, poolCases, engineCases
})
