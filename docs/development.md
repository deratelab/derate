# 开发指南

本指南帮助贡献者快速定位代码、选择合适的验证命令，并了解本地器件库、多语言和专项工具的开发方式。环境安装与完整命令清单见 [README](../README.md)，架构与领域边界见 [工程架构](architecture.md)，协作与设计原则见 [AGENTS.md](../AGENTS.md)。

## 快速定位：按任务找代码与测试

| 修改目标 | 主要代码入口 | 常用验证入口 |
| --- | --- | --- |
| 导航、窗口壳与全局快捷键 | [registry.ts](../src/app/router/registry.ts)、[router](../src/app/router/index.ts)、[shell](../src/app/shell/) | [tests/components/app](../tests/components/app/)、`pnpm verify e2e --suite workbench` |
| 电路计算器（公式与页面） | 纯公式 [domain/electrical](../src/domain/electrical/)；页面 [features/calculator](../src/features/calculator/) | `pnpm test:unit`、[tests/components/calculator](../tests/components/) |
| 料号规则与厂家编码 | 规则与品类语义 [domain/part-number](../src/domain/part-number/)；输入编排与投影 [features/materials/part-number](../src/features/materials/part-number/) | `tests/domain/part-number/`、`tests/part-number/` |
| 选型工作台、Worker 与 BOM | [PartSelectionTool.vue](../src/views/tools/part-number/PartSelectionTool.vue)、[application-service.ts](../src/features/materials/application-service.ts)、[engine.ts](../src/features/materials/engine.ts)、[files/](../src/features/materials/files/) | `tests/features/materials/`、`pnpm verify e2e --suite routing,workbench` |
| 设置、偏好与工作台外观 | [features/settings](../src/features/settings/)、[styles/workbench.scss](../src/styles/workbench.scss) | `tests/components/settings/`、`pnpm lint:style` |
| Catalog 1.0 格式与本地库 | 无头格式 [catalog_format](../src-tauri/src/catalog_format/)；桌面存储与 IPC [desktop/catalog](../src-tauri/src/desktop/catalog/)；前端 [catalog/](../src/features/catalog/)、[catalog-records/](../src/features/catalog-records/) | `cargo test --locked --manifest-path src-tauri/Cargo.toml`、`tests/features/catalog/`、`pnpm verify e2e --suite catalog` |
| 串口、诊断与原生命令 | [desktop/commands](../src-tauri/src/desktop/commands/)、[capabilities](../src-tauri/capabilities/default.json) | 对应 `cargo test` 及真实桌面手测 |
| 构建、CLI 与开发工具 | [build/](../build/)、[tools/](../tools/) | `pnpm ts:check:tools`、`node --test build/release-config.test.cjs`、`node --test tools/architecture/check-boundaries.test.cjs` |

<a id="change-impact-checks"></a>

## 修改检查与验证策略

按实际改动范围选择最小充分的验证组合，无需每次小改动都跑完整 CI：

1. **定向单测优先**：开发时先跑 `pnpm exec vitest run <spec>` 或对应层命令（`pnpm test:unit` / `test:ui` / `test:integration`）；改完模块依赖后跑 `node tools/architecture/check-boundaries.cjs`。
2. **区分浏览器与原生边界**：Playwright 浏览器验证（`pnpm verify e2e --suite routing,workbench,catalog`，详细参数见 [开发验证 CLI](../tools/developer-cli/README.md)）只覆盖 Web 层；涉及文件对话框、SQLite 持久化、串口或权限边界时，需直接运行 Rust 测试或原生桌面验证。
3. **跨层核对消费者**：修改导出、IPC 或数据结构时，同步检查前端适配层、Rust 命令注册、Worker 消息及 CLI/MCP 消费者。
4. **保持测试有意义**：公开测试命令不收集 `*.private.spec.ts`；清理旧实现时可同步移除过时的内部镜像测试，保留独立行为断言与有效反例。

<a id="catalog-maintenance"></a>

## 本地器件库（Catalog）维护

桌面端在 **设置 → 本地器件库**（`/tools/settings?section=catalog-maintenance`）管理本地 Catalog：

