'use strict'
/**
 * Step 结果归纳、输入指纹与失败分类（CLI 稳定测试访问边界）。
 *
 * 这些函数是 verify.cjs 的判定内核，但不依赖 CLI 参数解析与执行流程；
 * 由本模块导出，测试可直接 require 真实实现，不再对 CLI 源码做字符串切片访问私有函数。
 * 行为与拆分前保持一致；receipt 解析仍由 report.cjs 负责。
 */
const fs = require('node:fs')
const path = require('node:path')
const {
  APP_ROOT,
  STATUS,
  CLASSIFICATION,
  COLD_RECEIPT,
  E2E_RECEIPTS,
  BROWSER_ACTION_TIMEOUT_MS
} = require('./constants.cjs')
const { UsageError } = require('./plan.cjs')
const report = require('./report.cjs')
/** 计算 step 的输入指纹（复用判定用；HEAD 变化本身不等于失效）。run 专属路径归一化。 */
function inputFingerprint(step, runDir, effectiveEnv = process.env) {
  const normalize = (s) => (typeof s === 'string' && runDir ? s.split(runDir).join('<RUN>') : s)
  const parts = { argv: step.argv.map(normalize), node:process.version, timeoutMs: step.timeoutMs,
    env: Object.fromEntries(['NODE_OPTIONS','TAURI_VERIFY_BASE_URL','TAURI_VERIFY_PORT','TAURI_VERIFY_RUN_DIR','TAURI_VERIFY_ACTION_TIMEOUT_MS','TAURI_VERIFY_COLD_TIMEOUT_MS','TAURI_VERIFY_SMOKE','TAURI_VERIFY_SCOPE','TAURI_VERIFY_EDGE_EXECUTABLE','PLAYWRIGHT_BROWSERS_PATH','VITE_PORT','VITE_OUT_DIR'].map(k => [k, normalize(effectiveEnv[k] || null)])), files: [] }
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) throw new UsageError(2, 'Unverifiable dependency symlink')
      if (entry.isDirectory()) walk(file)
      else parts.files.push([path.relative(APP_ROOT,file), report.hashFile(file)])
    }
  }
  // Conservative whole input scope: no dependency graph or guessed closure.
  for (const name of ['src','tools','tests','build','types','public','locales','src-tauri/catalog','src-tauri/resources/catalog']) walk(path.join(APP_ROOT,name))
  for (const name of fs.readdirSync(APP_ROOT).sort()) {
    if (/^(package\.json|pnpm-lock\.yaml|.*\.html|tsconfig.*\.json|vite.*|vitest.*|playwright.*|\.env.*|\.eslintrc.*)$/.test(name)) {
      const file = path.join(APP_ROOT,name)
      if (fs.statSync(file).isFile()) parts.files.push([name,report.hashFile(file)])
    }
  }
  if (step.baseline) parts.baseline = report.hashFile(step.baseline)
  return require('node:crypto').createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}


/**
 * 可复核为环境限制的错误码白名单。
 *
 * 仅收录「错误本身即证明环境缺陷」的码：ENOENT=缺可执行文件，EACCES/EPERM=权限拒绝。
 * 不含 PORT_IN_USE / SERVICE_NOT_READY / SERVER_* 等——它们描述端口、服务或来源绑定状态，
 * 无法单凭错误码断定成因；更不含 runner 的 SPAWN_ERROR 兜底（那是未知原因的占位）。
 * 真实 MISSING_DEPENDENCIES 由依赖预检单独判定，同样可归 ENVIRONMENT_LIMITATION。
 */
const PROVABLE_ENVIRONMENT_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM'])

/** 仅在错误码可复核时归为 ENVIRONMENT_LIMITATION，其余保持 UNRESOLVED。 */
function environmentLimitationFor(code) {
  return !!code && PROVABLE_ENVIRONMENT_ERROR_CODES.has(code)
}

/**
 * 步骤失败分类：把**执行事实**（timedOut / errorCode）与**原因分类**分离。
 *
 * - 超时只是「在给定 timeout 内未结束」这一执行事实，不证明成因是环境，故默认 UNRESOLVED；
 * - errorCode 只有落在可复核白名单内（缺可执行 / 权限拒绝）才归 ENVIRONMENT_LIMITATION；
 * - 未知码（含 SPAWN_ERROR 兜底）与非零退出保持 UNRESOLVED，不自动归 CURRENT_REGRESSION
 *   或 PRE_EXISTING，也不臆断 sandbox / 网络 / Vite 根因。
 */
function classifyFailure(step, result) {
  if (result.timedOut) return CLASSIFICATION.UNRESOLVED
  if (environmentLimitationFor(result.errorCode)) return CLASSIFICATION.ENVIRONMENT_LIMITATION
  return CLASSIFICATION.UNRESOLVED
}


function buildStepEnv(step, runDir, service) {
  const env = { ...process.env, TAURI_VERIFY_RUN_DIR: runDir }
  if (step.kind === 'cold') env.TAURI_VERIFY_COLD_TIMEOUT_MS = String(step.timeoutMs)
  if (step.kind === 'e2e') {
    if (service?.borrowed) env.TAURI_VERIFY_BASE_URL=service.url
    else {delete env.TAURI_VERIFY_BASE_URL;env.TAURI_VERIFY_PORT=String(service?.port || 5193)}
    env.PLAYWRIGHT_JSON_OUTPUT_FILE = path.join(runDir, 'playwright-' + step.suite + '.json')
    env.TAURI_VERIFY_ACTION_TIMEOUT_MS = String(BROWSER_ACTION_TIMEOUT_MS)
  }
  return env
}


