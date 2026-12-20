'use strict'

const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { parse } = require('vue/compiler-sfc')

const sourceExtension = /\.(?:[cm]?[jt]sx?|vue)$/
const explicitTypeOnly = (node) => Boolean(node &&
  (node.isTypeOnly || (ts.isNamedExports(node) && node.elements.length &&
    node.elements.every((element) => element.isTypeOnly))))
const publicFile = (scope) => scope + '/index.ts'
// Named rule-domain gateways retain small, independent offline bundles. Every other leaf stays private.
const publicSubpaths = new Set([
  'src/domain/part-number/candidate-facts.ts',
  'src/domain/part-number/capability-model.ts',
  'src/domain/part-number/categories/mlcc/catalog-facts.ts',
  'src/domain/part-number/categories/resistor/encoding.ts',
  'src/domain/part-number/categories/resistor/gr-voltage-table.ts',
  'src/domain/part-number/categories/resistor/semantics.ts',
  'src/domain/part-number/categories/resistor/spec.ts',
  'src/domain/part-number/categories/resistor/voltage-reference.ts',
  'src/domain/part-number/category-labels.ts',
  'src/domain/part-number/manufacturer-policy.ts',
  'src/domain/part-number/package-config.ts',
  'src/domain/part-number/query-tokens.ts',
  'src/domain/part-number/request.ts',
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/domain/part-number/rule-core/gr-ag.ts',
  'src/domain/part-number/rule-core/mlcc-cctc.ts',
  'src/domain/part-number/rule-core/semantics.ts',
  'src/domain/part-number/rule-core/types.ts',
  'src/domain/part-number/rule-core/defaults.ts',
  'src/domain/part-number/rule-core/capabilities.ts',
  'src/domain/part-number/types.ts',
  'src/shared/units/component-units.ts',
])
const isPublic = (file, scope) => file === publicFile(scope) || publicSubpaths.has(file)

function scopeOf(file) {
  const match = file.match(/^src\/(shared|domain)\/([^/]+)(?:\/|$)/)
  if (!match) return null
  const [, layer, module] = match
  return { layer, scope: 'src/' + layer + '/' + module }
}

function readSources(root) {
  const sources = new Map()
  function walk(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && sourceExtension.test(file)) {
        sources.set(file, fs.readFileSync(path.join(root, file), 'utf8'))
      }
    }
  }
  walk('src')
  return sources
}

function compilerOptions(root) {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.strict.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
    }
  })
  if (!config || config.errors.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(
    config?.errors ?? [], { ...ts.sys, getCanonicalFileName: (name) => name, getNewLine: () => '\n' }
  ))
  return config.options
}

function resolveEdges(root, sources, options) {
  const normalize = (absolute) => path.relative(root, absolute).split(path.sep).join('/')
  const vueStem = (file) => file.endsWith('.vue.ts') ? file.slice(0, -3) : file
  const host = {
    ...ts.sys,
    fileExists: (file) => sources.has(normalize(vueStem(file))) || ts.sys.fileExists(file),
    // Preserve the full logical path for in-memory fixtures and directory aliases.
    directoryExists: () => true,
    realpath: (file) => file
  }
  const cache = ts.createModuleResolutionCache(root, (name) => name, options)
  return (from, reference) => {
    const id = reference.split('?')[0]
    const specifier = id.startsWith('/src/') ? path.join(root, id.slice(1)) : id
    const absoluteFrom = path.join(root, from)
    const resolve = (name) => ts.resolveModuleName(name, absoluteFrom, options, host, cache).resolvedModule
    const result = resolve(specifier) || (specifier.endsWith('.vue') && resolve(specifier + '.ts'))
    if (!result) return null
    return normalize(vueStem(result.resolvedFileName))
  }
}

