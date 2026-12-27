import path from 'node:path'
import { historicalCatalogPath } from '../support/historical-reference-catalog'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import {
  jsonOf,
  type WorkflowReportLite,
  type IsolatedFixture,
  workflowWorkspace
} from '../support/workflow-replay'

/** V2 workflow decoder/evaluator dependencies whose bytes must affect the semantic fingerprint. */
const MATERIAL_DEPENDENCY_PROBES = [
  'tools/part-number-series-import/evidence-paths.ts',
  'src/features/catalog-records/local-catalog.ts',
  'src/features/catalog-records/local-catalog-projection.ts',
  'src/features/catalog-records/verification.ts',
  'src/domain/part-number/category-labels.ts',
  'src/domain/part-number/categories/resistor/gr-voltage-table.ts',
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/domain/part-number/rule-core/business-assets.ts',
  'src/domain/part-number/rule-core/descriptions.ts',
  'src/domain/part-number/rule-core/index.ts',
  'src/domain/part-number/categories/inductor/dcr.ts',
  'src/domain/part-number/categories/inductor/spec.ts',
  'src/shared/catalog/index.ts',
  'src/shared/units/index.ts',
  'src/shared/immutable/index.ts',
  'src/domain/part-number/rule-core/business-identities.ts',
  'src/features/materials/part-number/candidate-sources.ts',
  'src/features/materials/part-number/candidate-evaluation.ts',
  'src/domain/part-number/candidate-facts.ts',
  'src/domain/part-number/categories/resistor/semantics.ts',
  'src/domain/part-number/categories/inductor/semantics.ts',
  'src/domain/part-number/categories/mlcc/semantics.ts',
  'src/domain/part-number/manufacturer-policy.ts',
  'src/domain/part-number/rules/mlcc/samsung.definitions.ts',
  'src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts',
  'src/domain/part-number/rules/mlcc/cctc-tcc-matrix/0603.ts',
  'src/shared/units/component-units.ts'
] as const

const FIXTURE_BASE = 'docs/maintenance/evidence/part-number/series-import/workflow-fixtures'
const SAMSUNG_INCREMENT_DIR = `${FIXTURE_BASE}/samsung-cl-level1/increment`
const SAMSUNG_RECIPE = `${FIXTURE_BASE}/samsung-cl-level1/recipe.level1-increment.json`
const TCC_CONFIG = `${FIXTURE_BASE}/ccttc-tcc-level2/config-registry/cctc-tcc.series-config.json`
const TCC_ORACLE = `${FIXTURE_BASE}/ccttc-tcc-level2/cctc-tcc.oracle-corpus.json`
const TCC_RECIPE = `${FIXTURE_BASE}/ccttc-tcc-level2/recipe.level2.json`
const TCC_SCOPE = `${FIXTURE_BASE}/ccttc-tcc-level2/config-registry`

interface IsolatedCliResult {
  status: number
  stdout: string
  stderr: string
}

