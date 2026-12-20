/**
 * ScienTIC / SKFB 模压功率电感 — 独立正反 corpus
 *
 * 来源：`PART_NUMBER_SCIENTIC_SKFB_ENABLEMENT_PILOT`（Frozen planning 2026-09-29）。
 * 原厂证据（本实施工作树内可用，已逐份复核 SHA-256 与页码）：
 *
 * | 来源 | 原文标识 / 版本 | SHA-256（前 12 位） | 引用物理页 | 印刷页 |
 * | --- | --- | --- | --- | --- |
 * | `SKFB160808PB2R2M Spec V2.0 20260313.pdf` | `SE14010103-PB2R2M` V2.0, 2026-03-13 | `9B0849369AB5` | 1 / 4 / 6 | 1 / 3 / 5 |
 * | `SKFB201210PL1R0MH01 SPEC V2.0 20260403.pdf` | `SE15010109-1R0MH01` V2.0, 2026-04-03 | `F3375DCEF353` | 1 / 4 / 6 | 1 / 3 / 5 |
 * | `SKFB252010PL2R2M Spec  V2.0 20260512.pdf` | `SE15010106-PL2R2M` V2.0, 2026-05-12 | `0F9D7A737B0B` | 1 / 4 / 6 | 1 / 3 / 5 |
 * | `SKFB322512-2R2M Spec V2.0 20260311(1).pdf` | `SE14010116-2R2M` V2.0, 2026-03-11 | `5C1B0B0707C0` | 1 / 4 / 6 | 1 / 3 / 5 |
 *
 * 证据类别：前三份 PDF 的字段来自**文本层逐字复核**；第三行 `SKFB252010PL2R2M` 的规格书是
 * **图片型 PDF**（`pdftotext` 抽取 0 字节），其字段由 **user-provided page transcription /
 * visual confirmation**（同一份 PDF 的第 1 / 4 / 6 页截图）提供。两者都绑定 PDF SHA-256 与
 * 物理页码，但强度不同；逐字绑定见
 * `docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/SOURCE_EVIDENCE.md` §2.4。
 *
 * 期望值**取自对应 PDF 原文**（Part No. Definition 与 Electrical Characteristics 表），
 * 不由 parser 输出反推。尺寸语义：`NNNNNN` 六位 Dimension 码给出「L×W×H」，其中
 * **只有名义 L×W 进入 `尺寸`**，高度（`C` 列，多为 `Max`）不进入 footprint。
 *
 * 边界（Frozen planning）：`H01` 只在来源已证实的完整 PN 上作为不透明后缀保留，
 * 不泛化 `Hxx`；`PB`/`PL`/`-` 只按已见布局识别；Isat/Irms 不映射为 ratedCurrent；
 * 合成反例只断言「当前规则不支持 / 不应误识别」，不宣称原厂绝无这些 SKU。
 */

import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from './support/parsed-part'
import { evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryRequest } from './support/historical-material-business'
import { partDatabase } from './support/historical-reference-catalog'
import type { ParsedPart } from '@/domain/part-number/types'

/** 从 ParsedPart 取某个参数值 */
function param(parsed: ParsedPart | null, name: string): string | undefined {
  return parsed?.params.find((p) => p.name === name)?.value
}


// ═══════════════════════════════════════════════════════
// 原厂正例：exact PN → 原厂表事实
// ═══════════════════════════════════════════════════════

interface SkfbPositive {
  /** 原厂完整 exact PN（无空格打印形式） */
  pn: string
  /** 原厂 Item Name / Spec No. */
  specNo: string
  /** 六位 Dimension 码 */
  dimensionCode: string
  /** 原厂名义 L×W（Part No. Definition 第 ② 项） */
  nominalLxW: string
  /** 原厂高度（`C` 列，通常 Max.；仅用于证明不入 footprint） */
  heightRaw: string
  /** 已见的 Process code token */
  processCode: 'PB' | 'PL' | '-'
  inductance: string
  tolerance: string
  /** 第 6 页 Electrical Characteristics：DCR Max. */
  dcrMax: string
  /** 是否进入 catalog（Frozen planning：最多 3 条，252010 为 corpus-only） */
  catalog: boolean
}

