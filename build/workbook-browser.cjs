'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { build } = require('esbuild')

const moduleId = 'virtual:derate-workbook'
const root = path.resolve(__dirname, '..')
const workbook = require.resolve('exceljs/lib/exceljs.bare.js')
const workbookRoot = path.dirname(path.dirname(workbook))
const sourceZip = require.resolve('jszip', { paths: [workbookRoot] })
const cellXform = path.join(workbookRoot, 'lib/xlsx/xform/sheet/cell-xform.js')

// ExcelJS 4.4.0's inline-string cell parser recognizes rich runs but not
// phonetic annotation. Returning false for <rPh> terminates the worksheet
// row parser and silently drops subsequent cells (including their styles).
// Ignore only these non-value annotation subtrees, just as its shared-string
// parser does. Pin the package and exact three method anchors; an upstream
// change must be reviewed rather than silently receiving a stale patch.
function inlinePhoneticCellSource() {
  const version = JSON.parse(fs.readFileSync(path.join(workbookRoot, 'package.json'), 'utf8')).version
  if (version !== '4.4.0') throw new Error('Review ExcelJS inline phonetic compatibility for the new version')
  let source = fs.readFileSync(cellXform, 'utf8')
  for (const [anchor, replacement] of [
    ['  parseOpen(node) {\n    if (this.parser) {', `  parseOpen(node) {
    if (this.derateInlinePhoneticDepth) {
      this.derateInlinePhoneticDepth++;
      return true;
    }
    if (this.t === 'inlineStr' && (node.name === 'rPh' || node.name === 'phoneticPr')) {
      this.derateInlinePhoneticDepth = 1;
      return true;
    }
    if (this.parser) {`],
    ['  parseText(text) {\n    if (this.parser) {', `  parseText(text) {
    if (this.derateInlinePhoneticDepth) return;
    if (this.parser) {`],
    ['  parseClose(name) {\n    switch (name) {', `  parseClose(name) {
    if (this.derateInlinePhoneticDepth) {
      this.derateInlinePhoneticDepth--;
      return true;
    }
    switch (name) {`]
  ]) {
    if (!source.includes(anchor) || source.indexOf(anchor) !== source.lastIndexOf(anchor))
      throw new Error('ExcelJS inline phonetic source anchor changed')
    source = source.replace(anchor, replacement)
  }
  return source
}

// Browserify's upstream ExcelJS and JSZip distributions contain prebundled
// dependency code. Resolve only lock-installed source instead.
async function buildWorkbookBrowser() {
  let phoneticPatched = false
  const result = await build({
    absWorkingDir: root,
    entryPoints: [workbook],
    platform: 'browser',
    format: 'esm',
    target: 'es2020',
    bundle: true,
    write: false,
    legalComments: 'inline',
    inject: [path.join(__dirname, 'workbook-globals.mjs')],
    metafile: true,
    plugins: [{
      name: 'workbook-browser-boundary',
      setup({ onResolve, onLoad }) {
        const shim = new Map([
          ['buffer', require.resolve('buffer/')],
          ['events', require.resolve('events/')],
          ['process', require.resolve('process/browser')],
          ['stream', require.resolve('readable-stream/readable-browser.js', { paths: [workbookRoot] })]
        ])
        onResolve({ filter: /^(?:buffer|events|process|stream)$/ }, ({ path: id }) => ({ path: shim.get(id) }))
        onResolve({ filter: /^jszip$/ }, () => ({ path: sourceZip }))
        onLoad({ filter: /[\\/]cell-xform\.js$/ }, ({ path: input }) => {
          if (input !== cellXform) return
          phoneticPatched = true
          return { contents: inlinePhoneticCellSource(), loader: 'js', resolveDir: path.dirname(cellXform) }
        })
        onResolve({ filter: /^(?:fs|crypto|\.\.\/csv\/csv)$/ }, ({ path: id, importer }) => {
          if (importer.startsWith(workbookRoot + path.sep)) return { path: id, namespace: 'unused-workbook-api' }
        })
        onLoad({ filter: /.*/, namespace: 'unused-workbook-api' }, ({ path: id }) => ({
          contents: id !== '../csv/csv'
            ? 'module.exports = new Proxy({}, { get() { throw new Error("Workbook Node-only APIs are unavailable") } });'
            : 'module.exports = class { constructor() { throw new Error("Workbook CSV uses the Derate CSV parser") } };'
        }))
      }
    }]
  })
  if (!phoneticPatched) throw new Error('ExcelJS inline phonetic compatibility was not applied')
  for (const input of Object.keys(result.metafile.inputs)) {
    const file = input.replaceAll('\\', '/')
    const modularUuid = /\/node_modules\/uuid\/dist\/(?:esm|cjs)-browser\/[A-Za-z0-9_-]+\.js$/.test(file)
    if ((!modularUuid && /\/(?:dist|browserify)\//.test(file)) || /(?:^|\/)[^/]+\.min\.js$/.test(file)) {
      throw new Error('Prebundled package input is not permitted in workbook: ' + file)
    }
  }
  return result
}

// One lazy build per Vite config, shared by the main graph, workers and notices.
function workbookBuild() {
  let compiled
  return () => (compiled ??= buildWorkbookBrowser())
}

function workbookBrowserPlugin(compile = workbookBuild()) {
  return {
    name: 'derate-workbook-source',
    resolveId(id) {
      if (id === moduleId) return '\0' + moduleId
    },
    async load(id) {
      if (id === '\0' + moduleId) {
        return (await compile()).outputFiles[0].text
      }
    }
  }
}

module.exports = { buildWorkbookBrowser, workbookBuild, workbookBrowserPlugin }

if (require.main === module) {
  buildWorkbookBrowser()
    .then(result => {
      const meta = JSON.stringify(result.metafile, null, 2) + '\n'
      if (process.argv[2]) fs.writeFileSync(process.argv[2], meta)
      else process.stdout.write(meta)
    })
    .catch(error => { console.error(error); process.exitCode = 1 })
}
