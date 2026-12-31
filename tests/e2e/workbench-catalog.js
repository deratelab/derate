'use strict'

const assert = require('node:assert/strict')
const seed = require('../../src-tauri/resources/catalog/seed-source.json')

// Real Chromium/Worker, with only the Catalog 1.0 native read port mocked.
module.exports = async function verifyCatalog(page, receipt) {
  const draft = seed.parts.find(row => row.mpn === 'DERATE-DEMO-R0603-10K')
  assert.ok(draft)
  const fixture = {
    packageId: seed.packageId, version: seed.version,
    document: seed.documents[0], record: draft,
    archiveSha256: 'd'.repeat(64), generatedAt: seed.generatedAt
  }
  await page.evaluate(async ({ packageId, version, document, record, archiveSha256, generatedAt }) => {
    const prior = window.__TAURI_INTERNALS__.invoke
    const state = (window.__wbCatalogProbe = { calls: [], previous: prior })
    const partKey = record.mfr + ':' + record.mpn
    const { evidence, verification, ...slim } = record
    const part = { partKey, packageId, version, archiveSha256, usage: 'reference', origin: 'embedded', record: slim }
    const summary = {
      protocolVersion: 'derate.catalog/1.0', generation: 3, snapshotKey: 'fixture-seed', projectionBytes: new TextEncoder().encode(JSON.stringify(part)).length,
      mounts: [{ packageId, version, archiveSha256, sourceId: packageId, usage: 'reference',
        enabled: true, priority: 0, generatedAt, partCount: 1, origin: 'embedded' }],
      history: [], counts: { draft: 0, verified: 1, tombstone: 0 }
    }
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (!command.startsWith('catalog_')) return prior(command, args)
      state.calls.push({command, args})
      if (command === 'catalog_local_summary') return structuredClone(summary)
      if (command === 'catalog_local_parts') return {generation: 3, total: 1, offset: 0, projectionBytes: summary.projectionBytes, parts: [structuredClone(part)]}
      if (command === 'catalog_local_hold') return 'fixture-snapshot'
      if (command === 'catalog_local_release') return null
      if (command === 'catalog_local_part') {
        if (args.partKey !== partKey || args.expectedGeneration !== 3 ||
            args.packageId !== packageId || args.version !== version || args.archiveSha256 !== archiveSha256) {
          throw {code: 'stale-generation'}
        }
        return {...part, record: {...slim, evidence, verification}, documents: [document]}
      }
      throw new Error('unexpected or retired Catalog IPC: ' + command)
    }
    await window.__wbGetService().application.clear()
    await window.__wbGetCatalog().loadFacts(true)
  }, fixture)

  try {
    await page.getByRole('tab', { name: '智能选型', exact: true }).click()
    const smart = page.getByTestId('material-view-smart')
    const input = smart.getByRole('textbox').first()
    await input.fill('10k 0603 ±1%')
    await input.press('Control+Enter')
    await smart.getByTestId('smart-outcome').waitFor({timeout: 35000})
    const example = smart.getByTestId('candidate-group-example')
    await example.waitFor()
    assert.equal(await example.getAttribute('aria-expanded'), 'false')
    await example.click()
    const rows = smart.getByTestId('candidate-results').locator('tbody tr').filter({hasText: fixture.record.mpn})
    await rows.first().waitFor({timeout: 15000})
    await rows.first().getByRole('button').filter({hasText:/证据|详情/}).first().click()
    await page.getByTestId('catalog-local-details').getByText(/Derate public reference components|DERATE-REFERENCE-1/).first().waitFor()
    assert.equal(await page.getByTestId('catalog-sync-open').count(), 0)
    const calls = await page.evaluate(() => window.__wbCatalogProbe.calls)
    assert.ok(calls.some(({command}) => command === 'catalog_local_part'))
    assert.ok(calls.every(({command}) => command.startsWith('catalog_local_')))
    receipt.cases.push({entry: 'catalog-1.0-worker-exact-evidence', ok:true})
  } finally {
    await page.evaluate(async () => {
      window.__TAURI_INTERNALS__.invoke = window.__wbCatalogProbe.previous
      await window.__wbGetCatalog().loadFacts(true)
    })
  }
}
