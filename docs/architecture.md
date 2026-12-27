# Derate 工程架构

本文件是现行工程架构的唯一总入口。协作与授权见 [AGENTS.md](../AGENTS.md)，运行命令与修改定位见 [开发指南](development.md)，环境见 [README](../README.md)，发行操作见 [发布与在线更新](发布与在线更新.md)。当前源码、配置与可复现测试是实现证据；未实现的远程同步不视为现有能力。

器件库维护的 IPC 只传稳定错误码、固定原因及可安全展示的规范成员名、物理行号和器件键。读取失败不展示本机路径、原始异常或私有记录。

<a id="authority"></a>

## 规范权威与状态

本文件维护分层、领域与并发边界及测试职责；[数据质量规则](maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md)维护离线来源与字段 authority。开发指南、README、局部工具指南及发布文档负责定位和操作，引用规范而不另立领域规则；历史原文只证明对应版本的证据，不发布当前状态。协作与授权只在 AGENTS.md 维护。

当前源码、配置与可复现证据用于纠正文档。Owner 已批准但未落地的目标须明确标为目标，不能冒充现有能力，也不能因旧实现仍在就取消目标。实现、定向验证、原生整链和发行验收分别判断；过程与结果留在任务记录，不在本文件累积阶段进度。契约调整须同步其唯一维护位置及必要引用。

<a id="engineering-boundaries"></a>

## 分层与职责

独立的 Tauri 2 + Vue 3 + Rust 应用；`@/` 只指本仓库 `src/`，依赖由两份 lockfile 固定。业务流为 UI → 应用服务 → Worker → 纯规则与统一评价；Rust 独立拥有原生文件授权、Catalog 导入及 SQLite。跨仓后端只作协议生产者参考，不是运行或测试依赖。

原生开发与构建使用 `pnpm tauri dev`、`pnpm tauri build`，两者通过同一个 [release.cjs](../build/release.cjs) 入口准备物料，隔离验证使用 `node build/release.cjs build --validation -- --no-bundle`。发行构建不含在线更新插件或启动检查，设置页引导手动前往 GitHub Releases；反馈只支持本机预览、复制或导出，不联网。构建不应继承私有环境配置、签名材料或构建令牌。正式原生构建额外生成并固定打包 `mcp/derate-mcp.cjs` 与确定性 `mcp/manifest.json`，使用同一独立 Stdio 入口和锁定源码，并绑定正式构建的原生物料指纹；Windows 桌面开发入口准备同样的物料，隔离验证和裸 Cargo 构建不依赖这些物料。桌面不携带 Node/npm/node_modules，不自动探测运行时、连接客户端或授权本地库。具体见[发布与在线更新](发布与在线更新.md)。

Windows 桌面开发与正式构建复用受管 Stdio 入口 `derate-catalog managed-mcp`（不接受额外参数）。开发入口 `node build/release.cjs dev` 在启动桌面前生成确定性脚本与清单、构建同批启动器。开发授权按安装身份独立存储，启动器身份或物料变化后重新确认，不读取正式版授权。裸 Cargo 构建缺物料时只能预览路径。验证宿主不注册 MCP 命令。

「MCP 服务」位于 `/tools/settings?section=managed-mcp`。八个原生操作仅对主窗口开放，涵盖状态、检测、一次性令牌选用、原生文件选择、重检、启用、停用或重试、读取配置模板。调用方不能指定任意程序路径。默认关闭，不随桌面启动探测或下载 Node。检测只列出候选，用户确认后运行本机 Windows x64 node.exe，校验真实版本（`≥ 20.0.0`）与 MCP/Worker 握手。用户负责选择可信程序，准入不依赖发行商签名或目录 ACL。包内物料指纹、文件身份及原生授权仍须校验。

开关以原生返回为准。零会话时隐藏计数，观测失败不能推定已排空。启用后自动展示 JSON/TOML 模板，复制内容仅含固定启动器与 `managed-mcp` 参数，不修改客户端配置。已选 Node 路径仅在本机显示。页面不展示未开放的器件库权限，受管模式始终拒绝活动与关闭态库。

受管原生[启动器](../src-tauri/src/desktop/managed_mcp/launcher.rs)使用受保护的单一状态源、单调权限代次及独立会话身份；只启动自己拥有的 Job，停止时先拒绝新请求和迟到结果、停止交付，再等待自己的 Job 排空。真实 stdout 须通过非阻塞管道资格检查，交付在权限复核边界内完成，不支持的管道失败关闭；不得强杀外部客户端。此机制防范相互协作的同用户进程中的过期代次、撤销与竞争，不声称抵御控制同一账户、管理员或操作系统的恶意方。当前只在 Windows Debug 原生隔离合成夹具中验证双协议、实际 Node 自检、撤销及交付；未验证正式签名安装、真实客户端/用户会话和其他平台。


| 边界 | 当前职责 |
| --- | --- |
| [应用装配](../src/app/desktop.ts)、[Pinia](../src/app/pinia.ts) | 正式入口与[验证入口](../src/app/validation/main.ts)独立装配，每个文档一个 Pinia，组件外访问显式绑定它。验证使用内存路由，不装正式壳、快捷键或入口诊断监听 |
| [导航声明](../src/app/router/registry.ts)、[路由装配](../src/app/router/index.ts) | 工具、懒加载入口和设置分区由注册表提供。只有主路由装配创建 Web History，物料验证宿主独立使用内存路由 |
| `src/views/tools/part-number/` | 输入、分组分页、人工勾选、详情、选型结果；消费结论，不重新评分或签发信任 |
| `src/features/materials/material-application.ts`、`application-service.ts` | 应用级会话、请求执行、自动/人工操作、新鲜度与迟到结果围栏 |
| `src/features/materials/engine.ts`、`candidate-display.ts` | 完整候选池、去重、统一评价、稳定排序、分组与有界详情 |
| `src/features/materials/part-number/` | 输入语义、厂家有限身份映射、品类字段/能力、规则解析与生成；不依赖 UI/store |
| `src/features/catalog/`、`src/infrastructure/catalog/` | 唯一前端 Catalog owner 管理状态与冻结快照；原生读写、租约及命令 DTO 单独映射 |
| `src/features/catalog-records/local-catalog.ts`、`local-catalog-projection.ts`、`verification.ts`、`association.ts` | 传输无关的领域校验、事实身份和只读规则比较；计算 Worker 不引入 Tauri IPC |
| `src-tauri/src/catalog_format/` | 桌面与无头 CLI 共用的 ZIP、参数与证据格式库 |
| `src-tauri/src/desktop/` | 正式/验证宿主、预览 token、版本仲裁、SQLite 原子存储与主窗口 IPC |
| `src/features/materials/selection-output.ts`、`src/features/materials/part-number/selection-row.ts` | 当前显示列和导出共用投影；不从显示文本反推业务数值 |

