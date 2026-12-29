/** Session/runtime real Chromium extension; all computations use the real application and Workers. */
const assert = require('node:assert/strict')
module.exports = async function verifyRuntime(page, receipt) {
  const service = async (code, arg) =>
    page.evaluate(
      async ({ code, arg }) => {
        // Test code only; the application itself never evaluates source strings.
        return new Function('service', 'arg', 'return (' + code + ')(service, arg)')(
          window.__wbGetService(),
          arg
        )
      },
      { code, arg }
    )
  console.log('Runtime begin: closing the completed export drawer')
  const previousDrawer = page.getByRole('dialog', { name: '选型结果', exact: true })
  if (await previousDrawer.isVisible())
    await previousDrawer.locator('.el-drawer__close-btn').click()
  await service('async s => s.application.clear()')
  await page.getByRole('tab', { name: '智能选型', exact: true }).click()
  const smart = page.getByTestId('material-view-smart')
  const query = smart.getByRole('textbox', { name: '智能选型输入' })
  for (let i = 0; i < 65; i++) {
    await query.fill(
      i === 0 ? '贴片电阻-1.1K/±1%/0201/1/20W' : '电阻,29.4Kohm,1%,0201,50mW,25V,RCO201FR-0729K4L'
    )
    await smart.getByRole('button', { name: '查询', exact: true }).click()
    if (i % 10 === 0) console.log('Runtime smart submission', i + 1)
    await page.waitForFunction(
      (count) =>
        window.__wbSession.rows.length === count &&
        window.__wbSession.jobs.every((job) => job.state !== 'running'),
      i + 1
    )
  }
  const capacity = await service(
    'async s => { const rows=s.workspace.current.rows; const first=rows[0]; const last=rows[64]; const a=await s.application.page(first.id,0,8); const b=await s.application.page(last.id,0,8); const selected=await s.application.addSelection(first.id,a[0],"review first after 65"); return { rows:rows.length,jobs:s.workspace.current.jobs.length,first:a.map(x=>x.fact.entry.partNumber),last:b.map(x=>x.fact.entry.partNumber),trust:s.workspace.current.rows.find(x=>x.id===selected).selection.trust } }'
  )
  assert.equal(capacity.rows, 65)
  assert.equal(capacity.jobs, 64)
  assert.ok(capacity.first.includes('GR0201F1K1TBG00'))
  assert.ok(capacity.last.includes('GR0201F29K4TBG00'))
  assert.equal(capacity.trust, 'unverified')
  receipt.cases.push({
    entry: 'runtime-65-real-smart-submissions-owner-inputs-first-last-choice',
    ...capacity
  })
  console.log('PASS Runtime 65 actual Smart submissions and retained first pool')

  // Preserve the old captured decision through real settings navigation.
  await page.locator('.ws-sidebar .ws-settings').click()
  await page.getByTestId('desktop-settings').waitFor()
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
  const firstAgain = await service(
    'async s => { const row=s.workspace.current.rows[0];return {run:row.lastRun.id,pn:(await s.application.page(row.id,0,8))[0].fact.entry.partNumber} }'
  )
  assert.equal(firstAgain.pn, 'GR0201F1K1TBG00')

  await service('async s => s.application.clear()')
  await page.getByRole('tab', { name: 'BOM 批量匹配', exact: true }).click()
  const bom = page.getByTestId('material-view-bom')
  const lines = Array.from({ length: 10 }, () => '电阻 1kΩ 0603 ±1% 0.1W').join('\n')
  const bomInput = bom.getByRole('textbox', { name: 'BOM 文本输入' })
  if (!(await bomInput.isVisible())) await bom.getByRole('button', { name: '展开输入区', exact: true }).click()
  await bomInput.fill(lines)
  await bomInput.press('Control+Enter')
  await page.waitForFunction(
    () =>
      window.__wbSession.rows.length === 10 &&
      window.__wbSession.jobs.every((job) => job.state !== 'running')
  )
  const sourceRows = bom.locator('.bom-table .el-table__body-wrapper tbody tr')
  assert.equal(await sourceRows.count(), 10)
  for (const index of [0, 9]) {
    await sourceRows.nth(index).getByRole('button', { name: '查看候选', exact: true }).click()
    const dialog = bom.getByRole('dialog', { name: 'BOM 行候选' })
    await dialog.getByTestId('candidate-results').waitFor()
    await dialog.getByRole('button', { name: '加入结果', exact: true }).first().click()
    await dialog.locator('.el-dialog__headerbtn').click()
  }
  const pasted = await service(
    'async s => { const rows=s.workspace.current.rows.filter(x=>x.entry==="bom"&&!x.source.selectionOf);return {lines:rows.map(x=>x.source.rowNumber),runs:rows.map(x=>x.lastRun.id),selected:s.workspace.current.rows.filter(x=>x.selection).map(x=>x.selection.trust)} }'
  )
  assert.deepEqual(pasted.lines, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.deepEqual(pasted.selected, Array.from({ length: 12 }, () => 'unverified'))
  receipt.cases.push({ entry: 'runtime-ten-real-paste-rows-first-last-dialog-choice', ...pasted })
  console.log('PASS Runtime 10 physical paste rows and first/last UI candidate choice')

  // Real File Workers generate and parse both formats. The isolated port stands for a native grant.
  for (const format of ['csv', 'xlsx']) {
    const imported = await page.evaluate(async (format) => {
      const { FileService } = await import('/src/features/materials/files/client.ts')
      const { businessSelectionOutput } = await import(
        '/src/features/materials/selection-output.ts'
      )
      const s = window.__wbGetService()
      await s.application.clear()
      const values = Array.from({ length: 10 }, (_, i) => [
        '电阻 1kΩ 0603 ±1% 0.1W',
        String(i + 1),
        '=1+1'
      ])
      const bytes = (await s.files.export(['描述', '数量', '备注'], values, format)).bytes
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
        .map((x) => x.toString(16).padStart(2, '0'))
        .join('')
      const files = new FileService({
        choose: async () => 'isolated-grant',
        consume: async () => ({ name: 'runtime.' + format, format, sha256, bytes })
      })
      const loaded = await files.choose()
      const ids = await s.application.importSheet(
        {
          id: crypto.randomUUID(),
          name: loaded.artifact.name,
          format,
          sha256,
          evidence: { kind: 'isolated-browser-grant' }
        },
        loaded.sheet,
        'resistor'
      )
      await s.application.runRows(ids)
      for (const id of [ids[0], ids[9]]) {
        const first = (await s.application.page(id, 0, 8))[0]
        await s.application.displayPage(id, { compatible: 1 }, 1)
        await s.application.addSelection(id, first, 'original imported row')
      }
      const output = businessSelectionOutput(s.workspace.current)
      const exported = await s.files.export(output.headers, output.rows, format)
      return {
        rows: ids.length,
        physical: [loaded.sheet.rows[0].rowNumber, loaded.sheet.rows[9].rowNumber],
        selected: output.rows.length,
        exportBytes: exported.bytes.length,
        first: (await s.application.page(ids[0], 0, 8))[0].fact.entry.partNumber
      }
    }, format)
    assert.deepEqual(imported.physical, [2, 11])
    assert.equal(imported.rows, 10)
    assert.equal(imported.selected, 2)
    assert.equal(imported.first, 'GR0603F1KT5G00')
    assert.ok(imported.exportBytes > 0)
    receipt.cases.push({
      entry: `runtime-ten-real-file-worker-import-review-export-${format}`,
      format,
      ...imported
    })
  }
  console.log('PASS Runtime real CSV/XLSX Workers, ten rows, paging, choice and export')

  // Inject transport faults at the real Worker boundary, retaining existing selections.
  for (const kind of ['error', 'messageerror']) {
    const before = await service(
      'async s => ({selected:s.workspace.current.rows.filter(x=>x.selection).length,first:s.workspace.current.rows[0].id})'
    )
    const instances = await page.evaluate(() => window.__wbBusinessProbe.instances)
    await page.evaluate((kind) => {
      const w = window.__wbBusinessProbe.current
      kind === 'error'
        ? w.onerror(new ErrorEvent('error', { message: 'Runtime injected Worker error' }))
        : w.onmessageerror(new MessageEvent('messageerror'))
    }, kind)
    const failed = await service(
      'async (s,id) => {try{await s.application.page(id,0,8);return false}catch(e){return String(e).includes("business-worker-run-unavailable")}}',
      before.first
    )
    assert.equal(failed, true)
    assert.equal(await page.evaluate(() => window.__wbBusinessProbe.instances), instances)
    // Explicit UI rerun is the only recovery action; it is not an implicit old replay.
    await sourceRows.first().getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '重新判定', exact: true }).click()
    await page.waitForFunction((n) => window.__wbBusinessProbe.instances === n + 1, instances)
    await page.waitForFunction(() => window.__wbSession.jobs.every((x) => x.state !== 'running'))
    assert.equal(
      await service('async s=>s.workspace.current.rows.filter(x=>x.selection).length'),
      before.selected
    )
    receipt.cases.push({
      entry: `runtime-worker-fault-explicit-ui-rerun-${kind}`,
      kind,
      selected: before.selected
    })
  }
  const timeoutBefore = await service('async s => ({selected:s.workspace.current.rows.filter(x=>x.selection).length,first:s.workspace.current.rows[0].id})')
  const timeoutInstances = await page.evaluate(() => window.__wbBusinessProbe.instances)
  await page.evaluate(() => { window.__wbBusinessProbe.holdNextPage = true })
  const timedOut = service('async (s,id) => {try {await s.application.page(id,0,8);return "unexpected-success"}catch(e){return String(e)}}', timeoutBefore.first)
  await page.waitForFunction(() => window.__wbBusinessProbe.heldPage !== undefined)
  console.log('Runtime waiting for the actual 125-second Worker transport timeout')
  assert.match(await timedOut, /business-worker-timeout/)
  await page.evaluate(() => { delete window.__wbBusinessProbe.heldPage })
  assert.equal(await page.evaluate(() => window.__wbBusinessProbe.instances), timeoutInstances)
  await sourceRows.first().getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '重新判定', exact: true }).click()
  await page.waitForFunction((n) => window.__wbBusinessProbe.instances === n + 1, timeoutInstances)
  await page.waitForFunction(() => window.__wbSession.jobs.every(x => x.state !== 'running'))
  assert.equal(await service('async s => s.workspace.current.rows.filter(x=>x.selection).length'), timeoutBefore.selected)
  receipt.cases.push({entry:'runtime-real-125s-worker-timeout-explicit-ui-rerun',selected:timeoutBefore.selected})
  console.log('PASS Runtime actual Worker timeout and explicit UI recovery')

  // A held real send after clear must not revive any row, result or selection.
  await page.evaluate(() => {
    window.__wbBusinessProbe.holdNextRun = true
  })
  const late = service(
    'async s=>{try{await s.application.submit({kind:"text",text:"1kΩ 0603 ±1% 0.1W"});return "unexpected"}catch(e){return String(e)}}'
  )
  await page.waitForFunction(() => window.__wbBusinessProbe.held !== null)
  await service('async s=>s.application.clear()')
  await page.evaluate(() => window.__wbBusinessProbe.release())
  assert.match(await late, /cancelled|superseded/)
  assert.equal(await service('async s=>s.workspace.current.rows.length'), 0)
  receipt.cases.push({ entry: 'runtime-clear-held-run-no-revival', ok: true })
  console.log('PASS Runtime Worker error/messageerror recovery and clear late-result fencing')
}
