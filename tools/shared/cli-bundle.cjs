'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { buildSync } = require('esbuild')

/** One normal esbuild path shared by development CLI, published --bundle
 * and isolated offline tooling. No Node loader, cache or Module internals. */
function buildCliBundle(root, entry, { logLevel = 'silent', forbidDesktop = false } = {}) {
  const config = path.join(root, 'tsconfig.tools.json')
  const bundle = buildSync({
    entryPoints: [entry],
    ...(fs.existsSync(config) ? { tsconfig: config } : { alias: { '@': path.join(root, 'src') } }),
    absWorkingDir: root,
    bundle: true, write: false, platform: 'node', target: 'node20',
    format: 'cjs', metafile: true, logLevel
  })
  if (forbidDesktop && Object.keys(bundle.metafile.inputs).some(file =>
    /(?:node_modules[\\/].*(?:vue|pinia|@tauri-apps)|virtual:derate-workbook)/.test(file)
  )) throw new Error('unsupported-dependency')
  return bundle
}

// The executable bytes are local, deterministic compilation outputs, not
// private input/evidence. Require a real unique file with a normal CJS loader.
// Keep it until process exit because the MCP worker reuses the exact same file.
let directory
let next = 0
function executeBundle(bundle) {
  if (!directory) {
    directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'derate-tool-bundle-'))
    process.once('exit', () => {
      try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
      catch { /* A cleanup failure must not alter the CLI's wire exit/status. */ }
    })
  }
  const file = path.join(directory, 'tool-' + ++next + '.cjs')
  fs.writeFileSync(file, bundle.outputFiles[0].contents, { flag: 'wx', mode: 0o600 })
  return require(file)
}
function loadToolModule(root, entry) {
  return executeBundle(buildCliBundle(root, entry))
}
module.exports = { buildCliBundle, executeBundle, loadToolModule }