Worker 与业务会话随应用存在；普通导航不销毁在途工作。每个料号行只有一个已接受的候选池，偏好和独立目标验证缓存随池维护。成功替换或显式释放先撤销旧池所有权；失败的替换不抹掉上次可复核的结果，也不允许基于失败批次自动选用。晚到的分页、核验和选型提交不能使用已撤销的池。清空整份工作会话时结束旧 Worker 代次、释放旧数据；下一次显式操作可启动新代次。工作内容只在内存中，不提供持久工作区保存/恢复。设置、Catalog、诊断、用户显式文件导入导出分别持久化。`VITE_*` 不保存凭据。

主窗口采用无装饰窗口和自定义顶栏，取消底部常驻状态栏；窗口操作权限仅授予本地 main。左侧栏仅保留纯一级固定页面导航（「物料选型 / 电路计算 / 通讯调试 + 设置」及可用更新提示，无二级展开列表与折叠态计算器浮层），窄窗保持整体侧栏覆盖展开与折叠态图标共轴居中、单 Tooltip 体验；电子物料选型顶层入口收敛为单排 3 项（「智能选型 / 规格匹配 / BOM 批量匹配」），其中「智能选型」输入区内置轻量查询意图与品类范围切换（自动识别 `kind=smart`、指定阻/容/感品类模糊检索 `kind=text`、显式仅解析料号 `kind=parse`），各意图与品类各自独立持有草稿、已提交文本、结果、错误与内存最近查询（仅记录用户真实提交，不持久化原文，未阻断 0 候选的「反馈缺失规格」严格排除解析/歧义/输入错误/库读取失败与系统错误）；「规格匹配」卡片内置单行统一品类条（左侧「电阻 / 电容 (MLCC) / 电感」可交互，分隔线右侧「MCU / DC-DC / LDO / 充电管理」明确标示预留并禁用不可交互，四类 IC 只读资料检索与详情继续在智能选型保留）；活动结果行按当前活动主模式及意图/品类显式推导，URL 继续复用 [materialWorkspaceNavigation.ts](../src/views/tools/part-number/materialWorkspaceNavigation.ts) 既有查询参数解码并投影至三主模式（`fn=bom` 最高优先级、无源品类落规格匹配、无源品类加 `fn=parse` 落智能选型显式解析、非法/重复参数安全回退且绝不自动查询或覆写草稿）。电路计算画布内提供左侧固定分组目录（宽 `196px`，采用次级背景色 `--tool-wb-subnav` 与外层主侧栏及右侧正文画布形成三阶明度区分，右侧以 `1px` 竖线分隔；电源设计：Buck 计算器 / Boost 计算器 / LDO 功耗与热耗散；滤波与吸收：LC 滤波器 / Class-D 音频 LC / RC 吸收电路；电阻网络：分压/限流/采样电阻，共 7 项全称静态默认全展开，分组标题弱化加宽字距并带组间分割线，可点击项左内缩圆角热区且激活态采用柔和品牌浅蓝底无重复硬竖线，按工具 ID 投影并与 `toolRegistry` 及 `Ctrl+1..5` 顺序彻底解耦）；在半屏断点（`≤ 1080px`，错开外层侧栏 `≤ 1280px` 图标轨断点）自动收起为计算器页头主标题左侧的内联目录按钮与画布覆盖层抽屉（支持 `Esc`、遮罩及选中跳转自动关闭），并在运行期会话内记忆最近使用的计算器及 Buck/Boost 子模式（应用重启恢复默认 Buck；从设置返回原工作区时，完整来源路由优先级高于最近使用记忆）。全站 7 个计算器（含嵌入式快速纹波）统一在页头标题行右侧提供紧凑「预设 ▾」菜单（保存当前预设 / 恢复预设［无已保存预设时禁用］/ 重置默认参数，已有有效预设时在外层按钮显示状态点），并启用运行期纯内存同会话草稿保留（[calculator-session-draft.ts](../src/features/calculator/calculator-session-draft.ts)，不落盘、重启恢复出厂默认，优先级严格锁定为：物料选型反向带回补丁 > 运行期内存草稿 > 出厂默认）。全局命令面板由顶栏轻量 `Ctrl+K` 入口（排除在窗口拖动区之外）及快捷键唤起，可检索工具/设置、Buck/Boost 快速纹波入口及切换外观。外观偏好沿用 `isDark` 布尔缓存，缺省时跟随系统。应用版本、检查更新及元器件库摘要集中于「设置 → 诊断信息」，「设置 → 本地器件库」是正式分区，可通过 URL 或 Ctrl+K 打开；版本号只展示。设置导航不改变原生权限。物料选型结果统一经画布右上角结果抽屉入口查看与导出，无页面底部常驻结果摘要卡片；单条候选、选型与详情继续展示各自的来源和核验证据。

<a id="input-contract"></a>
<a id="approved-input-pipeline"></a>
<a id="category-boundaries"></a>

### 前端导入路径

跨顶层模块引用 `src/` 使用 `@/`；同一模块或领域内部用 `./` 或局部 `../`。此规范只落实到新建或已触及的文件，不全仓清洗。Vite 与 Vitest 只用前缀锚定的 `@/`，不引入 `#/` 或第二套别名。

默认使用文件顶部静态导入；CommonJS 文件使用顶部、字面量的 `require()`。只有路由或重型功能按需加载、可选能力或平台宿主隔离、尚未迁移的遗留循环、测试模块初始化隔离四类场景才允许局部加载。遗留循环须就地注释说明债务，且 `domain/` 与 `shared/` 不允许该例外。所有局部 `import()`、`require()` 的目标必须是静态字符串字面量，不使用变量、拼接或模板字面量。以上检查只对新建或已触及的文件增量生效。

两条永久豁免：

