# Derate 工程架构

本文件面向贡献者说明 Derate 的分层架构、核心领域边界与持久化契约，只描述架构与长期不变量，不记录像素尺寸、控件样式或临时实现细节。

- 环境与常用命令见 [README](../README.md)
- 按任务查找源码与测试见 [开发指南](development.md)
- 工程原则与协作授权见 [AGENTS.md](../AGENTS.md)
- 发行与构建流程见 [发布与在线更新](发布与在线更新.md)

<a id="authority"></a>

## 规范权威与分工

- **源码与可复现测试**是当前行为的事实来源；本文档描述长期架构边界，契约变更时应同步更新。
- [Catalog 1.0](catalog-package.md) 定义离线器件包线协议；[数据质量规则](maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md) 仅约束离线数据治理工具；协作与授权原则统一维护在 [AGENTS.md](../AGENTS.md)。

<a id="engineering-boundaries"></a>

## 分层架构与职责

Derate 是离线、单用户桌面应用（Tauri 2 + Vue 3 + TypeScript + Rust），不依赖账号或远端后端。核心数据流保持单向：

```text
Views (src/views/, src/app/)
  └─▶ Features & Services (src/features/, Web Worker)
        ├─▶ Pure Domain (src/domain/electrical/, src/domain/part-number/)
        │     └─▶ Shared Utilities (src/shared/)
        └─▶ Infrastructure Adapters (src/infrastructure/)
              └─▶ Tauri Rust Host (src-tauri/src/desktop/, catalog_format/)
```

| 模块 | 核心职责 | 边界约束 |
| --- | --- | --- |
| `src/shared/` | 数值与单位、不可变数据、Catalog 与表格文件的共享契约 | 不依赖 `domain/`、Vue、Pinia 或平台 I/O |
| `src/domain/electrical/` | 电路计算纯数学模型、标准值（E 系列/耐压/功率档）与有效域 | 纯函数，零 UI/状态/IPC 依赖 |
| `src/domain/part-number/` | 料号编码规则、厂家策略、领域类型与核心语义 | 独立于 UI、Pinia 与 Tauri IPC |
| `src/features/materials/` | 应用级选型服务、内存会话、Web Worker 引擎、BOM 文件链与计算器联动 | 独占 Worker 与候选池生命周期；计算 Worker 不引入 Tauri IPC |
| `src/features/catalog/`、`catalog-records/` | 前端 Catalog 状态 owner、冻结快照投影与规则冲突核对 | Catalog 应用层按代次管理详情租约，记录层只接收数据，不依赖选型服务 |
| `src/features/calculator/`、`serial/`、`settings/` | 各类电路计算工作台、串口调试、应用设置与本地库维护 | 消费 `domain/` 结论，不反向向 `domain/` 注入状态 |
| `src/views/`、`src/app/` | 桌面壳、路由、导航、工作台页面与结果抽屉 | 只呈现结论，不重新评分或签发信任 |
| `src/infrastructure/` | Tauri IPC、剪贴板、诊断与文件桥接适配器 | 仅做平台适配，不承载业务规则 |
| `src-tauri/src/catalog_format/` | 无头 Catalog 1.0 ZIP / JSONL 校验与打包库 | 桌面与独立 CLI 共用，不依赖 Tauri |
| `src-tauri/src/desktop/` | 正式/隔离验证宿主、SQLite v6 存储、串口/诊断命令与本地 MCP 启动器 | 独占本地文件与 SQLite 写权限，仅对主窗口开放敏感 IPC |

### 应用生命周期与交互边界

- **应用级会话**：选型 Worker、当前工作台内存会话与计算器会话草稿由应用级服务持有，普通页面导航不销毁在途任务；工作区选型草稿只在内存中，重启不恢复，而设置、本地 Catalog、诊断与用户显式导出各自独立持久化。
- **候选与证据**：应用持有行与运行句柄的绑定，`EnginePoolStore` 持有结果和容量账本。同代次详情租约供解释使用，确认选型时读取当前库并复核上下文和偏好。
- **独立宿主**：正式桌面与隔离验证宿主（`--validation`）使用各自独立的入口、应用标识与数据目录，避免开发测试污染用户本地库。
- **计算器与选型联动**：两者通过一次性内存上下文完成双向联动（计算器向无源规格匹配带入目标规格；选型将已选料号的实测/结构化电性参数局部回填计算器，缺失项保持原值提示人工核对，手动修改参数立即解除绑定），不污染 URL 或持久化历史。

### 前端导入与纯模块入口

