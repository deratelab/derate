'use strict'
/**
 * 统一结果与证据：summary.json（schemaVersion=1）+ summary.md，退出码与失败分类。
 *
 * 分类只依据原工具真实退出/输出与生命周期事实；未知实证失败记 UNRESOLVED 并阻断，
 * 禁止自动归为 PRE_EXISTING。warning/NON_BLOCKING 不改变原工具非零结论。
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { EXIT, CLASSIFICATION, STATUS, APP_ROOT } = require('./constants.cjs')

function hashFile(file) {
  if (!file || !fs.existsSync(file)) return null
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

function hashPlan(steps) {
  return crypto.createHash('sha256').update(JSON.stringify(steps.map((s) => ({ id: s.id, kind: s.kind, argv: s.argv })))).digest('hex')
}

/** Canonical assertion state, independent of reporter suite counters. */
const VITEST_ASSERTION_STATUS = new Map([
  ['passed', 'passed'],
  ['failed', 'failed'],
  ['skipped', 'skipped'],
  ['todo', 'skipped']
])

/** Parse actual assertion identities, statuses and total; refuse missing or truncated evidence. */
function parseVitestJson(file) {
  if (!file || !fs.existsSync(file)) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.testResults) || doc.testResults.length === 0) return null
    // Assertion results are the canonical evidence; top-level suite-count
    // formulas depend on Vitest internals and do not prove execution.
    if (typeof doc.success !== 'boolean' || !Number.isInteger(doc.numTotalTests) || doc.numTotalTests < 1) return null
    if (Object.entries(doc).some(([key,value]) => /^num(?:Total|Passed|Failed|Pending|Todo)Test/.test(key) && (!Number.isInteger(value) || value < 0))) return null
    const names = new Set()
    const counts = { passed: 0, failed: 0, skipped: 0 }
    for (const result of doc.testResults) {
      if (!result || typeof result !== 'object') return null
      if (!['passed', 'failed'].includes(result.status)) return null
      if (typeof result.name !== 'string' || !result.name.trim()) return null
      if (names.has(result.name)) return null
      names.add(result.name)
      if (!Array.isArray(result.assertionResults)) return null
      const identities = new Set()
      const statuses = []
      for (const assertion of result.assertionResults) {
        if (!assertion || typeof assertion !== 'object') return null
        const bucket = VITEST_ASSERTION_STATUS.get(assertion.status)
        if (!bucket) return null
        const identity = typeof assertion.fullName === 'string' && assertion.fullName.trim()
          ? assertion.fullName.trim()
          : typeof assertion.title === 'string' ? assertion.title.trim() : ''
        if (!identity || identities.has(identity)) return null
        identities.add(identity)
        counts[bucket] += 1
        statuses.push(assertion.status)
      }
      if (result.status === 'failed' && !statuses.includes('failed')) return null
      if (result.status === 'passed' && statuses.includes('failed')) return null
    }
    const total = counts.passed + counts.failed + counts.skipped
    if (total === 0) return null
    if (doc.numTotalTests !== total || doc.success !== (counts.failed === 0)) return null
    if (doc.numFailedTests !== undefined && doc.numFailedTests !== counts.failed) return null
    return {
      total,
      passed: counts.passed,
      failed: counts.failed,
      skipped: counts.skipped,
      files: doc.testResults.length
    }
  } catch {
    return null
  }
}

/** 浏览器 receipt 的单路径样本数：一个 suite 一个 receipt，按 entry 唯一标识用例。 */
function parseBrowserReceipt(file, suite) {
  if (!file || !fs.existsSync(file)) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (doc.verdict !== 'PASS' || !Array.isArray(doc.cases) || !doc.cases.length) return null
    const entries = doc.cases.map((item) => (item && typeof item.entry === 'string' ? item.entry.trim() : ''))
    if (entries.some((entry) => !entry) || new Set(entries).size !== entries.length) return null
    // Scenario identities live in the test suite, not in the reporter.
    if (doc.cases.some(item => item.ok === false) ||
        (doc.pageErrors !== undefined && (!Array.isArray(doc.pageErrors) || doc.pageErrors.length)) ||
        (doc.externalRequests !== undefined && (!Array.isArray(doc.externalRequests) || doc.externalRequests.length)) ||
        (doc.ipcCalls !== undefined && (!Number.isSafeInteger(doc.ipcCalls) || doc.ipcCalls <= 0)) ||
        ['executor', 'nativeBoundary'].some(key => doc[key] !== undefined && (typeof doc[key] !== 'string' || !doc[key].trim()))) return null
    if (suite === 'catalog' && (doc.cases.some(item => item.ok !== true) || !Array.isArray(doc.pageErrors) || !Array.isArray(doc.externalRequests) || !Number.isSafeInteger(doc.ipcCalls) || doc.ipcCalls <= 0 || ![doc.browser, doc.executor, doc.nativeBoundary].every(value => typeof value === 'string' && value.trim()))) return null
    return { cases: doc.cases.length, verdict: doc.verdict, browser: doc.browser || null }
  } catch {
    return null
  }
}