- 规则 `contentHash` 冻结闭包的相对导入不得因规范化而改写，包括既有 `../../` 引用。
- 两处 ESM Worker URL（`./worker.ts`、`./entry.ts`）与 `src/styles/` 内部 SCSS 引用保持相对路径。入口 HTML 的 `<script src>` 是 Vite 入口 URL，不是模块导入别名。

### 纯模块公开入口

`src/shared/<模块>/index.ts` 与 `src/domain/<模块>/index.ts` 显式导出公开符号。模块内部可以使用相对路径；跨模块（包括旧页面）只走公开入口。shared 不依赖 domain；两层都不依赖 Vue、Tauri、旧视图、平台 I/O 或应用状态。电气领域的 RC 吸收以 SI 输入输出，默认草稿、格式化、复制与选型联动仍由计算器侧负责。料号单位解析位于 `src/shared/units/component-units.ts`，计算器 SI 前缀换算继续由 `src/shared/units` 提供。料号纯规则位于 `src/domain/part-number/`：独立规则入口经架构门禁显式登记，内部矩阵分片不公开。规则身份由实际复用的路径与原始内容绑定；历史导入配置中的旧绑定只在离线工具边界做显式路径映射。

`src/domain/electrical` 拥有电路公式、有效输入范围、工程标准值与输入/结果类型。展示标签、默认草稿、格式化、复制与功能状态留在领域外。LDO 和电阻网络通过显式功率档策略使用既有规格表单档位，领域不反向依赖料号配置。料号领域先承接未被冻结的 Catalog 生命周期与电阻事实类型；已绑定规则哈希或有历史证据消费者的实现保留原路径和字节。

本地运行 `node tools/architecture/check-boundaries.cjs`；Public CI 同时运行同目录 Node 正反例。检查复用 TypeScript 解析及严格配置路径、Vue SFC script 和 script setup；报告来源、行号、命中的模块与规则。已迁移层拒绝非字面量动态加载和 Worker 入口，运行时循环（含字面量动态导入）与类型边分开；未迁移层的内部旧债、计算式动态入口和模板装配不由这条门禁证明。

## 输入、品类与规则

输入 owner 保留原文、字段身份、来源 PN、类别、诊断和明确提交字段；表单直接构造请求，不拼文本重解析。目标完整 PN 查询与描述中的来源 PN 不同，后者不能成为目标身份硬约束。BOM 的自由文本、整行、结构字段入口显式区分；数量、位号和未知列不能变成规格。非法、冲突、未决与真正 missing 分开，不能靠宽松子串、默认值或候选事实救成有效输入。

词法保护 PN 内连字符与分数功率。已登记品类别名紧邻一个 ASCII `-` 再紧邻完整合法带单位核心值，可解释为标签分隔；空格、双符号、未知前缀或未消费尾巴不适用。有限全角等价读取只用于明确规格原子，不全局 NFKC、不改 PN 大小写或 O/0。显示格式与舍入不得回流匹配。

来源 PN 补缺只采用正式 parser 的唯一可靠同类结果，已有明确字段不覆盖：电阻允许阻值/封装/精度/功率，MLCC 允许容值/封装/精度/额定电压/介质，电感允许感值/封装/精度。多来源冲突阻断；一致值保留贡献证据。核心明确且白名单无缺字段时不解码补缺。同 run、同 PN 与规则版本的解码（包括失败/歧义）复用。

核心明确要求品类唯一、核心单值合法有限且来源明确：电阻值 ≥0，电容量与电感量 >0，并有合法单位或具名字段语义。自由文本裸电阻值保留既有解析分支，但不等同唯一明确核心；用户已提供的非法、冲突或未决值不得当 missing 补救。来源厂家/系列不自动成为目标约束，Catalog-only 身份不等于可解码来源字段。职责见 [input-context-core.ts](../src/features/materials/part-number/input-context-core.ts)及[应用服务](../src/features/materials/application-service.ts)。

BOM、文本和智能选型中的规格请求在候选生成前按白名单检查缺项，使用本次索引和解码缓存至多补充一次。可靠同键仓事实优先，占位缺项、撤销、冲突或歧义不借规则填洞。来源值保留出处，不计作显式输入。完整料号查询保留独立身份路径。BOM 有效请求在缓存未命中时只建池一次，受阻行不保留候选池或目标核对上下文。单项自动资格独立于数值兼容，区分缺证、超限和未确认的 MLCC 耐压。仓内零 DCR 保留警告，指定上限时暂停自动处理，非法值始终阻断。

`resistor` / `mlcc` / `inductor` 保留现有字段投影、hard/能力与评分；`mcu` / `dcdc` / `ldo` / `charger` 只支持完整身份和只读参数/证据，不发明比较、推荐或自动选型。品类实现位于 `categories/<category>/`；共享编排不以默认电阻处理未知品类。

<a id="resistor-input-boundaries"></a>

电阻明确的 0/0R/0Ω 有效，不能按 truthy 判缺失；R/K/M 既有合法写法保持数值等价。GR/AG 保留完整编码、包装后缀、合法封装和精度码；显式无对应精度码不得替换生成。规则 id/version/contentHash 绑定实际编码依赖，解析成功只证明规则解释，不证明 SKU 入库或设计适用。

电感 effective/rated/saturation/rms 电流维度保持独立，不能互换；DCR 不充当电流条件。电感 DCR 上限按 Ω 比较，等于上限视为满足。Catalog 的有限非负数值直接参与比较，保留明确的 0，缺失或非法值保持未知。仅有文本时，明确的 DCR 字段接受带 Ω 或 mΩ 的单个正值；自由文本中的裸 Ω 不作为 DCR。工作温度不能用测试或存储温度替代；未知条件或不支持单位保留限制，不能默认为满足。电阻 MWV 仅为封装参考，不代表器件实际额定耐压或安全选型。字段投影与判定分别由各品类 `projection.ts`、`semantics.ts` 持有，MWV 边界见 [voltage-reference.ts](../src/domain/part-number/categories/resistor/voltage-reference.ts)。

仓库电感的评分和计算器回填只采用结构化 `specs.dcrOhm` 或其投影 `catalogInductorFacts.dcrOhm`。缺失或非法时，展示文本和自定义参数不能补值，计算器保留原输入。规则与纯文本候选按单值规则读取 `specs.dcr`，不获得仓库核验资格。

