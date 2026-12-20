/** Browser E2E for local feedback, diagnostics and stable selection layout. */
const assert = require('node:assert/strict')
const { switchTheme } = require('./verify-browser-workbench-settings.cjs')

module.exports = async function verifyLocalFeedback(page, receipt) {
  // 1. 离线反馈：切页 + 电容规格匹配 0 候选 -> 标题下无跳动状态行、无障碍 live region 保留、零反馈/遥测外发
  await page.getByRole('button', { name: '电路计算', exact: true }).click()
  await page.waitForFunction(() => location.pathname.startsWith('/tools/circuit-calc/'))
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByRole('tab', { name: '规格匹配', exact: true }).click()
  const specView = page.getByTestId('material-view-spec')
  await specView.waitFor()
  await specView.getByTestId('spec-category-mlcc').click()
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="material-view-spec"]')?.getAttribute('data-category') === 'mlcc'
  )

  const tabTopBefore = await page.locator('.ps-workspace-nav').evaluate((el) => el.getBoundingClientRect().top)
  const mlccSpecForm = specView.locator('.spec-mode')
  await mlccSpecForm.getByPlaceholder(/100nF/).fill('100nF')
  await mlccSpecForm.getByPlaceholder(/50V/).fill('9999V')
  await mlccSpecForm.getByRole('button', { name: '匹配选型', exact: true }).click()
  await mlccSpecForm.getByText('共 0 条候选').waitFor()

  const tabTopAfter = await page.locator('.ps-workspace-nav').evaluate((el) => el.getBoundingClientRect().top)
  assert.ok(
    Math.abs(tabTopAfter - tabTopBefore) <= 1,
    `提交电容规格后主导航 Tab 不得纵向跳动 (before=${tabTopBefore}, after=${tabTopAfter})`
  )
  const feedbackBarText = await page.locator('.ps-feedback').innerText()
  assert.equal(feedbackBarText.includes('已提交'), false, '标题下方不得出现可见的已提交状态行')
  const liveStatus = page.getByTestId('selection-live-status')
  assert.equal(await liveStatus.getAttribute('role'), 'status')
  assert.ok((await liveStatus.textContent()).includes('已提交 电容规格请求'))

  receipt.cases.push({ entry: 'local-selection-no-header-jump-or-egress', ok: true })
  console.log('PASS local selection no header jump or egress')

  // 2. 电感模糊搜索 0 候选 -> 空态「反馈缺失规格」可编辑、默认不勾选诊断、双主题可读、离线导出合法 JSON
  await page.getByRole('tab', { name: '智能选型', exact: true }).click()
  const smartView = page.getByTestId('material-view-smart')
  await smartView.waitFor()
  await smartView.getByTestId('smart-intent-fuzzy').click()
  await smartView.getByTestId('smart-fuzzy-cat-inductor').click()

  const sentinelQuery = '10uH 999A NOTFOUND_SENTINEL_XYZ'
  const fuzzyInput = smartView.getByRole('textbox', { name: '智能选型输入' })
  await fuzzyInput.fill(sentinelQuery)
  await smartView.getByRole('button', { name: '搜索', exact: true }).click()
  await smartView.getByText('共 0 条候选').waitFor()
  const feedbackTrigger = smartView.getByTestId('fuzzy-feedback-missing-spec')
  await feedbackTrigger.waitFor()


  await feedbackTrigger.click()
  const dialog = page.getByTestId('feedback-dialog')
  await dialog.waitFor()
  const descInput = dialog.getByTestId('feedback-description')
  const prefilled = await descInput.inputValue()
  assert.ok(prefilled.includes('电感') && prefilled.includes('模糊搜索'), '应自动预填当前上下文草稿')
  const diagCheckbox = dialog.locator('[data-testid="feedback-include-diagnostics"] input[type="checkbox"]')
  assert.equal(await diagCheckbox.isChecked(), false, '脱敏运行诊断默认必须未勾选')
  assert.equal(await dialog.getByTestId('feedback-offline-note').isVisible(), true)
  assert.deepEqual(await page.locator('.feedback-dialog .fb-footer button').allTextContents().then(labels => labels.map(label => label.trim())), ['关闭', '复制脱敏 JSON', '导出反馈文件'])

  for (const [themeLabel, expectDark] of [['深色', true], ['浅色', false]]) {
    await page.evaluate((dark) => {
      document.documentElement.classList.toggle('dark', dark)
    }, expectDark)
    const contrast = await dialog.evaluate((el) => {
      const container = el.closest('.el-dialog') || el
      return {
        color: getComputedStyle(el).color,
        bg: getComputedStyle(container).backgroundColor
      }
    })
    assert.notEqual(contrast.color, contrast.bg, `反馈弹窗在 ${themeLabel} 主题需保持文字与背景对比`)
  }

  await descInput.fill('用户编辑后的电感缺失规格说明：希望补充 10uH 车规级高饱和电流电感')
  const beforeExports = await page.evaluate(() => window.__wbFeedbackExports.length)
  await page.getByTestId('feedback-export-json').click()
  await page.waitForFunction((n) => window.__wbFeedbackExports.length > n, beforeExports)
  const exported = JSON.parse(await page.evaluate(() => window.__wbFeedbackExports.at(-1)))
  assert.equal(exported.schema_version, 'partbench.feedback/1.0')
  assert.equal(exported.kind, 'missing_spec')
  assert.equal(exported.diagnostics, null)
  assert.equal(exported.install_id, null)
  assert.equal(exported.context.category, 'inductor')
  assert.equal(exported.context.mode, 'fuzzy')
  assert.equal(exported.context.candidate_count, 0)

  await page.locator('.feedback-dialog .el-dialog__headerbtn').click()
  await dialog.waitFor({ state: 'hidden' })
  receipt.cases.push({ entry: 'inductor-empty-offline-feedback-export', ok: true })
  console.log('PASS inductor empty offline feedback export')

  // 3. 设置 → 诊断信息：720px 桌面常规高度一屏完整展示无垂直滚动条、无排障术语
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.locator('.ws-sidebar .ws-settings').click()
  const settings = page.getByTestId('desktop-settings')
  await settings.waitFor()
  await settings.getByTestId('settings-nav-diagnostics').click()
  const diagSection = settings.getByTestId('diagnostic-settings')
  await diagSection.waitFor()

  const diagText = await diagSection.innerText()
  assert.equal(diagText.includes('待发队列'), false, '诊断页不应出现开发/排障队列术语')
  assert.equal(diagText.includes('未配置远端接收地址'), false, '诊断页不应出现端点排障术语')
  assert.ok(diagText.includes('本机诊断导出') && !diagText.includes('匿名使用统计'))

  const scrollMetrics = await page.evaluate(() => {
    const scrollWrap =
      document.querySelector('.tool-content-scroll .el-scrollbar__wrap') ||
      document.querySelector('main')
    const section = document.querySelector('[data-testid="diagnostic-settings"]')
    const secRect = section ? section.getBoundingClientRect() : null
    return {
      scrollHeight: scrollWrap ? scrollWrap.scrollHeight : 0,
      clientHeight: scrollWrap ? scrollWrap.clientHeight : 0,
      secBottom: secRect ? secRect.bottom : 0,
      viewportHeight: window.innerHeight
    }
  })
  assert.ok(
    scrollMetrics.scrollHeight <= scrollMetrics.clientHeight + 1,
    `720px 窗口下诊断页不应出现内部垂直滚动条: ${JSON.stringify(scrollMetrics)}`
  )
  assert.ok(
    scrollMetrics.secBottom <= scrollMetrics.viewportHeight,
    `720px 窗口下诊断页应一屏完整呈现: ${JSON.stringify(scrollMetrics)}`
  )

  await switchTheme(page, '深色')
  await switchTheme(page, '浅色')
  await page.setViewportSize({ width: 1440, height: 1000 })
  receipt.cases.push({ entry: 'diagnostics-single-screen-720p-no-debug-jargon', ok: true })
  console.log('PASS diagnostics single screen 720p no debug jargon')


}
