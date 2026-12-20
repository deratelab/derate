/**
 * CCTC / 三环 MLCC — 窄范围 pilot 独立正反 corpus
 *
 * 来源：`PART_NUMBER_CCTC_MLCC_ENABLEMENT_PILOT`（Frozen planning 2026-09-30）。
 * 上游来源确认：
 * `docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/SOURCE_CONFIRMATION.md`
 *
 * 原厂证据（本实施工作树内，已复核 SHA-256 与页码）：
 * `三环MLCC.pdf`（承认书 `DRAAW108N/0`，`产品规格：通用系列`，56 物理页），
 * SHA-256 `B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E`：
 *   - 物理页 7（印刷 6）：`3．产品规格型号命名规则 / General Product Parts Numbering System`——八段 code table
 *   - 物理页 48（印刷 47）：`7.2.6 产品标签 Reel Label`——标签图形内连续完整串 `TCC0603X7R104K500CT`
 *   - 物理页 56（印刷 55）：特性曲线——示例行与 4 张曲线标题共 5 处 `TCC0603X5R106M6R3CT`
 *
 * expected **取自原厂承认书**（页 48/56 的完整 PN 与页 7 的 code table），**不由 parser 输出反推**。
 *
 * `SKU_CONFIRMED` 的边界（必须随本文件传播）：
 * - 仅表示**完整 PN 及当前使用字段**由原厂资料直接确认；
 * - **不**宣称存在独立 SKU datasheet（证据形态是通用系列承认书内的**标签 / 曲线示例**）；
 * - **不**授权从系列码表外推其他组合；
 * - 分销条目（LCSC `C282519` / `C380318`）仅作供应链 / 订购交叉旁证，不构成原厂字段 authority。
 *
 * 合成反例只断言「本 pilot 不支持 / 不应误识别」，**不**宣称原厂不存在这些 SKU。
 */

