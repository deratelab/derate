#!/usr/bin/env node
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { resolveRelease, validationPath, managedReleaseOverlay, managedBuildMode, desktopReleaseArgs } = require('./release-config.cjs')
const { prepareManagedMcpResources } = require('./release-mcp.cjs')

const root = path.resolve(__dirname, '..')
const cargoManifest = path.join(root, 'src-tauri', 'Cargo.toml')
const cargoLock = path.join(root, 'src-tauri', 'Cargo.lock')
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

function optionValue(args, option, usage) {
  if (args.length === 2 && args[0] === option && args[1]) return args[1]
  if (args.length === 1 && args[0].startsWith(`${option}=`) && args[0].length > option.length + 1) {
    return args[0].slice(option.length + 1)
  }
  throw Error(usage)
}

function readJsonVersion(file) {
  const version = JSON.parse(fs.readFileSync(file, 'utf8')).version
  if (typeof version !== 'string' || version.length === 0) throw Error(`Missing version in ${file}`)
  return version
}

function readCargoPackageVersion(file) {
  let inPackage = false
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) {
      if (inPackage) break
      inPackage = trimmed === '[package]'
      continue
    }
    if (!inPackage) continue
    const match = /^version\s*=\s*"([^"]+)"$/.exec(trimmed)
    if (match) return match[1]
  }
  throw Error(`Unable to read package version from ${path.relative(root, file)}`)
}

function readCargoLockVersion(file) {
  for (const block of fs.readFileSync(file, 'utf8').split(/\r?\n\r?\n/)) {
    if (!/^name = "derate"$/m.test(block)) continue
    const match = /^version = "([^"]+)"$/m.exec(block)
    if (match) return match[1]
  }
  throw Error(`Unable to read root package version from ${path.relative(root, file)}`)
}

function releaseVersions() {
  return {
    'package.json': readJsonVersion(path.join(root, 'package.json')),
    'src-tauri/Cargo.toml': readCargoPackageVersion(cargoManifest),
    'src-tauri/tauri.conf.json': readJsonVersion(path.join(root, 'src-tauri', 'tauri.conf.json')),
    'src-tauri/tauri.validation.conf.json': readJsonVersion(path.join(root, 'src-tauri', 'tauri.validation.conf.json')),
    'src-tauri/Cargo.lock': readCargoLockVersion(cargoLock)
  }
}

function verifyVersion(args) {
  const tag = optionValue(args, '--tag', 'Usage: node build/release.cjs verify-version --tag <tag>')
  const match = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(tag)
  if (!match) throw Error('Target tag must use the vX.Y.Z form')
  const version = match[1]
  const files = releaseVersions()
  const mismatches = Object.entries(files).filter(([, value]) => value !== version)
  if (mismatches.length) {
    throw Error(`Version mismatch for target tag ${tag}: ${mismatches.map(([file, value]) => `${file}=${value}`).join(', ')}`)
  }
  console.log(JSON.stringify({ tag, version, readOnly: true, files }, null, 2))
  return 0
}

function collectLicenseFiles() {
  const files = {}
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    files[name] = fs.readFileSync(path.join(root, name))
  }
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name)
      const relative = `${prefix}/${entry.name}`
      if (entry.isSymbolicLink()) throw Error(`Unsupported symlink in license assets: ${relative}`)
      if (entry.isDirectory()) walk(absolute, relative)
      else if (entry.isFile()) files[relative] = fs.readFileSync(absolute)
      else throw Error(`Unsupported license asset: ${relative}`)
    }
  }
  walk(path.join(root, 'LICENSES'), 'LICENSES')
  return files
}

