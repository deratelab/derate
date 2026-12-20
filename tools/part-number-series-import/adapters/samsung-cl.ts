/**
 * Samsung CL（MLCC）Series Import adapter。
 *
 * 来源：原厂 Part Numbering Guide `basic-search.do`（SHA-256 `D3076598…D26A`）
 * 与五个 HTTP 200 产品页；证据见
 * `docs/maintenance/evidence/part-number/samsung-cl-source-alignment/SOURCE_EVIDENCE.md`、
 * `…/EXACT_PN_EVIDENCE.md` 与 `…/series-import/samsung-cl.source-manifest.v1.json`。
 *
 * 结构（官方 Part Numbering Guide）：`CL | 尺寸 | 介质 | 容值 | 容差 | 额定电压 | 厚度 | Internal | Product | Special | Packaging`。
 * **码表可解码不等于 SKU 已确认**：本 adapter 只登记五个产品页逐字列出的完整包装 PN，
 * 其余组合、`#` 占位符、`SOURCE_PENDING` 的 8 条一律不进 confirmed。
 *
 * 与运行时规则的关系：parser binding 指向既有 `src/domain/part-number/rules/mlcc/samsung.definitions.ts`，
 * 官方语义（本 adapter 的 grammar）与运行时兼容解析（宽正则 + 未知码回退原码）**分开表达**。
 * 本文件不修改该规则，也不把 grammar 展开成新 SKU。
 */
import type { SeriesAdapter } from './types'

const MANIFEST = 'samsung-cl.source-manifest.v1.json'

/**
 * 与运行时 `mlcc/samsung.definitions.ts` 的 CL 正则**逐段一致**的读取器（同一布局，不额外放宽）。
 *
 * 注意：第 ⑦ 段在运行时是 `[A-Z0-9]+` 的**宽匹配尾段**（厚度 + Internal + Product +
 * Special + Packaging 合并），因此「缺包装码」这类差异在正则层**不可判定**；
 * 这类差异只以 membership（是否被原厂页面逐字列出）表达，不伪装成 grammar 拒绝。
 */
const SAMSUNG_CL_REGEX = /^(CL)(\d{2})([A-Z])(\d{3}|[0-9]R[0-9])([BCDFGJKMZ])([A-Z0-9])([A-Z0-9]+)$/i

const SEGMENTS = [
  { position: 1, label: 'Series', meaning: 'CL = 通用 MLCC' },
  { position: 2, label: 'Size', meaning: '尺寸短码（如 10 = 0603 / 21 = 0805 / 31 = 1206）' },
  { position: 3, label: 'Dielectric', meaning: '介质位（官方 TEMPERATURE CHARACTERISTIC）' },
  { position: 4, label: 'Capacitance', meaning: '容值（3 位 pF 码 或 XRY 小数码）' },
  { position: 5, label: 'Tolerance', meaning: '容差码' },
  { position: 6, label: 'Rated Voltage', meaning: '额定电压单字符码（官方 RATED VOLTAGE CODE）' },
  { position: 7, label: 'Tail', meaning: '厚度 + Internal + Product + Special + Packaging（运行时为宽匹配尾段）' }
] as const

/** 已确认集合：字典序排列（共享 corpus 断言 confirmedPartNumbers 必须已排序去重） */
const CONFIRMED = [
  'CL05B104KA5NNNC',
  'CL10B104KA8NNNC',
  'CL10B104KB8NNNC',
  'CL21B105KBFNNNE',
  'CL31B106KLHNNNE'
] as const

