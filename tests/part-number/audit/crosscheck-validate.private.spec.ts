/**
 * 料号解析验证（仅校验 封装 / 精度 / 阻值 三维度）
 *
 * 通用脚本：分别验证任意「料号/描述」工作表（当前用于 other_单独.xlsx 与 GaintOhm_单独.xlsx）。
 * 逻辑（复用工作簿交叉核对场景一：料号 → 料号解析 → 与描述比对）：
 *   料号 → parsePartNumber('resistor') 解析出 封装/精度/阻值（actual）
 *   描述 → extractResistorSpec 解析出 封装/精度/阻值（expected）
 *   仅比对 封装 / 精度 / 阻值 三个维度，报告不一致。
 *
 * 输入为 JSON 中间文件（避免描述含逗号/引号导致的 CSV 切分歧义）。
 * 料号未匹配任何规则 → 结论「料号未解析(规则未覆盖)」。
 * 合并料号（含 / 或空格）→ 取首段参与料号解析，结论备注。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { test, expect } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { extractResistorSpec } from '@/features/materials/part-number/categories/resistor'
import { fixtureFile, fixtureOut } from './crosscheck-fixtures'

interface InputRow { pn: string; desc: string; brand?: string }

function resistanceToOhm(s?: string): number {
  if (!s) return NaN
  // mΩ(毫欧) 与 MΩ(兆欧) 必须区分大小写，否则 MΩ 会被误判为毫欧
  if (/mΩ/.test(s)) {
    const m = s.match(/([\d.]+)\s*mΩ/)
    return m ? parseFloat(m[1]) / 1000 : NaN
  }
  if (/MΩ/.test(s)) {
    const m = s.match(/([\d.]+)\s*MΩ/)
    return m ? parseFloat(m[1]) * 1e6 : NaN
  }
  if (/kΩ/i.test(s)) {
    const m = s.match(/([\d.]+)\s*kΩ/i)
    return m ? parseFloat(m[1]) * 1e3 : NaN
  }
  if (/Ω/i.test(s)) {
    const m = s.match(/([\d.]+)\s*Ω/i)
    return m ? parseFloat(m[1]) : NaN
  }
  return NaN
}
function tolNorm(s?: string): string {
  return (s || '').replace(/±/g, '').replace(/\s+/g, '').toLowerCase()
}
/** 提取封装 EIA 码（取前 4 位数字段） */
function pkgCode(s?: string): string {
  if (!s) return ''
  const m = s.match(/(\d{4})/)
  return m ? m[1] : s.split(/\s|（|\(/)[0]?.trim() || ''
}
function near(a: number, b: number, rel = 0.01): boolean {
  if (a === b) return true
  if (a === 0 || b === 0) return a === b
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) <= rel
}
function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`
  return v
}

/** 一张表的校验汇总（供断言基线使用） */
interface ValidateSummary {
  total: number
  parsed: number
  unparsed: number
  descFail: number
  consistent: number
  pkgBad: number
  tolBad: number
  rBad: number
  mismatchRows: number
  /** 阻值不一致行的料号（按输入顺序） */
  mismatchedPns: string[]
}

interface Row {
  料号: string
  描述: string
  品牌: string
  料号可解析: string
  解析封装: string
  解析精度: string
  解析阻值: string
  描述封装: string
  描述精度: string
  描述阻值: string
  封装一致: string
  精度一致: string
  阻值一致: string
  结论: string
}

function validateSheet(label: string, jsonPath: string, outCsv: string): ValidateSummary {
  const inputs: InputRow[] = JSON.parse(readFileSync(jsonPath, 'utf-8'))

  const out: Row[] = []
  const mismatchedPns: string[] = []
  let parsed = 0, unparsed = 0, descFail = 0, consistent = 0, mismatchRows = 0
  let pkgBad = 0, tolBad = 0, rBad = 0, combined = 0

  for (const { pn, desc, brand } of inputs) {
    const isCombined = /[\/\s]/.test(pn)
    if (isCombined) combined++
    const pnForParse = pn.split(/[\/\s]/)[0]

    const parsed0 = parsePartNumber(pnForParse, 'resistor')
    const dSpec = extractResistorSpec(desc)

    const pmap: Record<string, string> = {}
    let parseOK = false
    if (parsed0) {
      parseOK = true
      for (const p of parsed0.params) pmap[p.name] = p.value
    }

    const parsedR = parseOK ? resistanceToOhm(pmap['阻值']) : NaN
    const parsedPkg = parseOK ? pkgCode(pmap['封装']) : ''
    const parsedTol = parseOK ? tolNorm(pmap['精度']) : ''
    const descR = dSpec ? dSpec.resistance : NaN
    const descPkg = dSpec ? dSpec.package_ || '' : ''
    const descTol = dSpec ? tolNorm(dSpec.tolerance) : ''

    const mPkg = parseOK && !!dSpec ? (parsedPkg === descPkg ? 'Y' : 'N') : ''
    const mTol = parseOK && !!dSpec ? (parsedTol === descTol ? 'Y' : 'N') : ''
    const mR = parseOK && !!dSpec ? (near(parsedR, descR) ? 'Y' : 'N') : ''

    let conclusion = ''
    if (!parseOK) {
      conclusion = '料号未解析(规则未覆盖)'
      unparsed++
    } else if (!dSpec) {
      conclusion = '描述无法解析'
      descFail++
    } else {
      const bad: string[] = []
      if (mPkg === 'N') { bad.push('封装'); pkgBad++ }
      if (mTol === 'N') { bad.push('精度'); tolBad++ }
      if (mR === 'N') { bad.push('阻值'); rBad++; mismatchedPns.push(pn) }
      if (bad.length === 0) { conclusion = '一致'; consistent++ }
      else { conclusion = `不一致:${bad.join('/')}`; mismatchRows++ }
    }
    if (isCombined && parseOK) conclusion += '（合并料号取首段）'

    if (parseOK) parsed++
    out.push({
      料号: pn, 描述: desc, 品牌: brand || '',
      料号可解析: parseOK ? 'Y' : 'N',
      解析封装: parseOK ? (pmap['封装'] || '') : '',
      解析精度: parseOK ? (pmap['精度'] || '') : '',
      解析阻值: parseOK ? (pmap['阻值'] || '') : '',
      描述封装: descPkg, 描述精度: dSpec ? (dSpec.tolerance || '') : '',
      描述阻值: dSpec ? `${dSpec.resistance}Ω` : '',
      封装一致: mPkg, 精度一致: mTol, 阻值一致: mR, 结论: conclusion
    })
  }

  const header = ['料号','描述','品牌','料号可解析','解析封装','解析精度','解析阻值','描述封装','描述精度','描述阻值','封装一致','精度一致','阻值一致','结论']
  const lines = [header.join(',')]
  for (const o of out) lines.push(header.map((h) => csvCell((o as any)[h])).join(','))
  mkdirSync(resolve(outCsv, '..'), { recursive: true })
  writeFileSync(outCsv, '﻿' + lines.join('\n'), 'utf-8')

  console.log(`\n========== ${label} 料号解析验证（仅 封装/精度/阻值）==========`)
  console.log('校验总行数:', inputs.length)
  console.log('合并料号(含 / 或空格):', combined)
  console.log('料号可解析:', parsed, `(${(parsed / inputs.length * 100).toFixed(1)}%)`)
  console.log('料号未解析(规则未覆盖):', unparsed)
  console.log('描述无法解析:', descFail)
  console.log('三维度完全一致:', consistent)
  console.log('--- 字段不一致明细 ---')
  console.log('  封装不一致:', pkgBad)
  console.log('  精度不一致:', tolBad)
  console.log('  阻值不一致:', rBad)
  console.log('  不一致行数(任一维度):', mismatchRows)
  console.log('明细 CSV ->', outCsv)

  return {
    total: inputs.length, parsed, unparsed, descFail, consistent,
    pkgBad, tolBad, rBad, mismatchRows, mismatchedPns
  }
}

// 历史数据仅在显式私有回放中读取；缺失或字节变化必须失败。
test('validate other_单独 (封装/精度/阻值)', () => {
  const s = validateSheet('other_单独', fixtureFile('other.json'), fixtureOut('other-validate-detail.csv'))
  expect(s.total).toBe(1422)
  expect(s.parsed).toBe(s.total) // 料号 100% 可解析
  expect(s.descFail).toBe(0)
  expect(s.pkgBad).toBe(0)
  expect(s.tolBad).toBe(0)
  expect(s.rBad).toBe(0)
})

test('validate GaintOhm_单独 (封装/精度/阻值)', () => {
  const s = validateSheet('GaintOhm_单独', fixtureFile('gaintOhm.json'), fixtureOut('gaintOhm-validate-detail.csv'))
  expect(s.total).toBe(740)
  expect(s.parsed).toBe(s.total)
  expect(s.descFail).toBe(0)
  expect(s.pkgBad).toBe(0)
  expect(s.tolBad).toBe(0)
  // 2 条已知源数据矛盾（料号列与描述列互相矛盾，待产品/数据侧确认以哪列为准）：
  //   GR0201F16KTBG00 料号 16K(16kΩ) vs 描述 16K9(16.9kΩ)
  //   GR0201F73KTBG00 料号 73K(73kΩ) vs 描述 ...RC0201FR-073K24L_3.24KΩ...
  // 数据集修正后需同步更新本基线。
  expect(s.rBad).toBe(2)
  expect(s.mismatchedPns).toEqual(['GR0201F16KTBG00', 'GR0201F73KTBG00'])
})