import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { partDatabase } from '../support/historical-reference-catalog'
import type { MlccSpec } from '@/features/materials/part-number/categories/mlcc/spec'
import type { ParsedPart } from '@/domain/part-number/types'
import { extractMlccSpec, specFromMlccFormFields } from '@/features/materials/part-number/categories/mlcc/spec'
import { parseSearchQuery } from '@/features/materials/part-number/search-query'
import { collectMaterialCategorySignals, evaluateMaterialLibrarySpec, evaluateMaterialLibraryText, evaluateMaterialLibraryRequest, type MaterialLibraryEvaluation } from '../support/historical-material-business'
import { createManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import type { PartDatabaseEntry } from '@/domain/part-number/types'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'

describe('CCTC 新增承认书与介质约束', () => {
  it.each([
    ['TCC0603COG821J101CT', '820pF', '100V', 'C0G', '±5%'],
    ['TCC0603X5R106M250CT', '10μF', '25V', 'X5R', '±20%']
  ])('%s 按承认书首页及第 5、6 页逐字段解析', (pn, capacitance, voltage, dielectric, tolerance) => {
    const parsed = parsePartNumber(pn, 'mlcc')
    expect(parsed?.manufacturer).toBe('CCTC (三环)')
    expect(parsed?.series).toBe('TCC')
    for (const [name, value] of [['封装', '0603'], ['容值', capacitance], ['耐压', voltage], ['介质', dielectric], ['精度', tolerance]]) {
      expect(param(parsed, name)).toBe(value)
    }
    expect(partDatabase.some(item => item.partNumber === pn)).toBe(false)
    expect(findResult(evaluateMaterialLibraryText(pn, 'mlcc'), pn)).toBeUndefined()
    for (const bad of [pn.slice(0, -1), pn + 'M', pn.replace('0603', '0805'), pn.replace('CT', 'FT'), pn.toLowerCase()]) {
      expectNotRecognizedAsCctcMlcc(bad)
    }
  })

  it.each(['X7T', 'X6R', 'X6T'])('%s 在文本、表单、搜索及类别入口保留并排除 X7R', dielectric => {
    const text = `100nF 0603 50V ${dielectric}`
    const spec = extractMlccSpec(text)
    expect(spec?.dielectric).toBe(dielectric)
    expect(specFromMlccFormFields({ capacitance: '100nF', package: '0603', voltage: '50V', tolerance: '', dielectric, raw: '' })?.dielectric).toBe(dielectric)
    expect(parseSearchQuery('mlcc', text, partDatabase).dielectric).toBe(dielectric)
    expect(collectMaterialCategorySignals(dielectric)[0]?.category).toBe('mlcc')
    expect(findResult(evaluateMaterialLibrarySpec('mlcc', spec!), 'TCC0603X7R104K500CT')).toBeUndefined()
  })

  it.each([
    ['TCC0603COG821J101CT', '820pF', 820e-12, '100V', 100, 'C0G', '±5%'],
    ['TCC0603X5R106M250CT', '10μF', 10e-6, '25V', 25, 'X5R', '±20%']
  ])('%s 的独立测试库字段服从资格及能力约束', (pn, capacitance, capacitanceF, voltage, voltageV, dielectric, tolerance) => {
    const entry: PartDatabaseEntry = { partNumber: pn, manufacturer: 'CCTC (三环)', category: 'mlcc', series: 'TCC', description: '', keywords: [], specs: { size: '0603', capacitance, voltage, dielectric, tolerance } }
    const spec: MlccSpec = { capacitance: capacitanceF, voltage: voltageV, package_: '0603', dielectric, tolerance, raw: '' }
    const matched = findResult(evaluateMaterialLibrarySpec('mlcc', spec, [entry]), pn)
    expectDisposition(matched, { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })
    const lower = findResult(evaluateMaterialLibrarySpec('mlcc', { ...spec, voltage: voltageV * 2 }, [entry]), pn)
    expectDisposition(lower, { source: 'bundled-unverified', compatible: false, eligibleForVerifiedSelection: false })
    expect(lower?.comparison.capabilityReasons.some((reason) => reason.field === 'voltage')).toBe(true)
    // Direct typed comparison does not synthesize a catalog fact; RuleCore generation is a separate source.
    expect(evaluateMaterialLibrarySpec('mlcc', spec, []).decisions).toEqual([])
    const disabled = createManufacturerPolicySnapshot({ resistor: [], mlcc: [], inductor: [] }, 1)
    expect(evaluateMaterialLibrarySpec('mlcc', spec, [entry], disabled).decisions).toEqual([])
  })
})

/** 从 ParsedPart 取某个参数值 */
function param(parsed: ParsedPart | null, name: string): string | undefined {
  return parsed?.params.find((p) => p.name === name)?.value
}

/** 在评估结果中按料号查找候选 */
/** 显式 exact 请求 + 池单元：完整 PN 不走 text 入口的身份重写。 */
function evaluateExact(pn: string, entries = partDatabase) {
  const request = { category: 'mlcc' as const, exactPartNumber: pn, textTokens: [], capability: {} }
  const pool = evaluateMaterialLibraryRequest(request, entries, 'identity')
  return {
    request,
    blocked: false,
    pool,
    requestErrors: pool.requestErrors,
    missingCore: pool.missingCore,
    complete: pool.complete,
    totalCount: pool.totalCount,
    decisions: pool.page(0, 100)
  }
}

function findResult(out: Pick<MaterialLibraryEvaluation, 'decisions'>, pn: string): BusinessDecision | undefined {
  return out.decisions.find((decision) => decision.fact.entry.partNumber === pn)
}

/** 断言 V2 fact source、兼容性和受信资格。 */
function expectDisposition(
  result: BusinessDecision | undefined,
  expected: {
    source?: 'bundled-unverified' | 'rule-generated'
    compatible: boolean
    eligibleForVerifiedSelection: boolean
  }
): void {
  expect(result, '候选应存在').toBeDefined()
  if (expected.source) expect(result?.fact.source, 'source').toBe(expected.source)
  expect(result?.compatible, 'compatible').toBe(expected.compatible)
  expect(result?.eligibleForVerifiedSelection, 'trusted qualification').toBe(expected.eligibleForVerifiedSelection)
}

/** 断言「当前规则不把该串识别为 CCTC TCC MLCC」 */
function expectNotRecognizedAsCctcMlcc(pn: string): void {
  const parsed = parsePartNumber(pn, 'mlcc')
  if (parsed === null) return
  // 若被识别，则必须不是 CCTC 的 TCC 系列（不得由其它规则或本规则误吞）
  expect(parsed.series).not.toBe('TCC')
}

/** 已证实的两条完整 PN（范围上限，不新增第三条） */
const CCTC_POSITIVES = [
  {
    pn: 'TCC0603X7R104K500CT',
    evidence: 'reel-label example（物理页 48）',
    manufacturer: 'CCTC (三环)',
    size: '0603',
    capacitance: '100nF',
    voltage: '50V',
    dielectric: 'X7R',
    tolerance: '±10%',
    // V2 typed projection uses numeric capacitance (F) / voltage (V).
    capacitanceF: 1e-7,
    voltageV: 50
  },
  {
    pn: 'TCC0603X5R106M6R3CT',
    evidence: 'curve example（物理页 56）',
    manufacturer: 'CCTC (三环)',
    size: '0603',
    capacitance: '10μF',
    voltage: '6.3V',
    dielectric: 'X5R',
    tolerance: '±20%',
    capacitanceF: 1e-5,
    voltageV: 6.3
  }
] as const

// ═══════════════════════════════════════════════════════
// 1. 正例：原厂已证实的完整 PN 逐字段核对
// ═══════════════════════════════════════════════════════

describe('CCTC MLCC corpus — 正例（expected 取自原厂承认书）', () => {
  for (const c of CCTC_POSITIVES) {
    it(`${c.pn} 可解析为 mlcc / TCC（${c.evidence}）`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(parsed, `${c.pn} 应可解析`).not.toBeNull()
      expect(parsed?.category).toBe('mlcc')
      expect(parsed?.series).toBe('TCC')
      expect(parsed?.manufacturer).toBe(c.manufacturer)
    })

    it(`${c.pn} 逐字段等于来源值`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(param(parsed, '封装'), '封装').toBe(c.size)
      expect(param(parsed, '容值'), '容值').toBe(c.capacitance)
      expect(param(parsed, '耐压'), '耐压').toBe(c.voltage)
      expect(param(parsed, '介质'), '介质').toBe(c.dielectric)
      expect(param(parsed, '精度'), '精度').toBe(c.tolerance)
    })
  }

  it('稀疏矩阵命中时输出只读厚度/包装来源字段且不改变封装身份', () => {
    for (const c of CCTC_POSITIVES) {
      const parsed = parsePartNumber(c.pn)
      expect(param(parsed, '封装'), c.pn).toBe('0603')
      expect(param(parsed, '厚度'), c.pn).toBe('0.8mm')
      expect(param(parsed, '包装'), c.pn).toBe('T（小盘编带）')
    }
  })
})