- 跨顶层 `src/` 模块使用 `@/`，模块内部使用相对路径（不引入 `#/`）；局部按需 `import()` / `require()` 必须使用静态字符串字面量。
- `src/shared/<module>/index.ts` 与 `src/domain/<module>/index.ts` 声明纯模块公开入口；`node tools/architecture/check-boundaries.cjs` 检查层间依赖方向与运行时循环。料号的类型、品类规格、能力与轻量规则说明从 `@/domain/part-number` 导入。执行规则的 Worker 使用独立入口 `@/domain/part-number/rule-core`。CCTC 矩阵按封装首次使用时解码。

<a id="input-contract"></a>
### 本地 Catalog 并发与 MCP 边界

- Windows 的受管 Catalog 共享默认关闭。显式开启后桌面宿主保留原 profile 独占锁和唯一串行写连接，预检 v6 后启用普通 SQLite WAL；最多四个独立只读连接，读事务首读代次固定快照，检查 `query_only` 与预算，结束事务才交付结果。写入在事务内核验预期代次并原子推进，不等待读者全部退出。
- 独立 CLI/MCP 继续只读封闭库并做完整预检、事务和后验核对；受管启动器/Node 不接触数据库路径，无任意 SQL、路径或写入能力。认证本机单管道传递有界请求/响应，授权期与业务代次独立。撤销停止准入、取消读者，每帧输出只获取一次限时授权，每次向客户端管道最多提交 4 KiB。撤销完成前须等在途写入终止，已写入的前缀无法追回。Windows 管道预览可能包含尚未完成的写入，不能据此认定整帧已交付。退出先排空读写，再 checkpoint、关闭和释放原锁，超时保留所有权可重试。
- Linux 的合成库测试直接调用与 Windows 宿主相同的 WAL 读取实现；Win32 句柄、ACL、管道与原生退出另需 Windows 专项认证。不使用私有 SQLite VFS 或额外读取进程。

<a id="approved-input-pipeline"></a>
<a id="category-boundaries"></a>

## 输入语义、品类与规则

- **保真与诚实**：保留用户原文、完整料号（含大小写、连字符与包装后缀）和明确提交字段；严格区分「缺失（missing）」「非法（invalid）」与「有效零值（valid zero）」，不得靠宽松子串或默认值掩盖输入错误。
- **入口区分**：表单直接构造结构化请求；智能输入区分完整料号解析、规格描述识别与关键词检索；BOM 批量区分位号、数量、描述与结构化列。仅在来源 PN 被正式规则唯一可靠解析时，才按白名单补充缺失字段，且不覆盖用户显式输入。
- **品类分工**：
  - 无源三品类（`resistor`、`mlcc`、`inductor`）支持完整参数投影、硬约束/能力判定、评分排序与有限规则生成。
  - 四类 IC（`mcu`、`dcdc`、`ldo`、`charger`）当前仅支持完整料号身份与只读参数/证据展示，不强行套用无源核心值评分或自动推荐。

<a id="resistor-input-boundaries"></a>

### 关键数值边界

规则与 Catalog 在投影时提供结构化数值。比较、排序和计算器联动优先使用这些字段，缺值时保留未知。仅缺少整套数值投影的旧条目允许从文本读取。

- **电阻**：明确的 `0` / `0R` / `0Ω` 均为有效零阻值；`R`/`K`/`M` 合法写法数值等价。封装最大工作电压（MWV）仅为封装参考，不等于器件实际额定耐压。
- **电感**：`effective` / `rated` / `saturation` / `rms` 四类电流维度保持独立，互不替代。表单、搜索和 BOM 描述使用同一标签解析：裸电流仅为 effective，完整单词或多词标签仅限定对应维度；无效/缺值标签明确报错，不消耗后续标签或退化为裸值。DCR 上限按 Ω 比较，保留明确的 `0`，仓记录优先读取结构化 `specs.dcrOhm`。
- **规则身份与演进**：厂家规则的 `contentHash` 由 `ruleId` 和 `ruleVersion` 派生。格式化和保持行为不变的重构应保持规则身份不变。变更规则语义时，显式递增受影响规则的 `ruleVersion`，并用独立的行为回归测试覆盖变化，包括边界与变异用例。解析成功仅代表规则解释，不代表 SKU 入库或设计适用。

<a id="candidate-contract"></a>
<a id="approved-catalog-association"></a>
<a id="candidate-display-contract"></a>

## 候选评价、展示与三态信任

- **统一评价与去重**：同一请求下所有候选进入统一 evaluator，按 `(category, canonicalManufacturer, fullPartNumber)` 去重。同键下已入库记录优先，保留精确身份；同键规则仅用于冲突检查与详情对比，不另占行也不借此获信任。
- **可追溯评分与分组**：评分显式拆分综合匹配度 `C`、已提交基础项命中率 `H` 与请求覆盖率 `K`（`C = H × K`）；候选列表按统一分区投影（显式相等 / 偏好内候选 / 参考候选 / 偏好未纳入），UI 不另起评分规则。
- **偏好边界**：厂商与系列自动推荐偏好独立于 evaluator，不改变候选集合、硬约束或人工加入资格，仅影响自动择优与分组展示。

