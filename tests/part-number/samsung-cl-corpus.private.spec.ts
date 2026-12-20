/**
 * Samsung CL MLCC — 来源校准独立正反 corpus
 *
 * 来源：`PART_NUMBER_SAMSUNG_CL_SOURCE_CORPUS_ALIGNMENT_IMPLEMENTATION`（Frozen planning 2026-09-30）。
 * 证据：`docs/maintenance/evidence/part-number/samsung-cl-source-alignment/SOURCE_EVIDENCE.md`
 *
 * expected **取自原厂页面快照**（`product.samsungsem.com`，采集 2026-09-30T03:32:07Z，
 * 见 `…/samsung-cl-source-alignment/raw/`），**不来自 `parts.ts`，也不来自 parser 输出**。
 *
 * | PN | 角色 | 快照 | 官方 Rated Voltage |
 * | --- | --- | --- | --- |
 * | `CL10B104KB8NNNC` | B 控制样本 | `CL10B104KB8NNN.do.html` | 50.0Vdc |
 * | `CL10B104KA8NNNC` | A | `CL10B104KA8NNN.do.html` | 25.0Vdc |
 * | `CL31B106KLHNNNE` | L | `CL31B106KLHNNN.do.html` | 35.0Vdc |
 * | `CL05B104KA5NNNC` | A（追加条目） | `CL05B104KA5NNN.do.html` | 25.0Vdc |
 *
 * 原厂 `RATED VOLTAGE CODE`（`basic-search.do` 快照）已**整体校准为 16 个码**：
 * `R=4V O=16V B=50V E=250V H=630V K=3000V Q=6.3V A=25V C=100V F=350V I=1000V P=10V
 * L=35V D=200V G=500V J=2000V`。官方码表**不含 `Z`**——历史映射 `Z: '630V'` 属无来源猜测，
 * 已移除，解析回退为原码（**fail-closed**，不伪造电压值）。
 *
 * 边界：不新增 Samsung PN、不改其他品牌、不改 dielectric/generation/governance；
 * 合成反例只断言「当前规则不支持 / 不应误识别」，不宣称原厂不存在。
 */

import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from './support/parsed-part'
import { evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryRequest } from './support/historical-material-business'

/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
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
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { partDatabase } from './support/historical-reference-catalog'
import type { ParsedPart } from '@/domain/part-number/types'

function param(parsed: ParsedPart | null, name: string): string | undefined {
  return parsed?.params.find((p) => p.name === name)?.value
}

function findDecision(decisions: readonly BusinessDecision[], pn: string): BusinessDecision | undefined {
  return decisions.find((decision) => decision.fact.entry.partNumber === pn)
}

/**
 * 本轮校准的四条 exact PN。`voltage` 为官方 `Rated Voltage` 归一后的展示值
 * （仅格式归一：`50.0Vdc`→`50V`；不改数值）。
 */
const SAMSUNG_POSITIVES = [
  {
    pn: 'CL10B104KB8NNNC',
    role: 'B 控制样本',
    code: 'B',
    size: '0603',
    dielectric: 'X7R',
    capacitance: '100nF',
    tolerance: '±10%',
    voltage: '50V',
    voltageV: 50,
    capacitanceF: 1e-7
  },
  {
    pn: 'CL10B104KA8NNNC',
    role: 'A',
    code: 'A',
    size: '0603',
    dielectric: 'X7R',
    capacitance: '100nF',
    tolerance: '±10%',
    voltage: '25V',
    voltageV: 25,
    capacitanceF: 1e-7
  },
  {
    pn: 'CL31B106KLHNNNE',
    role: 'L',
    code: 'L',
    size: '1206',
    dielectric: 'X7R',
    capacitance: '10μF',
    tolerance: '±10%',
    voltage: '35V',
    voltageV: 35,
    capacitanceF: 1e-5
  },
  {
    pn: 'CL05B104KA5NNNC',
    role: 'A（追加条目）',
    code: 'A',
    size: '0402',
    dielectric: 'X7R',
    capacitance: '100nF',
    tolerance: '±10%',
    voltage: '25V',
    voltageV: 25,
    capacitanceF: 1e-7
  }
] as const

