'use strict'
/**
 * 参数解析、校验与「profile → 实际 argv 计划」构建。
 *
 * 只做解析/校验/展开；不启动子进程、不写磁盘（dry-run 与正式执行共用同一计划）。
 * 非法 profile / 未知参数 / 空 tests / 路径越界 / 未知 suite / 缺 baseline 一律 UsageError（退出 2）。
 */
const fs = require('node:fs')
const path = require('node:path')
const {
  APP_ROOT,
  PROFILES,
  E2E_SUITES,
  COLD_SUITES,
  PLAN_STEP_TYPES,
  TIMEOUTS,
  VITE_READY_TIMEOUT_MS,
  BROWSER_ACTION_TIMEOUT_MS,
  DEFAULT_E2E_PORT,
  BIN
} = require('./constants.cjs')

class UsageError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'UsageError'
    this.code = code
  }
}

const COMMON_FLAGS = new Set(['--dry-run', '--out', '--timeout'])
const PROFILE_FLAGS = {
  fast: new Set(),
  affected: new Set(['--tests', '--lint', '--cjs']),
  e2e: new Set(['--suite', '--port', '--server']),
  closeout: new Set(['--plan', '--reuse'])
}

/** app 根相对 POSIX 路径（vitest/eslint 选择器不接受反斜杠 glob）。 */
function relPosix(abs) {
  return path.relative(APP_ROOT, abs).replace(/\\/g, '/')
}

/** 归一化为 app 内绝对路径；越界（不在 appRoot 内）报 UsageError。 */
function resolveInsideApp(input, label) {
  if (typeof input !== 'string' || !input) throw new UsageError(2, `${label} 必须是非空路径`)
  const resolved = path.resolve(APP_ROOT, input)
  const rel = path.relative(APP_ROOT, resolved)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    // rel === '' 表示指向 app 根自身（不允许作为文件/目录选择）
    throw new UsageError(2, `${label} 越界或指向 app 根：${input}`)
  }
  let ancestor = resolved
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor)
  const real = fs.realpathSync(ancestor)
  const realRel = path.relative(fs.realpathSync(APP_ROOT), real)
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) throw new UsageError(2, `${label} 链接越界`)
  return resolved
}

/** 展开目录/文件选择为完整 tests 文件集合（去重、排序）；未知或空匹配报错。 */
function expandTestSelection(inputs) {
  const out = new Set()
  const e2eRoot = path.join(APP_ROOT, 'tests', 'e2e')
  const isE2e = file => file === e2eRoot || file.startsWith(e2eRoot + path.sep)
  for (const raw of inputs) {
    if (!raw) continue
    const abs = resolveInsideApp(raw, '--tests')
    if (!fs.existsSync(abs)) throw new UsageError(2, `--tests 路径不存在：${raw}`)
    if (isE2e(fs.realpathSync(abs))) throw new UsageError(2, 'Browser E2E requires pnpm exec playwright test or pnpm verify e2e')
    const stat = fs.statSync(abs)
    if (stat.isDirectory()) {
      const found = []
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory() && !isE2e(full)) walk(full)
          else if (entry.isFile() && entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.private.spec.ts')) found.push(full)
        }
      }
      walk(abs)
      if (found.length === 0) throw new UsageError(2, `--tests 目录无 *.spec.ts：${raw}`)
      for (const f of found) out.add(f)
    } else {
      if (abs.endsWith('.private.spec.ts')) throw new UsageError(2, 'Private evidence suites require pnpm test:private and DERATE_EVIDENCE_DIR')
      out.add(abs)
    }
  }
  if (out.size === 0) throw new UsageError(2, '--tests 为空：affected 必须显式选择范围')
  return [...out].sort()
}

/** 校验 lint/cjs 选择路径（存在且位于 app 内）。 */
function resolveExistingPaths(inputs, label) {
  const out = []
  for (const raw of inputs) {
    if (!raw) continue
    const abs = resolveInsideApp(raw, label)
    if (!fs.existsSync(abs)) throw new UsageError(2, `${label} 路径不存在：${raw}`)
    out.push(abs)
  }
  return out
}