const SKFB_POSITIVES: readonly SkfbPositive[] = [
  {
    pn: 'SKFB160808PB2R2M',
    specNo: 'SE14010103-PB2R2M',
    dimensionCode: '160808',
    nominalLxW: '1.6×0.8mm',
    heightRaw: '0.80 Max',
    processCode: 'PB',
    inductance: '2.2 μH',
    tolerance: '±20%',
    dcrMax: '350mΩ',
    catalog: true
  },
  {
    pn: 'SKFB201210PL1R0MH01',
    specNo: 'SE15010109-1R0MH01',
    dimensionCode: '201210',
    nominalLxW: '2.0×1.2mm',
    heightRaw: '1.00Max',
    processCode: 'PL',
    inductance: '1.0 μH',
    tolerance: '±20%',
    dcrMax: '60mΩ',
    catalog: true
  },
  {
    pn: 'SKFB322512-2R2M',
    specNo: 'SE14010116-2R2M',
    dimensionCode: '322512',
    nominalLxW: '3.2×2.5mm',
    heightRaw: '1.2',
    processCode: '-',
    inductance: '2.2 μH',
    tolerance: '±20%',
    dcrMax: '50mΩ',
    catalog: true
  },
  {
    // corpus-only：证明无 H01 的 PL 布局与 2.5×2.0×1.0mm，不成为第四条 catalog 记录
    // 证据类别：user-provided page transcription（图片型 PDF 第 1/4/6 页），非文本层抽取
    pn: 'SKFB252010PL2R2M',
    specNo: 'SE15010106-PL2R2M',
    dimensionCode: '252010',
    nominalLxW: '2.5×2.0mm',
    heightRaw: '1.00Max',
    processCode: 'PL',
    inductance: '2.2 μH',
    tolerance: '±20%',
    dcrMax: '109mΩ',
    catalog: false
  }
]

/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
function evaluateExact(category: 'resistor' | 'mlcc' | 'inductor', pn: string, entries = partDatabase) {
  const request = { category, exactPartNumber: pn, textTokens: [], capability: {} }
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

describe('SKFB corpus — 原厂正例（parser 识别与核心字段）', () => {
  for (const c of SKFB_POSITIVES) {
    it(`${c.pn} 解析为 Scientic / SKFB 电感且保留原始 PN`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(parsed).not.toBeNull()
      expect(parsed?.partNumber).toBe(c.pn)
      expect(parsed?.manufacturer).toBe('Scientic')
      expect(parsed?.category).toBe('inductor')
      expect(parsed?.series).toBe('SKFB')
    })

    it(`${c.pn} 尺寸取原厂名义 L×W ${c.nominalLxW}，高度不入 footprint`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(param(parsed, '尺寸')).toBe(c.nominalLxW)
      // 高度（如 0.80 Max / 1.00Max / 1.2）不得出现在 footprint 值中
      const size = param(parsed, '尺寸') ?? ''
      const heightDigits = c.heightRaw.replace(/[^\d.]/g, '')
      expect(size).not.toContain(heightDigits)
      expect(size.toLowerCase()).not.toContain('max')
    })

    it(`${c.pn} 感值 ${c.inductance} 与精度 ${c.tolerance} 取自原厂定义`, () => {
      const parsed = parsePartNumber(c.pn)
      expect(param(parsed, '电感量')).toBe(c.inductance)
      expect(param(parsed, '精度')).toBe(c.tolerance)
    })
  }

  it('六位 Dimension 码逐位不进入 footprint：160808 不得解析为 1.6×0.8×0.8 或 1.6×0.8mm×0.8', () => {
    const parsed = parsePartNumber('SKFB160808PB2R2M')
    const size = param(parsed, '尺寸') ?? ''
    expect(size).toBe('1.6×0.8mm')
    // 既不是把 code 拆位当 L×W×H
    expect(size).not.toBe('1.6×0.8×0.8mm')
    expect(size).not.toContain('0.80')
  })

  it('H01 仅作为不透明后缀保留：完整 PN 被接受，且不产生任何能力/额外字段', () => {
    const parsed = parsePartNumber('SKFB201210PL1R0MH01')
    expect(parsed).not.toBeNull()
    expect(parsed?.partNumber).toBe('SKFB201210PL1R0MH01')
    // H01 不得被解释为可见参数
    const names = (parsed?.params ?? []).map((p) => p.name)
    expect(names).not.toContain('H01')
    expect(names).not.toContain('工艺码含义')
    for (const p of parsed?.params ?? []) {
      expect(p.value).not.toContain('H01')
    }
  })

  it('三种已见 Process code 布局均可识别（PB / PL / -）', () => {
    expect(parsePartNumber('SKFB160808PB2R2M')?.series).toBe('SKFB')
    expect(parsePartNumber('SKFB201210PL1R0MH01')?.series).toBe('SKFB')
    expect(parsePartNumber('SKFB322512-2R2M')?.series).toBe('SKFB')
  })
})

