#!/usr/bin/env node
'use strict'
/**
 * Tauri 开发者统一验证入口（`TAURI_DEVELOPER_CLI_UX_STANDARDIZATION_IMPLEMENTATION`）。
 *
 *   pnpm verify fast|affected|e2e|closeout [flags]
 *
 * 四 profile（`fast`/`affected`/`e2e`/`closeout`）、`--dry-run`、统一退出码与 PASS/FAIL/BLOCKER/NON_BLOCKING summary。
 * 只编排既有权威脚本/命令；不重写测试逻辑、不改变 evaluator/业务语义。
 * 规划：docs/architecture.md#test-gates。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const {
  APP_ROOT,
  E2E_RECEIPTS,
  EXIT,
  STATUS,
  CLASSIFICATION,
  REQUIRED_DEPS
} = require('./lib/constants.cjs')
const { UsageError, parseArgs, buildPlan, helpText } = require('./lib/plan.cjs')
const runner = require('./lib/runner.cjs')
const { browserTarget } = require('./lib/browser.cjs')
const report = require('./lib/report.cjs')
const stepResult = require('./lib/step-result.cjs')
const {
  inputFingerprint,
  buildStepEnv,
  baseStep,
  finalizeStep
} = stepResult

function log(line) {
  process.stdout.write(`${line}\n`)
}

function gitInfo() {
  const run = (args) => {
    const res = spawnSync('git', args, { cwd: APP_ROOT, encoding: 'utf8', windowsHide: true })
    return res.status === 0 ? res.stdout.trim() : ''
  }
  const worktree = run(['rev-parse', '--show-toplevel']) || APP_ROOT
  const head = run(['rev-parse', 'HEAD'])
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'])
  const porcelain = run(['status', '--porcelain'])
  return { worktree, head, branch, dirty: porcelain.length > 0 }
}

function makeRunId(profile) {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const rand = Math.random().toString(36).slice(2, 6)
  return `${ts}-${profile}-${rand}`
}

/** 排他创建 run 目录；已存在则换随机后缀重试（避免串号）。 */
function createRunDir(outDir, runId) {
  fs.mkdirSync(outDir, { recursive: true })
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = path.join(outDir, attempt === 0 ? runId : `${runId}-${attempt}`)
    try {
      fs.mkdirSync(candidate, { recursive: false, mode: 0o700 })
      fs.mkdirSync(path.join(candidate, 'logs'), { recursive: true })
      fs.mkdirSync(path.join(candidate, 'receipts'), { recursive: true })
      fs.mkdirSync(path.join(candidate, 'tmp'), { recursive: true })
      return candidate
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  throw new Error('无法创建独立 run 目录')
}

/** 载入 --reuse 摘要并按 (id + 输入指纹) 建立可复用映射。 */
function loadReuse(file) {
  if (!file) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    const map = new Map()
    for (const s of doc.steps || []) {
      if (s.status === STATUS.PASSED || s.status === STATUS.REUSED) {
        map.set(s.id, s)
      }
    }
    return { source: file, sourceRunId: doc.runId || null, map }
  } catch (e) {
    throw new UsageError(2, `--reuse 解析失败：${e.message}`)
  }
}