/** 解析原始 argv → 结构化结果。 */
function parseArgs(argv) {
  const profile = argv[0]
  if (!profile) throw new UsageError(2, '缺少 profile；用法：pnpm verify <fast|affected|e2e|closeout> [flags]')
  if (profile === '--help' || profile === '-h' || profile === 'help') {
    return { help: true, profile: null, flags: {} }
  }
  if (!PROFILES.includes(profile)) {
    throw new UsageError(2, `未知 profile：${profile}（允许：${PROFILES.join(' / ')}）`)
  }
  const allowed = PROFILE_FLAGS[profile]
  const flags = {}
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) throw new UsageError(2, `未知位置参数：${token}`)
    const eq = token.indexOf('=')
    const name = eq >= 0 ? token.slice(0, eq) : token
    let value = eq >= 0 ? token.slice(eq + 1) : undefined
    if (!COMMON_FLAGS.has(name) && !allowed.has(name)) {
      throw new UsageError(2, `${profile} 不支持参数：${name}`)
    }
    if (name === '--dry-run') {
      if (eq >= 0) throw new UsageError(2, '--dry-run 不接受值')
      flags.dryRun = true
      continue
    }
    if (value === undefined) {
      value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new UsageError(2, `参数 ${name} 缺少值`)
      i += 1
    }
    if (!value) throw new UsageError(2, `参数 ${name} 值为空`)
    flags[name.slice(2)] = value
  }
  if (flags.timeout !== undefined && (!Number.isFinite(Number(flags.timeout)) || Number(flags.timeout) <= 0)) throw new UsageError(2, '--timeout 必须为正数')
  if (flags.port !== undefined && (!Number.isInteger(Number(flags.port)) || Number(flags.port) < 1 || Number(flags.port) > 65535)) throw new UsageError(2, '--port 必须为1–65535整数')
  if (flags.server) {
    let url
    try { url = new URL(flags.server) } catch { throw new UsageError(2, '--server URL非法') }
    if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new UsageError(2, '--server 必须为无额外路径/凭证的loopback HTTP origin')
  }
  return { help: false, profile, flags }
}

/** vitest 步骤的统一 argv（保留默认 reporter 日志并另存 JSON reporter 结果）。 */
function vitestArgv(selectors, jsonOutPath) {
  return [
    BIN.node,
    BIN.vitest,
    'run',
    ...selectors,
    '--reporter=default',
    '--reporter=json',
    `--outputFile=${jsonOutPath}`
  ]
}

