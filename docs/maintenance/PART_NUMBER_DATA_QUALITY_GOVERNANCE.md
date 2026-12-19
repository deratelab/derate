# 料号数据质量规则

本文件是[现行工程规范](../architecture.md#authority)指定的离线数据质量领域规则，约束 validator、report 与 expansion gate，不是 Agent 阶段流程。运行时匹配集合保持独立，工具不得自动修数或改变候选可见性。冻结 authority 决策与历史身份原文均在外置受控归档中只读保全（校验入口见[开发指南](../development.md#private-evidence-replay)），其旧状态不代表当前批准状态，保留边界见[历史证据](../architecture.md#historical-evidence)。

下文 authority 等级、冲突分类、准入矩阵及流程均指离线治理通道；其中 `trusted` / `admission` 不能直接解释为生产 evaluator 当前已执行这些离线检查。来源事实、批准证据与运行时来源信任必须分别说明，不能因文档整理改变任一资格。

## 1. Data Authority Rules

### 1.1 基本原则

1. **表示形式不是权威等级。** `partNumber`、`description`、结构化 `specs` 和 fixture 都只是字段声明或证据载体；只有具备可追溯来源、明确字段作用域和批准状态的声明才构成 data authority。
2. **原始事实不可被派生结果覆盖。** 归一化、料号解码和 description 解析必须保留原值、来源与规则版本；发现冲突时生成 issue，不得把任一派生值静默写回另一字段。
3. **字段级权威，不做记录级盲目优先。** 同一来源可能只对部分字段有权威。例如料号编码可证明封装/核心值，但不能证明未编码的功率、耐压、DCR、current、TCR 或 temperature。
4. **独立一致才可提升信任。** 两个值只有在来自独立声明或已批准编码规则时才能互相佐证；从 description 派生 `specs` 后再比较不算独立证据。
5. **fixture 不自动成为生产 authority。** raw fixture、raw PN 和历史断言可以作为 evidence；只有 `FROZEN_RULE / CORRECTION_RECORD / CONFIRMED_EXPECTATION / DATA_AUTHORITY` 且 provenance 完整时才能形成 verified expectation。
6. **evaluator 不仲裁数据。** 离线治理通道完成 authority 冲突、隔离与人工裁决，再将通过 admission 的记录提交后续验证；evaluator 不代替 admission。客户端按[工程规范](../architecture.md#catalog-ingestion-entries)导入 Catalog 1.0 快照，离线治理审批不参与客户端准入。

运行事实只来自已入库的 `derate.catalog/1.0` verified 记录（Rust 校验包完整性、必填参数及有效证据覆盖，SHA-256 不证明发行方身份）；RuleCore 厂家规则模块负责离线解析与有限生成，不依赖 Catalog。历史静态料号库只作测试资产或只读历史证据，不进入生产或默认治理链；内置 Seed 使用同一 Catalog 1.0 验证与存储链。旧公开同步的 local/remote 缓存、DTO 或“后端权威”注释不授予离线 source/record authority。运行时核验快照与离线 SSH 审批是不同契约；具体来源、离线与确认边界只在[工程规范](../architecture.md#catalog-context)维护。

### 1.2 Authority 层级

| 层级 | 名称 | 可承担的作用 | 不允许的作用 |
| --- | --- | --- | --- |
| A | `APPROVED_SOURCE_ASSERTION` | 已登记厂商资料、已批准 upstream/curated record 对其声明字段的原始事实；必须有 source、locator、version/hash 和字段作用域。 | 不能用一个字段的权威推定同记录所有字段权威。 |
| B | `VERIFIED_ENCODING_DERIVATION` | 在 manufacturer/series 已确认且编码规则已登记、版本化时，从 PN 确定性反推出明确编码字段。 | 不得推断编码中不存在的 capability，不得覆盖 A 层冲突。 |
| C | `EXPLICIT_DESCRIPTION_OBSERVATION` | 从原始 description 高置信解析出的显式规格，用于交叉核对和生成 conflict evidence。 | 不得作为静默修正来源；单独存在时不能自动把记录提升为 trusted。 |
| D | `PARSER_OR_SEARCH_INFERENCE` | 通用 parser、关键词、近似匹配、generated candidate 或测试 raw PN 的观察结果。 | 不得成为 data authority、correction 或 recommended 的依据。 |

A 与 B 对同一字段冲突时不自动选边，记录必须进入 quarantine。C 与 A/B 冲突时同样报告；只有原始文本本身含明确、可定位的同一字段声明才构成冲突，含糊营销词或低置信 token 只能形成 `UNSUPPORTED_FORMAT`/人工复核证据。

### 1.3 当前字段来源与权威

| 字段 | 当前载体/来源 | 原始或派生 | 冻结 authority 规则 |
| --- | --- | --- | --- |
| `partNumber` | 显式离线资料、raw fixture 的 PN 列 | 原始身份声明；规范化 PN 是派生键 | 原值必须保留。只有 provenance 完整的 A 层声明可作为离线准入身份；parser 不得“纠正”原 PN。 |
| `description` | 本地 catalog/远程 DTO/fixture 描述列 | 原始自由文本；抽取规格是派生观察 | 原文保留；解析值为 C 层，仅用于核对、搜索文本或人工证据，不覆盖 `specs`/PN。 |
| `specs` | `PartDatabaseEntry.specs` 或 upstream 结构化字段 | 若直接来自批准来源则为原始声明；由 parser 填充则为派生 | 每个字段必须能追溯到 source assertion 或显式 derivation；两者不得混装而不标注。 |
| `manufacturer` | catalog/upstream 显式值；规则注册表可由 PN 前缀识别 | 显式值为原始声明，前缀识别为派生 | 显式 A 层值为主声明；已登记 PN 规则用于交叉验证。冲突进入 `STRUCTURED_FIELD_CONFLICT`，不按名称相似度修正。 |
| `series` | catalog/upstream 显式值；PN 规则解析 | 显式值为原始声明，PN 解析为派生 | 只有已登记 manufacturer/series 编码规则可产生 B 层观察；raw PN 不得反推未经登记的系列。 |
| `package` | `specs.size`、PN 编码、description | 结构化原始声明或派生观察 | 对确认编码该字段的系列，A/B 必须一致；description 只作核对。请求 package 时缺值不能被猜测。 |
| core value | `resistance / inductance / capacitance`、PN 编码、description | 结构化原始声明或派生观察 | catalog admission 的必需业务字段；A/B/C 明确值冲突即 quarantine。不得用 description 覆盖 PN 或 `specs`。 |
| capability fields | tolerance、power、voltage、current 四维、DCR、TCR、temperature 等 | 通常为 upstream/curated 原始声明；单位归一化为派生 | 只接受字段对应的明确 A 层声明；PN 仅在编码规则明确覆盖该 capability 时提供 B 层证据。缺失不补造，evaluator 对相关请求返回 `reference / actual=unknown`。 |
| `keywords` | 本地 catalog/远程 DTO | 搜索辅助派生数据 | 不构成任何规格权威；不得参与冲突裁决或 trusted 判定。 |

### 1.4 必需字段与有限可信

- 全部 catalog 记录的身份必需字段：`partNumber`、`category`、`manufacturer`、来源 provenance。
- 候选可用的业务必需字段：该类别 core value；显式声称的 `series`、package 和介质等 hard structural 字段必须可验证且无冲突。
- capability 可缺失；缺失本身不伪造成满足，也不必使身份记录失效。对输入了该 capability 的查询，现有 evaluator 继续返回 `reference / actual=unknown`。
- 某 manufacturer/series 的 package 或其他结构字段是否为必需，由登记的 source profile/series profile 明确；未登记 profile 时不得猜测“不适用”。

## 2. Conflict Taxonomy

严重度固定为：`BLOCKER`（不得进入 trusted set）、`ERROR`（记录隔离，需修复或人工裁决）、`WARNING`（可保留但能力受限）、`INFO`（确定性报告，无自动数据动作）。`proposedAction` 只是建议，不得由 validator 自动执行。

| Code | 判定条件 | 默认严重度 | 自动性 | 默认处置 |
| --- | --- | --- | --- | --- |
| `PART_NUMBER_SPEC_CONFLICT` | 已验证 PN 编码字段与独立结构化 `specs` 同字段不一致 | `BLOCKER` | 自动检测 | quarantine；保存两侧值、规则版本与来源，人工确认。 |
| `PART_NUMBER_DESCRIPTION_CONFLICT` | 已验证 PN 编码字段与 description 中高置信显式字段不一致 | `ERROR`；若无其他 authority 则 `BLOCKER` | 自动检测，人工裁决 | 不选择 PN 或 description；保留 evidence。 |
| `DESCRIPTION_SPEC_CONFLICT` | description 高置信显式字段与独立结构化字段不一致 | `ERROR` | 自动检测，人工裁决 | quarantine 该记录，除非已批准 source profile 明确 description 非规格声明。 |
| `STRUCTURED_FIELD_CONFLICT` | 同一记录/来源对 category、manufacturer、series、package、core/capability 给出多个不可等价值，或显式身份与登记规则冲突 | `BLOCKER` | 自动检测 | quarantine；禁止 first/last-write-wins。 |
| `MISSING_REQUIRED_FIELD` | 缺身份必需字段、core value，或缺 source/series profile 规定的字段 | `BLOCKER` | 自动检测 | 拒绝 admission；不得从相邻字段猜补。 |
| `UNSUPPORTED_FORMAT` | 字段有原值但无法按已批准单位/格式确定解析 | core/hard 为 `ERROR`；可选 capability 为 `WARNING` | 自动检测、只报告 | 保留原值；相关 capability 按 unknown，不转成兼容。 |
| `DUPLICATE_CANONICAL_PART` | 规范化 PN 相同出现多条记录 | 完全等价为 `WARNING`；任一业务字段/来源状态冲突为 `BLOCKER` | 自动检测，禁止自动 merge | 输出全部 record/provenance；人工决定保留、别名或合并。 |
| `PROVENANCE_UNKNOWN` | 缺 source、locator、版本/hash、authority scope 中任一必要信息 | `BLOCKER`（新 admission）；存量 report-only 阶段仍只报告 | 自动检测 | 补 provenance 或人工登记 authority；不得仅因位于历史静态库/fixture 就视为可信。 |
| `SOURCE_RECORD_CONFLICT` | 两个已登记来源对同一 canonical PN/字段声明不同值 | `BLOCKER` | 自动检测，人工裁决 | 不按导入顺序或更新时间自动选边；要求 authority owner 决定。 |

### 2.1 已知 evidence 分类

| Evidence | 观察 | 正式分类 | 本轮动作 |
| --- | --- | --- | --- |
| `GR0201F16KTBG00` vs `16K9 OHM` | PN 冻结解码为 16kΩ；description 明示 16.9kΩ | `PART_NUMBER_DESCRIPTION_CONFLICT / UNRESOLVED` | 保留 raw fixture 与 locator；报告并等待数据 owner 确认，不改 PN/description。 |
| `GR0201F73KTBG00` vs `3K24` | PN 冻结解码为 73kΩ；description 与内嵌厂商料号均声明 3.24kΩ | `PART_NUMBER_DESCRIPTION_CONFLICT / UNRESOLVED` | 保留全部相互印证的 description evidence；仍不得自行认定 PN 应改为何值。 |

这两条只证明存在冲突，不证明 PN 列或 description 列哪一侧普遍更权威，也不得作为 parser 特判。

## 3. Decision Matrix（离线准入结论及其下游要求）

| 场景 | 自动结论 | trusted admission | 是否人工确认 | evaluator 行为 |
| --- | --- | --- | --- | --- |
| provenance 完整，A/B 对必需字段一致，无 blocker/error | `VALIDATED` | 允许 | 否 | 可作为 library candidate。 |
| 仅缺可选 capability | `VALIDATED_WITH_LIMITATION` | 允许 | 否 | 用户请求该字段时为 `reference / unknown`。 |
| 可选 capability 格式不支持 | `VALIDATED_WITH_LIMITATION + UNSUPPORTED_FORMAT` | 身份可保留 | 仅要提升该 capability 时需要 | 该 capability 不得证明 compatible。 |
| PN 与 specs/description 明确冲突 | `QUARANTINED` | 禁止 | 是 | 不得进入 evaluator 的 trusted entries。 |
| description 与 specs 明确冲突 | `QUARANTINED` | 禁止 | 是 | evaluator 不得自行选择一侧。 |
| 缺 core/身份必需字段 | `REJECTED` | 禁止 | 补齐来源后重新验证 | 不进入 evaluator。 |
| provenance unknown | `UNVERIFIED` | 不授予来源或字段 authority | 是 | 不装配为可信事实，包摘要不能补足来源证明。 |
| canonical PN 完全等价重复 | `DUPLICATE_REVIEW` | 不新增第二条 | 是 | validator 不自动 merge；现有去重不能代替数据治理。 |
| canonical PN 重复且字段冲突 | `QUARANTINED` | 禁止全部冲突记录 | 是 | 不得用数组顺序决定。 |
| raw fixture 只有 PN/description，无独立 authority | `EVIDENCE_ONLY / UNRESOLVED` | 禁止据此升级生产 catalog | 是 | 只进入 report/corpus evidence。 |
| admission 携带旧纠正元数据或原值与来源声明不符 | 拒绝准入 | 禁止 | 是 | 不维护历史纠正事件链；变更值须作为新来源内容重新证明资格。 |

## 4. Validation / Governance Flow

以下是离线来源经治理后提交候选验证的流程，不是当前所有生产入口的调用图，也不将离线 gate 自动接入运行时：

```text
immutable source record
  -> source adapter（保留 raw + provenance）
  -> schema / required-field validation
  -> normalization（仅生成 normalized observation，不写回 raw）
  -> independent observations
       ├─ approved structured assertion
       ├─ verified PN decoder
       └─ high-confidence description reader
  -> field-by-field conflict detection
  -> duplicate canonical-PN detection
  -> issue + severity + trust status
  -> deterministic validation report
  -> 来源缺口报告 / 重新提供合格来源（如需要）
  -> full revalidation
  -> admitted trusted catalog snapshot
  -> candidate evaluator
```

### 4.1 Governance 输出契约

Validation report 至少包含：

- `schemaVersion`、validator/rule version、catalog/source version、输入内容 fingerprint；
- 稳定 `recordId`/canonical PN、category、最终 `trustStatus`；
- 按 code/severity/source/category/status 的确定性汇总；
- 每条 issue 的 field、raw assertion、normalized observation、来源层级、provenance、检测规则；
- `proposedAction`（如 `QUARANTINE / REQUEST_SOURCE_CONFIRMATION / ADD_PROVENANCE / NORMALIZE_FORMAT / REVIEW_DUPLICATE / NO_ACTION`）；
- `requiresHumanDecision` 与来源或准入拒绝原因引用；
- report fingerprint。时间戳不得参与确定性 fingerprint。

Conflict evidence 必须保存所有冲突方，不得只保存“赢家”：`field + rawValue + normalizedValue + assertionKind + sourceId + locator + sourceVersion/hash + parser/decoder ruleVersion`。

### 4.2 Provenance 保留

- raw fixture 继续只读并保留 manifest hash、文件、行/rownum 和原始字段。
- 申请离线 admission 的记录至少保留 `sourceId`、`sourceKind`、显式 profileId、locator、source version/hash、authority scope、导入/批准记录；被比较字段必须能反查原始值或不可变 source snapshot。测试数据或已退出的历史记录不因此获得补录或发布资格。
- parser/normalizer 产生的值必须记录 derivation rule/version，不能伪装成 upstream 原始 `specs`。
- 已退役的公开同步缓存信封中，`source=local/remote` 与 `dataVersion` 仅表示当时的同步渠道和本地版本，**不足以构成记录级 provenance**。

### 4.3 Fixture 与生产 catalog

- 两者使用同一组字段归一化、冲突 code、严重度和报告结构，避免测试与生产规则漂移。
- source adapter 和准入结果不同：fixture 可保持 `EVIDENCE_ONLY/UNRESOLVED`；只有通过本通道 admission 的记录才能宣称获离线准入。运行时 library 来源及推荐资格另由工程规范定义，不能与离线 trust status 互换。
- raw fixture 不因通过 parser 测试而升级为生产数据；生产 catalog 也不能因当前搜索可用而反向成为测试 oracle。

### 4.4 Catalog expansion 前置 gates

每批通过本离线工具进行品牌/系列 catalog expansion 前必须满足：

1. source/series profile 已批准，明确 manufacturer、series、字段作用域、权威来源、版本和维护 owner；
2. 新增记录 provenance 覆盖率 100%，`PROVENANCE_UNKNOWN = 0`；
3. identity/core/hard structural 的 `BLOCKER = 0`、`ERROR = 0`；
4. conflicting `DUPLICATE_CANONICAL_PART = 0`；等价重复已有人工作出处置记录；
5. optional capability 缺失/unsupported 已计数并明确只会产生 reference/unknown，不存在补造数据；
6. validation report 与输入 fingerprint 可重复，人工 resolution 可追溯；
7. representative parse/match/capability 回归通过，但回归结果不得替代 source authority。

## 5. 外部数据与运行时接入

现行 [Catalog 1.0 快照](../architecture.md#catalog-ingestion-entries)只读消费已入库的核验记录。将其他数据源接入候选、扩展字段 authority 或事实更正能力，或向共享数据库写回时，须明确相应 API 契约、来源边界与恢复方式。缓存渠道标识不能代替来源批准，也不得将离线签名审批条件无意施加到现有快照协议上。

当前工具只生成报告与提案；把 quarantine / admission 接入运行时、改变字段 authority 或冲突严重度，需单独确定兼容性影响，不能作为数据维护的附带修改。