<a id="candidate-contract"></a>
<a id="approved-catalog-association"></a>
<a id="candidate-display-contract"></a>

## 候选、展示与三态信任

候选在同一请求、完整池和统一 evaluator 下比较，沿用既有 hard、C/H/K、权重、comparator 与分组，不设关联资料评分旁路。按 `(品类, canonicalManufacturer, 完整 partNumber)` 去重。厂商只使用有限显式别名，未知名保留原字面。精确查询与手填目标按 Catalog 键规则仅去掉首尾 Unicode White_Space，保留 U+FEFF、大小写、内部冒号和包装尾码。同键优先库记录，保留其精确身份与原值。本地规则继续参与同键冲突检查和详情，不另占行，也不因此获得核验资格。

已明确厂商的精确查询只关联本厂完整键，撤销仍屏蔽同键规则。裸号命中多厂仓记录时，含撤销在内逐厂区分并报告歧义。手填目标遇到规则与仓记录分别指向不同已知厂商时拒绝选用。唯一未映射厂商的仓记录可保留供人工复核，不借用其他厂商的规则证据。

仅解析料号时，若存在不同规则解释，保留原文、指定品类与所有解释，返回 `blocked=true`、`request=null`，不建候选池。等价模式保留多份证据。智能查询与 BOM 中用户独立提交的规格不由歧义来源补写或覆盖。

评分 breakdown 是综合匹配度 C、已提交基础项加权命中率 H 和请求覆盖率 K 的共同依据，C=H×K；电阻固定总权重 90、MLCC 固定 100，电感保留动态口径。未指定槽只降低覆盖率；已请求但未知或不满足的槽计入 H 分母而不贡献命中。该口径不替代 hard/能力判定，不重算缺少 basis 的历史值。实现见[电阻](../src/domain/part-number/categories/resistor/semantics.ts)与 [MLCC](../src/features/materials/part-number/categories/mlcc/semantics.ts)品类判定。

规格候选的[显式符合率与排序](../src/features/materials/part-number/candidate-ranking.ts)只统计明确提交的计分字段，单列满足数、相等数与加权符合率。列表和详情按同一份逐字段证据展示明确要求满足数，缺证和不满足均计入分母，来源补充和预置不计入。无明确计分项时显示未评估，详情中的 C/H/K 保留原义。规格排序先看资格、来源、显式关系与厂商偏好，再看最低耐压的合格差值及未指定字段的预置。电阻先按 0402、0201、0603，再按 ±5%、±1%。MLCC 优先 X5R，同介质按 6.3、10、16、25、50 V 排列。未列档并列，预置不补写请求。缺封装时不展开 TCC 规则。完整料号与关键词仍按身份和相关性排序。

[完整池判断](../src/features/materials/candidate-display.ts)供引擎只读查询。公共排序在同一优先级、实际核心值、封装和介质内标记已知最优项。每次判断先按许可和单项资格过滤，裸阻值有多种单位解释且合格候选仍覆盖多个实际阻值时，先要求确认单位，禁止按厂商、来源或封装预置决定阻值。核心值明确后再独立比较最高优先组，结果不缓存进共享池。未指定的功率及各电流维度取大，正 DCR 与无预置的可比误差取小。多个候选有缺证、结构不可比或能力取舍时暂停判断，等效且没有业务择优依据时保留人工选择。截断或取消时不返回胜者。Worker 的 automaticChoice 仅返回判定摘要和至多一个候选。批量写入逐行校验完成时的运行身份，保留既有选型，跳过受阻或部分完成行。批量摘要和行提示传递同一判定原因及可用的缺证字段，按运行隔离，不写入历史快照。全局失败、取消、策略或快照改变时停止后续写入。

厂家准入消费捕获的 policy；自动推荐偏好由 `desktopSettings` 独立持有，按来源命名空间、厂家和系列区分，MLCC 还按系列介质集合限定。偏好不进入 evaluator，不改变请求、候选集合、评分、hard 或普通人工加入资格；完整 PN 身份与 Parse 旁路保持。每次提交固定偏好与 revision，历史不追溯重算。持久键及格式以 [auto-recommendation-preferences.ts](../src/features/materials/part-number/auto-recommendation-preferences.ts) 为准，不因展示名称归一而迁移身份。

厂商主名与偏好共用 `manufacturer-policy.ts`；白名单查表前去首尾空白、折叠连续空白、统一全/半角括号及括号旁空白、折叠 ASCII 大小写，仍限定登记别名与合法品类，不猜测未知厂家或改变 PN。GiantOhm 的已登记历史/包/设置写法映射为 `GiantOhm（鼎声微电）`，稳定偏好 ID 及存储键不变。摘要共用 `src/features/materials/part-number/part-summary.ts`；界面移除明确的 EIA 前缀、等价十进制功率显示常用分数，匹配保留规范数值，包原文与导出兼容投影不回写。封装比较只将明确 EIA 前缀视为等价，不更改真实差异。

阻/容/感三类候选优先从结构化规格生成统一摘要，仅在摘要相关字段全缺时回退到包内 `specsSummary`（无包内摘要时沿用型号名称投影）。四类 IC（`mcu`/`dcdc`/`ldo`/`charger`）在列表消费包内摘要，详情按 `displayFields` 声明顺序展示核心参数；字段列表为空时按品类默认字段回退、未填写的值跳过。IC 资料保持只读，不参与参数推荐或自动应用；展示元数据不改变匹配与信任判定。智能选型的电阻料号与显式规则解析共用已提交参数的四字段描述（封装、阻值、精度、功率）。缺项单独提示，不推导补值，四项全缺时隐藏复制入口。复制不附带厂商、包装或车规后缀。导出保持既有投影，不从摘要反推匹配条件。实现见[统一摘要](../src/features/materials/part-number/part-summary.ts)与[详情展示投影](../src/features/catalog-records/catalog-display.ts)。

| 信任 | 含义与操作边界 |
| --- | --- |
| `unverified` | 本地规则、参考或普通人工选择；高分、资料关联和人工勾选不改变信任 |
| `catalog-verified` | 外部选型包中 `status=verified`，身份和详情投影一致、文档同厂且证据覆盖完整、无规则冲突。SHA-256 只证明完整性 |
| `history-only` | 用户导入的既有选型历史，只保留历史，不成为当前生产事实 |

