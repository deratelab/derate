# Series Import 维护入口

本文件说明离线 workflow 操作；工程与运行时数据边界见[现行工程规范](../../../docs/architecture.md#catalog-context)，来源和 admission 规则见[数据质量规则](../../../docs/maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md)。不由工具指南定义第二套生产架构。

在本仓库根目录执行：

```sh
pnpm series-import workflow --input <recipe.json> --base <stable-commit> --scope <changed-directory> --out <output-directory>
```

`--base` 必须是包含当前 workflow 实现的可解析 Git commit；`--scope` 覆盖真实变更，不能缩小范围隐藏消费依赖。新仓库尚无首次提交时不具备该 Git 基线条件。缺基线、未知系列或必要 oracle 失败时不会返回 PASS。

## 输入与来源边界

recipe 引用 manifest 或 `scientic-all-series` batch、系列配置 / registry、独立 oracle，以及可选 supplements。公开的最小系列配置样例见 [config-registry](../../../tests/fixtures/part-number/series-import/config-registry/)，真实来源与 workflow 回放夹具统一镜像在外部受控目录 `DERATE_EVIDENCE_DIR` 下，输入类型以 [types.ts](../types.ts) 和 [recipe.ts](recipe.ts) 为准。

`runtimeBinding.adapterPath` 和 `parserBinding.adapterPath` 使用当前仓库根目录的相对路径，例如 `src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts`。回放旧配置时先校验归档原件，再在临时工作副本中指定当前实现路径，保留原件不变。

普通 PN 增量修改 manifest 与独立 oracle；既有字段语义内的新系列增加 `.series-config.json`。新增 reader、单位语义或公共契约属于实现变更，不能只靠配置声明获得支持。

来源快照需有可复核路径、hash、版本与定位；逐字段保留原文、单位、提取方式和来源。PDF 文本、页级确认及未核对 OCR 必须区分。命名规则证明如何解读字段，完整 PN 实例证明有限 SKU 集合，两者独立核对：不以 parser / generator 输出回填 expected，不通过码表笛卡尔组合或展开模板创造 confirmed PN。

Max. / Typ.、测试条件及未知字段保留来源语义；只有满足目标字段语义的事实才能映射到 catalog。来源中未出现不等于停产，也不能用于自动删除旧 SKU。

## 产物与执行边界

输出包含原生 source / manifest、corpus、proposal 和 `workflow-report.json`。语义绑定覆盖来源输入、recipe、配置、oracle、实现、catalog、proposal 与 evaluator；batch 无系列配置时明确为 `NOT_APPLICABLE`。独立 corpus 核对手册候选与已有直接来源证据，缺字段与不同单位不视为一致。

`applied:false` 恒真：只生成确定性差分提案并通过既有 evaluator 做内存验证，不写 catalog、扩展 parser membership 或授予推荐资格。差分区分 `ADD / UNCHANGED / CONFLICT / DEFERRED`；source-only、UNKNOWN 与字段阻断保持原状。confirmed 集为空时不产生新增条目，共享来源 hash 失配会阻断依赖该来源的输出。

## 验证与兼容入口

Level 1 覆盖受影响 PN，Level 2 增加配置及共享链路验证；Level 3 表示超出数据 / 配置维护范围，需要验证对应实现变更。单次 report 不代表已执行双次回放；稳定产物须另行比较。隔离 Git 案例、依赖 fingerprint 与拒绝例见：

```sh
pnpm exec vitest run tests/part-number/series-import/series-import-workflow-contract.spec.ts tests/part-number/series-import/series-import-fingerprint.spec.ts tests/part-number/series-import/synthetic-evidence.spec.ts
```

读取真实原厂文件的 Git 回放、验证与依赖测试必须显式设置 `DERATE_EVIDENCE_DIR` 并运行 `pnpm test:private`。归档布局和缺失／失配语义见[私有来源回放](../../../docs/development.md#private-evidence-replay)。

原有入口保持兼容，可独立执行 manifest 准备：

```sh
pnpm series-import prepare --manifest <path> --out <directory>
```

其输出为 `normalized-manifest.json`、`import-report.json`，已登记 adapter 的系列另有 `catalog-proposal.json`；`source-batch`、`catalog-batch` 继续保留。旧 report 的 `catalogProposal` 字段与独立 proposal 文件分别承担各自契约，不能混作自动落库结果。

来源获取、转录、人工确认、未知 grammar 与生产落库不属于这些命令的自动授权范围。
