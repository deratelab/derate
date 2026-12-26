# 开发指南

按修改目标定位实现与相关测试；本文件只维护开发入口，不另定义领域或测试规则。环境、启动、测试及构建命令见 [README](../README.md)，现行工程规范与权威边界见 [architecture.md](architecture.md#authority)，协作规则见 [AGENTS.md](../AGENTS.md)。

当前工作内容、普通导航和独立设置的边界见[分层与职责](architecture.md#engineering-boundaries)，运行冻结与更新见[快照生命周期](architecture.md#catalog-context)。

## 日常修改入口

| 修改目标 | 实现入口 | 相关验证入口 |
| --- | --- | --- |
| 工具页面与导航 | [toolRegistry](../src/app/router/registry.ts)、[路由装配](../src/app/router/index.ts)、[工具页面](../src/views/tools/)、[工具类型](../src/types/tool.ts) | [组件测试](../tests/components/)、浏览器路由验证 |
| 料号解析与厂家规则 | [规则领域](../src/domain/part-number/rule-core/)、[装配入口](../src/domain/part-number/rule-core/)、[编码定义](../src/domain/part-number/rules/)；共享输入/品类语义位于 `src/features/materials/part-number/` | [规则测试](../tests/domain/part-number/rule-core/)、[品类测试](../tests/domain/part-number/categories/)、[厂家与目录测试](../tests/part-number/manufacturers/)、[系列导入测试](../tests/part-number/series-import/)、[审计测试](../tests/part-number/audit/)、[语料测试](../tests/part-number/corpus/)、[独立料号 corpus](../tests/part-number/) |
| 搜索、规格与 BOM 判定 | [工作台](../src/views/tools/part-number/PartSelectionTool.vue)、[应用服务](../src/features/materials/application-service.ts)、[编排](../src/features/materials/material-application.ts)、[业务 Worker](../src/features/materials/worker.ts)、[统一判定](../src/features/materials/part-number/candidate-evaluation.ts) | tests/features/materials、[输入语义测试](../tests/domain/part-number/input/)、[匹配测试](../tests/domain/part-number/matching/)、candidate-evaluation 和生命周期测试及最小原生冒烟 |
| 当前内存会话与独立偏好 | [WorkbenchSession](../src/features/materials/workbench-session.ts)、[desktopSettings](../src/features/settings/desktopSettings.ts) | 会话/导航/清空并发与独立设置；Catalog 核验选用与运行绑定/冲突门禁；重启恢复和旧工作区兼容专属测试退出 |
| 选型导入与导出 | [受限文件链](../src/features/materials/files/)、[原生桥接](../src/infrastructure/material-files/native.ts)、[输出投影](../src/features/materials/selection-output.ts) | 文件预算、格式/公式反例、原生 picker/save dialog；旧 helper 不作正式导入入口 |
| Catalog 导入、存储与 IPC | [格式库](../src-tauri/src/catalog_format/)、[桌面 Catalog](../src-tauri/src/desktop/catalog/)、[宿主](../src-tauri/src/desktop/catalog/host.rs)、[前端 wire 类型](../src/features/catalog-records/local-catalog.ts)、[现行契约](architecture.md#catalog-ingestion-entries) | Rust [本地库测试](../src-tauri/src/desktop/catalog/catalog_local_tests.rs)与[七品类合成样本](../tests/features/catalog/native-fixture.ts)；前端 tests/features/catalog 覆盖分页/CAS；浏览器不代表原生联调 |
| Catalog 维护与详情 | [Catalog owner](../src/features/catalog/application.ts)、[本地器件库设置](../src/features/settings/CatalogMaintenance.vue)、[七品类详情](../src/views/tools/part-number/panels/CatalogRecordDetails.vue) | [维护操作](#catalog-maintenance)；组件、生命周期与浏览器 workbench 验证 |
| 串口、诊断等原生能力 | [Rust commands](../src-tauri/src/desktop/commands/)、[权限配置](../src-tauri/capabilities/default.json)及调用端 | Rust 测试与对应原生功能验证 |

候选分组、字段关系与默认勾选的唯一契约见[架构展示规范](architecture.md#candidate-display-contract)；当前实现入口为 [candidate-display](../src/features/materials/candidate-display.ts)、[展示适配](../src/views/tools/part-number/panels/businessCandidateDisplay.ts)及上表工作台，页面不另定主／次组规则。

新增工具时从 `toolRegistry` 和相邻工具实现入手；字段、品类与数据来源扩展遵循[扩展约束](architecture.md#extension-contract)，先定位解析、投影、品类判定或页面适配所在层，再选择相应实现与独立测试。

<a id="catalog-maintenance"></a>

## 本地器件库管理

打开「设置 → 本地器件库」，也可用 Ctrl+K 或 /tools/settings?section=catalog-maintenance。普通桌面与隔离验证版默认接受 [Derate Catalog Package 1.0](catalog-package.md)。仅 main 窗口可原生选包、预览与确认。面板显示来源、版本、SHA-256、顺序、屏蔽与授权用途；旧版回退须明确确认，不清历史，旧运行保留原快照。恢复内置 Seed 不替换其他挂载。当前拒绝旧 ZIP；历史归档迁移见 [停用格式和恢复](catalog-package.md#retired-archive-formats-and-database-recovery)。

普通界面已取消底部常驻状态栏，仅在「设置 → 诊断信息」展示 `元器件库 V0.0.1 · 11 条已核验` 这类中性摘要，零条已核验时显示 `离线规则可用`。设置保存与维护成功提示可关闭并在 3.5 秒后消失，维护面板卸载时关闭提示；持久化失败保留真实错误及重试入口。实现入口见上表，信任和 CAS 规则只在架构文档维护。

## 料号数据维护

本地厂家规则与 Catalog 1.0 解耦；桌面只匹配已入库 verified 且已授权来源，草稿不参与，摘要不代表签名。离线来源准备、差分提案和审计仍有工具消费者，其职责与用途边界见[架构规范](architecture.md#offline-tool-boundary)，不能当作第二生产事实权威。离线入口为 [系列导入维护指南](../tools/part-number-series-import/workflow/README.md)和[数据质量规则](maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md)。按具体任务查阅相关规范及来源证据，不将历史阶段结论作为当前验证结果。

新增来源或规则时，先确认资料支持的字段与完整 PN 范围，再补对应 fixture / corpus；已有来源原文、哈希和签名绑定不可当作普通说明文字随意更新。提交范围应包含实现实际消费的必要资料，排除本地运行产物。

<a id="change-impact-checks"></a>

## 修改影响定位与检查方法

职责与退役边界遵循[历史证据边界](architecture.md#historical-evidence)，持续验收见[维护验收](architecture.md#test-maintenance)。以下按受影响范围使用，不要求每次修改重跑全仓检查。

1. 从正式入口追踪调用与导出，结合 `rg`、TypeScript AST、route/template/自动导入、计算型 CLI/HTML 入口及 Worker 消息核对消费者；Rust 同时查看 handler、State、模块闭包和 IPC 权限。type-only 依赖、公开导出、manifest/签名引用单独核对，单次静态搜索无命中不能证明不可达。
2. 改动注册、网络或持久化链时，检查实际 handler/Provider/Store 创建点、请求地址和默认 fallback，确认生产、测试与工具装配均使用当前入口。旧工作区恢复、Catalog 1.0 数据包校验、证据读取和现有文件导入按各自用途区分，不能合并判断。
3. 先区分旧测试中的实现形状、已替代政策、有效业务反例、独立 oracle 与原始 fixture，再调整装配。保留有效案例和独立字面 expected，检查冷启动、CLI 与浏览器 harness 是否仍调用退役 facade。
4. 按风险选择领域、组件、工具或原生检查；涉及依赖、插件或入口调整时，核对应用/工具类型检查、lock/allowlist、正式/隔离构建及 Rust 入口。浏览器和原生证据分别记录，不以 mock 代替实际环境；文档修改仅核对内容、链接/锚点、源码定位与 diff。
5. 最终检查变更是否只涉及授权范围、当前入口是否可追溯到唯一职责，以及规则引用是否同步实际消费者。复用仍有效的执行证据；缺失历史对象、未执行平台和待 Owner 验收分别记录，不重绑证据或提升状态。

## 验证入口的适用范围

测试职责、共享装配、fixture 生命周期、独立 oracle、类型与结果规则统一见[测试规范](architecture.md#testing-contract)；整理和扩展按[维护验收](architecture.md#test-maintenance)核对。公开测试入口 `test` 及互斥执行层 `test:unit`、`test:ui`、`test:integration` 都不收集私有回放用例，即使设置了证据目录也不自动选入。

根据改动选择对应测试；真实浏览器 `routing` 集中承接三品类输入与结构化文件链，`workbench` 承接导航与会话，`catalog` 承接本地器件库维护页交互。浏览器验证 CLI 的参数和证据位置见 [开发验证 CLI](../tools/developer-cli/README.md)。涉及串口、文件权限、安装身份或在线更新时，还需验证对应原生路径。签名打包与更新验证见 [发布与在线更新](发布与在线更新.md)。

### 手动工作台容量验证

[工作台容量脚本](../tools/part-number-routing/verify-browser-workbench-capacity.cjs)是独立的本机专项验证，不纳入日常 CI。安装项目依赖和 Chromium（`pnpm exec playwright install chromium`），在仓库根目录运行。回执含机器性能信息，应使用工作树外的回执文件，不提交到 Git。端口可选，默认 `52337`；脚本启动独立回环服务，不复用已有服务。

POSIX：

```sh
DERATE_CAPACITY_RECEIPT=/absolute/path/to/capacity.json node tools/part-number-routing/verify-browser-workbench-capacity.cjs
```

PowerShell：

```powershell
$env:DERATE_CAPACITY_RECEIPT = Join-Path $env:TEMP 'derate-capacity.json'
node tools/part-number-routing/verify-browser-workbench-capacity.cjs
```

需要换端口时设置 `DERATE_CAPACITY_PORT`。使用独立工作区，避免同一 Node/Vite 构建缓存并行运行。

设置 `DERATE_CAPACITY_PROFILE=1` 可单独测量单行、1,000 行和 5,000 行合成 BOM，批量分别使用重复和唯一输入。每次使用新的回执路径。脚本统计从提交到批处理结束的 Worker 请求和回复，按完整消息的 UTF-8 JSON 字节数估算，排除清空操作。计时包含采样开销。清空后另用同一组请求在页面内重放引擎，核对逐行候选数和完成、阻断状态，记录全池、仅剩一个句柄及全部释放时的记账量。重放耗时受页面定时器影响，不与 Worker 耗时直接比较。池记账不能代表进程内存。比较前先核对输入指纹、受阻行、空结果、浏览器及预热条件。

<a id="private-evidence-replay"></a>

### 私有来源回放

只有已获授权的维护者才应设置 `DERATE_EVIDENCE_DIR`。它必须是与工作树互不包含的本地绝对目录，不使用网络共享或符号链接。按旧仓库相对路径镜像摆放原件、指定 JSONL、历史夹具与历史治理原件，例如归档目录之下仍保留 `docs/maintenance/evidence/part-number/…` 层级；不把文件、绝对路径、发布凭据或归档报告加入公开仓。运行：

```powershell
$env:DERATE_EVIDENCE_DIR = 'X:\path\to\controlled-evidence'
pnpm test:private
```

在 POSIX shell 用 `export DERATE_EVIDENCE_DIR=/absolute/path/to/controlled-evidence`。私有入口主动校验原件清单、回放配置/对账清单与冻结 SHA-256；缺失、链接或字节漂移均报错，不回退到公开夹具。同时按固定哈希核对外置治理索引、11 个原始工件和两份冻结决议。公开工作簿审计、BOM 与测试参考库使用独立构造的合成夹具；私有模式复核历史语料行数、原字节与原断言。合成夹具只证明公共解析与裁决契约，不提升为原件或签发依据。

历史说明、签名与原始哈希不重写。旧 Python 来源准备脚本若要求原路径布局，应仅在具授权的隔离工作副本内按历史相对位置布置原件和转录，不在公开工作树还原，也不把历史过程脚本视为当前测试入口。


## 本地只读 MCP 开发与验证

正式构建与 Windows 桌面开发由固定 [release wrapper](../build/release.cjs) 生成两份本地忽略物料：独立 `derate-mcp.cjs` 及确定性 manifest（脚本相对路径、字节数、SHA-256、应用版本）。构建审计要求脚本只由仓内源码与明确的 Node 内建模块组成，不嵌入 npm 运行时依赖。桌面构建绑定原生物料指纹。验证宿主和裸 Cargo 不携带该指纹。运行 `node --test build/release-config.test.cjs` 复核固定映射与确定性，同一版本应对照实际 NSIS 文件表和摘要。当前物料装配不启用受管服务，也不需要桌面启动时安装或探测 Node。

可从当前检出构建[独立 Stdio 服务](../tools/mcp-server/README.md)，用于电路计算、料号解析、器件库查询和 BOM 预检。默认不连接器件库。即使服务只在本地运行，客户端也可能把结果发送到模型提供方。请先用合成数据验证。

运行 `pnpm test:integration` 检查双版本协议与工具行为。安装锁定的前端依赖后，用下列命令单独验证独立 bundle 与真实 Rust 读取器。该测试自建隔离库，检查含空格路径、缺失二进制、同名 PATH 程序、胜出记录及原库文件指纹。普通 Cargo 测试跳过此跨语言用例，公共 CI 另行执行。

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --test catalog_readonly_cli -- --ignored --exact standalone_mcp_reads_effective_catalog_without_mutation
```

### Windows managed stdio isolation

Use `pnpm tauri build` for the Windows installer or add `--no-bundle` for
a local build. These scripts run the project release wrapper. Direct CLI
invocations such as `pnpm exec tauri build` skip MCP packaging. When running
from Cargo's debug or release directory, keep the two executables, their
matching outputs in `deps/` and the `mcp/` resources together. Only the two
fixed Cargo executable pairs may share a file identity. Node and the MCP
resources still require single links.

Use `pnpm tauri dev` on Windows to build the local stdio launcher,
prepare the script and manifest, and start the desktop. Restart this command
after editing the MCP bundle or launcher. The development authority directory
is keyed by installation identity. A changed launcher or manifest requires
a fresh selection and manual enable. Release state stays separate.

Open **Settings → MCP Service**. Find or browse for node.exe and confirm a
trusted candidate. After the handshake, switch on the service, choose JSON
or TOML and copy the configuration. The desktop never edits client settings.
No Catalog access is available. Browser-only development has no native IPC.
Bare Cargo builds without materials allow path preview only.

The Windows isolation tests use private, disposable fixtures, protected
monotonic authority/session state, and actual Job-owned children. The Node
self-check runs a user-selected local Windows x64 node.exe. Detection checks
local drive paths and executable headers without running candidates. It
examines up to four standard locations and 64 PATH entries, returns at most
eight candidates and has an eight-second deadline. Selection checks the real
version (`>= 20.0.0`) and MCP/Worker handshake within a ten-second budget.
Users must choose a trusted executable. Publisher certification and ancestor
ACLs are not required.
There is no startup probing, shell execution, or automatic installation.
Unsupported stdout pipe types fail closed. Native delivery and drain exercise
the real nonblocking pipe and revoke old sessions without killing an external
client. Run the ordinary focused native tests with:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib desktop::managed_mcp
```

The settings page displays last-checked local Node version and
architecture, not a fresh execution on status refresh. A failed observation
does not prove a zero session count or drain. Native controls own readiness
and pending stop; selecting a runtime is explicit and cancelling the picker
does not change configuration. The JSON/TOML template is previewed and copied
only, without modifying a client configuration, inheriting a profile or
disclosing the selected Node path. Re-enable is manual after failed checks.

```sh
pnpm exec vitest run tests/components/settings/ManagedMcpSettings.spec.ts
node tools/part-number-routing/verify-browser-managed-mcp.cjs
```

The browser probe uses page-local synthetic IPC and clipboard, never the
actual user's settings. Test the native controller with disposable fixtures.
Check that the isolated validation host rejects all eight commands. In the
development and packaged Windows main windows, test both token selection and the OS picker. Neither the UI nor these checks
constitute signed installer acceptance, real-client validation, other
platform qualification, or a production Catalog grant.

Local Node-backed cases are ignored by default and require separately
controlled verified test material. The present Windows Debug isolated
results are not signed installer or real-client acceptance. Enforcement is
cooperative between same-user components, not a security boundary against a
malicious account owner, administrator or OS.

### Windows closed-WAL validation

The normal desktop does not enable WAL or permit active database sharing. Only the Windows validation host may opt in with `DERATE_CATALOG_VALIDATION_WAL=1` and a fresh synthetic `DERATE_CATALOG_VALIDATION_PROFILE` UUID; the validation host creates its isolated profile under the operating-system temporary directory. Do not set this configuration for a real profile or reuse an existing user's database.

Run the native, disposable-fixture regression for both closed database header modes and the refusal paths:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --test catalog_closed_wal_cli
```

A static, healthy 2/2 database with no companions is permitted only under the protected Windows local-NTFS read window described in [the Catalog query contract](catalog-package.md#optional-read-only-local-query). The close/drain tests exercise the real writer checkpoint path. During manual validation, request normal desktop shutdown; if the feedback window expires, retry closure rather than forcing a checkpoint or removing sidecars. No test here authorizes active sharing, production WAL, installer acceptance or other platforms' 2/2 support.

### Windows lifecycle isolation tests

The native host lifecycle tests use fresh synthetic profiles and real controlled child processes to verify the original host lock, optional maintenance barrier and four reader slots, local peer handshake, revocation, crash/reentry and bounded drain. Run the focused test modules without exposing a live Catalog to a client:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::host::lifecycle_tests
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::catalog_permit_transport::tests
```

These are test-only permit exchanges, not a Tauri production authorization or installation/signature check. An old binary surviving or restarting after a host crash does not observe the newly added barrier; keep production collaboration disabled until joint compatibility and revocation tests pass. Never remove a lock or substitute a copied endpoint to bypass a denied query.

### Windows active-read VFS isolation tests

Only a disposable, synthetic profile with a test-only live-process lease is eligible for the private active-reader tests; no public CLI option selects this mode.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::catalog_active_tests
```

The tests use the bundled SQLite 3.53.2 Windows DMS layout, retained file identities, native read-only SHM regions, and the dedicated VFS. They cover true independent-process snapshots during a legitimate writer commit, same-generation integrity damage, missing companions, physical and logical capacity boundaries, cancellation/revocation and reader fail-stop after an actual busy close. Valid queries are fully verified once per transaction before closing SQLite and returning any buffered results. Read marks or existing SHM regions that cannot be used safely cause explicit rejection rather than SHM reconstruction. These are reader isolation tests, not a managed installation/authorization or real-client delivery acceptance; production active reads and Linux/macOS remain disabled pending independent validation.

### Windows managed Catalog isolation

The isolated managed broker connects a controlled active reader through a
private typed sideband, not the standalone MCP CLI. Native code assigns each
client frame an operation token and retains the original RPC ID, deadline,
protected authority epoch, session and host liveness identity. The Worker
cannot specify the Catalog path, profile, SQL, executable or client
configuration. Batch/page/aggregate limits are 512 KiB / 4 MiB / 40 MiB.
Only a complete, same-generation read collected after transaction and
connection closure can reach the Worker; raw Rust frames are not public
MCP responses. Ordinary data generation changes are distinct from
authorization revocation.

The isolation suite exercises revocation gates inside the snapshot, after
reader closure, in the broker queue, after completion while the Worker is
still computing, and after response serialization, plus real stdout
backpressure. The final native delivery fence remains independent of Worker
cancellation. The controlled Worker regression demonstrates actual
post-read termination and subsequent pure computation with a reused RPC ID;
the five-window native acceptance is recorded separately, not inferred from
that Worker test. The cooperative revocation boundary stops further delivery
under its synchronized authority; abrupt host loss is detected at the next
liveness check, not an atomic retraction of bytes already delivered.

```sh
pnpm exec vitest run tests/developer-cli/managed-transport.spec.ts
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib catalog::catalog_managed_tests
```

The real Node/native cases are explicitly ignored by default and require
a user-confirmed local Node executable, current audited staged materials and
disposable synthetic profiles. They are Windows Debug isolation cases, not
signed installation, actual user host/client or permission-enablement
acceptance. Production managed Catalog permissions remain off; do not configure a real
profile or edit protected state to bypass that boundary. Standalone MCP CLI behavior is
unchanged.

## Workbench and Catalog capacity baseline

Run the browser probe on a free non-privileged loopback port, using only synthetic input and a fresh output path. In PowerShell:

```powershell
$env:DERATE_CAPACITY_PORT = '54237'
$env:DERATE_CAPACITY_RECEIPT = '.agents/local-workbench-capacity.json'
node tools/part-number-routing/verify-browser-workbench-capacity.cjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib isolated_catalog_capacity_baseline -- --ignored --nocapture
```

The probe checks worksheet/BOM physical row identity, terminal counters, explicit refusal at 20,001 rows, cancellation and retry, zero automatic selection from reference data, and resource release on clear. Its final JSON separates each measured condition from the outcome it actually observed. Process exit 0 means the observations were recorded, not that all workloads completed. Reuses and repeated runs must use the same build, machine and workload. Main-page JavaScript heap is not total browser or Worker memory, and sampled Worker JSON and native page serialization are not measured desktop IPC bytes. The limited timings are diagnostics, not latency guarantees. The Rust probe uses disposable databases only.

## Workbench language resources

The workbench defaults to `zh-CN`; users can switch to `en-US` in Settings. Add fixed interface messages to both `locales/zh-CN.json` and `locales/en-US.json`, using a stable key in the appropriate namespace. Do not change a key merely to revise its wording. Call the typed `t(key)` formatter; for a parameterized message, put the same named placeholders in both files and declare their types in `src/composables/useLocale.ts`. Keep locale state, domain error codes, protocol values, engineering units and historical value aliases in TypeScript. Existing dynamic display logic may use the local formatter without changing its input data.

Run `node --test tools/locales/check-locales.test.cjs` and `node tools/locales/check-locales.cjs` to check namespace and key parity, duplicate and absent entries, matching placeholders, and abandoned messages. These run in the CI static checks. Run `node tools/part-number-routing/verify-browser-locales.cjs` for the isolated bilingual settings, diagnostics and selection flow.
