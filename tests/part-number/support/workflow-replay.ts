import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { historicalCatalogPath } from './historical-reference-catalog'
import {
  EXTERNAL_EVIDENCE_SHA256,
  EXTERNAL_REPLAY_SHA256,
  isExternalReplayFile,
  readReplayFile
} from '../../../tools/part-number-series-import/evidence-paths'

export const frontendRoot = path.resolve(__dirname, '../../..')
const cliPath = path.resolve(frontendRoot, 'tools', 'part-number-series-import', 'cli', 'series-import.cjs')
export const FIXTURES = path.resolve(
  frontendRoot,
  'docs/maintenance/evidence/part-number/series-import/workflow-fixtures'
)
export const CASE_A = path.join(FIXTURES, 'samsung-cl-level1')
export const CASE_B = path.join(FIXTURES, 'ccttc-tcc-level2')
// 由本例的本地 Git 模板解析基线，不依赖外部历史。
export const BASE = 'ISOLATED_WORKFLOW_BASELINE'

// 每种排除范围只初始化一次模板，模板不执行 CLI。每例独占 clone 和输出目录。
const templates = new Map<string, Readonly<Repository>>()
// Windows can briefly keep a just-closed Git or CLI file pending deletion.
function removeWorkspace(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

afterAll(() => {
  for (const { root } of templates.values()) removeWorkspace(root)
  templates.clear()
})

export interface WorkflowReportLite {
  status: string
  binding: {
    changedFiles: string[]
    semanticFingerprint: string
    fingerprintInputs: Array<{ name: string; digest: string; status: string; files?: string[] }>
  }
  level: {
    level: number | null
    scope: string
    coreFiles: string[]
    configFiles: string[]
    checks: { completed: string[]; pending: string[] }
  }
  oracle: { passed: boolean; counts: Record<string, number> } | null
  parser: { checked: number; parsed: number; mismatches: string[]; notApplicable: string | null } | null
  evaluator: { checked: number; matched: number } | null
}

interface Repository {
  root: string
  baseline: string
}

function gitIsolated(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

function isExcludedPath(relative: string, excludedRelatives: readonly string[]): boolean {
  return excludedRelatives.some(item => relative === item || relative.startsWith(item + '/'))
}

// Only verified replay copies use the current rule locations.
export function replayRulePath(adapterPath: string): string {
  const prefix = 'src/data/part-number/rules/'
  if (!adapterPath.startsWith(prefix)) return adapterPath
  const rule = adapterPath.slice(prefix.length)
  return 'src/domain/part-number/rules/' + (rule === 'inductor/scientic-skfb.ts' ? 'inductor/scientic-skfb.definitions.ts' : rule)
}

function replayInput(relative: string): Buffer {
  const bytes = readReplayFile(relative, process.env, frontendRoot)
  if (!relative.endsWith('.series-config.json')) return bytes
  const config = JSON.parse(bytes.toString('utf8'))
  const binding = config.runtimeBinding
  binding.adapterPath = replayRulePath(binding.adapterPath)
  return Buffer.from(JSON.stringify(config))
}

function writeVerifiedReplayFiles(root: string, filter: (relative: string) => boolean): number {
  let written = 0
  for (const relative of Object.keys(EXTERNAL_REPLAY_SHA256)) {
    if (!filter(relative)) continue
    const target = path.join(root, ...relative.split('/'))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, replayInput(relative))
    written += 1
  }
  return written
}

function templateFor(exclude: string[]): Readonly<Repository> {
  const key = JSON.stringify(exclude)
  const existing = templates.get(key)
  if (existing) return existing
  const root = mkdtempSync(path.join(tmpdir(), 'series-import-template-'))
  try {
    const excludedRelatives = exclude.map(item => item.replace(/\\/g, '/').replace(/\/+$/, ''))
    const excluded = new Set(exclude.map(item => path.toNamespacedPath(path.join(frontendRoot, item))))
    for (const entry of ['src', 'tools']) {
      cpSync(path.join(frontendRoot, entry), path.join(root, entry), {
        recursive: true,
        filter(file) {
          const namespaced = path.toNamespacedPath(file)
          const relative = path.relative(path.toNamespacedPath(frontendRoot), namespaced).split(path.sep).join('/')
          return !excluded.has(namespaced) &&
            !isExcludedPath(relative, excludedRelatives) &&
            !Object.prototype.hasOwnProperty.call(EXTERNAL_EVIDENCE_SHA256, relative)
        }
      })
    }
    // Only verified replay manifests/configs/fixtures enter the isolated Git template.
    // Raw PDFs, JSONL transcripts and signed governance artifacts remain read-only under DERATE_EVIDENCE_DIR.
    writeVerifiedReplayFiles(root, relative => !isExcludedPath(relative, excludedRelatives))
    for (const item of exclude) {
      if (existsSync(path.join(root, item))) throw new Error('模板错误包含待新增的输入 ' + item)
    }
    cpSync(path.join(frontendRoot, 'package.json'), path.join(root, 'package.json'))
    cpSync(path.join(frontendRoot, '.gitignore'), path.join(root, '.gitignore'))
    gitIsolated(root, ['init', '-q'])
    gitIsolated(root, ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', 'add', '-A'])
    gitIsolated(root, ['-c', 'user.email=isolated@fixture.local', '-c', 'user.name=isolated-fixture',
      '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'baseline: stable workflow snapshot'])
    // 将大量 loose objects 打包一次，独立 clone 不需要逐个复制对象文件。
    gitIsolated(root, ['repack', '-adq'])
    const template = Object.freeze({ root, baseline: gitIsolated(root, ['rev-parse', 'HEAD']).trim() })
    templates.set(key, template)
    return template
  } catch (error) {
    removeWorkspace(root)
    throw error
  }
}

export function recipeAt(dir: string, name: string): string {
  return path.join(dir, name)
}

export function jsonOf<T>(file: string): T {
  const relative = path.relative(frontendRoot, file).split(path.sep).join('/')
  if (!relative.startsWith('..') && !path.isAbsolute(relative) && isExternalReplayFile(relative)) {
    return JSON.parse(replayInput(relative).toString('utf8')) as T
  }
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

interface CleanupOwner {
  onTestFinished(cleanup: () => void): void
}

export interface IsolatedFixture extends Repository {
  temporaryDirectory: () => string
  materialise: (relative: string) => void
}

/** 每例持有自己的 clone、变异副本和清理回调，失败时也只释放本例资源。 */
export function workflowWorkspace({ onTestFinished }: CleanupOwner) {
  const copies: string[] = []
  let replay: IsolatedFixture | undefined

  function temporaryDirectory(): string {
    const directory = mkdtempSync(path.join(tmpdir(), 'series-import-workflow-'))
    onTestFinished(() => removeWorkspace(directory))
    return directory
  }

  function inputRelative(value: string): string {
    const base = replay && value.startsWith(replay.root + path.sep) ? replay.root : frontendRoot
    return path.relative(base, value)
  }

  function buildIsolatedFixture(exclude: string[]): IsolatedFixture {
    for (const item of exclude) {
      const normalized = path.normalize(item)
      if (path.isAbsolute(item) || normalized === '..' || normalized.startsWith('..' + path.sep)) {
        throw new Error('排除范围必须位于仓库内')
      }
    }
    const template = templateFor(exclude)
    const root = temporaryDirectory()
    gitIsolated(root, [
      'clone', '-q', '--no-hardlinks', '-c', 'core.autocrlf=false',
      '-c', 'core.safecrlf=false', template.root, '.'
    ])
    // Git 不跟踪空目录。排除唯一配置文件后仍应保留 registry 的 scope。
    for (const item of exclude) mkdirSync(path.dirname(path.join(root, item)), { recursive: true })
    symlinkSync(path.join(frontendRoot, 'node_modules'), path.join(root, 'node_modules'), 'junction')
    const dirty = gitIsolated(root, ['status', '--porcelain']).trim()
    if (dirty !== '') throw new Error('isolated fixture 基线不干净：' + dirty)
    function materialise(relative: string): void {
      if (!exclude.includes(relative)) throw new Error('仅可补入本仓库排除的输入')
      const normalized = relative.replace(/\\/g, '/').replace(/\/+$/, '')
      const written = writeVerifiedReplayFiles(root, item => item === normalized || item.startsWith(normalized + '/'))
      if (written > 0) return
      cpSync(path.join(frontendRoot, relative), path.join(root, relative), { recursive: true })
    }
    return { root, baseline: template.baseline, temporaryDirectory, materialise }
  }

  function replayFixture(): IsolatedFixture {
    if (!replay) {
      const inputs = ['tools/part-number-series-import', inputRelative(FIXTURES).split(path.sep).join('/')]
      replay = buildIsolatedFixture(inputs)
      for (const relative of inputs) replay.materialise(relative)
    }
    return replay
  }

  function fixtureCopy(source: string): string {
    // 在本例仓内保持相同目录深度，recipe 相对引用仍指向本例的隔离证据。
    const fixture = replayFixture()
    const parent = path.join(fixture.root, inputRelative(FIXTURES))
    const target = mkdtempSync(path.join(parent, 'case-'))
    const resolvedSource = source.startsWith(frontendRoot + path.sep)
      ? path.join(fixture.root, inputRelative(source))
      : source
    cpSync(resolvedSource, target, { recursive: true })
    copies.push(realpathSync(target))
    return target
  }

  function editJson(file: string, mutate: (value: Record<string, unknown>) => void): void {
    const target = realpathSync(file)
    if (!copies.some(dir => target.startsWith(dir + path.sep))) {
      throw new Error('只允许修改本用例的夹具副本')
    }
    const value = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>
    mutate(value)
    writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  }

  function runCli(
    args: string[],
    prepare?: (root: string) => void
  ): { status: number; stdout: string; stderr: string } {
    const fixture = replayFixture()
    if (['workflow', 'catalog-batch', 'prepare'].includes(args[0]) && !args.includes('--catalog')) {
      args = [...args, '--catalog', historicalCatalogPath()]
    }
    const isolatedArgs = args.map(arg => arg === BASE ? fixture.baseline :
      arg.startsWith(frontendRoot + path.sep) ? path.join(fixture.root, inputRelative(arg)) : arg)
    // 允许调用方在隔离仓库的副本上做变异，真实仓库与证据目录保持只读。
    prepare?.(fixture.root)
    try {
      const stdout = execFileSync(process.execPath, [path.join(fixture.root, inputRelative(cliPath)), ...isolatedArgs], { cwd: fixture.root, encoding: 'utf8' })
      return { status: 0, stdout, stderr: '' }
    } catch (error) {
      const failure = error as { status?: number; stdout?: string; stderr?: string }
      return { status: failure.status ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
    }
  }

  return { temporaryDirectory, buildIsolatedFixture, inputRelative, fixtureCopy, editJson, runCli }
}

// 仅无变异、参数相同的检查共享真实 CLI 的不可变报告文本。
// 每次读取都重新解析。变异、双次回放和逐文件探针始终直接启动 CLI。
function reportReader(args: string[]) {
  let snapshot: Readonly<{ status: number; text: string }> | undefined
  return function readReport<T>(context: CleanupOwner) {
    if (!snapshot) {
      const { temporaryDirectory, runCli } = workflowWorkspace(context)
      const out = temporaryDirectory()
      const result = runCli(['workflow', ...args, '--out', out])
      snapshot = Object.freeze({
        status: result.status,
        text: readFileSync(path.join(out, 'workflow-report.json'), 'utf8')
      })
    }
    return { status: snapshot.status, report: JSON.parse(snapshot.text) as T }
  }
}

export const readIncrement = reportReader([
  '--input', path.join(CASE_A, 'recipe.level1-increment.json'), '--base', BASE,
  '--scope', path.relative(frontendRoot, path.join(CASE_A, 'increment'))
])
export const readBatch = reportReader([
  '--input', path.join(FIXTURES, 'batch-compat', 'recipe.batch.json'), '--base', BASE
])
