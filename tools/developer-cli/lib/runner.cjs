'use strict'
/**
 * 进程生命周期：argv 数组 spawn（禁 shell）、deadline、Windows PID 树清理、
 * 端口/借用服务和依赖探测。自管服务生命周期由 Playwright webServer 提供。
 *
 * 只负责传输与生命周期；不解释业务输出、不改断言。所有临时资源仅限本次 run。
 */
const fs = require('node:fs')
const net = require('node:net')
const http = require('node:http')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { APP_ROOT, BROWSER_ACTION_TIMEOUT_MS } = require('./constants.cjs')

class BlockerError extends Error {
  constructor(code, message, detail) {
    super(message)
    this.name = 'BlockerError'
    this.code = code
    this.detail = detail || null
  }
}

/** 安全文件名。 */
function safeId(id) {
  return encodeURIComponent(id)
}

/** 停止进程树（仅限本 run 创建的子进程；Windows 用 taskkill /T，POSIX 用进程组）。 */
function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      if (result.status !== 0) process.kill(pid)
    } catch { /* ignore */ }
  } else {
    try { process.kill(-pid, 'SIGTERM') } catch { /* ignore */ }
    try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ }
  }
}

/** POSIX fallback: include only currently owned descendants, even if detached. */
function killOwnedTree(pid) {
  if (!pid || process.platform === 'win32') return killTree(pid)
  const result = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 })
  if (result.status === 0) {
    const rows = result.stdout.trim().split(/\r?\n/).map(line => line.trim().split(/\s+/).map(Number))
    const children = parent => rows.filter(row => row[1] === parent && row[0] > 1).map(row => row[0])
    const stopChildren = parent => {
      for (const child of children(parent)) {
        stopChildren(child)
        try { process.kill(child, 'SIGKILL') } catch { /* exited */ }
      }
    }
    stopChildren(pid)
  }
  // This path runs only after the normal SIGINT teardown's ten-second grace.
  try { process.kill(-pid, 'SIGKILL') } catch { /* process group already exited */ }
  try { process.kill(pid, 'SIGKILL') } catch { /* runner already exited */ }
}

/**
 * 执行单个 step。
 * @returns {{status:string, exitCode:number|null, signal:string|null, errorCode:string|null,
 *   timedOut:boolean, durationMs:number, logPath:string, argv:string[]}}
 */
function spawnStep(step, { cwd = APP_ROOT, env = process.env, logDir, onChild = () => {} }) {
  fs.mkdirSync(logDir, { recursive: true })
  const logPath = path.join(logDir, `${safeId(step.id)}.log`)
  const fd = fs.openSync(logPath, 'w')
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let child
    let timer
    let escalation
    let stopping = false
    try {
      child = spawn(step.argv[0], step.argv.slice(1), {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      fs.writeSync(fd, `spawn error: ${error.code || ''} ${error.message}\n`)
      finish({ errorCode: error.code || 'SPAWN_ERROR', exitCode: null, signal: null })
      return
    }
    child.stdout.on('data', (chunk) => fs.writeSync(fd, chunk))
    child.stderr.on('data', (chunk) => fs.writeSync(fd, chunk))
    const stop = () => {
      if (settled || stopping) return
      stopping = true
      if (step.kind === 'e2e' && process.platform !== 'win32') {
        // Playwright owns detached webServer children. Its SIGINT handler runs
        // the normal webServer teardown before exit; SIGTERM would bypass it.
        try { child.kill('SIGINT') } catch { /* already exited */ }
        escalation = setTimeout(() => { killOwnedTree(child.pid) }, 10_000)
      } else killTree(child.pid)
    }
    onChild(child, stop)
    timer = setTimeout(() => {
      timedOut = true
      stop()
    }, step.timeoutMs)
    child.on('error', (error) => {
      if (settled) return
      fs.writeSync(fd, `spawn error: ${error.code || ''} ${error.message}\n`)
      finish({ errorCode: error.code || 'SPAWN_ERROR', exitCode: null, signal: null })
    })
    child.on('close', (code, signal) => {
      if (settled) return
      finish({ errorCode: null, exitCode: code, signal })
    })
    function finish(extra) {
      settled = true
      clearTimeout(timer)
      clearTimeout(escalation)
      try { fs.closeSync(fd) } catch { /* ignore */ }
      resolve({ status: null, timedOut, durationMs: Date.now() - started, logPath, argv: step.argv, ...extra })
    }
    step._child = child
  })
}

