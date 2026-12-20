/**
 * 工作簿交叉核对：表(GaintOhm 料号/描述) ↔ 料号解析/规格匹配工具
 *
 * 场景一(料号正向)：料号 → parsePartNumber('resistor') 解析 → 与表中「描述」解析出的规格比对
 * 场景二：描述 → 原始编码候选＋统一功率判定 → 与表中「料号」比对。
 * （other 表不参与，符合用户要求）
 */
import { readFileSync } from 'fs'
import { test, expect } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
import { formatOhm, formatFractionalPower, parsePower } from '@/shared/units/component-units'
import { decodePn, encodePn, oraclePower, readDescObservation } from './pn-oracle'
import { fixtureFile, fixtureOut } from './crosscheck-fixtures'
import { generateResistorRule, materialGrRule } from '../support/historical-material-business'
import { understandBusinessForm } from '@/features/materials/part-number/input-understanding'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { generatedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'

const CSV = fixtureFile('gaintOhm.csv')

// ── 解析工具（与服务端产出对齐，仅用于比对） ──
function resistanceToOhm(s?: string): number {
  if (!s) return NaN
  if (/mΩ/.test(s)) {
    const m = s.match(/([\d.]+)\s*mΩ/)
    return m ? parseFloat(m[1]) / 1000 : NaN
  }
  if (/MΩ/.test(s)) {
    const m = s.match(/([\d.]+)\s*MΩ/)
    return m ? parseFloat(m[1]) * 1e6 : NaN
  }
  if (/kΩ/.test(s)) {
    const m = s.match(/([\d.]+)\s*kΩ/)
    return m ? parseFloat(m[1]) * 1e3 : NaN
  }
  if (/Ω/.test(s)) {
    const m = s.match(/([\d.]+)\s*Ω/)
    return m ? parseFloat(m[1]) : NaN
  }
  return NaN
}

function tolNorm(s?: string): string {
  return (s || '').replace(/±/g, '').replace(/\s+/g, '').toLowerCase()
}
function pkgCode(s?: string): string {
  return (s || '').split(/\s|（|\(/)[0]?.trim() || ''
}
function near(a: number, b: number, rel = 0.01): boolean {
  if (a === b) return true
  if (a === 0 || b === 0) return a === b
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) <= rel
}

interface FwdExc {
  场景: string
  料号: string
  描述: string
  字段: string
  期望值_来自描述: string
  实际值_来自料号解析: string
  差异原因: string
}
interface RevExc {
  场景: string
  描述: string
  料号_期望: string
  规格匹配输出料号_grPn: string
  库内料号: string
  差异原因: string
}

// 独立预期只读工作簿和测试侧冻结的 GR/AG 规则。反向编码的参数只来自描述。
// CSV 三种非标准单位写法超出了独立读码器的词表，按原文逐项补充，禁止从 PN 反推。
const literalOhms = new Map([
  ['137Kohmohm', 137000], ['360KRΩ', 360000], ['1MRΩ', 1000000]
])

// 额定值 → 本表中明确超出该额定值的需求。按分数逐项核对，不调用生产功率判定。
const excessPower: Record<string, string[]> = {
  '1/20W': ['1/16W', '1/10W'],
  '1/10W': ['1/8W', '1/5W'],
  '1/8W': ['1/4W'],
  '1/4W': ['1/2W'],
  '1/3W': ['1/2W', '1W']
}

function workbookExceptions(rows: { pn: string; desc: string }[]) {
  const forward: string[][] = []
  const reverse: string[][] = []
  for (const { pn, desc } of rows) {
    const part = decodePn(pn)
    const observation = readDescObservation(desc)
    const { size } = observation
    const ohms = observation.ohm ?? [...literalOhms].find(([token]) => desc.includes(token))?.[1]
    if (!part || !size || ohms == null) throw new Error("独立预期缺少规格：" + pn + ' ' + desc)
    const tolerance = observation.tolerance ?? '±1%'
    const watts = desc.match(/(\d+(?:\/\d+|\.\d+)?)\s*W\b/i)?.[1]
    const required = watts ? (watts === '0.5' ? '1/2W' : watts + 'W') : oraclePower(size, ohms)
    const rated = oraclePower(part.size, part.resistance)
    const fields = [
      ['封装', size, part.size],
      ['阻值', String(ohms), String(part.resistance)],
      ['精度', tolerance, part.tolText],
      ['功率', required, rated]
    ]
    for (const [field, target, actual] of fields) {
      if (target !== actual) {
        forward.push([pn, desc, field, target, actual, '料号解析' + field + '与描述不一致'])
      }
    }

    const candidate = encodePn({ series: 'GR', size, resistance: ohms, tolText: tolerance })
    if (!candidate) {
      reverse.push([pn, desc, '场景二-规格匹配无结果', '', 'RuleCore 无候选（如不支持的精度编码或有损阻值码）'])
    } else {
      const available = oraclePower(size, ohms)
      if (excessPower[available]?.includes(required)) {
        reverse.push([pn, desc, '场景二-功率不足', candidate, 'power < required (' + available + ' / ' + required + ')'])
      } else if (candidate !== pn) {
        reverse.push([pn, desc, '场景二-料号不匹配', candidate, 'RuleCore 生成的 GR 料号与表中料号不一致'])
      }
    }
  }
  return { forward, reverse }
}

// 历史数据仅在显式私有回放中读取；缺失或字节变化必须失败。
test('workbook crosscheck GaintOhm vs 料号解析/规格匹配', () => {
  const outCsv = fixtureOut('crosscheck-exceptions.csv')
  const raw = readFileSync(CSV, 'utf-8').replace(/^\uFEFF/, '').trim().split('\n')
  const rows = raw.slice(1).map((l) => {
    // 简单 CSV：pn,desc（GaintOhm 描述无逗号，按首逗号切分）
    const idx = l.indexOf(',')
    return { pn: l.slice(0, idx).trim(), desc: l.slice(idx + 1).trim() }
  })

  const fwd: FwdExc[] = []
  const rev: RevExc[] = []

  for (const { pn, desc } of rows) {
    // ── 场景一：料号 → 料号解析 → 比对描述 ──
    const parsed = parsePartNumber(pn, 'resistor')
    if (!parsed) {
      fwd.push({
        场景: '场景一-料号解析失败',
        料号: pn,
        描述: desc,
        字段: '解析结果',
        期望值_来自描述: '(描述可解析)',
        实际值_来自料号解析: 'parsePartNumber 返回 null',
        差异原因: '料号未被任何电阻规则匹配（非标准 GR 编码？）'
      })
    } else {
      const pmap: Record<string, string> = {}
      for (const p of parsed.params) pmap[p.name] = p.value
      const pnR = resistanceToOhm(pmap['阻值'])
      const pnPkg = pkgCode(pmap['封装'])
      const pnTol = tolNorm(pmap['精度'])
      const pnPwr = parsePower(pmap['功率'] || '')

      const dSpec = extractResistorSpec(desc)
      if (!dSpec) {
        fwd.push({
          场景: '场景一-描述无法解析',
          料号: pn,
          描述: desc,
          字段: '描述',
          期望值_来自描述: '(描述应可解析为电阻规格)',
          实际值_来自料号解析: 'extractResistorSpec 返回 null',
          差异原因: '表中描述无法被电阻规格解析器识别'
        })
      } else {
        if (!near(pnR, dSpec.resistance, 0.01)) {
          fwd.push(row1(pn, desc, '阻值', `${formatOhm(dSpec.resistance)} (${dSpec.resistance}Ω)`, `${pmap['阻值']} (${pnR}Ω)`, '料号解析阻值与描述不一致'))
        }
        if (pnPkg && dSpec.package_ && pnPkg !== dSpec.package_) {
          fwd.push(row1(pn, desc, '封装', dSpec.package_, pmap['封装'], '料号解析封装与描述不一致'))
        }
        if (pnTol && dSpec.tolerance && pnTol !== tolNorm(dSpec.tolerance)) {
          fwd.push(row1(pn, desc, '精度', dSpec.tolerance, pmap['精度'], '料号解析精度与描述不一致'))
        }
        if (pnPwr > 0 && dSpec.power > 0 && !near(pnPwr, dSpec.power, 0.05)) {
          fwd.push(row1(pn, desc, '功率', formatFractionalPower(dSpec.power), pmap['功率'], '料号解析功率与描述不一致'))
        }
      }
    }

    // ── 场景二：描述 → 规格匹配 → 比对料号 ──
    const spec = extractResistorSpec(desc)
    if (!spec) {
      rev.push({
        场景: '场景二-描述无法解析',
        描述: desc,
        料号_期望: pn,
        规格匹配输出料号_grPn: '',
        库内料号: '',
        差异原因: '描述无法解析为电阻规格，规格匹配无输入'
      })
      continue
    }
    const [candidate] = generateResistorRule('GR', {
      package: spec.package_ || '0402',
      resistanceOhm: spec.resistance,
      tolerance: spec.tolerance || '±1%'
    }).candidates
    if (!candidate) {
      rev.push({
        场景: '场景二-规格匹配无结果',
        描述: desc,
        料号_期望: pn,
        规格匹配输出料号_grPn: '',
        库内料号: '',
        差异原因: 'RuleCore 无候选（如不支持的精度编码或有损阻值码）'
      })
      continue
    }
    const outPn = candidate.partNumber
    const outstanding = understandBusinessForm({
      category: 'resistor',
      fields: {
        resistance: formatOhm(spec.resistance),
        package: spec.package_ || '0402',
        tolerance: spec.tolerance || '±1%',
        power: spec.power > 0 ? formatFractionalPower(spec.power) : '',
        voltage: '',
        raw: ''
      }
    })
    const pool = outstanding.request
      ? evaluateBusinessPool({
          request: outstanding.request,
          mode: 'spec',
          facts: [generatedBusinessFact(candidate, materialGrRule.identity)],
          policy: createAllEnabledPolicySnapshot(),
          preferredManufacturers: [],
          enumerationComplete: true
        })
      : null
    const decision = pool
      ?.page(0, 10)
      .find((entry) => entry.fact.source === 'rule-generated' && entry.fact.entry.partNumber === outPn)
    // P3 起原始生成不承担功率资格过滤。本对账仍须发现原有功率不足异常，
    // 直接消费 V2 统一判定原因，不在测试里复制数值比较或恢复生产过滤旁路。
    // 未知额定功率不伪造为「已满足」；此场景只对确认不足增加诊断。
    const powerReason = decision?.comparison.capabilityReasons.find(
      (reason) => reason.field === 'power' && reason.actual !== 'unknown'
    )
    if (!decision) {
      rev.push({
        场景: '场景二-规格匹配无结果',
        描述: desc,
        料号_期望: pn,
        规格匹配输出料号_grPn: outPn,
        库内料号: '',
        差异原因: 'V2 判定未返回该生成候选'
      })
      continue
    }
    if (powerReason) {
      rev.push({
        场景: '场景二-功率不足', 描述: desc, 料号_期望: pn,
        规格匹配输出料号_grPn: outPn, 库内料号: '',
        差异原因: `${powerReason.text} (${powerReason.actual} / ${powerReason.required})`
      })
      continue
    }
    const matched = outPn.toUpperCase() === pn.toUpperCase()
    if (!matched) {
      rev.push({
        场景: '场景二-料号不匹配',
        描述: desc,
        料号_期望: pn,
        规格匹配输出料号_grPn: outPn,
        库内料号: '',
        差异原因: 'RuleCore 生成的 GR 料号与表中料号不一致'
      })
    }
  }

  // 写出异常明细
  const lines = ['场景,料号,描述,字段,期望值_来自描述,实际值_来自料号解析,差异原因']
  for (const e of fwd) lines.push([e.场景, e.料号, e.描述, e.字段, e.期望值_来自描述, e.实际值_来自料号解析, e.差异原因].map(csvCell).join(','))
  lines.push('场景,描述,料号_期望,规格匹配输出料号_grPn,库内料号,差异原因,')
  for (const e of rev) lines.push([e.场景, e.描述, e.料号_期望, e.规格匹配输出料号_grPn, e.库内料号, e.差异原因, ''].map(csvCell).join(','))
  writeFileSyncSafe(outCsv, lines.join('\n'))

  console.log('=== 交叉核对结果 ===')
  console.log('校验总行数(GaintOhm):', rows.length)
  console.log('场景一(料号→描述) 异常:', fwd.length)
  console.log('  其中 料号解析失败:', fwd.filter((e) => e.场景 === '场景一-料号解析失败').length)
  console.log('  其中 描述无法解析:', fwd.filter((e) => e.场景 === '场景一-描述无法解析').length)
  console.log('  其中 字段不一致 :', fwd.filter((e) => e.场景 === '场景一-字段不一致').length)
  console.log('场景二(描述→料号) 异常:', rev.length)
  console.log('  其中 描述无法解析:', rev.filter((e) => e.场景 === '场景二-描述无法解析').length)
  console.log('  其中 规格匹配无结果:', rev.filter((e) => e.场景 === '场景二-规格匹配无结果').length)
  console.log('  其中 已生成但功率不足:', rev.filter((e) => e.场景 === '场景二-功率不足').length)
  console.log('  其中 料号不匹配 :', rev.filter((e) => e.场景 === '场景二-料号不匹配').length)
  console.log('异常明细 CSV ->', outCsv)

  // 回归基线（历史归档数据集驱动；数据集或解析语义变化时需显式更新）：
  // 场景一 = 料号解析 vs 描述（含功率/格式等严格比对），场景二 = 描述 → 规格匹配 vs 表中料号
  //
  // 2026-09-21 基线前移（缺陷修复的必然结果，非放宽阈值）：
  //   修复 `parseGenericResistance` 的 R 码前导分支后（'R' + 4 位封装写法 'R0201' 曾被
  //   解析为 0.02Ω，并覆盖同串中显式写出的阻值），CSV 中该写法共 4 行恢复一致：
  //     GR0201F22RTBG00 / 22Ω R0201 ±1% SMD ROHS
  //     GR0201F20KTBG00 / 20KΩ R0201 ±1% SMD ROHS
  //     GR0201F1KTBG00  / 1KΩ R0201 ±1% SMD ROHS
  //     GR0201J0RTBG00  / 0Ω R0201 ±5% SMD ROHS
  //   因此 场景一 97 → 93、场景二 64 → 60；校验行数不变（1764）。
  //   随后禁止不支持的 ±0.1% 静默生成 F（±1%）后，CSV 中两条相同的
  //   `RES,0603,29.4KΩ,±0.1%,1/10W,75V` 不再生成伪造料号，场景二 60 → 62。
  //   独立证据：tests/part-number/pn-cases.private.spec.ts 的 TPL-R-SIZE-PREFIX 用例（期望值来自 oracle 而非本实现）。
  expect(rows.length).toBe(1764)
  expect(fwd.length).toBe(93)
  expect(rev.length).toBe(62)
  expect(rev.filter(e => e.场景 === '场景二-功率不足')).toHaveLength(33)

  // 保留重复行和完整描述，同一 PN 在不同功率需求下不能互相抵消。
  const expected = workbookExceptions(rows)
  const forward = fwd.map(e => {
    const value = (text: string) => {
      if (e.字段 === '阻值') return text.match(/\(([\d.]+)Ω\)$/)?.[1] ?? text
      if (e.字段 === '封装') return text.split(' ')[0]
      return text
    }
    return [e.料号, e.描述, e.字段, value(e.期望值_来自描述), value(e.实际值_来自料号解析), e.差异原因]
  })
  expect(forward).toEqual(expected.forward)
  expect(rev.map(e => [
    e.料号_期望, e.描述, e.场景, e.规格匹配输出料号_grPn, e.差异原因
  ])).toEqual(expected.reverse)
})

function row1(pn: string, desc: string, field: string, exp: string, act: string, reason: string): FwdExc {
  return {
    场景: '场景一-字段不一致',
    料号: pn,
    描述: desc,
    字段: field,
    期望值_来自描述: exp,
    实际值_来自料号解析: act,
    差异原因: reason
  }
}

function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`
  return v
}
function writeFileSyncSafe(p: string, c: string) {
  const { writeFileSync, mkdirSync } = require('fs')
  mkdirSync(require('path').dirname(p), { recursive: true })
  writeFileSync(p, '﻿' + c, 'utf-8')
}
