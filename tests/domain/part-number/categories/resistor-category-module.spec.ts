/**
 * R3-3（电阻品类模块化）契约与承重反例测试。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 覆盖：
 * - typed 投影逐字段等价：0Ω 与缺核心、裸值三分支顺序、typed power/tolerance/series 优先、
 *   raw 解析错误仍阻断、公共尾部保留；
 * - 共享功率 fallback（`resolveSpecPower` 唯一实现）；
 * - 承重反例：零值丢失、裸值分支缺失/换序、typed 字段被 raw 覆盖、facade 分叉、重复注册、
 *   SelectionItem 身份与未执行行；
 * - 领域原始生成归属 RuleCore；ResistorCategory 只保留解析/投影/编码与电压参考。
 *
 * 独立性说明：本文件只证明消费者读取同一实现，不冒充独立对比测试。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  extractResistorSpec as extractFromCategoryModule,
  resolveSpecPower,
  type ResistorSpec
} from '@/domain/part-number/categories/resistor/spec'
import { projectResistorTypedSpec } from '@/features/materials/part-number/categories/resistor/projection'
import { tolToGRCode } from '@/domain/part-number/categories/resistor/encoding'
import { normalizeToleranceKey as normalizeToleranceKeyFromUnits } from '@/shared/units/component-units'
import { evaluateMaterialLibrarySpec } from '../../../part-number/support/material-business'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../../part-number/support/parsed-part'
import { generateResistorRule, runMaterialBusiness } from '../../../part-number/support/material-business'




function requireSpec(text: string): ResistorSpec {
  const spec = extractFromCategoryModule(text)
  expect(spec, `${text} 应可提取电阻规格`).not.toBeNull()
  return spec as ResistorSpec
}

describe('品类解析与编码契约', () => {
  it('PN 注册与解析不受迁移影响（规则目录未搬动）', () => {
    expect(existsSync(resolve(process.cwd(), 'src/domain/part-number/rules/resistor/index.definitions.ts'))).toBe(true)
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/rules/resistor/index.ts'))).toBe(false)
    expect(parsePartNumber('RC0603FR-0710KL')?.category).toBe('resistor')
    expect(parsePartNumber('GR0402F10KT5G00')?.category).toBe('resistor')
  })

  it('精度映射拒绝集合外精度；当前 RuleCore 零欧编码为 0R', () => {
    expect(tolToGRCode('±1%')).toBe('F')
    expect(tolToGRCode('±0.1%')).toBeNull()
    expect(generateResistorRule('GR', { resistanceOhm: 0 }).candidates[0]?.fields.resistanceCode).toBe('0R')
    // 不支持精度（±0.1%）不生成原始候选
    expect(
      generateResistorRule('GR', { package: '0402', resistanceOhm: 10000, tolerance: '±0.1%' }).candidates
    ).toEqual([])
  })
})

describe('typed 投影冻结契约（0Ω/缺核心/裸值三分支/typed 优先）', () => {
  it('0Ω 与缺核心：resistanceSpecified 决定是否有 coreValue，不得用真值判断丢零值', () => {
    for (const text of ['0', '0R', '0Ω 0603', '0R 0603 1%']) {
      const spec = requireSpec(text)
      expect(spec.resistanceSpecified, text).toBe(true)
      expect(spec.resistance, text).toBe(0)
      const request = evaluateMaterialLibrarySpec('resistor', spec).request
      expect(request.coreValue, text).toBe(0)
      expect(request.coreValueBranches, text).toBeUndefined()
    }
    // 0R5 = 0.5Ω（非零阻值）
    expect(requireSpec('0R5').resistance).toBeCloseTo(0.5, 12)
    // '0603 ±1%'：无 core，仅封装/精度
    const partial = requireSpec('0603 ±1%')
    expect(partial.resistanceSpecified).toBe(false)
    expect(partial.resistance).toBe(0)
    expect(evaluateMaterialLibrarySpec('resistor', partial).request.coreValue).toBeUndefined()
    // 仅封装 '0603' → null
    expect(extractFromCategoryModule('0603')).toBeNull()
  })

  it('裸值只有 unitless 且 resistanceSpecified 才展开 [Ω, kΩ, MΩ] 原顺序三分支', () => {
    const spec = requireSpec('10')
    expect(spec.unitless).toBe(true)
    expect(spec.resistanceSpecified).toBe(true)
    const projection = projectResistorTypedSpec(spec)
    expect(projection.coreValueBranches).toEqual([10, 10000, 10000000])
    expect(projection.coreValue).toBeUndefined()
    const request = evaluateMaterialLibrarySpec('resistor', spec).request
    expect(request.coreValueBranches).toEqual([10, 10000, 10000000])
    expect(request.coreValue).toBeUndefined()
    // 显式单位不展开
    const explicit = requireSpec('10kΩ 0603')
    expect(explicit.unitless).toBeUndefined()
    const explicitRequest = evaluateMaterialLibrarySpec('resistor', explicit).request
    expect(explicitRequest.coreValueBranches).toBeUndefined()
    expect(explicitRequest.coreValue).toBe(10000)
  })

  it('直接构造 spec 缺省标记仍按原 `resistance > 0` 判据', () => {
    const positive: ResistorSpec = { package_: '0402', resistance: 10000, tolerance: '±1%', power: 0.0625, raw: '' }
    expect(evaluateMaterialLibrarySpec('resistor', positive).request.coreValue).toBe(10000)
    const zero: ResistorSpec = { package_: '0402', resistance: 0, tolerance: '', power: 0, raw: '' }
    const zeroRequest = evaluateMaterialLibrarySpec('resistor', zero).request
    expect(zeroRequest.coreValue).toBeUndefined()
    expect(zeroRequest.coreValueBranches).toBeUndefined()
  })

  it('typed 字段为 hard 权威：raw 的不同阻值/封装/精度/功率/系列不回填', () => {
    const spec: ResistorSpec = {
      package_: '0603',
      resistance: 10000,
      tolerance: '±1%',
      power: 0.1,
      raw: '0402 4K7 ±5% 1/16W',
      resistanceSpecified: true,
      series: 'AG'
    }
    const request = evaluateMaterialLibrarySpec('resistor', spec).request
    expect(request.coreValue).toBe(10000)
    expect(request.package).toBe('0603')
    expect(request.series).toBe('AG')
    expect(request.capability.tolerance).toBe('±1%')
    expect(request.capability.power).toBe(0.1)
  })

  it('typed series 是唯一请求来源；raw 料号不被重新解释为过滤条件', () => {
    const typed: ResistorSpec = {
      package_: '0402', resistance: 10000, tolerance: '±1%', power: 0.0625,
      raw: 'GR0402F10KT5G00', resistanceSpecified: true, series: 'AG'
    }
    expect(evaluateMaterialLibrarySpec('resistor', typed).request.series).toBe('AG')
    const noSeries: ResistorSpec = {
      package_: '0402', resistance: 10000, tolerance: '±1%', power: 0.0625,
      raw: 'GR0402F10KT5G00', resistanceSpecified: true
    }
    expect(evaluateMaterialLibrarySpec('resistor', noSeries).request.series).toBeUndefined()
  })

  it('typed 分支不把 raw 来源文本变成 textTokens 或料号身份', () => {
    const spec = requireSpec('GR0402F10KT5G00')
    const request = evaluateMaterialLibrarySpec('resistor', spec).request
    expect(request.textTokens).toEqual([])
    expect(request.partNumberTokens).toBeUndefined()
  })

  it('共享功率 fallback：提取与 RuleCore 生成使用同一 getPower 结果', () => {
    const spec = requireSpec('0402 4K7 ±5%') // 文本无功率 → 配置表推导
    expect(spec.power).toBeCloseTo(resolveSpecPower('0402', 4700, 0), 12)
    const [candidate] = generateResistorRule('GR', {
      package: spec.package_,
      resistanceOhm: spec.resistance,
      tolerance: spec.tolerance
    }).candidates
    expect(candidate.fields.derivedPower).toBe('1/16W')
  })
})

describe('承重反例（迁移若丢字段/换序/被覆盖必须被观测到）', () => {
  it('零值丢失：0Ω 若被真值判断吞掉，请求即缺少 coreValue=0', () => {
    const real = evaluateMaterialLibrarySpec('resistor', requireSpec('0Ω 0603')).request
    expect(real.coreValue).toBe(0)
    // 反证：丢零值后请求发生变化（该差异可被独立基线捕获）
    const truthyJudgement = { ...real, coreValue: undefined }
    expect(JSON.stringify(truthyJudgement)).not.toBe(JSON.stringify(real))
  })

  it('裸值分支缺失/换序：三分支数组必须存在且顺序为 Ω/kΩ/MΩ', () => {
    const request = evaluateMaterialLibrarySpec('resistor', requireSpec('10')).request
    expect(request.coreValueBranches).toEqual([10, 10000, 10000000])
    const reordered = [10000, 10, 10000000]
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(request.coreValueBranches))
    const missing = undefined
    expect(JSON.stringify(missing)).not.toBe(JSON.stringify(request.coreValueBranches))
  })

  it('typed power/tolerance/series 被 raw 覆盖：请求与真实不同', () => {
    const spec = requireSpec('AG0603F10KT5G00') // AG 前缀：车规级、阻值 10kΩ、±1%
    const real = evaluateMaterialLibrarySpec('resistor', spec).request
    expect(real.series).toBe('AG')
    expect(real.capability.tolerance).toBe('±1%')
    const overridden = { ...real, series: 'GR', capability: { ...real.capability, tolerance: '±5%' } }
    expect(JSON.stringify(overridden)).not.toBe(JSON.stringify(real))
  })

  it('V2 typed request 执行完整候选池；缺核心参数时不执行匹配', () => {
    const spec = requireSpec('10kΩ 0603 ±1%')
    const outcome = evaluateMaterialLibrarySpec('resistor', spec)
    expect(outcome.complete).toBe(true)
    expect(outcome.decisions.length).toBeGreaterThan(0)
    expect(outcome.decisions[0].fact.entry.category).toBe('resistor')
    // 缺核心参数（仅封装）不执行候选匹配，不得伪报执行
    const missingCore = evaluateMaterialLibrarySpec('resistor', requireSpec('0603 ±1%'))
    expect(missingCore.missingCore).toBe(true)
    expect(missingCore.decisions).toEqual([])
  })

  it('GR RuleCore 使用同一份电阻静态定义', () => {
    expect(existsSync(resolve(process.cwd(), 'src/composables/partNumber/usePartMatch.ts'))).toBe(false)
    const ruleCore = readFileSync(resolve(process.cwd(), 'src/domain/part-number/rule-core/gr-ag.ts'), 'utf8')
    expect(ruleCore).toContain("from '../rules/resistor/index.definitions'")
    expect(ruleCore).not.toMatch(/from ['"].*part-number\/(module|parser|candidate-evaluator)/)
  })

  it('品类模块无反向依赖：解析、投影和编码不加载应用或治理层', () => {
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/categories/index.ts'))).toBe(false)
    expect(existsSync(resolve(process.cwd(), 'src/features/materials/part-number/categories/resistor/index.ts'))).toBe(false)
    for (const file of ['spec.ts', 'projection.ts', 'encoding.ts', 'semantics.ts', 'expansion-policy.ts']) {
      const family = file === 'projection.ts' ? 'features/materials' : 'domain'
      const source = readFileSync(resolve(process.cwd(), `src/${family}/part-number/categories/resistor`, file), 'utf8')
      expect(source, file).not.toMatch(/from '@\/data\/part-number\/module'/)
      expect(source, file).not.toContain('routing-adoption')
      expect(source, file).not.toContain('routing-shadow')
      expect(source, file).not.toMatch(/from '@\/composables\//)
      expect(source, file).not.toContain('part-number-governance')
      expect(source, file).not.toMatch(/\.vue['"]/)
    }
  })
})

/**
 * domain 与 Catalog / Materials 模块不得再向 legacy composable
 * 取类型；type / runtime / dynamic 依赖全部归零，不保留例外。
 *
 * 取证方式：TypeScript AST（覆盖 import / type re-export / dynamic import），
 * 不用源码字符串或正则充当依赖方向证据。分析器自带**正常例 + 违界例**自检，
 * 避免断言空转（多行、单双引号、别名、type re-export、dynamic import 均在自检内）。
 */