### 三态信任模型

| 信任状态 | 语义与操作边界 |
| --- | --- |
| `unverified` | 规则生成、规则解析、内置参考 Seed 或普通人工选择；高分或人工勾选不提升信任 |
| `catalog-verified` | 经用户显式授权选用的外部 `derate.catalog/1.0` `verified` 记录，且证据覆盖完整、无规则冲突 |
| `history-only` | 导入的历史选型记录，仅用于历史追溯，不作为当前生产事实 |

- **自动选用门槛**：自动推荐与默认勾选仅面向符合硬约束、未停产（排除 `nrnd`/`eol`/`obsolete`）、来自已授权外部 Catalog 的唯一最优 `catalog-verified` 记录。
- **BOM 位号与数量复核**：文件按原始列和物理行保留位号、数量与备注。位号区间按前缀及数字区间计数，不逐项展开；重复、无法确定的格式与明确数量冲突分别提示，无数量也检查重复。未解除的复核理由保留在导出，允许查看候选，不授予自动选用资格。
- **BOM 空目标兜底**：当无合格库记录且无阻断冲突时，BOM 空目标可由合格规则生成候选填为未核验草稿（`unverified`、`recommended=false`），明确提示非已核验选型。
- **候选运行与按需读取**：Worker 候选池所有者复用同一运行及捕获偏好下的完整自动判断（可信与允许草稿分别缓存，包括无赢家；错误、未完成和取消不留存），随原运行释放。每次默认勾选/自动选用仍校验当前目录、偏好、策略与运行身份；判断缓存不授予可信权限。BOM 表仅在本页候选下拉实际展开时请求最多 8 项，不预读；换页、重跑、清空均废弃过期投影与响应。
- **材料反馈展示边界**：底层错误码与结构化证据保留，展示转换成当前语种的安全提示；未知原始错误不进入界面，安全诊断不显示路径或用户数据。明确的表格行、列、单元格超限分别说明，不改变资源门槛。BOM 结果布局、智能输入与模式键盘操作仅改变投影与交互，不新增业务选用权限。

<a id="catalog-context"></a>
<a id="catalog-ingestion-entries"></a>

## 本地器件库（Catalog 1.0）与持久化

- **唯一交换格式**：桌面与无头 CLI 只接受 `derate.catalog/1.0`（详见 [Catalog 1.0](catalog-package.md)），包含 `manifest.json`、`documents.jsonl`、`parts.jsonl` 三个成员并校验原始字节摘要与解压上限。SHA-256 仅证完整性，不代表签名或本地授权。
- **多包挂载与优先级**：桌面可挂载多个包，按优先级确定有效记录——高优先级 `draft` 覆盖低优先级 `verified`（不跨包补字段），`tombstone` 屏蔽同键记录与规则生成。内置参考 Seed（`embedded`/`reference`）仅作示例，永不参与自动推荐。
- **冻结快照与一致性**：前端 `Catalog` owner 按代数发布冻结快照；Worker 仅在快照切换时同步一次事实集合，在途运行绑定旧快照，避免运行中数据撕裂。

### SQLite v6 与只读预检

- 数据库表结构定义在 [catalog_schema.sql](../src-tauri/src/desktop/catalog/catalog_schema.sql)，位于 `<app_root>/catalog/catalog.sqlite3`，配合宿主锁 `catalog-host.lock` 协调访问。
- **绝不静默改写损坏或旧版库**：启动与打开前先做只读预检；若发现不支持的 schema、损坏页面或历史遗留库（`catalog-v2/`、`catalog-exchange.sqlite3`），直接拒绝打开并完整保留原文件及伴随文件，由用户手动备份处理。
- **事务性导入与排空**：导入先流式校验并在隔离暂存库验证后再事务提交；正常退出先停止接收新任务并等待在途作业与连接排空，再释放宿主锁。
- **受管 MCP 与活动共享现状**：正式桌面默认使用 rollback journal，不开放运行中数据库的实时共享；Windows 本地只读 MCP 启动器与相关活动读取隔离路径目前仍处于实验/默认关闭状态，生产态下 MCP 不直接访问本地器件库。

### 原生 Catalog IPC 边界

敏感本地库操作仅对主窗口开放，由 [catalog_local_host.rs](../src-tauri/src/desktop/catalog/catalog_local_host.rs) 统一映射稳定错误码（不向前端泄露本机路径或原始驱动异常）：