/** Standard Playwright JSON reporter: all selected tests must have actually passed. */
function parsePlaywrightJson(file, project) {
  if (!file || !fs.existsSync(file)) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(doc.suites) || !Array.isArray(doc.errors) || doc.errors.length) return null
    let total = 0
    const identities = new Set()
    const visit = suite => {
      for (const spec of suite.specs || []) {
        if (typeof spec.id !== 'string' || !spec.id || !Array.isArray(spec.tests) || !spec.tests.length) throw Error('invalid spec')
        for (const test of spec.tests) {
          const id = spec.id + ':' + test.projectName
          if (identities.has(id) || test.projectName !== project || test.status !== 'expected' ||
              test.expectedStatus !== 'passed' || !Array.isArray(test.results) || test.results.length !== 1 ||
              test.results[0].status !== 'passed') throw Error('invalid test')
          identities.add(id)
          total++
        }
      }
      for (const child of suite.suites || []) visit(child)
    }
    for (const suite of doc.suites) visit(suite)
    if (!total || !doc.stats || doc.stats.expected !== total || doc.stats.unexpected !== 0 || doc.stats.flaky !== 0 || doc.stats.skipped !== 0) return null
    return { total, passed: total, failed: 0, skipped: 0, project }
  } catch { return null }
}

/** 每个 cold receipt 由 3 个独立进程样本组成（单路径，不再按模式分组）。 */
const COLD_SAMPLE_COUNT = 3

/** 读取 cold receipt 的独立 PID 集合与关键耗时范围（无法识别返回 null）。 */
function parseColdReceipt(file) {
  if (!file || !fs.existsSync(file)) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    const samples = Array.isArray(doc) ? doc : doc && Array.isArray(doc.samples) ? doc.samples : null
    if (!Array.isArray(samples) || samples.length !== COLD_SAMPLE_COUNT) return null
    const pids = samples.map((s) => (s ? s.pid : undefined))
    if (pids.some((pid) => !Number.isInteger(pid) || pid <= 0)) return null
    if (new Set(pids).size !== samples.length) return null
    return {
      processes: samples.length,
      distinctPids: new Set(pids).size,
      hasWarm: samples.some((s) => 'warm500MeanMs' in s || 'typedWarm500MeanMs' in s),
      hasBom: samples.some((s) => 'bom120Ms' in s),
      scans: [...new Set(samples.map((s) => s.actualScans).filter((x) => x !== undefined))],
      samples
    }
  } catch {
    return null
  }
}

/** 由步骤结果计算退出码（优先级 130 → 2 → 1 → 3）。 */
function resolveExitCode(stepResults, flags = {}) {
  const codes = new Set()
  if (flags.interrupted) codes.add(EXIT.INTERRUPTED)
  if (flags.usageError) codes.add(EXIT.USAGE)
  for (const step of stepResults) {
    if (step.blocking && (step.status === 'BLOCKER' || step.status === STATUS.NOT_RUN)) codes.add(EXIT.BLOCKER)
    else if (step.status === STATUS.FAILED) codes.add(EXIT.VALIDATION_FAILURE)
  }
  for (const code of [EXIT.INTERRUPTED, EXIT.USAGE, EXIT.VALIDATION_FAILURE, EXIT.BLOCKER]) {
    if (codes.has(code)) return code
  }
  return EXIT.PASS
}

function verdictOf(exitCode) {
  return {
    0: 'PASS',
    1: 'FAIL',
    2: 'INVALID_PLAN',
    3: 'BLOCKER',
    130: 'INTERRUPTED'
  }[exitCode] || 'UNKNOWN'
}

