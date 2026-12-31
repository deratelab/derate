'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

module.exports = async function verifyMatchingPresentation(page, receipt, out) {
  fs.mkdirSync(out, { recursive: true })
  const smart = page.getByTestId('material-view-smart')
  const input = smart.getByRole('textbox').first()
  const state = () => smart.evaluate(root => ({
    parts: [...root.querySelectorAll('.pn-cell')].map(el => el.textContent.trim()),
    checked: [...root.querySelectorAll('.candidate-table tbody input:checked')].map(el => el.closest('tr')?.querySelector('.pn-cell')?.textContent.trim()),
    scroll: [...root.querySelectorAll('.el-scrollbar__wrap')].map(el => [el.scrollLeft, el.scrollTop]),
    draft: root.querySelector('textarea')?.value
  }))
  const compare = () => smart.evaluate(() => {
    const rgb = value => {
      const nums = value.match(/[\d.]+/g)?.map(Number)
      return nums?.length >= 3 ? [...nums.slice(0,3), nums[3] ?? 1] : null
    }
    const blend = (front, back) => front.slice(0,3).map((v,i) => v * front[3] + back[i] * (1-front[3])).concat(1)
    const luminance = rgb => rgb.slice(0,3).map(v => v/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)
    const visible = selector => [...document.querySelectorAll(selector)].filter(el=>el.getClientRects().length).slice(0,3)
    return ['.pn-cell','.candidate-source-note','.candidate-table button:disabled','button[data-testid=selection-drawer-toggle]:disabled','[data-testid=candidate-detail]',':focus-visible','.ws-sidebar button','.wb-popper','.el-select__popper'].flatMap(selector => visible(selector).map(el => {
      const style = getComputedStyle(el)
      const chain = []
      for(let a=el;a;a=a.parentElement) {
        const color=rgb(getComputedStyle(a).backgroundColor)
        if(color && color[3]) chain.push(color)
      }
      const bg=chain.reverse().reduce((under,over)=>blend(over,under),[255,255,255,1])
      const fg=blend(rgb(style.color),bg)
      const levels=[luminance(bg),luminance(fg)]; const indicator = style.outlineStyle !== 'none' ? rgb(style.outlineColor) : null; const indicatorLevels=indicator && [luminance(bg),luminance(blend(indicator,bg))]; const focusContrast=indicatorLevels && (Math.max(...indicatorLevels)+.05)/(Math.min(...indicatorLevels)+.05)
      return {selector,text:el.textContent.trim().slice(0,100),color:style.color,bg,contrast:(Math.max(...levels)+.05)/(Math.min(...levels)+.05),outline:style.outline,focusContrast,border:style.borderColor,accent:style.getPropertyValue('--tool-wb-accent').trim(),classes:el.className,focus:el.matches(':focus-visible'),hover:el.matches(':hover')}
    }))
  })
  await input.fill('10kΩ 0603 ±1%')
  await input.press('Control+Enter')
  await smart.locator('.pn-cell').first().waitFor({timeout:35000})
  const checkbox=smart.locator('.candidate-table tbody input[type=checkbox]').first()
  if(await checkbox.count()) await checkbox.evaluate(el=>{if(!el.checked) el.click()})
  assert.ok((await state()).checked.some(Boolean),'positive candidate selection must exist')
  const results=[]
  for(const width of [1280,760]) {
    await page.setViewportSize({width,height:850})
    await smart.evaluate(root=>{for(const el of root.querySelectorAll('.el-scrollbar__wrap')) if(el.scrollWidth>el.clientWidth) el.scrollLeft=24})
    for(const language of ['zh-CN','en-US']) {
      await page.evaluate(async language => (await import('/src/composables/useLocale.ts')).setLocale(language),language)
      for(const theme of ['light','dark']) {
        const before=await state()
        await page.evaluate(async theme => (await import('/src/composables/useDesktopTheme.ts')).setTheme(theme),theme)
        await page.waitForFunction(theme => document.documentElement.classList.contains('dark') === (theme==='dark'),theme)
        const after=await state()
        assert.deepEqual(after,before,'theme/language must not mutate candidate state')
        const fit = smart.getByTestId('candidate-spec-match-score').first()
        assert.equal((await fit.innerText()).trim(), '3/3')
        assert.ok((await fit.getAttribute('aria-label')).includes(language === 'zh-CN' ? '明确要求满足 3/3' : 'Explicit requirements met 3/3'))
        await smart.locator('.pn-cell').first().hover()
        await page.waitForTimeout(250)
        const hover=await compare()
        const button=smart.getByTestId('candidate-detail').first()
        await button.focus()
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
        const focused=await compare()
        const textBelowTarget=[...hover,...focused].filter(item=>item.text && item.contrast < 4.5);
        const screenshot=path.join(out,`${language}-${theme}-${width}.png`)
        await page.screenshot({path:screenshot})
        results.push({width,language,theme,hover,focused,textBelowTarget,screenshot:path.basename(screenshot),...after})
        fs.writeFileSync(path.join(out,'presentation.json'),JSON.stringify({results},null,2))
        await page.mouse.move(0, 0)
        await page.waitForFunction(() =>
          ![...document.querySelectorAll('.el-popper[role="tooltip"]')].some(el => el.getClientRects().length)
        )
      }
    }
  }
  const relations = await smart.locator('.candidate-relation').allTextContents()
  const detailTrigger = smart.getByTestId('candidate-detail').first()
  await detailTrigger.focus()
  const beforeDetail = await detailTrigger.evaluate(el => ({x:window.scrollX,y:window.scrollY,mpn:el.closest('tr')?.querySelector('.pn-cell')?.textContent}))
  await detailTrigger.click()
  const drawer = page.locator('.el-drawer[aria-label="Candidate details"]')
  await drawer.waitFor({state:'visible',timeout:5000})
  const details = drawer.getByTestId('candidate-relation-details')
  await details.waitFor({state:'visible',timeout:5000})
  const detailRelationsVisible = await details.isVisible()
  assert.ok(detailRelationsVisible, 'candidate relation details must be visible')
  await page.screenshot({path:path.join(out,'candidate-relations-details.png')})
  const close = drawer.locator('.el-drawer__close-btn')
  await close.waitFor({state:'visible',timeout:5000})
  await close.click({timeout:5000})
  await drawer.waitFor({state:'hidden',timeout:5000})
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'candidate-detail')
  assert.deepEqual(await detailTrigger.evaluate(el => ({x:window.scrollX,y:window.scrollY,mpn:el.closest('tr')?.querySelector('.pn-cell')?.textContent})),beforeDetail)
  await page.getByTestId('material-tab-bom').click({timeout:5000})
  const popups=[]
  for(const theme of ['light','dark']) {
    await page.evaluate(async theme => (await import('/src/composables/useDesktopTheme.ts')).setTheme(theme),theme)
    const combo=page.getByTestId('material-view-bom').locator('.el-select__wrapper').first()
    await combo.click({timeout:5000})
    const popup=page.locator('body .el-select__popper:visible').first()
    await popup.waitFor({timeout:5000})
    const colors=await compare()
    popups.push({theme,colors:colors.filter(x=>x.selector==='.el-select__popper'),outsideWorkbench:await popup.evaluate(el=>!el.closest('.part-selection'))})
    await page.screenshot({path:path.join(out,`body-popup-${theme}.png`)})
    await page.keyboard.press('Escape')
  }
  fs.writeFileSync(path.join(out,'presentation.json'),JSON.stringify({results,relations,detailRelationsVisible,popups},null,2))
  receipt.cases.push({entry:'matching-presentation-matrix',count:results.length,detailRelationsVisible})
}