基础资格是已入库 + verified + 无规则冲突；核验选用还要求支持比较、完整运行、hard 相容与会话修订。默认勾选与自动应用共用 Worker 的全池判断和本次偏好。原分数只表述历史计分。自动应用还须复核唯一身份、生命周期及新鲜度。NRND/EOL/obsolete 不自动应用，人工警告不绕过基础资格。冲突库记录仍可阅读，不能借折叠后的规则行绕过拒绝。

事实身份严格为 `['catalog', generation, archiveSha256, partKey]` 的 JSON 编码；源码门禁还核对原始 PN、品类和厂家投影完全相等。`WorkbenchSession` 独立复查 run/选择/设置修订与操作 token，原子发布；失败、取消、迟到及 bypass 不留下脏草稿。没有原生确认回执。

同次 BOM 批量匹配的文本与导入行共用一份 facts/策略/偏好快照，保留物理行号与重复行，同一文本重试复用原行。批次按完成、部分完成、受阻、失败、取消和未处理分项对账；批次全局失败或取消时不触发自动选用，仅存在行级受阻时只对已完成行逐行评估，保留受阻与异常行原状。

自动填入空目标时，按实际返回条数跨页查找合格的已核验仓记录，优先复核其详情。提前空页、返回超限或详情复核失败均中止，不回退到草稿。完整扫描无合格仓目标且不存在未决阻断时，空 BOM 目标才可采用独立通过资格及组内比较的规则生成候选，形成 `unverified`、`manual=false`、`recommended=false` 草稿。规则解析、参考及 opaque 不享有该例外。独立目标核验不要求目标位于生成池，身份歧义时拒绝。

明确要求电阻电压时，MWV 超限或无法核实均阻止自动推荐、默认勾选、自动核验选用和填草稿，保留提示及人工复核。仓记录适用 GR 参考表须确认厂商与规范系列，展示名不能代替系列证据。未输入电压时不增加该限制。

展示由 [candidate-display.ts](../src/features/materials/candidate-display.ts) 稳定分区，依次保留“显式条件相等／偏好范围内候选／参考候选／偏好未纳入”非空组，组内不重排。MLCC 相等组仅消费 breakdown 中用户明确提交字段的关系，能力 met 不等于数值相等，PN fallback 不算明确提交。仅本次全池判断选出的唯一核验目标默认勾选。等效候选缺少明确选择依据时留给人工选择，规则生成不默认勾选。人工勾选/取消按复合身份保留，跨组批量加入读取全部已选项。

规格摘要、来源短标签和详情证据均来自已提交运行。资料与 evidence 只读，文本转义；HTTPS 链接可复制，不自动下载/嵌入/解析文档。相同规范身份下仍保留各条原始记录和规则关系供详情追溯，不混入新快照。

<a id="catalog-context"></a>
<a id="catalog-ingestion-entries"></a>

## 数据包三通道与冻结快照

普通桌面和隔离验证版均使用 [Catalog 1.0](catalog-package.md) 与纯 SQLite v6，ZIP 按 `manifest.json`、`documents.jsonl`、`parts.jsonl` 三成员及原始字节摘要校验。无头 `pack`/`validate` 共用 Rust 读取器。旧包、混装包、保留历史转换 ID 与未知版本均拒绝。无外部服务依赖，不访问包内 URL。

[Catalog v6 持久化](../src-tauri/src/desktop/catalog/catalog_store.rs) 先流式验证并隔离暂存，然后按代数、不可变版本、来源和顺序在事务内复核。高优先级 draft 与 tombstone 遮蔽低优先级记录。同代详情复核包摘要与证据；旧版本的显式使用不清历史、不能恢复旧授权。不同厂家、未授权或来源不明记录不得自动选用。

普通桌面与隔离验证版共用独立路径 `<app_root>/catalog/catalog.sqlite3` 与宿主锁 `<app_root>/catalog/catalog-host.lock`。新库首启自动挂载内置参考 Seed（`embedded` / `reference`）。禁用或卸载后重启不自动复活。显式恢复 Seed 按版本与摘要比较升级旧版、同包幂等、同号异摘要拒绝，不替换其他挂载或授权。验证版必须指定隔离临时目录。

宿主只探测历史 `catalog-v2/catalog.sqlite3`、`catalog-exchange.sqlite3` 及其旁文件是否存在。没有新库时，任一旧库组或孤立旁文件都会阻止建库。请在关闭应用后完整备份旧库组，移走旧库组或改用独立环境。有独立且有效的新库时，设置页提示旧库未接入。应用不读取、迁移或改写旧库内容。

公开内置 Seed 的协议核验状态不构成商用器件选型、采购或认证依据。

「设置 → 诊断信息」保留中性包状态摘要；无已核验记录时明确离线规则能力。本地器件库分区显示来源、生成时间、摘要、七品类草稿/已核验计数，提供 ZIP 预览确认、重置及可关闭限时反馈。

前端 owner 用同一代数分页读取有效记录，并复查期末摘要、挂载及计数，再一次深冻结发布。变更开始即撤销新运行的旧事实，已有运行仍持有精确快照。只读诊断摘要不创建 Worker 或拉取全量事实。

Worker 每个驻留快照只收一次 facts，策略上下文通过 factsId 引用；run 不重复数据。旧快照在运行引用释放前保留，先释放 context 再释放 facts。超时、取消、Worker 故障清理请求围栏，不重放旧任务。导入/重置只影响新运行，历史输出不能成为事实源。

## SQLite v6、预检与 Catalog IPC

数据库模式定义于 [catalog_schema.sql](../src-tauri/src/desktop/catalog/catalog_schema.sql)。[只读预检](../src-tauri/src/desktop/catalog/catalog_schema.rs) 核对文件组、版本、DDL 和包元数据。新建时临时库全检后无覆盖发布。正常重开无有效 WAL 时用 `immutable=1`，有 WAL 和共享内存时用 `mode=ro&readonly_shm=1` 读取已提交内容，避免改写 `-shm`。WAL 缺少共享内存时仅在 128 MiB 预算内隔离复制并全检。非空回滚日志、硬链接、版本或结构不匹配均停止打开并提示保全原件。轻量预检不遍历全部器件，原生摘要在统计挂载时核对有效投影和遮蔽关系。

