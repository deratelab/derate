/**
 * G02 迁移：confirmed expectation / 手工 regression / D-TOL-1 契约 → canonical case。
 *
 * - `confirmed-expectation-cases`：直接消费 `tests/fixtures/part-number/editable/input/parser-correctness/`
 *   的 `parserCorrectness` 数据（与 `parser-correctness.spec.ts` 共源，不再维护 TS 字面副本），
 *   保留 provenance（依据 `CONFIRMED_EXPECTATION`），并包含一条 `governance-schema-probe`
 *   （同一 caseId、不同 inputContext）用于证明「不同 inputContext 不被合并」且「运行时不读取 inputContext」。
 * - `manual-regression-cases`：由代表 PN 派生的写法等价/边界/异常契约用例（依据 `FROZEN_RULE`）。
 * - `unsupported-tolerance-cases`：D-TOL-1（无冻结精度码不得生成候选）的定向契约用例。
 */
import type { CanonicalCase, CorpusTag, InputContext, ProvenanceModel } from '../case-schema'
import type { CorpusContext } from '../context'
import type { CorpusProvider, CorpusProviderOutput } from '../registry'
import { parserCorrectnessCases } from '../../support/editable-fixtures'
import { sourceTokens } from './audit-providers'

const GOVERNANCE = 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION' as const
const ARCHITECTURE_DOC = 'docs/architecture.md'
const MODULE_SPEC = 'tests/part-number/module.spec.ts'

/** 迁移用例声明（parser-correctness.spec.ts 的既有断言） */
interface MigratedExpectation {
  slug: string
  input: string
  expectation: CanonicalCase['expectation']
  locator: string
  source: string
  tags: CorpusTag[]
}

/**
 * parser-correctness.spec.ts 既有断言的逐条迁移声明，单一来源为 editable JSON。
 * Owner 增行后本 provider 与 parser-correctness.spec 同时执行新案例。
 */
export const PARSER_CORRECTNESS_CASES: ReadonlyArray<MigratedExpectation> = parserCorrectnessCases.map(
  (item) => ({
    slug: item.slug,
    input: item.input,
    expectation: item.expectation as CanonicalCase['expectation'],
    locator: item.locator,
    source: item.source,
    tags: item.tags as CorpusTag[]
  })
)

function confirmedCase(
  item: MigratedExpectation,
  inputContext: InputContext,
  extraTags: CorpusTag[] = []
): CanonicalCase {
  const provenance: ProvenanceModel = {
    kind: 'confirmed_expectation',
    file: item.source,
    locator: item.locator,
    evidenceCaseIds: [],
    migration: GOVERNANCE
  }
  return {
    caseId: `conf:${item.slug}`,
    inputContext,
    category: 'resistor',
    input: item.input,
    expectation: item.expectation,
    expectationBasis: 'CONFIRMED_EXPECTATION',
    provenance,
    introducedBy: 'PART_NUMBER_PARSER_CORRECTNESS',
    tags: [...item.tags, ...extraTags]
  }
}

/** 已确认测试期望（parser correctness）迁移 */
export const confirmedExpectationProvider: CorpusProvider = {
  providerId: 'confirmed-expectation-cases',
  load(): CorpusProviderOutput {
    const cases: CanonicalCase[] = PARSER_CORRECTNESS_CASES.map((item) => confirmedCase(item, 'FREE_TEXT_SEARCH'))

    // governance-schema-probe：同一 caseId 在另一 inputContext 下的独立声明。
    // 目的是证明「不同 inputContext 不被合并」，且运行时不读取 inputContext（两次结果必须完全一致）。
    const probeBase = PARSER_CORRECTNESS_CASES.find((item) => item.slug === 'roundtrip-0402-4K7-5pct')
    if (probeBase) {
      cases.push(
        confirmedCase(probeBase, 'FULL_BOM_ROW', ['governance-schema-probe', 'input-context-reserved'])
      )
    }

    return { providerId: this.providerId, cases, generated: [], unresolved: [] }
  }
}

/** 现行定位 + 既有历史定位；不重写输入/expected，也不把新文档当新增资料 authority。 */
const BOUNDARY_LOCATORS: Readonly<Record<string, string>> = {
  CODE: '#resistor-input-boundaries（历史定位：§3 电阻 hard structural constraint：归一化阻值（阻值码写法等价））',
  UNIT: '#resistor-input-boundaries（历史定位：§3 电阻 hard structural constraint：归一化阻值（带单位写法等价））',
  'ZERO-R': '#resistor-input-boundaries（历史定位：§3 `0R`/`0Ω`/`0` 是明确的 0Ω 核心值）',
  'ZERO-OHM': '#resistor-input-boundaries（历史定位：§3 `0R`/`0Ω`/`0` 是明确的 0Ω 核心值）',
  'SERIES-EXPLICIT-AG': '#resistor-input-boundaries（历史定位：§1.4 显式指定 GR/AG 时该系列为 hard structural constraint）',
  'PREFIX-NUMBER': '#resistor-input-boundaries（历史定位：§2 normalization / D-3 封装字段边界（非法 4 位数字不得入选））',
  'ABNORMAL-NO-VALUE': '#resistor-input-boundaries（历史定位：§4 D-3 核心参数未提供：不执行规格匹配）'
}