describe('domain 依赖方向（TS AST 取证）', () => {
  interface ModuleEdge {
    from: string
    to: string | null
    kind: 'type' | 'value'
    syntax: 'import' | 'export' | 'dynamic'
    /** 被导入/再导出的**原始名**（别名此前解析） */
    names: string[]
  }

  const LEGACY_PREFIX = '@/composables/partNumber'
  const APP_ROOT = process.cwd()

  /** 用 TS AST 收集单个源文件的模块边 */
  function collectEdges(fileName: string, text: string): ModuleEdge[] {
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const edges: ModuleEdge[] = []
    const specifier = (node: ts.Node | undefined): string | null =>
      node && ts.isStringLiteralLike(node) ? node.text : null
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && node.moduleSpecifier) {
        const clause = node.importClause
        const names: string[] = []
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) names.push((el.propertyName ?? el.name).text)
        }
        edges.push({
          from: fileName,
          to: specifier(node.moduleSpecifier),
          kind: clause?.isTypeOnly ? 'type' : 'value',
          syntax: 'import',
          names
        })
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const names: string[] = []
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const el of node.exportClause.elements) names.push((el.propertyName ?? el.name).text)
        }
        edges.push({
          from: fileName,
          to: specifier(node.moduleSpecifier),
          kind: node.isTypeOnly ? 'type' : 'value',
          syntax: 'export',
          names
        })
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        edges.push({
          from: fileName,
          to: specifier(node.arguments[0]),
          kind: 'value',
          syntax: 'dynamic',
          names: []
        })
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return edges
  }

  function relOf(abs: string): string {
    return resolve(abs).slice(resolve(APP_ROOT).length + 1).replace(/\\/g, '/')
  }

  function edgesOf(relPath: string): ModuleEdge[] {
    const abs = resolve(APP_ROOT, relPath)
    return collectEdges(relOf(abs), readFileSync(abs, 'utf8'))
  }

  /** 发现领域及物料应用的全部 TS 文件并汇总模块边。 */
  function domainEdges(): ModuleEdge[] {
    const out: ModuleEdge[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = resolve(dir, entry.name)
        if (entry.isDirectory()) walk(abs)
        else if (entry.isFile() && abs.endsWith('.ts')) out.push(...collectEdges(relOf(abs), readFileSync(abs, 'utf8')))
      }
    }
    walk(resolve(APP_ROOT, 'src/features/catalog-records'))
    walk(resolve(APP_ROOT, 'src/domain'))
    walk(resolve(APP_ROOT, 'src/shared/units'))
    walk(resolve(APP_ROOT, 'src/features/materials'))
    return out
  }

  it('分析器自检：多行/单双引号/别名/type re-export/dynamic import 的违界例必须被识别，正常例不误报', () => {
    const synthetic = [
      'import {',
      '  matchResistor as legacyMatcher,',
      '} from "@/composables/partNumber/usePartMatch";',
      'import type {',
      '  MatchResult,',
      "} from '@/composables/partNumber/usePartMatch';",
      "export type { ReferenceReason } from '@/composables/partNumber/usePartMatch';",
      "const dynLegacy = () => import('@/composables/partNumber/usePartMatch');",
      "const requiredLegacy = require('@/composables/partNumber/usePartMatch');",
      "const dynAllowed = () => import('@/shared/units/component-units');"
    ].join('\n')
    const edges = collectEdges('synthetic.ts', synthetic)
    const legacy = edges.filter((e) => (e.to ?? '').startsWith(LEGACY_PREFIX))

    expect(legacy).toHaveLength(5)
    expect(legacy.filter((e) => e.kind === 'value').map((e) => e.syntax)).toEqual(['import', 'dynamic', 'dynamic'])
    expect(legacy.filter((e) => e.kind === 'type').map((e) => e.syntax)).toEqual(['import', 'export'])
    // 别名解析为原始名
    expect(legacy.find((e) => e.syntax === 'import' && e.kind === 'value')?.names).toEqual(['matchResistor'])
    expect(legacy.flatMap((e) => e.names)).toEqual(
      expect.arrayContaining(['matchResistor', 'MatchResult', 'ReferenceReason'])
    )
    // 正常例（非 legacy 目标）不得被算作违界
    expect(edges.filter((e) => e.to === '@/shared/units/component-units')).toHaveLength(1)
  })

  it('domain 对 legacy composable 的 type / runtime / dynamic 反向依赖全部为 0', () => {
    const edges = domainEdges()
    expect(edges.filter((edge) => (edge.to ?? '').startsWith(LEGACY_PREFIX))).toEqual([])
    // 扫描范围仍覆盖真实 domain，而不是依赖文件删除使断言空转。
    expect(edges.some((edge) => edge.from === 'src/domain/part-number/categories/resistor/expansion-policy.ts')).toBe(true)
    expect(edges.some((edge) => edge.from === 'src/domain/part-number/categories/resistor/semantics.ts')).toBe(true)
    expect(existsSync(resolve(APP_ROOT, 'src/composables/partNumber/usePartMatch.ts'))).toBe(false)
  })

  it('契约叶层不反向依赖编排 / evaluator / 品类注册表 / 入口', () => {
    // 共享叶层：请求、Catalog 视图、候选事实、品类契约、能力模型
    const leaves = [
      'src/domain/part-number/request.ts',
      'src/features/materials/part-number/catalog-context.ts',
      'src/domain/part-number/candidate-facts.ts',
      'src/features/materials/part-number/category-contract.ts',
      'src/features/materials/part-number/field-semantics.ts',
      'src/domain/part-number/capability-model.ts'
    ]
    const forbidden = /^(\.\/(module|fuzzy-search|search-query|spec-understanding|candidate-evaluator|input-context|input-identity|input-type-resolver|categories\/index)|@\/views\/|@\/composables\/|@\/stores\/)/
    let leafEdges = 0
    for (const file of leaves) {
      const edges = edgesOf(file)
      for (const edge of edges) {
        expect(forbidden.test(edge.to ?? ''), `${file} -> ${edge.to}`).toBe(false)
        if (edge.kind === 'value') {
          expect(edge.to ?? '', `${file} 运行时不得依赖品类实现`).not.toMatch(/^\.\/categories\//)
          expect(edge.to ?? '').not.toMatch(/^\.\/database\//)
        }
      }
      leafEdges += edges.length
    }
    // 断言不空转：叶层确有模块边（如 request → capability-model 的类型依赖）
    expect(leafEdges).toBeGreaterThan(0)
    const requestEdge = edgesOf('src/domain/part-number/candidate-facts.ts').filter(
      (edge) => edge.to === './request'
    )
    expect(requestEdge.some((edge) => edge.kind === 'type' && edge.names.includes('CandidateRequest'))).toBe(true)
  })

  it('三品类运行时不得反向依赖查询/编排/evaluator/UI', () => {
    const categoryEdges = domainEdges().filter(edge =>
      /^src\/(?:data|domain)\/part-number\/categories\//.test(edge.from) && edge.kind === 'value')
    expect(categoryEdges.length).toBeGreaterThan(0)
    for (const edge of categoryEdges) {
      const target = edge.to?.startsWith('@/')
        ? edge.to.replace('@/', 'src/')
        : edge.to?.startsWith('.') ? relOf(resolve(APP_ROOT, dirname(edge.from), edge.to)) : edge.to
      expect(target, `${edge.from} -> ${edge.to}`).not.toMatch(
        /^src\/(?:data\/part-number\/(?:module|fuzzy-search|search-query|spec-understanding|candidate-evaluator|input-context|input-identity|input-type-resolver)(?:\.|$)|views\/|composables\/|stores\/)/)
    }
  })

  it('P4 旧 facade/注册入口已退出，V2 闭包不再依赖旧文件', () => {
    for (const file of [
      'module.ts',
      'fuzzy-search.ts',
      'input-context.ts',
      'candidate-evaluator.ts',
      'parser.ts',
      'category-detect.ts',
      'input-identity.ts',
      'input-type-resolver.ts',
      'rules/index.ts'
    ]) {
      expect(existsSync(resolve(APP_ROOT, 'src/data/part-number', file)), file).toBe(false)
    }
    const forbidden = /(?:^|\/)part-number\/(module|parser|fuzzy-search|spec-understanding|candidate-evaluator|input-context|input-identity|input-type-resolver|category-detect)(?:\.ts)?$/
    const violation = collectEdges('src/features/materials/example.ts', "import { value } from '@/data/part-number/module'")
    expect(violation.some((edge) => forbidden.test(edge.to ?? ''))).toBe(true)
    const materialEdges = domainEdges().filter((edge) => (edge.from.startsWith('src/features/materials/') || edge.from.startsWith('src/domain/part-number/rule-core/')))
    expect(materialEdges.some((edge) => edge.from.startsWith('src/features/materials/'))).toBe(true)
    for (const edge of materialEdges) {
      expect(forbidden.test(edge.to ?? ''), `${edge.from} -> ${edge.to}`).toBe(false)
    }
  })

  it('tolerance normalizer 归 units 叶层，结果类型直接来自 canonical 类型层', () => {
    // P3：评分/能力比较事实移到 candidate-facts，normalizer 仍只来自 units 叶层
    const facts = edgesOf('src/domain/part-number/candidate-facts.ts')
    const unitsEdges = facts.filter((e) => e.to === '@/shared/units/component-units')
    expect(unitsEdges, 'normalizer 只能来自 utils 叶层').toHaveLength(1)
    expect(unitsEdges[0].kind).toBe('value')
    expect(unitsEdges[0].names).toContain('normalizeToleranceKey')
    for (const file of ['src/domain/part-number/candidate-facts.ts', 'src/features/materials/part-number/field-semantics.ts']) {
      const edges = edgesOf(file)
      expect(edges.filter((edge) => (edge.to ?? '').startsWith(LEGACY_PREFIX)), file).toEqual([])
    }
    expect(existsSync(resolve(APP_ROOT, 'src/data/part-number/candidate-evaluator.ts'))).toBe(false)
    expect(existsSync(resolve(APP_ROOT, 'src/data/part-number/module.ts'))).toBe(false)
  })

  it('tolerance normalizer 的 ± / 空白 / 小写语义逐字节不变', () => {
    // literal / 边界：去 ± → 压缩空白 → 小写
    expect(normalizeToleranceKeyFromUnits('±1%')).toBe('1%')
    expect(normalizeToleranceKeyFromUnits(' ± 1 % ')).toBe('1%')
    expect(normalizeToleranceKeyFromUnits('±0.1%')).toBe('0.1%')
    expect(normalizeToleranceKeyFromUnits('X7R')).toBe('x7r')
    expect(normalizeToleranceKeyFromUnits('')).toBe('')
    expect(normalizeToleranceKeyFromUnits('±5%\t')).toBe('5%')
  })
})

describe('原始生成与正式判定边界（RuleCore）', () => {
  it('规则生成只提供候选字段/证据，不提前制造评分、来源或推荐资格', () => {
    const [candidate] = generateResistorRule('GR', {
      package: '0402',
      resistanceOhm: 9.95,
      tolerance: '±1%'
    }).candidates
    expect(candidate.partNumber).toBe('GR0402F9R95TAG00')
    expect(candidate.fields).toMatchObject({
      package: '0402',
      resistanceOhm: '9.95',
      tolerance: '±1%',
      resistanceCode: '9R95'
    })
    expect(candidate.evidence).toMatchObject({ kind: 'specification-derived' })
    expect(candidate).not.toHaveProperty('recommended')
    expect(candidate).not.toHaveProperty('source')
  })

  it('默认展开产生 12 条无重复合法编码，且同封装同精度档内 GR 在 AG 前', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: { resistance: '9.95R', package: '', tolerance: '', power: '', voltage: '', raw: '' }
      }
    })
    const generated = decisions
      .filter((decision) => decision.fact.source === 'rule-generated')
      .map((decision) => decision.fact.entry.partNumber)
    const expectedCodes = [
      'GR0402J9R95TAG00', 'AG0402J9R95TAG00',
      'GR0402F9R95TAG00', 'AG0402F9R95TAG00',
      'GR0201J9R95TBG00', 'AG0201J9R95TBG00',
      'GR0201F9R95TBG00', 'AG0201F9R95TBG00',
      'GR0603J9R95T5G00', 'AG0603J9R95T5G00',
      'GR0603F9R95T5G00', 'AG0603F9R95T5G00'
    ]
    expect(generated).toHaveLength(12)
    expect(new Set(generated).size).toBe(12)
    expect(new Set(generated)).toEqual(new Set(expectedCodes))
    for (let i = 0; i < expectedCodes.length; i += 2) {
      const gr = expectedCodes[i]
      const ag = expectedCodes[i + 1]
      expect(generated.indexOf(gr)).toBeLessThan(generated.indexOf(ag))
    }
  })

  it('功率预选与弱项保留分开：V2 生成候选保留，能力不足明确为 reference', async () => {
    const { decisions } = await runMaterialBusiness({
      kind: 'form',
      input: {
        category: 'resistor',
        fields: {
          resistance: '9.95R',
          package: '0402',
          tolerance: '±1%',
          power: '2W',
          voltage: '',
          raw: ''
        }
      }
    })
    const generated = decisions.filter((decision) => decision.fact.source === 'rule-generated')
    expect(generated.map((decision) => decision.fact.entry.partNumber)).toEqual([
      'GR0402F9R95TAG00',
      'AG0402F9R95TAG00'
    ])
    for (const candidate of generated) {
      expect(candidate.compatible).toBe(false)
      expect(candidate.automaticApplication).toBe(false)
      expect(candidate.eligibleForVerifiedSelection).toBe(false)
      expect(candidate.comparison.capabilityReasons.some((reason) => reason.field === 'power')).toBe(true)
    }
  })
})