正式桌面不主动将现有库切换到 WAL，新建库默认保持 rollback journal；活动库仍不向独立 CLI/MCP 开放。Windows 的隔离验证宿主可在明确选用全新的临时 profile 时设置 `DERATE_CATALOG_VALIDATION_WAL=1`，用合法桌面写者切换 WAL，并核对日志模式与耐久性设置；此开关不属于正式运行配置。关闭态外部读取仍须持有共享 `catalog-host.lock`。无旁文件且健康的静止 1/1 库走原有只读事务；Windows 本地 NTFS 的静止 2/2 库仅在保留文件与祖先目录句柄、拒绝链接/重解析和写者、复核文件组一致后使用 `mode=ro&immutable=1`。两种模式均每事务完整校验，主文件与事务逻辑大小各受 128 MiB 上限约束，不创建或修复伴随文件。其他平台的关闭态 2/2 未验证并拒绝读取。未知活动宿主、任何伴随文件或恢复标记一律拒绝。见 [Catalog 只读入口](../src-tauri/src/desktop/catalog/catalog_readonly.rs)。这不是活动 WAL 共享许可。

Windows 的[生命周期屏障](../src-tauri/src/desktop/catalog/catalog_lifecycle.rs)保留原 `catalog-host.lock` 跨版本互斥，并识别可选的 `catalog-lifecycle.lock` 及四个固定读者槽锁。协调文件由隔离宿主初始化，是稳定的空锁对象，不承载许可或就绪状态。若文件组不完整或身份异常，打开前即拒绝。存在协调资产时，新宿主在数据库预检前持原宿主独占锁及生命周期独占屏障；关闭态查询也必须先持原宿主共享锁及生命周期屏障。此前未脱离的读者会阻止新宿主、关闭态查询和维护进入数据库。不存在协调资产时保留既有关闭态策略，不由读取器创建资产。

隔离测试中的 [Windows 本地许可通道](../src-tauri/src/desktop/catalog/catalog_permit_transport.rs)实测真实进程的对端身份与新鲜会话握手、进程持有读者槽和生命周期共享锁、失联后撤销及排空。复制端点、陈旧许可、只有锁文件的旧宿主或未知宿主均不能据此获得活动读取权限。宿主撤销时先拒绝新接入，再关闭已建立的许可通道并等待真实读者锁释放；超时保留屏障和原宿主锁，不报告已排空。这些机制仅供隔离测试，尚无公开活读入口、受管安装签名验证、实际 Tauri 许可或外部客户端授信。旧客户端在新宿主崩溃后不会识别新增屏障，因此不允许在生产开放协作读取，直至受管控制与并发读取的联合兼容与撤销验收完成；不自动迁移或更改 v6 DDL/协议。

隔离 Windows 读取原型使用[活动读取守卫](../src-tauri/src/desktop/catalog/catalog_active_read.rs)与[专用只读 VFS](../src-tauri/src/desktop/catalog/catalog_active_vfs.rs)。它保留真实读者进程许可、主库/WAL/SHM 既有文件身份及禁止替换的句柄；按锁定 SQLite 3.53.2 的 Windows VFS 定义确认并持有 SHM DMS 共享锁，避免缺失宿主后由读取者初始化或截断 SHM。仅允许已存在区域的原生 `readonly_shm=1` 映射与合法共享锁，不能创建读槽、重建索引或降级到内存恢复。读标记不可用或文件状态不确定时明确拒绝。VFS 强制主库/WAL 只读，拒绝创建、写入、截断、删除、恢复和 checkpoint；关闭亦不得删除旁文件。该 DMS 布局与 VFS 约束绑定到锁定版本，不可直接移植其他 SQLite 或平台。

每次读取在单一已提交快照内校验代数和逻辑大小并执行一次完整校验；主文件、逻辑库各 ≤128 MiB，WAL ≤64 MiB，SHM ≤4 MiB，最多四个读者。事务期限受同一请求剩余预算及两秒上限约束，SQLite 忙等待至多 500 ms；撤销、超时和取消后的结果一律不交付。内部批量有界收集，必须在事务和连接正常关闭、许可再次复核后才返回，不能在持锁时等待外部 stdout；连接不可关闭时仅由本隔离读者进程 fail-stop 让 OS 回收该进程持有的资源，不强杀桌面或客户端。该隔离读者本身不授予正式活动授权，也不代表签名安装验证；目前仅验证 Windows，Linux/macOS 未验。

活动读者可在受控 Windows 合成验证中连接受管 [原生经纪](../src-tauri/src/desktop/managed_mcp/active.rs)。公开客户端原始帧与内部消息由私有定型通道隔离，原生为每个输入帧分配操作令牌；内部读请求还关联原始 RPC ID、受保护权限代次与会话、保留的宿主存活身份及原始期限。Node Worker 仅提交有界读请求，不提供库路径、配置或 SQL；关闭读事务和连接后才经内部逐页校验返回，原始 Rust 数据帧不直接交付客户端。普通数据 generation 换代与权限撤销不同，前者允许已完成的一致旧快照，后者取消相关作业并拒绝旧结果。

撤销检查设计覆盖快照内、读关闭、经纪排队、读完成后 Worker 计算中及响应已序列化五处窗口；最后一处以及实际非阻塞 stdout 的分段写入仍独立复核权限。关联 Worker 在读完成后也可接收私有撤销控制并终止，不影响纯计算或同 RPC ID 的后续操作。仅排空自己的 Job，不强杀外部客户端。合作式权限撤销与写入共用同步边界；异常宿主崩溃依下一次存活检查拒绝后续交付，不承诺对非合作崩溃瞬间已发出的字节原子撤回。上述为 Windows 隔离验证链，不启用正式授权或库共享；五窗口原生联合验收与签名安装、真实宿主/客户端、其他平台验证应单独取证。

正常退出由原生请求统一进入 [宿主排空](../src-tauri/src/desktop/catalog/host.rs)：先关闭新作业入口，撤销本地文件授权并等待在途作业释放，再收回数据库连接；WAL 库由写者检查有界 checkpoint 的 busy 和剩余帧并显式关闭。确认文件组干净后才释放原宿主锁。三秒反馈窗口不足、checkpoint 忙或关闭失败时保持拒接与宿主锁，提示重试；不得手动删除旁文件掩盖失败。异常强退保留完整文件组，下一次仍走既有预检/恢复，不由只读客户端修复。这一路径未授权活动共享或旧版本降级，也不代表已验证 Linux/macOS 或安装包。