async function run() {
  const argv = process.argv.slice(2)
  const parsed = parseArgs(argv)
  if (parsed.help) {
    log(helpText())
    return EXIT.PASS
  }
  const { profile, flags } = parsed
  const git = flags.dryRun ? null : gitInfo()

  // 依赖探测（缺失退出 3，列缺失项；不自动安装）
  const missing = runner.missingDependencies(REQUIRED_DEPS[profile] || [])
  let browser = null

  const baseOut = prepareOutDir(flags)
  const runId = makeRunId(profile)
  const preview = buildPlan(parsed, { outDir: baseOut, runDir: path.join(baseOut, runId), runId })
  if (flags.timeout) for (const step of preview.steps) step.timeoutMs = Number(flags.timeout) * 1000

  if (preview.steps.some(s => s.kind === 'e2e')) {
    const missingBrowserDeps = runner.missingDependencies(['@playwright/test', 'playwright', 'exceljs', 'node_modules/vite/bin/vite.js'])
    missing.push(...missingBrowserDeps)
    if (!missingBrowserDeps.includes('playwright')) {
      browser = browserTarget()
      if (!browser.available) missing.push(browser.missing)
    }
  }

  if (flags.dryRun) {
    // dry-run：只解析/列计划，不建目录、不起服务、不下载
    const plan = preview
    log(`DRY-RUN profile=${profile} resolvedSteps=${plan.steps.length}`)
    for (const s of plan.steps) {
      log(`  [${s.kind}] ${s.id} timeout=${s.timeoutMs}ms`)
      log(`    argv: ${JSON.stringify(s.argv)}`)
    }
    if (plan.notSelected.length) log(`  notSelected: ${plan.notSelected.join(', ')}`)
    if (plan.frozenDocs.length) log(`  frozenDocs: ${plan.frozenDocs.join(', ')}`)
    if (plan.steps.some(s => s.kind === 'e2e')) {
      log(`  e2e service: ${flags.server ? `borrow ${flags.server}` : `managed vite port ${flags.port || 5193}`}`)
    }
    if (missing.length) log(`  missingDeps (实跑将退出 3): ${missing.join(', ')}`)
    return EXIT.PASS
  }


  if (missing.length > 0) {
    log(`BLOCKER 缺少必需依赖（不自动安装）：`)
    for (const m of missing) log(`  - ${m}`)
    const runDir = createRunDir(baseOut, runId)
    const plan = buildPlan(parsed, { outDir: baseOut, runDir, runId })
    const now = new Date().toISOString()
    const summary = report.buildSummary({runId, plan, git, runDir, outDir:baseOut,
      startedAt:now, finishedAt:now, requestedProfiles:[profile], exitCode:EXIT.BLOCKER,
      lifecycle:{public:{missingDependencies:[...new Set(missing)]}},
      uncoveredGates:plan.notSelected, reuse:null,
      stepResults:[{id:'dependencies',kind:'lifecycle',status:'BLOCKER',blocking:true,
        classification:CLASSIFICATION.ENVIRONMENT_LIMITATION,reasonCodes:['MISSING_DEPENDENCIES'],
        reason:missing.join(', '),argv:[],exitCode:null},
      ...plan.steps.map(step => baseStep(step,{status:STATUS.NOT_RUN,blocking:true,reasonCodes:['MISSING_DEPENDENCIES']}))]})
    fs.writeFileSync(path.join(runDir,'summary.json'),JSON.stringify(summary,null,2))
    fs.writeFileSync(path.join(runDir,'summary.md'),report.renderMarkdown(summary))
    log(report.renderMarkdown(summary))
    log(`summary: ${path.join(runDir,'summary.json')}`)
    return EXIT.BLOCKER
  }

  const runDir = createRunDir(baseOut, runId)
  const logDir = path.join(runDir, 'logs')
  let plan
  try {
    plan = buildPlan(parsed, { outDir: baseOut, runDir, runId })
  } catch (error) {
    // 计划无效：清理刚建的 run 目录，不留空产物
    try { fs.rmSync(runDir, { recursive: true, force: true }) } catch { /* ignore */ }
    throw error
  }
  const timeoutOverride = flags.timeout ? Number(flags.timeout) * 1000 : null
  if (timeoutOverride) for (const s of plan.steps) s.timeoutMs = timeoutOverride

  const reuse = loadReuse(plan.reuseFile)
  const stepResults = []
  const lifecycle = { public: {}, browser: browser?.name || null }
  let interrupted = false
  let service = null
  let currentChild = null
  let stopCurrent = null
  const startedAt = new Date().toISOString()

  const onSignal = () => {
    interrupted = true
    if (stopCurrent) stopCurrent()
    else if (currentChild && currentChild.pid) runner.killTree(currentChild.pid)
    if (service) service.stop()
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  const hasE2e = plan.steps.some((s) => s.kind === 'e2e')

  try {
    if (hasE2e) {
      if (flags.server) {
        service = await runner.probeBorrowedServer(flags.server, plan.steps.some(s => s.kind === 'e2e' && s.suite === 'catalog'))
      } else {
        const port = Number(flags.port || 5193)
        if (await runner.isPortInUse(port)) throw new runner.BlockerError('PORT_IN_USE', 'E2E port already occupied: ' + port, { port })
        service = {borrowed:false,port,url:'http://127.0.0.1:' + port,stop:()=>{}} // Playwright webServer owns and stops the managed service
      }
      lifecycle.public.service = {
        mode: service.borrowed ? 'borrowed' : 'managed',
        port: service.port || null,
        url: service.url,
        pid: service.pid || null,
        readyMs: service.readyMs || null,
        logPath: service.logPath || null
      }
    }

    for (const step of plan.steps) {
      if (interrupted) {
        stepResults.push(baseStep(step, { status: STATUS.NOT_RUN, classification: null, blocking: false, reasonCodes: ['INTERRUPTED'], reason: 'SIGINT' }))
        continue
      }
      const env = buildStepEnv(step, runDir, service)
      const fingerprint = reuse ? inputFingerprint(step, runDir, env) : null
      const reused = reuse && step.kind !== 'diff' ? reuse.map.get(step.id) : null
      if (reused && reused.exitCode === 0 && reused.inputFingerprint === fingerprint &&
          Array.isArray(reused.artifactFiles) && reused.artifactFiles.length &&
          reused.artifactFiles.every(a => a.hash && report.hashFile(a.path) === a.hash) &&
          (step.kind !== 'e2e' || (E2E_RECEIPTS[step.suite].every(name => reused.artifactFiles.some(a => path.basename(a.path) === name && report.parseBrowserReceipt(a.path, step.suite))) && reused.artifactFiles.some(a => path.basename(a.path) === 'playwright-' + step.suite + '.json' && report.parsePlaywrightJson(a.path, step.suite))))) {
        stepResults.push(
          baseStep(step, {
            status: STATUS.REUSED,
            classification: null,
            blocking: false,
            reasonCodes: ['REUSED'],
            reason: `复用 ${reuse.sourceRunId || reuse.source} 的实际命令与结果`,
            inputFingerprint: fingerprint,
            reusedFrom: reuse.sourceRunId || reuse.source,
            logPath: reused.logPath || null,
            receipt: reused.receipt || null,
            executedAt: reused.executedAt || null,
            artifactFiles: reused.artifactFiles, exitCode: reused.exitCode
          })
        )
        stepResults.at(-1).environment = reused.environment || null
        log(`REUSED ${step.kind}/${step.id}`)
        continue
      }

      log(`RUN ${step.kind}/${step.id} argv=${JSON.stringify(step.argv)}`)
      const result = await runner.spawnStep(step, { logDir, env, onChild: (c, stop) => { currentChild = c; stopCurrent = stop } })
      currentChild = step._child
      const item = finalizeStep(step, result, runDir, fingerprint)
      item.environment = Object.fromEntries(['TAURI_VERIFY_RUN_DIR','TAURI_VERIFY_BASE_URL','TAURI_VERIFY_PORT','TAURI_VERIFY_ACTION_TIMEOUT_MS','TAURI_VERIFY_COLD_TIMEOUT_MS','TAURI_VERIFY_SMOKE'].filter(key => env[key]).map(key => [key,env[key]]))
      stepResults.push(item)
      currentChild = null
      stopCurrent = null
      log(`${item.status} ${step.kind}/${step.id} exit=${result.exitCode ?? ''}${item.classification ? ` [${item.classification}]` : ''}`)
      if (['EPERM','EACCES'].includes(result.errorCode)) log(`权限或沙箱可能阻止了spawn：${result.errorCode}；核对日志与实际argv，在获准环境复跑同命令，不自动提权。`)

    }
  } catch (error) {
    if (error instanceof runner.BlockerError) {
      stepResults.push({
        id: 'lifecycle',
        kind: 'lifecycle',
        status: 'BLOCKER',
        blocking: true,
        exitCode: null,
        // BlockerError 的同名 OS 码不携带可核验 spawn 结果，不能单凭 code 推断来源。
        // 真正 spawn 结果由 classifyFailure 处理；依赖预检保留独立事实路径。
        classification: CLASSIFICATION.UNRESOLVED,
        reasonCodes: [error.code],
        reason: error.message,
        detail: error.detail,
        logPath: null,
        argv: []
      })
      log(`BLOCKER ${error.code}: ${error.message}`)
    } else {
      stepResults.push({ id: 'lifecycle', kind:'lifecycle', status:'BLOCKER', blocking:true, classification:CLASSIFICATION.UNRESOLVED, reasonCodes:['UNEXPECTED'], reason:String(error), argv:[] })
    }
  } finally {
    if (service) service.stop()
  }

  for (const step of plan.steps) if (!stepResults.some(r => r.id === step.id)) stepResults.push(baseStep(step, {status: STATUS.NOT_RUN, blocking:true,reasonCodes:['NOT_RUN']}))
  const exitCode = report.resolveExitCode(stepResults, { interrupted })
  const finishedAt = new Date().toISOString()
  const summary = report.buildSummary({
    runId,
    plan,
    stepResults,
    lifecycle,
    git,
    startedAt,
    finishedAt,
    outDir: baseOut,
    runDir,
    requestedProfiles: [profile],
    exitCode,
    reuse: reuse ? { source: reuse.source, sourceRunId: reuse.sourceRunId } : null,
    uncoveredGates: plan.notSelected
  })
  fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2))
  fs.writeFileSync(path.join(runDir, 'summary.md'), report.renderMarkdown(summary))

  if (exitCode === EXIT.PASS || exitCode === EXIT.VALIDATION_FAILURE) {
    // 正常退出：清理本 run 的 bundle/worker 临时文件（保留 summary/日志/receipt）
    for (const entry of fs.readdirSync(runDir)) {
      if (/-bundle\.cjs$|-worker\.cjs$/.test(entry)) {
        try { fs.rmSync(path.join(runDir, entry), { force: true }) } catch { /* ignore */ }
      }
    }
  }

  process.removeListener('SIGINT', onSignal)
  process.removeListener('SIGTERM', onSignal)
  log('')
  log(report.renderMarkdown(summary))
  log(`summary: ${path.join(runDir, 'summary.json')}`)
  return exitCode
}

