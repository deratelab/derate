'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { resolveRelease } = require('./release-config.cjs')
const capability = require('../src-tauri/capabilities/default.json')
const packageVersion = require('../package.json').version
const run = (args, env = process.env) => spawnSync(process.execPath, [path.join(__dirname, 'release.cjs'), ...args], { encoding: 'utf8', env })

test('release identity and static assets are fixed; validation only has an isolated local window', () => {
  const standard = resolveRelease()
  const validation = resolveRelease({ validation: true })
  assert.equal(standard.identifier, 'io.github.deratelab.derate')
  assert.equal(standard.mainBinaryName, 'derate')
  assert.equal(validation.identifier, 'io.github.deratelab.derate.validation')
  assert.equal(validation.mainBinaryName, 'derate-validation')
  assert.equal(validation.build.frontendDist, '../dist')
  assert.match(validation.build.beforeDevCommand, /--mode workbench-validation(?: |$)/)
  assert.equal(validation.app.windows[0].url, 'workbench-validation.html')
  for (const config of [standard, validation]) {
    assert.equal(config.app.windows.length, 1)
    assert.equal(config.app.windows[0].label ?? 'main', 'main')
    assert.equal(config.app.windows[0].title, config.productName)
    assert.equal(config.bundle.windows.nsis.installMode, 'currentUser')
    assert.equal(config.plugins, undefined)
    assert.equal(config.bundle.createUpdaterArtifacts, undefined)
    assert.equal(config.bundle.android, undefined)
    assert.equal(config.app.security.csp.split(';').map(item => item.trim()).find(item => item.startsWith('connect-src ')),
      "connect-src 'self' ipc: http://ipc.localhost")
  }
  assert.deepEqual(validation.bundle.icon, standard.bundle.icon)
})

test('main-window capability only grants the expected existing operations', () => {
  assert.deepEqual(capability.windows, ['main'])
  assert.equal(capability.remote, undefined)
  assert.deepEqual(capability.permissions, [
    'core:default', 'core:window:default', 'core:window:allow-show', 'core:window:allow-set-focus',
    'core:window:allow-minimize',
    'core:window:allow-close', 'core:window:allow-start-dragging',
    'core:window:allow-start-resize-dragging', 'core:window:allow-toggle-maximize'
  ])
})

test('pnpm tauri builds use the desktop profiles and preserve the Cargo separator', () => {
  const { desktopReleaseArgs } = require('./release-config.cjs')
  assert.equal(require('../package.json').scripts.tauri, 'node build/release.cjs tauri')
  assert.deepEqual(desktopReleaseArgs(['build']), ['build', '--'])
  assert.deepEqual(desktopReleaseArgs(['dev']), ['dev', '--'])
  assert.deepEqual(desktopReleaseArgs(['-v', 'build', '--no-bundle', '--', '--locked']),
    ['build', '--', '-v', '--no-bundle', '--', '--locked'])
  for (const args of [['info'], ['--version'], ['dev', '--help'], ['build', '-h']]) {
    assert.equal(desktopReleaseArgs(args), null)
  }
})

test('release wrapper rejects user-supplied config and feature flags before launching Tauri', () => {
  for (const flags of [
    ['inspect', '--config', 'external.json'],
    ['tauri', 'build', '--config=external.json'],
    ['tauri', 'dev', '--features=workbench-validation'],
    ['build', '--', '--config=external.json'],
    ['build', '--validation', '--', '-c', 'external.json'],
    ['dev', '--', '--features=workbench-validation'],
    ['dev', '--', '-Fworkbench-validation'],
    ['inspect', '--validation', '--validation']
  ]) {
    const result = run(flags)
    assert.equal(result.status, 1, flags.join(' '))
    assert.match(result.stderr, /^Derate release:/)
    assert.equal(result.stdout, '')
  }
})

test('inspection ignores outside native configuration and reports the checked-in profiles', () => {
  const env = { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: 'example.invalid.override' }) }
  for (const validation of [false, true]) {
    const result = run(['inspect', ...(validation ? ['--validation'] : [])], env)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), resolveRelease({ validation }))
  }
})

test('version rehearsal checks every release manifest and lockfile against a target tag', () => {
  const ok = run(['verify-version', '--tag', `v${packageVersion}`])
  assert.equal(ok.status, 0, ok.stderr)
  const report = JSON.parse(ok.stdout)
  assert.equal(report.tag, `v${packageVersion}`)
  assert.equal(report.version, packageVersion)
  assert.equal(report.readOnly, true)
  assert.deepEqual(report.files, {
    'package.json': packageVersion,
    'src-tauri/Cargo.toml': packageVersion,
    'src-tauri/tauri.conf.json': packageVersion,
    'src-tauri/tauri.validation.conf.json': packageVersion,
    'src-tauri/Cargo.lock': packageVersion
  })
  for (const tag of ['v0.0.0', 'v9.9.9']) {
    const mismatch = run(['verify-version', '--tag', tag])
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.stderr, /^Derate release: Version mismatch/)
    assert.equal(mismatch.stdout, '')
  }
  for (const args of [[], ['--tag'], ['--tag', packageVersion], ['--tag', 'v0.2']]) {
    const invalid = run(['verify-version', ...args])
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /^Derate release:/)
    assert.equal(invalid.stdout, '')
  }
})

