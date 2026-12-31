const assert = require('node:assert/strict')
const seed = require('../../src-tauri/resources/catalog/seed-source.json')
const localeMessages = { 'zh-CN': require('../../locales/zh-CN.json'), 'en-US': require('../../locales/en-US.json') }
const { test, receiptDirectory } = require('./fixtures')
const fs = require('node:fs')
const path = require('node:path')

test('material diagnostics: multilingual long MPN, zero DCR, package hints', async ({ page, baseURL: base, tauriMock }, testInfo) => {
    await page.setViewportSize({ width: 1080, height: 750 })
    page.setDefaultTimeout(90000)
    const errors=[]
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
    const original=seed.parts.find(row=>row.schemaKey==='inductor')
    assert.ok(original)
    const record={...original,mpn:'DERATE-SYNTHETIC-LONG-INDUCTOR-REFERENCE-5030-4U7-ZERO-DCR',specs:{...original.specs,dcrOhm:0}}
    await tauriMock(({record,packageId,version,document,generatedAt})=>{
      const {evidence,verification,...slim}=record
      const partKey=record.mfr+':'+record.mpn
      const part={partKey,packageId,version,archiveSha256:'d'.repeat(64),usage:'reference',origin:'embedded',record:slim}
      const summary={protocolVersion:'derate.catalog/1.0',generation:3,snapshotKey:'fixture-seed',projectionBytes:new TextEncoder().encode(JSON.stringify(part)).length,mounts:[{packageId,version,archiveSha256:part.archiveSha256,sourceId:packageId,usage:'reference',enabled:true,priority:0,generatedAt,partCount:1,origin:'embedded'}],history:[],counts:{draft:0,verified:1,tombstone:0}}
      window.__probe={calls:[],workerRuns:0,copied:[]}
      const NativeWorker=window.Worker
      window.Worker=class extends NativeWorker{
        postMessage(msg,...args){if(msg?.operation==='run')window.__probe.workerRuns++;return super.postMessage(msg,...args)}
      }
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>window.__probe.copied.push(value)}})
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
      return {transformCallback:()=>1,unregisterCallback(){},async invoke(cmd,args){
        if(cmd.startsWith('catalog_'))window.__probe.calls.push(cmd)
        if(cmd==='catalog_local_summary')return structuredClone(summary)
        if(cmd==='catalog_local_parts')return {generation:3,total:1,offset:0,projectionBytes:summary.projectionBytes,parts:[structuredClone(part)]}
        if(cmd==='catalog_local_hold')return 'synthetic-lease'
        if(cmd==='catalog_local_release')return null
        if(cmd==='catalog_local_part'){if(args.partKey!==partKey||args.expectedGeneration!==3)throw {code:'stale-generation'};return {...part,record:{...slim,evidence,verification},documents:[document]}}
        if(cmd==='plugin:app|version')return 'browser-fixture'
        return null
      }}
    },{record,packageId:seed.packageId,version:seed.version,document:seed.documents[0],generatedAt:seed.generatedAt})
    await page.goto(base+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=smart'),{waitUntil:'commit'})
    await page.waitForFunction(()=>window.__wbReady===true, { timeout: 90000 }).catch(async err=>{console.error((await page.locator('body').innerText()).slice(0,1200));throw err})
    const smart=page.getByTestId('material-view-smart')
    await smart.getByTestId('smart-intent-fuzzy').click()
    const fuzzyRunId=async category=>page.evaluate(async value=>{
      const {getMaterialService}=await import('/src/features/materials/application-service.ts')
      const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
      return materialSessionView(getMaterialService().workspace).categoryRuns[value].fuzzy?.view.id??null
    },category)
    const waitForFuzzyRun=async (category,text,previousRunId,entry)=>{
      try{
        await page.waitForFunction(async ({category,text,previousRunId})=>{
          const {getMaterialService}=await import('/src/features/materials/application-service.ts')
          const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
          const view=materialSessionView(getMaterialService().workspace)
          const run=view.categoryRuns[category].fuzzy
          return view.activeActions.value===0 && view.smartMode.fuzzyCategory===category &&
            view.categorySubmitted[category].fuzzy===text && Boolean(run) && run.view.id!==previousRunId
        },{category,text,previousRunId},{timeout:90000})
      }catch(error){
        const state=await page.evaluate(async({category})=>{
          const {getMaterialService}=await import('/src/features/materials/application-service.ts')
          const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
          const view=materialSessionView(getMaterialService().workspace)
          return {
            activeActions:view.activeActions.value,
            fuzzyCategory:view.smartMode.fuzzyCategory,
            submitted:view.categorySubmitted[category]?.fuzzy??null,
            runId:view.categoryRuns[category].fuzzy?.view.id??null,
            error:view.categoryErrors[category]?.fuzzy??''
          }
        },{category}).catch(reason=>({readError:String(reason)}))
        throw new Error(entry+' '+category+' run did not publish: '+JSON.stringify({text,previousRunId,state}),{cause:error})
      }
    }
    const waitForExactText=async (locator,expected,label)=>{
      try{
        await locator.filter({hasText:new RegExp('^'+expected.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$')}).waitFor({timeout:90000})
      }catch(error){
        const actual=await locator.innerText().catch(()=>'<unavailable>')
        throw new Error(label+': expected '+JSON.stringify(expected)+', actual '+JSON.stringify(actual),{cause:error})
      }
      assert.equal(await locator.innerText(),expected,label)
    }
    const results=[]
    for(const width of [1080,760]){
      await page.setViewportSize({width,height:750})
      for(const language of ['zh-CN','en-US']){
        const messages=localeMessages[language].materials
        await page.evaluate(async value=>(await import('/src/composables/useLocale.ts')).setLocale(value),language)
        for(const theme of ['light','dark']){
          await page.evaluate(async value=>(await import('/src/composables/useDesktopTheme.ts')).setTheme(value),theme)
          await page.waitForFunction(value=>document.documentElement.classList.contains('dark')===(value==='dark'),theme)
          const entry='material-diagnostics-'+width+'-'+language+'-'+theme
          const before=await page.evaluate(()=>({workerRuns:window.__probe.workerRuns,copied:window.__probe.copied.length,details:window.__probe.calls.filter(c=>c==='catalog_local_part').length}))
          const previousInductorRun=await fuzzyRunId('inductor')
          await smart.getByTestId('smart-fuzzy-cat-inductor').click()
          const input=smart.getByRole('textbox').first()
          await input.fill('4.7uH 5030')
          await input.press('Control+Enter')
          await waitForFuzzyRun('inductor','4.7uH 5030',previousInductorRun,entry)
          const example=smart.getByTestId('candidate-group-example')
          await example.waitFor()
          try{
            await smart.locator('[data-testid="candidate-group-example"][aria-expanded="false"]').waitFor({timeout:90000})
          }catch(error){
            throw new Error(entry+' example group did not reset: '+JSON.stringify({expanded:await example.getAttribute('aria-expanded').catch(()=>null)}),{cause:error})
          }
          assert.equal(await example.getAttribute('aria-expanded'),'false')
          await example.click()
          const row=smart.locator('tbody tr').filter({hasText:record.mpn}).first()
          await row.waitFor()
          const cell=row.getByTestId('pn-cell-'+record.mpn)
          assert.equal(await cell.innerText(),record.mpn)
          const wrap=await cell.evaluate(el=>({whiteSpace:getComputedStyle(el).whiteSpace,overflowWrap:getComputedStyle(el).overflowWrap,clientWidth:el.clientWidth,scrollWidth:el.scrollWidth}))
          assert.equal(wrap.whiteSpace,'normal')
          assert.ok(wrap.clientWidth>=wrap.scrollWidth-1,'long MPN must not overflow cell')
          const badge = await row.locator('.wb-trust-badge').first().evaluate(el=>({
            width:el.clientWidth, contentWidth:el.scrollWidth, height:el.clientHeight, contentHeight:el.scrollHeight
          }))
          assert.ok(badge.contentWidth<=badge.width+1 && badge.contentHeight<=badge.height+1,'source badge must not clip')
          await row.getByTestId('pn-copy-'+record.mpn).click()
          assert.equal(await page.evaluate(()=>window.__probe.copied.at(-1)),record.mpn)
          const warning=row.getByTestId('candidate-dcr-warning')
          await warning.waitFor()
          assert.equal(await warning.innerText(),messages['dcr-zero-warning'])
          await row.getByTestId('candidate-detail').click()
          const detailWarning=page.getByTestId('candidate-detail-dcr-warning')
          await detailWarning.waitFor()
          assert.equal(await detailWarning.innerText(),messages['dcr-zero-warning'])
          await page.keyboard.press('Escape')
          await detailWarning.waitFor({state:'hidden'})
          const selectionCheck = width===760 && language==='en-US' && theme==='dark'
          if(selectionCheck){
            await row.locator('label.el-checkbox').click()
            await smart.getByRole('button',{name:messages['add-to-selection-results'],exact:true}).click()
            await page.getByTestId('selection-drawer-toggle').click()
            const selected=page.getByTestId('selection-result-table')
            const selectedRow=selected.locator('tbody tr').filter({hasText:record.mpn}).first()
            await selectedRow.waitFor()
            const pn=selectedRow.locator('.pn-copy .cell-text')
            assert.equal(await pn.innerText(),record.mpn)
            const geometry=await selectedRow.evaluate(el=>{
              const part=el.querySelector('.pn-copy'), badge=el.querySelector('.selection-trust'), text=part.querySelector('.cell-text')
              return {partBottom:part.getBoundingClientRect().bottom,badgeTop:badge.getBoundingClientRect().top,textWidth:text.clientWidth,textScroll:text.scrollWidth,badgeWidth:badge.clientWidth,badgeScroll:badge.scrollWidth}
            })
            assert.ok(geometry.badgeTop>=geometry.partBottom,'trust badge must not crowd the MPN copy row')
            assert.ok(geometry.textWidth>=geometry.textScroll-1 && geometry.badgeWidth>=geometry.badgeScroll-1)
            await selectedRow.locator('.pn-copy .pn-copy-btn').click()
            assert.equal(await page.evaluate(()=>window.__probe.copied.at(-1)),record.mpn)
            await page.keyboard.press('Escape')
            await selected.waitFor({state:'hidden'})
          }
          const previousMlccRun=await fuzzyRunId('mlcc')
          await smart.getByTestId('smart-fuzzy-cat-mlcc').click()
          const cap=smart.getByRole('textbox').first()
          await cap.fill('987.654nF')
          await cap.press('Control+Enter')
          await waitForFuzzyRun('mlcc','987.654nF',previousMlccRun,entry)
          const hint=smart.getByTestId('mlcc-package-suggestion')
          await hint.waitFor()
          await waitForExactText(hint,messages['mlcc-package-suggestion'],entry+' MLCC package suggestion')
          assert.equal(await hint.innerText(),messages['mlcc-package-suggestion'])
          assert.match(await hint.innerText(),/0201.*0402.*0603.*0805/)
          assert.equal(await cap.inputValue(),'987.654nF')
          const observed=await page.evaluate(()=>window.__probe)
          assert.ok(observed.workerRuns>=before.workerRuns+2)
          assert.equal(observed.copied.length,before.copied+(selectionCheck?2:1))
          assert.ok(observed.calls.includes('catalog_local_part'))
          assert.deepEqual(errors,[])
          const result={entry,width,language,theme,wrap,badge,selectionCheck,workerRuns:observed.workerRuns-before.workerRuns,localDetailCalls:observed.calls.filter(c=>c==='catalog_local_part').length-before.details,warning:messages['dcr-zero-warning'],hint:messages['mlcc-package-suggestion']}
          results.push(result)
          console.log('PASS '+JSON.stringify(result))
        }
      }
    }
    fs.writeFileSync(path.join(receiptDirectory(testInfo), 'browser-material-diagnostics-receipt.json'), JSON.stringify({ verdict: 'PASS', cases: results }, null, 2))
    console.log('PASS',results.length,'real Chromium/Worker synthetic Catalog cases: long MPN exact copy/wrap, zero-DCR localized list/detail, capacitance-only exact localized package hint and unchanged input')
})