| IPC 分组 | 职责 |
| --- | --- |
| `catalog_local_summary` / `parts` / `part` / `lookup` | 读取挂载摘要、代数分页投影、单条详情与同快照证据 |
| `catalog_local_hold` / `release` | 管理在途读取快照租约 |
| `catalog_local_preview` / `confirm` / `discard` | 原生文件选择器选包、1.0 预检与显式确认/放弃 |
| `catalog_local_change` / `history_*` / `seed_restore` | 调序、启停、卸载、历史清理与恢复内置 Seed |

<a id="selection-compatibility"></a>

## 其他子系统与外部兼容边界

- **外部真兼容（改动前须评估影响）**：应用 ID（`io.github.deratelab.derate`）、用户持久化存储键与 SQLite v6 目录结构、`derate.catalog/1.0` 包协议、预设格式及离线发布配置（默认无后台联网更新检查）。
- **材料文件**：原生 XLSX 预检负责压缩/展开、XML 结构、物理坐标和累计资源预算；Worker 在格式解码后校验选中工作表实际数据矩形与 UTF-16 文本业务额度。纯样式空单元格不占业务额度，稀疏数据矩形分配前仍需检查。CSV 显式布局优先，各分隔符独立探测，不能以弱单列掩盖可信多列的失败。
- **计算器预设**：v1 持久化契约不变。活动工况先过既有领域校验；隐藏草稿不会被保存操作改写，只在保存负载内修复无效隐藏值。主动恢复先整包校验再应用。
- **串口与本地诊断**：串口按会话所有权串行关闭，阻塞 I/O 不占 Tokio 运行时线程；本地诊断仅记录白名单脱敏事件（滚动 JSONL，无遥测上传）；用户反馈仅支持本机预览、复制或导出脱敏 JSON。

<a id="testing-contract"></a>

## 测试分层与维护边界

- **行为优先**：测试围绕可观测行为、输入边界（典型 / 边界 / 缺失 / 非法 / 有效零值）和独立预期编写，避免镜像内部实现细节或用生产代码反向生成预期值。
- **测试分层**：
  - `unit`：纯计算、料号解析/规则与共享工具；
  - `ui`：Vue 组件与交互（jsdom）；
  - `integration`：子进程、CLI、MCP 协议与跨边界组装；
  - 真实浏览器 E2E（标准 @playwright/test）：配置 [playwright.config.ts](../playwright.config.ts) 与 [tests/e2e](../tests/e2e/) 启动隔离 webServer、声明式 Tauri mock、拒绝外网；六个 project 覆盖路由、工作台、Catalog、双语、受管 MCP 和物料诊断 Web 层，不进入 Vitest 收集（不代表原生系统对话框或真实安装验收）；
  - Rust 原生测试：直接验证 Catalog 1.0 格式、SQLite 事务/回滚、原文件保全与原生命令。

<a id="fixture-lifecycle"></a>
<a id="test-gates"></a>
<a id="test-maintenance"></a>

### 夹具、门禁与测试维护

- **夹具隔离**：公开测试仅依赖仓内合成夹具与独立 oracle，不依赖私有数据；受控私有回放须显式通过 `DERATE_EVIDENCE_DIR` 运行。测试用例自行负责销毁监听器、timer、Worker 与临时文件。
- **分层分类与类型门禁**：[test-layers.cjs](../tools/developer-cli/lib/test-layers.cjs) 自动将公开 Vitest 用例互斥划分为 `unit` / `ui` / `integration`；应用与工具类型检查分别走 `pnpm ts:check:tauri` 与 `pnpm ts:check:tools`。全跳过不视为通过。
- **按风险演进**：清理或重构内部实现时，同步删除或替换只绑定旧内部结构的脆测试，同时保留有效的业务反例与回归保护，绝不靠降低断言门槛制造通过。

<a id="extension-contract"></a>

## 功能与品类扩展

- 新增工具：在 `src/app/router/registry.ts` 注册入口，复用现有工作台布局与共享 composable。
- 新增字段或品类：在对应品类的语义、投影与判定模块做单一声明，前端页面消费结构化结论。对于复杂 IC 品类，有明确需求时再扩展类型化能力模型，不预先设计泛化插件或规则 DSL。

<a id="offline-tool-boundary"></a>
<a id="historical-evidence"></a>

## 离线工具与历史证据边界

- `tools/part-number-series-import/` 仅为离线来源准备与提案工具，不进入应用运行时，也不构成第二生产事实源。
- 历史治理原件、原始厂商资料与签名归档存放在仓外受控目录（校验见 [开发指南](development.md#private-evidence-replay)），不进入公开仓库；公开树内的历史标识仅作溯源参考，不代表当前运行权限。
