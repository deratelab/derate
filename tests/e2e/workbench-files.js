/** Actual browser settings/file UI; real FileService Workers and codecs, isolated native IPC. */
const assert = require('node:assert/strict')
const { Workbook } = require('exceljs')
const fs = require('node:fs')
const path = require('node:path')
module.exports = async function verifyFiles(page, receipt, out) {
  const inspect = async code => page.evaluate(async code => {
    const settings = (await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
    const service = window.__wbGetService()
    const view = (await import('/src/views/tools/part-number/sessionView.ts')).materialSessionView(service.workspace)
    return new Function('settings', 'service', 'view', 'return (' + code + ')(settings, service, view)')(settings, service, view)
  }, code)
  const bom = () => page.getByTestId('material-view-bom')
  const status = () => page.getByTestId('display-settings-status').first()
  await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
  // Fault injection touches only this browser context's Storage methods and isolated keys.
  await page.evaluate(async () => {
    const settings = (await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
    localStorage.setItem('tool-material-display-settings:v1', '{bad display')
    settings.initializeDisplaySettings()
  })
  assert.match(await status().innerText(), /原存储内容未被覆盖/)
  assert.equal(await page.evaluate(() => localStorage.getItem('tool-material-display-settings:v1')), '{bad display')
  assert.equal(await page.getByRole('button', { name: '打开选型结果' }).isDisabled(), true)
  await page.locator('.ws-sidebar .ws-settings').click()
  await page.getByTestId('desktop-settings').waitFor()
  // The exact same open settings instance can be superseded; keep the draft and explicit conflict decision.
  await page.getByTestId('settings-nav-manufacturers').click()
  const settingsPage=page.getByTestId('desktop-settings')
  const originalPolicy=await inspect('settings=>structuredClone(JSON.parse(JSON.stringify(settings.config)))')
  const firstManufacturer=settingsPage.locator('.ds-category').first().locator('.el-checkbox').first()
  await firstManufacturer.click()
  await settingsPage.getByTestId('settings-dirty').waitFor()
  await page.evaluate(async policy=>{
    const settings=(await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
    settings.applyConfig({...policy,mlcc:[]})
  },originalPolicy)
  await settingsPage.getByTestId('settings-conflict').filter({hasText:'设置已发生变化，你的修改尚未保存。'}).waitFor()
  await settingsPage.getByRole('button',{name:'取消',exact:true}).click()
  await settingsPage.getByTestId('settings-conflict').waitFor({state:'hidden'})
  assert.deepEqual(await inspect('settings=>JSON.parse(JSON.stringify(settings.config.mlcc))'),[])
  await firstManufacturer.click()
  await page.evaluate(async policy=>{
    const settings=(await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
    settings.applyConfig(policy)
  },originalPolicy)
  await settingsPage.getByTestId('settings-conflict').waitFor()
  await settingsPage.getByRole('button',{name:'仍保存我的修改',exact:true}).click()
  await settingsPage.getByTestId('settings-conflict').waitFor({state:'hidden'})
  assert.deepEqual(await inspect('settings=>JSON.parse(JSON.stringify(settings.config.mlcc))'),[])
  await page.evaluate(async policy=>{
    const settings=(await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
    settings.applyConfig(policy)
  },originalPolicy)
  await settingsPage.getByTestId('settings-conflict').getByRole('button').click()
  receipt.cases.push({entry:'settings-same-instance-draft-revision-cancel-and-explicit-save',ok:true})
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByRole('tab', { name: 'BOM 批量匹配', exact: true }).click()
  assert.match(await status().innerText(), /无法识别/)
  await page.evaluate(() => {
    window.__filesStorageWrite = Storage.prototype.setItem
    Storage.prototype.setItem = function(key, value) {
      if (key === 'tool-material-display-settings:v1') throw new Error('browser quota fault')
      return window.__filesStorageWrite.call(this, key, value)
    }
  })
  await page.getByTestId('display-settings-retry').first().click()
  assert.match(await status().innerText(), /仅本次会话有效/)
  await page.evaluate(() => { Storage.prototype.setItem = window.__filesStorageWrite })
  await page.getByTestId('display-settings-retry').first().click()
  await status().waitFor({ state: 'detached' })
  assert.equal(await inspect('settings => settings.displayStorageStatus'), 'persisted')
  assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('tool-material-display-settings:v1'))))
  receipt.cases.push({ entry: 'empty-selection-display-state-navigation-explicit-retry', ok: true })

  // Native protocol bridge injects faults/results; choose/consume, frame decode and file Worker remain real.
  await page.evaluate(async () => {
    const { encodeFileFrame } = await import('/src/infrastructure/material-files/frame.ts')
    const probe = window.__filesProbe = { choices: [], saves: [], clips: [], artifacts: {}, pending: null }
    const native = window.__TAURI_INTERNALS__.invoke
    probe.importWorkers = 0
    probe.chooseCalls = 0
    probe.consumeCalls = []
    const ObservedWorker = window.Worker
    window.Worker = class extends ObservedWorker {
      constructor(url, options) {
        super(url, options)
        if (String(url).includes('/features/materials/files/entry.ts')) probe.importWorkers++
      }
    }
    probe.addBytes = async (token, array, name, format) => {
      const bytes = Uint8Array.from(array)
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(x => x.toString(16).padStart(2, '0')).join('')
      probe.artifacts[token] = encodeFileFrame({ name, format, sha256 }, bytes).buffer
    }
    probe.add = (token, text) => probe.addBytes(token, new TextEncoder().encode(text), token + '.csv', 'csv')
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'material_file_choose') {
        probe.chooseCalls++
        probe.actualPickerAllowsTsv = args?.allowTsv === true
        const choice = probe.choices.shift()
        if (choice === 'hold') return new Promise((resolve, reject) => { probe.pending = { resolve, reject } })
        return choice ?? null
      }
      if (command === 'material_file_consume') {
        probe.consumeCalls.push(args.token)
        return probe.artifacts[args.token]
      }
      if (command === 'material_file_export') {
        const action = probe.saves.shift()
        if (action === 'fail') throw new Error('isolated-save-failed: /home/synthetic/private/user-secret.xlsx')
        if (action === 'hold') return new Promise((resolve, reject) => { probe.pendingSave = { resolve, reject } })
        if (action === 'cancel') return false
      }
      return native(command, args)
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => {
        if (probe.failClipboard) throw new Error('isolated-clipboard-denied')
        probe.clips.push(text)
      }
    } })
    await probe.add('bad', '描述\n"unterminated')
    await probe.add('valid', '描述,数量\r\n电阻 1kΩ,0012')
    // Literal quoted cells test the real import parser. No formula protection is applied on import.
    const values = ['=1+2', '+CMD', '-2', '@SUM(A1)', ' \t=1+2', '中文\t双引号"\r\n下一行', '', '0012']
    probe.values = values
    const rows = [['类别', '料号', '原始描述'], ...values.map(raw => ['电阻', '0012', raw])]
    await probe.add('history', rows.map(row => row.map(value => '"' + value.replace(/"/g, '""') + '"').join(',')).join('\r\n'))
  })
  await page.evaluate(async () => {
    Storage.prototype.setItem = function(key, value) {
      if (key === 'tool-material-display-settings:v1') throw new Error('browser quota fault')
      return window.__filesStorageWrite.call(this, key, value)
    }
    ;(await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut().persistDisplaySettings()
  })
  const containsWorkbook = new Workbook()
  const bomData = containsWorkbook.addWorksheet('进口清单')
  bomData.addRow(['描述', '数量', '备注'])
  bomData.addRow(['电阻 1kΩ', 900719925474099, '中,文"\r\n下一行'])
  // Explicit number format verifies all 15 digits instead of General's normal scientific display.
  bomData.getCell('B2').numFmt = '0'
  bomData.addRow(['电阻 2.2kΩ', null, '=1+2'])
  const bomBytes = Array.from(new Uint8Array(await containsWorkbook.xlsx.writeBuffer()))
  const legacyBytes = Array.from(fs.readFileSync(path.resolve(__dirname, '../../tests/fixtures/materials/legacy-bom.xls')))
  await page.evaluate(async ({ bomBytes, legacyBytes }) => {
    const p = window.__filesProbe
    await p.addBytes('valid-xlsx', bomBytes, '中文表头.xlsx', 'xlsx')
    await p.add('csv-parity', '\uFEFF"描述","数量","备注"\r\n"电阻 1kΩ","900719925474099","中,文""\r\n下一行"\r\n"电阻 2.2kΩ","","=1+2"')
    await p.addBytes('legacy-xls', legacyBytes, '历史.XLS', 'xlsx')
    await p.addBytes('legacy-mislabeled', legacyBytes, '伪装.xlsx', 'xlsx')
  }, { bomBytes, legacyBytes })
  const choose = async token => page.evaluate(token => window.__filesProbe.choices.push(token), token)
  const clickImport = async () => bom().getByTestId('bom-select-file').click()
  const workspaceAction = async name => {
    await bom().getByTestId('bom-workspace-actions').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  for (const token of ['legacy-xls', 'legacy-mislabeled']) {
    const before = await page.evaluate(() => window.__filesProbe.importWorkers)
    await choose(token); await clickImport()
    await bom().getByText('不支持旧版 .xls 文件，请先转存为 .xlsx 或 .csv。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.__filesProbe.importWorkers), before,
      'legacy files must be rejected before creating a parser Worker')
    assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 0)
  }
  receipt.cases.push({ entry: 'legacy-xls-suffix-and-ole-signature-before-file-worker', ok: true })
  await choose('bad'); await clickImport()
  await bom().getByText(/分隔文本格式无效/).waitFor()
  assert.equal(await bom().getByText(/file-delimited-invalid/).count(), 0)
  const setMaterialLocale = language => page.evaluate(async lang => {
    const { setLocale } = await import('/src/composables/useLocale.ts')
    setLocale(lang)
  }, language)
  await setMaterialLocale('en-US')
  await bom().getByText(/Invalid delimited text/).waitFor()
  assert.equal(await bom().getByText(/分隔文本格式无效/).count(), 0)
  await setMaterialLocale('zh-CN')
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 0)
  await choose('valid'); await clickImport()
  await bom().getByText(/已导入 1 行/).waitFor()
  await setMaterialLocale('en-US')
  await bom().getByText(/Rows imported 1/).waitFor()
  await setMaterialLocale('zh-CN')
  assert.equal(await bom().getByText(/分隔文本格式无效/).count(), 0)
  await choose(null)
  const picker = bom().getByTestId('bom-select-file')
  await picker.focus()
  const cancelCalls = await page.evaluate(() => window.__filesProbe.chooseCalls)
  await picker.press('Enter')
  await bom().getByText('已取消导入', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.__filesProbe.chooseCalls), cancelCalls + 1)
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 1)
  receipt.cases.push({ entry: 'bad-file-success-picker-cancel-real-worker-no-catalog', ok: true })

  await choose('hold'); await clickImport()
  await page.waitForFunction(() => Boolean(window.__filesProbe.pending))
  await page.locator('.ws-sidebar .ws-settings').click()
  await page.getByTestId('desktop-settings').waitFor()
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByRole('tab', { name: 'BOM 批量匹配', exact: true }).click()
  // An in-flight native picker survives navigation. The current UI intentionally
  // disables duplicate upload (the FileService's lower-level active-job rejection
  // remains independently tested). Use a real pointer click, not force/dispatchEvent.
  const upload = bom().getByTestId('bom-select-file')
  assert.equal(await upload.getAttribute('aria-disabled'), 'true')
  assert.equal(await upload.getAttribute('tabindex'), '-1')
  const pending = await page.evaluate(() => ({
    chooseCalls: window.__filesProbe.chooseCalls,
    consumeCalls: [...window.__filesProbe.consumeCalls]
  }))
  await upload.scrollIntoViewIfNeeded()
  const box = await upload.boundingBox()
  assert.ok(box)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 1)
  assert.equal(await page.evaluate(() => window.__filesProbe.chooseCalls), pending.chooseCalls)
  assert.deepEqual(await page.evaluate(() => window.__filesProbe.consumeCalls), pending.consumeCalls)
  assert.ok(await page.evaluate(() => Boolean(window.__filesProbe.pending)))
  await page.evaluate(() => { window.__filesProbe.pending.resolve('valid'); window.__filesProbe.pending = null })
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 2)
  assert.equal(await page.evaluate(() => window.__filesProbe.chooseCalls), pending.chooseCalls)
  assert.deepEqual(await page.evaluate(() => window.__filesProbe.consumeCalls), [...pending.consumeCalls, 'valid'])
  assert.equal(await inspect('(_settings,_s,v) => v.bomError.value'), '')
  assert.equal(await upload.getAttribute('aria-disabled'), 'false')
  receipt.cases.push({ entry: 'late-picker-after-navigation-disabled-reentry-retains-import', ok: true })

  await choose('history')
  await workspaceAction('导入选型结果')
  await bom().getByText(/历史记录：可读取 8 行/).waitFor()
  assert.equal(await page.locator('.ps-selection-summary').count(), 0)
  assert.equal((await page.getByTestId('selection-drawer-count').innerText()).trim(), '8')
  await page.getByTestId('selection-drawer-toggle').click()
  const drawer = page.getByRole('dialog', { name: '选型结果', exact: true })
  await drawer.getByTestId('column-config-button').click()
  for (const key of ['category', 'partDescription', 'score']) {
    const column = page.getByTestId('column-toggle-' + key)
    assert.equal(await column.getByRole('checkbox').isChecked(), true)
    await column.click()
    assert.equal(await column.getByRole('checkbox').isChecked(), false)
  }
  await drawer.getByTestId('column-config-button').click()
  await drawer.getByTestId('copy-button').click()
  await page.waitForFunction(() => window.__filesProbe.clips.length === 1)
  const copied = await page.evaluate(async () => {
    const { parseImport } = await import('/src/features/materials/files/parser.ts')
    const text = window.__filesProbe.clips[0]
    const sheet = await parseImport(new TextEncoder().encode(text), 'tsv')
    return { bom: text.charCodeAt(0) === 0xfeff, headers: sheet.header, rows: sheet.rows.map(row => row.cells.map(cell => cell.display)), values: window.__filesProbe.values }
  })
  assert.equal(copied.bom, false)
  assert.deepEqual(copied.headers, ['行号', '料号', '原始描述'])
  assert.equal(copied.rows.length, 8)
  assert.deepEqual(copied.rows.map(row => row[2]), copied.values.map(value => /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? "'" + value : value))
  await drawer.getByTestId('raw-copy-0').click()
  await page.waitForFunction(() => window.__filesProbe.clips.length === 2)
  assert.equal(await page.evaluate(() => window.__filesProbe.clips[1]), '=1+2')
  receipt.cases.push({ entry: 'actual-copy-button-real-tsv-worker-matrix-and-literal-field', ...copied })
  await page.evaluate(() => { window.__filesProbe.failClipboard = true })
  await drawer.getByTestId('copy-button').click()
  await drawer.getByTestId('selection-output-error').filter({ hasText: /复制失败，请重试或手动复制/ }).waitFor()
  assert.equal(await drawer.getByText(/isolated-clipboard-denied/).count(), 0)
  assert.equal(await drawer.getByTestId('selection-output-notice').count(), 0)
  await page.evaluate(() => { window.__filesProbe.failClipboard = false })
  await drawer.getByTestId('copy-button').click()
  await drawer.getByTestId('selection-output-notice').filter({ hasText: /已复制 8 条/ }).waitFor()
  assert.equal(await drawer.getByTestId('selection-output-error').count(), 0)
  assert.match(await drawer.getByTestId('display-settings-status').innerText(), /仅本次会话有效/)
  receipt.cases.push({ entry: 'visible-copy-failure-explicit-retry-session-only-settings', ok: true })

  const save = async (format, action) => {
    await page.evaluate(action => window.__filesProbe.saves.push(action), action)
    await drawer.getByTestId('export-button').click()
    await page.getByRole('menuitem', { name: format.toUpperCase(), exact: true }).click()
  }
  await save('csv', 'ok')
  await page.getByText(/已导出 csv/).waitFor()
  await save('xlsx', 'ok')
  await page.getByText(/已导出 xlsx/).waitFor()
  const persisted = await page.evaluate(async () => {
    const { decodeFileFrame } = await import('/src/infrastructure/material-files/frame.ts')
    const records = []
    for (const [i, format] of ['csv', 'xlsx'].entries()) {
      const { metadata, bytes } = decodeFileFrame(Uint8Array.from(window.__wbSaved[i].frame).buffer)
      records.push({ format, name: metadata.name, bytes: bytes.byteLength })
    }
    return records
  })
  assert.deepEqual(persisted.map((entry) => entry.name), ['选型清单.csv', '选型清单.xlsx'])
  assert(persisted.every((entry) => entry.bytes > 0))
  await save('xlsx', 'fail')
  await page.getByText(/操作未完成，请重试/).waitFor()
  const safeDiagnostic = page.getByTestId('material-error-diagnostic')
  await safeDiagnostic.locator('summary').click()
  assert.equal(await page.getByText(/user-secret.xlsx|isolated-save-failed/).count(), 0)
  assert.equal(await safeDiagnostic.getAttribute('open'), '')
  assert.match(await safeDiagnostic.innerText(), /目标目录可写/)
  assert.equal(await page.getByText(/已导出 csv/).count(), 0)
  await save('csv', 'cancel')
  await page.getByText('已取消导出', { exact: true }).waitFor()
  assert.equal(await page.getByText(/操作未完成，请重试/).count(), 0)
  await page.screenshot({ path: require('node:path').join(out, 'settings-files-feedback.png'), fullPage: true })
  receipt.cases.push({ entry: 'csv-success-xlsx-failure-save-cancel-current-feedback', ok: true })
  await drawer.locator('.el-drawer__close-btn').click()
  await drawer.waitFor({ state: 'hidden' })

  // The minimal visible-column output needs category to be readable as a history input.
  // The two saved files above assert the user's exact column preference; for the functional
  // round-trip re-export both formats with the category restored, not an invented row model.
  await page.getByTestId('selection-drawer-toggle').click()
  await drawer.getByTestId('column-config-button').click()
  // Element Plus can teleport the reopened column chooser outside the drawer node.
  const categoryOption = page.getByTestId('column-toggle-category').and(page.locator(':visible'))
  await categoryOption.click()
  assert.equal(await categoryOption.getByRole('checkbox').isChecked(), true)
  await drawer.getByTestId('column-config-button').click()
  for (const format of ['csv', 'xlsx']) {
    await save(format, 'ok')
    await drawer.getByTestId('selection-output-notice').filter({ hasText: new RegExp('已导出 ' + format) }).waitFor()
    await page.evaluate(async (format) => {
      const { decodeFileFrame } = await import('/src/infrastructure/material-files/frame.ts')
      const { metadata, bytes } = decodeFileFrame(Uint8Array.from(window.__wbSaved.at(-1).frame).buffer)
      await window.__filesProbe.addBytes('history-roundtrip-' + format, bytes, metadata.name, format)
    }, format)
  }
  await drawer.locator('.el-drawer__close-btn').click()
  await drawer.waitFor({ state: 'hidden' })
  for (const format of ['csv', 'xlsx']) {
    const previous = await inspect('(_settings,s) => s.workspace.current.rows.length')
    await choose('history-roundtrip-' + format)
    await workspaceAction('导入选型结果')
    await page.waitForFunction(n => window.__wbGetService().workspace.current.rows.length === n + 8, previous)
    await bom().getByText(/历史记录：可读取 8 行/).waitFor()
    const rows = await inspect('(_settings,s) => s.workspace.current.rows.filter(row => row.selection?.trust === "history-only").slice(-8).map(row => ({ pn: row.selection.fact.entry.partNumber, raw: row.source.originalExportRow["原始描述"], trust: row.selection.trust }))')
    assert.deepEqual(rows.map(row => row.pn), Array(8).fill('0012'))
    assert.deepEqual(rows.map(row => row.trust), Array(8).fill('history-only'))
    assert.deepEqual(rows.map(row => row.raw), copied.values.map(value => {
      // XLSX/XML cell input normalizes CRLF to LF, including in the 0.20.3 baseline.
      // CSV preserves embedded CRLF literally and apostrophe-guards formula-like text.
      if (format === 'xlsx') return value.replace(/\r\n/g, '\n')
      return /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? "'" + value : value
    }))
  }
  receipt.cases.push({ entry: 'actual-selection-ui-csv-xlsx-export-reimport-history', files: persisted })
  const expectedBomRows = [['电阻 1kΩ', '900719925474099', '中,文"\r\n下一行'], ['电阻 2.2kΩ', '', '=1+2']]
  for (const format of ['csv', 'xlsx']) {
    const previous = await inspect('(_settings,s) => s.workspace.current.rows.length')
    await choose(format === 'csv' ? 'csv-parity' : 'valid-xlsx')
    await clickImport()
    await page.waitForFunction(n => window.__wbGetService().workspace.current.rows.length === n + 2, previous)
    await bom().getByText(/已导入 2 行/).waitFor()
    const values = await inspect('(_settings,s) => s.workspace.current.rows.slice(-2).map(row => row.source.cells.map(cell => ({ display: cell.display, raw: cell.rawValue })))')
    const rows = values.map(row => row.map(cell => cell.display))
    assert.equal(values[0][1].raw, format === 'xlsx' ? 900719925474099 : '900719925474099')
    assert.deepEqual(rows, format === 'csv' ? expectedBomRows :
      expectedBomRows.map(row => row.map(value => value.replace(/\r\n/g, '\n'))))
    receipt.cases.push({ entry: 'actual-bom-' + format + '-special-characters-blank-large-number', rows })
  }
  const openMapped = async (token) => {
    await choose(token)
    await workspaceAction('自定义导入')
    const layout = page.getByRole('dialog', { name: '读取文件布局' })
    await layout.getByLabel('EDA 预设').selectOption('kicad')
    await layout.getByRole('button', { name: '确认', exact: true }).click()
    return page.getByRole('dialog', { name: '确认 BOM 列角色' })
  }
  await page.evaluate(() => {
    const input = 'Designator\tValue\tFootprint\tQty\tDNP\tNotes\nR1\t0Ω\tR_0603_1608Metric\t1\tyes\tfirst\nR2\t1kΩ\tR_0603_1608Metric\t1\tno\tsecond'
    return window.__filesProbe.addBytes('board-tsv', new TextEncoder().encode(input), 'board.tsv', 'tsv')
  })
  const boardBefore = await inspect('(_settings,s) => s.workspace.current.rows.length')
  let mapDialog = await openMapped('board-tsv')
  await mapDialog.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), boardBefore)
  mapDialog = await openMapped('board-tsv')
  await mapDialog.getByRole('button', { name: '确认', exact: true }).click()
  await page.waitForFunction(n => window.__wbGetService().workspace.current.rows.length === n + 2, boardBefore)
  assert.equal(await page.evaluate(() => window.__filesProbe.actualPickerAllowsTsv), true)
  const reviewed = await inspect('(_settings,s) => s.workspace.current.rows.slice(-2).map(row => ({id:row.id, excluded:row.source.eda.excluded, qty:row.source.cells[3].display, note:row.source.cells[5].display, sourceRow:row.source.rowNumber}))')
  assert.deepEqual(reviewed.map(row => [row.excluded, row.qty, row.note, row.sourceRow]), [[true,'1','first',2],[false,'1','second',3]])
  await inspect('async (_settings,s) => s.application.runRow(s.workspace.current.rows.at(-1).id)')
  await workspaceAction('导出审核表')
  await bom().getByText('已导出 BOM 审核表', { exact: true }).waitFor()
  await page.evaluate(async () => {
    const { decodeFileFrame } = await import('/src/infrastructure/material-files/frame.ts')
    const { metadata, bytes } = decodeFileFrame(Uint8Array.from(window.__wbSaved.at(-1).frame).buffer)
    await window.__filesProbe.addBytes('reviewed-board', bytes, metadata.name, 'csv')
  })
  mapDialog = await openMapped('reviewed-board')
  await mapDialog.getByRole('button', { name: '确认', exact: true }).click()
  await page.waitForFunction(n => window.__wbGetService().workspace.current.rows.length === n + 4, boardBefore)
  const roundtrip = await inspect('(_settings,s) => s.workspace.current.rows.slice(-2).map(row => [row.source.eda.excluded,row.source.cells[1].display,row.source.cells[7].display,row.source.cells[9].display,row.source.cells[10].display])')
  assert.deepEqual(roundtrip.map(row => row.slice(0,4)), [[true,'1','first','2'],[false,'1','second','3']])
  assert.ok(roundtrip.every(row => row[4]))
  receipt.cases.push({ entry: 'actual-eda-tsv-worker-layout-cancel-match-export-reimport', rows: roundtrip.length })
  // Real file picker bridge, mapping dialog, file and business Worker, and batch publication.
  await inspect('async (_settings,s) => s.application.clear()')
  await page.evaluate(() => window.__filesProbe.addBytes('placement-and-source-review', new TextEncoder().encode(
    'Reference,Value,Comment,Fitted,DNP,MPN,Package,Tolerance,Power\n' +
    'R1,10kΩ,OK,DNP,,,0603,±1%,0.1W\n' +
    'R2,10kΩ,OK,yes,yes,,0603,±1%,0.1W\n' +
    'R3,10kΩ,LOT2026,yes,no,,0603,±1%,0.1W\n' +
    'R4,10kΩ,OK,yes,no,UNKNOWN1234,0603,±1%,0.1W'
  ), 'placement-review-synthetic.csv', 'csv'))
  await choose('placement-and-source-review')
  await clickImport()
  const reviewDialog = page.getByRole('dialog', { name: '确认 BOM 列角色' })
  await reviewDialog.getByText(/Comment 默认作为备注/).waitFor()
  assert.equal(await reviewDialog.locator('select').nth(2).inputValue(), 'remark')
  assert.equal(await reviewDialog.locator('select').nth(3).inputValue(), 'assemblyInclude')
  assert.equal(await reviewDialog.locator('select').nth(4).inputValue(), 'assemblyExclude')
  await reviewDialog.getByTestId('bom-import-confirm').click()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 4)
  await bom().getByRole('button', { name: '批量匹配', exact: true }).click()
  await page.waitForFunction(() => {
    const rows = window.__wbGetService().workspace.current.rows
    return rows.length === 4 && rows.slice(1).every(r => r.lastRun && r.lastRun.state !== 'running') &&
      rows[2].selection !== null
  })
  const scopeRows = await inspect('(_settings,s) => s.workspace.current.rows.map(row => ({ excluded: row.source.eda?.excluded ?? false, issues: row.source.eda?.issues ?? [], trust: row.selection?.trust ?? null, input: Boolean(row.source.input), review: row.lastRun?.summary.inputEvidence?.automaticSourceIdentity ?? null, pn: row.selection?.fact.entry.partNumber ?? null }))')
  assert.equal(scopeRows[0].excluded, true)
  assert.equal(scopeRows[0].input, false)
  assert(scopeRows[1].issues.includes('placement-state-ambiguous'))
  assert.equal(scopeRows[1].trust, null)
  assert.equal(scopeRows[2].trust, 'unverified')
  assert.equal(scopeRows[3].trust, null)
  assert(scopeRows[3].issues.includes('manufacturer-value-review-required'))
  await page.screenshot({ path: path.join(out, 'placement-and-source-review.png'), fullPage: true })
  receipt.cases.push({ entry: 'ordinary-placement-comment-explicit-source-real-worker', rows: scopeRows })
  await inspect('async (_settings,s) => s.application.clear()')
  await page.evaluate(() => window.__filesProbe.addBytes('qualified-headers', new TextEncoder().encode(
    'Reference,Value,Comment (备注),非DNP,DNP原因\nR1,10kΩ,OK,yes,缺货'
  ), 'qualified-headers.csv', 'csv'))
  await choose('qualified-headers')
  await clickImport()
  await reviewDialog.getByText(/Comment 默认作为备注/).waitFor()
  assert.deepEqual(await reviewDialog.locator('select').evaluateAll(items => items.slice(2).map(item => item.value)),
    ['remark', 'unknown', 'unknown'])
  await reviewDialog.getByTestId('bom-import-confirm').click()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 1)
  const source = await inspect('(_settings,s) => s.workspace.current.rows[0].source')
  assert.deepEqual(source.eda?.issues ?? [], [])
  assert(source.input.input.fields.some(field => field.name === 'remark' && field.value === 'OK'))
  receipt.cases.push({ entry: 'qualified-placement-and-comment-confirmation', ok: true })
  // CSV layout: the real layout dialog and FileService Worker choose the physical header, isolate
  // failed delimiter probes, and leave the workspace unchanged on a truly oversized table.
  await inspect('async (_settings,s) => s.application.clear()')
  await page.evaluate(async () => {
    const p = window.__filesProbe
    await p.add('csv-repeated-header', 'Board\nReference,Value\nR1,10k\nReference,Value\nR2,1k')
    await p.add('csv-long-description', 'MPN,Description\nR123,' + 'a;'.repeat(256))
    await p.add('csv-oversized-real-semicolon', ['MPN', 'Description', ...Array.from({length:255}, (_,i) => 'H' + i)].join(';') + '\n' + Array(257).fill('x').join(';'))
    const formula = '=' + 'a'.repeat(16383)
    const exported = await window.__wbGetService().files.export(['Notes'], [[formula]], 'csv')
    if (!exported.diagnostics.includes('formula-like-text-prefixed')) throw Error('missing formula protection diagnostic')
    await p.addBytes('csv-max-formula', exported.bytes, 'csv-max-formula.csv', 'csv')
  })
  await choose('csv-repeated-header')
  await clickImport()
  await bom().getByText(/表头不明确/).waitFor()
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 0)
  await choose('csv-repeated-header')
  await workspaceAction('自定义导入')
  const physicalLayout = page.getByRole('dialog', { name: '读取文件布局' })
  await physicalLayout.getByLabel(/物理表头行/).fill('2')
  assert.equal(await physicalLayout.getByLabel('文本分隔符').inputValue(), '')
  await physicalLayout.getByRole('button', { name: '确认', exact: true }).click()
  const physicalColumns = page.getByRole('dialog', { name: '确认 BOM 列角色' })
  await physicalColumns.getByTestId('bom-import-confirm').click()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 3)
  const admitted = await inspect('(_settings,s) => s.workspace.current.rows.map(row => [row.source.rowNumber, ...row.source.cells.map(c => c.display)])')
  assert.deepEqual(admitted, [[3,'R1','10k'],[4,'Reference','Value'],[5,'R2','1k']])
  await choose('csv-long-description')
  await clickImport()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 4)
  const exact = await inspect('(_settings,s) => s.workspace.current.rows.at(-1).source.cells.map(c => c.display)')
  assert.deepEqual(exact, ['R123', 'a;'.repeat(256)])
  await choose('csv-oversized-real-semicolon')
  await clickImport()
  await bom().getByText(/表格超过 256 列/).waitFor()
  assert.equal(await inspect('(_settings,s) => s.workspace.current.rows.length'), 4)
  await choose('csv-max-formula')
  await clickImport()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 5)
  const formula = await inspect('(_settings,s) => s.workspace.current.rows.at(-1).source.cells[0].display')
  assert.equal(formula, "'=" + 'a'.repeat(16383))
  receipt.cases.push({ entry: 'csv-manual-physical-header-independent-probe-and-formula-roundtrip', physicalRows: admitted.map(r => r[0]), descriptionUnits: exact[1].length, protectedUnits: formula.length, oversizedShapeRejected: true })
  // XLSX: same real browser FileService export/parse Workers with maximum legal decoded
  // text and a SpreadsheetML literal that has a larger encoded representation.
  await page.evaluate(async () => {
    const exported = await window.__wbGetService().files.export(['Description','Notes'], [['电'.repeat(16384), '_x0041_'.repeat(2340)]], 'xlsx')
    await window.__filesProbe.addBytes('xlsx-max-text', exported.bytes, 'xlsx-max-text.xlsx', 'xlsx')
  })
  await choose('xlsx-max-text')
  await clickImport()
  await page.waitForFunction(() => window.__wbGetService().workspace.current.rows.length === 6)
  const decodedXlsx = await inspect('(_settings,s) => s.workspace.current.rows.at(-1).source.cells.map(c => c.display)')
  assert.deepEqual(decodedXlsx, ['电'.repeat(16384), '_x0041_'.repeat(2340)])
  receipt.cases.push({ entry:'xlsx-decoded-text-limit-and-literal-escape-real-file-worker', utf16Units: decodedXlsx.map(v => v.length) })

  await page.evaluate(() => { Storage.prototype.setItem = window.__filesStorageWrite })
  await page.locator('.ws-sidebar .ws-settings').click()
  await page.getByRole('button', { name: '厂家偏好', exact: true }).click()
  await page.getByTestId('manufacturer-preferences').waitFor()
  await inspect('(settings) => { localStorage.setItem("tool-auto-recommendation-preferences:v3", "{bad"); settings.resetForTests(); settings.initialize() }')
  await page.getByTestId('recommendation-storage').filter({ hasText: /首次读取已恢复默认偏好/ }).waitFor()
  const retained = await inspect('(settings) => { const next={resistor:{"rule-giantohm":{mode:"selected",seriesKeys:[],seriesDielectricKeys:{}}},mlcc:{},inductor:{}}; settings.applyRecommendationConfig(next); const revision=settings.recommendationRevision; localStorage.setItem("tool-auto-recommendation-preferences:v3","{external bad"); window.dispatchEvent(new StorageEvent("storage",{key:"tool-auto-recommendation-preferences:v3",newValue:"{external bad"})); return {revision,current:settings.recommendationRevision,mode:settings.recommendationConfig.resistor["rule-giantohm"].mode,raw:localStorage.getItem("tool-auto-recommendation-preferences:v3")} }')
  await page.getByTestId('recommendation-storage').filter({ hasText: /保留最近有效偏好/ }).waitFor()
  assert.equal(retained.current, retained.revision)
  assert.equal(retained.mode, 'selected')
  assert.equal(retained.raw, '{external bad')
  receipt.cases.push({ entry: 'actual-preference-default-and-retained-effective-recovery', ...retained })
  receipt.nativeBoundary = 'Real browser App/components, FileService and file Workers; isolated native file grants/save faults and clipboard capture. Actual native faults and Excel paste are not verified.'
}