function packageCli(args) {
  const output = optionValue(args, '--output', 'Usage: node build/release.cjs package-cli --output <directory>')
  if (process.platform !== 'win32') throw Error('Standalone CLI packaging currently supports Windows only')
  const version = readJsonVersion(path.join(root, 'package.json'))
  const metadata = spawnSync('cargo', [
    'metadata', '--locked', '--format-version', '1', '--no-deps', '--manifest-path', cargoManifest
  ], { cwd: root, encoding: 'utf8', windowsHide: true })
  if (metadata.error) throw metadata.error
  if (metadata.status !== 0) {
    if (metadata.stderr) process.stderr.write(metadata.stderr)
    throw Error('Unable to resolve Cargo target directory')
  }
  const targetDirectory = JSON.parse(metadata.stdout).target_directory
  if (!targetDirectory) throw Error('Cargo metadata did not report a target directory')
  const build = spawnSync('cargo', [
    'build', '--locked', '--release', '--manifest-path', cargoManifest, '--no-default-features', '--bin', 'derate-catalog'
  ], { cwd: root, stdio: 'inherit', windowsHide: true })
  if (build.error) throw build.error
  if (build.status !== 0) return build.status ?? 1
  const binary = path.join(targetDirectory, 'release', 'derate-catalog.exe')
  if (!fs.existsSync(binary)) throw Error(`Missing built CLI binary: ${binary}`)
  const files = { 'derate-catalog.exe': fs.readFileSync(binary), ...collectLicenseFiles() }
  const names = Object.keys(files).sort()
  files['SHA256SUMS.txt'] = Buffer.from(`${names.map(name => `${sha256(files[name])}  ${name}`).join('\n')}\n`, 'utf8')
  const timestamp = new Date(2000, 0, 1, 0, 0, 0)
  const zipInput = {}
  for (const name of [...names, 'SHA256SUMS.txt'].sort()) {
    zipInput[name] = [new Uint8Array(files[name]), { level: 6, mtime: timestamp }]
  }
  const { zipSync } = require('fflate')
  const bytes = Buffer.from(zipSync(zipInput, { level: 6, mtime: timestamp }))
  const outputDirectory = path.resolve(process.cwd(), output)
  fs.mkdirSync(outputDirectory, { recursive: true })
  const archive = path.join(outputDirectory, `derate-catalog-${version}-windows-x64.zip`)
  fs.writeFileSync(archive, bytes)
  console.log(JSON.stringify({
    version,
    archive,
    bytes: bytes.length,
    sha256: sha256(bytes),
    entries: names.length + 1
  }, null, 2))
  return 0
}

function main(args) {
  const mode = args.shift()
  if (mode === 'tauri') {
    const desktop = desktopReleaseArgs(args)
    if (desktop) return main(desktop)
    const cli = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), ...args],
      { cwd: root, stdio: 'inherit', windowsHide: true })
    if (cli.error) throw cli.error
    return cli.status ?? 1
  }
  if (mode === 'verify-version') return verifyVersion(args)
  if (mode === 'package-cli') return packageCli(args)
  if (!['build', 'dev', 'web', 'inspect'].includes(mode)) {
    throw Error('Usage: node build/release.cjs build|dev|web|inspect [--validation] [-- native CLI arguments] | verify-version --tag <tag> | package-cli --output <directory>')
  }
  const validation = args[0] === '--validation'
  if (validation) args.shift()
  if (args.length && args.shift() !== '--') throw Error('Only --validation is supported before the argument separator')
  if (args.some(argument => /^(?:--config(?:=|$)|-c|--features(?:=|$)|-F)/.test(argument))) {
    throw Error('Release profiles are fixed; use --validation to select the isolated test host')
  }
  if (args.length && ['web', 'inspect'].includes(mode)) throw Error('Native flags require build or dev')
  if (mode === 'inspect') {
    const config = resolveRelease({ validation })
    console.log(JSON.stringify(config, null, 2))
    return 0
  }

  const env = { ...process.env }
  delete env.TAURI_CONFIG
  delete env.DERATE_MANAGED_MCP_BUILD
  delete env.DERATE_MANAGED_MCP_MANIFEST_SHA256
  const managed = managedBuildMode(mode, validation)
  const overlay = JSON.stringify(managedReleaseOverlay())
  if (managed) {
    const manifest = prepareManagedMcpResources()
    env.DERATE_MANAGED_MCP_BUILD = managed
    env.DERATE_MANAGED_MCP_MANIFEST_SHA256 = sha256(Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'))
  }
  // Tauri dev runs only the desktop binary. Build its stdio companion with
  // the same resource mapping and manifest before starting the watcher.
  if (managed === 'dev') {
    const companion = spawnSync('cargo', [
      'build', '--locked', '--manifest-path', cargoManifest, '--bin', 'derate-catalog'
    ], { cwd: root, env: { ...env, TAURI_CONFIG: overlay }, stdio: 'inherit', windowsHide: true })
    if (companion.error) throw companion.error
    if (companion.status !== 0) return companion.status ?? 1
  }
  const cli = mode === 'web'
    ? [path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build', '--mode', validation ? 'workbench-validation' : 'tools']
    : [require.resolve('@tauri-apps/cli/tauri.js'), mode,
      ...(validation ? ['--config', validationPath, '--features', 'workbench-validation'] : []),
      ...(managed ? ['--config', overlay] : []), ...args]
  const child = spawnSync(process.execPath, cli, { cwd: root, env, stdio: 'inherit', windowsHide: true })
  if (child.error) throw child.error
  return child.status ?? 1
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error('Derate release:', error.message)
  process.exitCode = 1
}