// ═══════════════════════════════════════════════════════
// 1. 原厂电压码映射（grammar-level）
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — 原厂 RATED VOLTAGE CODE 映射', () => {
  it('A=25V、B=50V、L=35V（来源：basic-search.do 快照）', () => {
    const expected: Record<string, string> = { A: '25V', B: '50V', L: '35V' }
    for (const c of SAMSUNG_POSITIVES) {
      expect(param(parsePartNumber(c.pn), '耐压'), `${c.pn} 电压码 ${c.code}`).toBe(expected[c.code])
    }
  })

  it('B 控制样本保持 50V（首轮不回归）', () => {
    expect(param(parsePartNumber('CL10B104KB8NNNC'), '耐压')).toBe('50V')
  })
})

// ═══════════════════════════════════════════════════════
// 1b. 官方 RATED VOLTAGE CODE 全表（16 个码）
// ═══════════════════════════════════════════════════════

/**
 * 官方码表**逐字转录**（来源：`basic-search.do` 快照，见 `SOURCE_EVIDENCE.md` §2）。
 * 顺序与官方页面一致，共 16 个码。
 */
const OFFICIAL_VOLTAGE_CODE: ReadonlyArray<readonly [string, string]> = [
  ['R', '4V'],
  ['O', '16V'],
  ['B', '50V'],
  ['E', '250V'],
  ['H', '630V'],
  ['K', '3000V'],
  ['Q', '6.3V'],
  ['A', '25V'],
  ['C', '100V'],
  ['F', '350V'],
  ['I', '1000V'],
  ['P', '10V'],
  ['L', '35V'],
  ['D', '200V'],
  ['G', '500V'],
  ['J', '2000V']
]

describe('Samsung CL corpus — 官方 RATED VOLTAGE CODE 全表', () => {
  it('码表共 16 个码且无重复（与快照逐字一致）', () => {
    expect(OFFICIAL_VOLTAGE_CODE).toHaveLength(16)
    expect(new Set(OFFICIAL_VOLTAGE_CODE.map(([c]) => c)).size).toBe(16)
  })

  // 说明：以下用 `CL10B104K<code>8NNNC` 作为**语法级探针**（grammar-level），
  // 只断言电压码→展示值的映射，**不**宣称这些合成串是原厂可订购 SKU
  // （planning：码表证明字段语义，不证明所有组合可订购）。
  for (const [code, volts] of OFFICIAL_VOLTAGE_CODE) {
    it(`码 ${code} → ${volts}（语法级探针 CL10B104K${code}8NNNC）`, () => {
      const pn = `CL10B104K${code}8NNNC`
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析`).not.toBeNull()
      expect(parsed?.series).toBe('CL 通用MLCC')
      expect(param(parsed, '耐压'), `${pn} 耐压`).toBe(volts)
    })
  }

  it('fail-closed：官方未定义的码不猜测电压，回退为原码', () => {
    // 官方码表（§2）不含 Z；历史 SAMSUNG_VOLT 曾把 Z 映射为 630V，属无来源猜测。
    for (const code of ['Z', 'X', 'S']) {
      const pn = `CL10B104K${code}8NNNC`
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析`).not.toBeNull()
      const volt = param(parsed, '耐压')
      expect(volt, `${pn} 不得伪造电压值`).not.toMatch(/^\d+(\.\d+)?V$/)
      expect(volt, `${pn} 应回退为原码`).toBe(code)
    }
  })

  it('A/B/L 三个 exact-PN 控制锚点仍与官方页面一致', () => {
    const anchors: Array<[string, string]> = [
      ['CL10B104KB8NNNC', '50V'],
      ['CL10B104KA8NNNC', '25V'],
      ['CL31B106KLHNNNE', '35V']
    ]
    for (const [pn, volts] of anchors) {
      expect(param(parsePartNumber(pn), '耐压'), `${pn}`).toBe(volts)
    }
  })
})

// ═══════════════════════════════════════════════════════
// 1c. 官方 TEMPERATURE CHARACTERISTIC（dielectric code）全表（14 个码）
// ═══════════════════════════════════════════════════════

/**
 * 官方 `TEMPERATURE CHARACTERISTIC` 表，**逐字转录**（来源：`basic-search.do` 快照）。
 * 共 14 个码。官方页脚注：**`*` K Code X7R(S) : X7R (DC Bias 0.5vr TCC)**。
 *
 * 展示值约定：官方 STD 写作 `C0G`；本仓库跨厂商统一渲染为 `C0G(NP0)`
 * （见 `mlcc/shared.ts`、`mlcc/tdk.ts`、`mlcc/yageo.ts` 与 `categories/mlcc` 的归一化），
 * Samsung 沿用同一约定，故此处 expected 记为 `C0G(NP0)`。
 */
