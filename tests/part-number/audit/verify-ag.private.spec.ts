import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'fs'
// V2 验证直接使用版本化静态规则定义，无全局注册副作用。
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { fixtureFile, fixtureOut } from './crosscheck-fixtures'
import { runMaterialBusiness } from '../support/historical-material-business'

// 历史数据仅在显式私有回放中读取；缺失或字节变化必须失败。
describe('verify AG rule support（受控证据归档）', () => {
  it('parsePartNumber on AG codes', () => {
    const items = JSON.parse(readFileSync(fixtureFile('ag_codes.json'), 'utf-8')) as Array<{ rownum: number; pn: string }>
    const out: any[] = []
    for (const it of items) {
      let parsed = false
      let reason = ''
      try {
        const r = parsePartNumber(it.pn, 'resistor' as any)
        parsed = !!r && Array.isArray(r) ? r.length > 0 : !!r
        if (!parsed) reason = 'parsePartNumber 返回空'
      } catch (e: any) {
        reason = '异常: ' + (e?.message || String(e))
      }
      out.push({ rownum: it.rownum, pn: it.pn, parsed, reason })
    }
    writeFileSync(fixtureOut('ag_parse_out.json'), JSON.stringify(out, null, 2), 'utf-8')
    const ok = out.filter((o) => o.parsed).length
    console.log(`AG 解析验证: ${out.length} 条, 成功 ${ok} 条`)
    for (const o of out.filter((x) => !x.parsed)) {
      console.log('  NOT PARSED', o.rownum, o.pn, o.reason)
    }
    // 回归基线：数据集内全部 AG 编码均可被 AG 规则解析
    expect(out.length).toBe(10)
    expect(ok).toBe(out.length)
  })

  it('以原始 desc 经实际业务链生成候选，并独立核对 AG PN 预期', async () => {
    const items = JSON.parse(readFileSync(fixtureFile('ag_codes.json'), 'utf-8')) as Array<{
      rownum: number
      pn: string
      desc: string
    }>
    const observed: Array<{rownum: number; pn: string; desc: string; candidates: string[]}> = []

    for (const item of items) {
      // 唯一业务输入是描述原文；pn 只在结果产生后作为独立预期比较。
      const result = await runMaterialBusiness({kind:'text', text:item.desc}, [])
      const candidatePns = result.decisions.map(decision => decision.fact.entry.partNumber)
      expect(result.view.inputEvidence.inputIntent).toMatchObject({raw:item.desc})
      expect(result.view.inputEvidence.sourcePartNumbers).toEqual([])
      expect(candidatePns, `ag_codes.json#${item.rownum} | desc=${item.desc} | expected PN=${item.pn}`)
        .toContain(item.pn)
      observed.push({rownum:item.rownum, pn:item.pn, desc:item.desc, candidates:candidatePns})
    }

    expect(observed).toHaveLength(10)
    writeFileSync(fixtureOut('ag_description_candidates.json'), JSON.stringify(observed, null, 2), 'utf-8')
  })
})