原生权威边界见 [Catalog IPC](../src-tauri/src/desktop/catalog/catalog_local_host.rs)，仅限 main 视窗、使用阻塞线程池；选包由原生文件选择器授权，包解析无远端访问。

| IPC | 职责 |
|---|---|
| `catalog_local_summary` / `catalog_local_parts` | 挂载与历史摘要、带代数分页的有效投影 |
| `catalog_local_part` / `catalog_local_lookup` | 精确版本、摘要、PN 与同一快照证据 |
| `catalog_local_hold` / `catalog_local_release` | 在途读引用的保留与释放 |
| `catalog_local_preview` / `catalog_local_confirm` / `catalog_local_discard` | 原生选包、严格 1.0 校验、一次性确认或取消 |
| `catalog_local_change` / `catalog_local_history_preview` / `catalog_local_history_confirm` | 调序、启停、卸载与经确认的历史清理 |
| `catalog_local_seed_restore` | 显式恢复当前内置参考包，不覆盖其他来源 |

浏览器无原生库连接，不发 Catalog IPC。界面用 `formatCatalogUserError`（[错误边界](../src/features/catalog-records/read.ts)）翻译错误。文件导入导出 `material_file_*`、反馈、更新、工作会话协议均独立。

<a id="selection-compatibility"></a>

## 其他模块与兼容边界

发行构建统一使用 Derate 身份与内置只读公共参考 Seed；隔离验证宿主使用不同标识，不参与发行（见[发布与在线更新](发布与在线更新.md)）。旧开发数据（含历史 `catalog-v2/catalog.sqlite3` 与 `catalog-exchange.sqlite3`）不自动迁移或删除，运行库独占 `<app_root>/catalog/catalog.sqlite3` 纯 SQLite v6；设置既有 key、格式和用户文件格式继续兼容，不新增会话恢复壳。

电路计算纯模块拥有公式与有效域（含公共 E12/E24/E96 标准值与电阻封装功率档归档，见 [e-series.ts](../src/features/calculator/presentation/e-series.ts)，电流与功耗按量级自动切换 SI 单位以支持高阻低功耗分压且继续拦截真实零下溢/非有限值）；页面原子发布成功快照，展示/复制共用该快照，非法或不可表示输入立即撤销结果展示、复制与联动资格并在动作回调层二次拦截，不能沿用旧结果资格。Buck/Boost 工作台在「输出纹波」KPI 卡片内提供轻量下钻入口进入快速纹波验算，并在快速纹波页头提供显式「← 返回 Buck/Boost 设计计算」按钮直接切回当前拓扑设计计算（不依赖 `history.back()`；同路由 `?mode=ripple`，旧独立路径 `/tools/circuit-calc/ripple` 重定向至 Buck 快速模式，未知/重复/非法参数安全回退设计计算），彻底隔离四套输入草稿、单位倍率、计算结果、已绑定料号与手改脱钩提示；设计模式保留原适用域、反馈分压与会话联动，最大 CCM 纹波比率按受控有效数字格式化并严格避免 `< 2` 的 CCM 比率四舍五入为 `2.000`；快速纹波验算锁定宿主拓扑并完整复用既有独立纹波模型（并联电容数量、等效 ESR 折算、ESR 允许为零、独立 CCM 强校验与纹波率），并与 RC 吸收电路统一为实时计算（隐藏手动计算按钮，多字段预设恢复与单位切换绝不发布混杂中间态，RC 寄生电容辅助估算仍需显式采用）。LC/音频 LC 共用现有带载传递模型；LDO 功耗与热耗散（固定输出双列 / 可调输出 `2×2` 对齐）与分压/限流/采样电阻计算器（页面去重展示 + 完整工程摘要复制 + 功率降额影响范围说明）均采用「系统工况 / 芯片参数 / 外围元件槽位」三层输入分层，预留后期芯片导入接缝且保持 `Ctrl+1..5` 前 5 工具注册顺序不变。全站计算器统一选型联动入口风格、文案规则（槽位卡片内「去选型」，集中操作区「槽位 · 去选型」）、已绑定徽章及无障碍名称。预设按既有 `calc-preset:{namespace}` version 1 原子恢复，快速纹波显式沿用 `Tool_ripple-estimator` 命名空间与 Buck/Boost 设计预设隔离，跨拓扑恢复旧纹波预设前先弹确认切换至目标拓扑再原子恢复（取消时原输入不动），失败保留草稿、结果及原文，不把预设保存当计算验证。

电路计算器与电子物料选型支持应用级一次性内存双向联动（[calculator-linkage.ts](../src/features/materials/calculator-linkage.ts)），不写粘性 URL query、不落盘且不污染「最近查询」与「选型结果」。正向联动仅结构化预填阻/容/感「规格匹配」表单（已有不同草稿时先弹确认；电阻功率降额倍率须 ≥ 1，快速纹波保留独立逻辑计算器身份并记录/校验来源拓扑与子模式，防止跨拓扑或跨模式误消费；RC Snubber 分列理论值和实选元件验算，严禁将能量功率估算映射为电阻额定功率；不将 LDO IC 本体参数映射至无源选型）；反向带回仅在有效联动会话的对应品类候选行呈现，仅将实际写入计算模型的字段标为已带入，其余已提供参数标为仅供参考，执行严格局部电性字段合并（缺失的 `DCR`/`ESR`/`Isat`/`Irms` 等保留原值并明示手工核对，绝不填 0 猜测），完整呈现候选料号与真实三态信任状态，用户手改槽位电性参数即刻解除料号绑定。

串口连接按会话所有权串行释放，阻塞 IO 不占 tokio 线程。本机诊断仅接受白名单结构化事件，前端队列最多 256；Rust 固定 JSONL 每文件 2 MiB、当前加 3 归档，不收输入/PN/账号/凭据/URL/路径/自由错误；支持主窗口有界导出（`diagnostics_export`）与尾部脱敏快照（`diagnostics_snapshot`，≤ 32 KB），不自动上传，不影响主功能。

公开版不采集或发送自动遥测。反馈仅支持用户主动复制脱敏 JSON 或导出本地文件；保留协议中的 install_id 字段，值固定为 null。