const OFFICIAL_DIELECTRIC_CODE: ReadonlyArray<readonly [string, string]> = [
  ['C', 'C0G(NP0)'],
  ['A', 'X5R'],
  ['X', 'X6S'],
  ['W', 'X6T'],
  ['B', 'X7R'],
  ['K', 'X7R(S)'],
  ['Y', 'X7S'],
  ['Z', 'X7T'],
  ['F', 'Y5V'],
  ['G', 'X8G'],
  ['M', 'X8M'],
  ['E', 'X8L'],
  ['D', 'X8R'],
  ['J', 'JIS-B']
]

describe('Samsung CL corpus — 官方 dielectric code 全表', () => {
  it('码表共 14 个码且无重复（与快照逐字一致）', () => {
    expect(OFFICIAL_DIELECTRIC_CODE).toHaveLength(14)
    expect(new Set(OFFICIAL_DIELECTRIC_CODE.map(([c]) => c)).size).toBe(14)
  })

  it('A → X5R（既有错误修正）', () => {
    expect(param(parsePartNumber('CL10A104KB8NNNC'), '介质')).toBe('X5R')
  })

  it('D → X8R（既有错误修正）', () => {
    expect(param(parsePartNumber('CL10D104KB8NNNC'), '介质')).toBe('X8R')
  })

  it('K → X7R(S)：保留官方限定语义（X7R，DC Bias 0.5vr TCC）', () => {
    expect(param(parsePartNumber('CL10K104KB8NNNC'), '介质')).toBe('X7R(S)')
  })

  // 语法级探针 `CL10<code>104KB8NNNC`：只断言 dielectric code → 展示值，
  // **不**宣称这些合成串是原厂可订购 SKU。
  for (const [code, diel] of OFFICIAL_DIELECTRIC_CODE) {
    it(`dielectric 码 ${code} → ${diel}（语法级探针 CL10${code}104KB8NNNC）`, () => {
      const pn = `CL10${code}104KB8NNNC`
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析`).not.toBeNull()
      expect(parsed?.series).toBe('CL 通用MLCC')
      expect(param(parsed, '介质'), `${pn} 介质`).toBe(diel)
    })
  }

  it('fail-closed：官方 dielectric 表未定义的码回退为原码，不猜测', () => {
    // planning 点名 H/L/N 为官方未登记的介质码；不得被猜成某个介质名
    for (const code of ['H', 'L', 'N']) {
      const pn = `CL10${code}104KB8NNNC`
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析`).not.toBeNull()
      // 回退原码：不得被映射成某个官方介质名
      expect(param(parsed, '介质'), `${pn} 应回退原码`).toBe(code)
    }
  })

  it('介质位 Z 与电压位 Z 分离：介质位 Z→X7T，电压位 Z 仍回退原码', () => {
    // 介质位（index 4）= Z → 官方介质码 X7T
    expect(param(parsePartNumber('CL10Z104KB8NNNC'), '介质')).toBe('X7T')
    // 电压位（index 9）= Z → 官方电压码表未定义，回退原码（既有隔离行为）
    expect(param(parsePartNumber('CL10B104KZ8NNNC'), '耐压')).toBe('Z')
  })

  it('介质与电压两个码位互不串扰（同一 PN 上分别解码）', () => {
    // CL10B104KA8NNNC：第 5 位 dielectric=B(X7R)，第 10 位 voltage=A(25V)
    const parsed = parsePartNumber('CL10B104KA8NNNC')
    expect(param(parsed, '介质')).toBe('X7R')
    expect(param(parsed, '耐压')).toBe('25V')
    // CL10A104KB8NNNC：dielectric=A(X5R)，voltage=B(50V)
    const other = parsePartNumber('CL10A104KB8NNNC')
    expect(param(other, '介质')).toBe('X5R')
    expect(param(other, '耐压')).toBe('50V')
  })
})

