/**
 * 规格匹配选型 反向验证（描述 → 料号，与表中料号对比）
 *
 * 逻辑（复用规格匹配选型面板管线）：
 *   描述 → extractResistorSpec 解析出 封装/精度/阻值
 *        → matchResistor 生成 规格匹配选型输出料号 grPn
 *   将 grPn 与表中「料号」列逐行比对（按 系列前缀/封装/精度/阻值码/包装码 分解定位不一致）。
 *
 * 说明：表中料号含 GR(工业级)/AG(车规级) 两种系列，而描述文本本身不含系列信息
 *      （与面板行为一致：系列由下拉选择，不拼入描述）。故以表中料号前缀作为
 *      「用户所选系列」输入，隔离验证 封装/精度/阻值 → 料号 的编码正确性。
 *      若后续面板需对任意描述自动识别系列，应另作处理。
 */
import { readFileSync, writeFileSync } from 'fs'
import { test, expect } from 'vitest'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
import { formatOhm } from '@/shared/units/component-units'
import { fixtureFile, fixtureOut } from './crosscheck-fixtures'
import { generatedResistorPn } from '../support/historical-material-business'

interface InputRow { pn: string; desc: string; brand?: string }

// 料号结构：(GR|AG)(size4)(tol1)(valCode)(pkg TB/TA/T5/T4)G00
const PN_RE = /^(GR|AG)(\d{4})([DFGJK])(\d+[RKM]?\d*)(TB|TA|T5|T4)G00$/i

function seriesOf(pn: string): 'GR' | 'AG' {
  return /^AG/i.test(pn) ? 'AG' : 'GR'
}

interface OutRow {
  料号: string
  描述: string
  品牌: string
  描述可解析: string
  解析封装: string
  解析精度: string
  解析阻值: string
  输出料号: string
  封装一致: string
  精度一致: string
  阻值一致: string
  包装码一致: string
  整体一致: string
  结论: string
}

// 历史数据仅在显式私有回放中读取；缺失或字节变化必须失败。
test('spec-match: 描述→料号 vs 表中料号 (GaintOhm_单独)', () => {
  const inputs: InputRow[] = JSON.parse(readFileSync(fixtureFile('gaintOhm.json'), 'utf-8'))

  const out: OutRow[] = []
  let parsed = 0, unparsed = 0, consistent = 0, mismatch = 0
  let sizeBad = 0, tolBad = 0, rBad = 0, pkgBad = 0, fmtBad = 0

  for (const { pn, desc, brand } of inputs) {
    const spec = extractResistorSpec(desc)
    if (!spec) {
      unparsed++
      out.push({
        料号: pn, 描述: desc, 品牌: brand || '', 描述可解析: 'N',
        解析封装: '', 解析精度: '', 解析阻值: '', 输出料号: '',
        封装一致: '', 精度一致: '', 阻值一致: '', 包装码一致: '', 整体一致: '',
        结论: '描述无法解析'
      })
      continue
    }
    parsed++

    // 以表中系列前缀作为「用户所选系列」输入（面板系列下拉）
    const series = seriesOf(pn)
    const grPn = generatedResistorPn(series, {
      package: spec.package_,
      resistanceOhm: spec.resistance,
      tolerance: spec.tolerance
    }) ?? ''

    const tbl = pn.match(PN_RE)
    const gen = grPn.match(PN_RE)

    let sizeOK = '', tolOK = '', rOK = '', pkgOK = '', cons = false, conclusion = ''
    if (!grPn) {
      conclusion = '规格匹配无输出'
    } else if (!tbl) {
      fmtBad++
      conclusion = '表中料号格式异常(无法分解)'
    } else if (!gen) {
      conclusion = '生成料号格式异常'
    } else {
      sizeOK = tbl[2] === gen[2] ? 'Y' : 'N'
      tolOK  = tbl[3] === gen[3] ? 'Y' : 'N'
      rOK    = tbl[4] === gen[4] ? 'Y' : 'N'
      pkgOK  = tbl[5] === gen[5] ? 'Y' : 'N'
      cons = sizeOK === 'Y' && tolOK === 'Y' && rOK === 'Y' && pkgOK === 'Y'
      if (cons) conclusion = '一致'
      else {
        const bad: string[] = []
        if (sizeOK === 'N') { bad.push('封装'); sizeBad++ }
        if (tolOK === 'N') { bad.push('精度'); tolBad++ }
        if (rOK === 'N') { bad.push('阻值'); rBad++ }
        if (pkgOK === 'N') { bad.push('包装码'); pkgBad++ }
        conclusion = `不一致:${bad.join('/')}`
        mismatch++
      }
    }
    if (cons) consistent++

    out.push({
      料号: pn, 描述: desc, 品牌: brand || '', 描述可解析: 'Y',
      解析封装: spec.package_ || '',
      解析精度: spec.tolerance || '',
      解析阻值: `${formatOhm(spec.resistance)}`,
      输出料号: grPn,
      封装一致: sizeOK, 精度一致: tolOK, 阻值一致: rOK, 包装码一致: pkgOK,
      整体一致: cons ? 'Y' : 'N',
      结论: conclusion
    })
  }

  const header = ['料号','描述','品牌','描述可解析','解析封装','解析精度','解析阻值','输出料号','封装一致','精度一致','阻值一致','包装码一致','整体一致','结论']
  const lines = [header.join(',')]
  for (const o of out) lines.push(header.map((h) => {
    const v = (o as any)[h]
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  }).join(','))
  const outCsv = fixtureOut('gaintOhm-specmatch-detail.csv')
  writeFileSync(outCsv, '﻿' + lines.join('\n'), 'utf-8')

  console.log('\n========== GaintOhm_单独 规格匹配选型验证（描述→料号 vs 表中料号）==========')
  console.log('校验总行数:', inputs.length)
  console.log('描述可解析:', parsed, '  描述无法解析:', unparsed)
  console.log('规格匹配输出料号 与 表中料号 整体一致:', consistent)
  console.log('不一致行数(任一维度):', mismatch)
  console.log('--- 维度不一致明细 ---')
  console.log('  封装不一致:', sizeBad)
  console.log('  精度不一致:', tolBad)
  console.log('  阻值不一致:', rBad)
  console.log('  包装码不一致:', pkgBad)
  console.log('  表中料号格式异常:', fmtBad)
  console.log('明细 CSV ->', outCsv)

  // 回归基线（历史归档数据集驱动；数据集或解析语义变化时需显式更新）
  expect(inputs.length).toBe(740)
  expect(parsed).toBe(740)
  expect(unparsed).toBe(0)
  expect(fmtBad).toBe(0)
  expect(consistent).toBe(738)
  // 2 条不一致与「料号列 vs 描述列 源数据矛盾」一致（见 crosscheck-validate 同名基线）
  expect(mismatch).toBe(2)
})
