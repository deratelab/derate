/** Actual browser route guards, shortcut guide and formal local Catalog and theme. */
const assert = require('node:assert/strict')

async function verifyShell(page) {
  const sidebar = page.locator('.ws-sidebar')
  const toggle = sidebar.locator('.ws-toggle')
  const heading = page.locator('.ds-header')
  const height = await heading.evaluate(el => el.getBoundingClientRect().height)
  assert.ok(height <= 60, '设置页头应保持两行')
  const rows = await sidebar.locator('.ws-item').evaluateAll(items => items.map(item => {
    const icon = item.querySelector('svg').getBoundingClientRect()
    const label = item.querySelector('.ws-item-label').getBoundingClientRect()
    return [icon.x, label.x, icon.y + icon.height / 2 - label.y - label.height / 2]
  }))
  assert.equal(rows.length, 4)
  for (const [x, left, dy] of rows) {
    assert.ok(Math.abs(x - rows[0][0]) <= 1 && Math.abs(left - rows[0][1]) <= 1 && Math.abs(dy) <= 1)
  }

  const titlebarSearch = page.locator('.window-titlebar [data-testid="titlebar-search"]')
  assert.equal(await titlebarSearch.count(), 1)
  assert.equal(await titlebarSearch.getAttribute('data-tauri-drag-region'), null)
  const pillStyle = await titlebarSearch.evaluate(el => ({
    color: getComputedStyle(el).color,
    background: getComputedStyle(el).backgroundColor
  }))
  assert.notEqual(pillStyle.color, pillStyle.background, '顶栏搜索胶囊文字与底色需保持对比')

  await toggle.click()
  await heading.hover()
  await page.locator('.ws-sidebar--rail').waitFor()
  const buttons = sidebar.locator('button')
  assert.equal(await buttons.count(), 5)
  assert.equal(await sidebar.locator('[title], svg title').count(), 0)
  const rail = await sidebar.boundingBox()
  const centers = []
  const tooltip = page.locator('.ws-rail-tooltip:visible')
  for (const button of await buttons.all()) {
    const label = await button.getAttribute('aria-label')
    assert.ok(label)
    const icon = await button.locator('svg').boundingBox()
    assert.equal(icon.width, 20)
    centers.push(icon.x + icon.width / 2)
    await button.hover()
    await tooltip.filter({ hasText: label }).waitFor()
    await tooltip.nth(1).waitFor({ state: 'hidden' })
    assert.equal(await tooltip.count(), 1)
    assert.ok((await tooltip.innerText()).includes(label))
  }
  assert.ok(Math.max(...centers) - Math.min(...centers) <= 1)
  assert.ok(centers.every(x => Math.abs(x - rail.x - rail.width / 2) <= 1))
  console.log('PASS settings header height', height, 'rail centers', centers)
  await toggle.click()
  await sidebar.locator('.ws-title').waitFor()
}