function boundaryTags(suffix: string, expectationKind: string): CorpusTag[] {
  const tags: CorpusTag[] = ['resistor', 'pn-specific', 'boundary']
  if (expectationKind === 'PARSE_NULL') tags.push('abnormal')
  if (suffix === 'ZERO-R' || suffix === 'ZERO-OHM') tags.push('zero-ohm')
  if (suffix === 'SERIES-EXPLICIT-AG') tags.push('form-equivalence')
  if (suffix === 'CODE' || suffix === 'UNIT') tags.push('form-equivalence')
  if (suffix === 'PREFIX-NUMBER') tags.push('abnormal')
  return tags
}

/** 手工 regression（由代表 PN 派生）迁移 */
export const manualRegressionProvider: CorpusProvider = {
  providerId: 'manual-regression-cases',
  load(context: CorpusContext): CorpusProviderOutput {
    const cases: CanonicalCase[] = []
    for (const group of context.groups) {
      for (const item of group.cases) {
        // 不依赖 item.kind：合并后 kind 可能被最小等级覆盖，来源标记才是权威
        for (const suffix of sourceTokens(item.source, 'pn-boundary')) {
          const locator = BOUNDARY_LOCATORS[suffix] ?? '#resistor-input-boundaries（历史定位：§3 电阻 hard structural constraint）'
          const expectation: CanonicalCase['expectation'] =
            item.expectation === 'PARSE_NULL'
              ? { kind: 'PARSE_NULL' }
              : {
                  kind: 'EXACT_PN',
                  pn: group.expectedPn,
                  spec: group.expectedSpec,
                  parsedPackage: item.expectedParsedPackage
                }
          cases.push({
            caseId: `reg:${group.expectedPn}:${suffix}`,
            inputContext: 'FREE_TEXT_SEARCH',
            category: 'resistor',
            input: item.input,
            expectation,
            expectationBasis: 'FROZEN_RULE',
            provenance: {
              kind: 'frozen_rule',
              file: ARCHITECTURE_DOC,
              locator,
              evidenceCaseIds: [],
              migration: GOVERNANCE,
              note: item.note
            },
            introducedBy: GOVERNANCE,
            tags: boundaryTags(suffix, expectation.kind),
            generationConfig: group.genConfig
          })
        }
      }
    }
    return { providerId: this.providerId, cases, generated: [], unresolved: [] }
  }
}

/** D-TOL-1：显式但不支持的精度不得生成候选（fail-fast） */
export const unsupportedToleranceProvider: CorpusProvider = {
  providerId: 'unsupported-tolerance-cases',
  load(): CorpusProviderOutput {
    const cases: CanonicalCase[] = [
      {
        caseId: 'reg:0603:29K4:UNSUPPORTED-TOLERANCE',
        inputContext: 'FREE_TEXT_SEARCH',
        category: 'resistor',
        input: 'RES,0603,29.4KΩ,±0.1%,1/10W,75V',
        expectation: { kind: 'NO_CANDIDATE' },
        expectationBasis: 'FROZEN_RULE',
        provenance: {
          kind: 'frozen_rule',
          file: ARCHITECTURE_DOC,
          locator: '#resistor-input-boundaries 精度：无 GR 对应码时不产生候选（历史定位：关键设计约定 §5）',
          evidenceCaseIds: ['bclass_regen.json#51'],
          migration: GOVERNANCE,
          note: '与 bclass_regen.json#51 的 UNRESOLVED 期望问题并存：该行无法确定期望料号，但「不得生成候选」是可判定契约'
        },
        introducedBy: GOVERNANCE,
        tags: ['resistor', 'pn-specific', 'abnormal']
      },
      {
        caseId: 'reg:unitless-10:UNSUPPORTED-TOLERANCE',
        inputContext: 'FREE_TEXT_SEARCH',
        category: 'resistor',
        input: '10 0.1%',
        expectation: { kind: 'NO_CANDIDATE' },
        expectationBasis: 'FROZEN_RULE',
        provenance: {
          kind: 'frozen_rule',
          file: MODULE_SPEC,
          locator: 'fuzzySearch 纯数字+精度：±0.1% 无 GR 码时不得生成并伪装为 F',
          evidenceCaseIds: [],
          migration: GOVERNANCE
        },
        introducedBy: GOVERNANCE,
        tags: ['resistor', 'pn-specific', 'abnormal']
      }
    ]
    return { providerId: this.providerId, cases, generated: [], unresolved: [] }
  }
}