export const samsungClAdapter: SeriesAdapter = {
  seriesKey: 'samsung-cl',
  manufacturer: 'Samsung (三星)',
  category: 'mlcc',
  series: 'CL 通用MLCC',
  parserCoverage: {
    mode: 'SOURCE_GRAMMAR',
  adapterPath: 'src/domain/part-number/rules/mlcc/samsung.definitions.ts',
    supportedLayouts: [
      'CL | 尺寸(2 位) | 介质(1 位) | 容值(3 位 或 XRY) | 容差(1 位) | 额定电压(1 位) | 尾段(1+ 位)',
      '额定电压按官方 RATED VOLTAGE CODE 全表 16 码解码；介质按官方 TEMPERATURE CHARACTERISTIC 全表 14 码解码',
      '五个已闭合产品页逐字列出的完整包装 PN 作为独立 membership 证据'
    ],
    unsupportedNotes: [
      '第 ⑦ 段为宽匹配尾段：厚度 / Internal / Product / Special / Packaging 合并，运行时无法从正则判定「缺包装码」',
      '官方码表未定义的码（如电压位 Z、介质位 H/L/N）回退为原码，不伪造语义；这是既有运行时契约，本 adapter 不改变它',
      '8 条 SOURCE_PENDING 的 exact 组合未取得原厂可用页面，保持未确认，不由 parser 成功或 URL stem 推断'
    ]
  },
  grammar: [
    { position: 1, label: 'Series', meaning: 'CL = 通用 MLCC', observedCodes: ['CL'] },
    { position: 2, label: 'Size', meaning: '尺寸短码；本来源五个产品页观察到 05/10/21/31', observedCodes: ['05', '10', '21', '31'] },
    { position: 3, label: 'Dielectric', meaning: '介质位；本来源五个产品页只观察到 B(X7R)', observedCodes: ['B'] },
    { position: 4, label: 'Capacitance', meaning: '容值码；本来源观察到 104/105/106', observedCodes: ['104', '105', '106'] },
    { position: 5, label: 'Tolerance', meaning: '容差码；本来源五个产品页只观察到 K(±10%)', observedCodes: ['K'] },
    { position: 6, label: 'Rated Voltage', meaning: '电压码；本来源产品页观察到 A(25V)/B(50V)/L(35V)', observedCodes: ['A', 'B', 'L'] },
    { position: 7, label: 'Tail', meaning: '厚度 + Internal + Product + Special + Packaging（宽匹配）', observedCodes: ['5NNNC', '8NNNC', 'HNNNE', 'FNNNE'] }
  ],
  confirmedPartNumbers: [...CONFIRMED],
  positiveCases: [
    {
      caseId: 'samsung-cl-05b104ka5nnnc-c',
      partNumber: 'CL05B104KA5NNNC',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'samsung-cl-cl05b104ka5nnnc-product-page',
        locator: '`List of part numbers with package codes` / `ul.partlist` 内逐字列出 `CL05B104KA5NNNC`'
      },
      expected: {
        manufacturer: 'Samsung (三星)',
        series: 'CL 通用MLCC',
        category: 'mlcc',
        params: { 封装: '0402', 容值: '100nF', 耐压: '25V', 介质: 'X7R', 精度: '±10%' }
      }
    },
    {
      caseId: 'samsung-cl-10b104kb8nnnc-c',
      partNumber: 'CL10B104KB8NNNC',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'samsung-cl-cl10b104kb8nnnc-product-page',
        locator: '`List of part numbers with package codes` / `ul.partlist` 内逐字列出 `CL10B104KB8NNNC`'
      },
      expected: {
        manufacturer: 'Samsung (三星)',
        series: 'CL 通用MLCC',
        category: 'mlcc',
        params: { 封装: '0603', 容值: '100nF', 耐压: '50V', 介质: 'X7R', 精度: '±10%' }
      }
    },
    {
      caseId: 'samsung-cl-10b104ka8nnnc-c',
      partNumber: 'CL10B104KA8NNNC',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'samsung-cl-cl10b104ka8nnnc-product-page',
        locator: '`List of part numbers with package codes` / `ul.partlist` 内逐字列出 `CL10B104KA8NNNC`'
      },
      expected: {
        manufacturer: 'Samsung (三星)',
        series: 'CL 通用MLCC',
        category: 'mlcc',
        params: { 封装: '0603', 容值: '100nF', 耐压: '25V', 介质: 'X7R', 精度: '±10%' }
      }
    },
    {
      caseId: 'samsung-cl-21b105kbfnnne-e',
      partNumber: 'CL21B105KBFNNNE',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'samsung-cl-cl21b105kbfnnne-product-page',
        locator: '`List of part numbers with package codes` / `ul.partlist` 内逐字列出 `CL21B105KBFNNNE`（同页另列 F/G/W）'
      },
      expected: {
        manufacturer: 'Samsung (三星)',
        series: 'CL 通用MLCC',
        category: 'mlcc',
        params: { 封装: '0805', 容值: '1μF', 耐压: '50V', 介质: 'X7R', 精度: '±10%' }
      }
    },
    {
      caseId: 'samsung-cl-31b106klhnnne-e',
      partNumber: 'CL31B106KLHNNNE',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'samsung-cl-cl31b106klhnnne-product-page',
        locator: '`List of part numbers with package codes` / `ul.partlist` 内逐字列出 `CL31B106KLHNNNE`'
      },
      expected: {
        manufacturer: 'Samsung (三星)',
        series: 'CL 通用MLCC',
        category: 'mlcc',
        params: { 封装: '1206', 容值: '10μF', 耐压: '35V', 介质: 'X7R', 精度: '±10%' }
      }
    }
  ],
  negativeCases: [
    {
      caseId: 'samsung-cl-neg-missing-segment',
      partNumber: 'CL10B104K',
      kind: 'MISSING_SEGMENT',
      reason: '缺第 ⑥–⑦ 段（额定电压与尾段），不构成完整 CL 布局'
    },
    {
      caseId: 'samsung-cl-neg-extra-segment',
      partNumber: 'CL10B104KB8NNNC-1',
      kind: 'EXTRA_SEGMENT',
      reason: '完整布局之后追加未定义的 `-1` 分段；官方布局不含连字符分段'
    },
    {
      caseId: 'samsung-cl-neg-unknown-tolerance',
      partNumber: 'CL10B104HA8NNNC',
      kind: 'UNKNOWN_CODE',
      reason: '容差位 H 不在官方容差码集合（B/C/D/F/G/J/K/M/Z）内'
    },
    {
      caseId: 'samsung-cl-neg-category-isolation',
      partNumber: 'RC1005J103CS',
      kind: 'CATEGORY_ISOLATION',
      reason: 'Samsung RC 属厚膜电阻系列；不得被 CL MLCC 规则吞入'
    },
    {
      caseId: 'samsung-cl-neg-non-official-compat-voltage',
      partNumber: 'CL10B104KZ8NNNC',
      kind: 'NON_OFFICIAL_COMPAT',
      reason: '电压位 Z 不在官方 16 码表内；运行时仍兼容解析并回退为原码 Z（非官方但可解析，不作为确认输入）'
    }
  ],
  readGrammar(partNumber) {
    const m = SAMSUNG_CL_REGEX.exec(partNumber)
    if (!m) return null
    return SEGMENTS.map((segment, index) => ({
      position: segment.position,
      label: segment.label,
      code: m[index + 1]
    }))
  }
}