- 仅支持导入 [Catalog 1.0](catalog-package.md) ZIP 包；预览、确认、调序、启停、卸载、历史清理与恢复内置 Seed 均由主窗口原生 IPC 执行。
- 有效快照同时受 20,000 个胜出键（含墓碑）和 16 MiB 原生 UTF-8 投影行总量限制；单包、分页与详情租约各自保留独立预算。预览及提交均按变更后的实际优先级胜出记录验收，而非简单加减包内行数。
- 若既有挂载已超出有效快照限制，管理面仍可查看来源并显示「已挂载但读取受限」。停用或卸载须使行数与字节的超额均不增加，且仍超限时至少一项下降；可将多个来源选中后一次停用，按最终快照原子校验。达标后可恢复读取。失败不推进代次、不改挂载或授权。正常导入、启用及换版不使用临时超限豁免。
- 内置参考 Seed 仅作离线示例，不参与自动推荐；恢复内置 Seed 不影响其他外部挂载与授权。
- 若存在旧版遗留库（`catalog-v2/` 或 `catalog-exchange.sqlite3`），应用不会自动迁移或改写原文件，按 [恢复说明](catalog-package.md#retired-archive-formats-and-database-recovery) 备份处理。

## 浏览器端到端验证

默认执行 `pnpm exec playwright test`，也可按 `--project routing|workbench|catalog|locales|managed-mcp|material-diagnostics` 选取。旧的 `pnpm verify e2e --suite ...` 仍支持单个或逗号分隔 project，标准 JSON receipt 与场景 receipt 共同留档。容量验证仍是显式手动命令。

## 多语言（i18n）开发

工作台默认 `zh-CN`，支持在设置页切换 `en-US`：

- 固定文案统一写入 `locales/zh-CN.json` 与 `locales/en-US.json`，归入对应命名空间并使用稳定语义 key（避免修改措辞时重命名 key）。
- 组件内通过响应式 `t(key)` 读取文案；带插值参数的文案需在双语文件保持相同占位符，并在 [useLocale.ts](../src/composables/useLocale.ts) 的 `LocaleMessageValues` 声明参数类型。
- 静态一致性与隔离页面检查：

```sh
node --test tools/locales/check-locales.test.cjs
node tools/locales/check-locales.cjs
pnpm exec playwright test --project locales
```

## 本地 MCP 开发与验证

Derate 提供独立的本地 Stdio MCP 服务（详见 [tools/mcp-server/README.md](../tools/mcp-server/README.md)），支持电路计算、料号解析、只读库查询与 BOM 预检，默认不自动连接本地器件库。

- 协议与工具集成测试：`pnpm test:integration`
- 独立 MCP bundle 与只读 Rust 读取器联调（公共 CI 单独执行）：

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --test catalog_readonly_cli -- --ignored --exact standalone_mcp_reads_effective_catalog_without_mutation
```

<a id="windows-managed-stdio-isolation"></a>

### Windows 受管 MCP 桌面联调

- 桌面构建（`pnpm tauri build`）与 Windows 桌面开发（`pnpm tauri dev`）统一经 [build/release.cjs](../build/release.cjs) 生成 `mcp/derate-mcp.cjs` 与 `mcp/manifest.json` 并绑定物料指纹；不要直接用 `pnpm exec tauri build` 跳过打包脚本。
- 桌面端在 **设置 → MCP 服务** 手动选择并校验本机 Node（`>= 20.0.0`）后启用，仅提供 JSON/TOML 配置预览与复制，不修改外部客户端配置，也不随启动自动探测或下载 Node。
- 常用回归命令：

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib desktop::managed_mcp
pnpm exec vitest run tests/components/settings/ManagedMcpSettings.spec.ts
pnpm exec playwright test --project managed-mcp
```

<a id="windows-managed-catalog-isolation"></a>

### 实验性受管 Catalog 隔离测试（Windows）

生产态下受管 MCP 的本地器件库实时共享默认关闭，仅 Windows 桌面显式启用。宿主独占 profile 锁及写连接，四个短只读 WAL 事务与信号撤销的生产实现可在 Linux 合成库上直接验证；认证管道、进程/Job、同步及 overlapped stdout、旧锁兼容与真实受管端到端则属于 Windows 原生专项。所有测试只用可丢弃临时合成 profile，不适用于真实用户库：

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --test catalog_closed_wal_cli
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::host::lifecycle_tests
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::catalog_active_pool::tests
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::catalog_managed_tests -- --include-ignored
pnpm exec vitest run tests/developer-cli/managed-transport.spec.ts
```

## 离线数据维护、容量基线与私有回放

### 离线料号数据维护

- 离线来源准备与提案脚本位于 `tools/part-number-series-import/`（操作说明见 [workflow/README.md](../tools/part-number-series-import/workflow/README.md)，离线数据规范见 [数据质量规则](maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md)），不进入主应用运行时。

### 手动工作台容量验证

[verify-browser-workbench-capacity.cjs](../tools/part-number-routing/verify-browser-workbench-capacity.cjs) 用于本机测量大容量 BOM 与候选池表现，不纳入日常 CI（回执文件请写到工作树外，勿提交 Git）：

```sh
DERATE_CAPACITY_RECEIPT=/tmp/derate-capacity.json node tools/part-number-routing/verify-browser-workbench-capacity.cjs
```

可选环境变量：`DERATE_CAPACITY_PORT`（自定义端口，默认 `52337`）、`DERATE_CAPACITY_PROFILE=1`（分档测量 1 / 1,000 / 5,000 行合成 BOM）。Rust 侧容量基准可用：

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib isolated_catalog_capacity_baseline -- --ignored --nocapture
```

<a id="private-evidence-replay"></a>

### 私有来源回放

公开测试和构建不需要外置目录。复现公开环境时先执行 `unset DERATE_EVIDENCE_DIR`，再按 [README](../README.md#verify-and-build) 执行验证。只有 `--mode private-evidence` 会在 Vitest 配置中加载并验证私有清单。

获授权的维护者可将外置受控原件目录（须位于工作树之外、非符号链接）通过 `DERATE_EVIDENCE_DIR` 传入并运行私有回放：

```sh
export DERATE_EVIDENCE_DIR=/absolute/path/to/controlled-evidence
pnpm test:private
```

私有入口会校验外置原件清单与哈希，不回退到公开夹具；请确保私有文件、绝对路径与凭据始终留在公开仓之外。