/** 探测端口是否被占用（TCP 连接探测，能发现 0.0.0.0 通配监听者）。 */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (val) => { socket.destroy(); resolve(val) }
    socket.setTimeout(1500)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function httpGet(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ statusCode: res.statusCode, body }))
    })
    req.on('timeout', () => { req.destroy(); resolve({ statusCode: 0, body: '' }) })
    req.on('error', () => resolve({ statusCode: 0, body: '' }))
  })
}

/**
 * 借用外部 loopback server：核对页面响应与「同树消费模块」结构绑定。
 * 无法证明同树 → BLOCKER（不下载/不模拟）。
 */
async function probeBorrowedServer(baseUrl, needsCatalog = false) {
  let parsed
  try { parsed = new URL(baseUrl) } catch { throw new BlockerError('SERVER_URL_INVALID', `--server 非法 URL：${baseUrl}`) }
  const host = parsed.hostname
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    throw new BlockerError('SERVER_NOT_LOOPBACK', `--server 必须是 loopback：${baseUrl}`)
  }
  const page = await httpGet(`${baseUrl.replace(/\/$/, '')}/tools/part-number-routing/browser.html`, 5000)
  if (page.statusCode !== 200) throw new BlockerError('SERVER_NOT_READY', `借用服务页面不可用：${page.statusCode}`, { baseUrl })
  if (needsCatalog) {
    // Vite SPA fallback can return the main page with HTTP 200 for a missing entry.
    for (const [url, modulePath] of [
      ['/tools/part-number-routing/workbench.html', '/tools/part-number-routing/verify-browser-workbench-entry.ts'],
      ['/workbench-validation.html', '/src/app/validation/main.ts']
    ]) {
      const entry = await httpGet(new URL(url, baseUrl).href, 5000)
      if (entry.statusCode !== 200 || !entry.body.includes(`src="${modulePath}"`)) {
        throw new BlockerError('SERVER_NOT_READY', `借用服务缺少器件库验证入口 ${url}`, { baseUrl })
      }
    }
  }
  // Bind the served source to the current material application service in this worktree.
  const marker = await httpGet(`${baseUrl.replace(/\/$/, '')}/@fs/${APP_ROOT.replace(/\\/g, '/')}/src/features/materials/application-service.ts?raw`, 5000)
  // Vite 返回转译模块；比较实际相同文件内容，而不是所有worktree共用的结构标记。
  const localSource = fs.readFileSync(path.join(APP_ROOT, 'src/features/materials/application-service.ts'), 'utf8')
  const rawExport = marker.body.match(/^export default ("(?:\\.|[^"\\])*")/)
  let servedSource = null
  try { servedSource = rawExport ? JSON.parse(rawExport[1]) : null } catch { /* 无可验证源码 */ }
  const bound = marker.statusCode === 200 && servedSource === localSource
  if (!bound) {
    throw new BlockerError('SERVER_TREE_UNPROVEN', '借用服务无法绑定当前绝对worktree路径与实际源码内容', { baseUrl })
  }
  return { url: baseUrl, readyUrl: `${baseUrl.replace(/\/$/, '')}/tools/part-number-routing/browser.html`, borrowed: true, stop: () => {} }
}

/** 解析直接依赖：优先 require.resolve（pnpm 提升），否则回退 node_modules 路径。 */
function resolveDependency(spec) {
  if (spec.startsWith('node_modules/') || spec.startsWith('./') || path.isAbsolute(spec)) {
    return fs.existsSync(path.join(APP_ROOT, spec)) ? path.join(APP_ROOT, spec) : null
  }
  try {
    return require.resolve(spec, { paths: [APP_ROOT] })
  } catch {
    return null
  }
}

/** 检查必需依赖，返回缺失清单。 */
function missingDependencies(required) {
  return required.filter((spec) => resolveDependency(spec) === null)
}


module.exports = {
  BlockerError,
  safeId,
  killTree,
  spawnStep,
  isPortInUse,
  httpGet,
  probeBorrowedServer,
  resolveDependency,
  missingDependencies,
  BROWSER_ACTION_TIMEOUT_MS
}
