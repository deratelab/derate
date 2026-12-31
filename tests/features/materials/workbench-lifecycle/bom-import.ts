import { it, expect, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { setLocale } from '@/composables/useLocale'
import {
  hasSafeErrorDiagnostic,
  materialErrorMessage
} from '@/views/tools/part-number/materialFeedback'
import { getMaterialService } from '@/features/materials/application-service'
import { exportTable, parseImport, type ImportedSheet } from '@/features/materials/files/parser'
import { materialSessionView } from '@/views/tools/part-number/sessionView'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'
import { mocks, completedView, mountPage, deferred } from './workbench'
import { importHistoryForOutput, openOutput } from './output-drawer'
import { catalogFactFixture } from '../../catalog/record-fixture'

export function bomImportCases(): void {
  it('keeps BOM table inputs stable across row updates and prunes only deleted rows', async () => {
    await mountPage()
    const { application, workspace } = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('MPN\nABC\nDEF'), 'csv')
    const ids = await application.importSheet(
      {
        id: 'parts',
        name: 'parts.csv',
        sha256: 'd'.repeat(64),
        format: 'csv',
        evidence: {}
      },
      sheet
    )
    expect(ids).toHaveLength(2)
    const view = materialSessionView(workspace)
    view.bomDraft.selected = [...ids]
    view.bomDraft.text = "unchanged source draft"
    view.bomDraft.typeMode = "resistor"
    const selected = view.bomDraft.selected
    const draft = view.bomDraft
    await workspace.update((doc) => ({ ...doc, rows: doc.rows.map((row) => ({ ...row })) }))
    expect(view.bomDraft.selected).toBe(selected)
    expect(view.bomDraft).toBe(draft)
    expect(view.bomDraft.text).toBe("unchanged source draft")
    await workspace.update((doc) => ({ ...doc, rows: doc.rows.slice(1) }))
    expect(view.bomDraft.selected).toEqual([ids[1]])
    expect(view.bomDraft.typeMode).toBe("resistor")
  })

  it('keeps EDA exclusions in the source but does not send them to the matcher or auto-select disputed rows', async () => {
    const page = await mountPage()
    const { application, workspace } = getMaterialService()
    const sheet = await parseImport(
      new TextEncoder().encode(
        'Designator,Value,Footprint,MPN,Qty,DNP\nR1,0Ω,R_0603_1608Metric,,1,yes\nR2,2kΩ,R_0603_1608Metric,ABC,1,no'
      ),
      'csv'
    )
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id
    }))
    const ids = await application.importSheet(
      {
        id: 'synthetic-eda',
        name: 'board.csv',
        sha256: 'd'.repeat(64),
        format: 'csv',
        evidence: {}
      },
      sheet,
      'resistor',
      {},
      'kicad'
    )
    await expect(application.runBomBatch('', null, ids)).rejects.toThrow(
      'batch-import-input-unsupported'
    )
    const result = await application.runBomBatch('', null, ids.slice(1))
    expect(ids).toEqual(['synthetic-eda:2', 'synthetic-eda:3'])
    expect(result.summary.total).toBe(1)
    expect(mocks.computation.run).toHaveBeenCalledTimes(1)
    expect(workspace.current.rows[0].source).toMatchObject({
      rowNumber: 2,
      eda: { excluded: true }
    })
    expect((await application.autoApply(ids[1], 'bom-default')).outcome).toBe('blocked')
    expect(workspace.current.rows.every((row) => row.selection === null)).toBe(true)
    expect(page.exists()).toBe(true)
  })

  it('retains ordinary DNP, conflicting placement and unknown footprint provenance and blocks manual application', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const { application, workspace } = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('Reference,Value,Footprint,Fitted,DNP,Notes,Remark\nR1,10k,0603,DNP,yes,first,second\nR2,1k,UNKNOWN,yes,yes,n1,n2\nR3,2k,0603,yes,no,a,b'), 'csv')
    const ids = await application.importSheet({id:'place-generic',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    const rows = ids.map(id => workspace.row(id)!)
    expect(rows[0].source).toMatchObject({eda:{excluded:true,allowAutomatic:false}})
    expect(rows[0].source.input).toBeUndefined()
    expect(rows[1].source).toMatchObject({eda:{excluded:false,allowAutomatic:false,issues:['footprint-unresolved','placement-state-ambiguous']}})
    expect(rows[1].source.cells).toEqual(sheet.rows[1].cells)
    await expect(application.verifyAndApplySelection(ids[1],'TEST-PART','fixture')).rejects.toThrow('placement-state-ambiguous')
    expect(rows[1].selection).toBeNull()
    await flushPromises()
    expect((bom.props('rows') as {placementBlocked?: boolean}[]).map(row => row.placementBlocked)).toEqual([true,true,false])
    const targetControls = bom.findAll('.bom-target-select-wrap .el-select__wrapper')
    expect(targetControls).toHaveLength(3)
    expect(targetControls[0].classes()).toContain('is-disabled')
    expect(targetControls[1].classes()).toContain('is-disabled')
    expect(targetControls[2].classes()).not.toContain('is-disabled')
    expect(rows[2].source.input).toMatchObject({input:{fields:expect.arrayContaining([{name:'remark',value:'a'},{name:'remark',value:'b'}])}})
  })

  it('projects effective designators and placement, guides unmatched rows, and rechecks exact selected IDs before application', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const {application} = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('Reference,Value,Fitted,DNP\nR1,10k,DNP,yes\nR2,1k,yes,yes\nR3,2k,yes,no\nR4,3k,yes,no'), 'csv')
    const ids = await application.importSheet({id:'row-projection',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    await flushPromises()
    expect(bom.props('rows')).toEqual(expect.arrayContaining([
      expect.objectContaining({id:ids[0],designator:'R1',excluded:true,canRun:false,hasRun:false}),
      expect.objectContaining({id:ids[1],designator:'R2',excluded:false,placementBlocked:true,abnormal:true}),
      expect.objectContaining({id:ids[2],designator:'R3',excluded:false,hasRun:false})
    ]))
    const auto = vi.spyOn(application,'autoApply')
    bom.vm.$emit('open-candidates',ids[2]); await flushPromises()
    expect(bom.text()).toContain('请先执行批量匹配')
    expect(bom.text()).not.toContain('row-pool-not-loaded')
    bom.vm.$emit('auto-row',ids[2]); await flushPromises()
    expect(auto).not.toHaveBeenCalled()
    expect(bom.text()).toContain('请先执行批量匹配')
    bom.vm.$emit('run-row',ids[1]); await flushPromises()
    expect(mocks.computation.run).not.toHaveBeenCalled()
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id}))
    await application.runRow(ids[3]); await flushPromises()
    expect((bom.props('rows') as {id:string;hasRun:boolean}[]).find(r=>r.id===ids[3])?.hasRun).toBe(true)
    const applied = vi.spyOn(application,'applyBomRows')
    bom.vm.$emit('auto-selected',[ids[0],ids[1],ids[2],ids[3],ids[3]])
    await vi.waitFor(()=>expect(applied).toHaveBeenCalledWith([ids[3]]))
    await flushPromises()
    expect(bom.text()).toContain('已跳过 1 行尚未匹配的目标')
    applied.mockRestore(); auto.mockRestore()
  })

  it('clears exactly one active target with preserved source/history and checked IDs; rejected clear remains retryable',async()=>{
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const {application,workspace}=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value\nR1,10k\nR2,1k'),'csv')
    const ids=await application.importSheet({id:'row-clear',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    const {fact}=catalogFactFixture('resistor',0,{overrides:{mpn:'TARGET-001'}})
    const selection = {
      userSelection:'selected' as const,trust:'unverified' as const,manual:true,reason:'synthetic',
      fact, comparison:{hardMatched:true,capabilityReasons:[],specMatch:null}
    }
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id}))
    for (const id of ids) {
      const run=await application.runRow(id)
      await workspace.applyVerified({rowId:id,automatic:false,factIdentity:fact.identity,runId:run.id},selection)
    }
    const before=workspace.row(ids[0])!
    const second=workspace.row(ids[1])!
    const view=materialSessionView(workspace); view.bomDraft.selected=[...ids]
    await flushPromises()
    const clear=()=>bom.get('[data-testid="bom-clear-target-'+ids[0]+'"]')
    const remove=vi.spyOn(application,'removeSelection').mockRejectedValueOnce(new Error('workspace-selection-superseded'))
    await clear().trigger('click'); await flushPromises()
    expect(workspace.row(ids[0])?.selection).toEqual(before.selection)
    expect(bom.text()).toContain('目标已更新，请核对当前目标后重试清除')
    expect(bom.text()).not.toContain('workspace-selection-superseded')
    expect(view.bomDraft.selected).toEqual(ids)
    await clear().trigger('click')
    await vi.waitFor(()=>expect(workspace.row(ids[0])?.selection).toBeNull())
    expect(workspace.row(ids[0])?.source).toEqual(before.source)
    expect(workspace.row(ids[0])?.selectionHistory).toEqual([before.selection])
    expect(workspace.row(ids[1])).toEqual(second)
    expect(view.bomDraft.selected).toEqual(ids)
    expect(remove.mock.calls).toEqual([[ids[0]],[ids[0]]])
    remove.mockRestore()
  })

  it('does not reopen a candidate dialog from a held old run after the session is cleared', async () => {
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const {application}=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value\nR1,10k'),'csv')
    const [id]=await application.importSheet({id:'row-late',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,totalCount:1,availableCount:1,evaluatedCount:1}))
    await application.runRow(id); await flushPromises()
    const held=deferred<string|undefined>()
    const lookup=vi.spyOn(application,'defaultIdentity').mockImplementationOnce(()=>held.promise)
    bom.vm.$emit('open-candidates',id)
    await vi.waitFor(()=>expect(lookup).toHaveBeenCalledWith(id))
    await application.clear()
    held.resolve(undefined)
    await flushPromises()
    expect(bom.props('candidateRun')).toBeNull()
    expect(bom.props('candidateRowId')).toBe('')
    lookup.mockRestore()
  })

  it('projects only current resolved identity issues out of visible review and actual exported CSV', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const {application, workspace, files} = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('MPN,Value,Footprint\nM123,10k,R_0603_1005Metric\nM456,1k,0603'), 'csv')
    const ids = await application.importSheet({id:'review-issues',name:'fixture.csv',sha256:'e'.repeat(64),format:'csv',evidence:{}},sheet,'resistor',{},'kicad')
    const issues = () => (bom.props('rows') as {id:string;pendingReason?:string}[]).map(row => row.pendingReason)
    await flushPromises()
    expect(issues()[0]).toContain('封装')
    expect(issues()[1]).toContain('料号')
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,inputEvidence:{automaticSourceIdentity:'synthetic:catalog:identity'}}))
    await application.runRow(ids[0]); await application.runRow(ids[1]); await flushPromises()
    expect(issues()[0]).toContain('封装')
    expect(issues()[1]).not.toContain('料号')
    expect(workspace.row(ids[0])?.source.eda).toMatchObject({issues:['footprint-unresolved','manufacturer-value-review-required']})
    // jsdom has no real Worker; retain production CSV codec and only replace the Worker transport.
    const codec = vi.spyOn(files, 'export').mockImplementation((header, rows, format) => exportTable(header, rows, format))
    bom.vm.$emit('export-eda-review')
    await vi.waitFor(()=>expect(mocks.save.mock.lastCall?.[0]).toBe('derate-bom-review.csv'))
    codec.mockRestore()
    const exported = await parseImport(mocks.save.mock.lastCall![1], 'csv')
    const cell = (row:number,name:string)=>exported.rows[row].cells.find(item=>item.name===name)?.display
    expect(cell(0,'Review Reasons')).toBe('footprint-unresolved')
    expect(cell(1,'Review Reasons')).toBe('')
    expect(JSON.parse(cell(0,'Source Cells')!)).toEqual(sheet.rows[0].cells)
  })

  it('keeps verified prior targets pending and abnormal when a replacement is failed, unprocessed or cancelled', async () => {
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const {application,workspace}=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value,Footprint\nR1,10k,0603'),'csv')
    const [id]=await application.importSheet({id:'prior-target',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,availableCount:1,totalCount:1}))
    await application.runRow(id)
    const fact=catalogFactFixture('resistor').fact
    const selection={userSelection:'selected' as const,trust:'catalog-verified' as const,manual:false,fact,reason:'synthetic verified prior',comparison:{hardMatched:true,capabilityReasons:[],specMatch:null}}
    await workspace.applyVerified({rowId:id,automatic:true,factIdentity:fact.identity,runId:workspace.row(id)!.lastRun!.id},selection)
    await flushPromises()
    const visible=()=> (bom.props('rows') as {id:string;pending:boolean;abnormal:boolean;trustTone:string;status:string;hasRun:boolean;candidateCount:number;matchedPartNumber:string}[]).find(row=>row.id===id)!
    expect(visible()).toMatchObject({pending:false,abnormal:false,trustTone:'verified',hasRun:true,matchedPartNumber:fact.entry.partNumber})
    mocks.computation.run.mockRejectedValueOnce(new Error('single-bom-worker-failed'))
    await expect(application.runRow(id)).rejects.toThrow('single-bom-worker-failed')
    await flushPromises()
    expect(visible()).toMatchObject({pending:true,abnormal:true,trustTone:'warning',hasRun:false,candidateCount:0,matchedPartNumber:fact.entry.partNumber})
    expect(workspace.row(id)?.selection).toEqual(selection)
    await application.runRow(id)
    const held=deferred<ReturnType<typeof completedView>>()
    mocks.computation.run.mockImplementationOnce(()=>held.promise)
    const pending=application.runRow(id)
    const cancelled=expect(pending).rejects.toThrow('cancelled')
    await vi.waitFor(()=>expect(workspace.runningJobs(id)).toHaveLength(1))
    application.cancel(id)
    held.resolve(completedView())
    await cancelled
    await flushPromises()
    expect(visible()).toMatchObject({pending:true,abnormal:true,trustTone:'warning',hasRun:false,candidateCount:0,matchedPartNumber:fact.entry.partNumber})
    await application.runRow(id)
    const completed=workspace.row(id)!.lastRun!
    for(const [state,replacementOutcome] of [['completed','failed'],['completed','unprocessed'],['cancelled',undefined],['interrupted',undefined]] as const){
      await workspace.update(doc=>({...doc,rows:doc.rows.map(row=>row.id===id?{...row,lastRun:{...completed,state,summary:{...completed.summary,...(replacementOutcome ? {replacementOutcome} : {})}}}:row)}))
      await flushPromises()
      expect(visible()).toMatchObject({pending:true,abnormal:true,trustTone:'warning',hasRun:false,candidateCount:0,matchedPartNumber:fact.entry.partNumber})
      expect(visible().status).not.toBe('已核验')
    }
    await application.runRow(id)
    await flushPromises()
    expect(visible()).toMatchObject({pending:false,abnormal:false,trustTone:'verified',hasRun:true,matchedPartNumber:fact.entry.partNumber})
  })

  it('keeps every source review reason visible and exports the same codes with an independent DCR warning', async()=>{
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const {application,workspace,files}=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Qty,Value,Comment\n"L1,L1",3,10uH,unmapped note'),'csv')
    const [id]=await application.importSheet({id:'multi-review',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'inductor',{},'kicad')
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,availableCount:1,totalCount:1}))
    await application.runRow(id)
    const fact=catalogFactFixture('inductor').fact
    const selected={...fact,entry:{...fact.entry,catalogInductorFacts:{dcrOhm:0}}}
    await workspace.update(doc=>({...doc,rows:doc.rows.map(row=>row.id===id?{...row,selection:{userSelection:'selected' as const,trust:'unverified' as const,manual:true,reason:'manual review',fact:selected}}:row)}))
    await flushPromises()
    const visible=()=> (bom.props('rows') as {reasonCodes?:string[];reviewReasons?:string[];pendingReason?:string;warning?:string;pending:boolean;abnormal:boolean}[])[0]
    const sourceIssues=(workspace.row(id)!.source.eda as {issues:string[]}).issues
    expect(sourceIssues).toEqual(expect.arrayContaining(['comment-role-ambiguous','reference-designator-duplicate','quantity-reference-conflict']))
    expect(visible()).toMatchObject({reasonCodes:[...sourceIssues,'zero-dcr'],pending:true,abnormal:true})
    expect(visible().reviewReasons).toHaveLength(sourceIssues.length)
    expect(visible().pendingReason).not.toContain('直流电阻')
    expect(visible().warning).toContain('直流电阻')
    setLocale('en-US')
    await flushPromises()
    expect(visible().reviewReasons?.join(' ')).toMatch(/Comment.*duplicate.*quantity/i)
    expect(visible().warning).toContain('DC resistance')
    const codec=vi.spyOn(files,'export').mockImplementation((header,rows,format)=>exportTable(header,rows,format))
    bom.vm.$emit('export-eda-review')
    await vi.waitFor(()=>expect(mocks.save.mock.lastCall?.[0]).toBe('derate-bom-review.csv'))
    codec.mockRestore()
    const exported=await parseImport(mocks.save.mock.lastCall![1],'csv')
    const cell=(name:string)=>exported.rows[0].cells.find(item=>item.name===name)?.display
    expect(cell('Review Reasons')).toBe([...sourceIssues,'zero-dcr'].join('; '))
    expect(JSON.parse(cell('Source Cells')!)).toEqual(sheet.rows[0].cells)
    setLocale('zh-CN')
  })

  it('resolves only the current manual-choice reason and exports each physical BOM source once',async()=>{
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const {application,workspace,files}=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value,Footprint\nR1,100Ω,0603\nR2,100Ω,0603'),'csv')
    const ids=await application.importSheet({id:'choice-review',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor',{},'kicad')
    const fact=catalogFactFixture('resistor').fact
    const decision={fact,comparison:{hardMatched:true,capabilityReasons:[],specMatch:null,matchedItems:[]},compatible:true,relevance:'strong' as const,textScore:1,eligibleForVerifiedSelection:false,automaticApplication:false as const}
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,availableCount:1,totalCount:1,evaluatedCount:1}))
    mocks.computation.page.mockResolvedValue([decision])
    for(const id of ids) await application.runRow(id)
    const auto=vi.spyOn(application,'autoApply').mockResolvedValueOnce({outcome:'blocked',checked:1,reason:'equivalent'}).mockResolvedValueOnce({outcome:'blocked',checked:1,reason:'missing-evidence',field:'power'})
    const visible=(id:string)=>(bom.props('rows') as {id:string;reasonCodes:string[]}[]).find(row=>row.id===id)!
    for(let i=0;i<ids.length;i++){
      const id=ids[i]
      bom.vm.$emit('auto-row',id)
      await vi.waitFor(()=>expect(visible(id).reasonCodes).toEqual([i===0?'equivalent':'missing-evidence']))
      bom.vm.$emit('visible-rows',ids)
      bom.vm.$emit('open-options',id)
      const options=()=> (bom.props('candidateOptions') as (id:string)=>readonly {identity:string}[])(id)
      await vi.waitFor(()=>expect(options()[0]?.identity).toBe(fact.identity))
      bom.vm.$emit('apply-candidate',id,fact.identity)
      await vi.waitFor(()=>expect(workspace.row(id)?.selection?.trust).toBe('unverified'))
      await flushPromises()
    }
    expect(visible(ids[0]).reasonCodes).toEqual([])
    expect(visible(ids[1]).reasonCodes).toEqual(['missing-evidence'])
    const derived=await application.addSelection(ids[0],decision,'separate candidate result')
    expect(workspace.row(derived)?.source.selectionOf).toBe(ids[0])
    const codec=vi.spyOn(files,'export').mockImplementation((h,r,f)=>exportTable(h,r,f))
    bom.vm.$emit('export-eda-review')
    await vi.waitFor(()=>expect(mocks.save.mock.lastCall?.[0]).toBe('derate-bom-review.csv'))
    codec.mockRestore()
    const exported=await parseImport(mocks.save.mock.lastCall![1],'csv')
    expect(exported.rows).toHaveLength(2)
    expect(exported.rows.map(row=>row.cells.find(item=>item.name==='Review Reasons')?.display)).toEqual(['','missing-evidence'])
    auto.mockRestore()
  })

  it('exports generic imported rows with runtime review reasons and retains row reasons across remount', async () => {
    const first = await mountPage()
    let bom = await openBomFiles(first)
    const { application, files } = getMaterialService()
    const sheet = await parseImport(
      new TextEncoder().encode('Reference,Qty,Value,Footprint\nR1,1,10kΩ,0603\nR2,1,20kΩ,0603'),
      'csv'
    )
    const ids = await application.importSheet(
      { id: 'generic-review', name: 'generic.csv', sha256: 'e'.repeat(64), format: 'csv', evidence: {} },
      sheet
    )
    await flushPromises()
    expect(bom.props('edaReviewAvailable')).toBe(false)
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id,
      availableCount: 1,
      totalCount: 1,
      evaluatedCount: 1
    }))
    for (const id of ids) await application.runRow(id)
    const auto = vi
      .spyOn(application, 'autoApply')
      .mockResolvedValueOnce({ outcome: 'blocked', checked: 1, reason: 'missing-evidence', field: 'power' })
    bom.vm.$emit('auto-row', ids[0])
    await vi.waitFor(() =>
      expect(
        (bom.props('rows') as { id: string; reasonCodes: string[] }[]).find((row) => row.id === ids[0])
          ?.reasonCodes
      ).toEqual(['missing-evidence'])
    )
    expect(bom.props('edaReviewAvailable')).toBe(true)
    first.unmount()

    const returned = await mountPage()
    bom = await openBomFiles(returned)
    await flushPromises()
    const persisted = (bom.props('rows') as { id: string; reasonCodes: string[]; abnormal: boolean }[]).find(
      (row) => row.id === ids[0]
    )
    expect(persisted).toMatchObject({ reasonCodes: ['missing-evidence'], abnormal: true })
    expect(bom.props('edaReviewAvailable')).toBe(true)

    const codec = vi.spyOn(files, 'export').mockImplementation((h, r, f) => exportTable(h, r, f))
    bom.vm.$emit('export-eda-review')
    await vi.waitFor(() => expect(mocks.save.mock.lastCall?.[0]).toBe('derate-bom-review.csv'))
    codec.mockRestore()
    const exported = await parseImport(mocks.save.mock.lastCall![1], 'csv')
    expect(exported.rows).toHaveLength(1)
    const cell = (name: string) => exported.rows[0].cells.find((item) => item.name === name)?.display
    expect(cell('EDA Preset')).toBe('generic')
    expect(cell('Physical Source Row')).toBe('2')
    expect(cell('Review Reasons')).toBe('missing-evidence')
    expect(JSON.parse(cell('Source Cells')!)).toEqual(sheet.rows[0].cells)

    await application.clear()
    await flushPromises()
    expect(materialSessionView(getMaterialService().workspace).bomRowReasons.value).toEqual({})
    auto.mockRestore()
  })

  it('does not create an unowned column dialog after leaving the page during an ambiguous import', async () => {
    const first = await mountPage()
    const bom = await openBomFiles(first)
    const service = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('MPN,MPN\nA,B'), 'csv')
    const old = deferred<Awaited<ReturnType<typeof fileResult>> | null>()
    const choose = vi.spyOn(service.files, 'choose').mockReturnValueOnce(old.promise)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    first.unmount()
    old.resolve({
      artifact: { name: 'duplicate.csv', format: 'csv', sha256: 'b'.repeat(64) },
      sheet
    })
    await vi.waitFor(() =>
      expect(materialSessionView(service.workspace).activeActions.value).toBe(0)
    )
    expect(service.workspace.current.rows).toHaveLength(0)
    expect(document.body.querySelector('[data-testid="bom-import-form"]')).toBeNull()
    choose.mockRestore()
  })

  it('does not start a second file import while the first awaits review', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('MPN,MPN\nA,B'), 'csv')
    const choose = vi.spyOn(service.files, 'choose').mockResolvedValue({
      artifact: { name: 'duplicate.csv', format: 'csv', sha256: 'b'.repeat(64) },
      sheet
    })
    bom.vm.$emit('import-file', null)
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="bom-import-form"]')).not.toBeNull()
    )
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(choose).toHaveBeenCalledTimes(1)
    expect(service.workspace.current.rows).toHaveLength(0)
    document.body.querySelector<HTMLButtonElement>('[data-testid="bom-import-cancel"]')?.click()
    await vi.waitFor(() =>
      expect(materialSessionView(service.workspace).activeActions.value).toBe(0)
    )
    choose.mockRestore()
  })

  it('previews duplicate BOM columns before atomic admission and leaves nothing on dismissal', async () => {
    const page = await mountPage()
    const service = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('MPN,MPN\nA,B'), 'csv')
    const choose = vi.spyOn(service.files, 'choose').mockResolvedValue({
      artifact: { name: 'duplicate.csv', format: 'csv', sha256: 'b'.repeat(64) },
      sheet
    })
    await page.get('[data-testid="material-tab-bom"]').trigger('click')
    await flushPromises()
    const open = () => page.get('[data-testid="material-view-bom"] [data-testid="bom-select-file"]').trigger('click')
    const dialog = () => document.body.querySelector('[data-testid="bom-import-form"]')
    const buttons = () =>
      document.body.querySelectorAll<HTMLButtonElement>(
        '[data-testid="bom-import-cancel"], [data-testid="bom-import-confirm"]'
      )
    await open()
    await vi.waitFor(() => expect(dialog()?.querySelectorAll('select')).toHaveLength(2))
    expect(service.workspace.current.rows).toHaveLength(0)
    buttons()?.[0].click()
    await vi.waitFor(() =>
      expect(materialSessionView(service.workspace).activeActions.value).toBe(0)
    )
    expect(service.workspace.current.sources).toHaveLength(0)
    await open()
    await vi.waitFor(() => expect(dialog()?.querySelectorAll('select')).toHaveLength(2))
    const first = dialog()?.querySelector('select')
    if (!first) throw new Error('missing column role control')
    dialog()?.querySelector<HTMLButtonElement>('[data-testid="locate-column-conflict"]')?.click()
    expect(document.activeElement).toBe(first)
    expect(first.getAttribute('aria-invalid')).toBe('true')
    first.value = 'unknown'
    first.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(buttons()?.[1].disabled).toBe(false))
    buttons()?.[1].click()
    await vi.waitFor(() => expect(service.workspace.current.rows).toHaveLength(1))
    const row = service.workspace.current.rows[0]
    expect(row.source).toMatchObject({
      rowNumber: 2,
      cells: [
        { column: 0, rawValue: 'A' },
        { column: 1, rawValue: 'B' }
      ],
      input: { input: { fields: [{ name: 'manufacturerPartNumber', value: 'B' }] } },
      columnRoles: { 0: 'unknown', 1: 'manufacturerPartNumber' }
    })
    choose.mockRestore()
  })

  it('loads only opened BOM options, deduplicates concurrent opens, fences old pages and retains checked IDs', async () => {
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(), id: run.id, availableCount: 1, totalCount: 1
    }))
    const fact = catalogFactFixture('resistor').fact
    const decision = {
      fact, comparison: {hardMatched:true,capabilityReasons:[],specMatch:null,matchedItems:[]},
      compatible:true,relevance:'strong' as const,textScore:1,eligibleForVerifiedSelection:false,automaticApplication:false as const
    }
    const firstRead = deferred<(typeof decision)[]>()
    mocks.computation.page.mockImplementationOnce(() => firstRead.promise).mockResolvedValue([decision])
    const page = await mountPage()
    const service = getMaterialService()
    const auto = vi.spyOn(service.application, 'autoApply').mockResolvedValue({ outcome: 'exhausted', checked: 0 })
    const bom = await openBomFiles(page)
    await bom.get('textarea').setValue('R1 10k 0603 1%\nR2 10k 0603 1%')
    await bom.get('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await vi.waitFor(() => expect(auto).toHaveBeenCalledTimes(2), { timeout: 10000 })
    await flushPromises()
    const rows = service.workspace.current.rows
    const draft = materialSessionView(service.workspace).bomDraft
    const controls = bom.findAll('.bom-target-select-wrap input[role="combobox"]')
    expect(controls).toHaveLength(2)
    expect(mocks.computation.page).not.toHaveBeenCalled()
    expect(controls[0].element).toBeInstanceOf(HTMLInputElement)
    ;(controls[0].element as HTMLInputElement).focus()
    await controls[0].trigger('keydown', {key:'Tab'})
    expect(mocks.computation.page).not.toHaveBeenCalled()
    await bom.get('[data-testid="bom-results"] .el-table__body input[type="checkbox"]').setValue(true)
    const open = (id: string) => bom.vm.$emit('open-options', id)
    open(rows[0].id);open(rows[0].id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenCalledTimes(1))
    bom.vm.$emit('visible-rows',[rows[1].id]);open(rows[1].id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenCalledTimes(2))
    firstRead.resolve([decision]); await flushPromises()
    const options = (id:string) => (bom.props('candidateOptions') as (id:string)=>readonly {identity:string}[])(id)
    expect(options(rows[0].id)).toEqual([])
    expect(options(rows[1].id).map(option=>option.identity)).toEqual([fact.identity])
    // Reopening cached row is free; changing page discards the old cache and in-flight result.
    open(rows[1].id);await flushPromises()
    expect(mocks.computation.page).toHaveBeenCalledTimes(2)
    bom.vm.$emit('visible-rows',[rows[0].id]);open(rows[0].id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenCalledTimes(3))
    await flushPromises()
    expect(options(rows[0].id).map(option=>option.identity)).toEqual([fact.identity])
    expect(options(rows[1].id)).toEqual([])
    await bom.get('[data-testid="bom-results"] .el-table__body').findAll('input[type="checkbox"]')[1].setValue(true)
    expect(draft.selected).toEqual(rows.map(r=>r.id))
    expect(mocks.computation.page.mock.calls).toEqual([
      [rows[0].lastRun?.id,0,8],[rows[1].lastRun?.id,0,8],[rows[0].lastRun?.id,0,8]
    ])
    // Re-run the same row. Old loaded options must not be used for the new run.
    await service.application.runRow(rows[0].id);await flushPromises()
    const current = service.workspace.row(rows[0].id)?.lastRun?.id
    open(rows[0].id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenLastCalledWith(current,0,8))
    expect(mocks.computation.page).toHaveBeenCalledTimes(4)
    mocks.computation.run.mockRejectedValueOnce(new Error('synthetic-rerun-failure'))
    await expect(service.application.runRow(rows[0].id)).rejects.toThrow('synthetic-rerun-failure')
    await flushPromises()
    expect(service.workspace.row(rows[0].id)?.lastRun?.id).toBe(current)
    // A retained old pool remains available for history, but is not a current option source.
    expect(service.workspace.row(rows[0].id)?.lastRun?.summary.replacementOutcome).toBe('failed')
    expect(service.application.view(rows[0].id)?.id).toBe(current)
    open(rows[0].id);await flushPromises()
    expect(mocks.computation.page).toHaveBeenCalledTimes(4)
    expect(options(rows[0].id)).toEqual([])
    await service.application.runRow(rows[0].id);await flushPromises()
    const next=service.workspace.row(rows[0].id)?.lastRun?.id
    expect(next).not.toBe(current)
    open(rows[0].id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenLastCalledWith(next,0,8))
    expect(mocks.computation.page).toHaveBeenCalledTimes(5)
    auto.mockRestore()
  }, 15000)

  it('retries BOM options without clearing another row or a newer failure', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const sheet = await parseImport(new TextEncoder().encode('Reference,Value\nR1,10k\nR2,1k'), 'csv')
    const ids = await service.application.importSheet({
      id: 'retry-options', name: 'rows.csv', sha256: 'd'.repeat(64), format: 'csv', evidence: {}
    }, sheet, 'resistor')
    mocks.computation.run.mockImplementation(async run => ({
      ...completedView(), id: run.id, availableCount: 1, totalCount: 1
    }))
    for (const id of ids) await service.application.runRow(id)
    await flushPromises()
    const open = async (id: string) => {
      bom.vm.$emit('open-options', id)
      await flushPromises()
    }
    const failure = '当前计算已失效或未完成'
    const read = vi.spyOn(service.application, 'page')
      .mockRejectedValueOnce(new Error('business-worker-failed')).mockResolvedValue([])
    try {
      await open(ids[0])
      expect(bom.text()).toContain(failure)
      await open(ids[1])
      expect(bom.text()).toContain(failure)
      await open(ids[0])
      expect(bom.text()).not.toContain(failure)
      expect(read).toHaveBeenCalledTimes(3)
      bom.vm.$emit('visible-rows', [ids[0]])
      read.mockRejectedValueOnce(new Error('business-worker-failed'))
      await open(ids[0])
      expect(bom.text()).toContain(failure)
      const held = deferred<[]>()
      read.mockReturnValueOnce(held.promise)
      await open(ids[0])
      const view = materialSessionView(service.workspace)
      view.bomError.value = 'file-header-ambiguous'
      held.resolve([])
      await flushPromises()
      expect(view.bomError.value).toBe('file-header-ambiguous')
    } finally {
      read.mockRestore()
    }
  })

  it('does not read empty BOM pools and fences an opened row response when the session clears',async()=>{
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const service=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value\nR1,10k\nR2,1k'),'csv')
    const ids=await service.application.importSheet({id:'options-empty-late',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    mocks.computation.run.mockImplementationOnce(async (run:{id:string})=>({...completedView(),id:run.id})).mockImplementationOnce(async (run:{id:string})=>({...completedView(),id:run.id,availableCount:1,totalCount:1}))
    await service.application.runRow(ids[0]); await service.application.runRow(ids[1]); await flushPromises()
    expect(mocks.computation.page).not.toHaveBeenCalled()
    bom.vm.$emit('open-options',ids[0]);await flushPromises()
    expect(mocks.computation.page).not.toHaveBeenCalled()
    const held=deferred<[]>()
    mocks.computation.page.mockImplementationOnce(()=>held.promise)
    bom.vm.$emit('open-options',ids[1])
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenCalledTimes(1))
    await service.application.clear(); held.resolve([]); await flushPromises()
    expect(bom.props('rows')).toEqual([])
    expect(bom.text()).not.toContain('session-view-superseded')
  })

  it('invalidates a held old dropdown at rerun start, not only on replacement publication', async()=>{
    const page=await mountPage()
    const bom=await openBomFiles(page)
    const service=getMaterialService()
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value\nR1,10k'),'csv')
    const [id]=await service.application.importSheet({id:'options-rerun',name:'fixture.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    mocks.computation.run.mockImplementation(async (run:{id:string})=>({...completedView(),id:run.id,availableCount:1,totalCount:1}))
    const first=await service.application.runRow(id)
    await flushPromises()
    const fact=catalogFactFixture('resistor').fact
    const decision={fact,comparison:{hardMatched:true,capabilityReasons:[],specMatch:null,matchedItems:[]},compatible:true,relevance:'strong' as const,textScore:1,eligibleForVerifiedSelection:false,automaticApplication:false as const}
    const heldPage=deferred<(typeof decision)[]>()
    mocks.computation.page.mockImplementationOnce(()=>heldPage.promise).mockResolvedValue([decision])
    bom.vm.$emit('open-options',id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenCalledTimes(1))
    const heldRun=deferred<ReturnType<typeof completedView>>()
    mocks.computation.run.mockImplementationOnce(()=>heldRun.promise)
    const rerun=service.application.runRow(id)
    const rejected=expect(rerun).rejects.toThrow('synthetic-retained-run')
    await vi.waitFor(()=>expect(service.workspace.runningJobs(id)).toHaveLength(1))
    expect(service.application.view(id)?.id).toBe(first.id)
    heldPage.resolve([decision])
    await flushPromises()
    const options=()=> (bom.props('candidateOptions') as (id:string)=>readonly unknown[])(id)
    expect(options()).toEqual([])
    bom.vm.$emit('open-options',id); await flushPromises()
    expect(mocks.computation.page).toHaveBeenCalledTimes(1)
    heldRun.reject(new Error('synthetic-retained-run'))
    await rejected; await flushPromises()
    expect(service.application.view(id)?.id).toBe(first.id)
    expect(service.workspace.row(id)?.lastRun?.summary.replacementOutcome).toBe('failed')
    bom.vm.$emit('open-options',id);await flushPromises()
    expect(mocks.computation.page).toHaveBeenCalledTimes(1)
    expect(options()).toEqual([])
    const next=await service.application.runRow(id);await flushPromises()
    bom.vm.$emit('open-options',id)
    await vi.waitFor(()=>expect(mocks.computation.page).toHaveBeenLastCalledWith(next.id,0,8))
    await flushPromises()
    expect(options()).toHaveLength(1)
  })

  it('BOM paste submits each non-empty physical line verbatim with its original line number', async () => {
    mocks.computation.run.mockImplementation(async (run: { id: string }) => ({
      ...completedView(),
      id: run.id
    }))
    const page = await mountPage()
    await page.get('[data-testid="material-tab-bom"]').trigger('click')
    await flushPromises()
    await page
      .find('textarea[aria-label="BOM 文本输入"]')
      .setValue('  1kΩ 0603 ±1%  \n\n10kΩ 0603 ±1%\n\t680Ω 0603 ±1%\t')
    await page
      .findAll('button')
      .find((button) => button.text() === '批量匹配')!
      .trigger('click')
    const rows = () => getMaterialService().workspace.current.rows
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows().map((row) => row.source.rowNumber)).toEqual([1, 3, 4])
    const texts = rows().map((row) => (row.source.input as { input: { text: string } }).input.text)
    expect(texts).toEqual(['  1kΩ 0603 ±1%  ', '10kΩ 0603 ±1%', '\t680Ω 0603 ±1%\t'])
    expect(rows().map((row) => row.source.origin)).toEqual(['paste', 'paste', 'paste'])
  })

  it.each([
    { label: '智能选型输入', isBom: false, chord: {} },
    { label: '智能选型输入', isBom: false, chord: { ctrlKey: true } },
    { label: '智能选型输入', isBom: false, chord: { metaKey: true } },
    { label: 'BOM 文本输入', isBom: true, chord: { metaKey: true } }
  ])(
    'submits $label once via the textarea shortcut and respects IME and active work',
    async ({ label, isBom, chord }) => {
      const gate = deferred<void>()
      mocks.computation.run.mockImplementation(async (run: { id: string }) => {
        await gate.promise
        return { ...completedView(), id: run.id }
      })
      const page = await mountPage()
      if (isBom) {
        await page.get('[data-testid="material-tab-bom"]').trigger('click')
        await flushPromises()
      }
      const textarea = page.get(`textarea[aria-label="${label}"]`)
      await textarea.setValue('10kΩ 0603 ±1%')
      const enter = (options?: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          ...options
        })
        textarea.element.dispatchEvent(event)
        return event
      }
      if (isBom) expect(enter().defaultPrevented).toBe(false)
      expect(enter({ shiftKey: true }).defaultPrevented).toBe(false)
      expect(enter({ altKey: true }).defaultPrevented).toBe(false)
      expect(enter({ ...chord, isComposing: true }).defaultPrevented).toBe(false)
      enter({ ...chord, repeat: true })
      await flushPromises()
      expect(mocks.computation.run).not.toHaveBeenCalled()

      expect(enter(chord).defaultPrevented).toBe(true)
      enter(chord)
      await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(1))
      enter(chord)
      await flushPromises()
      expect(getMaterialService().workspace.current.rows).toHaveLength(1)
      expect(mocks.computation.run).toHaveBeenCalledTimes(1)
      gate.resolve()
      await flushPromises()
    }
  )

  it('restores the historical selection import entry in the BOM view', async () => {
    const page = await mountPage()
    await page.get('[data-testid="material-tab-bom"]').trigger('click')
    await flushPromises()
    const trigger = page.get('[data-testid="bom-workspace-actions"]')
    expect(trigger.text()).toContain('工作表操作')
    const menu = page.findAllComponents({ name: 'ElDropdown' }).find((item) =>
      item.find('[data-testid="bom-workspace-actions"]').exists()
    )!
    expect(menu.exists()).toBe(true)
    const sheet: ImportedSheet = {
      header: ['类别', '料号'],
      columnCount: 2,
      diagnostics: [],
      rows: [
        {
          rowNumber: 2,
          cells: [
            { column: 0, name: '类别', rawValue: '电阻', display: '电阻', empty: false },
            {
              column: 1,
              name: '料号',
              rawValue: 'GR0603F100KT5G00',
              display: 'GR0603F100KT5G00',
              empty: false
            }
          ]
        }
      ]
    }
    const service = getMaterialService()
    const choose = vi.spyOn(service.files, 'choose').mockResolvedValue({
      artifact: { name: 'selection.csv', format: 'csv', sha256: 'a'.repeat(64) },
      sheet
    })
    await menu.vm.$emit('command', 'history')
    await vi.waitFor(() => expect(service.workspace.current.rows).toHaveLength(1))
    expect(choose).toHaveBeenCalledTimes(1)
    const row = service.workspace.current.rows[0]
    expect(row.selection?.trust).toBe('history-only')
    expect(row.selection?.fact.source).toBe('history-only')
    await vi.waitFor(() => expect(page.text()).toContain('历史记录'))
  })

  it('unregisters a file listener whose async registration completes after unmount', async () => {
    let finish!: (release: () => void) => void
    const release = vi.fn()
    mocks.listen.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          finish = resolve
        })
    )
    const page = await mountPage()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    page.unmount()
    const reads = mocks.invoke.mock.calls.filter(
      ([command]) => command === 'catalog_summary'
    ).length
    finish(release)
    await flushPromises()
    expect(release).toHaveBeenCalledTimes(1)
    expect(
      mocks.invoke.mock.calls.filter(([command]) => command === 'catalog_summary')
    ).toHaveLength(reads)
  })

  const fileResult = async () => ({
    artifact: { name: 'input.csv', format: 'csv' as const, sha256: 'a'.repeat(64) },
    sheet: await parseImport(new TextEncoder().encode('描述,数量\r\n电阻 1kΩ,0012'), 'csv')
  })
  async function openBomFiles(page: VueWrapper) {
    await page.get('[data-testid="material-tab-bom"]').trigger('click')
    await flushPromises()
    return page.findComponent({ name: 'BomMatchPanel' })
  }
  it('shows XLS conversion guidance without adding BOM rows or hiding the retry', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const choose = vi
      .spyOn(service.files, 'choose')
      .mockRejectedValueOnce(new Error('file-xls-unsupported'))
      .mockResolvedValueOnce(await fileResult())
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(page.text()).toContain('不支持旧版 .xls 文件，请先转存为 .xlsx 或 .csv。')
    expect(service.workspace.current.rows).toHaveLength(0)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(page.text()).toContain('已导入 1 行')
    expect(page.text()).not.toContain('不支持旧版 .xls 文件，请先转存为 .xlsx 或 .csv。')
    choose.mockRestore()
  })


  it.each([
    ['xlsx-row-limit', '工作簿总行数', 'total row count'],
    ['xlsx-column-limit', '工作簿累计列数', 'total column count'],
    ['xlsx-cell-limit', '工作簿单元格', 'cell limit'],
    ['xlsx-text-limit', '工作簿中有过长的文本或属性值', 'text or attribute value']
  ])('explains native %s in both languages and clears it on retry', async (code, zh, en) => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const choose = vi.spyOn(service.files, 'choose')
      .mockRejectedValueOnce(code)
      .mockResolvedValueOnce(await fileResult())
    try {
      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(bom.text()).toContain(zh)
      setLocale('en-US')
      await flushPromises()
      expect(bom.text()).toContain(en)
      expect(bom.text()).not.toContain(zh)
      expect(bom.text()).not.toContain(code)
      expect(service.workspace.current.rows).toHaveLength(0)
      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(service.workspace.current.rows).toHaveLength(1)
      expect(bom.text()).not.toContain(en)
    } finally {
      setLocale('zh-CN')
      choose.mockRestore()
    }
  })

  it('keeps format-specific errors safe and reactive across locale changes, and clears them on a successful retry', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const chooser = vi.spyOn(service.files, 'choose')
      .mockRejectedValueOnce(new Error('file-header-ambiguous'))
      .mockRejectedValueOnce(new Error('file-shape-limit:columns'))
      .mockRejectedValueOnce(new Error('JoinError: /home/example/private/secret-bom.xlsx USER-SECRET'))
      .mockResolvedValueOnce(await fileResult())
    try {
      const text = () => bom.text()
      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(text()).toContain('表头')
      expect(text()).toContain('物理')
      expect(text()).not.toContain('file-header-ambiguous')
      setLocale('en-US')
      await flushPromises()
      expect(text()).toContain('physical header row')
      expect(text()).not.toContain('表头')
      expect(service.workspace.current.rows).toHaveLength(0)

      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(text()).toContain('256')
      expect(text()).toContain('columns')
      expect(text()).not.toContain('file-shape-limit')
      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(text()).not.toContain('/home/example')
      expect(text()).not.toContain('USER-SECRET')
      const diagnostic = bom.find('[data-testid="material-error-diagnostic"]')
      expect(diagnostic.exists()).toBe(true)
      expect(diagnostic.text()).not.toContain('secret-bom.xlsx')
      expect(diagnostic.text()).toContain('BOM')
      expect(diagnostic.text()).toContain('retry')

      bom.vm.$emit('import-file', null)
      await flushPromises()
      expect(service.workspace.current.rows).toHaveLength(1)
      expect(text()).toContain('Rows imported 1')
      expect(bom.find('[data-testid="material-error-diagnostic"]').exists()).toBe(false)
      setLocale('zh-CN')
      await flushPromises()
      expect(text()).toContain('已导入 1 行')
      expect(service.workspace.current.rows).toHaveLength(1)
    } finally {
      setLocale('zh-CN')
      chooser.mockRestore()
    }
  })

  it('clears a failed import on success and reports picker cancellation without changing rows', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const choose = vi
      .spyOn(service.files, 'choose')
      .mockRejectedValueOnce(new Error('file-delimited-invalid'))
      .mockResolvedValueOnce(await fileResult())
      .mockResolvedValueOnce(null)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(page.text()).toContain('分隔文本格式无效')
    expect(page.text()).not.toContain('file-delimited-invalid')
    expect(service.workspace.current.rows).toHaveLength(0)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(page.text()).toContain('已导入 1 行')
    expect(page.text()).not.toContain('分隔文本格式无效')
    expect(page.text()).not.toContain('file-delimited-invalid')
    const before = service.workspace.current
    bom.vm.$emit('import-file', null)
    await flushPromises()
    expect(page.text()).toContain('已取消导入')
    expect(page.text()).not.toContain('已导入 1 行')
    expect(service.workspace.current).toEqual(before)
    choose.mockRestore()
  })

  it.each(['success', 'error', 'cancel'] as const)(
    'keeps the new import feedback after late %s across navigation',
    async (outcome) => {
      const first = await mountPage()
      const bom = await openBomFiles(first)
      const service = getMaterialService()
      const old = deferred<Awaited<ReturnType<typeof fileResult>> | null>()
      const choose = vi
        .spyOn(service.files, 'choose')
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(null)
      bom.vm.$emit('import-file', null)
      await flushPromises()
      first.unmount()
      const returned = await mountPage()
      const currentBom = await openBomFiles(returned)
      currentBom.vm.$emit('import-file', null)
      await flushPromises()
      expect(returned.text()).toContain('已取消导入')
      if (outcome === 'error') old.reject(new Error('late-import-error'))
      else old.resolve(outcome === 'cancel' ? null : await fileResult())
      await flushPromises()
      expect(returned.text()).toContain('已取消导入')
      expect(returned.text()).not.toContain('late-import-error')
      expect(returned.text()).not.toContain('已导入 1 行')
      expect(service.workspace.current.rows).toHaveLength(outcome === 'success' ? 1 : 0)
      choose.mockRestore()
    }
  )

  it('finishes an unsuperseded file import and its feedback through a page rebuild', async () => {
    const first = await mountPage()
    const bom = await openBomFiles(first)
    const service = getMaterialService()
    const old = deferred<Awaited<ReturnType<typeof fileResult>> | null>()
    const choose = vi.spyOn(service.files, 'choose').mockReturnValueOnce(old.promise)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    first.unmount()
    const returned = await mountPage()
    await openBomFiles(returned)
    old.resolve(await fileResult())
    await flushPromises()
    expect(returned.text()).toContain('已导入 1 行')
    expect(service.workspace.current.rows).toHaveLength(1)
    choose.mockRestore()
  })

  it('suppresses stale file feedback after another action while retaining the authorized import', async () => {
    await importHistoryForOutput()
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const old = deferred<Awaited<ReturnType<typeof fileResult>> | null>()
    const choose = vi.spyOn(service.files, 'choose').mockReturnValueOnce(old.promise)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    const panel = await openOutput(page)
    panel.vm.$emit('update:visibleColumns', ['rowNumber', 'partNumber', 'actions'])
    await flushPromises()
    const newer = materialSessionView(service.workspace).notice.value
    old.resolve(await fileResult())
    await flushPromises()
    expect(materialSessionView(service.workspace).notice.value).toBe(newer)
    expect(materialSessionView(service.workspace).bomNotice.value).toBe('')
    expect(service.workspace.current.rows).toHaveLength(9)
    choose.mockRestore()
  })

  it('does not import or publish a delayed picker result after the session was cleared', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const old = deferred<Awaited<ReturnType<typeof fileResult>> | null>()
    const choose = vi.spyOn(service.files, 'choose').mockReturnValueOnce(old.promise)
    bom.vm.$emit('import-file', null)
    await flushPromises()
    await service.application.clear()
    old.resolve(await fileResult())
    await flushPromises()
    expect(service.workspace.current.rows).toHaveLength(0)
    expect(materialSessionView(service.workspace).bomNotice.value).toBe('')
    choose.mockRestore()
  })

  it('discards a pending drop token result after clearing the session', async () => {
    const page = await mountPage()
    await openBomFiles(page)
    const service = getMaterialService()
    const pending = deferred<Awaited<ReturnType<typeof fileResult>>>()
    const consume = vi.spyOn(service.files, 'consume').mockReturnValueOnce(pending.promise)
    const importSheet = vi.spyOn(service.application, 'importSheet')
    try {
      const listener = mocks.listen.mock.calls[0][1] as (event: {
        payload: { token: string }
      }) => void
      listener({ payload: { token: 'pending-drop' } })
      await flushPromises()
      expect(consume).toHaveBeenCalledTimes(1)
      expect(consume.mock.calls[0][0]).toBe('pending-drop')
      await service.application.clear()
      pending.resolve(await fileResult())
      await flushPromises()
      expect(importSheet).not.toHaveBeenCalled()
      expect(service.workspace.current.rows).toHaveLength(0)
      expect(materialSessionView(service.workspace).bomNotice.value).toBe('')
    } finally {
      importSheet.mockRestore()
      consume.mockRestore()
    }
  })

  it('clears old file feedback when the native drop reports a current import failure', async () => {
    const page = await mountPage()
    await openBomFiles(page)
    const view = materialSessionView(getMaterialService().workspace)
    view.bomNotice.value = 'old-import-success'
    view.bomError.value = 'old-import-failure'
    view.notice.value = 'old-export-success'
    const listener = mocks.listen.mock.calls[0][1] as (event: {
      payload: { error: string }
    }) => void
    listener({ payload: { error: 'file-drop-limit' } })
    await flushPromises()
    expect(page.text()).toContain('每次请只拖入一个文件')
    expect(page.text()).not.toContain('24 MiB')
    expect(page.text()).not.toContain('file-drop-limit')
    expect(page.text()).not.toContain('old-import')
    expect(page.text()).not.toContain('old-export')
    setLocale('en-US')
    await flushPromises()
    try {
      expect(page.text()).toContain('Drop one file at a time')
      expect(page.text()).not.toContain('24 MiB')
      expect(page.text()).not.toContain('file-drop-limit')
      expect(page.find('[data-testid="material-error-diagnostic"]').exists()).toBe(false)
    } finally {
      setLocale('zh-CN')
    }
  })

  it('maps real business, protocol, drop-limit and native file IO codes bilingually without unknown fallback', () => {
    const cases: ReadonlyArray<readonly [string, RegExp, RegExp]> = [
      ['file-drop-limit', /只拖入一个文件/, /one file at a time/],
      ['target-rule-unsupported', /暂未匹配到支持规则或器件库记录/, /not recognized by current rules or catalog records/],
      ['parse-unsupported', /无法解析/, /could not be parsed/],
      ['manual-input-invalid', /输入格式无效/, /Input format is invalid/],
      ['row-input-unsupported', /缺少可匹配的输入内容/, /no matchable input/],
      ['file-frame-limit', /24 MiB/, /24 MiB/],
      ['file-frame-invalid', /无法读取或保存文件/, /Could not read or save/],
      ['file-metadata-invalid', /无法读取或保存文件/, /Could not read or save/],
      ['file-protocol-invalid', /无法读取或保存文件/, /Could not read or save/],
      ['file-read-failed', /无法读取或保存文件/, /Could not read or save/],
      ['file-write-failed', /无法读取或保存文件/, /Could not read or save/]
    ]
    try {
      for (const [code, zh, en] of cases) {
        expect(hasSafeErrorDiagnostic(code)).toBe(false)
        setLocale('zh-CN')
        const zhText = materialErrorMessage(code)
        expect(zhText).toMatch(zh)
        expect(zhText).not.toContain(code)
        setLocale('en-US')
        const enText = materialErrorMessage(code)
        expect(enText).toMatch(en)
        expect(enText).not.toContain(code)
      }
      expect(hasSafeErrorDiagnostic('drop-file-limit')).toBe(true)
    } finally {
      setLocale('zh-CN')
    }
  })

  it('shows the missing field on the affected BOM row and clears it on a fresh decision', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const view = materialSessionView(service.workspace)
    mocks.computation.run.mockImplementation(async (run) => ({ ...completedView(), id: run.id }))
    const auto = vi
      .spyOn(service.application, 'autoApply')
      .mockResolvedValueOnce({
        outcome: 'blocked',
        checked: 2,
        reason: 'missing-evidence',
        field: 'power'
      })
      .mockResolvedValueOnce({
        outcome: 'blocked',
        checked: 2,
        reason: 'ambiguous-core',
        field: 'value'
      })
    try {
      await page.get('textarea[aria-label="BOM 文本输入"]').setValue('10kΩ 0603')
      const submit = page.findAll('button').find((button) => button.text() === '批量匹配')!
      await submit.trigger('click')
      await vi.waitFor(() => expect(view.bomNotice.value).toContain('额定功率未知'))
      expect(bom.get('.bom-warning').text()).toContain('额定功率未知')
      await submit.trigger('click')
      await vi.waitFor(() => expect(view.bomNotice.value).toContain('请确认单位'))
      expect(bom.get('.bom-warning').text()).toContain('请确认单位')
      expect(bom.text()).not.toContain('额定功率未知')
    } finally {
      auto.mockRestore()
    }
  })

  it('isolates per-row BOM pending reasons across a 3-row batch, clears only the retried row, supports bilingual text, and separates selected DCR warnings', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const view = materialSessionView(service.workspace)
    mocks.computation.run.mockImplementation(async (run) => ({ ...completedView(), id: run.id }))
    const auto = vi
      .spyOn(service.application, 'autoApply')
      .mockResolvedValueOnce({ outcome: 'blocked', checked: 1, reason: 'zero-dcr' })
      .mockResolvedValueOnce({ outcome: 'blocked', checked: 1, reason: 'voltage-required' })
      .mockResolvedValueOnce({
        outcome: 'blocked',
        checked: 2,
        reason: 'missing-evidence',
        field: 'power'
      })
    try {
      await page
        .get('textarea[aria-label="BOM 文本输入"]')
        .setValue('1uH DCR 100mΩ\n100nF 0603 X7R\n10kΩ 0603 1%')
      const submit = page.findAll('button').find((button) => button.text() === '批量匹配')!
      await submit.trigger('click')
      await vi.waitFor(() => expect(view.bomNotice.value).toContain('请核实器件库中的零直流电阻'))

      const rowWarnings = () => bom.findAll('.bom-warning').map((el) => el.text())
      expect(rowWarnings()).toEqual([
        '请核实器件库中的零直流电阻',
        '请先确认所需耐压',
        '额定功率未知，请核实'
      ])

      // Single-row retry on row 1 clears only row 1's pending reason while preserving rows 0 and 2.
      const secondRowId = service.workspace.current.rows[1].id
      bom.vm.$emit('run-row', secondRowId)
      await vi.waitFor(() => expect(rowWarnings()).toHaveLength(2))
      expect(rowWarnings()).toEqual(['请核实器件库中的零直流电阻', '额定功率未知，请核实'])

      // Switch to English: verify bilingual readability on the retained per-row reasons.
      setLocale('en-US')
      await flushPromises()
      expect(rowWarnings()).toEqual([
        'Review the zero DCR in the catalog',
        'Rated power is unknown. Check the specification.'
      ])

      // Selected row carrying a catalog 0 Ω DCR shows the source DCR warning rather than the blocked pending reason.
      const firstRowId = service.workspace.current.rows[0].id
      await service.workspace.update((doc) => ({
        ...doc,
        rows: doc.rows.map((row) =>
          row.id !== firstRowId
            ? row
            : {
                ...row,
                selection: {
                  userSelection: 'selected',
                  trust: 'unverified',
                  manual: true,
                  reason: 'manual zero-DCR review',
                  fact: {
                    identity: 'catalog:zero-dcr-selected',
                    source: 'catalog-local',
                    parameterSupport: 'supported',
                    evidence: {},
                    entry: {
                      partNumber: 'COIL-ZERO-SEL',
                      manufacturer: 'Test',
                      category: 'inductor',
                      series: 'SWPA',
                      description: '1uH 0Ω',
                      keywords: [],
                      specs: { inductance: '1uH', dcr: '0 Ω' },
                      catalogInductorFacts: { dcrOhm: 0 }
                    }
                  }
                }
              }
        )
      }))
      await flushPromises()
      expect(rowWarnings()[0]).toContain('Catalog records 0 Ω DC resistance')
      expect(rowWarnings()[0]).not.toBe('Review the zero DCR in the catalog')
      setLocale('zh-CN')
      await flushPromises()
      expect(rowWarnings()[0]).toContain('器件库记录的直流电阻为 0 Ω')
    } finally {
      setLocale('zh-CN')
      auto.mockRestore()
    }
  })

  it('reports incomplete mixed BOM work and retries without duplicating physical rows', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const view = materialSessionView(service.workspace)
    const choose = vi.spyOn(service.files, 'choose').mockResolvedValueOnce(await fileResult())
    const autoApply = vi.spyOn(service.application, 'autoApply')
    const settings = useDesktopSettingsStoreWithOut()
    const oldRevision = settings.recommendationRevision
    try {
      bom.vm.$emit('import-file', null)
      await vi.waitFor(() => expect(view.bomNotice.value).toContain('已导入 1 行'))
      const imported = service.workspace.current.rows[0]
      const raw = '  1kΩ 0603 ±1%  '
      await page.get('textarea[aria-label="BOM 文本输入"]').setValue(raw + '\n\n' + raw)
      const submit = page.findAll('button').find((button) => button.text() === '批量匹配')!
      let first = true
      mocks.computation.run.mockImplementation(async (run) => {
        if (first) {
          first = false
          settings.recommendationRevision = oldRevision + 1
        }
        return {
          ...completedView(),
          id: run.id,
          complete: run.input.kind === 'bom' && run.input.input.context === 'FULL_BOM_ROW'
        }
      })
      await submit.trigger('click')
      await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(3))
      await vi.waitFor(() => expect(view.activeActions.value).toBe(0))

      const rows = service.workspace.current.rows
      expect(rows.map((row) => [row.entry, row.source.rowNumber, row.lastRun?.state])).toEqual([
        ['import', 2, 'partial'],
        ['bom', 1, 'completed'],
        ['bom', 3, 'completed']
      ])
      expect(rows[0].id).toBe(imported.id)
      expect(new Set(rows.map((row) => row.id)).size).toBe(3)
      expect(rows.slice(1).map((row) => row.source.input)).toEqual([
        { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: raw } },
        { kind: 'bom', input: { context: 'FULL_BOM_ROW', text: raw } }
      ])
      expect(rows[0].selection).toBeNull()
      const notice = bom.get('.bom-notice').text()
      expect(notice).toContain('BOM 匹配未全部完成')
      expect(notice).toContain('完成 2、部分完成 1、受阻 0、失败 0、取消 0、未处理 0')
      expect(autoApply).not.toHaveBeenCalled()
      expect(rows.map((row) => row.lastRun?.summary.recommendationRevision)).toEqual([
        oldRevision,
        oldRevision,
        oldRevision
      ])
      expect(bom.findAll('.bom-status').map((status) => status.text())).toEqual([
        '部分完成',
        '已判定',
        '已判定'
      ])

      mocks.computation.run.mockImplementation(async (run) => ({ ...completedView(), id: run.id }))
      await submit.trigger('click')
      await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(6))
      await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
      expect(service.workspace.current.rows.map((row) => row.id)).toEqual(rows.map((row) => row.id))
      expect(service.workspace.current.rows.map((row) => row.lastRun?.state)).toEqual([
        'completed',
        'completed',
        'completed'
      ])
      expect(
        service.workspace.current.rows.map((row) => row.lastRun?.summary.recommendationRevision)
      ).toEqual([oldRevision + 1, oldRevision + 1, oldRevision + 1])
      expect(bom.get('.bom-notice').text()).toContain('已完成 2 行文本与 1 行导入 BOM 匹配')
    } finally {
      settings.recommendationRevision = oldRevision
      autoApply.mockRestore()
      choose.mockRestore()
    }
  })

  it('collapses only after successful matching with no newer draft, preserving the exact submitted text', async () => {
    const page = await mountPage()
    await openBomFiles(page)
    const view = materialSessionView(getMaterialService().workspace)
    const textarea = () => page.get<HTMLTextAreaElement>('textarea[aria-label="BOM 文本输入"]')
    const submit = () =>
      page
        .findAll('button')
        .find((button) => button.text() === '批量匹配')!
        .trigger('click')
    mocks.computation.run.mockImplementation(async (run) => ({ ...completedView(), id: run.id }))
    await textarea().setValue('  1kΩ 0603  ')
    await submit()
    await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
    expect(view.bomDraft.inputCollapsed).toBe(true)
    expect(view.bomDraft.text).toBe('  1kΩ 0603  ')
    await getMaterialService().application.clear()
    expect(view.bomDraft.inputCollapsed).toBe(false)
    expect(view.bomDraft.text).toBe('')
    const gate = deferred<void>()
    mocks.computation.run.mockImplementationOnce(async (run) => {
      await gate.promise
      return { ...completedView(), id: run.id }
    })
    await textarea().setValue('2kΩ 0603')
    await submit()
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(2))
    await textarea().setValue('New draft, exact text')
    gate.resolve()
    await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
    expect(view.bomDraft.inputCollapsed).toBe(false)
    expect(view.bomDraft.text).toBe('New draft, exact text')
    mocks.computation.run.mockRejectedValueOnce(new Error('synthetic failed'))
    await submit()
    await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
    expect(view.bomDraft.inputCollapsed).toBe(false)
    expect(view.bomDraft.text).toBe('New draft, exact text')
    const cancelled = deferred<void>()
    mocks.computation.run.mockImplementationOnce(async (run) => {
      await cancelled.promise
      return { ...completedView(), id: run.id }
    })
    await textarea().setValue('3kΩ 0603')
    await submit()
    const service = getMaterialService()
    await vi.waitFor(() => expect(service.workspace.current.jobs.some(job => job.state === 'running')).toBe(true))
    const running = service.workspace.current.jobs.find(job => job.state === 'running')!
    service.application.cancel(running.rowIds[0])
    cancelled.resolve()
    await vi.waitFor(() => expect(view.activeActions.value).toBe(0))
    expect(view.bomDraft.inputCollapsed).toBe(false)
    expect(view.bomDraft.text).toBe('3kΩ 0603')
    expect(service.workspace.current.jobs.at(-1)?.state).toBe('cancelled')
  })

  it('keeps the current file cancel feedback when an older BOM batch finishes its business work', async () => {
    const page = await mountPage()
    const bom = await openBomFiles(page)
    const service = getMaterialService()
    const gate = deferred<void>()
    mocks.computation.run.mockImplementationOnce(async (run) => {
      await gate.promise
      return { ...completedView(), id: run.id }
    })
    const choose = vi.spyOn(service.files, 'choose').mockResolvedValueOnce(null)
    await page.find('textarea[aria-label="BOM 文本输入"]').setValue('电阻 1kΩ')
    await page
      .findAll('button')
      .find((button) => button.text() === '批量匹配')!
      .trigger('click')
    await vi.waitFor(() => expect(mocks.computation.run).toHaveBeenCalledTimes(1))
    // The real upload control stays available while the batch is running.
    await page.find('[data-testid="bom-select-file"]').trigger('click')
    await flushPromises()
    expect(bom.text()).toContain('已取消导入')
    gate.resolve()
    await vi.waitFor(() => expect(service.workspace.current.rows).toHaveLength(1))
    await vi.waitFor(() =>
      expect(materialSessionView(service.workspace).activeActions.value).toBe(0)
    )
    expect(bom.text()).toContain('已取消导入')
    expect(bom.text()).not.toContain('已完成 1 行 BOM')
    expect(materialSessionView(service.workspace).bomError.value).toBe('')
    choose.mockRestore()
  })
}
