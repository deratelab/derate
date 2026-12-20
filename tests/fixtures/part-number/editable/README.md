# 可编辑料号测试数据（Owner 维护）

本目录是**测试维护数据**，不授予数据事实权威，也不属于生产器件库或正式批准数据。见[现行测试规范](../../../../docs/architecture.md#testing-contract)；本 README 只说明可编辑文件形状与分片位置。

Owner 只需改这里的 JSON（符合本文件结构）即可新增案例；现有 spec 自动收集执行，**不需要**改 TS、登记 caseId 或过滤白名单。新增 JSON 文件、现有文件新增一行都会自动进入对应阶段；人工 expected 一旦改错会真实失败。

## 阶段 × 品类分片

```text
tests/fixtures/part-number/editable/
  README.md
  pn-parse.json                  # 独立 PN 解析表，本轮不分片
  generation.json                # GR/AG 生成表，本轮不分片
  input/
    parser-correctness/<品类>.json
    text-parse/<品类>.json
    text-generation/<品类>.json
    text-understanding/<品类>.json
    form/<品类>.json
    bom/<品类>.json
  matching/
    pool/<品类>.json
    engine/<品类>.json
  context/
    fact-sets.json               # 全部受控事实集，整组保留原顺序
    representative-pns.json      # R3/L3/L3B/M3 代表 PN
```

- **阶段由固定目录决定**：`input/parser-correctness`、`input/text-parse`、`input/text-generation`、`input/text-understanding`、`input/form`、`input/bom`、`matching/pool`、`matching/engine`。阶段目录下可递归建子目录（当前用品类名），所有 `*.json` 按相对路径排序后合并为该阶段的原有案例数组。
- **品类目录只便于人维护**，不是业务输入：不得因为文件在 `resistor.json` 就给案例补 `input.category`。自动 Smart 案例即使放在 `resistor.json` 也必须保持原输入（省略 category）。
- 错类、无类别、未识别、跨类、三类 keyword 等无法可靠归档的案例放 `cross-category.json`；分类错误最多提示维护位置，不能改变运行语义。不要从 PN、`expected.category` 或目录名推断真实请求。
- **只创建有案例的分片**；不要为未覆盖组合建空文件。阶段聚合为空、空分片、未知阶段目录、阶段外的游离 JSON、跨分片重复身份、失效 factSet 引用都会直接失败，不会静默跳过。
- 隐藏文件与隐藏目录中的 JSON **同样参与发现和同阶段 Schema 校验**，不能用 `.` 前缀规避校验；符号链接和非普通文件（无法保证阶段/Schema 校验）会被明确拒绝。
- 阶段是身份 namespace 的边界：input 五阶段与 `matching/pool`、`matching/engine` **共用同一个 `caseId` 集合**（跨 input/matching 同名也失败）；`parserCorrectness` 的 `slug` 是独立集合；`pn-parse.json`/`generation.json` 各自独立。corpus 的合法 `caseId + inputContext` 多执行语义保持不变（同一 caseId 在不同 inputContext 仍各建执行实例，不合并）。
- `source` 是历史来源字符串，迁移与新增都**原样保留、不重绑**；实际文件位置由 loader 附加的 `sourceFile` 单独提供，仅用于失败诊断，不写入业务 `input`。

## 文件与消费入口

| 路径 | 内容 | 自动执行入口 |
| --- | --- | --- |
| `editable/pn-parse.json` | 三品类 PN 参数字面表、business parser 字面结果、强制类别/未知输入拒绝 | `tests/domain/part-number/{resistor-rules,mlcc,parser,inductor-corpus,mlcc-corpus}.spec.ts`、`tests/domain/part-number/rule-core/business-parser.spec.ts` |
| `editable/generation.json` | GR/AG 生成、往返、精度/包装/拒绝 | `tests/domain/part-number/rule-core/{gr,gr-ag}.spec.ts`、`tests/part-number/pn-cases.private.spec.ts` |
| `editable/input/parser-correctness/` | parser-correctness 共源数据 | `tests/domain/part-number/parser-correctness.spec.ts`、`tests/part-number/corpus/providers/expectation-providers.ts`、`tests/part-number/corpus/pn-corpus.private.spec.ts` |
| `editable/input/text-parse/`、`input/text-generation/` | 文本解析 / 文本生成案例 | `tests/domain/part-number/parser-correctness.spec.ts` |
| `editable/input/text-understanding/` | 自由文本理解（类别、请求、诊断） | `tests/domain/part-number/input/input-understanding.spec.ts` |
| `editable/input/form/` | 结构化表单直构请求 | `tests/domain/part-number/spec-form-structured-request.spec.ts` |
| `editable/input/bom/` | BOM 行 / 结构化字段理解 | `tests/domain/part-number/input/input-understanding.spec.ts` |
| `editable/matching/pool/` | 显式候选池单元 | `tests/domain/part-number/search-semantics.spec.ts`、`tests/domain/part-number/match-recommendation.spec.ts` |
| `editable/matching/engine/` | Engine 应用输入（真实 `BusinessInput`） | `tests/domain/part-number/search-semantics.spec.ts` |
| `editable/context/fact-sets.json` | 受控事实集（`factSets`） | 上述理解 / pool / engine 案例按名称引用 |
| `editable/context/representative-pns.json` | 四个代表 PN | `tests/part-number/match-generation-coverage.private.spec.ts` |
| `oracle/cctc-matrix.json` | 冻结 CCTC 14 容值 × 6 行 = 84 个 PN 独立 oracle | `tests/domain/part-number/rule-core/cctc-retained-oracle.spec.ts` |

`editable/` 可以新增/修改人工案例。`oracle/cctc-matrix.json` 是**冻结原始转录**，不是普通编辑区：不得为让测试通过而改历史 oracle；新增普通案例请放 `editable/`。

## 共同规则

- 分片根必须是**非空案例数组**；上下文文件是固定对象外壳。未知字段、缺必填字段、重复 `caseId`、空数组会直接抛错。
- `caseId`（`parserCorrectness` 用 `slug`）在身份范围内唯一；失败信息包含实际分片路径、数组索引、`caseId` 及字段。测试侧标签使用 `fixture=${sourceFile} | caseId=... | input=... | expected=... | field=... | actual=...`。
- `input` 是**原样传给真实 SUT** 的数据，可以故意脏：JSON 的 `null`、boolean、数组、对象、前后空格字符串都原样到达业务入口，由真实拒绝/诊断判定。loader 不 trim、不纠正、不把 loader 拒绝冒充业务拒绝。
- `expected` 是人工断言，**不得用实现输出回填**；`null` 只用于“期望业务返回 null/未命中”，不是“未填写”。
- 缺少某个 request 字段用 `absentRequestFields` / `absentRequestCapabilityFields`（断言 `undefined`），不要写 `""`、`0` 或 `null` 代替。
- `params` 断言参数值精确相等；`paramsContaining` 断言包含子串；`paramsMissingOrEmpty` 断言参数缺失或为空串（等价于原 `find(...)?.value || ''` 断言）。
- 固定 consumer/category 的 expected 字段会被结构校验限制；当前 spec 不消费的字段会直接报错，不会静默忽略。boolean flag（如 `parseOk: false`、`candidatesEmpty: false`）也会实际断言，不会因 falsy 跳过。
- `requestErrors: []` 表示明确断言“无请求错误”，是合法空数组；只有案例数组本身不得为空。
- JSON 无法表达的值（NaN/Infinity/undefined/函数/RegExp/取消信号/对象引用）继续留在 TS 测试。
- `sourceFile` 由 loader 在内存中附加，不是 JSON 字段，也不需要 Owner 填写。

## 各阶段字段

### `editable/pn-parse.json`

- `paramCases[]`：`caseId`、`source`、`note`、`category`（`resistor`/`mlcc`/`inductor`）、`partNumber`、`expected`。
  - 通用 `expected`：`category`、`manufacturerContains`、`manufacturerExact`、`seriesContains`、`seriesExact`、`params`、`paramsContaining`、`paramsMissingOrEmpty`。三品类回调都实际消费这些字段；`seriesExact`/`manufacturerExact` 为顶层 `toBe`，不能用参数里的同名项替代。
  - 仅 `inductor` 且带 `businessStatus` 时可含：`ruleId`（必填）、`ruleParams`、`allMatchesParamAgree`、`matchesSeriesContaining`。`ruleParams` 明确断言 `ruleId` 对应专用解释的参数；`allMatchesParamAgree` 另做全 matches 一致性；`matchesSeriesContaining` 断言存在指定系列解释。缺少 `businessStatus` 时这些字段会被 schema 拒绝。
  - 三品类 spec 按 `category` 自动收集；新增任意一行都会在对应品类 spec 执行。
- `businessParseCases[]`：`caseId`、`source`、`note`、`consumer`（`business-parser`/`parser`）、`input: { partNumber, category? }`、`expected`。
  - `business-parser` 可含：`status`、`patternIndexes`、`firstMatch`、`parametersContaining`、`ruleIds`、`diagnostics`、`complete`、`matchCount`、`matchByRuleId`、`matchesSeriesContaining`。
  - `parser` 仅可含：`status`、`matchByRuleId`、`matchesSeriesContaining`（用于原 parser.spec 的强制类别专用解释）。
- `forcedCategoryCases[]`：`caseId`、`source`、`note`、`consumer`（`parser`/`mlcc-corpus`/`inductor-corpus`）、`context`（`forced-category`/`auto-detect`）、`partNumber`、`category?`、`expectedNull`、`expectedCategory?`。
  - `auto-detect` 不得写 `category`（解析时保持 `undefined`）；`forced-category` 必须写 `category`。两种上下文不可互换。
  - `expectedNull=true` 时不得写 `expectedCategory`；`false` 时必须写。

### `editable/input/parser-correctness/*.json`

- 每个文件是 `parserCorrectness[]` 的一部分：`slug`、`group`、`input`、`expectation`（`PARSED_FIELDS` 或 `EXACT_PN`）、`locator`、`source`、`note`、`tags`。
  - 同一数据同时被 `parser-correctness.spec.ts` 与 corpus provider 消费；新增一行会自动进入两条执行链。
  - `expectation.kind=PARSED_FIELDS`：`expected` 至少含 `package_`/`resistance`/`tolerance` 之一。
  - `expectation.kind=EXACT_PN`：`pn` + `spec`，spec 三字段必填；spec 还会断言生成与往返。

### `editable/input/text-parse/*.json`

`textParseCases[]`：`caseId`、`text`、`expected: { package, resistance, tolerance }`（tolerance 可为 `""`）。

### `editable/input/text-generation/*.json`

`textGenerationCases[]`：`caseId`、`text`、`expected: { partNumber, ohmText, size }`。

### `editable/input/bom/*.json`

`bomUnderstandCases[]`：`caseId`、`source`、`note`、`input`（真实 `context`/`category`/`fields`）、`expected`。

- `expected` 可含：`blocked`、`request`（`null` 表示期望 null，否则 `toMatchObject`）、`absentRequestFields`、`diagnosticsContaining`、`fieldOriginsContaining`、`unknownColumnsContaining`、`sourcePns`、`sourceContext`、`ruleEvidenceNonEmpty`。

### `editable/input/text-understanding/*.json`

`textUnderstandCases[]`：`caseId`、`source`、`note`、`input`（字符串，允许 `""`/全空白，原样交给 SUT）、可选 `options`、`expected`。

- `options.fixedCategory`：`resistor`/`mlcc`/`inductor`，按真实 `understandBusinessText(..., {fixedCategory})` 传入（模拟 Smart 关闭自动类别 / 专业固定类别）。`options.factSet` 引用 `context/fact-sets.json#factSets` 的已命名受控库，经 `bundledBusinessFacts` 装配；`"none"` 等同不提供。
- `expected.understanding` 只允许 `SpecUnderstanding` 现有公开字段：`raw`、`intent`、`category`、`categoryEvidence`、`request`（可为 `null`）、`requestErrors`、`blocked`、`blockReason`、`textTokens`、`residualTokens`、`fieldOrigins`、`diagnostics`、`sourcePartNumbers`、`allSourcePartNumbers`、`unverifiedSourcePns`、`sourceIdentity`、`sourceManufacturer`、`attributes`。按 `toMatchObject` 比较，写出的每个字段都实际断言。
- `expected.normalizedTokens`：严格数组，调用生产 `normalizeQueryTokens(input)` 观测分词；**不预处理输入**，也不用于生成/改写被测文本。
- `expected.diagnosticsContaining`：诊断数组包含这些对象子集；`expected.absentRequestFields` / `absentRequestCapabilityFields`：断言 request 字段为 `undefined`（`request=null` 时禁止填写，loader 直接报错）。
- 原有 `originsAllFromDescription`、`sourcePnsContaining`、`ruleEvidenceHashLength` 继续消费。

### `editable/input/form/*.json`

`formCases[]`：`caseId`、`source`、`note`、`input: { category, fields }`、`expected`。

- `expected` 可含：`source`（`{kind:"structured-form",category,fields}` 原 source 快照子集）、`request`（`toMatchObject`；`null` 表示期望无请求）、`absentRequestFields`、`absentRequestCapabilityFields`、`requestErrors`（精确数组）、`missingCore`、`poolComplete`、`decisionsEmpty`。
- 表单不提供 `normalizedTokens` 或 intent；`raw` 是来源原件，不参与请求、不回填字段。

### `editable/generation.json`

`cases[]`：`caseId`、`source`、`note`、`consumer`（`gr-core`/`gr-ag-api`/`pn-cases-rule-core`）、`series`、`input`（至少含 `resistanceOhm`，类型不限制）、`expected`。

`expected` 字段按 consumer 固定：
- `gr-core`：`firstPartNumber`、`candidatesExactly`、`resistanceCode`、`candidatesEmpty`、`rejectedCodes`、`firstRejectedCode`、`parsedResistance`、`parsedResistancePrecision`、`parseOk`。
- `gr-ag-api`：`firstPartNumber`、`candidatesExactly`、`firstCandidateMatch`、`candidatesEmpty`、`firstRejectedCode`。
- `pn-cases-rule-core`：`firstPartNumber`、`candidatesEmpty`。
不适用的字段由 schema 拒绝；`rejectedCodes`/`firstRejectedCode` 必须与 `candidatesEmpty=true` 同时出现；`candidatesEmpty=true` 时不得再写 `firstPartNumber`/`firstCandidateMatch`/`resistanceCode`/`parseOk`/`parsedResistance*` 等不会执行到的字段。

### `editable/context/fact-sets.json`

```json
{ "factSets": { "searchResistor": [ /* ControlledEntry */ ] } }
```

- 命名受控条目数组；条目必须有 `partNumber`、`manufacturer`、`category`、`specs`，可选 `series`/`description`/`keywords`。**同一事实集允许同 PN 不同厂家/身份**，不得按 PN 去重或拒绝；显式空 `series`/`description` 也是合法条目。业务重复由真实 pool 和人工 expected 验证。
- 事实集整体保留原有名称、成员和顺序；不按品类拆库、不自动重新编号、不按文件类别过滤 facts。混合事实集（如 `searchMixed`、`matchRecommendation`、`searchKeywordTriCategory`）保持整组。
- `textUnderstand.options.factSet`、`poolCases.factSet`、`engineCases.factSet` 只能引用这里已存在的名称；失效引用直接失败。

### `editable/context/representative-pns.json`

```json
{ "representativePns": { "R3": "...", "L3": "...", "L3B": "...", "M3": "..." } }
```

固定四个键 `R3`/`L3`/`L3B`/`M3`，不得增删。

### `editable/matching/pool/*.json`

`poolCases[]`：`caseId`、`source`、`note`、`consumer`（`search-semantics`/`match-recommendation`）、`factSet`、`request`（显式 `CandidateRequest`）、`expected`。

- `expected` 可含：`missingCore`、`totalCount`、`complete`、`candidates`（每个含 `partNumber`、`source`、`compatible`、`disposition`、`automaticApplication`，可选 `manufacturer`、`referenceFields`）、`absentPartNumbers`、`allDispositions`、`allAutomaticApplication`。
- 同 PN 多候选时用 `manufacturer` 区分身份；不得为省事删除重复输入。
- **显式 request 的 pool 单元**，不冒充 Engine。

### `editable/matching/engine/*.json`

`engineCases[]`：`caseId`、`source`、`note`、`consumer`（**仅 `search-semantics`**，当前唯一接线的 Engine 消费者）、`factSet`（或 `"none"`）、`input`（真实 `BusinessInput` 原样传给 `runMaterialBusiness`）、`expected`。

- 不提供未接线 consumer：写其他值会被结构校验拒绝，避免新增行全跳过仍 EXIT=0。`match-generation-coverage.private.spec.ts` 只消费 `representativePns`，不是 Engine 入口。
- `input` 只接受现有 kind：`parse`/`manual`/`form`/`text`/`smart`/`bom`。`text`/`smart` 允许空串（原样到 SUT）；Smart 自动类别时省略 `category`，固定类别时明确写入；form 以 `category`+`fields` 提交。
- 原有 `expected` 字段保持：`blocked`、`generatedPartNumbersContaining`、`generatedAllAutomaticApplication`、`decisions`、`absentPartNumbers`。
- `expected.view`（真实 `BusinessRunView`）：`request`（含 `null`）、`blocked`、`complete`、`totalCount`（含 `null`）、`availableCount`、`opaqueCount`、`evaluatedCount`、`diagnostics`（精确数组）、`inputEvidence`（子集）。`totalCount:null`（未完成/无请求）与 `0`（有效空池）、`blocked:true` 与 `request:null` 都分别断言。
- `expected.requestCoreValue`：`{value, precision}` 对 `view.request.coreValue` 调 `toBeCloseTo`（当前只覆盖固定核心数值，不新增通用表达式）。电感的浮点表示用人工近似值+精度断言，不省略核心值。
- `expected.normalizedTokens`：仅 text/smart；观测生产 `normalizeQueryTokens`，不与 Engine keyword 分支实际检索 tokens 混同。后者用 `view.inputEvidence.textTokens`（原文空白切分）单独断言。
- `expected.decisions[]`：在原有 `partNumber`/`manufacturer`/`source`/`compatible`/`disposition`/`automaticApplication`/`relevance` 之外，可断言 `category`、`requiresNativeConfirmation`、`entrySpecs`、`capabilityReasons`（顺序+子集）、`fieldSources`、`assumptions`。`fieldSources`/`assumptions` 只允许用于 `source:"rule-generated"` 的生成候选，其他来源写了会直接失败。
- `expected.order`：完整候选顺序的 selector 数组（`partNumber` 必填，可选 `manufacturer`/`source`/`category`/`identity`）。每个 selector 必须唯一命中一条 decision，数组长度必须等于完整池；不兼容首条、重复身份取首条都会被拒绝。
- `expected.ruleEvidenceContaining[]`：固定投影断言 `BusinessParseResult` 的 `status`/`complete` 与 match 的 `ruleId`/`patternIndex`/`parametersContaining`/`skuVerified`，不暴露私有中间态。
- `expected.expectedError`：与正常 `expected` 互斥；只有真实 SUT 抛出的现有错误（如 `field-invalid`、`input-limit`）才通过，loader 拒绝不能冒充业务拒绝。
- **Engine 应用输入**，与 pool request 分开；不要用单元 pool 冒充 Engine。Engine 的 `automaticApplication` 恒为 `false`；推荐/原生确认是应用层分层，不由 JSON 提权。
- Smart/text 完整 PN 的 `PN_ONLY` 在规则身份已唯一匹配时形成有界身份请求，可继续选用；歧义或拒绝结果仍阻断具体选型与 BOM 目标，不取首条冒充唯一身份，保留原始输入。案例预期按[输入与请求契约](../../../../docs/architecture.md#input-contract)维护，不能继续以 `matched` 但 `blocked=true`、`request=null` 固化旧应用局限。

## 新增示例

正常（parser-correctness，K 夹数字作小数点；新增一行无需改 TS）：

```json
{
  "slug": "rkm-9K1",
  "group": "rkm-primary",
  "input": "9K1",
  "expectation": { "kind": "PARSED_FIELDS", "expected": { "resistance": 9100 } },
  "locator": "Owner addition",
  "source": "tests/fixtures/part-number/editable/input/parser-correctness/resistor.json",
  "note": "K 作小数点",
  "tags": ["parser-correctness", "confirmed-expectation"]
}
```

脏值（GR/AG 生成，期望真实业务拒绝，不是 loader 拒绝）：

```json
{
  "caseId": "gr-ag-dirty-null-example",
  "source": "tests/fixtures/part-number/editable/generation.json",
  "note": "null 不是可编码十进制数",
  "consumer": "gr-ag-api",
  "series": "GR",
  "input": { "resistanceOhm": null },
  "expected": { "candidatesEmpty": true, "firstRejectedCode": "invalid-input" }
}
```

边界（显式 pool，缺少核心值；放在 `matching/pool/resistor.json` 数组内）：

```json
{
  "caseId": "pool-missing-core-example",
  "source": "tests/fixtures/part-number/editable/matching/pool/resistor.json",
  "note": "缺少核心值不执行规格匹配",
  "consumer": "search-semantics",
  "factSet": "searchResistor",
  "request": { "category": "resistor", "package": "0603", "textTokens": [], "capability": {} },
  "expected": { "missingCore": true, "complete": false, "totalCount": null }
}
```

Smart 自动类别（Engine，无固定 category；人工预期，不从输出回填；可归档在 `matching/engine/resistor.json`，但**不要**补 `input.category`）：

```json
{
  "caseId": "engine-smart-resistor-example",
  "source": "tests/fixtures/part-number/editable/matching/engine/resistor.json",
  "note": "Smart 自动类别；空串/无请求另行分案例",
  "consumer": "search-semantics",
  "factSet": "none",
  "input": { "kind": "smart", "text": "10kΩ 0603 ±1%" },
  "expected": {
    "normalizedTokens": ["10kΩ", "0603", "±1%"],
    "view": {
      "request": { "category": "resistor", "coreValue": 10000, "package": "0603", "capability": { "tolerance": "±1%" } },
      "blocked": false,
      "complete": true,
      "totalCount": 2,
      "availableCount": 2
    },
    "generatedPartNumbersContaining": ["GR0603F10KT5G00", "AG0603F10KT5G00"],
    "generatedAllAutomaticApplication": false
  }
}
```

固定类别理解（`options.fixedCategory`，不是新生产 kind）：

```json
{
  "caseId": "text-fixed-resistor-example",
  "source": "tests/fixtures/part-number/editable/input/text-understanding/resistor.json",
  "note": "固定类别提供上下文；缺核心值仍 blocked",
  "input": "0603 ±1%",
  "options": { "fixedCategory": "resistor" },
  "expected": {
    "understanding": {
      "intent": "DESCRIPTION_SPEC",
      "category": "resistor",
      "categoryEvidence": { "from": "fixed" },
      "request": { "package": "0603", "capability": { "tolerance": "±1%" } },
      "blocked": true
    },
    "diagnosticsContaining": [{ "kind": "MISSING_CORE_PARAMETER" }]
  }
}
```

## 执行与定位

```bash
# 受影响 spec（分片迁移/新增行）
pnpm exec vitest run tests/domain/part-number/parser-correctness.spec.ts
pnpm exec vitest run tests/domain/part-number/input/input-understanding.spec.ts
pnpm exec vitest run tests/domain/part-number/spec-form-structured-request.spec.ts
pnpm exec vitest run tests/domain/part-number/search-semantics.spec.ts tests/domain/part-number/match-recommendation.spec.ts
pnpm exec vitest run tests/part-number/audit/synthetic-audit.spec.ts tests/part-number/support/editable-fixtures.spec.ts
# 已配置 DERATE_EVIDENCE_DIR 的维护者，可另行复跑历史断言
pnpm test:private tests/part-number/match-generation-coverage.private.spec.ts tests/part-number/corpus/pn-corpus.private.spec.ts tests/part-number/pn-cases.private.spec.ts
# 首次检查工具类型前生成声明
pnpm build:tools
pnpm ts:check:tools
# 全量公开回归
pnpm test
```

新增/修改 JSON 不需要改 TS；新增文件也不需要登记。loader 会扫描固定阶段目录，因此只需保证：文件在已知阶段目录下、根为非空数组、案例字段符合本阶段 schema、身份不跨分片重复。

分层定位（两层信息）：

1. **loader 失败**：`[editable-fixtures] <实际分片路径> [<数组索引>] ...`，用于区分未知阶段文件、空分片、未知字段、重复身份、失效 factSet。
2. **业务断言失败**：`fixture=<sourceFile> | caseId=<id> | input=... | expected=... | field=... | actual=...`。`sourceFile` 是当前实际分片；案例里的 `source` 是历史来源字符串，两者可能不同，不要用 `source` 找文件。

| 层 | 入口 | 主要失败字段 |
| --- | --- | --- |
| 理解（文本） | `input-understanding.spec.ts` → 真实 `understandBusinessText` | `understanding.*`、`normalizedTokens`、`diagnostics`、request 缺失字段 |
| 表单直构 | `spec-form-structured-request.spec.ts` → 真实 `understandBusinessForm` | `source`、`request`、`requestErrors`、pool 空/缺核心 |
| Engine 应用 | `search-semantics.spec.ts` → 真实 `BusinessEngine` | `view.*`、`blocked`、`order`、decision 资格/原因、`ruleEvidence` |
| 共享 loader | `pn-corpus` / `pn-cases` / `match-recommendation` | 结构校验/计数/自动收集/分片归属 |

`runMaterialBusiness` 按公开 `availableCount` 完整分页；`availableCount=0` 时不读取 pool，`request=null`/`blocked` 时保持 `totalCount:null`、`complete:false`，不会用 `pool-not-found` 掩盖正常结果，也不 catch 后伪造成功。临时改错 expected 验证失败后，务必恢复精确原字节（不要保留“为了让测试通过”的改动）。

## 不能改的原件

- 受控归档中的历史工作簿转录与订正记录，以及私有回放使用的 manifest/hash/来源定位。公开模式不读取这些原件，使用项目独立编写的合成审计输入。
- `oracle/cctc-matrix.json` 的 84 个历史 PN 转录。
- 生产源码、配置、锁文件、正式批准数据、签名、内置 Seed、真实用户数据。
- 本目录不提供通用 path/operator DSL、动态模块加载或预期自动生成器。