// ═══════════════════════════════════════════════════════
// 2. 负例：不得做分段笛卡尔组合，不得泛化后缀
// ═══════════════════════════════════════════════════════

describe('CCTC MLCC corpus — 负例（未证实组合不得误识别）', () => {
  const NEGATIVES: readonly { pn: string; why: string }[] = [
    // 容差码：原厂承认书未登记 Q
    { pn: 'TCC0603X7R104Q500CT', why: '未登记容差码 Q' },
    // 耐压码：原厂未登记 999
    { pn: 'TCC0603X7R104K999CT', why: '未登记耐压码 999' },
    { pn: 'TCC0603X7R104K5R0CT', why: '未登记耐压码 5R0' },
    // 厚度 / 包装变体：只证实 C + T
    { pn: 'TCC0603X7R104K500FT', why: '厚度码换为 F（未证实组合）' },
    { pn: 'TCC0603X7R104K500CW', why: '包装码换为 W（未证实组合）' },
    // 缺段 / 多段 / 尾随
    { pn: 'TCC0603X7R104K500C', why: '缺包装段' },
    { pn: 'TCC0603X7R104K500', why: '缺厚度与包装段' },
    { pn: 'TCC0603X7R104K500CTX', why: '尾随未定义字符 X' },
    { pn: 'TCC0603X7R104K500CTT', why: '多余包装段' },
    { pn: 'TCC0603X7R104K500CT-', why: '尾随连接符' },
    // 未证实的尺寸 × 介质 × 容值组合（各分段单独见过，但组合未经证实）
    { pn: 'TCC0805X7R104K500CT', why: '尺寸换为 0805（未证实组合）' },
    { pn: 'TCC0603Y5V106M6R3CT', why: '未登记介质 Y5V' },
    // 特殊标识后缀：本 pilot 不含任何特殊标识段
    { pn: 'TCC0603X7R104K500CTM', why: '追加特殊标识 M（本 pilot 不使用）' },
    { pn: 'TCC0603X7R104K500CTI', why: '追加特殊标识 I（本 pilot 不使用）' },
    // 代号段变体
    { pn: 'TC0603X7R104K500CT', why: '电容器代号写成 TC（电阻系列，非 TCC）' },
    { pn: 'TCC-0603X7R104K500CT', why: '系列后多连字符' },
    // 大小写：原厂为大写完整串
    { pn: 'tcc0603x7r104k500ct', why: '小写变体' }
  ]

  for (const { pn, why } of NEGATIVES) {
    it(`负例 ${pn} 不被识别为 CCTC TCC（${why}）`, () => {
      expectNotRecognizedAsCctcMlcc(pn)
    })
  }

  it('原厂联合矩阵空格拒绝，邻接明确格接受，不按分段笛卡尔扩充', () => {
    const supported = 'TCC0603COG101J501CT' // 100pF/500V，物理页13有 C。
    const unsupported = 'TCC0603COG102J501CT' // 1nF/500V，物理页13为空。
    expect(parsePartNumber(supported, 'mlcc')?.series).toBe('TCC')
    expectNotRecognizedAsCctcMlcc(unsupported)
  })
})

