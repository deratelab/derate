'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { build } = require('esbuild')

const moduleId = 'virtual:derate-workbook'
const root = path.resolve(__dirname, '..')
const workbook = require.resolve('exceljs/lib/exceljs.bare.js')
const workbookRoot = path.dirname(path.dirname(workbook))
const sourceZip = require.resolve('jszip', { paths: [workbookRoot] })

// Browserify's upstream ExcelJS and JSZip distributions contain prebundled
// dependency code. Resolve only lock-installed source instead.
async function buildWorkbookBrowser() {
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
