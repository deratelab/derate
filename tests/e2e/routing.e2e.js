/** Real routing UI + rule Worker + CSV/XLSX bytes; only native boundaries are isolated. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Workbook } = require('exceljs')
const { createHash } = require('node:crypto')
const structuredInput = [
  ['数量', '描述', '厂商料号'],
  ['5', '10kΩ 0603 ±1% 1/10W', ''],
  ['5', '', 'RC0603FR-0710KL'],
  ['3', '', 'XXX-9999-BOGUS'],
  ['4', '10kΩ 0603', ''],
  ['10', '100nF 0603', ''],
  ['5', '', 'CL10B104KB8NNNC'],
  ['5', '2.2uH 3225', ''],
  ['5', '', 'LQH32PN100MGR0'],
  ['5', '10uH 1210', ''],
  ['7', '2kΩ 0603 ±1% 1/10W', 'RC0603FR-0710KL'],
  ['6', '', 'SKFB160808PB2R2M']
]
async function structuredWorkbookFrame() {
  const workbook = new Workbook()
  workbook.addWorksheet('BOM').addRows(structuredInput)
  const importBytes = Buffer.from(await workbook.xlsx.writeBuffer())
  const importMetadata = Buffer.from(
    JSON.stringify({
      name: 'structured-routing.xlsx',
      format: 'xlsx',
      sha256: createHash('sha256').update(importBytes).digest('hex')
    })
  )
  const importFrame = Buffer.alloc(8 + importMetadata.length + importBytes.length)
  importFrame.write('PBF1')
  importFrame.writeUInt32LE(importMetadata.length, 4)
  importMetadata.copy(importFrame, 8)
  importBytes.copy(importFrame, 8 + importMetadata.length)
  return importFrame
}
const { test, receiptDirectory, browserIdentity } = require('./fixtures')
const ACTION_TIMEOUT_MS = Number(process.env.TAURI_VERIFY_ACTION_TIMEOUT_MS || 240000)

test('routing: resistor, MLCC, inductor, BOM and structured Worker export', async ({ page, browser, baseURL, tauriMock }, testInfo) => {
  const RUN_DIR = receiptDirectory(testInfo)
  const BASE = baseURL + '/tools/part-number-routing/browser.html'
  let phase = 'boot'
  const progress = (stage) =>
    fs.writeFileSync(
      path.join(RUN_DIR, 'routing-progress.json'),
      JSON.stringify({ phase, stage, at: new Date().toISOString() })
    )
  const importFrame = await structuredWorkbookFrame()
  const receipt = { ...browserIdentity(browser), cases: [] }
  const diagnostics = []
  const waitForExactText = async (locator, expected, label) => {
    try {
      await locator
        .filter({
          hasText: new RegExp('^' + expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')
        })
        .waitFor({ timeout: ACTION_TIMEOUT_MS })
    } catch (error) {
      const actual = await locator.innerText().catch(() => '<unavailable>')
      throw new Error(
        label + ': expected ' + JSON.stringify(expected) + ', actual ' + JSON.stringify(actual),
        { cause: error }
      )
    }
    assert.equal(await locator.innerText(), expected, label)
  }
  try {
    await page.setViewportSize({ width: 1440, height: 1000 })
    page.on('pageerror', (error) => diagnostics.push(error.message))
    page.setDefaultTimeout(ACTION_TIMEOUT_MS)
    page.setDefaultNavigationTimeout(ACTION_TIMEOUT_MS)
    await tauriMock(
      ({ frame }) => {
        // These independent RC/CL oracles require explicit manufacturer admission.
        localStorage.setItem(
          'tool-desktop-settings:v1',
          JSON.stringify({
            schemaVersion: 1,
            manufacturers: {
              resistor: ['giantohm', 'yageo'],
              mlcc: ['cctc', 'samsung'],
              inductor: ['scientic', 'murata']
            }
          })
        )
        window.__routingRunEvidence = []
        const NativeWorker = window.Worker
        window.Worker = class ObservedMaterialWorker extends NativeWorker {
          constructor(url, options) {
            super(url, options)
            if (String(url).includes('/features/materials/worker.ts'))
              this.addEventListener('message', (event) => {
                if (event.data?.ok && event.data.result?.ruleEvidence)
                  window.__routingRunEvidence.push(event.data.result)
              })
          }
        }
        window.__routingSaved = []
        window.__routingFileCalls = { choose: 0, consume: 0 }
        let grantAvailable = false
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
        return {

          transformCallback: () => 1,
          unregisterCallback() {},
          invoke: async (cmd, args) => {
            if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
            if (cmd === 'catalog_local_release') return null
            if (cmd === 'catalog_local_summary')
              return {
                protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
                mounts: [], history: [], counts: {draft: 0, verified: 0, tombstone: 0}
              }
            if (cmd === 'material_file_choose') {
              window.__routingFileCalls.choose++
              grantAvailable = true
              return 'structured-workbook-grant'
            }
            if (cmd === 'material_file_consume') {
              if (!grantAvailable || args.token !== 'structured-workbook-grant')
                throw new Error('invalid browser file grant')
              window.__routingFileCalls.consume++
              grantAvailable = false
              return new Uint8Array(frame).buffer
            }
            if (cmd === 'plugin:event|listen') return 1
            if (cmd === 'plugin:event|unlisten') return null
            if (cmd === 'material_file_export') {
              window.__routingSaved.push(
                Array.from(
                  new Uint8Array(args.buffer ?? args, args.byteOffset ?? 0, args.byteLength)
                )
              )
              return true
            }
            throw new Error('unsupported browser IPC: ' + cmd)
          }
        }
      },
      { frame: Array.from(importFrame) }
    )
    await page.route(url => url.origin === baseURL && url.pathname.startsWith('/tools/'), async (route) => {
      if (
        !route.request().isNavigationRequest() ||
        new URL(route.request().url()).pathname.endsWith('.html')
      )
        return route.fallback()
      const response = await route.fetch({ url: BASE, maxRedirects: 0 })
      await route.fulfill({ response })
    })
    let fullReloads = 0
    page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
      if (String(payload).includes('full-reload')) fullReloads++
    }))
    const warmTrace = receipt.preparation = []
    const openRouting = async () => {
      await page.goto(BASE + '?view=resistor', { waitUntil: 'commit' })
      await page.waitForFunction(() => window.__routingReady === true)
    }
    let warmed = false
    for (let round = 1; round <= 5; round++) {
      progress('prepare-file-worker-' + round)
      const before = fullReloads
      const diagnosticStart = diagnostics.length
      let error
      try {
        await openRouting()
        await page.evaluate(async () => {
          const { FileService } = await import('/src/features/materials/files/client.ts')
          let warmArtifact
          const files = new FileService({
            choose: async () => null,
            consume: async token => {
              if (token !== 'prepare-file' || !warmArtifact) throw new Error('unexpected warm-up grant')
              return warmArtifact
            }
          })
          for (const format of ['csv', 'xlsx']) {
            const result = await files.export(['描述'], [['依赖预热']], format)
            if (!result.bytes.length) throw new Error('File Worker warm-up returned no bytes')
            // The parser has additional lazy metadata dependencies; warm the actual
            // import Worker before the independently measured native-mocked UI import.
            warmArtifact = { name: 'prepare.' + format, format, sha256: '', bytes: result.bytes }
            const parsed = await files.consume('prepare-file')
            if (parsed.sheet.rows[0]?.cells[0]?.display !== '依赖预热')
              throw new Error('File Worker warm-up import returned unexpected data')
          }
        })
      } catch (caught) {
        error = caught
      }
      // Re-optimization messages may trail the response; only preparation may retry.
      await page.waitForTimeout(2000)
      warmTrace.push({ round, reloads: fullReloads - before, error: error?.message,
        diagnostics: diagnostics.slice(diagnosticStart) })
      if (fullReloads === before) {
        if (error) throw error
        assert.deepEqual(diagnostics.slice(diagnosticStart), [], 'routing preparation has no unexplained error')
        warmed = true
        break
      }
    }
    assert.equal(warmed, true, 'Vite reload did not settle during File Worker preparation')
    diagnostics.length = 0 // any cold optimizer diagnostics are retained in receipt.preparation
    progress('ready')
    const specView = page.getByTestId('material-view-spec')
    const smartView = page.getByTestId('material-view-smart')
    const selectFirst = async (host) => {
      const table = host.getByTestId('candidate-results').first()
      const addChecked = host.getByRole('button', { name: '加入选型结果', exact: true }).first()
      progress('waiting-candidate-rows')
      await table.locator('tbody tr').first().waitFor()
      progress('candidate-rows-ready')
      assert.equal(await addChecked.isDisabled(), true, '未勾选候选时加入选型结果按钮应为禁用态')
      await table.locator('label.el-checkbox').first().click()
      progress('checkbox-clicked')
      assert.equal(await table.locator('input[type="checkbox"]').first().isChecked(), true)
      assert.equal(await addChecked.isDisabled(), false, '勾选候选后加入选型结果按钮应启用')
      await addChecked.click()
      progress('selected')
    }
    const openSpecCategory = async (category) => {
      await page.getByTestId('material-tab-spec').click()
      await specView.waitFor()
      await specView.getByTestId(`spec-category-${category}`).click()
      await page.waitForFunction(
        (cat) =>
          document.querySelector('[data-testid="material-view-spec"]')?.getAttribute('data-category') === cat,
        category
      )
      return specView
    }
    const openSmartIntent = async (intent, scope) => {
      await page.getByTestId('material-tab-smart').click()
      await smartView.waitFor()
      await smartView.getByTestId(`smart-intent-${intent}`).click()
      if (intent === 'fuzzy' && scope) {
        await smartView.getByTestId(`smart-fuzzy-cat-${scope}`).click()
      } else if (intent === 'parse' && scope) {
        await smartView.getByTestId(`smart-parse-cat-${scope}`).click()
      }
      return smartView
    }
    phase = 'search'
    progress('begin')
    // 规格匹配初始投影至电阻，空表单并呈现快捷示例引导；同时校验单行品类条与四类 IC 预留位禁用
    assert.equal(await specView.getAttribute('data-category'), 'resistor')
    for (const ic of ['mcu', 'charger']) {
      const reserved = specView.getByTestId(`spec-category-reserved-${ic}`)
      assert.equal(await reserved.getAttribute('aria-disabled'), 'true')
      assert.equal(await reserved.evaluate(el => el.tagName), 'SPAN')
    }
    for (const category of ['dcdc', 'ldo']) {
      await specView.getByTestId('spec-category-reserved-' + category).click()
      const panel = specView.getByTestId('power-spec-panel')
      await panel.getByTestId('power-field-inputMin').fill('bad')
      await panel.getByTestId('power-submit').click()
      await panel.getByRole('alert').waitFor()
      await panel.getByTestId('power-field-inputMin').fill('1500mV')
      await panel.getByTestId('power-submit').click()
      await panel.getByTestId('power-results').waitFor({ state: 'attached' })
      assert.match(await panel.getByText('候选记录', { exact: false }).innerText(), /0/)
    }
    await specView.getByTestId('spec-category-resistor').click()
    assert.equal(await specView.getByPlaceholder('如 10k / 4.7k / 100R').inputValue(), '')
    await specView.getByTestId('category-empty-guide').first().waitFor()
    await openSmartIntent('fuzzy', 'resistor')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('10kΩ 0603')
    await smartView.getByRole('button', { name: '搜索', exact: true }).click()
    await selectFirst(smartView)
    assert((await smartView.innerText()).includes('GR0603F10KT5G00'))
    const recent = smartView.getByTestId('smart-recent-queries')
    await recent.waitFor()
    assert.equal(await smartView.getByTestId('smart-empty-guide').filter({ visible: true }).count(), 0)
    const savedQuery = recent.getByRole('button', { name: '10kΩ 0603', exact: true })
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('changed draft')
    const previousRuns = await page.evaluate(() => window.__routingRunEvidence.length)
    await savedQuery.click()
    await page.waitForFunction((count) => window.__routingRunEvidence.length > count, previousRuns)
    assert.equal(await smartView.getByRole('textbox', { name: '智能选型输入' }).inputValue(), '10kΩ 0603')
    await recent.waitFor()
    await smartView.locator('.fuzzy-mode tbody tr').first().waitFor()

    const contrastRatios = []
    const luminance = (color) => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => {
        const c = v / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
    }
    for (const dark of [false, true]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), dark)
      for (const state of ['normal', 'hover', 'focus']) {
        await page.mouse.move(0, 0)
        await savedQuery.evaluate((el) => el.blur())
        if (state === 'hover') await savedQuery.hover()
        if (state === 'focus') await savedQuery.focus()
        const colors = await savedQuery.evaluate(async (el) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const style = getComputedStyle(el)
          return { color: style.color, background: style.backgroundColor }
        })
        const a = luminance(colors.color), b = luminance(colors.background)
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        assert.ok(ratio >= 4.5, `recent query contrast ${ratio} in ${dark ? 'dark' : 'light'} / ${state}`)
        contrastRatios.push({ theme: dark ? 'dark' : 'light', state, ratio })
      }
    }
    await savedQuery.evaluate((el) => el.blur())
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
    receipt.cases.push({ entry: 'recent-query-visible-after-results-reuse-and-theme-contrast', contrastRatios })
    receipt.cases.push({ entry: 'search', expected: 'GR0603F10KT5G00', source: 'rules-only' })
    phase = 'spec'
    progress('begin')
    const resistor = await openSpecCategory('resistor')
    await resistor.getByPlaceholder('如 10k / 4.7k / 100R').fill('10kΩ')
    await resistor.locator('.spec-form .el-form-item').filter({ hasText: '封装' }).locator('.el-select').click()
    await page.getByRole('option', { name: '0603', exact: true }).click()
    await resistor.locator('.spec-form .el-form-item').filter({ hasText: '精度' }).locator('.el-select').click()
    await page.getByRole('option', { name: /^±1%/ }).click()
    await resistor.getByRole('button', { name: '匹配选型', exact: true }).click()
    await selectFirst(resistor)
    assert((await resistor.innerText()).includes('GR0603F10KT5G00'))
    receipt.cases.push({ entry: 'spec', expected: 'GR0603F10KT5G00' })
    phase = 'parse'
    progress('begin')
    await openSmartIntent('parse', 'resistor')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('RC0603FR-0710KL')
    await smartView.getByRole('button', { name: '解析', exact: true }).click()
    const parsed = smartView.locator('[aria-label="品类料号解析"]')
    await parsed.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
    assert((await parsed.innerText()).includes('0603 10kΩ ±1% 1/10W'))
    assert.equal(await parsed.getByTestId('resistor-parse-description').innerText(), '0603 10kΩ ±1% 1/10W')
    assert.equal(await parsed.getByTestId('resistor-parse-missing').count(), 0)
    await parsed.getByRole('button', { name: '加入结果', exact: true }).first().click()
    receipt.cases.push({ entry: 'parse', expected: 'RC0603FR-0710KL' })
    phase = 'bom'
    progress('begin')
    await page.getByTestId('material-tab-bom').click()
    const bom = page.getByTestId('material-view-bom')
    await bom
      .getByLabel('BOM 文本输入')
      .fill(
        'RC0603FR-0710KL\nCL10B104KB8NNNC\n10kΩ 0603 ±1% 1/10W\nLQH32PN100MGR0\n100nF 0603 X7R\n0603'
      )
    await bom.getByRole('button', { name: '批量匹配', exact: true }).click()
    const bomRows = bom.locator('.bom-table .el-table__body-wrapper tbody tr')
    await page.waitForFunction(
      () => document.querySelectorAll('.bom-table .el-table__body-wrapper tbody tr').length === 6
    )
    // The explicit source PN is a review-required identity, not an automatic target.
    // Wait for actual completion/publication before reading the retained candidate pool.
    await page.waitForFunction(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      const { materialSessionView } = await import('/src/views/tools/part-number/sessionView.ts')
      const service = getMaterialService()
      const rows = service.workspace.current.rows.filter(row => row.entry === 'bom')
      const row = rows[1]
      const run = row ? service.application.view(row.id) : null
      return rows.length === 6 && materialSessionView(service.workspace).activeActions.value === 0 &&
        service.workspace.current.jobs.every(job => job.state !== 'running') &&
        row?.lastRun?.state === 'completed' && run?.id === row.lastRun.id && run.availableCount > 0
    })
    const explicitSource = await page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      return getMaterialService().workspace.current.rows.filter(row => row.entry === 'bom')[1]
    })
    assert.equal(explicitSource.source.input.input.text, 'CL10B104KB8NNNC')
    assert.equal(explicitSource.selection, null, 'review-required source PN must not be applied automatically')
    await waitForExactText(
      bomRows.nth(1).locator('.bom-status'),
      '需人工核对',
      'row 2 review-required BOM status'
    )
    assert.equal(await bomRows.nth(1).locator('[data-testid^="bom-clear-target-"]').count(), 0)
    progress('bom-rows-ready')
    assert((await bomRows.nth(5).innerText()).includes('0603'))
    const target = bomRows.nth(1).locator('.el-select input').first()
    await target.fill('CL10B104KB8NNNC')
    progress('bom-target-entered')
    await page
      .getByRole('option', { name: /^CL10B104KB8NNNC(?: ·|$)/ })
      .first()
      .click()
    progress('bom-option-selected')
    await bomRows.nth(1).locator('[data-testid^="bom-clear-target-"]').waitFor()
    assert((await bomRows.nth(1).innerText()).includes('CL10B104KB8NNNC'))
    progress('bom-target-applied')
    receipt.cases.push({
      entry: 'bom',
      physicalRows: 6,
      explicitTarget: 'CL10B104KB8NNNC',
      automaticApplication: false
    })
    // Current category cases replace the three retired category harnesses.
    const revealCandidate = async (host, partNumber, poolOwner = host) => {
      await host.getByTestId('candidate-results').first().locator('tbody tr').first().waitFor()
      const batches = new Set()
      while (true) {
        const range = poolOwner.getByTestId('pool-page-range')
        const signature = (await range.count()) ? await range.innerText() : 'only-batch'
        if (batches.has(signature)) throw new Error('Worker page did not advance: ' + signature)
        batches.add(signature)
        const groups = host.locator('.candidate-result-group')
        if (!(await groups.count())) {
          const row = host
            .getByTestId('candidate-results')
            .locator('tbody tr')
            .filter({ hasText: partNumber })
            .first()
          if (await row.count()) return row
        }
        for (let index = 0; index < (await groups.count()); index++) {
          const group = groups.nth(index)
          const toggle = group.locator('.candidate-result-group-toggle')
          if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
          while (true) {
            const row = group
              .getByTestId('candidate-results')
              .locator('tbody tr')
              .filter({ hasText: partNumber })
              .first()
            if (await row.count()) return row
            const next = group.getByTestId('candidate-next-page')
            if (!(await next.count())) break
            const before = await group.getByTestId('candidate-page-range').innerText()
            const end = Number(before.match(/–(\d+)/)[1])
            await next.click()
            await group
              .getByTestId('candidate-page-range')
              .filter({ hasText: new RegExp('^' + (end + 1) + '–') })
              .waitFor()
          }
        }
        const next = poolOwner.getByTestId('pool-next-page')
        if (!(await next.count()) || (await next.isDisabled()))
          throw new Error('Expected independent PN absent from complete UI pool: ' + partNumber)
        const end = Number(signature.match(/–(\d+)/)[1])
        await next.click()
        await range.filter({ hasText: new RegExp('当前批次\\s*' + (end + 1) + '–') }).waitFor()
      }
    }
    const selectLiteral = async (host, partNumber, poolOwner = host) => {
      const row = await revealCandidate(host, partNumber, poolOwner)
      await row.locator('label.el-checkbox').click()
      assert.equal(await row.locator('input[type="checkbox"]').isChecked(), true)
      await host.getByRole('button', { name: '加入选型结果', exact: true }).first().click()
    }
    phase = 'mlcc'
    progress('begin')
    await openSmartIntent('fuzzy', 'mlcc')
    const inactiveFuzzyBg = await smartView
      .getByTestId('smart-fuzzy-cat-resistor')
      .evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.equal(inactiveFuzzyBg, 'rgba(0, 0, 0, 0)', '品类模糊下非激活品类胶囊不得残留浅灰底色')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('100nF 0603')
    await smartView.getByRole('button', { name: '搜索', exact: true }).click()
    await smartView.getByTestId('fuzzy-source').locator('button[aria-label*="100nF 0603"]').waitFor()
    assert.equal(
      await smartView.getByRole('textbox', { name: '智能选型输入' }).inputValue(),
      '100nF 0603',
      '品类模糊提交后输入框必须保留已提交原文'
    )
    await revealCandidate(smartView.locator('.fuzzy-mode'), 'TCC0603X7R104K500CT', smartView)
    const fullMlccCount = await page.evaluate(
      () => window.__routingRunEvidence.at(-1).availableCount
    )
    assert.ok(fullMlccCount > 20, '原料号由完整池而非首20条可达')
    const groupCounts = (
      await smartView.locator('.fuzzy-mode .candidate-result-group-toggle').allTextContents()
    ).map((label) => Number(label.match(/（(\d+)）/)[1]))
    assert.equal(
      groupCounts.reduce((sum, count) => sum + count, 0),
      fullMlccCount,
      '先完整分组再分页，组计数覆盖本次整个displayPool'
    )
    assert.ok((await smartView.locator('.fuzzy-mode tbody tr').count()) <= 32, '页面只持有限组页')
    receipt.cases.push({
      entry: 'mlcc-search',
      input: '100nF 0603',
      expected: 'TCC0603X7R104K500CT'
    })
    const mlcc = await openSpecCategory('mlcc')
    await mlcc
      .locator('.spec-form .el-form-item')
      .filter({ hasText: '容值' })
      .locator('input')
      .fill('100nF')
    for (const [label, value] of [
      ['封装', '0603'],
      ['介质', 'X7R']
    ]) {
      await mlcc
        .locator('.spec-form .el-form-item')
        .filter({ hasText: label })
        .locator('.el-select')
        .click()
      await page.getByRole('option', { name: value, exact: true }).click()
    }
    await mlcc.getByRole('button', { name: '匹配选型', exact: true }).click()
    await mlcc.getByTestId('spec-source').waitFor()
    await selectLiteral(mlcc.locator('.spec-mode'), 'TCC0603X7R104K500CT', mlcc)
    receipt.cases.push({
      entry: 'mlcc-spec',
      input: '100nF / 0603 / X7R',
      expected: 'TCC0603X7R104K500CT'
    })
    for (const [voltage, expectedGroup, relationText] of [
      ['50V', 'exact', '耐压相等'],
      ['25V', 'compatible', '耐压满足但不同（要求25V，候选50V）']
    ]) {
      await openSmartIntent('fuzzy', 'mlcc')
      const text = `100nF 0603 X7R ${voltage} ±10%`
      await smartView.getByRole('textbox', { name: '智能选型输入' }).fill(text)
      await smartView.getByRole('button', { name: '搜索', exact: true }).click()
      await smartView.getByTestId('fuzzy-source').locator(`button[aria-label*=${JSON.stringify(text)}]`).waitFor()
      const row = await revealCandidate(smartView.locator('.fuzzy-mode'), 'TCC0603X7R104K500CT', smartView)
      assert.ok(
        (await row.getByTestId('candidate-spec-match-score').getAttribute('aria-label')).includes(
          relationText
        )
      )
      assert.equal(
        await row
          .locator('xpath=ancestor::section[contains(@class,"candidate-result-group")]')
          .getAttribute('data-group'),
        expectedGroup
      )
    }
    await openSmartIntent('parse', 'mlcc')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('CL10B104KB8NNNC')
    await smartView.getByRole('button', { name: '解析', exact: true }).click()
    const mlccParse = smartView.locator('[aria-label="品类料号解析"]')
    await mlccParse
      .getByTestId('candidate-results')
      .getByText('CL10B104KB8NNNC', { exact: true })
      .waitFor()
    await mlccParse.getByRole('button', { name: '加入结果', exact: true }).click()
    receipt.cases.push({ entry: 'mlcc-parse', expected: 'CL10B104KB8NNNC' })

    phase = 'inductor'
    progress('begin')
    await openSmartIntent('fuzzy', 'inductor')
    for (const text of ['功率电感', '10uH']) {
      await smartView.getByRole('textbox', { name: '智能选型输入' }).fill(text)
      await smartView.getByRole('button', { name: '搜索', exact: true }).click()
      await smartView.getByTestId('fuzzy-source').locator(`button[aria-label*=${JSON.stringify(text)}]`).waitFor()
      assert.equal(
        await smartView.locator('.fuzzy-mode [data-testid="candidate-results"] tbody tr').count(),
        0
      )
      assert.match(await smartView.locator('.fuzzy-mode .smart-results-header').innerText(), /共 0 条候选/)
      assert.equal(
        await smartView.locator('.fuzzy-mode .smart-results-header').getByRole('button', { name: '加入选型结果', exact: true }).isDisabled(),
        true,
        '电感模糊搜索 0 条候选时加入选型结果按钮必须禁用'
      )
      assert.equal(await smartView.getByRole('textbox', { name: '智能选型输入' }).inputValue(), text)
      progress('inductor-search:' + text)
      receipt.cases.push({
        entry: text === '功率电感' ? 'inductor-keyword-search' : 'inductor-description-search',
        input: text,
        candidates: 0,
        reason: 'no encoder or Catalog facts'
      })
    }
    const inductor = await openSpecCategory('inductor')
    for (const [value, dcr] of [
      ['2.2uH', '50mΩ'],
      ['10uH', '240mΩ']
    ]) {
      const form = inductor.locator('.spec-form')
      await form.getByPlaceholder('如 10uH / 4.7uH / 100nH').fill(value)
      await form.getByPlaceholder('如 240mΩ').fill(dcr)
      const pkgVal = value === '2.2uH' ? '3225' : '1210'
      const pkgSelect = form.locator('.el-form-item').filter({ hasText: '封装' }).locator('.el-select')
      await pkgSelect.click()
      await page.getByRole('option', { name: pkgVal, exact: true }).click()
      await form.getByPlaceholder('如 0.85A').fill('1A')
      if (value === '2.2uH') {
        await form
          .locator('.el-form-item')
          .filter({ hasText: '精度' })
          .locator('.el-select')
          .click()
        await page.getByRole('option', { name: /^±20%/ }).click()
      }
      await inductor.getByRole('button', { name: '匹配选型', exact: true }).click()
      await inductor.getByTestId('spec-source').locator(`button[aria-label*=${JSON.stringify(value.replace("uH", "μH"))}]`).waitFor()
      assert.equal(
        await inductor.locator('.spec-mode [data-testid="candidate-results"] tbody tr').count(),
        0
      )
      assert.equal(
        await inductor.locator('.spec-mode .results-header').getByRole('button', { name: '加入选型结果', exact: true }).isDisabled(),
        true,
        '电感规格匹配 0 条候选时加入选型结果按钮必须禁用'
      )
      assert.match(await inductor.getByTestId('spec-diagnostics').innerText(), /封装: 规格字段无效/)
      assert.equal(await form.getByPlaceholder('如 240mΩ').inputValue(), dcr.replace('mΩ', ''))
      assert.equal(await form.locator('[data-quantity-field="dcr"] select').inputValue(), 'mΩ')
      assert.equal(await form.getByPlaceholder('如 0.85A').inputValue(), '1')
      assert.equal(await form.locator('[data-quantity-field="current"] select').inputValue(), 'A')
      progress('inductor-spec:' + value)
      receipt.cases.push({
        entry: value === '2.2uH' ? 'inductor-spec-2.2uH' : 'inductor-spec-10uH',
        input: [value, dcr, '1A', '±20%'],
        candidates: 0
      })
    }
    await openSmartIntent('parse', 'inductor')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('LQH32PN100MGR0')
    const lqhEvidenceStart = await page.evaluate(() => window.__routingRunEvidence.length)
    await smartView.getByRole('button', { name: '解析', exact: true }).click()
    const inductorParse = smartView.locator('[aria-label="品类料号解析"]')
    await inductorParse.getByTestId('parse-source').locator('button[aria-label*="LQH32PN100MGR0"]').waitFor()
    await page.waitForFunction(
      (mark) =>
        window.__routingRunEvidence
          .slice(mark)
          .some(
            (view) =>
              view.inputEvidence?.kind === 'parse' &&
              view.blocked &&
              view.ruleEvidence.some(
                (parsed) =>
                  parsed.status === 'ambiguous' &&
                  parsed.matches.some((match) => match.partNumber === 'LQH32PN100MGR0')
              )
          ),
      lqhEvidenceStart
    )
    await inductorParse
      .getByText('解析存在歧义；保留原料号，未形成可选身份', { exact: true })
      .waitFor()
    assert.ok(
      await page.evaluate(
        (mark) =>
          window.__routingRunEvidence
            .slice(mark)
            .some(
              (view) =>
                view.inputEvidence?.kind === 'parse' &&
                view.inputEvidence?.partNumber === 'LQH32PN100MGR0' &&
                view.inputEvidence?.category === 'inductor' &&
                view.blocked === true &&
                view.request === null &&
                view.availableCount === 0 &&
                view.ruleEvidence.some(
                  (parsed) =>
                    parsed.status === 'ambiguous' &&
                    parsed.matches.length >= 2 &&
                    parsed.matches.some((match) => match.partNumber === 'LQH32PN100MGR0')
                )
            ),
        lqhEvidenceStart
      )
    )
    assert.equal(
      await inductorParse.locator('.parse-result').count(),
      0,
      '不将matches[0]显示为唯一身份'
    )
    progress('inductor-ambiguous-evidence')
    assert.equal(await inductorParse.getByTestId('candidate-results').count(), 0)
    receipt.cases.push({
      entry: 'inductor-ambiguous-parse',
      input: 'LQH32PN100MGR0',
      workerStatus: 'ambiguous',
      uiDiagnostic: 'explicit ambiguous outcome with Murata admitted; no unique identity',
      selected: false
    })
    await openSmartIntent('auto')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('LQH32PN100MGR0')
    await smartView.getByRole('button', { name: '查询', exact: true }).click()
    await smartView.getByText('解析存在歧义；保留原料号，未形成可选身份', { exact: true }).waitFor()
    assert.equal(await smartView.locator('.parse-result').count(), 0)
    assert.equal(await smartView.getByTestId('candidate-results').count(), 0)
    assert.equal(await smartView.getByRole('textbox', { name: '智能选型输入' }).inputValue(), 'LQH32PN100MGR0')
    await openSmartIntent('parse', 'inductor')
    await smartView.getByRole('textbox', { name: '智能选型输入' }).fill('SKFB160808PB2R2M')
    await smartView.getByRole('button', { name: '解析', exact: true }).click()
    await inductorParse
      .getByTestId('candidate-results')
      .getByText('SKFB160808PB2R2M', { exact: true })
      .waitFor()
    await inductorParse.getByRole('button', { name: '加入结果', exact: true }).click()
    receipt.cases.push({
      entry: 'inductor-parse',
      expected: 'SKFB160808PB2R2M',
      trust: 'unverified'
    })

    phase = 'structured-file'
    progress('begin')
    await page.getByTestId('material-tab-bom').click()
    if (!(await bom.getByLabel('BOM 文本输入').isVisible())) await bom.getByRole('button', { name: '展开输入区', exact: true }).click()
    await bom.getByLabel('BOM 文本输入').fill('')
    const fileDocument = await page.evaluate(() => performance.timeOrigin)
    await bom.getByTestId('bom-select-file').click()
    const importedNotice = bom.getByText('已导入 11 行，保留来源列与物理行号', { exact: true })
    await page.waitForFunction((timeOrigin) => performance.timeOrigin !== timeOrigin ||
      document.querySelector('[data-testid="material-view-bom"] .bom-error') ||
      document.body.innerText.includes('已导入 11 行，保留来源列与物理行号'), fileDocument)
    assert.equal(await page.evaluate(() => performance.timeOrigin), fileDocument,
      'document must not reload during the real XLSX import')
    assert.equal(await bom.locator('.bom-error').count(), 0,
      'XLSX import error: ' + await bom.locator('.bom-error').allTextContents())
    await importedNotice.waitFor()
    assert.equal(await bomRows.count(), 17)
    await bom.getByRole('button', { name: '批量匹配', exact: true }).click()
    const mixedSummary = bom.getByText(/^BOM 匹配未全部完成：共 11 行，.*（自动填入草稿 \d+ 行/)
    await mixedSummary.waitFor()
    const counts = (await mixedSummary.innerText()).match(
      /完成 (\d+)、部分完成 (\d+)、受阻 (\d+)、失败 (\d+)、取消 (\d+)、未处理 (\d+)（/
    )
    assert(counts, 'all disjoint outcome counts must be visible')
    const [complete, partial, blocked, failed, cancelled, unprocessed] = counts.slice(1).map(Number)
    assert.equal(complete + partial + blocked + failed + cancelled + unprocessed, 11)
    assert.deepEqual([complete, partial, blocked, failed, cancelled, unprocessed], [9, 0, 2, 0, 0, 0])
    await bom.getByTestId('bom-apply-verified-selected').filter({ hasText: '应用已核验' }).waitFor()
    assert.equal(await bom.getByTestId('bom-apply-verified-selected').isDisabled(), true)
    progress('structured-rows-complete')
    const imported = (index) => bomRows.nth(6 + index)
    for (let index = 0; index < 11; index++) {
      const raw = await imported(index).innerText()
      for (const cell of structuredInput[index + 1].filter(Boolean))
        assert(raw.includes(cell), 'source cell preserved: ' + cell)
    }
    for (const [index, category] of [
      [0, '电阻'],
      [4, '电容'],
      [6, '电感']
    ])
      assert((await imported(index).innerText()).includes(category))
    const readImportedSelections = async () => page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      return getMaterialService().workspace.current.rows
        .filter(row => row.entry === 'import' && typeof row.source.selectionOf !== 'string')
        .map(row => row.selection)
    })
    const initialImportedSelections = await readImportedSelections()
    // Without a trusted Catalog identity, an explicit manufacturer PN
    // (even if decodable by rules) is review-required. A 10kΩ source conflicting
    // with explicitly written 2kΩ must not automatically publish a replacement.
    assert.equal(initialImportedSelections.length, 11)
    const automaticDraftRows = initialImportedSelections.flatMap((selection, index) =>
      selection ? [{ index, partNumber: selection.fact.entry.partNumber }] : []
    )
    assert.deepEqual(automaticDraftRows, [
      { index: 0, partNumber: 'GR0603F10KT5G00' },
      { index: 3, partNumber: 'GR0603J10KT5G00' }
    ])
    for (const index of [1, 2, 4, 5, 6, 7, 8, 9, 10])
      assert.equal(initialImportedSelections[index], null, 'row ' + index + ' must remain unselected')
    for (const index of [1, 5, 9, 10])
      await waitForExactText(
        imported(index).locator('.bom-status'),
        '需人工核对',
        'imported row ' + index + ' review-required status'
      )
    const conflict = await page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      const service = getMaterialService()
      const row = service.workspace.current.rows
        .filter(item => item.entry === 'import' && typeof item.source.selectionOf !== 'string')[9]
      const run = service.application.view(row.id)
      return {
        coreValue: run.request?.coreValue,
        package: run.request?.package,
        complete: run.complete,
        availableCount: run.availableCount,
        automaticSourceIdentity: run.inputEvidence.automaticSourceIdentity,
        diagnostics: run.diagnostics.map(({ kind, field }) => ({ kind, field }))
      }
    })
    assert.equal(conflict.coreValue, 2000)
    assert.equal(conflict.package, '0603')
    assert.equal(conflict.complete, true)
    assert.ok(conflict.availableCount > 0, 'conflicting source must retain candidates for manual comparison')
    assert.equal(conflict.automaticSourceIdentity, null)
    assert.ok(conflict.diagnostics.some(diagnostic =>
      diagnostic.kind === 'FIELD_SOURCE_DIFF' && diagnostic.field === 'value'
    ), 'explicit 2kΩ versus decoded 10kΩ identity conflict must remain visible in evidence')
    const initialDrafts = initialImportedSelections.filter(Boolean)
    assert.equal(initialDrafts.length, 2)
    assert((await mixedSummary.innerText()).includes('（自动填入草稿 2 行'))
    for (const [index, selection] of initialImportedSelections.entries()) {
      assert.equal(
        await imported(index).locator('[data-testid^="bom-clear-target-"]').count(),
        selection ? 1 : 0,
        'visible target must match workspace row ' + index
      )
    }
    assert(
      initialDrafts.every(
        (item) => item.trust === 'unverified' && item.fact.source === 'rule-generated' && item.manual === false && item.recommended === false
      ),
      'automatic BOM drafts must stay unverified and unrecommended'
    )
    await imported(2).getByText('判定受阻', { exact: true }).waitFor()
    await imported(4).locator('.bom-warning').filter({ hasText: /^请先确认所需耐压$/ }).waitFor()
    await imported(6).getByRole('button', { name: '自动选型', exact: true }).click()
    await bom.locator('.bom-notice').filter({ hasText: /^没有全部合格的自动候选$/ }).waitFor()
    assert.equal((await readImportedSelections())[6], null, 'a zero-candidate BOM row must remain unselected')
    await imported(4).getByRole('button', { name: '自动选型', exact: true }).click()
    await bom.locator('.bom-notice').filter({ hasText: /^没有全部合格的自动候选$/ }).waitFor()
    assert.equal((await readImportedSelections())[4], null, 'an MLCC row without voltage must remain unselected')
    const applyTarget = async (index, partNumber, failure) => {
      progress('manual-target:' + index)
      const row = imported(index)
      const targetCell = row.locator('.bom-target-cell')
      const selectInput = row.locator('.el-select input').first()
      const before = (await readImportedSelections())[index]
      const describeTargetState = async () => ({
        index,
        target: partNumber,
        beforePartNumber: before?.fact?.entry?.partNumber ?? null,
        appliedPartNumber: ((await readImportedSelections().catch(() => []))[index])?.fact?.entry?.partNumber ?? null,
        appliedTrust: ((await readImportedSelections().catch(() => []))[index])?.trust ?? null,
        inputValue: await selectInput.inputValue().catch(() => '<unavailable>'),
        visiblePoppers: await page.locator('.bom-target-popper:visible').count().catch(() => -1),
        bomError: await bom.locator('.bom-error').allTextContents().catch(() => []),
        bomNotice: await bom.locator('.bom-notice').allTextContents().catch(() => []),
        targetCellText: await targetCell.innerText().catch(() => '<unavailable>'),
        actualRowText: await row.innerText().catch(() => '<unavailable>')
      })
      await selectInput.fill(partNumber)
      assert(/^[A-Z0-9-]+$/.test(partNumber))
      const option = page
        .locator('.bom-target-popper:visible')
        .getByRole('option', { name: new RegExp('^' + partNumber + '(?: ·|$)') })
        .first()
      try {
        await option.waitFor({ state: 'visible' })
        await option.click()
      } catch (error) {
        throw new Error(
          'applyTarget option selection failed: ' + JSON.stringify(await describeTargetState()),
          { cause: error }
        )
      }
      if (failure) {
        if (failure === 'blocked-run') {
          // A completed-but-blocked run is different from an unloaded pool.
          await bom.getByRole('status').filter({ hasText: '该行判定受阻，请查看诊断' }).waitFor()
          await waitForExactText(row.locator('.bom-status'), '判定受阻', 'blocked BOM row status')
          assert.equal(await bom.locator('.bom-error').count(), 0)
        } else {
          await bom.getByRole('alert').filter({
            hasText: '该候选不符合当前选用条件。请核对原始需求及候选证据。'
          }).waitFor()
        }
        assert.equal(await bom.getByText('Error: ' + failure, { exact: true }).count(), 0)
        assert.deepEqual((await readImportedSelections())[index], before, 'failed target verification preserves the prior selection without a dirty draft')
        assert.equal(await row.locator('[data-testid^="bom-clear-target-"]').count(), before ? 1 : 0)
      } else {
        try {
          await page.waitForFunction(
            async ([rowIndex, expectedPart]) => {
              const { getMaterialService } = await import('/src/features/materials/application-service.ts')
              const current = getMaterialService().workspace.current.rows
                .filter(item => item.entry === 'import' && typeof item.source.selectionOf !== 'string')[rowIndex]
                ?.selection
              return current?.fact?.entry?.partNumber === expectedPart
            },
            [index, partNumber]
          )
          await targetCell.locator('[data-testid^="bom-clear-target-"]').waitFor()
          await targetCell.filter({ hasText: partNumber }).waitFor()
        } catch (error) {
          throw new Error(
            'applyTarget state convergence failed: ' + JSON.stringify(await describeTargetState()),
            { cause: error }
          )
        }
        const actualRowText = await row.innerText()
        assert(
          actualRowText.includes(partNumber),
          'applyTarget row text missing target: ' + JSON.stringify(await describeTargetState())
        )
        const applied = (await readImportedSelections())[index]
        assert.equal(applied.fact.entry.partNumber, partNumber)
        assert.equal(applied.trust, 'unverified')
        // The select's identity key leaves a repeated choice of the current option
        // unchanged. A different explicit target must still record manual selection.
        if (before?.fact?.entry?.partNumber === partNumber) {
          assert.deepEqual(applied, before, 're-selecting the current target is idempotent')
        } else {
          assert.equal(applied.manual, true)
        }
      }
    }
    await applyTarget(0, 'GR0603F10KT5G00')
    await applyTarget(0, 'RC0603FR-0710KL')
    await applyTarget(1, 'RC0603FR-0710KL')
    await applyTarget(2, 'XXX-9999-BOGUS', 'blocked-run')
    await applyTarget(4, 'TCC0603X7R104K500CT')
    await applyTarget(5, 'CL10B104KB8NNNC')
    await applyTarget(9, 'RC0603FR-0710KL', 'target-request-mismatch')
    await applyTarget(9, 'GR0603F2KT5G00')
    await applyTarget(10, 'SKFB160808PB2R2M')
    for (const index of [2, 6, 7, 8])
      assert.equal(await imported(index).locator('[data-testid^="bom-clear-target-"]').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.__routingFileCalls), {
      choose: 1,
      consume: 1
    })
    receipt.cases.push({
      entry: 'structured-xlsx',
      rows: 11,
      bridge: 'native grant/PBF1 -> real File Worker',
      descriptionPriority: '2k remains 2k despite source RC 10k',
      unknownSourceSelected: false,
      outcomes: { complete, partial, blocked, failed, cancelled, unprocessed },
      automaticDrafts: initialDrafts.length,
      automaticDraftRows,
      explicitSourceReviewRows: [1, 5, 9, 10],
      conflictingSource: conflict,
      verifiedSelections: 0
    })
    phase = 'export'
    progress('begin')
    assert.equal(await page.locator('.ps-selection-summary').count(), 0)
    await page.getByTestId('selection-drawer-toggle').click()
    const selection = page.locator('.el-drawer .result-panel')
    await selection.waitFor()
    assert.match(await selection.getByTestId('selection-result-hint').innerText(), /保留各自的原始输入与来源/)
    await selection.getByTestId('column-config-button').click()
    for (const key of ['qty', 'source', 'bomSourceRow']) {
      const toggle = page.getByTestId('column-toggle-' + key)
      await toggle.click()
      assert.equal(await toggle.locator('input').isChecked(), true)
    }
    await selection.locator('.panel-title').click()
    const expectedHeaders = [
      '行号',
      '类别',
      '料号',
      '料号描述',
      '原始描述',
      '匹配度',
      '数量',
      '来源',
      '来源行号'
    ]
    const visibleRows = await selection
      .getByTestId('selection-result-table')
      .locator('.el-table__body-wrapper tbody tr')
      .evaluateAll((rows) =>
        rows.map((row) =>
          [...row.querySelectorAll('td')].slice(0, -1).map((cell, index) => {
            const value =
              index === 2 || index === 3 || index === 4
                ? cell.querySelector('.cell-text')
                : index === 5
                  ? cell.querySelector('.score-text')
                  : cell.querySelector('.cell')
            return (value?.textContent || '').trim()
          })
        )
      )
    for (const row of visibleRows) {
      assert(!row[3].includes('厂商=') && !row[3].includes('系列='), 'part description must not leak raw parsed serialization: ' + row[3])
      assert(!row[3].includes('功率='), 'part description must not leak rule-derived power dump: ' + row[3])
    }
    assert(
      visibleRows.some(
        (row) =>
          row[2] === 'RC0603FR-0710KL' &&
          row[3] === '0603 10kΩ ±1% 1/10W' &&
          row[4] === '10kΩ 0603 ±1% 1/10W' &&
          row[6] === '5' &&
          row[8] === '2'
      )
    )
    assert(
      visibleRows.some(
        (row) =>
          row[2] === 'TCC0603X7R104K500CT' &&
          row[4] === '100nF 0603' &&
          row[6] === '10' &&
          row[8] === '6'
      )
    )
    assert(
      visibleRows.some(
        (row) =>
          row[2] === 'GR0603F2KT5G00' &&
          row[4] === '2kΩ 0603 ±1% 1/10W' &&
          row[6] === '7' &&
          row[8] === '11'
      )
    )
    assert(
      visibleRows.some((row) => row[2] === 'SKFB160808PB2R2M' && row[6] === '6' && row[8] === '12')
    )
    assert(visibleRows.every((row) => row[7].includes('已选用') && row[7].includes('未核验')))
    assert(!visibleRows.some((row) => row[2] === 'XXX-9999-BOGUS' || row[2] === 'LQH32PN100MGR0'))
    const exportFormat = async (format) => {
      await selection.getByTestId('export-button').click()
      await page
        .locator('.el-dropdown-menu__item:visible')
        .filter({ hasText: format })
        .first()
        .click()
    }
    await exportFormat('CSV')
    await page.waitForFunction(() => window.__routingSaved.length === 1)
    await exportFormat('XLSX')
    await page.waitForFunction(() => window.__routingSaved.length === 2)
    const frames = await page.evaluate(() => window.__routingSaved)
    const decode = (frame) => {
      const bytes = Buffer.from(frame)
      assert.equal(bytes.subarray(0, 4).toString(), 'PBF1')
      const size = bytes.readUInt32LE(4)
      return {
        metadata: JSON.parse(bytes.subarray(8, 8 + size).toString()),
        bytes: bytes.subarray(8 + size)
      }
    }
    const csvFrame = decode(frames[0])
    const xlsxFrame = decode(frames[1])
    assert.deepEqual(csvFrame.metadata, { name: '选型清单.csv' })
    assert.deepEqual(xlsxFrame.metadata, { name: '选型清单.xlsx' })
    const csvBomText = csvFrame.bytes.toString('utf8')
    assert.equal(csvBomText[0], '\uFEFF')
    const csv = csvBomText.slice(1)
    assert.equal(csv.split(/\r?\n/)[0], expectedHeaders.map((value) => '"' + value + '"').join(','))
    for (const pn of ['RC0603FR-0710KL', 'CL10B104KB8NNNC', 'GR0603F10KT5G00'])
      assert(csv.includes(pn), pn)
    const workbook = new Workbook()
    await workbook.xlsx.load(xlsxFrame.bytes)
    const sheet = workbook.worksheets[0]
    assert.equal(sheet.name, '选型清单')
    const rows = Array.from({ length: sheet.rowCount }, (_, i) =>
      expectedHeaders.map((_header, j) => sheet.getCell(i + 1, j + 1).value ?? '')
    )
    const selectionScores = await page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      const { isActiveSelectionResult } = await import('/src/features/materials/selection-output.ts')
      return getMaterialService().workspace.current.rows.filter(row => isActiveSelectionResult(row.selection)).map(row => {
        const match = row.selection.comparison?.specMatch
        const explicit = match?.breakdown.filter(item => item.explicitlySubmitted) ?? []
        return {
          score: match?.score == null ? '' : match.score.toFixed(2),
          conditions: explicit.length ? explicit.filter(item => item.status === 'met').length + '/' + explicit.length + ' 项满足' : '未评估'
        }
      })
    })
    assert.deepEqual(visibleRows.map(row => row[5]), selectionScores.map(row => row.conditions))
    const expectedOutputRows = visibleRows.map((row, i) => row.map((cell, j) => j === 5 ? selectionScores[i].score : cell))
    assert.deepEqual(rows, [expectedHeaders, ...expectedOutputRows])
    const expectedCsv = [expectedHeaders, ...expectedOutputRows]
      .map((row) => row.map((cell) => '"' + cell.replace(/"/g, '""') + '"').join(','))
      .join('\r\n')
    assert.equal(csv, expectedCsv)
    await page.screenshot({ path: `${RUN_DIR}/routing-final.png` })
    receipt.export = {
      csv,
      rows,
      expectedHeaders,
      visibleRows,
      bridge: 'PBF1 native save isolated; actual File Worker CSV/XLSX bytes'
    }
    const readWorkerEvidence = () => page.evaluate(() =>
      window.__routingRunEvidence.map((view) => ({
        id: view.id,
        complete: view.complete,
        blocked: view.blocked,
        totalCount: view.totalCount,
        availableCount: view.availableCount,
        ruleStatuses: view.ruleEvidence.map((parsed) => parsed.status)
      }))
    )
    const beforeReload = await readWorkerEvidence()
    phase = 'complete-bom-default'
    await page.reload()
    await page.getByTestId('material-tab-bom').click()
    await bom.getByLabel('BOM 文本输入').fill('电阻,29.4Kohm,1%,0201,50mW,25V,RCO201FR-0729K4L')
    await bom.getByRole('button', { name: '批量匹配', exact: true }).click()
    await bom.getByText('已完成 1 行 BOM 匹配（自动填入草稿 1 行）', { exact: true }).waitFor()
    await bom.getByLabel('BOM 文本输入').waitFor({ state: 'hidden' })
    assert.equal(await bomRows.count(), 1)
    await bomRows.first().locator('[data-testid^="bom-clear-target-"]').waitFor()
    assert((await bomRows.first().innerText()).includes('GR0201F29K4TBG00'))
    const automatic = await page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      const row = getMaterialService().workspace.current.rows[0]
      return { trust: row.selection?.trust, manual: row.selection?.manual, recommended: row.selection?.recommended }
    })
    assert.deepEqual(automatic, { trust: 'unverified', manual: false, recommended: false })
    assert.equal(await page.getByTestId('selection-drawer-count').count(), 0, 'inline automatic BOM draft must not auto-add to Selection Results')
    assert.equal(await page.getByTestId('selection-drawer-toggle').isDisabled(), true)
    await bomRows.first().locator('[data-testid^="bom-adopt-draft-"]').click()
    await page.getByTestId('selection-drawer-count').filter({ hasText: '1' }).waitFor()
    assert.equal(await bomRows.first().locator('[data-testid^="bom-adopt-draft-"]').count(), 0)
    const adopted = await page.evaluate(async () => {
      const { getMaterialService } = await import('/src/features/materials/application-service.ts')
      const row = getMaterialService().workspace.current.rows[0]
      return { trust: row.selection?.trust, manual: row.selection?.manual, recommended: row.selection?.recommended }
    })
    assert.deepEqual(adopted, { trust: 'unverified', manual: true, recommended: false })
    receipt.cases.push({ entry: 'complete-bom-default', partNumber: 'GR0201F29K4TBG00', ...automatic, adopted })
    assert.deepEqual(diagnostics, [])
    assert.equal(await page.locator('vite-error-overlay').count(), 0)
    receipt.diagnostics = diagnostics
    receipt.workerEvidence = [...beforeReload, ...await readWorkerEvidence()]
    assert.equal(new Set(receipt.cases.map((item) => item.entry)).size, receipt.cases.length)
    receipt.verdict = 'PASS'
    fs.writeFileSync(`${RUN_DIR}/browser-receipt.json`, JSON.stringify(receipt, null, 2))
    console.log(
      'PASS',
      receipt.cases.length,
      'real-browser routing cases; CSV/XLSX rows',
      rows.length
    )
  } catch (error) {
    receipt.verdict = 'FAIL'
    receipt.phase = phase
    receipt.error = error.message
    receipt.diagnostics = diagnostics
    if (page) {
      receipt.page = await page
        .evaluate(() => ({
          ready: window.__routingReady === true,
          body: document.body.innerText.slice(-14000)
        }))
        .catch(() => null)
      receipt.overlay = await page
        .locator('vite-error-overlay')
        .evaluateAll((elements) =>
          elements.map((element) => element.shadowRoot?.textContent || element.textContent)
        )
        .catch(() => [])
      await page.screenshot({ path: RUN_DIR + '/routing-failure.png' }).catch(() => {})
    }
    fs.writeFileSync(RUN_DIR + '/browser-receipt.json', JSON.stringify(receipt, null, 2))
    throw error
  }
})

test('routing: stable specification grid retains clear and keyboard focus', async ({
  page,
  baseURL,
  tauriMock
}) => {
  await tauriMock(() => ({
    invoke: async (command) => {
      if (command === 'plugin:app|version') return 'browser-bridge'
      if (command === 'plugin:event|listen') return 1
      if (command === 'plugin:event|unlisten') return null
      if (command === 'plugin:window|is_maximized') return false
      if (command === 'catalog_local_hold') return 'fixture-empty-lease'
      if (command === 'catalog_local_release') return null
      if (command === 'catalog_local_summary') return {
        protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty',
        projectionBytes: 0, mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
      }
      throw new Error('unexpected native call: ' + command)
    }
  }))
  const diagnostics = []
  page.on('pageerror', (error) => diagnostics.push(error.message))
  await page.goto(baseURL + '/tools/part-number-routing/workbench.html?route=/tools/part-number/selector', {
    waitUntil: 'commit'
  })
  await page.waitForFunction(() => window.__wbReady === true)
  await page.getByTestId('material-tab-spec').click()
  const form = page.locator('.spec-form')
  const rects = () =>
    form.evaluate((el) =>
      [...el.querySelectorAll('.el-form-item')].map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect()
        return [x, y, width, height]
      })
    )
  for (const [category, widths, value] of [
    ['resistor', [1440, 1280, 1120, 1080], '10k'],
    ['mlcc', [1285], '50V']
  ]) {
    await page.getByTestId('spec-category-' + category).click()
    const input =
      category === 'resistor'
        ? form.locator('.el-input__inner').first()
        : form.locator('.el-input__inner').last()
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 })
      await input.fill(value)
      await input.blur()
      await page.mouse.move(1, 1)
      const expected = await rects()
      const box = await input.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      const frames = await form.evaluate(async (el) => {
        const frames = []
        for (let count = 0; count < 60; count++) {
          await new Promise(requestAnimationFrame)
          frames.push(
            [...el.querySelectorAll('.el-form-item')].map((item) => {
              const { x, y, width, height } = item.getBoundingClientRect()
              return [x, y, width, height]
            })
          )
        }
        return frames
      })
      for (const frame of frames) assert.deepEqual(frame, expected)
      await input.focus()
      assert.deepEqual(await rects(), expected)
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await input.evaluate((el) => el === document.activeElement), true)
      assert.equal(await input.evaluate((el) => getComputedStyle(el).outlineStyle), 'none')
      assert.notEqual(
        await input.evaluate(
          (el) => getComputedStyle(el.closest('.el-input__wrapper')).outlineStyle
        ),
        'none'
      )
      assert.ok(!(await input.evaluate(el => getComputedStyle(el.closest('.el-input__wrapper')).boxShadow)).includes('inset'),'focus must not retain a second inset border')
      await page.emulateMedia({ forcedColors: 'active' })
      assert.notEqual(await input.evaluate(el => getComputedStyle(el.closest('.el-input__wrapper')).outlineStyle), 'none')
      assert.equal(await input.evaluate(el => el === document.activeElement), true)
      await page.emulateMedia({ forcedColors: 'none' })
      await input.hover()
      await input.locator('..').locator('.el-input__clear').click()
      assert.equal(await input.inputValue(), '')
      await input.fill(value)
      assert.equal(await input.inputValue(), value)
      await input.blur()
    }
  }
  // Visible unit changes reinterpret bare magnitudes; explicit units settle only on blur.
  const cap = form.locator('[data-quantity-field="capacitance"]')
  const capInput = cap.locator('input')
  const capUnit = cap.locator('select')
  await capUnit.selectOption('nF')
  await capInput.fill('100')
  await capUnit.selectOption('μF')
  assert.equal(await capInput.inputValue(), '100')
  await capInput.fill('10')
  await capInput.fill('10u')
  assert.equal(await capInput.inputValue(), '10u')
  await capInput.fill('10uF')
  assert.equal(await capInput.inputValue(), '10uF')
  await capInput.blur()
  assert.equal(await capInput.inputValue(), '10')
  assert.equal(await capUnit.inputValue(), 'μF')
  const voltage = form.locator('[data-quantity-field="voltage"]')
  const voltageInput = voltage.locator('input')
  await voltageInput.fill('500mv')
  await form.getByRole('button', { name: '匹配选型', exact: true }).click()
  assert.equal(await voltageInput.getAttribute('aria-invalid'), 'true')
  assert.equal(await capInput.inputValue(), '10')
  assert.equal(await page.getByTestId('spec-source').count(), 0)
  await voltageInput.fill('0.5kV')
  await voltageInput.blur()
  assert.equal(await voltage.locator('select').inputValue(), 'kV')
  assert.equal(await voltageInput.inputValue(), '0.5')
  assert.notEqual(await voltageInput.getAttribute('aria-invalid'), 'true')
  await form.getByRole('button', { name: '匹配选型', exact: true }).click()
  await page.getByTestId('spec-source').waitFor()
  // Verify mode tabs vs category strip visual hierarchy and el-select + error focus states
  const hierarchy = await page.evaluate(() => {
    const mode = getComputedStyle(document.querySelector('.ps-workspace-nav [aria-selected="true"]'))
    const cat = getComputedStyle(document.querySelector('.spec-category-strip [aria-checked="true"]'))
    return {
      modeTopBorder: mode.borderTopWidth,
      modeBottomBorder: mode.borderBottomWidth,
      catTopBorder: cat.borderTopWidth
    }
  })
  assert.equal(hierarchy.modeTopBorder, '0px')
  assert.notEqual(hierarchy.modeBottomBorder, '0px')
  assert.notEqual(hierarchy.catTopBorder, '0px')
  const selectWrapper = form.locator('.el-select__wrapper').first()
  const beforeSelectRects = await rects()
  await selectWrapper.click()
  await page.locator('.el-select-dropdown__item').first().waitFor({ state: 'visible' })
  assert.deepEqual(await rects(), beforeSelectRects)
  assert.notEqual(await selectWrapper.evaluate((el) => getComputedStyle(el).outlineStyle), 'none')
  assert.equal(
    await selectWrapper.locator('input').evaluate((el) => getComputedStyle(el).outlineStyle),
    'none'
  )
  await page.keyboard.press('Escape')
  const errorHalo = await form.evaluate((el) => {
    const item = el.querySelector('.el-form-item')
    const inputEl = item.querySelector('.el-input__inner')
    const wrapper = item.querySelector('.el-input__wrapper')
    inputEl.focus()
    const normalShadow = getComputedStyle(wrapper).boxShadow
    const normalOutline = getComputedStyle(wrapper).outlineColor
    item.classList.add('is-error')
    const errorShadow = getComputedStyle(wrapper).boxShadow
    const errorOutline = getComputedStyle(wrapper).outlineColor
    item.classList.remove('is-error')
    inputEl.blur()
    return { normalShadow, normalOutline, errorShadow, errorOutline }
  })
  assert.notEqual(errorHalo.errorOutline, errorHalo.normalOutline)
  assert.notEqual(errorHalo.errorShadow, errorHalo.normalShadow)
  assert.deepEqual(diagnostics, [])
})

test('routing: BOM review groups use explicit visible rows and atomic confirmation', async ({ page, baseURL, tauriMock }) => {
  const source = require('../../src-tauri/resources/catalog/seed-source.json')
  const original = source.parts.find(row => row.schemaKey === 'resistor')
  const record = { ...original, mfr: 'giantohm', manufacturerName: 'GiantOhm', series: 'gr',
    seriesName: 'GR', mpn: 'GROUP-SYNTHETIC-10K', lifecycleStatus: 'active',
    specs: { resistanceOhm: 10000, tolerancePercent: 1, ratedPowerW: 0.25 },
    specsSummary: 'Synthetic test only', verification: { verifiedAt: '2026-12-19T00:00:00Z', verifiedBy: 'synthetic-reviewer' },
    evidence: [{ docId: 'group-doc', pageNo: 1, locatorText: 'Synthetic parameters',
      coveredFields: ['physical.lengthMm','physical.widthMm','specs.resistanceOhm','specs.tolerancePercent','specs.ratedPowerW'], needsRecheck: false }]
  }
  const document = { ...source.documents[0], id: 'group-doc', mfr: 'giantohm', title: 'Synthetic group test', fileSha256: 'e'.repeat(64) }
  const csv = 'Reference,Qty,Value,Footprint,Tolerance,Power\n' +
    Array.from({ length: 53 }, (_, index) => 'R' + (index + 1) + ',1,10kΩ,0603,±1%,' + (index === 52 ? '1/4W' : '1/10W')).join('\n')
  const bytes = Buffer.from(csv)
  const meta = Buffer.from(JSON.stringify({name: 'group-test.csv', format: 'csv', sha256: createHash('sha256').update(bytes).digest('hex')}))
  const frame = Buffer.alloc(8 + meta.length + bytes.length)
  frame.write('PBF1')
  frame.writeUInt32LE(meta.length, 4)
  meta.copy(frame, 8)
  bytes.copy(frame, 8 + meta.length)
  await tauriMock(({record, document, frame}) => {
    const {evidence, verification, ...slim} = record
    const partKey = record.mfr + ':' + record.mpn
    const packageId = 'synthetic-group', version = '1', archiveSha256 = 'd'.repeat(64)
    const part = {partKey, packageId, version, archiveSha256, usage: 'selection', origin: 'external', record: slim}
    const projectionBytes = new TextEncoder().encode(JSON.stringify(part)).length
    const summary = {protocolVersion:'derate.catalog/1.0', generation:1,snapshotKey:'synthetic-group',
      projectionBytes, mounts:[{packageId,version,archiveSha256,sourceId:packageId,usage:'selection',enabled:true,priority:0,generatedAt:'2026-12-19T00:00:00Z',partCount:1,origin:'external'}],
      history:[], counts:{draft:0,verified:1,tombstone:0}}
    let grant = false
    return {async invoke(cmd,args) {
      if(cmd==='catalog_local_summary') return structuredClone(summary)
      if(cmd==='catalog_local_parts') return {generation:1,total:1,offset:0,projectionBytes,parts:[structuredClone(part)]}
      if(cmd==='catalog_local_hold') return 'synthetic-group-lease'
      if(cmd==='catalog_local_release') return null
      if(cmd==='catalog_local_part') {
        if(args.partKey!==partKey || args.expectedGeneration!==1) throw {code:'stale-generation'}
        return {...part,record:{...slim,evidence,verification},documents:[document]}
      }
      if(cmd==='material_file_choose') {grant=true; return 'synthetic-group-grant'}
      if(cmd==='material_file_consume') {
        if(!grant || args.token!=='synthetic-group-grant') throw Error('invalid test grant')
        grant=false; return new Uint8Array(frame).buffer
      }
      return null
    }}
  },{record,document,frame:[...frame]})
  const errors=[]
  page.on('pageerror', error=>errors.push(error.message))
  page.setDefaultTimeout(90000)
  await page.setViewportSize({width:1440,height:1000})
  await page.goto(baseURL+'/tools/part-number-routing/browser.html?view=bom',{waitUntil:'commit'})
  await page.waitForFunction(()=>window.__routingReady===true)
  await page.getByTestId('material-tab-bom').click()
  const bom=page.getByTestId('material-view-bom')
  await bom.getByTestId('bom-select-file').click()
  const rows=bom.locator('.bom-table .el-table__body-wrapper tbody tr')
  await rows.first().waitFor()
  assert.equal(await rows.count(),50)
  assert.equal(await bom.getByTestId('bom-page-range').innerText(),'1–50 / 53')
  await bom.locator('.bom-paging .btn-next').click()
  assert.equal(await rows.count(),3)
  await bom.locator('.bom-paging .btn-prev').click()
  await bom.getByTestId('bom-batch-match').click()
  const session=()=>page.evaluate(async()=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    return getMaterialService().workspace.current.rows.map(row=>({id:row.id,request:row.request,run:row.lastRun?.state,selection:row.selection?.fact.entry.partNumber??null,trust:row.selection?.trust??null}))
  })
  await page.waitForFunction(async()=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    return getMaterialService().workspace.current.rows.length===53 &&
      getMaterialService().workspace.current.rows.every(row=>row.lastRun?.state==='completed')
  },null,{timeout:120000})
  // A completed run precedes automatic publication; wait for the real batch
  // action to become available and every fixture selection to be committed.
  await page.waitForFunction(async () => {
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const rows=getMaterialService().workspace.current.rows
    return rows.length===53 && rows.every(row=>row.selection?.trust==='catalog-verified') &&
      !document.querySelector('[data-testid=bom-batch-match]')?.disabled
  },null,{timeout:120000})
  // Empty two explicit targets, retain all other drafts/selections.
  for(let i=0;i<2;i++){
    const clear=rows.nth(i).locator('[data-testid^="bom-clear-target-"]')
    await clear.waitFor()
    await clear.click()
    await clear.waitFor({state:'hidden'})
    await page.waitForFunction(()=>!document.querySelector('[data-testid=bom-batch-match]')?.disabled)
  }
  const before=await session()
  assert.equal(before[0].selection,null)
  assert.equal(before[1].selection,null)
  await bom.getByText('一致需求', {exact:true}).click()
  await bom.locator('.bom-review-groups button').first().click()
  await rows.nth(0).locator('label.el-checkbox').click()
  await rows.nth(1).locator('label.el-checkbox').click()
  // Search hides the second explicitly selected row; it must not enter the write set.
  await bom.getByTestId('bom-search').fill('R1')
  await bom.getByTestId('bom-group-target').fill(record.mpn)
  await bom.getByTestId('bom-group-preview-action').click()
  const preview=bom.getByTestId('bom-group-preview')
  await preview.waitFor()
  assert.equal(await preview.locator('li').count(),1)
  assert.match(await preview.innerText(),/可应用 1/)
  assert.match(await preview.innerText(),/排除隐藏 1/)
  await bom.getByTestId('bom-group-confirm').click()
  await bom.getByTestId('bom-group-undo').waitFor()
  const after=await session()
  assert.equal(after[0].selection, record.mpn)
  assert.equal(after[0].trust, 'catalog-verified')
  assert.deepEqual(after.slice(1),before.slice(1))
  await bom.getByTestId('bom-group-undo').click()
  const undone=await session()
  assert.deepEqual(undone,before)
  // Switch back to row-by-row and verify full-set CSV export preserves all selected rows, structured raw cells, and zero UI placeholder text.
  await bom.getByText('逐行', {exact:true}).click()
  await bom.getByTestId('bom-search').fill('')
  const exported = await page.evaluate(async () => {
    const { getMaterialService } = await import('/src/features/materials/application-service.ts')
    const { businessSelectionOutput } = await import('/src/features/materials/selection-output.ts')
    const output = businessSelectionOutput(getMaterialService().workspace.current)
    return { headers: output.headers, count: output.rows.length, first: output.rows[0], last: output.rows.at(-1) }
  })
  assert.equal(exported.count, 51)
  const rawIdx = exported.headers.indexOf('原始描述')
  const descIdx = exported.headers.indexOf('料号描述')
  assert.ok(exported.first[rawIdx].includes('R3') && exported.first[rawIdx].includes('10kΩ'))
  assert.ok(exported.last[rawIdx].includes('R53') && exported.last[rawIdx].includes('1/4W'))
  assert.ok(!exported.first[descIdx].includes('暂无描述'))
  assert.deepEqual(errors,[])
})