/** 构建计划：纯函数，仅依赖 parsed + 文件系统读取（plan/reuse/package）。 */
function buildPlan(parsed, ctx) {
  const { profile, flags } = parsed
  const runDir = ctx.runDir
  const receiptPath = (name) => path.join(runDir, 'receipts', encodeURIComponent(name))
  const steps = []
  const notSelected = []
  let phase = null
  let frozenDocs = []
  let reuseFile = null

  if (profile === 'fast') {
    steps.push({
      id: 'tests:fast',
      kind: 'tests',
      argv: vitestArgv([], receiptPath('fast-vitest.json')),
      timeoutMs: TIMEOUTS.tests,
      jsonReceipt: receiptPath('fast-vitest.json')
    })
    notSelected.push('typecheck', 'lint', 'build', 'e2e', 'cold')
  } else if (profile === 'affected') {
    const testsRaw = (flags.tests || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (testsRaw.length === 0) throw new UsageError(2, 'affected 需要 --tests（显式选择范围）')
    const tests = expandTestSelection(testsRaw)
    steps.push({
      id: 'tests:affected',
      kind: 'tests',
      argv: vitestArgv(tests.map((t) => relPosix(t)), receiptPath('affected-vitest.json')),
      timeoutMs: TIMEOUTS.tests,
      jsonReceipt: receiptPath('affected-vitest.json'),
      selection: tests.map((t) => relPosix(t))
    })
    if (flags.lint) {
      const lintPaths = resolveExistingPaths(flags.lint.split(',').map((s) => s.trim()).filter(Boolean), '--lint')
      steps.push({
        id: 'lint:affected',
        kind: 'lint',
        argv: [BIN.node, BIN.eslint, ...lintPaths.map((p) => relPosix(p))],
        timeoutMs: TIMEOUTS.lint,
        selection: lintPaths.map((p) => relPosix(p))
      })
    } else {
      notSelected.push('lint')
    }
    if (flags.cjs) {
      const cjsPaths = resolveExistingPaths(flags.cjs.split(',').map((s) => s.trim()).filter(Boolean), '--cjs')
      for (const p of cjsPaths) {
        steps.push({
          id: `check:${path.basename(p)}`,
          kind: 'lint',
          argv: [BIN.node, '--check', relPosix(p)],
          timeoutMs: TIMEOUTS.lint
        })
      }
    }
  } else if (profile === 'e2e') {
    const suites = (flags.suite || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (suites.length === 0) throw new UsageError(2, 'e2e 需要 --suite（routing/workbench/catalog/locales/managed-mcp/material-diagnostics）')
    for (const s of suites) {
      if (!E2E_SUITES[s]) throw new UsageError(2, `未知 e2e suite：${s}（允许：${Object.keys(E2E_SUITES).join(',')}）`)
    }
    if (flags.server && flags.port) throw new UsageError(2, '--server 与 --port 互斥')
    for (const s of suites) {
      steps.push({
        id: `e2e:${s}`,
        kind: 'e2e',
        suite: s,
        argv: [BIN.node, BIN.playwright, 'test', '--project', s, '--reporter=list,json'],
        timeoutMs: TIMEOUTS.browserSuite
      })
    }
    notSelected.push('cold')
  } else if (profile === 'closeout') {
    if (!flags.plan) throw new UsageError(2, 'closeout 需要 --plan <phase-checks.json>')
    const planFile = resolveInsideApp(flags.plan, '--plan')
    if (!fs.existsSync(planFile)) throw new UsageError(2, `--plan 文件不存在：${flags.plan}`)
    let doc
    try {
      doc = JSON.parse(fs.readFileSync(planFile, 'utf8'))
    } catch (e) {
      throw new UsageError(2, `--plan 解析失败：${e.message}`)
    }
    if (!doc || !Array.isArray(doc.steps) || doc.steps.length === 0) {
      throw new UsageError(2, '--plan 缺少 steps 数组')
    }
    phase = doc.phase || null
    frozenDocs = Array.isArray(doc.frozenDocs) ? doc.frozenDocs : []
    if (flags.reuse) {
      reuseFile = resolveInsideApp(flags.reuse, '--reuse')
      if (!fs.existsSync(reuseFile)) throw new UsageError(2, `--reuse 文件不存在：${flags.reuse}`)
    }
    for (const [index, step] of doc.steps.entries()) {
      if (!step || typeof step !== 'object' || Array.isArray(step)) throw new UsageError(2, 'plan step 必须是对象')
      const type = step.type
      if (!PLAN_STEP_TYPES.includes(type)) {
        throw new UsageError(2, `plan.steps[${index}] 未知 step 类型：${type}（允许：${PLAN_STEP_TYPES.join(',')}）`)
      }
      steps.push(...buildCloseoutSteps(step, index, { receiptPath }))
    }
  }

  const identities = new Set()
  const commands = new Set()
  const uniqueSteps = steps.filter((step) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(step.id) || identities.has(step.id)) throw new UsageError(2, 'step id 非法或重复')
    identities.add(step.id)
    const command = JSON.stringify({ kind: step.kind, argv: step.argv.map(a => a.startsWith('--outputFile=') ? '--outputFile=<RECEIPT>' : a.replace(runDir, '<RUN>')), baseline: step.baseline })
    if (commands.has(command)) return false
    commands.add(command)
    return true
  })
  if (!uniqueSteps.length) throw new UsageError(2, '计划没有可执行步骤')
  const selectedKinds = new Set(uniqueSteps.map(s => s.kind))
  for (const kind of ['tests', 'typecheck', 'lint', 'build', 'e2e', 'cold', 'diff']) {
    if (!selectedKinds.has(kind) && !notSelected.includes(kind)) notSelected.push(kind)
  }
  return {
    profile,
    phase,
    frozenDocs,
    steps: uniqueSteps,
    notSelected,
    reuseFile,
    outDir: ctx.outDir,
    runDir,
    runId: ctx.runId
  }
}

