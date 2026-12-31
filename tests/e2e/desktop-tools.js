/** Actual browser calculators and serial controls, with an isolated native serial bridge. */
const assert = require('node:assert/strict')

module.exports = async function verifyDesktopTools(page, receipt, open) {
  // ── 旧纹波路由重定向至 Buck 快速纹波、实时计算、页头预设菜单、下钻与显式返回、跨拓扑恢复确认、Boost 纹波联动 ──
  await open('/tools/circuit-calc/ripple')
  await page.waitForFunction(
    () => location.pathname === '/tools/circuit-calc/buck' && location.search === '?mode=ripple'
  )
  const presetStatus = () => page.getByTestId('calc-preset-status')
  const rippleFrequency = page.locator('[data-field="fsw"] .input-number input')
  const clickPreset = async (action) => {
    await page.getByTestId('calc-preset-menu-trigger').click()
    await page.getByTestId(`calc-preset-${action}`).click()
  }
  const result = page.locator('.calc-result-panel')
  // 实时计算：初次默认即出数，无手动计算按钮，无矛盾拓扑下拉，页头无旧分段切换器且有显式返回按钮
  await result.waitFor()
  assert.equal(await page.getByRole('button', { name: '计算', exact: true }).count(), 0)
  assert.equal(await page.locator('.input-label').filter({ hasText: '拓扑' }).count(), 0)
  assert.equal(await page.getByTestId('converter-mode-switch').count(), 0)
  assert.match(await page.getByTestId('converter-back-design').innerText(), /返回 Buck 设计计算/)
  // 无已保存预设时「恢复预设」禁用、外层按钮无状态点
  assert.equal(await page.getByTestId('calc-preset-dot').count(), 0)
  await page.getByTestId('calc-preset-menu-trigger').click()
  assert.equal(await page.getByTestId('calc-preset-restore').isDisabled(), true)
  const focusedPreset = () => page.evaluate(() => document.activeElement.getAttribute('data-testid'))
  assert.equal(await focusedPreset(), 'calc-preset-save')
  for (const [key, target] of [['ArrowDown', 'reset'], ['ArrowDown', 'save'], ['ArrowUp', 'reset'], ['Home', 'save'], ['End', 'reset']]) {
    await page.keyboard.press(key)
    assert.equal(await focusedPreset(), 'calc-preset-' + target)
  }
  await page.keyboard.press('Escape')
  assert.equal(await focusedPreset(), 'calc-preset-menu-trigger')
  await page.keyboard.press('ArrowUp')
  assert.equal(await focusedPreset(), 'calc-preset-reset')
  await page.keyboard.press('Escape')

  // 亮/暗双主题检查显式返回按钮与页头预设触发按钮对比度
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
    const styles = await page.evaluate(() => {
      const back = document.querySelector('[data-testid="converter-back-design"]')
      const trigger = document.querySelector('[data-testid="calc-preset-menu-trigger"]')
      return {
        backColor: getComputedStyle(back).color,
        backBg: getComputedStyle(back).backgroundColor,
        triggerColor: getComputedStyle(trigger).color,
        triggerBg: getComputedStyle(trigger).backgroundColor
      }
    })
    assert.notEqual(styles.backColor, styles.backBg)
    assert.notEqual(styles.triggerColor, styles.triggerBg)
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  await rippleFrequency.fill('700')
  assert.match(await page.getByTestId('calculation-basis').innerText(), /700/)
  await clickPreset('save')
  assert.equal(await focusedPreset(), 'calc-preset-menu-trigger')
  assert.equal(await page.getByTestId('calc-preset-dot').count(), 1)
  assert.match(await presetStatus().innerText(), /^已保存于 \d{2}:\d{2}$/)
  const ripplePreset = await page.evaluate(() => localStorage.getItem('calc-preset:Tool_ripple-estimator'))
  assert.equal(JSON.parse(ripplePreset).values.fsw, 700)
  await clickPreset('reset')
  assert.equal(await rippleFrequency.inputValue(), '500')
  await result.waitFor()
  await clickPreset('restore')
  assert.equal(await rippleFrequency.inputValue(), '700')
  await result.waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('calc-preset:Tool_ripple-estimator')), ripplePreset)

  // 未完成输入跨子模式往返时不得恢复旧结果或联动资格（通过显式返回 + 输出纹波卡片下钻往返）
  await rippleFrequency.fill('')
  await page.getByTestId('converter-back-design').click()
  await page.getByTestId('converter-design-panel').waitFor()
  await page.getByTestId('converter-open-ripple').click()
  await page.getByTestId('ripple-workbench-buck').waitFor()
  assert.equal(await rippleFrequency.inputValue(), '')
  assert.equal(await result.count(), 0)
  assert.equal(await page.getByTestId('ripple-link-l').count(), 0)
  await rippleFrequency.fill('700')
  await result.waitFor()

  // 切回 Buck 设计计算：修改 Vin=24V 下钻快速纹波再显式返回保留 24V，详细区不再包含重复预设按钮
  await page.getByTestId('converter-back-design').click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck' && location.search === '')
  await page.getByRole('heading', { name: 'Buck 降压转换器计算', exact: true }).waitFor()
  const buckVin = page.locator('input[data-field="vin"]')
  await buckVin.fill('24')
  await page.getByTestId('converter-open-ripple').click()
  await page.getByTestId('ripple-workbench-buck').waitFor()
  await page.getByTestId('converter-back-design').click()
  await page.getByTestId('converter-design-panel').waitFor()
  assert.equal(await buckVin.inputValue(), '24', '从快速纹波显式返回 Buck 设计应保留修改后的 Vin=24V')
  await buckVin.fill('12')

  await page.locator('summary').filter({ hasText: '详细计算与说明' }).click()
  assert.equal(await page.locator('details .preset-actions').count(), 0, '详细计算折叠区不应再有重复预设按钮')
  // 核对最大 CCM 纹波比率为受控有效数字，不出现长浮点展开
  const ccmRatioCell = await page
    .locator('.el-descriptions__label')
    .filter({ hasText: '最大 CCM 纹波比率' })
    .locator('xpath=following-sibling::td[1]')
    .innerText()
  assert.match(ccmRatioCell.trim(), /^\d+\.\d{3}$/, '最大 CCM 纹波比率应格式化为 3 位小数')
  const load = page.locator('input[data-field="iout"]')
  await load.fill('1.5')
  await clickPreset('save')
  const buckPreset = await page.evaluate(() => localStorage.getItem('calc-preset:Tool_buck-calculator'))
  assert.equal(JSON.parse(buckPreset).values.iout, 1.5)
  assert.equal(JSON.parse(buckPreset).values.l, undefined)
  await clickPreset('reset')
  assert.equal(await load.inputValue(), '2')
  await clickPreset('restore')
  assert.equal(await load.inputValue(), '1.5')
  assert.equal(await page.evaluate(() => localStorage.getItem('calc-preset:Tool_buck-calculator')), buckPreset)
  await clickPreset('reset')

  // 切至 Boost 快速纹波：单颗 10uF × 并联 2 + ESR=0 实时生效、非法小数拦截、保存纹波预设零改动设计预设、电容带回精准落回 Boost 快速纹波
  await open('/tools/circuit-calc/boost?mode=ripple')
  await page.getByTestId('ripple-workbench-boost').waitFor()
  const boostCoutInput = page.locator('[data-field="cout"] .input-number input')
  const numCapsInput = page.locator('[data-field="numCaps"] .input-number input')
  const esrInput = page.locator('[data-field="esr"] .input-number input')
  await boostCoutInput.fill('10')
  await numCapsInput.fill('2')
  await esrInput.fill('0')
  assert.match(await page.getByTestId('ripple-effective-summary').innerText(), /20uF[\s\S]*0 Ω/)
  await numCapsInput.fill('1.5')
  await result.waitFor({ state: 'hidden' })
  await page.getByTestId('calculator-validity-error').waitFor()
  await numCapsInput.fill('2')
  await result.waitFor()
  await clickPreset('save')
  // 保存 Boost 快速纹波预设绝不改变 Buck/Boost 设计预设存储
  assert.equal(await page.evaluate(() => localStorage.getItem('calc-preset:Tool_buck-calculator')), buckPreset)
  assert.equal(await page.evaluate(() => localStorage.getItem('calc-preset:Tool_boost-calculator')), null)

  // Boost 快速纹波电容去选型并带回 -> 精准回到 /tools/circuit-calc/boost?mode=ripple，点显式返回进入 Boost 设计计算（非物料选型）
  await page.getByTestId('ripple-link-cout').click()
  await page.waitForFunction(() => location.pathname === '/tools/part-number/selector' && location.search === '?view=mlcc')
  await page.getByTestId('calculator-linkage-banner').waitFor()
  const specView = page.getByTestId('material-view-spec')
  await specView.waitFor()
  assert.equal(await specView.getAttribute('data-category'), 'mlcc')
  assert.equal(await specView.getByTestId('spec-category-mlcc').getAttribute('aria-checked'), 'true')
  assert.equal(await specView.getByPlaceholder('如 100nF / 10uF / 100pF').inputValue(), '10')
  assert.equal(await specView.locator('[data-quantity-field="capacitance"] select').inputValue(), 'μF')
  // 补选常见封装 0805 触发离线 MLCC 规则候选生成，验证联动会话内带回精准落回 Boost 快速纹波
  await specView.locator('.el-form-item').filter({ hasText: '封装' }).locator('.el-select__wrapper').click()
  await page.getByRole('option', { name: '0805', exact: true }).click()
  await specView.getByRole('button', { name: '匹配选型', exact: true }).click()
  await specView.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
  await specView.getByTestId('candidate-bring-back').first().click()
  await page.waitForFunction(
    () => location.pathname === '/tools/circuit-calc/boost' && location.search === '?mode=ripple'
  )
  await page.getByTestId('bound-part-cout').waitFor()
  assert.equal(await numCapsInput.inputValue(), '2')
  // 显式返回 Boost 设计计算（不依赖 history.back 误回物料选型）
  await page.getByTestId('converter-back-design').click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/boost' && location.search === '')
  await page.getByRole('heading', { name: 'Boost 升压转换器计算', exact: true }).waitFor()

  // 跨拓扑恢复旧纹波预设确认：在 Buck 快速纹波恢复 Boost 预设 -> 取消不动，确认后切至 Boost 快速纹波并原子恢复
  await open('/tools/circuit-calc/buck?mode=ripple')
  await page.getByTestId('ripple-workbench-buck').waitFor()
  const buckRippleVin = page.locator('[data-field="vin"] .input-number input')
  await buckRippleVin.fill('16')
  await clickPreset('restore')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await buckRippleVin.inputValue(), '16')
  assert.equal(await page.evaluate(() => location.pathname + location.search), '/tools/circuit-calc/buck?mode=ripple')
  await clickPreset('restore')
  await page.getByRole('button', { name: '切换并恢复', exact: true }).click()
  await page.waitForFunction(
    () => location.pathname === '/tools/circuit-calc/boost' && location.search === '?mode=ripple'
  )
  await page.getByTestId('ripple-workbench-boost').waitFor()
  assert.equal(await boostCoutInput.inputValue(), '10')
  assert.equal(await numCapsInput.inputValue(), '2')
  assert.equal(await esrInput.inputValue(), '0')
  receipt.cases.push({ entry: 'calculator-preset-feedback-reset-and-original-storage', ok: true })

  // ── LDO 双模式 + 电阻双向联动 + 设置往返不二次触发 + RC Snubber 反例 + 常态无带回按钮 ──
  // 1. 验证常态选型页绝不出现「带回计算器验算」按钮，且规格匹配四类 IC 预留位禁用
  await open('/tools/part-number/selector?view=resistor')
  await specView.waitFor()
  assert.equal(await specView.getAttribute('data-category'), 'resistor')
  for (const ic of ['mcu', 'charger']) {
    const reserved = specView.getByTestId(`spec-category-reserved-${ic}`)
      assert.equal(await reserved.getAttribute('aria-disabled'), 'true')
      assert.equal(await reserved.evaluate(el => el.tagName), 'SPAN')
  }
  await specView.getByPlaceholder('如 10k / 4.7k / 100R').fill('10kΩ')
  await specView.getByRole('button', { name: '匹配选型', exact: true }).click()
  await specView.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
  assert.equal(await specView.getByTestId('candidate-bring-back').count(), 0)
  assert.equal(await page.getByTestId('calculator-linkage-banner').count(), 0)

  // 2. LDO 固定/可调双模式切换、2col/2x2 布局、Vfb=1.25V 重算、去选型 Rb(10kΩ)、跳设置返回不重触发、带回并手改脱钩
  await open('/tools/circuit-calc/ldo')
  await page.getByRole('heading', { name: 'LDO 功耗与热耗散计算', exact: true }).waitFor()
  assert.equal(await page.getByTestId('ldo-slots-grid').getAttribute('data-layout'), 'two-by-two')
  assert.equal(await page.getByTestId('ldo-link-rb').innerText(), '去选型')
  await page.getByTestId('ldo-mode-fixed').click()
  assert.equal(await page.getByTestId('ldo-slots-grid').getAttribute('data-layout'), 'two-column')
  assert.equal(await page.getByTestId('ldo-vfb-section').count(), 0)
  assert.equal(await page.getByTestId('ldo-fb-section').count(), 0)
  await page.getByTestId('ldo-mode-adjustable').click()
  await page.locator('input[data-field="vfb"]').fill('1.25')
  assert.equal(await page.locator('input[data-field="rt"]').inputValue(), '16.5')
  await page.getByTestId('ldo-link-rb').click()
  await page.waitForFunction(() => location.pathname === '/tools/part-number/selector' && location.search === '?view=resistor')
  await page.getByTestId('calculator-linkage-banner').waitFor()
  assert.equal(await specView.getAttribute('data-category'), 'resistor')
  await specView.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
  // 不污染最近查询
  assert.equal(await specView.getByTestId('category-recent-queries').count(), 0)
  // 亮/暗双主题检查联动横幅可见性
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
    const bannerStyle = await page.getByTestId('calculator-linkage-banner').evaluate((el) => {
      const s = getComputedStyle(el)
      return { color: s.color, bg: s.backgroundColor }
    })
    assert.notEqual(bannerStyle.color, bannerStyle.bg)
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  // 跳去设置页再返回：绝不重复触发查询或弹窗
  const runsBeforeSettings = await page.evaluate(() => window.__wbSession.rows.length)
  await page.locator('.ws-sidebar .ws-settings').click()
  await page.getByTestId('desktop-settings').waitFor()
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByTestId('calculator-linkage-banner').waitFor()
  assert.equal(await page.evaluate(() => window.__wbSession.rows.length), runsBeforeSettings)
  // 带回计算器验算 -> 恢复 Vfb=1.25、绑定料号徽章出现、手改 Rb 立即脱钩
  await specView.getByTestId('candidate-bring-back').first().click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/ldo')
  await page.getByTestId('bound-part-rb').waitFor()
  assert.equal(await page.locator('input[data-field="vfb"]').inputValue(), '1.25')
  assert.equal(await page.getByTestId('bound-part-trust-rb').getAttribute('data-trust'), 'unverified')
  await page.locator('input[data-field="rb"]').fill('12')
  assert.equal(await page.getByTestId('bound-part-rb').count(), 0)
  await page.getByTestId('bound-part-decoupled-rb').waitFor()

  // 3. 应用内切至 Buck：电感正向预填 + 不污染最近查询 + 返回恢复工况与 DCR
  await page.getByRole('button', { name: 'Buck 计算器', exact: true }).click()
  await page.getByRole('heading', { name: 'Buck 降压转换器计算', exact: true }).waitFor()
  await page.locator('input[data-field="vin"]').fill('18')
  await page.locator('[data-part="l"]').click()
  await page.locator('input[data-field="dcr"]').fill('0.12')
  await page.getByTestId('converter-link-l').click()
  await page.waitForFunction(() => location.pathname === '/tools/part-number/selector' && location.search === '?view=inductor')
  await page.getByTestId('calculator-linkage-banner').waitFor()
  assert.equal(await specView.getAttribute('data-category'), 'inductor')
  assert.equal(await specView.getByPlaceholder('如 10uH / 4.7uH / 100nH').inputValue(), '10')
  assert.equal(await specView.locator('[data-quantity-field="inductance"] select').inputValue(), 'μH')
  assert.match(await specView.getByPlaceholder('如 0.85A').inputValue(), /Isat .*Irms /)
  assert.equal(await specView.getByTestId('category-recent-queries').count(), 0)
  await page.getByTestId('linkage-return-calculator').click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')
  assert.equal(await page.locator('input[data-field="vin"]').inputValue(), '18')
  assert.equal(await page.locator('input[data-field="dcr"]').inputValue(), '0.12')

  // 4. 应用内切至 RC Snubber 反例：实时计算无手动按钮，Rs 去选型匹配触发草稿冲突确认且功率字段必须保持为空
  await page.getByRole('button', { name: 'RC 吸收电路', exact: true }).click()
  await page.getByRole('heading', { name: 'RC 吸收电路 (Snubber)', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '计算', exact: true }).count(), 0)
  await page.getByTestId('snubber-link-rs').click()
  await page.waitForFunction(() => location.pathname === '/tools/part-number/selector' && location.search === '?view=resistor')
  // 前一步 LDO 联动留下 10kΩ 草稿，跨计算器替换必须触发草稿冲突确认弹窗
  const confirmBtn = page.getByRole('button', { name: '替换并匹配', exact: true })
  await confirmBtn.waitFor()
  await confirmBtn.click()
  await page.getByTestId('calculator-linkage-banner').waitFor()
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-testid="material-view-spec"][data-category="resistor"] input[placeholder="如 10k / 4.7k / 100R"]')
    const unit = document.querySelector('[data-testid="material-view-spec"][data-category="resistor"] [data-quantity-field="resistance"] select')
    return input && unit && input.value === '16' && unit.value === 'Ω'
  })
  const powerValue = await page.evaluate(async () => {
    const service = window.__wbGetService()
    const view = (await import('/src/views/tools/part-number/sessionView.ts')).materialSessionView(service.workspace)
    return { resistance: view.forms.resistor.resistance, power: view.forms.resistor.power }
  })
  assert.equal(powerValue.resistance, '16Ω')
  assert.equal(powerValue.power, '')
  await page.getByTestId('linkage-dismiss').click()
  receipt.cases.push({ entry: 'calculator-bidirectional-linkage-ldo-buck-snubber-and-normal-guard', ok: true })

  // 5. 电路计算左侧固定分组目录（1280×720 桌面窗固定/滚动/双主题 + 960×680 半屏内联抽屉 + 电阻网络去重复制 + catalog-profile-in-use）
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name: '电路计算', exact: true }).click()
  await page.getByTestId('calculator-canvas-nav').waitFor()
  await page.getByTestId('calc-nav-buck-calculator').click()
  await page.getByTestId('buck-schematic').waitFor()

  const desktopCalcMetrics = await page.evaluate(() => {
    const rail = document.querySelector('.ws-sidebar--rail')
    const nav = document.querySelector('[data-testid="calculator-canvas-nav"]')
    const scroll = document.querySelector('.tool-content-scroll')
    const drawerTrigger = document.querySelector('[data-testid="calc-nav-drawer-trigger"]')
    const labels = Array.from(document.querySelectorAll('.calc-nav-group-label'))
    const btns = Array.from(document.querySelectorAll('.calc-nav-btn'))
    const conditions = document.querySelector('.converter .conditions')
    const schematic = document.querySelector('[data-testid="buck-schematic"]')
    const navRect = nav.getBoundingClientRect()
    const scrollRect = scroll.getBoundingClientRect()
    return {
      railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
      navMode: nav.getAttribute('data-nav-mode'),
      navWidth: Math.round(navRect.width),
      navRight: navRect.right,
      scrollLeft: scrollRect.left,
      hasDrawerTrigger: Boolean(drawerTrigger),
      groupCount: labels.length,
      btnTexts: btns.map((el) => el.textContent.trim()),
      btnOverflow: btns.some((el) => {
        const span = el.querySelector('.calc-nav-btn-label') || el
        return span.scrollWidth > span.clientWidth + 1 || el.getBoundingClientRect().height > 36
      }),
      conditionsOverflow: conditions.scrollWidth > conditions.clientWidth + 1,
      schematicOverflow: schematic.scrollWidth > schematic.clientWidth + 1,
      conditionsExceedsCanvas: conditions.getBoundingClientRect().right > scrollRect.right + 1
    }
  })
  assert.equal(desktopCalcMetrics.railWidth, 64, '1280×720 下外层侧栏应为 64px 图标轨')
  assert.equal(desktopCalcMetrics.navMode, 'sidebar')
  assert.ok(
    desktopCalcMetrics.navWidth >= 188 && desktopCalcMetrics.navWidth <= 200,
    `左侧固定目录宽度应在 188-200px 范围内，实际=${desktopCalcMetrics.navWidth}`
  )
  assert.ok(
    desktopCalcMetrics.scrollLeft >= desktopCalcMetrics.navRight - 1,
    '右侧正文滚动区应紧邻左侧固定目录右缘，不重叠穿帮'
  )
  assert.equal(desktopCalcMetrics.hasDrawerTrigger, false, '1280×720 桌面窗不应显示半屏内联目录按钮')
  assert.equal(desktopCalcMetrics.groupCount, 3)
  assert.deepEqual(desktopCalcMetrics.btnTexts, [
    'Buck 计算器',
    'Boost 计算器',
    'LDO 功耗与热耗散',
    'LC 滤波器',
    'Class-D 音频 LC',
    'RC 吸收电路',
    '分压/限流/采样电阻'
  ])
  assert.equal(desktopCalcMetrics.btnOverflow, false, '7 项完整中文名称应单行展示不折行不截断')
  assert.equal(desktopCalcMetrics.conditionsOverflow, false, '1280×720 下 Buck 五列输入不得横向溢出')
  assert.equal(desktopCalcMetrics.schematicOverflow, false, '1280×720 下 Buck 原理图不得横向溢出')
  assert.equal(desktopCalcMetrics.conditionsExceedsCanvas, false, '1280×720 下 Buck 输入卡不得超出滚动容器右缘')

  // LDO 长页在 1280×720 下滚到底部时左侧目录保持固定，且可 1 步直切电阻网络
  await page.getByTestId('calc-nav-ldo-calculator').click()
  await page.getByRole('heading', { name: 'LDO 功耗与热耗散计算', exact: true }).waitFor()
  const ldoScrollCheck = await page.evaluate(() => {
    const nav = document.querySelector('[data-testid="calculator-canvas-nav"]')
    const wrap = document.querySelector('.tool-content-scroll > .el-scrollbar__wrap')
    const scroll = document.querySelector('.tool-content-scroll')
    const beforeRect = nav.getBoundingClientRect()
    wrap.scrollTop = wrap.scrollHeight
    const afterRect = nav.getBoundingClientRect()
    const scrollRect = scroll.getBoundingClientRect()
    return {
      scrolled: wrap.scrollTop,
      beforeTop: beforeRect.top,
      afterTop: afterRect.top,
      beforeLeft: beforeRect.left,
      afterLeft: afterRect.left,
      navRight: afterRect.right,
      scrollLeft: scrollRect.left
    }
  })
  assert.ok(ldoScrollCheck.scrolled > 0, 'LDO 页面在 1280×720 下应可向下滚动')
  assert.ok(Math.abs(ldoScrollCheck.afterTop - ldoScrollCheck.beforeTop) <= 1, 'LDO 滚到底部后左侧目录垂直位置必须保持固定')
  assert.ok(Math.abs(ldoScrollCheck.afterLeft - ldoScrollCheck.beforeLeft) <= 1, 'LDO 滚到底部后左侧目录水平位置必须保持固定')
  assert.ok(ldoScrollCheck.scrollLeft >= ldoScrollCheck.navRight - 1, '滚动后正文容器不得越过左侧目录分隔线')

  // 滚到底部直接 1 步点击左侧目录切换至电阻网络，校验统一页头预设菜单、高阻 µA/µW 展示、降额说明、完整复制及三阶明度双主题对比度
  // 同时验证同会话草稿保留：前面 Buck 改过 Vin=18、LDO 改过 Vfb=1.25，切回两页内存草稿互不丢失
  await page.getByTestId('calc-nav-ldo-calculator').click()
  await page.getByRole('heading', { name: 'LDO 功耗与热耗散计算', exact: true }).waitFor()
  assert.equal(await page.locator('input[data-field="vfb"]').inputValue(), '1.25', '同会话草稿保留：切回 LDO 应保留会话内存草稿')
  assert.equal(await page.getByTestId('calc-preset-menu-trigger').count(), 1)
  assert.equal(await page.locator('details .preset-actions').count(), 0)

  await page.getByTestId('calc-nav-buck-calculator').click()
  await page.getByRole('heading', { name: 'Buck 降压转换器计算', exact: true }).waitFor()
  assert.equal(await page.locator('input[data-field="vin"]').inputValue(), '18', '同会话草稿保留：切回 Buck 应保留会话内存草稿')

  // Class-D / LC / RC 均具备统一页头预设菜单且无输入卡重复预设按钮
  for (const navId of ['calc-nav-class-d-lc-filter', 'calc-nav-lc-filter-calculator', 'calc-nav-rc-snubber-calculator']) {
    await page.getByTestId(navId).click()
    await page.getByTestId('calc-preset-menu-trigger').waitFor()
    assert.equal(await page.locator('.calc-input-panel .calc-actions-left').count(), 0)
  }

  await page.getByTestId('calc-nav-resistor-network-calculator').click()
  await page.getByRole('heading', { name: '分压 / 限流 / 采样电阻计算', exact: true }).waitFor()
  assert.equal(await page.locator('.rn-page').getByText('电阻功耗与耐压参考').count(), 0)
  assert.equal(await page.locator('.rn-page').getByText('摘要已省略').count(), 0)
  assert.equal(await page.locator('.result-group-head [data-testid="rn-copy-summary"]').count(), 1)
  assert.equal(await page.getByTestId('rn-preset-bar').count(), 0, '电阻网络页底独立预设卡片应已移除')
  assert.equal(await page.getByTestId('calc-preset-menu-trigger').count(), 1)
  assert.match(await page.getByTestId('rn-derating-hint').innerText(), /仅影响/)

  // 电阻网络高阻值 R2=100kΩ（及 1MΩ）展示 µA / µW 且去选型可用
  const rnR2 = page.locator('input[data-field="r2"]')
  await rnR2.fill('100')
  assert.equal(await page.getByTestId('calculator-validity-error').count(), 0)
  assert.match(await page.locator('.rn-page').innerText(), /33\.24 µA/)
  assert.match(await page.locator('.rn-page').innerText(), /398\.89 µW/)
  assert.equal(await page.getByTestId('rn-link-r1').isDisabled(), false)
  await page.locator('select[aria-label="R2 单位"]').selectOption('1000000')
  await rnR2.fill('1')
  assert.equal(await page.getByTestId('calculator-validity-error').count(), 0)
  assert.match(await page.locator('.rn-page').innerText(), /3\.32 µA/)
  assert.match(await page.locator('.rn-page').innerText(), /39\.89 µW/)
  await clickPreset('reset')

  await page.evaluate(() => {
    window.__rnCopied = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__rnCopied.push(text) } }
    })
  })
  await page.getByTestId('rn-copy-summary').click()
  const rnCopied = await page.evaluate(() => window.__rnCopied[0] || '')
  assert.match(rnCopied, /电阻功耗与耐压参考/)
  assert.match(rnCopied, /上端电阻 R1/)
  assert.match(rnCopied, /跨压/)

  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
    const styles = await page.evaluate(() => {
      const outer = document.querySelector('.ws-sidebar')
      const nav = document.querySelector('[data-testid="calculator-canvas-nav"]')
      const scroll = document.querySelector('.tool-content-scroll')
      const label = document.querySelector('.calc-nav-group-label')
      const activeBtn = document.querySelector('[data-testid="calc-nav-resistor-network-calculator"]')
      const inactiveBtn = document.querySelector('[data-testid="calc-nav-buck-calculator"]')
      return {
        outerBg: getComputedStyle(outer).backgroundColor,
        navBg: getComputedStyle(nav).backgroundColor,
        scrollBg: getComputedStyle(scroll).backgroundColor,
        navBorderRight: getComputedStyle(nav).borderRightWidth,
        labelBg: getComputedStyle(label).backgroundColor,
        labelCursor: getComputedStyle(label).cursor,
        labelPointerEvents: getComputedStyle(label).pointerEvents,
        activeBg: getComputedStyle(activeBtn).backgroundColor,
        activeColor: getComputedStyle(activeBtn).color,
        activeBeforeContent: getComputedStyle(activeBtn, '::before').content,
        inactiveBg: getComputedStyle(inactiveBtn).backgroundColor,
        inactiveCursor: getComputedStyle(inactiveBtn).cursor
      }
    })
    assert.equal(styles.navBorderRight, '1px')
    assert.notEqual(styles.navBg, styles.outerBg, '左侧次级目录底色应与外层主侧栏形成明度区分')
    assert.notEqual(styles.navBg, styles.scrollBg, '左侧次级目录底色应与右侧正文画布形成明度区分')
    assert.equal(styles.labelBg, 'rgba(0, 0, 0, 0)')
    assert.equal(styles.labelCursor, 'default')
    assert.equal(styles.labelPointerEvents, 'none')
    assert.notEqual(styles.activeBg, styles.navBg, '激活项应采用品牌浅蓝高亮态与目录底色明确区分')
    assert.notEqual(styles.activeColor, styles.activeBg)
    assert.equal(styles.activeBeforeContent, 'none', '激活项应移除与外层侧栏重复的左侧硬蓝竖线')
    assert.equal(styles.inactiveBg, 'rgba(0, 0, 0, 0)')
    assert.equal(styles.inactiveCursor, 'pointer')
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  // 960×680 半屏窗（≤1080px）进入 Buck：固定目录收起为页头内联目录按钮与覆盖抽屉
  await page.getByTestId('calc-nav-buck-calculator').click()
  await page.getByTestId('buck-schematic').waitFor()
  await page.setViewportSize({ width: 960, height: 680 })
  await page.getByTestId('calc-nav-drawer-trigger').waitFor()
  assert.equal(await page.getByTestId('calculator-canvas-nav').count(), 0, '960×680 半屏下左侧固定目录应自动收起')

  const drawerTrigger = page.getByTestId('calc-nav-drawer-trigger')
  const drawer = page.locator('[data-testid="calculator-canvas-nav"][data-nav-mode="drawer"]')
  const inlineTriggerLayout = await page.evaluate(() => {
    const trigger = document.querySelector('[data-testid="calc-nav-drawer-trigger"]')
    const heading = document.querySelector('.calculator-page h2')
    const tRect = trigger.getBoundingClientRect()
    const hRect = heading.getBoundingClientRect()
    return {
      triggerRight: tRect.right,
      headingLeft: hRect.left,
      verticalCenterDelta: Math.abs((tRect.top + tRect.bottom) / 2 - (hRect.top + hRect.bottom) / 2)
    }
  })
  assert.ok(inlineTriggerLayout.triggerRight <= inlineTriggerLayout.headingLeft + 1, '内联目录按钮应位于页头主标题左侧且无悬浮遮挡')
  assert.ok(inlineTriggerLayout.verticalCenterDelta <= 4, '内联目录按钮应与主标题垂直对齐')

  // 点击展开抽屉 -> 亮/暗双主题对比度 -> Esc 关闭 -> 再次打开点遮罩关闭 -> 再次打开切至 Boost 自动关闭
  await page.getByTestId('calc-nav-drawer-trigger').click()
  await drawer.waitFor()
  assert.ok(await drawer.locator('[aria-current="page"]:focus').count(), '目录打开后应聚焦当前工具')
  await page.getByTestId('calc-nav-drawer-close').focus()
  await page.keyboard.press('Shift+Tab')
  assert.equal(await drawer.getByRole('button').last().evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Tab')
  assert.equal(await page.getByTestId('calc-nav-drawer-close').evaluate(el => el === document.activeElement), true)
  await page.getByTestId('calc-nav-drawer-scrim').waitFor()
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
    const drawerStyles = await page.evaluate(() => {
      const drawer = document.querySelector('[data-testid="calculator-canvas-nav"][data-nav-mode="drawer"]')
      const scrim = document.querySelector('[data-testid="calc-nav-drawer-scrim"]')
      return {
        drawerBg: getComputedStyle(drawer).backgroundColor,
        scrimBg: getComputedStyle(scrim).backgroundColor
      }
    })
    assert.notEqual(drawerStyles.drawerBg, 'rgba(0, 0, 0, 0)')
    assert.notEqual(drawerStyles.scrimBg, 'rgba(0, 0, 0, 0)')
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  await page.keyboard.press('Escape')
  await page.getByTestId('calculator-canvas-nav').waitFor({ state: 'hidden' })
  assert.equal(await drawerTrigger.evaluate(el => el === document.activeElement), true)

  await page.getByTestId('calc-nav-drawer-trigger').click()
  await page.getByTestId('calc-nav-drawer-scrim').waitFor()
  await page.getByTestId('calc-nav-drawer-scrim').click({ position: { x: 400, y: 200 } })
  await page.getByTestId('calculator-canvas-nav').waitFor({ state: 'hidden' })

  await page.getByTestId('calc-nav-drawer-trigger').click()
  await page.getByTestId('calc-nav-boost-calculator').click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/boost')
  await page.getByTestId('calculator-canvas-nav').waitFor({ state: 'hidden' })

  await drawerTrigger.click()
  await drawer.waitFor()
  await page.keyboard.press('Control+2')
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')
  await drawer.waitFor({ state: 'hidden' })
  await drawerTrigger.click()
  await drawer.waitFor()
  await page.keyboard.press('Control+k')
  const searchDialog = page.getByRole('dialog', { name: '工具搜索' })
  await searchDialog.waitFor()
  await drawer.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await searchDialog.waitFor({ state: 'hidden' })
  assert.equal(await drawer.count(), 0)

  // 半屏窗下 Ctrl+K 仍可瞬切 Buck/Boost 快速纹波，切至物料选型与设置无次级目录残留，返回精准恢复子模式
  await page.keyboard.press('Control+k')
  const toolSearch = page.getByRole('dialog', { name: '工具搜索' })
  await toolSearch.waitFor()
  await toolSearch.getByPlaceholder('搜索工具名称 / 描述（Ctrl+K 唤起）').fill('快速纹波')
  await toolSearch.getByText('Buck 快速纹波验算', { exact: true }).waitFor()
  await toolSearch.getByText('Boost 快速纹波验算', { exact: true }).waitFor()
  await toolSearch.getByText('Buck 快速纹波验算', { exact: true }).click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck' && location.search === '?mode=ripple')

  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
  assert.equal(await page.getByTestId('calculator-canvas-nav').count(), 0)
  assert.equal(await page.getByTestId('calc-nav-drawer-trigger').count(), 0)
  await page.locator('.ws-settings').click()
  await page.getByTestId('desktop-settings').waitFor()
  assert.equal(await page.getByTestId('calculator-canvas-nav').count(), 0)
  await page.getByRole('button', { name: '电路计算', exact: true }).click()
  await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck' && location.search === '?mode=ripple')
  await page.setViewportSize({ width: 1440, height: 1000 })
  // 模拟 catalog-profile-in-use 读取失败 -> 中文单条提示、不露原始英文码、离线规则可用
  await page.evaluate(async () => {
    const original = window.__TAURI_INTERNALS__.invoke
    window.__origCatalogInvoke = original
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'catalog_local_summary' || command === 'catalog_local_parts') {
        throw { code: 'catalog-profile-in-use', message: 'profile locked' }
      }
      return original(command, args)
    }
    await window.__wbGetCatalog().loadFacts(true).catch(() => {})
  })
  await page.getByRole('button', { name: '物料选型', exact: true }).click()
  await page.getByTestId('catalog-error').waitFor()
  const alertText = await page.getByTestId('catalog-error').innerText()
  assert.match(alertText, /另一个工作台实例占用/)
  assert.ok(!alertText.includes('catalog-profile-in-use'))
  assert.equal(
    await page.locator('[data-testid="catalog-health-warning"], [data-testid="catalog-error"]').count(),
    1
  )
  await page.evaluate(async () => {
    if (window.__origCatalogInvoke) {
      window.__TAURI_INTERNALS__.invoke = window.__origCatalogInvoke
      delete window.__origCatalogInvoke
    }
    await window.__wbGetCatalog().loadFacts(true).catch(() => {})
  })
  receipt.cases.push({ entry: 'c1-resistor-network-dedupe-copy-preset-and-catalog-friendly-error', ok: true })

  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke
    window.__desktopSerialProbe = { sent: [], saved: [], copied: [], closes: 0, failOpen: true }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__desktopSerialProbe.copied.push(text) } }
    })
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const probe = window.__desktopSerialProbe
      if (command === 'scan_serial_ports') return [{ port_name: 'COM81', port_type: 'Unknown' }]
      if (command === 'open_serial_port') {
        if (probe.failOpen) { probe.failOpen = false; throw 'serial-device-busy' }
        probe.sessionId = args.sessionId
        return '隔离回环桥接'
      }
      if (command === 'close_serial_port') {
        if (args.sessionId !== probe.sessionId) throw 'serial-not-open'
        probe.closes++; return 'closed'
      }
      if (command === 'read_serial_data') {
        if (args.sessionId !== probe.sessionId) throw 'serial-not-open'
        return { text: '', hex: '', overflow: 0 }
      }
      if (command === 'send_serial_data') {
        if (args.sessionId !== probe.sessionId) throw 'serial-not-open'
        probe.sent.push(args); return 'sent'
      }
      if (command === 'save_serial_log') { probe.saved.push(args.content); return null }
      return original(command, args)
    }
  })
  await page.getByRole('button', { name: '通讯调试', exact: true }).click()
  await page.locator('.config-form .el-select__wrapper').first().click()
  await page.getByRole('option', { name: 'COM81', exact: true }).click()
  const serialOpen = page.getByRole('button', { name: '打开串口', exact: true })
  await serialOpen.click()
  const busy = page.getByText('串口被占用，请关闭占用应用后重试', { exact: false })
  await busy.waitFor()
  assert.equal(await page.getByText('serial-device-busy', { exact: false }).count(), 0)
  await serialOpen.click()
  receipt.cases.push({ entry: 'serial-open-busy-localized-and-retry', ok: true })
  const close = page.getByRole('button', { name: '关闭串口', exact: true })
  await close.waitFor()
  const input = page.getByRole('textbox', { name: '发送内容', exact: true })
  const send = page.getByRole('button', { name: '发送', exact: true })
  const suffix = page.locator('.send-line-ending .el-select__wrapper')
  await suffix.click()
  await page.getByRole('option', { name: 'CRLF', exact: true }).click()
  await input.fill('AT')
  await send.click()
  await page.locator('.record').filter({ hasText: 'AT' }).waitFor()
  await suffix.click()
  await page.getByRole('option', { name: '无行尾符', exact: true }).click()
  await input.fill('PONG')
  await send.click()
  await page.locator('.record').filter({ hasText: 'PONG' }).waitFor()
  await page.locator('.send-history .el-select__wrapper').click()
  await page.getByRole('option', { name: 'CRLF · AT', exact: true }).click()
  assert.equal(await input.inputValue(), 'AT')
  assert.match(await page.locator('.send-line-ending').innerText(), /CRLF/)
  const serialProbe = await page.evaluate(() => window.__desktopSerialProbe)
  assert.match(serialProbe.sessionId, /^[a-f0-9-]{36}$/)
  assert.deepEqual(serialProbe.sent, [{ data: 'AT\r\n', sessionId: serialProbe.sessionId }, { data: 'PONG', sessionId: serialProbe.sessionId }])
  await page.getByRole('textbox', { name: '筛选收发记录', exact: true }).fill('pong')
  assert.equal(await page.locator('.record').count(), 1)
  await page.getByRole('button', { name: '复制此条记录', exact: true }).click()
  await page.getByRole('button', { name: '导出日志', exact: true }).click()
  const records = await page.evaluate(() => window.__desktopSerialProbe)
  assert.deepEqual(records.copied, ['PONG'])
  assert.match(records.saved[0], /TX AT\r\n/)
  assert.match(records.saved[0], /TX PONG/)
  await page.locator('.loop-row .el-switch').click()
  await page.locator('.loop-row').getByRole('button', { name: '循环发送', exact: true }).click()
  await close.click()
  const confirmation = page.getByRole('dialog', { name: '关闭确认', exact: true })
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__desktopSerialProbe.closes), 0)
  await close.click()
  await confirmation.getByRole('button', { name: '停止并关闭', exact: true }).click()
  await page.getByRole('button', { name: '打开串口', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.__desktopSerialProbe.closes), 1)
  receipt.cases.push({ entry: 'serial-line-endings-history-filter-copy-and-confirmed-close', ok: true })
  receipt.nativeBoundary = 'Actual browser UI and application code; serial, clipboard and native file IPC use an isolated bridge.'
}