/** `--out` 校验（复用 plan 层规则；dry-run 也需要）。 */
function prepareOutDir(flags) {
  // 与 plan.resolveOutDir 保持同一规则：此处只解析 base，不创建
  const UE = UsageError
  const input = flags.out
  const appRoot = APP_ROOT
  const resolved = input ? path.resolve(appRoot, input) : path.join(appRoot, '.agent', 'verify')
  if (input) {
    const rel = path.relative(appRoot, resolved)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new UE(2, `--out 越界：${input}`)
    if (['src', 'tests', 'tools'].some((p) => rel === p || rel.startsWith(`${p}${path.sep}`))) {
      throw new UE(2, `--out 不得指向 src/tests/tools：${input}`)
    }
    let ancestor = resolved
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor)
    const realRel = path.relative(fs.realpathSync(appRoot), fs.realpathSync(ancestor))
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) throw new UE(2, '--out symlink escapes app')
    if (fs.existsSync(resolved)) {
      if (!fs.statSync(resolved).isDirectory()) throw new UE(2, `--out 已存在且非目录：${input}`)
      if (fs.readdirSync(resolved).length > 0) throw new UE(2, `--out 已存在且非空：${input}`)
    }
  }
  let ancestor = resolved
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor)
  const realRel = path.relative(fs.realpathSync(appRoot), fs.realpathSync(ancestor))
  if (realRel.startsWith('..') || path.isAbsolute(realRel) || ['src','tests','tools'].some(p => realRel === p || realRel.startsWith(p+path.sep))) throw new UE(2, 'Output physical boundary mismatch')
  return resolved
}


run()
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    if (error instanceof UsageError) {
      process.stderr.write(`INVALID(${error.code}): ${error.message}\n`)
      process.exitCode = EXIT.USAGE
      return
    }
    process.stderr.write(`${error && error.stack ? error.stack : error}\n`)
    process.exitCode = EXIT.BLOCKER
  })
