/**
 * GiantOhm / GR（电阻）Series Import adapter。
 *
 * 来源：`QA-SP-001` Version N（2025-09-19），SHA-256 `E5E0B629…4D3B`；
 * 实体关联旁证 HTML `4F5AA762…305A`。证据见
 * `docs/maintenance/evidence/part-number/legacy-admission/pilot/GR0603F10KT5G00/SOURCE_EVIDENCE.md`
 * 与 `…/series-import/giantohm-gr.source-manifest.v1.json`。
 *
 * 八段结构（印刷页 1 MANUFACTURER PART NO）：
 * `Series | Size | Tol. | Nominal Resistance | PKG | SPQ | Feature | TCR`。
 *
 * **该资料未逐行列出 SKU 清单**，`confirmedPartNumbers` 因此为空：
 * `GR1206J100KT5G00` 是官方 `For example` 命名示例，grammar 可读、parser 可解析，
 * 但 membership **未确认**。
 */
import type { SeriesAdapter } from './types'

const MANIFEST = 'giantohm-gr.source-manifest.v1.json'

/** 官方 Tol. 集合：`B=±0.1% D=±0.5% F=±1% J=±5%`（G/K 未在该来源出现） */
const GR_TOL_CODES = 'BDFJ'
/** 官方 SPQ：`4=4K 5=5K A=10K B=15K C=20K D=50K E=60K` */
const GR_SPQ_CODES = '[45ABCDE]'
/** 官方 PKG：MANUFACTURER PART NO 表只列 `T=T/R` */
const GR_PKG_CODES = '[T]'
const GR_GRAMMAR_REGEX = new RegExp(
  `^(GR)(0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)([${GR_TOL_CODES}])(\\d+[RKM]?\\d*)(${GR_PKG_CODES})(${GR_SPQ_CODES})([GS])(\\d{2})$`
)

