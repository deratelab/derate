# 开发验证 CLI

在本仓库根目录执行；它只编排已有测试和检查，不定义 Agent 审批流程。结果与测试规则统一见[工程规范](../../docs/architecture.md#test-gates)，本文件仅说明当前操作。

`pnpm verify affected --tests tests/features/materials/output.spec.ts` 运行显式列出的物料会话导出投影测试；`pnpm verify fast` 运行全部现存 Vitest 测试，系列导入或 CLI 测试仍可能启动 Git / SSH。可加 `--dry-run` 查看命令。

`pnpm exec playwright test` 默认运行全部六个标准 project；兼容 `pnpm verify e2e --suite routing,workbench,catalog,locales,managed-mcp,material-diagnostics --port 5193`，由 Playwright webServer 自行管理本地 Vite 和真实 Playwright Chromium，退出后关闭自有服务。端口必须空闲；先执行 `pnpm exec playwright install chromium`（Linux 可执行 `pnpm exec playwright install --with-deps chromium`）。默认不搜索系统浏览器；只有显式指定绝对路径的 `TAURI_VERIFY_EDGE_EXECUTABLE` 才改用本机二进制。routing 统一覆盖三品类专业输入、结构化 XLSX 经文件 Worker 的来源/数量/手选及 CSV/XLSX 输出；workbench 覆盖应用导航与会话生命周期；catalog 覆盖本地器件库设置页的预览/换源/调序/授权/精确查询/历史恢复/内置 Seed 恢复/旧版回退双确认与验证壳隔离。原 mlcc/inductor/resistor E2E suite 已合并退出，不保留别名；closeout 的 cold 入口 routing/inductor/resistor 继续有效，共用 `verify-process-cold.cjs <suite>`，每档三次独立进程。标准 Playwright JSON 计数与细场景回执同时校验；仅显式 `--reuse` 读取及计算全仓指纹。普通运行不记录指纹，第一次用普通摘要作为 --reuse 来源会重跑并建立可复用指纹，之后同输入且完整回执才允许复用。浏览器只模拟原生 IPC 边界，不能代替原生文件授权、实机串口或安装更新验证。

结果保存在已忽略的 `.agent/verify/<run-id>/`，包含 summary、日志和 receipt。该目录是工具的兼容默认值；手写临时资料使用 `.agents/<任务>/`。

`closeout` 子命令是可选的显式检查清单入口，不是普通工作的强制阶段。所有命令的当前参数见 `pnpm verify --help`。执行层由 `lib/test-layers.cjs` 唯一分类，`pnpm test:unit` / `test:ui` / `test:integration` 复用同一 Vitest 配置；它们不改变原 fast 范围。测试 receipt 通过 assertion 状态计数并校验真实 reporter 总量，畸形、重复或未完成记录拒绝，全跳过不算通过。维护验收见[测试规范](../../docs/architecture.md#test-maintenance)。