test('package-cli requires an explicit output directory before building', () => {
  for (const args of [[], ['--output'], ['--output', 'dist-cli', '--extra']]) {
    const result = run(['package-cli', ...args])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^Derate release: Usage:/)
    assert.equal(result.stdout, '')
  }
})

function findInvalidTauriBinEntries(binDir) {
  const invalid = []
  for (const entry of fs.readdirSync(binDir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (entry.isSymbolicLink()) {
      invalid.push(entry.name)
    } else if (entry.isFile()) {
      if (!entry.name.endsWith('.rs')) invalid.push(entry.name)
    } else if (entry.isDirectory()) {
      const mainFile = path.join(binDir, entry.name, 'main.rs')
      if (!fs.existsSync(mainFile) || !fs.lstatSync(mainFile).isFile()) invalid.push(entry.name)
    } else {
      invalid.push(entry.name)
    }
  }
  return invalid
}

test('src-tauri/src/bin only contains valid Rust binary entry points for Tauri bundling', () => {
  const binDir = path.resolve(__dirname, '..', 'src-tauri', 'src', 'bin')
  assert.deepEqual(findInvalidTauriBinEntries(binDir), [])
  assert.equal(fs.lstatSync(path.join(binDir, 'derate-catalog.rs')).isFile(), true)

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'derate-bin-guard-'))
  try {
    fs.writeFileSync(path.join(tempDir, 'valid.rs'), 'fn main() {}\n')
    fs.mkdirSync(path.join(tempDir, 'nested-bin'))
    fs.writeFileSync(path.join(tempDir, 'nested-bin', 'main.rs'), 'fn main() {}\n')
    fs.mkdirSync(path.join(tempDir, 'helper-module'))
    fs.writeFileSync(path.join(tempDir, 'helper-module', 'unpack.rs'), 'pub fn unpack() {}\n')
    fs.writeFileSync(path.join(tempDir, 'README.md'), 'not a binary\n')
    assert.deepEqual(findInvalidTauriBinEntries(tempDir), ['README.md', 'helper-module'])
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})


test('formal build declares only the two deterministic MCP materials; validation does not', () => {
  const { managedReleaseOverlay } = require('./release-config.cjs')
  const { managedResources } = require('./release-mcp.cjs')
  const standard = resolveRelease()
  const validation = resolveRelease({ validation: true })
  const base = require('../src-tauri/tauri.conf.json')
  assert.deepEqual(managedResources, {
    '../.agent/release-mcp/derate-mcp.cjs': 'mcp/derate-mcp.cjs',
    '../.agent/release-mcp/manifest.json': 'mcp/manifest.json'
  })
  assert.deepEqual(managedReleaseOverlay(), { bundle: { resources: managedResources } })
  assert.deepEqual(standard.bundle.resources, { ...base.bundle.resources, ...managedResources })
  assert.deepEqual(validation.bundle.resources, base.bundle.resources)
  assert.ok(!Object.values(standard.bundle.resources).some(name => /node_modules|node\.exe|npm/i.test(name)))
})

test('managed MCP script and manifest are identical across clean in-memory builds with no npm runtime imports', () => {
  const crypto = require('node:crypto')
  const { buildManagedMcp } = require('./release-mcp.cjs')
  const first = buildManagedMcp()
  const second = buildManagedMcp()
  const cli = spawnSync(process.execPath, [path.resolve(__dirname, '../tools/mcp-server/cli.cjs'), '--bundle'], {
    maxBuffer: 4 * 1024 * 1024
  })
  assert.equal(cli.status, 0, cli.stderr?.toString())
  assert.deepEqual(first.script, cli.stdout)
  assert.deepEqual(first.script, second.script)
  assert.deepEqual(first.manifestBytes, second.manifestBytes)
  assert.deepEqual(first.inputs, second.inputs)
  assert.ok(first.inputs.length > 0)
  assert.ok(first.inputs.every(name => !name.includes('node_modules/')))
  assert.deepEqual(first.inputs.filter(name => !/^(src|tools)\//.test(name)), ['src-tauri/catalog/parameters.json'])
  assert.deepEqual(first.builtins, ['node:child_process', 'node:crypto', 'node:fs', 'node:path', 'node:perf_hooks', 'node:stream', 'node:worker_threads'])
  assert.deepEqual(first.manifest, {
    schemaVersion: 'derate.mcp.materials/1.0',
    applicationVersion: packageVersion,
    script: {
      path: 'mcp/derate-mcp.cjs', bytes: first.script.length,
      sha256: crypto.createHash('sha256').update(first.script).digest('hex')
    }
  })
  assert.deepEqual(JSON.parse(first.manifestBytes.toString('utf8')), first.manifest)
})

test('desktop development prepares the Windows launcher, never the validation or browser host', () => {
  const { managedBuildMode } = require('./release-config.cjs')
  assert.equal(managedBuildMode('dev', false, 'win32'), 'dev')
  for (const os of ['win32', 'linux', 'darwin']) {
    assert.equal(managedBuildMode('build', false, os), '1')
    assert.equal(managedBuildMode('dev', true, os), null)
    assert.equal(managedBuildMode('build', true, os), null)
    assert.equal(managedBuildMode('web', false, os), null)
    if (os !== 'win32') assert.equal(managedBuildMode('dev', false, os), null)
  }
})