function baseStep(step, extra) {
  return {
    id: step.id,
    kind: step.kind,
    suite: step.suite || null,
    argv: step.argv,
    status: extra.status,
    exitCode: extra.exitCode ?? null,
    signal: extra.signal ?? null,
    errorCode: extra.errorCode ?? null,
    timedOut: extra.timedOut ?? false,
    durationMs: extra.durationMs ?? 0,
    blocking: extra.blocking,
    classification: extra.classification ?? null,
    reasonCodes: extra.reasonCodes || [],
    reason: extra.reason || null,
    logPath: extra.logPath || null,
    inputFingerprint: extra.inputFingerprint || null,
    receipt: extra.receipt || null,
    reusedFrom: extra.reusedFrom || null,
    artifactFiles: extra.artifactFiles || [],
    executedAt: extra.executedAt || new Date().toISOString()
  }
}


/** 依据原工具真实退出与 receipt 判定 step 状态。 */
function finalizeStep(step, result, runDir, fingerprint) {
  let status
  let blocking = false
  let classification = null
  const reasonCodes = []
  if (result.timedOut) {
    // 执行事实保持 TIMEOUT + BLOCKER + blocking；成因未证实，故为 UNRESOLVED
    status = 'BLOCKER'
    blocking = true
    classification = classifyFailure(step, result)
    reasonCodes.push('TIMEOUT')
  } else if (result.errorCode) {
    status = 'BLOCKER'
    blocking = true
    classification = classifyFailure(step, result)
    reasonCodes.push(result.errorCode)
  } else if (result.exitCode !== 0) {
    status = STATUS.FAILED
    blocking = true
    classification = classifyFailure(step, result)
    reasonCodes.push(`EXIT_${result.exitCode}`)
  } else {
    status = STATUS.PASSED
  }

  const receipt = {}
  if (step.kind === 'tests' && step.jsonReceipt) {
    const parsed = report.parseVitestJson(step.jsonReceipt)
    if (status === STATUS.PASSED && (!parsed || parsed.failed > 0 || parsed.passed === 0)) {
      // 原工具返回 0 但 receipt 不构成执行证据：缺 receipt/结构不可信、有失败或全跳过，均不报 PASS
      status = 'BLOCKER'
      blocking = true
      classification = CLASSIFICATION.DEFERRED_GATE
      reasonCodes.push(!parsed ? 'MISSING_RECEIPT' : parsed.failed > 0 ? 'TEST_FAILURES' : 'NO_EXECUTED_TESTS')
    }
    receipt.vitest = parsed
  }
  if (step.kind === 'e2e') {
    const receipts = E2E_RECEIPTS[step.suite].map(name => ({ name, parsed: report.parseBrowserReceipt(path.join(runDir, name), step.suite) }))
    const parsed = receipts.every(item => item.parsed) ? { cases: receipts.reduce((total, item) => total + item.parsed.cases, 0), verdict: 'PASS', receipts } : null
    const playwright = report.parsePlaywrightJson(path.join(runDir, 'playwright-' + step.suite + '.json'), step.suite)
    if (status === STATUS.PASSED && (!parsed || !playwright)) {
      status = 'BLOCKER'
      blocking = true
      classification = CLASSIFICATION.DEFERRED_GATE
      reasonCodes.push('MISSING_RECEIPT')
    }
    receipt.browser = parsed
    receipt.playwright = playwright
  }
  if (step.kind === 'cold') {
    const name = COLD_RECEIPT[step.suite]
    const found = name ? path.join(runDir, name) : null
    const parsed = report.parseColdReceipt(found)
    if (status === STATUS.PASSED && !parsed) { status = 'BLOCKER'; blocking = true; classification = CLASSIFICATION.DEFERRED_GATE; reasonCodes.push('MISSING_RECEIPT') }
    receipt.cold = parsed
  }

  const files = [result.logPath, step.jsonReceipt]
  if (step.kind === 'e2e') files.push(...E2E_RECEIPTS[step.suite].map(name => path.join(runDir, name)), path.join(runDir, 'playwright-' + step.suite + '.json'))
  if (step.kind === 'cold') files.push(path.join(runDir, COLD_RECEIPT[step.suite]))
  return baseStep(step, {
    status,
    artifactFiles: files.filter(Boolean).map(file => ({path:file,hash:report.hashFile(file)})),
    exitCode: result.exitCode,
    signal: result.signal,
    errorCode: result.errorCode,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    blocking,
    classification,
    reasonCodes,
    logPath: result.logPath,
    inputFingerprint: fingerprint,
    receipt: Object.keys(receipt).length ? receipt : null
  })
}

module.exports = {
  inputFingerprint,
  buildStepEnv,
  baseStep,
  finalizeStep,
  classifyFailure,
  environmentLimitationFor,
  PROVABLE_ENVIRONMENT_ERROR_CODES
}
