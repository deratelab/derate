import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'fs'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
import { fixtureFile, fixtureOut } from './crosscheck-fixtures'
import { generatedResistorPn, runMaterialBusiness } from '../support/historical-material-business'

// 历史数据仅在显式私有回放中读取；缺失或字节变化必须失败。
describe('regen gr pn from description（受控证据归档）', () => {
  it('recompute grPn for 根据描述更新料号 rows', () => {
    const items = JSON.parse(readFileSync(fixtureFile('bclass_regen.json'), 'utf-8')) as Array<{
      rownum: number
      pn: string
      desc: string
      field: string
    }>
    const out: Array<{
      rownum: number
      pn: string
      desc: string
      field: string
      tolerance: string | null
      regenGrPn: string | null
      note: string
    }> = []
    for (const it of items) {
      const spec = extractResistorSpec(it.desc)
      let grPn: string | null = null
      let note = ''
      if (spec) {
        // 重生料号只需 GR 规则编码；功率不参与 RuleCore 生成。
        grPn = generatedResistorPn('GR', {
          package: spec.package_,
          resistanceOhm: spec.resistance,
          tolerance: spec.tolerance
        })
        if (!grPn) note = 'GR RuleCore 无候选'
      } else {
        note = 'extractResistorSpec 解析失败'
      }
      out.push({
        rownum: it.rownum,
        pn: it.pn,
        desc: it.desc,
        field: it.field,
        tolerance: spec?.tolerance ?? null,
        regenGrPn: grPn,
        note,
      })
    }
    writeFileSync(fixtureOut('bclass_regen_out.json'), JSON.stringify(out, null, 2), 'utf-8')
    const ok = out.filter((o) => o.regenGrPn).length
    console.log(`重生完成: ${out.length} 条, 成功 ${ok} 条`)
    for (const o of out.filter((x) => !x.regenGrPn)) {
      console.log('  FAIL', o.rownum, o.pn, o.note)
    }
    // 此测试只覆盖当前描述到 GR 编码器的可生成性；与下方真实业务候选对照分开。
    expect(out.length).toBe(56)
    expect(ok).toBe(56)
    expect(out.filter((item) => item.regenGrPn === null)).toEqual([])
  })

  it('把原始描述送入实际业务链，并要求候选包含独立 PN 预期', async () => {
    const items = JSON.parse(readFileSync(fixtureFile('bclass_regen.json'), 'utf-8')) as Array<{
      rownum: number
      pn: string
      desc: string
      field: string
    }>
    const observed: Array<{
      rownum:number; pn:string; desc:string; candidates:string[]; coreValue:number|null; request:boolean
    }> = []

    for (const item of items) {
      // desc 是唯一输入；pn 只作为独立的字符串预期，不用于推导任何请求字段。
      const result = await runMaterialBusiness({kind:'text', text:item.desc}, [])
      const candidatePns = result.decisions.map(decision => decision.fact.entry.partNumber).sort()
      expect(result.view.inputEvidence.inputIntent, `bclass_regen.json#${item.rownum}`)
        .toMatchObject({raw:item.desc})
      // 描述可能自带来源 PN；不能把当前未识别该 PN 的行为固化为“必须为空”。

      observed.push({
        rownum:item.rownum,
        pn:item.pn,
        desc:item.desc,
        candidates:candidatePns,
        coreValue:result.view.request?.coreValue ?? null,
        request:result.view.request !== null
      })
    }

    expect(items).toHaveLength(56)
    writeFileSync(fixtureOut('bclass_description_candidates.json'), JSON.stringify(observed, null, 2), 'utf-8')
    const mismatches = observed
      .filter(row => !row.candidates.includes(row.pn))
      .map(({rownum,pn,desc,candidates,coreValue,request})=>({rownum,pn,desc,candidates,coreValue,request}))
    // Known disagreements remain ordinary failures. The aggregate assertion reports every row
    // without deriving input fields from PN or turning source conflicts into passing baselines.
    expect(mismatches, 'desc-derived candidates must contain every independent PN expected').toEqual([])
  })
})