function collect(file, code, emit, diagnose) {
  function readScript(code, offset, kind) {
    const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
    const lineOf = (pos) => offset + ast.getLineAndCharacterOfPosition(pos).line + 1
    const literal = (value) => value && ts.isStringLiteralLike(value) ? value.text : null
    const record = (node, value, kind) => emit(lineOf(node.getStart(ast)), literal(value), kind)
    for (const reference of ast.referencedFiles) emit(lineOf(reference.pos), reference.fileName, 'type')
    for (const reference of ast.typeReferenceDirectives) emit(lineOf(reference.pos), reference.fileName, 'type')
    function visit(node) {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause
        const named = clause?.namedBindings
        record(node, node.moduleSpecifier, clause?.isTypeOnly ||
          (!clause?.name && named && ts.isNamedImports(named) && named.elements.length &&
           named.elements.every((item) => item.isTypeOnly)) ? 'type' : 'static')
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        record(node, node.moduleSpecifier, explicitTypeOnly(node) || explicitTypeOnly(node.exportClause)
          ? (node.exportClause ? 'type' : 'type-star') : node.exportClause ? 're-export' : 'export-star')
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        record(node, node.argument.literal, 'type')
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        record(node, node.moduleReference.expression, node.isTypeOnly ? 'type' : 'require')
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(ast)
        if (callee === 'import' || callee === 'require' || callee === 'require.resolve') {
          record(node, node.arguments[0], callee === 'import' ? 'dynamic' : 'require')
        }
        if (callee === 'import.meta.glob') record(node, undefined, 'glob')
      } else if (ts.isNewExpression(node)) {
        const caller = node.expression.getText(ast)
        if (caller === 'Worker' || caller === 'SharedWorker') {
          const value = node.arguments?.[0]
          record(node, value && ts.isNewExpression(value) && value.expression.getText(ast) === 'URL' &&
            value.arguments?.[1]?.getText(ast) === 'import.meta.url' ? value.arguments[0] : value, 'worker')
        }
      }
      ts.forEachChild(node, visit)
    }
    if (scopeOf(file)) for (const error of ast.parseDiagnostics) {
      diagnose(lineOf(error.start ?? 0), 'invalid-syntax', ts.flattenDiagnosticMessageText(error.messageText, ' '))
    }
    visit(ast)
  }
  if (!file.endsWith('.vue')) {
    const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX :
      /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
    readScript(code, 0, kind)
    return
  }
  const { descriptor, errors } = parse(code, { filename: file })
  if (scopeOf(file)) for (const error of errors) {
    diagnose(typeof error === 'string' ? 1 : error.loc?.start.line ?? 1, 'invalid-syntax',
      typeof error === 'string' ? error : error.message)
  }
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    if (block.src) emit(block.loc.start.line, block.src, 'static')
    const kind = block.lang === 'tsx' ? ts.ScriptKind.TSX : block.lang === 'jsx' ? ts.ScriptKind.JSX :
      block.lang === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS
    readScript(block.content, block.loc.start.line - 1, kind)
  }
}

function findCycles(edges, report) {
  const mark = new Map()
  const stack = []
  function visit(file) {
    mark.set(file, 'active')
    stack.push(file)
    for (const edge of edges.get(file) ?? []) {
      if (mark.get(edge.target) === 'active') {
        const cycle = [...stack.slice(stack.lastIndexOf(edge.target)), edge.target].join(' -> ')
        report(edge.line, edge.from, 'runtime-cycle', cycle)
      } else if (!mark.has(edge.target)) visit(edge.target)
    }
    stack.pop()
    mark.set(file, 'done')
  }
  for (const file of [...edges.keys()].sort()) if (!mark.has(file)) visit(file)
}

function checkBoundaries(root, sources = readSources(root), options = compilerOptions(root)) {
  const violations = []
  const report = (line, from, rule, target) => violations.push({ from, line, rule, target })
  const resolve = resolveEdges(root, sources, options)
  const graph = new Map()
  let protectedFiles = 0
  for (const from of [...sources.keys()].sort()) {
    const source = scopeOf(from)
    if (source) {
      protectedFiles++
      if (!sources.has(publicFile(source.scope))) report(1, from, 'missing-public-entry', publicFile(source.scope))
      if (from.endsWith('.vue')) report(1, from, 'framework-source', from)
    }
    collect(from, sources.get(from), (line, specifier, kind) => {
      if (source && (specifier === null || kind === 'worker' || kind === 'glob')) {
        report(line, from, 'non-static-platform-edge', specifier ?? kind)
        return
      }
      if (specifier === null) return
      const resolved = resolve(from, specifier)
      if (resolved && /^(?:tests|tools|build)\//.test(resolved)) {
        report(line, from, 'runtime-to-tooling', resolved)
        return
      }
      const target = resolved && scopeOf(resolved)
      if (source && !target) {
        report(line, from, 'inward-dependency', resolved ?? specifier)
        return
      }
      if (!target) {
        // Missing legacy dependencies are out of scope, except explicit attempts to reach these modules.
        const normalized = specifier.startsWith('@/') ? 'src/' + specifier.slice(2) :
          specifier.startsWith('/src/') ? specifier.slice(1) :
          specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)) : ''
        if (scopeOf(normalized)) report(line, from, 'unresolved-boundary-edge', specifier)
        return
      }
      if (source?.layer === 'shared' && target.layer === 'domain') {
        report(line, from, 'shared-to-domain', resolved)
      }
      if (source?.scope !== target.scope && !isPublic(resolved, target.scope)) {
        report(line, from, 'private-module-import', resolved)
      }
      if (source && isPublic(from, source.scope) && (kind === 'export-star' || kind === 'type-star')) {
        report(line, from, 'implicit-public-export', resolved)
      }
      if (source && kind !== 'type' && kind !== 'type-star') {
        if (!graph.has(from)) graph.set(from, [])
        graph.get(from).push({ from, line, target: resolved })
      }
    }, (line, rule, detail) => report(line, from, rule, detail))
  }
  if (!protectedFiles) report(1, 'src', 'empty-boundary-scope', 'src/shared and src/domain')
  findCycles(graph, report)
  return { scannedFiles: sources.size, protectedFiles, violations }
}

if (require.main === module) {
  const result = checkBoundaries(path.resolve(__dirname, '../..'))
  for (const entry of result.violations) {
    console.error(entry.from + ':' + entry.line + ' [' + entry.rule + '] ' + entry.target)
  }
  if (result.violations.length) process.exitCode = 1
  else console.log('Architecture boundaries: ' + result.protectedFiles + ' protected module files; ' +
    result.scannedFiles + ' source files checked for incoming imports.')
}

module.exports = { checkBoundaries }
