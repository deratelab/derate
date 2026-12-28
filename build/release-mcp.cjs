'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { buildMcpBundle } = require('../tools/mcp-server/cli.cjs')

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
  // Audit the same in-memory result that supplies the staged bytes.
  const bundle = buildMcpBundle()
  const inputs = Object.keys(bundle.metafile.inputs).map(name => name.replace(/\\/g, '/')).sort()
  // The managed MCP bundle shares the reviewed native parameter catalogue with
  // the desktop release, not the rest of the native resource tree (which can
  // contain unrelated release inputs).
  const catalogParameters = 'src-tauri/catalog/parameters.json'
  if (!inputs.includes(catalogParameters) || inputs.some(name => name.includes('node_modules/') ||
      (!name.startsWith('src/') && !name.startsWith('tools/') && name !== catalogParameters))) {
    throw Error('Unreviewed managed MCP dependency')
  }
  const output = Object.values(bundle.metafile.outputs)
  if (output.length !== 1 || output[0].imports.some(item => !item.external || !allowedBuiltins.has(item.path))) {
    throw Error('Unsupported managed MCP external dependency')
  }
  const script = Buffer.from(bundle.outputFiles[0].contents)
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