// ═══════════════════════════════════════════════════════
// 3. 类别隔离：CCTC TCC（MLCC）与既有 CCTC TC（电阻）严格隔离
// ═══════════════════════════════════════════════════════

describe('CCTC MLCC corpus — 类别隔离', () => {
  it('既有 CCTC TC 电阻料号不被本 MLCC 规则吞掉', () => {
    for (const pn of ['TC-03B103JT', 'TC-05B104JT']) {
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析（既有电阻规则）`).not.toBeNull()
      expect(parsed?.category, `${pn} 类别应为 resistor`).toBe('resistor')
      expect(parsed?.series, `${pn} 不得被判为 TCC`).not.toBe('TCC')
    }
  })

  it('既有 MLCC 厂商规则无回归', () => {
    const samsung = parsePartNumber('CL10B104KB8NNNC')
    expect(samsung?.category).toBe('mlcc')
    expect(samsung?.series).toBe('CL 通用MLCC')
    expect(param(samsung, '容值')).toBe('100nF')
    expect(param(samsung, '耐压')).toBe('50V')
    expect(param(samsung, '介质')).toBe('X7R')

    const murata = parsePartNumber('GRM033R71C104KE14')
    expect(murata?.category).toBe('mlcc')
    expect(param(murata, '容值')).toBe('100nF')
  })
})

// ═══════════════════════════════════════════════════════
// 4. catalog 逐条核对
// ═══════════════════════════════════════════════════════

describe('CCTC MLCC corpus — catalog 逐条核对', () => {
  for (const c of CCTC_POSITIVES) {
    it(`${c.pn} 已入库且字段与来源一致`, () => {
      const entry = partDatabase.find((e) => e.partNumber === c.pn)
      expect(entry, `${c.pn} 应入库`).toBeDefined()
      expect(entry?.manufacturer).toBe(c.manufacturer)
      expect(entry?.category).toBe('mlcc')
      expect(entry?.series).toBe('TCC')
      expect(entry?.specs.capacitance).toBe(c.capacitance)
      expect(entry?.specs.voltage).toBe(c.voltage)
      expect(entry?.specs.dielectric).toBe(c.dielectric)
      expect(entry?.specs.tolerance).toBe(c.tolerance)
    })
  }

  it('specs.size 只写 EIA 码 0603，不含厚度或毫米尺寸', () => {
    for (const c of CCTC_POSITIVES) {
      const size = partDatabase.find((e) => e.partNumber === c.pn)?.specs.size ?? ''
      expect(size).toBe('0603')
      expect(size).not.toContain('0.80')
      expect(size).not.toContain('mm')
      expect(size).not.toContain('×')
    }
  })

  it('全库无重号；两条新增各自唯一', () => {
    const all = partDatabase.map((e) => e.partNumber)
    expect(new Set(all).size, 'catalog 存在重号').toBe(all.length)
    for (const c of CCTC_POSITIVES) {
      expect(all.filter((p) => p === c.pn), `${c.pn} 重复`).toHaveLength(1)
    }
  })

  it('catalog 规模为 101（99 + 2），mlcc 59 条', () => {
    expect(partDatabase).toHaveLength(101)
    expect(partDatabase.filter((e) => e.category === 'mlcc')).toHaveLength(59)
  })
})

// ═══════════════════════════════════════════════════════
// 5. 真实 evaluator / 查询
// ═══════════════════════════════════════════════════════

describe('CCTC MLCC corpus — V2 library comparison', () => {
  it('exact PN 查询命中随包未验证事实，不提升自动确认资格', () => {
    for (const c of CCTC_POSITIVES) {
      const out = evaluateExact(c.pn)
      expect(out.requestErrors, `${c.pn} requestErrors`).toEqual([])
      expect(out.missingCore, `${c.pn} missingCore`).toBe(false)
      expect(out.request?.exactPartNumber).toBe(c.pn)
      const hit = findResult(out, c.pn)
      expectDisposition(hit, { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })
    }
  })

  it('参数查询（容值 + 尺寸）完整候选池仍包含原 Catalog 命中', () => {
    const out = evaluateMaterialLibraryText('10μF 0603', 'mlcc')
    expect(out.requestErrors).toEqual([])
    expect(out.complete).toBe(true)
    expect(out.totalCount).not.toBeNull()
    expect(out.decisions).toHaveLength(out.totalCount!)
    expectDisposition(findResult(out, 'TCC0603X5R106M6R3CT'), { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })
  })

  it('100nF 0603 TCC 查询保留唯一 Catalog PN，来源事实不被合并或提升', () => {
    const scoped = evaluateMaterialLibraryText('100nF 0603 TCC', 'mlcc')
    expect(scoped.requestErrors).toEqual([])
    expect(scoped.complete).toBe(true)
    const catalogCopies = scoped.decisions.filter((decision) => decision.fact.entry.partNumber === 'TCC0603X7R104K500CT')
    expect(catalogCopies).toHaveLength(1)
    expect(catalogCopies[0].fact.source).toBe('bundled-unverified')
    expectDisposition(findResult(scoped, 'TCC0603X7R104K500CT'), { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })

    const wide = evaluateMaterialLibraryText('100nF 0603', 'mlcc')
    expect(wide.complete).toBe(true)
    expectDisposition(findResult(wide, 'TCC0603X7R104K500CT'), { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })
  })

  it('typed numerical capacitance reaches the same unverified library fact', () => {
    for (const c of CCTC_POSITIVES) {
      const spec: MlccSpec = {
        capacitance: c.capacitanceF,
        voltage: c.voltageV,
        package_: c.size,
        dielectric: c.dielectric,
        tolerance: c.tolerance,
        raw: c.pn
      }
      const out = evaluateMaterialLibrarySpec('mlcc', spec)
      expect(out.requestErrors, `${c.pn} requestErrors`).toEqual([])
      expect(out.missingCore).toBe(false)
      const hit = findResult(out, c.pn)
      expectDisposition(hit, { source: 'bundled-unverified', compatible: true, eligibleForVerifiedSelection: false })
    }
  })

  it('介质冲突时该条目被过滤（硬约束生效）', () => {
    // 100nF/0603 但介质要求 Y5V：两条 X7R/X5R 都不应满足
    const out = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-7,
      voltage: 50,
      package_: '0603',
      dielectric: 'Y5V',
      tolerance: '±10%',
      raw: '100nF 0603 Y5V'
    })
    expect(findResult(out, 'TCC0603X7R104K500CT')).toBeUndefined()
  })

  it('负例串不命中本 pilot 的两条库内条目', () => {
    const out = evaluateMaterialLibraryText('TCC0603X7R104Q500CT', 'mlcc')
    expect(findResult(out, 'TCC0603X7R104K500CT'), '不得借未登记容差码命中').toBeUndefined()
  })
})