// ═══════════════════════════════════════════════════════
// 负例与边界：不得误识别
// ═══════════════════════════════════════════════════════

/** 断言「当前规则不支持」：即 parsePartNumber 返回 null，或虽返回但不是 SKFB 电感规则命中 */
function expectNotRecognizedAsSkfb(pn: string): void {
  const parsed = parsePartNumber(pn, 'inductor')
  if (parsed === null) return
  // 若被识别，则必须不是 SKFB 系列（不得由其它规则或本规则误吞）
  expect(parsed.series).not.toBe('SKFB')
}

describe('SKFB corpus — 负例（未证实组合不得误识别）', () => {
  const NEGATIVES: readonly { pn: string; why: string }[] = [
    // 未知尺寸码：六位数字不得外推
    { pn: 'SKFB999999PB2R2M', why: '未证实尺寸码 999999' },
    { pn: 'SKFB201610PAR47M', why: 'brochure 出现但尺寸/布局未逐项核对（201610 + PA）' },
    { pn: 'SKFB160809PB2R2M', why: '尺寸码末位改动（160809）' },
    // 未证实的 尺寸×process 组合
    { pn: 'SKFB160808PL2R2M', why: 'PB 尺寸码与 PL 工艺码的未证实组合' },
    { pn: 'SKFB322512PB2R2M', why: '标准型尺寸码与 PB 的未证实组合' },
    // ── 笛卡尔组合禁令：各分段单独见过，但该三段组合未经原厂证实 ──
    {
      pn: 'SKFB160808PB1R0M',
      why: '已见尺寸 160808 × 已见工艺 PB × 已见感值 1R0 的未证实组合（160808+PB 原厂只有 2R2）'
    },
    {
      pn: 'SKFB201210PL2R2MH01',
      why: 'H01 泛化到同一 201210PL 布局的另一感值码（原厂仅 1R0 携 H01）'
    },
    // 容差码改动
    { pn: 'SKFB322512-2R2N', why: 'M→N（原厂四份仅见 M）' },
    { pn: 'SKFB160808PB2R2K', why: 'M→K（原厂未给其它容差码）' },
    // H01 泛化
    { pn: 'SKFB201210PL1R0MH02', why: 'H01→H02 泛化' },
    { pn: 'SKFB160808PB2R2MH01', why: 'H01 后缀被移到无该后缀的布局上' },
    { pn: 'SKFB322512-2R2MH01', why: '标准型加 H01 后缀' },
    // 缺段 / 多段 / 尾随字符
    { pn: 'SKFB160808PB2R2', why: '缺容差段（尾段缺失）' },
    { pn: 'SKFB160808PB2R2MX', why: '尾随未定义字符 X' },
    { pn: 'SKFB160808PB2R2MM', why: '多段（重复容差码）' },
    { pn: 'SKFB160808PB2R2M-', why: '尾随连接符' },
    // 连字符位置错误
    { pn: 'SKFB-322512-2R2M', why: '连字符位置错误（系列后）' },
    { pn: 'SKFB322512--2R2M', why: '重复连字符' },
    { pn: 'SKFB322512-2R2-M', why: '连字符位置错误（容差前）' },
    // 大小写：原厂为大写完整串，不接受小写变体（完整字符串锚定）
    { pn: 'skfb160808pb2r2m', why: '小写变体（原厂以大写打印）' }
  ]

  for (const { pn, why } of NEGATIVES) {
    it(`负例 ${pn} 不被识别为 SKFB（${why}）`, () => {
      expectNotRecognizedAsSkfb(pn)
    })
  }

  it('任务点名反例：笛卡尔组合与 H01 泛化均必须拒绝，且不误伤已证实正例', () => {
    // 这两条是本 pilot 的核心边界：分段各自见过，但整体组合从未被原厂证实。
    expect(parsePartNumber('SKFB160808PB1R0M', 'inductor')?.series).not.toBe('SKFB')
    expect(parsePartNumber('SKFB201210PL2R2MH01', 'inductor')?.series).not.toBe('SKFB')

    // 对照：已证实的完整 PN 仍必须正确识别（防止「一律拒绝」式的假通过）
    expect(parsePartNumber('SKFB160808PB2R2M', 'inductor')?.series).toBe('SKFB')
    expect(parsePartNumber('SKFB201210PL1R0MH01', 'inductor')?.series).toBe('SKFB')
    expect(parsePartNumber('SKFB252010PL2R2M', 'inductor')?.series).toBe('SKFB')
    expect(parsePartNumber('SKFB322512-2R2M', 'inductor')?.series).toBe('SKFB')
  })

  it('笛卡尔禁令：已见分段的全组合中，只有原厂逐条证实的 4 条可被识别', () => {
    // 若规则改为「尺寸码 × 工艺码 × 感值码」枚举，会额外误接受 21 条未证实 PN。
    // 本断言把「只有白名单内的完整组合可识别」锁死为不变量。
    const dims = ['160808', '201210', '252010', '322512']
    const procs = ['PB', 'PL', '-']
    const inds = ['1R0', '2R2']
    const verified = new Set(SKFB_POSITIVES.map((c) => c.pn))
    let rejected = 0
    for (const d of dims) {
      for (const p of procs) {
        for (const i of inds) {
          const pn = `SKFB${d}${p}${i}M`
          if (verified.has(pn)) {
            expect(parsePartNumber(pn, 'inductor')?.series, `${pn} 已证实正例应被识别`).toBe('SKFB')
            continue
          }
          expect(parsePartNumber(pn, 'inductor')?.series, `${pn} 未证实组合不得被识别`).not.toBe('SKFB')
          rejected++
        }
      }
    }
    // 组合总数 24 = 已证实 4 + 未证实 21；确认确实枚举到了全部未证实组合
    expect(rejected).toBe(21)
  })

  it('H01 边界：去后缀 / 截断后缀 / 多后缀 / 换位 均不得被识别', () => {
    // 原厂 page 4 的 Part No. Definition 为 `SKFB 201210 PL 1R0 M H01`，
    // 只有这一条完整串被证实；任何增删或位移都不在白名单内。
    const h01Boundaries = [
      'SKFB201210PL1R0M', // 去掉 H01
      'SKFB201210PL1R0MH0', // 截断后缀
      'SKFB201210PL1R0MH011', // 多余后缀位
      'SKFB201210PL1R0MH', // 后缀不完整
      'SKFB201210PL1R0M01H', // 后缀换位
      'SKFB201210PL2R2MH01' // 换感值码但保留 H01（任务点名）
    ]
    for (const pn of h01Boundaries) {
      expect(parsePartNumber(pn, 'inductor')?.series, `${pn} 不得被识别为 SKFB`).not.toBe('SKFB')
    }
  })

  it('相邻品牌/类别 PN 不被 SKFB 规则吞掉', () => {
    // 类别强制隔离：这些必须各自走原类别规则（或 null），绝不能变成 SKFB
    expect(parsePartNumber('SWPA160808PB2R2M', 'inductor')?.series).not.toBe('SKFB')
    expect(parsePartNumber('SKFB160808PB2R2M', 'resistor')).toBeNull()
    expect(parsePartNumber('SKFB160808PB2R2M', 'mlcc')).toBeNull()
  })

  it('常见相邻品牌 PN 仍归原规则，不被 SKFB 影响', () => {
    expect(parsePartNumber('SWPA5040S100MT')?.manufacturer).toBe('Sunlord (顺络)')
    expect(parsePartNumber('CC0603KRX7R9BB823')?.category).toBe('mlcc')
    expect(parsePartNumber('RC0603FR-072K2L')?.category).toBe('resistor')
  })

  it('空串 / 纯前缀不误识别', () => {
    expect(parsePartNumber('')).toBeNull()
    expect(parsePartNumber('SKFB')).toBeNull()
    expect(parsePartNumber('SKFB160808')).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════
// Catalog 准入逐条核对（Frozen DoD）
// ═══════════════════════════════════════════════════════

/** 拟入库的三条（`252010` 为 corpus-only，不入库） */
const SKFB_CATALOG_CANDIDATES = SKFB_POSITIVES.filter((c) => c.catalog)

describe('SKFB corpus — catalog 逐条核对与去重', () => {
  it('三条候选均已入库，且字段与 parser 核心值一致', () => {
    for (const c of SKFB_CATALOG_CANDIDATES) {
      const entry = partDatabase.find((e) => e.partNumber === c.pn)
      expect(entry, `${c.pn} 应已入库`).toBeDefined()
      expect(entry?.manufacturer).toBe('Scientic')
      expect(entry?.category).toBe('inductor')
      expect(entry?.series).toBe('SKFB')
      // catalog `specs.inductance` 去空格（`2.2μH`）；parser 展示值带空格（`2.2 μH`）——
      // 两者语义相同，此处按各自既有约定断言并归一比较。
      expect(entry?.specs.inductance).toBe(c.inductance.replace(' ', ''))
      expect(param(parsePartNumber(c.pn), '电感量')).toBe(c.inductance)
      expect(entry?.specs.tolerance).toBe(c.tolerance)
      expect(entry?.specs.size).toBe(c.nominalLxW)
      expect(entry?.specs.dcr).toBe(c.dcrMax)
    }
  })

  it('corpus-only 的 SKFB252010PL2R2M 不得入库', () => {
    expect(partDatabase.find((e) => e.partNumber === 'SKFB252010PL2R2M')).toBeUndefined()
  })

  it('Isat / Irms 不映射为 ratedCurrent：三条新条目电流维度全部留空', () => {
    for (const c of SKFB_CATALOG_CANDIDATES) {
      const specs = partDatabase.find((e) => e.partNumber === c.pn)?.specs ?? {}
      expect(specs.ratedCurrent, `${c.pn} ratedCurrent`).toBeUndefined()
      expect(specs.saturationCurrent, `${c.pn} saturationCurrent`).toBeUndefined()
      expect(specs.rmsCurrent, `${c.pn} rmsCurrent`).toBeUndefined()
      // 原厂 Isat/Irms 数值不得以任何形式泄漏进 specs
      for (const [k, v] of Object.entries(specs)) {
        expect(`${k}=${v}`, `${c.pn} ${k}`).not.toMatch(/satCurrent/i)
      }
    }
  })

  it('高度不进入 specs.size', () => {
    for (const c of SKFB_CATALOG_CANDIDATES) {
      const size = partDatabase.find((e) => e.partNumber === c.pn)?.specs.size ?? ''
      expect(size).not.toContain(c.heightRaw)
      expect(size.toLowerCase()).not.toContain('max')
    }
  })

  it('全库无重号；新增三条各自唯一且不与既有条目冲突', () => {
    const all = partDatabase.map((e) => e.partNumber)
    expect(new Set(all).size, 'catalog 存在重号').toBe(all.length)
    for (const c of SKFB_CATALOG_CANDIDATES) {
      expect(all.filter((p) => p === c.pn), `${c.pn} 重复`).toHaveLength(1)
    }
  })

  it('不建立中文 alias：keywords 不含“三体”', () => {
    for (const c of SKFB_CATALOG_CANDIDATES) {
      const keywords = partDatabase.find((e) => e.partNumber === c.pn)?.keywords ?? []
      for (const kw of keywords) expect(kw).not.toContain('三体')
    }
  })

  it('无回归：既有 SWPA / SPM 条目未被本轮改写（无证 ratedCurrent 已按映射契约清除）', () => {
    const swpa = partDatabase.find((e) => e.partNumber === 'SWPA5040S100MT')
    expect(swpa?.manufacturer).toBe('Sunlord')
    expect(swpa?.specs.dcr).toBe('85mΩ')
    // `PART_NUMBER_INDUCTOR_CURRENT_MAPPING_RULES` §9：该 rated 为 SOURCE_PENDING，
    // 已在数据切片阶段清除；SKFB 切片不改写 SWPA 的非电流字段。
    expect(swpa?.specs.ratedCurrent).toBeUndefined()
    const spm = partDatabase.find((e) => e.partNumber === 'SPM5030T-4R7M')
    expect(spm?.specs.size).toBe('5.2×5.0mm')
    expect(spm?.specs.dcr).toBe('45mΩ')
  })

  it('catalog 规模为 101（96 + 3 Scientic/SKFB + 2 CCTC MLCC），电感仍为 18 条', () => {
    // 总数随后续授权扩展同步更新；电感数不受 CCTC MLCC 入库影响。
    expect(partDatabase).toHaveLength(101)
    expect(partDatabase.filter((e) => e.category === 'inductor')).toHaveLength(18)
  })
})

// ═══════════════════════════════════════════════════════
// 真实 evaluator / 查询
// ═══════════════════════════════════════════════════════

describe('SKFB corpus — V2 完整候选池与事实资格', () => {
  it('exact PN 查询命中 bundled reference，资格保持 unverified，且唯一', () => {
    for (const c of SKFB_CATALOG_CANDIDATES) {
      const out = evaluateExact('inductor', c.pn)
      expect(out.requestErrors, `${c.pn} requestErrors`).toEqual([])
      expect(out.missingCore).toBe(false)
      expect(out.request?.exactPartNumber).toBe(c.pn)
      const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === c.pn)
      expect(hit, `${c.pn} 应命中`).toBeDefined()
      expect(hit?.fact.source).toBe('bundled-unverified')
      expect(hit?.compatible).toBe(true)
      expect(hit?.eligibleForVerifiedSelection).toBe(false)
      expect(hit?.relevance).toBe('strong')
      expect(out.decisions.filter((decision) => decision.fact.entry.partNumber === c.pn)).toHaveLength(1)
    }
  })

  it('参数查询（感值 + 正确尺寸）命中库内并推荐', () => {
    const pairs: Array<[string, string]> = [
      ['2.2μH 1.6×0.8mm', 'SKFB160808PB2R2M'],
      ['1.0μH 2.0×1.2mm', 'SKFB201210PL1R0MH01'],
      ['2.2μH 3.2×2.5mm', 'SKFB322512-2R2M']
    ]
    for (const [text, pn] of pairs) {
      const out = evaluateMaterialLibraryText(text, 'inductor')
      expect(out.requestErrors, `${text}`).toEqual([])
      const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === pn)
      expect(hit?.fact.source).toBe('bundled-unverified')
      expect(hit?.compatible).toBe(true)
      expect(hit?.eligibleForVerifiedSelection).toBe(false)
    }
  })

  it('evaluateSpec 以正确尺寸作为 package hard constraint 通过', () => {
    // `InductorSpec.inductance` 为 H 数值、`raw` 为必填（见 usePartMatch 接口）
    const specs: Array<[{ inductance: number; package_: string; raw: string }, string]> = [
      [{ inductance: 2.2e-6, package_: '1.6×0.8mm', raw: '2.2μH 1.6×0.8mm' }, 'SKFB160808PB2R2M'],
      [{ inductance: 1.0e-6, package_: '2.0×1.2mm', raw: '1.0μH 2.0×1.2mm' }, 'SKFB201210PL1R0MH01'],
      [{ inductance: 2.2e-6, package_: '3.2×2.5mm', raw: '2.2μH 3.2×2.5mm' }, 'SKFB322512-2R2M']
    ]
    for (const [spec, pn] of specs) {
      const out = evaluateMaterialLibrarySpec('inductor', spec)
      const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === pn)
      expect(hit?.fact.source).toBe('bundled-unverified')
      expect(hit?.compatible).toBe(true)
      expect(hit?.eligibleForVerifiedSelection).toBe(false)
    }
  })

  it('冲突尺寸被 filtered：错误 footprint 不命中对应条目', () => {
    const raw = '2.2μH'
    const wrong = evaluateMaterialLibrarySpec('inductor', { inductance: 2.2e-6, package_: '9999', raw })
    expect(wrong.decisions.some((decision) => ['SKFB160808PB2R2M', 'SKFB322512-2R2M'].includes(decision.fact.entry.partNumber))).toBe(false)

    // 感值相同（2.2μH）但尺寸互斥：160808 与 322512 不得互换
    const cross = evaluateMaterialLibrarySpec('inductor', { inductance: 2.2e-6, package_: '1.6×0.8mm', raw })
    expect(cross.decisions.some((decision) => decision.fact.entry.partNumber === 'SKFB160808PB2R2M')).toBe(true)
    expect(cross.decisions.some((decision) => decision.fact.entry.partNumber === 'SKFB322512-2R2M'), '1.6×0.8mm 不应命中 3.2×2.5mm 条目').toBe(false)
  })

  it('感值是 hard constraint：1.0μH 查询不命中 2.2μH 条目', () => {
    const out = evaluateMaterialLibraryText('1.0μH 2.0×1.2mm', 'inductor')
    expect(out.decisions.some((decision) => decision.fact.entry.partNumber === 'SKFB201210PL1R0MH01')).toBe(true)
    expect(out.decisions.some((decision) => ['SKFB160808PB2R2M', 'SKFB322512-2R2M'].includes(decision.fact.entry.partNumber))).toBe(false)
  })

  it('电流未输入时不伪造能力：命中条目不产生 reference 原因', () => {
    const out = evaluateMaterialLibraryText('2.2μH 1.6×0.8mm', 'inductor')
    const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === 'SKFB160808PB2R2M')
    expect(hit?.comparison.capabilityReasons).toEqual([])
  })

  it('输入电流但库内该维度为 unknown 时降级为 reference，且不伪造数值', () => {
    const out = evaluateMaterialLibraryText('2.2μH 1.6×0.8mm 1A', 'inductor')
    const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === 'SKFB160808PB2R2M')
    expect(hit).toBeDefined()
    expect(hit?.compatible).toBe(false)
    const reasons = hit?.comparison.capabilityReasons ?? []
    expect(reasons.length).toBeGreaterThan(0)
    for (const r of reasons) {
      expect(r.actual).toBe('unknown')
      expect(r.required).toBe('1A')
    }
  })

  it('H01 条目的 exact 查询不因尾段而产生额外能力字段', () => {
    const out = evaluateExact('inductor', 'SKFB201210PL1R0MH01')
    const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === 'SKFB201210PL1R0MH01')
    expect(hit?.comparison.capabilityReasons).toEqual([])
    const specs = hit?.fact.entry.specs ?? {}
    expect(specs.ratedCurrent).toBeUndefined()
    expect(JSON.stringify(specs)).not.toContain('H01')
  })
})