function runIsolatedCli(root: string, args: string[], transpiles?: string): IsolatedCliResult {
  try {
    const withCatalog = args[0] === 'workflow' && !args.includes('--catalog')
      ? [...args, '--catalog', historicalCatalogPath()]
      : args
    const preload = transpiles ? ['--require', path.join(__dirname, '../support/transpile-replay.cjs')] : []
    const stdout = execFileSync(
      process.execPath,
      [...preload, path.join(root, 'tools', 'part-number-series-import', 'cli', 'series-import.cjs'), ...withCatalog],
      {
        cwd: root,
        encoding: 'utf8',
        env: transpiles ? { ...process.env, DERATE_TEST_TRANSPILES: transpiles } : process.env
      }
    )
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return { status: failure.status ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
  }
}

function isolatedRun(
  fixture: IsolatedFixture,
  recipe: string,
  scope: string,
  transpiles?: string
): { out: string; report: WorkflowReportLite } {
  const out = fixture.temporaryDirectory()
  runIsolatedCli(fixture.root, [
    'workflow',
    '--input',
    path.join(fixture.root, recipe),
    '--base',
    fixture.baseline,
    '--scope',
    scope,
    '--out',
    out
  ], transpiles)
  return { out, report: jsonOf<WorkflowReportLite>(path.join(out, 'workflow-report.json')) }
}

function isolatedReport(fixture: IsolatedFixture, recipe: string, scope: string, transpiles?: string): WorkflowReportLite {
  return isolatedRun(fixture, recipe, scope, transpiles).report
}

describe('REWORK3 DoD4 — 隔离 Git 基线的真实 CLI 回放', () => {
  it('Samsung 只增加 PN 来源数据 → Level 1 / PASS', (context) => {
    const { temporaryDirectory, buildIsolatedFixture } = workflowWorkspace(context)
    const fixture = buildIsolatedFixture([SAMSUNG_INCREMENT_DIR])
    const initial = isolatedRun(fixture, `${FIXTURE_BASE}/samsung-cl-level1/recipe.level1-baseline.json`, `${FIXTURE_BASE}/samsung-cl-level1/baseline`)
    const initialProposal = jsonOf<{ counts: { UNCHANGED: number } }>(path.join(initial.out, 'catalog-proposal.json'))
    expect(initialProposal.counts.UNCHANGED).toBe(4)
    fixture.materialise(SAMSUNG_INCREMENT_DIR)
    const out = temporaryDirectory()
    const result = runIsolatedCli(fixture.root, [
      'workflow',
      '--input',
      path.join(fixture.root, SAMSUNG_RECIPE),
      '--base',
      fixture.baseline,
      '--scope',
      SAMSUNG_INCREMENT_DIR,
      '--out',
      out
    ])
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const report = jsonOf<WorkflowReportLite>(path.join(out, 'workflow-report.json'))
    expect(report.status).toBe('PASS')
    expect(report.level.level).toBe(1)
    expect(report.level.scope).toBe('KNOWN')
    // 口径统一：不得出现仓库前缀重复形式
    for (const file of report.binding.changedFiles) expect(file.startsWith('frontend-tauri/'), file).toBe(false)
    // 链路实际执行：来源 / 独立 oracle / proposal / evaluator / parser 均完成
    expect(report.oracle?.passed).toBe(true)
    expect(report.evaluator?.checked).toBeGreaterThan(0)
    expect(report.parser?.mismatches).toEqual([])
    expect(report.level.checks.completed).toEqual(
      expect.arrayContaining(['来源准备（来源字节/定位）', '独立 oracle 比对', 'proposal 生成', 'evaluator scope 验证', 'parser 字段对照'])
    )
    expect(report.level.checks.pending).toEqual(['双次回放确定性'])

    // 确定性：同输入双次回放，workflow-report 逐字节一致（执行噪声不入账单）
    const second = isolatedRun(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR)
    expect(readFileSync(path.join(second.out, 'workflow-report.json'), 'utf8')).toBe(
      readFileSync(path.join(out, 'workflow-report.json'), 'utf8')
    )
    expect(second.report.binding.semanticFingerprint).toBe(report.binding.semanticFingerprint)
  })

  it('TCC 只增加系列配置 + 独立 oracle → Level 2 / PASS', (context) => {
    const { temporaryDirectory, buildIsolatedFixture } = workflowWorkspace(context)
    const fixture = buildIsolatedFixture([TCC_CONFIG, TCC_ORACLE])
    const before = runIsolatedCli(fixture.root, ['workflow', '--input', path.join(fixture.root, TCC_RECIPE), '--base', fixture.baseline, '--scope', TCC_SCOPE, '--out', temporaryDirectory()])
    expect(before.status).not.toBe(0)
    expect(before.stderr).toMatch(/seriesKey=cctc-tcc/)
    fixture.materialise(TCC_CONFIG)
    fixture.materialise(TCC_ORACLE)
    const out = temporaryDirectory()
    const result = runIsolatedCli(fixture.root, [
      'workflow',
      '--input',
      path.join(fixture.root, TCC_RECIPE),
      '--base',
      fixture.baseline,
      '--scope',
      TCC_SCOPE,
      '--out',
      out
    ])
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const report = jsonOf<WorkflowReportLite>(path.join(out, 'workflow-report.json'))
    expect(report.status).toBe('PASS')
    expect(report.level.level).toBe(2)
    expect(report.level.scope).toBe('KNOWN')
    expect(report.level.configFiles.some((file) => file.endsWith('cctc-tcc.series-config.json'))).toBe(true)
    expect(report.oracle?.passed).toBe(true)
    expect(report.evaluator?.matched).toBeGreaterThan(0)
    expect(report.parser?.mismatches).toEqual([])
    expect(report.level.checks.completed).toEqual(
      expect.arrayContaining(['独立 oracle 比对', 'proposal 生成', 'evaluator scope 验证', 'parser 字段对照'])
    )
  })
})

describe('REWORK3 R1/R5 — 依赖闭包承重（真实内容变更同时触发 Level 3 与语义指纹）', () => {
  it('实际消费依赖均已绑定，且任一真实变更同时升级 Level 3 并改变语义指纹', async (context) => {
    const { temporaryDirectory, buildIsolatedFixture } = workflowWorkspace(context)
    const fixture = buildIsolatedFixture([SAMSUNG_INCREMENT_DIR])
    fixture.materialise(SAMSUNG_INCREMENT_DIR)

    const transpiles = path.join(temporaryDirectory(), 'typescript.json')
    const baselineReport = isolatedReport(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR, transpiles)
    // 无预加载的正式进程、首次转译及复用转译必须给出同一份完整报告。
    expect(Object.keys(jsonOf<Record<string, string>>(transpiles)).length).toBeGreaterThan(0)
    expect(isolatedReport(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR)).toEqual(baselineReport)
    expect(isolatedReport(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR, transpiles)).toEqual(baselineReport)
    expect(baselineReport.level.level).toBe(1)
    const baselineFingerprint = baselineReport.binding.semanticFingerprint
    expect(baselineFingerprint).toMatch(/^[A-F0-9]{64}$/)
    const implementationFiles =
      baselineReport.binding.fingerprintInputs.find((item) => item.name === 'implementation')?.files ?? []
    // 对照真实 bundle 输入与实际报告，防止人工清单再次遗漏运行依赖。
    const bundled = buildSync({
      absWorkingDir: fixture.root,
      entryPoints: [
        'src/domain/part-number/rule-core/business-parser.ts',
        'src/features/materials/part-number/candidate-sources.ts',
        'src/features/materials/part-number/candidate-evaluation.ts'
      ],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
      outdir: path.join(fixture.root, '.esbuild-probe'),
      metafile: true,
      alias: { '@': path.join(fixture.root, 'src') },
      logLevel: 'silent'
    })
    const actual = Object.keys(bundled.metafile!.inputs)
      .map(file => file.replace(/\\/g, '/'))
      .filter(file => file.startsWith('src/'))
    expect(actual.length).toBeGreaterThan(30)
    for (const file of actual) expect(implementationFiles, file).toContain(file)
    for (const file of MATERIAL_DEPENDENCY_PROBES) expect(implementationFiles, file).toContain(file)

    // 逐文件单变量：真实修改内容（注释也改变字节）→ 必须同时升级 Level 3 且改变语义指纹
    for (const file of MATERIAL_DEPENDENCY_PROBES) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      const target = path.join(fixture.root, file)
      const original = readFileSync(target)
      try {
        writeFileSync(target, Buffer.concat([original, Buffer.from('\n// dependency-closure probe\n')]))
        const report = isolatedReport(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR, transpiles)
        expect(report.level.level, file).toBe(3)
        expect(report.binding.changedFiles, file).toContain(file)
        expect(report.binding.semanticFingerprint, file).not.toBe(baselineFingerprint)
      } finally {
        writeFileSync(target, original)
      }
    }

    // 全部复原后指纹回到基线：证明上面是单变量差异，不是噪声
    expect(isolatedReport(fixture, SAMSUNG_RECIPE, SAMSUNG_INCREMENT_DIR).binding.semanticFingerprint).toBe(
      baselineFingerprint
    )
  })
})
