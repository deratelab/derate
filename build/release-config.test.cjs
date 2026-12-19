'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { mergePatch, resolveRelease } = require('./release-config.cjs')

test('JSON merge replaces arrays and does not pollute object prototypes', () => {
  assert.deepEqual(mergePatch({ arr: [1] }, { arr: [] }).arr, [])
  assert.throws(() => mergePatch({}, JSON.parse('{"__proto__":{"bad":1}}')), /Unsafe/)
  assert.equal(Object.prototype.bad, undefined)
})

function withConfig(config, check) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'derate-config-test-'))
  const file = path.join(folder, 'overlay.json')
  try {
    fs.writeFileSync(file, JSON.stringify(config))
    check(file)
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(folder)
  }
}

test('public defaults and validation isolation do not activate legacy env vars', () => {
  for (const validation of [false, true]) {
    const { config, frontend } = resolveRelease({ validation })
    assert.deepEqual(config.plugins.updater.endpoints, [])
    assert.equal(config.plugins.updater.pubkey, '')
    assert.equal(frontend.updaterEnabled, false)
    assert.equal(frontend.remoteAdminUrl, '')
    assert.equal(frontend.feedbackUrl, '')
    assert.equal(config.identifier, validation ? 'io.github.deratelab.derate.validation' : 'io.github.deratelab.derate')
    assert.equal(config.app.windows[0].title, config.productName)
  }
})

test('explicit overlay updates exact CSP origin and leaves base permissions intact', () => {
  const overlay = { plugins: { derateBuild: { feedbackUrl: 'https://feedback.example.test/intake' },
    updater: { endpoints: ['https://first.example.test/latest', 'https://second.example.test/latest'], pubkey: 'fixture' } } }
  withConfig(overlay, file => {
    const { config, frontend } = resolveRelease({ overlayFile: file })
    const base = resolveRelease().config.app.security
    assert.deepEqual(config.plugins.updater.endpoints, overlay.plugins.updater.endpoints)
    assert.ok(frontend.updaterEnabled)
    assert.equal(config.app.security.csp.replace(' https://feedback.example.test', ''), base.csp)
    assert.equal(frontend.feedbackUrl, 'https://feedback.example.test/intake')
  })
})

test('invalid endpoints, updater half-config and mismatched validation identity fail closed', () => {
  const malformed = [
    [{ plugins: { derateBuild: { remoteAdminUrl: 'https://example.test/?password=x' } } }, false],
    [{ plugins: { derateBuild: { feedbackUrl: 'https://user:token@example.test/intake' } } }, false],
    [{ plugins: { updater: { endpoints: ['https://example.test/latest'], pubkey: '' } } }, false],
    [{ identifier: 'io.github.deratelab.other.validation' }, true],
    [{ plugins: { derateBuild: { remoteAdminUrl: 'https://example.test/admin' } } }, true],
    [{ build: { beforeBuildCommand: 'unapproved' } }, false],
  ]
  for (const [patch, validation] of malformed) {
    withConfig(patch, file => assert.throws(() => resolveRelease({ overlayFile: file, validation })))
  }
})
