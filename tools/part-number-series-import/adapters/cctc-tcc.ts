/**
 * CCTC / TCC（MLCC）Series Import adapter。
 *
 * 来源：承认书 `DRAAW108N/0`，SHA-256 `B2DF0ACD…FACFAC4E`，
 * 证据见 `docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/SOURCE_CONFIRMATION.md`
 * 与 `…/series-import/cctc-tcc.source-manifest.v1.json`。
 *
 * 八段结构（印刷页 6 / 物理页 7）：`TCC | 尺寸 | 温度特性 | 容值 | 容差 | 额定电压 | 厚度 | 包装`。
 * 已确认 SKU 只有两条（reel-label example 与 curve example）；**码表可解码不等于 SKU 已确认**。
 */
import type { SeriesAdapter } from './types'

const MANIFEST = 'cctc-tcc.source-manifest.v1.json'

const TCC_GRAMMAR_REGEX = /^TCC(\d{4})([A-Z]\d[A-Z])(\d{3})([A-Z])([0-9][A-Z0-9]{2})([A-Z])([A-Z])$/

export const cctcTccAdapter: SeriesAdapter = {
  seriesKey: 'cctc-tcc',
  manufacturer: 'CCTC (三环)',
  category: 'mlcc',
  series: 'TCC',
  parserCoverage: {
    mode: 'SPARSE_MATRIX',
    adapterPath: 'src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts',
    supportedLayouts: [
      '八段有限语法 + 同一稀疏联合矩阵完整成员；不从分段码表做笛卡尔拼接',
      '矩阵成员用于 RuleCore 解析/生成，不提升为逐 PN SKU 证据或可订购事实',
      '耐压用 CCTC 局部码（500=50V、6R3=6.3V），不套用 Murata/TDK/Samsung 单双字符码'
    ],
    unsupportedNotes: [
      '承认书页 7 命名示例 TCC0805X5R105M500FT 可由对应联合矩阵成员解析，但不是 manifest 直接 SKU 证据，仍不进入 confirmedPartNumbers',
      '厚度码与 T 包装只按矩阵原格/包装表解码；不能外推制造、供货、订购或认证状态'
    ]
  },
  grammar: [
    { position: 1, label: '陶瓷电容器代号', meaning: 'Code of Ceramic Capacitor', observedCodes: ['TCC'] },
    { position: 2, label: '尺寸', meaning: 'Chip Size（0603 = 1.60 × 0.80 mm）', observedCodes: ['0105', '0201', '0402', '0603', '0805'] },
    { position: 3, label: '温度特性', meaning: 'Temperature Characteristic', observedCodes: ['COG (NPO)', 'X7R', 'X7S', 'X7T', 'X6R', 'X6S', 'X6T', 'X5R'] },
    { position: 4, label: '电容值', meaning: '前两位有效数字及零的个数，单位 pF（104=100nF、106=10μF）', observedCodes: ['104', '106'] },
    { position: 5, label: '容量容差', meaning: 'Capacitance Tolerance（K=±10%、M=±20%）', observedCodes: ['K', 'M'] },
    { position: 6, label: '额定电压', meaning: 'Rated Voltage（500=50 VDC、6R3=6.3 VDC）', observedCodes: ['500', '6R3'] },
    { position: 7, label: '厚度', meaning: 'Thickness, mm（C=0.80mm；不产出字段）', observedCodes: ['C'] },
    { position: 8, label: '包装', meaning: 'Packing（T=小盘编带；不产出字段）', observedCodes: ['T'] }
  ],
  confirmedPartNumbers: ['TCC0603X5R106M6R3CT', 'TCC0603X7R104K500CT'],
  positiveCases: [
    {
      caseId: 'tcc-reel-label-104k500',
      partNumber: 'TCC0603X7R104K500CT',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'cctc-tcc-0603-x7r-104-k-500-ct',
        locator: '物理页 48（印刷页 47），7.2.6 Reel Label 标签图形中的连续完整料号'
      },
      expected: {
        manufacturer: 'CCTC (三环)',
        series: 'TCC',
        category: 'mlcc',
        params: { 封装: '0603', 容值: '100nF', 耐压: '50V', 介质: 'X7R', 精度: '±10%' }
      }
    },
    {
      caseId: 'tcc-curve-106m6r3',
      partNumber: 'TCC0603X5R106M6R3CT',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'cctc-tcc-0603-x5r-106-m-6r3-ct',
        locator: '物理页 56（印刷页 55），特性曲线示例行及四张曲线标题中的连续完整料号'
      },
      expected: {
        manufacturer: 'CCTC (三环)',
        series: 'TCC',
        category: 'mlcc',
        params: { 封装: '0603', 容值: '10μF', 耐压: '6.3V', 介质: 'X5R', 精度: '±20%' }
      }
    }
  ],
  negativeCases: [
    {
      caseId: 'tcc-neg-naming-example',
      partNumber: 'TCC0805X5R105M500FT',
      kind: 'MATRIX_DERIVED_UNCONFIRMED',
      reason: '对应联合矩阵成员可解析；页 7 命名示例不是逐 PN SKU 证据，membership 仍未确认'
    },
    {
      caseId: 'tcc-neg-cross-segment',
      partNumber: 'TCC0603X7R104K6R3CT',
      kind: 'MATRIX_DERIVED_UNCONFIRMED',
      reason: '对应联合矩阵成员可解析；104K + 6R3 未在原厂同一完整 PN 证据中出现，membership 仍未确认'
    },
    {
      caseId: 'tcc-neg-missing-packing',
      partNumber: 'TCC0603X7R104K500C',
      kind: 'MISSING_SEGMENT',
      reason: '缺第 ⑧ 段包装码'
    },
    {
      caseId: 'tcc-neg-extra-suffix',
      partNumber: 'TCC0603X7R104K500CTX',
      kind: 'EXTRA_SEGMENT',
      reason: '八段之后多出未定义尾段'
    },
    {
      caseId: 'tcc-neg-unknown-voltage',
      partNumber: 'TCC0603X7R104K999CT',
      kind: 'UNKNOWN_CODE',
      reason: '耐压码 999 不在已证实集合内'
    },
    {
      caseId: 'tcc-neg-category-isolation',
      partNumber: 'TC-0402X7R104K500CT',
      kind: 'CATEGORY_ISOLATION',
      reason: 'CCTC TC 属电阻系列；不得被 TCC MLCC 规则吞入'
    }
  ],
  readGrammar(partNumber) {
    const m = TCC_GRAMMAR_REGEX.exec(partNumber)
    if (!m) return null
    return [
      { position: 1, label: '陶瓷电容器代号', code: 'TCC' },
      { position: 2, label: '尺寸', code: m[1] },
      { position: 3, label: '温度特性', code: m[2] },
      { position: 4, label: '电容值', code: m[3] },
      { position: 5, label: '容量容差', code: m[4] },
      { position: 6, label: '额定电压', code: m[5] },
      { position: 7, label: '厚度', code: m[6] },
      { position: 8, label: '包装', code: m[7] }
    ]
  }
}
