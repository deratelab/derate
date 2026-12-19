#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const frontendRoot = path.resolve(__dirname, '..', '..', '..')
const tsPath = path.join(frontendRoot, 'node_modules', 'typescript')
if (!fs.existsSync(tsPath)) {
  process.stderr.write('series-import CLI requires this project\'s node_modules/typescript\n')
  process.exit(3)
}

const ts = require(tsPath)
require.extensions['.ts'] = (mod, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  })
  mod._compile(output.outputText, filename)
}

// `src/**` 使用 `@/` 别名；workflow 需要加载既有 evaluator，这里补上别名解析。
const Module = require('node:module')
const originalResolveFilename = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    return originalResolveFilename.call(this, path.join(frontendRoot, 'src', request.slice(2)), ...rest)
  }
  return originalResolveFilename.call(this, request, ...rest)
}

/**
 * Git 边界（fail-closed）：
 * - `--base` 必须是当前 worktree 可解析的有效 commit；
 * - `--scope` 必须指向存在的目录；
 * - Git 查询错误必须传播，不得吞成「空 diff」后按 Level 1 放行。
 */
function gitRun(args) {
  const result = require('node:child_process').spawnSync('git', args, {
    cwd: frontendRoot,
    encoding: 'utf8'
  })
  if (result.error) throw new Error(`git ${args.join(' ')} 执行失败：${result.error.message}`)
  if (result.status !== 0) {
    const detail = String(result.stderr || '').trim().split('\n')[0] || `exit ${result.status}`
    throw new Error(`git ${args.join(' ')} 失败：${detail}`)
  }
  return String(result.stdout || '')
}

/** 校验 base 能解析为有效 commit；失败即报错（不得继续按 KNOWN 放行）。 */
function resolveBase(base) {
  try {
    return gitRun(['rev-parse', '--verify', `${base}^{commit}`]).trim()
  } catch (error) {
    throw new Error(`--base 不是有效基线 commit：${base}（${error instanceof Error ? error.message : String(error)}）`)
  }
}

/** scope 必须存在；绝对路径归一为仓库相对路径。 */
function resolveScope(scope) {
  const requested = path.resolve(frontendRoot, scope)
  if (!fs.existsSync(requested) || !fs.statSync(requested).isDirectory()) {
    throw new Error(`--scope 目录不存在：${scope}`)
  }
  const relative = path.relative(frontendRoot, requested).replace(/\\/g, '/')
  if (relative.startsWith('..')) throw new Error(`--scope 必须位于 frontend-tauri 内：${scope}`)
  return relative
}

/**
 * `git diff --name-only <base>` + 相关未跟踪文件，再按 scope 收敛。
 * 注意：这里只做「范围收敛」；被 recipe 实际消费的依赖由 run.ts 恒并集补回，
 * 因此用户声明不能抹去必需变更。
 */
/**
 * Git 从仓库根返回路径（可能带 `frontend-tauri/` 前缀），而消费依赖是 frontend-tauri 相对路径。
 * 统一口径后再比较，避免同一文件因前缀不同而被判为未变。
 */
function canonicalRepoPath(file) {
  const normalized = file.replace(/\\/g, '/')
  return normalized.startsWith('frontend-tauri/') ? normalized.slice('frontend-tauri/'.length) : normalized
}

function changedFilesSince(base, scopePrefix) {
  const tracked = gitRun(['diff', '--name-only', base]).split('\n')
  const untracked = gitRun(['ls-files', '--others', '--exclude-standard']).split('\n')
  const all = [...tracked, ...untracked]
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(canonicalRepoPath)


  if (!scopePrefix) return all
  return all.filter((file) => {
    const normalized = file.replace(/\\/g, '/')
    return (
      normalized === scopePrefix ||
      normalized.startsWith(scopePrefix + '/') ||
      normalized.includes('/' + scopePrefix + '/')
    )
  })
}

function currentHead() {
  try {
    return require('node:child_process')
      .execFileSync('git', ['rev-parse', 'HEAD'], { cwd: frontendRoot, encoding: 'utf8' })
      .trim()
  } catch {
    return null
  }
}

/** 显式 catalog JSON：缺省为空输入，不隐式读取任何源码或测试 fixture。 */
function readCatalogEntries(file) {
  if (!file) return []
  const parsed = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), String(file)), 'utf8'))
  if (!Array.isArray(parsed)) throw new Error('--catalog 必须是 PartDatabaseEntry JSON 数组')
  return parsed
}

