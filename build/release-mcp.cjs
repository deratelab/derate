'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const materialRoot = path.join(root, '.agent', 'release-mcp')
const managedResources = Object.freeze({
  '../.agent/release-mcp/derate-mcp.cjs': 'mcp/derate-mcp.cjs',
  '../.agent/release-mcp/manifest.json': 'mcp/manifest.json'
})
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const allowedBuiltins = new Set([
  'node:worker_threads', 'node:child_process', 'node:fs', 'node:path',
  'node:perf_hooks', 'node:crypto', 'node:stream'
])

function buildManagedMcp() {
  const { buildSync } = require('esbuild')
  // Reuse the independently shipped entry, and verify that the auditable
  // esbuild dependency graph corresponds to those exact emitted bytes.
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  const child = spawnSync(process.execPath, [path.join(root, 'tools/mcp-server/cli.cjs'), '--bundle'], {
    cwd: root, env, maxBuffer: 4 * 1024 * 1024, windowsHide: true
  })
  if (child.error || child.status !== 0 || !child.stdout?.length || child.stderr?.length) {
    throw Error('Unable to build the managed MCP script')
  }
  const bundle = buildSync({
    entryPoints: [path.join(root, 'tools/mcp-server/main.ts')],
    tsconfig: path.join(root, 'tsconfig.tools.json'),
    absWorkingDir: root, bundle: true, write: false,
    platform: 'node', target: 'node20', format: 'cjs', metafile: true, logLevel: 'silent'
  })
  const inputs = Object.keys(bundle.metafile.inputs).map(name => name.replace(/\\/g, '/')).sort()
  if (inputs.some(name => name.includes('node_modules/') ||
      (!name.startsWith('src/') && !name.startsWith('tools/')))) {
    throw Error('Unreviewed managed MCP dependency')
  }
  const output = Object.values(bundle.metafile.outputs)
  if (output.length !== 1 || output[0].imports.some(item => !item.external || !allowedBuiltins.has(item.path))) {
    throw Error('Unsupported managed MCP external dependency')
  }
  const script = Buffer.from(bundle.outputFiles[0].contents)
  if (!script.equals(child.stdout)) throw Error('Managed MCP bundle dependency audit mismatch')
  const manifest = {
    schemaVersion: 'derate.mcp.materials/1.0',
    applicationVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
    script: { path: 'mcp/derate-mcp.cjs', bytes: script.length, sha256: digest(script) }
  }
  return { script, manifest, manifestBytes: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'), inputs,
    builtins: [...new Set(output[0].imports.map(item => item.path))].sort() }
}

function prepareManagedMcpResources() {
  const built = buildManagedMcp()
  // Never follow staging links; only the known two regular files are written.
  for (const directory of [path.join(root, '.agent'), materialRoot]) {
    fs.mkdirSync(directory, { recursive: true })
    const stat = fs.lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() ||
        fs.realpathSync(directory) !== path.join(fs.realpathSync(path.dirname(directory)), path.basename(directory))) {
      throw Error('Invalid managed MCP staging directory')
    }
  }
  for (const [name, bytes] of [['derate-mcp.cjs', built.script], ['manifest.json', built.manifestBytes]]) {
    const file = path.join(materialRoot, name)
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error('Invalid managed MCP staging file')
    }
    // Avoid replacing an identical resource (e.g. a native incremental build).
    if (fs.existsSync(file) && fs.readFileSync(file).equals(bytes)) continue
    // Exclusive create avoids writing through a pre-existing hardlink/symlink.
    if (fs.existsSync(file)) fs.unlinkSync(file)
    fs.writeFileSync(file, bytes, { flag: 'wx' })
  }
  return built.manifest
}

module.exports = { buildManagedMcp, prepareManagedMcpResources, managedResources }