// ═══════════════════════════════════════════════════════
// 2. 正例：逐字段等于官方页面
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — 正例（expected 取自原厂页面）', () => {
  for (const c of SAMSUNG_POSITIVES) {
    it(`${c.pn} 可解析为 mlcc / CL（${c.role}）`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(parsed, `${c.pn} 应可解析`).not.toBeNull()
      expect(parsed?.category).toBe('mlcc')
      expect(parsed?.series).toBe('CL 通用MLCC')
    })

    it(`${c.pn} 逐字段等于官方值`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(param(parsed, '封装'), '封装').toBe(c.size)
      expect(param(parsed, '介质'), '介质').toBe(c.dielectric)
      expect(param(parsed, '容值'), '容值').toBe(c.capacitance)
      expect(param(parsed, '精度'), '精度').toBe(c.tolerance)
      expect(param(parsed, '耐压'), '耐压').toBe(c.voltage)
    })
  }
})

// ═══════════════════════════════════════════════════════
// 3. catalog 逐条核对
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — catalog 逐条核对', () => {
  for (const c of SAMSUNG_POSITIVES) {
    it(`${c.pn} catalog 电压与官方一致（含 description / keywords）`, () => {
      const entry = partDatabase.find((e) => e.partNumber === c.pn)
      expect(entry, `${c.pn} 应在库内`).toBeDefined()
      expect(entry?.specs.voltage, `${c.pn} specs.voltage`).toBe(c.voltage)
      expect(entry?.description, `${c.pn} description`).toContain(c.voltage)
      expect(entry?.keywords, `${c.pn} keywords`).toContain(c.voltage)
      // 未授权字段不得被本轮改动
      expect(entry?.specs.size).toBe(c.size)
      expect(entry?.specs.dielectric).toBe(c.dielectric)
      expect(entry?.specs.capacitance).toBe(c.capacitance)
      expect(entry?.specs.tolerance).toBe(c.tolerance)
    })
  }

  it('catalog 总数与分类计数不变（101 / resistor 24 / inductor 18 / mlcc 59）', () => {
    const byCat = (cat: string) => partDatabase.filter((e) => e.category === cat).length
    expect(partDatabase).toHaveLength(101)
    expect(byCat('resistor')).toBe(24)
    expect(byCat('inductor')).toBe(18)
    expect(byCat('mlcc')).toBe(59)
  })

  it('全库无重号；三条修正条目的 PN 未被改动', () => {
    const all = partDatabase.map((e) => e.partNumber)
    expect(new Set(all).size, 'catalog 存在重号').toBe(all.length)
    for (const pn of ['CL10B104KA8NNNC', 'CL31B106KLHNNNE', 'CL05B104KA5NNNC']) {
      expect(all.filter((p) => p === pn), `${pn}`).toHaveLength(1)
    }
  })
})

// ═══════════════════════════════════════════════════════
// 4. 负例与既有处理（只记录现有契约，不宣称原厂不存在）
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — 负例与既有处理', () => {
  it('未登记电压码回退为原码，且不得伪装成已解码电压', () => {
    // 首个未登记码（`basic-search.do` 快照中不存在的码），此处用 `X`（码表中无 X）。
    const pn = 'CL10B104KX8NNNC'
    const parsed = parsePartNumber(pn)
    if (parsed) {
      const volt = param(parsed, '耐压')
      // 现有契约：未登记码回退为原码，不得被误报为某个具体电压值
      expect(volt).not.toBe('25V')
      expect(volt).not.toBe('50V')
      expect(volt).not.toBe('35V')
    }
  })

  it('其它类别/厂商不得被 Samsung CL 规则吞掉', () => {
    for (const pn of ['GRM033R71C104KE14', 'CC0603KRX7R9BB104', 'TCC0603X7R104K500CT', 'RC0603FR-0710KL']) {
      const parsed = parsePartNumber(pn)
      expect(parsed, `${pn} 应可解析`).not.toBeNull()
      expect(parsed?.series, `${pn} 不得被判为 Samsung CL`).not.toBe('CL 通用MLCC')
    }
  })

  it('既有 Samsung CL 样本无回归（B 码条目电压保持 50V）', () => {
    const regressions: Array<[string, string]> = [
      ['CL05B104KB5NNNC', '50V'],
      ['CL10B105KB8NNNC', '50V'],
      ['CL21B104KBCNNNC', '50V'],
      ['CL31B104KBCNNNC', '50V'],
      ['CL10C103JB8NNNC', '50V'],
      ['CL10C101JB8NNNC', '50V'],
      ['CL10B102KB8NNNC', '50V'],
      ['CL21B105KBFNNNE', '50V']
    ]
    for (const [pn, volt] of regressions) {
      expect(partDatabase.find((e) => e.partNumber === pn)?.specs.voltage, `${pn} catalog`).toBe(volt)
      expect(param(parsePartNumber(pn), '耐压'), `${pn} parser`).toBe(volt)
    }
  })
})