function parseArgs(argv) {
  const commands = ['prepare', 'source-batch', 'catalog-batch', 'workflow']
  if (!commands.includes(argv[0])) {
    return {
      error:
        'usage: series-import prepare --manifest <path> --out <directory> [--catalog <json>] | source-batch --profile <id> --out <directory> | catalog-batch --profile <id> --out <directory> [--supplements <path>] [--catalog <json>] | workflow --input <recipe.json> --base <commit> --out <directory> [--scope <dir>] [--catalog <json>]'
    }
  }
  const command = argv[0]
  const options = {}
  for (let index = 1; index < argv.length; index += 1) {
    const key = argv[index]
    const allowedKeys =
      command === 'prepare'
        ? ['--manifest', '--out', '--catalog']
        : command === 'catalog-batch'
          ? ['--profile', '--out', '--supplements', '--catalog']
          : command === 'workflow'
            ? ['--input', '--base', '--out', '--scope', '--catalog']
            : ['--profile', '--out']
    if (!allowedKeys.includes(key)) return { error: `unsupported argument: ${key}` }
    if (options[key] || !argv[index + 1] || argv[index + 1].startsWith('--')) return { error: `missing or duplicate value for ${key}` }
    options[key] = argv[index + 1]
    index += 1
  }
  const primaryKey = command === 'prepare' ? '--manifest' : command === 'workflow' ? '--input' : '--profile'
  if (!options[primaryKey] || !options['--out']) return { error: primaryKey + ' and --out are required' }
  return { command, options }
}

const parsed = parseArgs(process.argv.slice(2))
if (parsed.error) {
  process.stderr.write(`${parsed.error}\n`)
  process.exit(2)
}