module.exports = async function verifySettings(page, receipt, open) {
  const shellSettings = page.locator('.ws-sidebar .ws-settings')
  const settings = page.getByTestId('desktop-settings')
  const sections = settings.getByRole('navigation', { name: '设置分区' })
  const manufacturers = settings.getByRole('region', { name: '厂家管理', exact: true })
  const admission = manufacturers.locator('.el-checkbox').first()
  const admissionDirty = settings.getByTestId('settings-dirty')
  const preferences = settings.getByTestId('manufacturer-preferences')
  const preferenceDirty = settings.getByTestId('recommendation-dirty')
  const confirmLeave = page.getByRole('dialog', { name: '离开全局设置？', exact: true })
  const continueEditing = confirmLeave.getByRole('button', { name: '继续编辑', exact: true })
  const discard = confirmLeave.getByRole('button', { name: '放弃修改并离开', exact: true })

  await shellSettings.click()
  await settings.waitFor()
  const theme = settings.locator('#desktop-theme')
  assert.equal(await settings.getByTestId('about-version').count(), 0)
  assert.equal(await settings.locator('.ds-header button').count(), 0)
  for (const mode of ['light', 'dark']) {
    await theme.selectOption(mode)
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), mode === 'dark')
    await verifyShell(page)
  }
  await page.evaluate(async () => {
    const { updaterState } = await import('/src/composables/useUpdater.ts')
    updaterState.availableVersion = '1.2.3'
  })
  const update = page.locator('.ws-update')
  await update.waitFor()
  const toggle = page.locator('.ws-toggle')
  await toggle.click()
  await update.hover()
  await page.locator('.ws-rail-tooltip:visible').filter({ hasText: '新版本' }).waitFor()
  assert.equal(await page.locator('.ws-rail-tooltip:visible').count(), 1)
  assert.equal(await update.evaluate(el => el.hasAttribute('title') || !!el.querySelector('[title]')), false)
  const icon = await update.locator('svg').boundingBox()
  assert.ok(Math.abs(icon.x + icon.width / 2 - 32) <= 1)
  await toggle.click()
  await page.evaluate(async () => {
    const { updaterState } = await import('/src/composables/useUpdater.ts')
    updaterState.availableVersion = ''
  })
  await update.waitFor({ state: 'detached' })
  await theme.selectOption('system')
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark')
  }
  receipt.cases.push({ entry: 'settings-heading-sidebar-alignment-and-single-tooltip-both-themes', ok: true })
  await admission.click()
  await admissionDirty.waitFor()
  await sections.getByRole('button', { name: '厂家偏好', exact: true }).click()
  await preferences.locator('.el-radio').filter({ hasText: '自定义系列' }).first().click()
  await preferenceDirty.waitFor()
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await continueEditing.click()
  await confirmLeave.waitFor({ state: 'hidden' })
  await preferenceDirty.waitFor()
  await sections.getByRole('button', { name: '厂家管理', exact: true }).click()
  await admissionDirty.waitFor()
  await manufacturers.getByRole('button', { name: '取消', exact: true }).click()
  await admissionDirty.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+2')
  await continueEditing.click()
  await confirmLeave.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => location.pathname), '/tools/settings')
  await page.evaluate(() => history.back())
  await continueEditing.click()
  await confirmLeave.waitFor({ state: 'hidden' })
  await sections.getByRole('button', { name: '厂家偏好', exact: true }).click()
  await preferenceDirty.waitFor()
  await page.getByRole('button', { name: '电路计算', exact: true }).click()
  await discard.click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')

  await shellSettings.click()
  await admission.click()
  await admissionDirty.waitFor()
  const saveAdmission = manufacturers.getByRole('button', { name: '保存并应用', exact: true })
  await saveAdmission.click()
  await admissionDirty.waitFor({ state: 'hidden' })
  // Restore the rule policy used by the remaining smoke scenarios.
  await admission.click()
  await saveAdmission.click()
  await admissionDirty.waitFor({ state: 'hidden' })
  const search = page.getByRole('dialog', { name: '工具搜索', exact: true })
  await page.keyboard.press('Control+k')
  await search.getByRole('textbox').fill('快捷键')
  await page.keyboard.press('Enter')
  const guide = settings.getByRole('region', { name: '快捷键', exact: true })
  await guide.waitFor()
  assert.match(await guide.innerText(), /Ctrl\+2\s+打开Buck 计算器/)
  assert.match(await guide.innerText(), /Ctrl\+Enter/)
  await page.keyboard.press('Control+2')
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')
  assert.equal(await confirmLeave.isVisible(), false)
  receipt.cases.push({ entry: 'settings-drafts-route-exit-and-shortcut-guide', ok: true })
  console.log('PASS settings drafts across route exits and shortcut guide')

  assert.equal(await page.getByRole('button', { name: /打开料号更新/ }).count(), 0)
  assert.equal(await page.getByTestId('catalog-local-maintenance').count(), 0)
  await open('/tools/settings?section=catalog-maintenance')
  const catalogEntry = settings.getByTestId('settings-nav-catalog-maintenance')
  const panel = settings.getByTestId('catalog-local-maintenance')
  await panel.waitFor()
  assert.equal((await catalogEntry.innerText()).trim(), '本地器件库')
  assert.equal(await catalogEntry.getAttribute('aria-current'), 'page')
  assert.equal(await settings.getByTestId('about-version').count(), 0)
  receipt.cases.push({ entry: 'local-catalog-direct-settings-deep-link', ok: true })
  await switchTheme(page, '深色')
  await switchTheme(page, '浅色')
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByRole('tab', { name: '智能选型', exact: true }).click()
  receipt.cases.push({ entry: 'ordinary-status-keeps-catalog-separate-and-theme-keeps-working', ok: true })
  console.log('PASS formal Catalog deep link and theme')
}

async function switchTheme(page, label) {
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '工具搜索' })
  await dialog.getByRole('textbox').fill(label + '主题')
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, label === '深色')
}

module.exports.switchTheme = switchTheme