export const giantohmGrAdapter: SeriesAdapter = {
  seriesKey: 'giantohm-gr',
  manufacturer: 'GiantOhm',
  category: 'resistor',
  series: 'GR',
  parserCoverage: {
    mode: 'SOURCE_GRAMMAR',
  adapterPath: 'src/domain/part-number/rules/resistor/index.definitions.ts',
    supportedLayouts: [
      'GR + 4 位 EIA 尺寸 + 官方 Tol.(B/D/F/J) + 阻值码(R/K/M 小数点或 E96 四位) + PKG + SPQ + Feature + 2 位 TCR',
      'AG 车规级与 GR 编码同构，仅前缀/系列不同，由同一规则工厂覆盖'
    ],
    unsupportedNotes: [
      '官方 grammar 与运行时兼容集合**分别表达**：本 adapter 的 grammar/corpus 只按官方 B/D/F/J 断言；运行时另按 GR_TOLERANCE_RUNTIME = 官方 ∪ 历史兼容 {G,K} 解析，G/K 保留兼容但**不视为官方支持**',
      'B(±0.1%) 已进入 parser 与 consumer 共用的解析映射（GR0603B10KT5G00 稳定得到 ±0.1%），但**不在生成集合内**：±0.1% 仍不生成料号（放宽需单独授权）',
      '已知来源差异（本轮按裁决保持现状）：PKG 现行含官方 MPN 表未列的 B；SPQ 现行集合缺官方 C；TCR 现行收任意两位而官方只定义 00',
      '低阻值档属 QA-SP-002，不在本来源适用范围，其阻值范围不用于本系列字段 authority'
    ]
  },
  grammar: [
    { position: 1, label: 'Series', meaning: '2 codes', observedCodes: ['GR'] },
    { position: 2, label: 'Size', meaning: '4 codes（EIA 尺寸）', observedCodes: ['0105', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512'] },
    { position: 3, label: 'Tol.', meaning: `1 code；官方逐字列出 B=±0.1% / D=±0.5% / F=±1% / J=±5%`, observedCodes: ['B', 'D', 'F', 'J'] },
    { position: 4, label: 'Nominal Resistance Value', meaning: '2~5 codes；R=小数点、K=10³、M=10⁶', observedCodes: ['0R', '1R', '4R7', '4K7', '100K', '4M7', '22M'] },
    { position: 5, label: 'PKG', meaning: '1 code（T=Taping in Reel）', observedCodes: ['T'] },
    { position: 6, label: 'SPQ', meaning: '1 code（4=4K 5=5K A=10K B=15K C=20K D=50K E=60K）', observedCodes: ['4', '5', 'A', 'B', 'C', 'D', 'E'] },
    { position: 7, label: 'Feature', meaning: '1 code（G=Std. S=P.C.）', observedCodes: ['G', 'S'] },
    { position: 8, label: 'TCR', meaning: '2 codes（00=Refer to item RELIABILITY）', observedCodes: ['00'] }
  ],
  // 本资料未给出任何逐行 SKU 清单 → confirmed set 为空；不得由码表笛卡尔生成补位。
  confirmedPartNumbers: [],
  positiveCases: [
    {
      caseId: 'gr-example-1206-j-100k',
      partNumber: 'GR1206J100KT5G00',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'gr-manufacturer-part-no-p1',
        locator: '印刷页 1，MANUFACTURER PART NO 的 For example 行（GR1206 ±5% 100KΩ T/R-5000）'
      },
      expected: {
        manufacturer: 'GaintOhm (鼎声)',
        series: 'GR 厚膜电阻',
        category: 'resistor',
        params: {
          封装: '1206 (3.2×1.6mm)',
          功率: '1/4W',
          精度: '±5%',
          阻值: '100 kΩ',
          包装: '卷装(T/R)',
          特性: '标准品',
          TCR: '00'
        }
      }
    }
  ],
  negativeCases: [
    {
      caseId: 'gr-neg-nonofficial-tol-g',
      partNumber: 'GR0603G10KT5G00',
      kind: 'NON_OFFICIAL_COMPAT',
      reason: 'Tol. 码 G(±2%) 未在 QA-SP-001 的 Tol. 行出现：非官方 grammar；但运行时兼容解析保留（SI-1 基线行为），不得断言 parser 不识别'
    },
    {
      caseId: 'gr-neg-nonofficial-tol-k',
      partNumber: 'GR0603K10KT5G00',
      kind: 'NON_OFFICIAL_COMPAT',
      reason: 'Tol. 码 K(±10%) 未在 QA-SP-001 的 Tol. 行出现：非官方 grammar；但运行时兼容解析保留（SI-1 基线行为），不得断言 parser 不识别'
    },
    {
      caseId: 'gr-neg-unknown-size',
      partNumber: 'GR0100F10KT5G00',
      kind: 'UNKNOWN_CODE',
      reason: '尺寸码 0100 不在官方 Size 集合内'
    },
    {
      caseId: 'gr-neg-missing-tcr',
      partNumber: 'GR0603F10KT5G0',
      kind: 'MISSING_SEGMENT',
      reason: 'TCR 只有 1 位，缺段'
    },
    {
      caseId: 'gr-neg-extra-suffix',
      partNumber: 'GR0603F10KT5G001',
      kind: 'EXTRA_SEGMENT',
      reason: 'TCR 之后多出未定义尾段'
    },
    {
      caseId: 'gr-neg-category-isolation',
      partNumber: 'GRM155R71C104KE14',
      kind: 'CATEGORY_ISOLATION',
      reason: 'GRM 属 Murata MLCC，不得被 GR 电阻规则吞入'
    }
  ],
  readGrammar(partNumber) {
    const m = GR_GRAMMAR_REGEX.exec(partNumber)
    if (!m) return null
    return [
      { position: 1, label: 'Series', code: m[1] },
      { position: 2, label: 'Size', code: m[2] },
      { position: 3, label: 'Tol.', code: m[3] },
      { position: 4, label: 'Nominal Resistance Value', code: m[4] },
      { position: 5, label: 'PKG', code: m[5] },
      { position: 6, label: 'SPQ', code: m[6] },
      { position: 7, label: 'Feature', code: m[7] },
      { position: 8, label: 'TCR', code: m[8] }
    ]
  }
}