/** 构造 summary.json（schemaVersion=1）。 */
function buildSummary(ctx) {
  const { runId, plan, stepResults, lifecycle, git, startedAt, finishedAt, outDir, runDir, requestedProfiles } = ctx
  const tests = stepResults.filter((s) => s.kind === 'tests')
  const testAgg = tests.reduce(
    (acc, s) => {
      const v = (s.receipt && s.receipt.vitest) || s.vitest
      if (v) {
        acc.total += v.total || 0
        acc.passed += v.passed || 0
        acc.failed += v.failed || 0
        acc.skipped += v.skipped || 0
      }
      return acc
    },
    { total: 0, passed: 0, failed: 0, skipped: 0 }
  )
  const e2e = stepResults.filter((s) => s.kind === 'e2e').map((s) => ({ id: s.id, suite: s.suite, status: s.status, receipt: (s.receipt && s.receipt.browser) || null, playwright: (s.receipt && s.receipt.playwright) || null }))
  const cold = stepResults.filter((s) => s.kind === 'cold').map((s) => ({ id: s.id, suite: s.suite, status: s.status, receipt: (s.receipt && s.receipt.cold) || null }))

  const summary = {
    schemaVersion: 1,
    runId,
    profile: plan.profile,
    requestedProfiles: requestedProfiles || [plan.profile],
    phase: plan.phase || null,
    frozenDocs: plan.frozenDocs || [],
    verdict: verdictOf(ctx.exitCode),
    exitCode: ctx.exitCode,
    blocking: stepResults.filter((s) => s.blocking).map((s) => s.id),
    nonBlocking: ctx.nonBlocking || [],
    resolvedPlan: plan.steps.map((s) => ({ id: s.id, kind: s.kind, argv: s.argv, timeoutMs: s.timeoutMs })),
    notSelected: plan.notSelected,
    reuse: ctx.reuse || null,
    environment: {
      cwd: APP_ROOT,
      worktree: git.worktree,
      head: git.head,
      branch: git.branch,
      dirty: git.dirty,
      node: process.version,
      toolVersions: Object.fromEntries(['vitest','typescript','vue-tsc','eslint','vite','@playwright/test','playwright','esbuild'].map(name => {
        try { return [name,JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`, {paths:[APP_ROOT]}),'utf8')).version] } catch { return [name,null] }
      })),
      platform: process.platform,
      arch: process.arch,
      browser: lifecycle.browser || null
    },
    timing: { startedAt, finishedAt, durationMs: Date.parse(finishedAt) - Date.parse(startedAt) },
    planHash: hashPlan(plan.steps),
    inputs: ctx.inputs || { policy:'conservative-tree-v1', fingerprints:Object.fromEntries(stepResults.filter(s => s.inputFingerprint).map(s => [s.id,s.inputFingerprint])) },
    lifecycle: lifecycle.public || {},
    steps: stepResults,
    aggregate: { tests: testAgg, e2e, cold },
    artifacts: { outDir, runDir },
    uncoveredGates: ctx.uncoveredGates || []
  }
  return summary
}

/** 机器摘要 → 人类可读 markdown（由真实结果生成，非手填结论）。 */
function renderMarkdown(summary) {
  const lines = []
  lines.push(`# verify ${summary.profile} — ${summary.verdict} (exit ${summary.exitCode})`)
  lines.push('')
  lines.push(`- runId: \`${summary.runId}\``)
  lines.push(`- worktree: \`${summary.environment.worktree}\` @ \`${summary.environment.head}\` (dirty=${summary.environment.dirty})`)
  lines.push(`- duration: ${summary.timing.durationMs}ms`)
  if (summary.phase) lines.push(`- phase: ${summary.phase}`)
  lines.push('')
  lines.push('| step | kind | status | exit | blocking | classification | log |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const s of summary.steps) {
    lines.push(`| ${s.id} | ${s.kind} | ${s.status} | ${s.exitCode ?? ''} | ${s.blocking ? 'yes' : 'no'} | ${s.classification || ''} | ${s.logPath ? path.basename(s.logPath) : ''} |`)
  }
  if (summary.aggregate.tests.total || summary.aggregate.tests.passed) {
    const t = summary.aggregate.tests
    lines.push('')
    lines.push(`tests: total=${t.total} passed=${t.passed} failed=${t.failed} skipped=${t.skipped}`)
  }
  if (summary.notSelected.length) lines.push(`notSelected: ${summary.notSelected.join(', ')}`)
  if (summary.uncoveredGates.length) lines.push(`uncoveredGates: ${summary.uncoveredGates.join(', ')}`)
  return lines.join('\n') + '\n'
}

module.exports = {
  hashFile,
  hashPlan,
  parseVitestJson,
  parseBrowserReceipt,
  parsePlaywrightJson,
  parseColdReceipt,
  resolveExitCode,
  verdictOf,
  buildSummary,
  renderMarkdown,
  CLASSIFICATION,
  STATUS
}
