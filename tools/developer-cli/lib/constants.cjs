'use strict'
/**
 * 开发者 CLI 常量与登记表（`TAURI_DEVELOPER_CLI_UX_STANDARDIZATION_IMPLEMENTATION`）。
 *
 * 只承载「profile → 已登记命令」的静态映射；不包含业务判定。所有可执行均为
 * `node_modules` 本地入口或 `process.execPath`，argv 以数组传递，禁止拼 shell。
 */
const path = require('node:path')

/** 脚本所属应用根（本文件位于 <app>/tools/developer-cli/lib/）。 */
const APP_ROOT = path.resolve(__dirname, '..', '..', '..')

/** 支持的 profile。 */
const PROFILES = ['fast', 'affected', 'e2e', 'closeout']

/** E2E suite → 当前真实浏览器入口；品类案例统一由 routing 承接，本地器件库维护页由 catalog 承接。 */
const E2E_SUITES = Object.fromEntries(['routing','workbench','catalog','locales','managed-mcp','material-diagnostics'].map(s=>[s,s]))

/** cold suite → 原独立进程脚本（routing 为 generic 电阻首请求；无 MLCC 专项 cold）。 */
const COLD_SUITES = Object.fromEntries(['routing','inductor','resistor'].map(s=>[s,'tools/part-number-routing/verify-process-cold.cjs']))

/** E2E suite → 脚本产出的 receipt 文件名（默认 RUN_DIR 下）。 */
const E2E_RECEIPT = {
  routing: 'browser-receipt.json',
  workbench: 'browser-workbench-receipt.json',
  catalog: 'browser-catalog-receipt.json',
  locales: 'browser-locales-receipt.json',
  'managed-mcp': 'browser-managed-mcp-receipt.json',
  'material-diagnostics': 'browser-material-diagnostics-receipt.json'
}

/** Project receipt files; workbench's independent journeys each produce evidence. */
const E2E_RECEIPTS = Object.fromEntries(Object.entries(E2E_RECEIPT).map(([project, file]) => [
  project,
  project === 'workbench' ? [file, ...['files', 'desktop-tools', 'matching-presentation'].map(scope => 'browser-workbench-' + scope + '-receipt.json')] : [file]
]))

/** cold suite → 脚本产出的 receipt 文件名（默认 RUN_DIR 下）。 */
const COLD_RECEIPT = {
  routing: 'process-cold-receipt.json',
  inductor: 'inductor-process-cold.json',
  resistor: 'resistor-process-cold.json'
}

/** closeout 清单允许的 step 类型（小型执行清单，非阶段权威）。 */
const PLAN_STEP_TYPES = ['tests', 'typecheck', 'lint', 'build', 'e2e', 'cold', 'diff']

/** 默认 deadline（毫秒）。 */
const TIMEOUTS = {
  tests: 15 * 60 * 1000,
  typecheck: 15 * 60 * 1000,
  lint: 15 * 60 * 1000,
  build: 15 * 60 * 1000,
  browserSuite: 10 * 60 * 1000,
  cold: 5 * 60 * 1000,
  diff: 60 * 1000
}

/** 服务就绪上限 / 浏览器动作上限（毫秒）。 */
const VITE_READY_TIMEOUT_MS = 120 * 1000
const BROWSER_ACTION_TIMEOUT_MS = 240 * 1000

/** 默认 E2E 端口。 */
const DEFAULT_E2E_PORT = 5193

/** 退出码（语义见规划 §5）。 */
const EXIT = {
  PASS: 0,
  VALIDATION_FAILURE: 1,
  USAGE: 2,
  BLOCKER: 3,
  INTERRUPTED: 130
}

/** 失败分类（未知实证失败先阻断并记录 UNRESOLVED，禁止自动归为 PRE_EXISTING）。 */
const CLASSIFICATION = {
  CURRENT_REGRESSION: 'CURRENT_REGRESSION',
  PRE_EXISTING_FAILURE: 'PRE_EXISTING_FAILURE',
  ENVIRONMENT_LIMITATION: 'ENVIRONMENT_LIMITATION',
  DEFERRED_GATE: 'DEFERRED_GATE',
  OUT_OF_SCOPE: 'OUT_OF_SCOPE',
  UNRESOLVED: 'UNRESOLVED'
}

/** step 状态。 */
const STATUS = {
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  NOT_RUN: 'NOT_RUN',
  REUSED: 'REUSED',
  NOT_APPLICABLE: 'NOT_APPLICABLE'
}

/** 本地可执行入口（相对 APP_ROOT）。 */
const BIN = {
  node: process.execPath,
  playwright: path.join(APP_ROOT,'node_modules','@playwright','test','cli.js'),
  vitest: path.join(APP_ROOT, 'node_modules', 'vitest', 'vitest.mjs'),
  eslint: path.join(APP_ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js'),
  tscTools: path.join(APP_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
  vueTsc: path.join(APP_ROOT, 'node_modules', 'vue-tsc', 'bin', 'vue-tsc.js'),
  vite: path.join(APP_ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
}

/** 各 profile 的必需本地依赖（缺失退出 3 并列出）。裸名经 require.resolve（兼容 pnpm 提升）。 */
const REQUIRED_DEPS = {
  fast: ['vitest'],
  affected: ['vitest'],
  e2e: ['@playwright/test', 'playwright', 'exceljs'],
  closeout: ['vitest', 'esbuild']
}

module.exports = {
  APP_ROOT,
  PROFILES,
  E2E_SUITES,
  E2E_RECEIPT,
  E2E_RECEIPTS,
  COLD_SUITES,
  COLD_RECEIPT,
  PLAN_STEP_TYPES,
  TIMEOUTS,
  VITE_READY_TIMEOUT_MS,
  BROWSER_ACTION_TIMEOUT_MS,
  DEFAULT_E2E_PORT,
  EXIT,
  CLASSIFICATION,
  STATUS,
  BIN,
  REQUIRED_DEPS
}