try {
  // 统一维护入口：编排已有能力并产出一次维护账单（不写 catalog）。
  if (parsed.command === 'workflow') {
    const workflow = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'workflow', 'run.ts'))
    const recipePath = path.resolve(process.cwd(), parsed.options['--input'])
    const outputDirectory = path.resolve(process.cwd(), parsed.options['--out'])
    const report = workflow.runWorkflow({
      frontendRoot,
      recipePath,
      outputDirectory,
      catalogEntries: readCatalogEntries(parsed.options['--catalog']),
      base: parsed.options['--base'] ? String(parsed.options['--base']) : null,
      changedFiles: parsed.options['--base']
        ? changedFilesSince(
            resolveBase(String(parsed.options['--base'])),
            resolveScope(
              parsed.options['--scope']
                ? String(parsed.options['--scope'])
                : path.dirname(path.relative(frontendRoot, recipePath))
            )
          )
        : [],
      // 未收敛的完整 diff：只用于判定「被消费依赖是否真的变了」（风险升级），
      // 不影响用户声明范围本身。
      fullChangedFiles: parsed.options['--base']
        ? changedFilesSince(resolveBase(String(parsed.options['--base'])), null)
        : [],
      head: currentHead()
    })
    process.stdout.write(
      `${JSON.stringify({
        status: report.status,
        level: report.level.level,
        scope: report.level.scope,
        seriesKey: report.native.seriesKey,
        oracle: report.oracle ? report.oracle.counts : null,
        proposal: report.proposal.counts,
        evaluator: report.evaluator,
        gaps: report.gaps
      })}\n`
    )
    process.exit(report.status === 'PASS' ? 0 : report.status === 'BLOCKED' ? 1 : 2)
  }

  // SC-3：SC-2 source batch 的 confirmed 子集 → 确定性 catalog proposal（applied:false）。
  // 与 source-batch 分开：source-batch 仍只交付来源侧产物，不得生成 catalog proposal。
  if (parsed.command === 'catalog-batch') {
    const scienticProposal = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'scientic-catalog-proposal.ts'))
    const catalogEntries = readCatalogEntries(parsed.options['--catalog'])
    if (parsed.options['--profile'] !== scienticProposal.SCIENTIC_PROFILE_ID) {
      throw new Error(`unsupported catalog-batch profile: ${parsed.options['--profile']}`)
    }
    // 补充来源是**显式输入**：不传 `--supplements` 时完全不启用（输出与基线逐字节一致）。
    const supplements = []
    if (parsed.options['--supplements']) {
      const fieldDefaultsOverride = require(path.join(
        frontendRoot,
        'tools',
        'part-number-series-import',
        'field-defaults-override.ts'
      ))
      supplements.push(fieldDefaultsOverride.loadSupplement(frontendRoot, parsed.options['--supplements']))
    }
    const proposal = scienticProposal.buildScienticCatalogProposal(frontendRoot, catalogEntries, { supplements })
    const outputDirectory = path.resolve(process.cwd(), parsed.options['--out'])
    fs.mkdirSync(outputDirectory, { recursive: true })
    fs.writeFileSync(path.join(outputDirectory, 'catalog-proposal.json'), `${JSON.stringify(proposal, null, 2)}\n`, 'utf8')
    process.stdout.write(
      `${JSON.stringify({
        status: proposal.sourceStatus,
        applied: proposal.applied,
        sourceFingerprint: proposal.sourceFingerprint,
        supplements: supplements.map((item) => item.supplementId),
        summary: proposal.counts,
        packageDefaults: proposal.packageDefaults ? proposal.packageDefaults.totals : null
      })}\n`
    )
    process.exit(0)
  }

  if (parsed.command === 'source-batch') {
    const sourceBatch = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'source-batch.ts'))
    const adapter = sourceBatch.sourceBatchAdapterByProfile(parsed.options['--profile'])
    if (!adapter) throw new Error(`unsupported source-batch profile: ${parsed.options['--profile']}`)
    const output = adapter.prepare(frontendRoot)
    const outputDirectory = path.resolve(process.cwd(), parsed.options['--out'])
    fs.mkdirSync(outputDirectory, { recursive: true })
    fs.writeFileSync(path.join(outputDirectory, 'source-contract.json'), `${JSON.stringify(output.contract, null, 2)}\n`, 'utf8')
    fs.writeFileSync(path.join(outputDirectory, 'source-corpus.json'), `${JSON.stringify(output.corpus, null, 2)}\n`, 'utf8')
    fs.writeFileSync(path.join(outputDirectory, 'import-report.json'), `${JSON.stringify(output.report, null, 2)}\n`, 'utf8')
    process.stdout.write(`${JSON.stringify({ status: output.status, fingerprint: output.fingerprint, summary: output.summary })}\n`)
    process.exit(output.status === 'BLOCKED' ? 1 : 0)
  }

  const tooling = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'prepare.ts'))
  const manifestPath = path.resolve(process.cwd(), parsed.options['--manifest'])
  const outputDirectory = path.resolve(process.cwd(), parsed.options['--out'])
  const input = tooling.readManifestFile(manifestPath)
  const prepared = tooling.prepareSeriesImport(input, frontendRoot)
  fs.mkdirSync(outputDirectory, { recursive: true })
  fs.writeFileSync(path.join(outputDirectory, 'normalized-manifest.json'), `${JSON.stringify(prepared.normalizedManifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(outputDirectory, 'import-report.json'), `${JSON.stringify(prepared.report, null, 2)}\n`, 'utf8')

  // SI-3：confirmed set → catalog 差分。只读 catalog（不写源码），按 seriesKey 取对应 adapter。
  const adapters = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'adapters', 'index.ts'))
  const catalogProposal = require(path.join(frontendRoot, 'tools', 'part-number-series-import', 'catalog-proposal.ts'))
  const catalogEntries = readCatalogEntries(parsed.options['--catalog'])
  const adapter = adapters.adapterBySeriesKey(prepared.normalizedManifest.seriesKey)
  let proposalCounts = null
  if (adapter) {
    const proposal = catalogProposal.buildCatalogProposal([
      { adapter, report: prepared.report, existingEntries: catalogEntries }
    ])
    fs.writeFileSync(path.join(outputDirectory, 'catalog-proposal.json'), `${JSON.stringify(proposal, null, 2)}\n`, 'utf8')
    proposalCounts = proposal.counts
  }
  process.stdout.write(`${JSON.stringify({ status: prepared.report.status, manifestFingerprint: prepared.report.manifestFingerprint, catalogProposal: proposalCounts })}\n`)
  process.exit(prepared.report.status === 'BLOCKED' ? 1 : 0)
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(2)
}
