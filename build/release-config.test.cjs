'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { test } = require('node:test')
const { resolveRelease } = require('./release-config.cjs')
const capability = require('../src-tauri/capabilities/default.json')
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
    assert.deepEqual(Object.keys(config.plugins), ['updater'])
    assert.deepEqual(config.plugins.updater.endpoints, [])
    assert.equal(config.plugins.updater.pubkey, '')
    assert.equal(config.bundle.createUpdaterArtifacts, false)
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
    'core:window:allow-start-resize-dragging', 'core:window:allow-toggle-maximize',
    'updater:default', 'process:allow-restart'
  ])
})

test('release wrapper rejects user-supplied config and feature flags before launching Tauri', () => {
  for (const flags of [
    ['inspect', '--config', 'external.json'],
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