// ═══════════════════════════════════════════════════════
// 5. 真实 evaluateSearch / evaluateSpec
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — V2 完整候选池与可信资格', () => {
  it('exact PN 查询命中 bundled reference，资格保持 unverified', () => {
    for (const c of SAMSUNG_POSITIVES) {
      const out = evaluateExact(c.pn)
      expect(out.requestErrors, `${c.pn}`).toEqual([])
      expect(out.request?.exactPartNumber).toBe(c.pn)
      const hit = findDecision(out.decisions, c.pn)
      expect(hit, `${c.pn} 应命中`).toBeDefined()
      expect(hit?.fact.source).toBe('bundled-unverified')
      expect(hit?.compatible).toBe(true)
      expect(hit?.eligibleForVerifiedSelection).toBe(false)
    }
  })

  it('耐压满足时 compatible：A=25V 对 16V 请求、L=35V 对 25V 请求', () => {
    const a = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-7, voltage: 16, package_: '0603', dielectric: 'X7R', tolerance: '±10%',
      raw: '100nF 0603 16V X7R'
    })
    const aHit = findDecision(a.decisions, 'CL10B104KA8NNNC')
    expect(aHit, 'A 条目应命中').toBeDefined()
    expect(aHit?.compatible, 'A=25V 应满足 16V').toBe(true)
    expect(aHit?.fact.source).toBe('bundled-unverified')
    expect(aHit?.eligibleForVerifiedSelection).toBe(false)

    const l = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-5, voltage: 25, package_: '1206', dielectric: 'X7R', tolerance: '±10%',
      raw: '10μF 1206 25V X7R'
    })
    const lHit = findDecision(l.decisions, 'CL31B106KLHNNNE')
    expect(lHit, 'L 条目应命中').toBeDefined()
    expect(lHit?.compatible, 'L=35V 应满足 25V').toBe(true)
    expect(lHit?.fact.source).toBe('bundled-unverified')
    expect(lHit?.eligibleForVerifiedSelection).toBe(false)
  })

  it('耐压不足时 reference 且不推荐：A=25V 对 50V 请求、L=35V 对 50V 请求', () => {
    // 事实记录（非放宽）：50V/100nF/0603/X7R 在库内已有多条 50V 同规格条目，
    // 默认 limit=8 下 A 条目会被前面的同等 compatible 命中挤出 top-8。
    // 按 Frozen DoD「不强求拥挤 top-8 中所有候选均出现」，这里放宽 limit 后断言其语义。
    const a = evaluateMaterialLibrarySpec(
      'mlcc',
      {
        capacitance: 1e-7, voltage: 50, package_: '0603', dielectric: 'X7R', tolerance: '±10%',
        raw: '100nF 0603 50V X7R'
      },
    )
    const aHit = findDecision(a.decisions, 'CL10B104KA8NNNC')
    expect(aHit, 'A 条目应作为参考出现').toBeDefined()
    expect(aHit?.compatible, 'A=25V 不应满足 50V').toBe(false)
    expect(aHit?.comparison.capabilityReasons.some((reason) => reason.field === 'voltage')).toBe(true)
    expect(aHit?.eligibleForVerifiedSelection).toBe(false)

    // 10μF/1206/X7R 在库内仅两条，默认 limit 下即可稳定出现。
    const l = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-5, voltage: 50, package_: '1206', dielectric: 'X7R', tolerance: '±10%',
      raw: '10μF 1206 50V X7R'
    })
    const lHit = findDecision(l.decisions, 'CL31B106KLHNNNE')
    expect(lHit, 'L 条目应作为参考出现').toBeDefined()
    expect(lHit?.compatible, 'L=35V 不应满足 50V').toBe(false)
    expect(lHit?.comparison.capabilityReasons.some((reason) => reason.field === 'voltage')).toBe(true)
    expect(lHit?.eligibleForVerifiedSelection).toBe(false)
  })

  it('结构冲突（介质不符）被过滤', () => {
    const out = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-7, voltage: 16, package_: '0603', dielectric: 'X5R', tolerance: '±10%',
      raw: '100nF 0603 16V X5R'
    })
    expect(findDecision(out.decisions, 'CL10B104KA8NNNC'), 'X7R 条目不应满足 X5R 请求').toBeUndefined()
  })
})