/** 单个 closeout step → 已登记 argv 列表（禁止任意 shell 或脚本路径）。可展开为多个 step。 */
function buildCloseoutSteps(step, index, { receiptPath }) {
  for (const key of ['tests','paths']) if (step[key] !== undefined && (!Array.isArray(step[key]) || step[key].some(value => typeof value !== 'string'))) throw new UsageError(2, `${key} 必须为路径数组`)
  const allowed = {
    tests: ['id','type','mode','tests'], typecheck: ['id','type','target'], lint: ['id','type','paths'],
    build: ['id','type'], e2e: ['id','type','suite'], cold: ['id','type','suite'], diff: ['id','type']
  }[step.type]
  if (Object.keys(step).some(k => !allowed.includes(k))) throw new UsageError(2, 'step 含未知字段')
  const id = step.id || `${step.type}-${index}`
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new UsageError(2, 'step id 非法')
  if (step.type === 'tests') {
    if (step.mode && step.mode !== 'fast') throw new UsageError(2, 'tests.mode 只支持fast，局部测试使用tests数组')
    if (step.mode === 'fast') {
      return [{ id, kind: 'tests', argv: vitestArgv([], receiptPath(`${id}.json`)), timeoutMs: TIMEOUTS.tests, jsonReceipt: receiptPath(`${id}.json`) }]
    }
    const tests = expandTestSelection((step.tests || []).slice())
    return [{ id, kind: 'tests', argv: vitestArgv(tests.map((t) => relPosix(t)), receiptPath(`${id}.json`)), timeoutMs: TIMEOUTS.tests, jsonReceipt: receiptPath(`${id}.json`) }]
  }
  if (step.type === 'typecheck') {
    if (step.target === 'strict') return [{ id, kind: 'typecheck', argv: [BIN.node, '--max-old-space-size=4096', BIN.vueTsc, '--noEmit', '-p', 'tsconfig.json'], timeoutMs: TIMEOUTS.typecheck }]
    if (step.target === 'tools') return [{ id, kind: 'typecheck', argv: [BIN.node, '--max-old-space-size=4096', BIN.tscTools, '--noEmit', '-p', 'tsconfig.tools.json'], timeoutMs: TIMEOUTS.typecheck }]
    throw new UsageError(2, `typecheck step 需要 target=strict|tools：${id}`)
  }
  if (step.type === 'lint') {
    const paths = resolveExistingPaths((step.paths || []).slice(), 'lint.paths')
    if (paths.length === 0) throw new UsageError(2, `lint step 需要 paths：${id}`)
    return [{ id, kind: 'lint', argv: [BIN.node, BIN.eslint, ...paths.map((p) => relPosix(p))], timeoutMs: TIMEOUTS.lint }]
  }
  if (step.type === 'build') {
    return [{ id, kind: 'build', argv: [BIN.node, '--max_old_space_size=4096', BIN.vite, 'build', '--mode', 'tools'], timeoutMs: TIMEOUTS.build }]
  }
  if (step.type === 'e2e') {
    const suites = Array.isArray(step.suite) ? step.suite : [step.suite]
    for (const s of suites) if (!E2E_SUITES[s]) throw new UsageError(2, `e2e step 未知 suite：${s}`)
    return suites.map((s) => ({
      id: `${id}:${s}`,
      kind: 'e2e',
      suite: s,
      argv: [BIN.node, BIN.playwright, 'test', '--project', s, '--reporter=list,json'],
      timeoutMs: TIMEOUTS.browserSuite
    }))
  }
  if (step.type === 'cold') {
    const s = step.suite
    if (!COLD_SUITES[s]) throw new UsageError(2, `cold step 未知 suite：${s}`)
    return [{ id, kind: 'cold', suite: s, argv: [BIN.node, COLD_SUITES[s], s], timeoutMs: TIMEOUTS.cold }]
  }
  // diff：工作树与暂存区分别检查（原命令语义，argv 数组，无 shell）
  return [
    { id: `${id}:worktree`, kind: 'diff', argv: ['git', 'diff', '--check'], timeoutMs: TIMEOUTS.diff },
    { id: `${id}:cached`, kind: 'diff', argv: ['git', 'diff', '--cached', '--check'], timeoutMs: TIMEOUTS.diff }
  ]
}

function helpText() {
  return [
    '用法：pnpm verify <profile> [flags]',
    '',
    'profiles：',
    '  fast        vitest run 全部公开测试（另存 JSON reporter）',
    '  affected    --tests <csv|dir> [--lint <csv>] [--cjs <csv>] 仅执行显式选择范围',
    '  e2e         --suite <routing,workbench,catalog,locales,managed-mcp,material-diagnostics> [--port <p> | --server <url>]',
    '  closeout    --plan <phase-checks.json> [--reuse <prior-summary.json>]',
    '',
    '',
    '通用 flags：--dry-run  --out <dir>  --timeout <seconds>',
    '默认：端口 5193；tests/typecheck/lint/build 各 15min，browser suite 10min，cold 5min；',
    '运行目录 .agent/verify/<run-id>/；退出码 0=PASS 1=验证失败 2=参数无效 3=BLOCKER/环境 130=中断。'
  ].join('\n')
}

module.exports = {
  UsageError,
  parseArgs,
  buildPlan,
  helpText,
  expandTestSelection,
  vitestArgv,
  DEFAULT_E2E_PORT,
  VITE_READY_TIMEOUT_MS,
  BROWSER_ACTION_TIMEOUT_MS
}