场景化主动反馈（`partbench.feedback/1.0`，[feedback.ts](../src/features/settings/feedback.ts)、[FeedbackDialog.vue](../src/features/settings/FeedbackDialog.vue)）保留选型空态与诊断设置两处入口。草稿可编辑，脱敏诊断默认不勾选；用户文本、诊断、总载荷分别限制为 4、32、64 KB。预览、复制和导出使用同一份 JSON，原生经主窗口 feedback_export 保存，浏览器回退本地下载，不变更 SQLite 或 Catalog IPC。

<a id="testing-contract"></a>

## 验证与维护边界

纯业务用 unit，组件交互用 UI，本地进程与 CLI 用 integration；真实浏览器验证 Vue、路由、Worker、文件导出。浏览器 IPC 隔离不证明系统文件选择器、安装或本机用户库已验。Rust 独立测试包验证、SQLite、CAS、迁移与回滚。

共享装配只提供输入、显式上下文、生命周期与断言模板，不复制生产判定或用生产输出生成 expected。独立 PN oracle、字面预期、CSV/XLSX 字节和结构守护须保留；解析/生成往返或 parser 互比不能单独证明厂家规则正确。

<a id="fixture-lifecycle"></a>

### 夹具与隔离

原始字节证据、manifest 和签名只读，变异案例先复制到各自 sandbox；按 `.gitattributes` 保留冻结字节。公开测试只依赖可公开夹具与独立 oracle，不读取受控来源字节；明确选择私有回放时，在 `DERATE_EVIDENCE_DIR` 校验外置文件后才可消费。临时 Git 仓库按案例独立 clone，不共享 hardlink、可变仓库状态或批准 memo；字节绑定工厂显式固定创建和 clone 的换行设置。只清理本案例自有可重建资源。

DOM、监听器、timer、mock 与 Worker 有明确销毁归属；只共享真正同构的基础装配，局部存储和单例前置留在相关案例。Unit 不准备真实子进程，重型夹具按需初始化。脱敏固定夹具不依赖跨仓运行；真实导出只读验证，私有文件/数据库/缓存不得入库。夹具能发现消费者回归，不能自动监控另一仓库变动。

<a id="test-gates"></a>

### 执行与类型门禁

实际命令与收集范围以 `package.json`、`vitest.config.ts` 和开发 CLI 为准。唯一分层分类器是 [test-layers.cjs](../tools/developer-cli/lib/test-layers.cjs)：现有工具测试目录、本地静态依赖闭包中的子进程边界或显式 `@partbench-integration` 标记归 Integration，其余 jsdom/组件归 UI，剩余归 Unit；分区须覆盖全集且互斥，不凭文件名猜测，也不逐文件登记。动态进程边界须显式标记，静态分类不证明任意运行时依赖。

应用类型门禁是 `tsconfig.strict.json`，工具及全部测试 TS 由 `tsconfig.tools.json` 检查；Vitest 通过不代表类型通过，CJS 不宣称获得 TS 静态保障。命令和选用范围见[开发指南](development.md#change-impact-checks)。结果区分 passed、failed、skipped、未选择、未执行与环境阻断，全跳过不算通过；复用证据须确认源码及前置未变，浏览器、原生与发行证据分别报告。

<a id="test-maintenance"></a>

### 维护验收

按受影响范围验证有效契约、来源、身份、并发和失败边界；迁移或删测试时保留独立案例和失败诊断，不能只按文件数、行数或相同 callback 判断重复。已被明确替代的政策与仍有效的反例分开，不降低断言、阈值或提高全局 timeout 制造通过。结果适配须对真实 reporter 及损坏、未知、重复记录、setup 失败和全跳过保持拒绝或未验语义。

触及规则依赖时重算实际 contentHash 并保留闭包 mutation 探针。退役以真实消费者和用途为依据，核对路由、模板/自动导入、Worker、CLI、IPC 注册与依赖；有效职责及反例由当前入口承接，不为旧实现形状保留转发壳。方法见[修改影响定位](development.md#change-impact-checks)，不在规范累计逐文件退役清单。

<a id="extension-contract"></a>

## 功能与品类扩展

新增工具沿用 `toolRegistry`；新增字段在唯一语义、投影和品类判定中维护，UI 消费结论，不在各入口复制规则。新增品类沿用有限静态注册与显式上下文，分别声明解码、编码、规格/BOM 匹配和事实核验能力；接收 JSON、局部解析成功或放宽类别字符串不等于支持全部操作。

LDO/DC-DC 的电压范围与关联条件、MCU 的资源/引脚/固件条件不能硬塞统一 `coreValue`；有实际需求时再扩展类型化请求和能力语义。扩展须保留原品类、来源差异、unknown/unsupported 和生命周期门禁，补独立案例并进入既有类型与执行集合，不预建插件或规则 DSL。

<a id="offline-tool-boundary"></a>

## 离线工具边界

离线来源准备、差分提案与历史读取只消费调用方显式输入和证据，不默认装配历史数据、失效批准或第二生产事实源。只读历史工具不拥有网络、生成、active 写入或提权能力；批准、签发和事实发行仍须按真实消费者及授权判断。保留通用来源/身份校验、独立 oracle 与有效 Git/SSH 拒绝反例，不因未进入应用 bundle 判为无用；运行时 Catalog 核验与离线审批分别遵循本文件及数据质量规则。

<a id="historical-evidence"></a>

## 历史证据

[数据质量规则](maintenance/PART_NUMBER_DATA_QUALITY_GOVERNANCE.md)约束离线准备与来源证据，不赋予当前运行包签名资格。`tools/part-number-series-import/` 仅为离线工具；已退役治理原始索引、工件与冻结 authority/identity 决议均在外置受控归档中只读保全，验证入口见[开发指南](development.md#private-evidence-replay)。保留原始哈希、绑定 commit、签名和 oracle，不重绑历史记录冒充新验证。

历史 authority/identity 原文、签名和历史定位符保持冻结且不进入公开树；历史记录中的路径是相对路径标识，不保证原件存在于公开树。原厂原件、指定逐行转录和历史签名治理工件外置到受控归档；映射、哈希验证与回放操作见[开发指南](development.md#private-evidence-replay)。其中进度不代表当前状态。临时交接、验证日志与过程资料留在被忽略的 `.agents/`，不恢复旧阶段治理。源码退出不授权删除用户数据、唯一证据或其他工作区。