// ═══════════════════════════════════════════════════════
// 6. 与其它品牌语料的隔离
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — 品牌隔离', () => {
  it('本轮修正不影响 CCTC TCC 与 Scientic SKFB 解析', () => {
    expect(param(parsePartNumber('TCC0603X7R104K500CT'), '耐压')).toBe('50V')
    expect(param(parsePartNumber('TCC0603X5R106M6R3CT'), '耐压')).toBe('6.3V')
    expect(param(parsePartNumber('SKFB160808PB2R2M'), '电感量')).toBe('2.2 μH')
  })

  it('dielectric 码表修正不影响其它 MLCC 厂商的介质解码', () => {
    // 各厂商规则彼此独立：Samsung A→X5R / D→X8R 不得改动 Murata / Yageo / TDK / CCTC
    const cases: Array<[string, string]> = [
      ['GRM31C5C1H104JA01', 'C0G(NP0)'],
      ['GRM21BR71H104KA01', 'X7R'],
      ['CC0603JRNPO9BN101', 'C0G(NP0)']
    ]
    for (const [pn, diel] of cases) {
      expect(param(parsePartNumber(pn), '介质'), `${pn} 介质`).toBe(diel)
    }
    // 类别隔离：Samsung CL 规则不吞 MLCC 他厂/他类别
    for (const pn of ['GRM033R71C104KE14', 'CC0603KRX7R9BB104', 'TCC0603X7R104K500CT', 'RC0603FR-0710KL']) {
      expect(parsePartNumber(pn)?.series, `${pn} 不得被判为 Samsung CL`).not.toBe('CL 通用MLCC')
    }
  })
})

// ═══════════════════════════════════════════════════════
// 7. 真实 query/evaluator — 介质冲突与类别隔离
// ═══════════════════════════════════════════════════════

describe('Samsung CL corpus — V2 介质 hard constraint 与 exact 身份', () => {
  it('介质不符时 hard filter，相符时仅返回 compatible decision', () => {
    const mismatch = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-7, voltage: 16, package_: '0603', dielectric: 'X5R', tolerance: '±10%',
      raw: '100nF 0603 16V X5R'
    })
    expect(findDecision(mismatch.decisions, 'CL10B104KA8NNNC'), 'X7R 条目不应满足 X5R 请求').toBeUndefined()
    expect(findDecision(mismatch.decisions, 'CL10B104KB8NNNC'), 'X7R 条目不应满足 X5R 请求').toBeUndefined()

    const match = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-7, voltage: 16, package_: '0603', dielectric: 'X7R', tolerance: '±10%',
      raw: '100nF 0603 16V X7R'
    })
    const hit = findDecision(match.decisions, 'CL10B104KA8NNNC')
    expect(hit, 'X7R 条目应命中 X7R 请求').toBeDefined()
    expect(hit?.compatible).toBe(true)
    expect(hit?.fact.source).toBe('bundled-unverified')
    expect(hit?.eligibleForVerifiedSelection).toBe(false)
  })

  it('C0G 条目通过 V2 normalization 命中（C0G(NP0) ↔ C0G）', () => {
    const out = evaluateMaterialLibraryText('10nF 0603 50V C0G', 'mlcc')
    const hit = findDecision(out.decisions, 'CL10C103JB8NNNC')
    expect(hit, 'C0G 请求应命中 C0G 条目').toBeDefined()
    expect(hit?.compatible).toBe(true)
  })

  it('exact PN 查询下介质字段由该 SKU 自身决定，不因他厂码表变化而漂移', () => {
    for (const [pn, diel] of [
      ['CL10B104KB8NNNC', 'X7R'],
      ['CL10C103JB8NNNC', 'C0G(NP0)']
    ] as Array<[string, string]>) {
      const out = evaluateExact(pn)
      const hit = findDecision(out.decisions, pn)
      expect(hit, `${pn} 应命中`).toBeDefined()
      expect(param(parsePartNumber(pn), '介质'), `${pn} 解析介质`).toBe(diel)
    }
  })
})
