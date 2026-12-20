/**
 * Scientic / SKFB（电感）Series Import adapter。
 *
 * 来源：四份原厂单品规格书 V2.0（`9B084936…5897`、`F3375DCE…3D80`、`0F9D7A73…15B7`、
 * `5C1B0B07…E538`），证据见
 * `docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/SOURCE_EVIDENCE.md`
 * 与 `…/series-import/scientic-skfb.source-manifest.v1.json`。
 *
 * 布局：`SKFB | Dimension(6) | Process | Inductance | Tolerance [| Special]`。
 * 尺寸只映射**已核对的名义 L×W**，高度（C 列）不入 footprint；
 * Isat / Irms / Typ. / 条件不合格值**不得**回填 `ratedCurrent`。
 */
import type { SeriesAdapter } from './types'

const MANIFEST = 'scientic-skfb.source-manifest.v1.json'

const SKFB_GRAMMAR_REGEX = /^SKFB(\d{6})(PB|PL|-)(\d[A-Z]\d)([A-Z])(H\d{2})?$/

export const scienticSkfbAdapter: SeriesAdapter = {
  seriesKey: 'scientic-skfb',
  manufacturer: 'Scientic',
  category: 'inductor',
  series: 'SKFB',
  parserCoverage: {
    mode: 'EXACT_ONLY',
  adapterPath: 'src/domain/part-number/rules/inductor/scientic-skfb.definitions.ts',
    supportedLayouts: [
      '仅逐条锚定的四条完整 PN 字面量：SKFB160808PB2R2M、SKFB201210PL1R0MH01、SKFB252010PL2R2M、SKFB322512-2R2M',
      'H01 只作为 SKFB201210PL1R0MH01 的不透明后缀，不泛化为 Hxx',
      '尺寸映射已核对名义 L×W（160808→1.6×0.8mm、201210→2.0×1.2mm、252010→2.5×2.0mm、322512→3.2×2.5mm）'
    ],
    unsupportedNotes: [
      'Isat / Irms / Typ. / 测试条件不合格值一律不写入 ratedCurrent / saturationCurrent / rmsCurrent',
      'brochure 中出现的其它布局（如 SKFB201610PAR47M、SKFB201210-2R2M）未取得单品规格书，不纳入',
      'SKFB252010PL2R2M 的证据类别为 user-provided page transcription（图片型 PDF，文本层 0 字节），不暗示文本层抽取'
    ]
  },
  grammar: [
    { position: 1, label: 'Product Code', meaning: 'Product Family Series', observedCodes: ['SKFB'] },
    { position: 2, label: 'Dimension', meaning: 'type code（L×W×H），不是逐位拼接；高度不入名义 L×W', observedCodes: ['160808', '201210', '252010', '322512'] },
    { position: 3, label: 'Process code', meaning: '工艺码（原厂标为 Special Code）', observedCodes: ['PB', 'PL', '-'] },
    { position: 4, label: 'Inductance', meaning: 'R 即小数点（1R0=1.0μH、2R2=2.2μH）', observedCodes: ['1R0', '2R2'] },
    { position: 5, label: 'Tolerance', meaning: '电感量公差（M=±20%）', observedCodes: ['M'] },
    { position: 6, label: 'Special Code', meaning: '仅 SKFB201210PL1R0MH01 已证实；语义未定义', observedCodes: ['H01'] }
  ],
  confirmedPartNumbers: [
    'SKFB160808PB2R2M',
    'SKFB201210PL1R0MH01',
    'SKFB252010PL2R2M',
    'SKFB322512-2R2M'
  ],
  positiveCases: [
    {
      caseId: 'skfb-160808-2r2',
      partNumber: 'SKFB160808PB2R2M',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'skfb-160808-pb-2r2-m',
        locator: '物理页 1 Customer P/N 行；物理页 4 Part No. Definition'
      },
      expected: {
        manufacturer: 'Scientic',
        series: 'SKFB',
        category: 'inductor',
        params: { 尺寸: '1.6×0.8mm', 电感量: '2.2 μH', 精度: '±20%' }
      }
    },
    {
      caseId: 'skfb-201210-1r0-h01',
      partNumber: 'SKFB201210PL1R0MH01',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'skfb-201210-pl-1r0-m-h01',
        locator: '物理页 1 Scientic P/N 行；物理页 4 Part No. Definition（含尾段 H01）'
      },
      expected: {
        manufacturer: 'Scientic',
        series: 'SKFB',
        category: 'inductor',
        params: { 尺寸: '2.0×1.2mm', 电感量: '1.0 μH', 精度: '±20%' }
      }
    },
    {
      caseId: 'skfb-252010-2r2',
      partNumber: 'SKFB252010PL2R2M',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'skfb-252010-pl-2r2-m',
        locator: '物理页 1，user-provided page transcription（图片型 PDF，文本层 0 字节）'
      },
      expected: {
        manufacturer: 'Scientic',
        series: 'SKFB',
        category: 'inductor',
        params: { 尺寸: '2.5×2.0mm', 电感量: '2.2 μH', 精度: '±20%' }
      }
    },
    {
      caseId: 'skfb-322512-2r2',
      partNumber: 'SKFB322512-2R2M',
      evidence: {
        manifest: MANIFEST,
        evidenceId: 'skfb-322512-2r2-m',
        locator: '物理页 1 Customer P/N 行；物理页 4 第 ③ 段为 `-`（Standard type）'
      },
      expected: {
        manufacturer: 'Scientic',
        series: 'SKFB',
        category: 'inductor',
        params: { 尺寸: '3.2×2.5mm', 电感量: '2.2 μH', 精度: '±20%' }
      }
    }
  ],
  negativeCases: [
    {
      caseId: 'skfb-neg-unproven-combo-1r0',
      partNumber: 'SKFB160808PB1R0M',
      kind: 'UNPROVEN_COMBINATION',
      reason: '160808+PB 只在 2R2 上证实；1R0 组合无单品规格书'
    },
    {
      caseId: 'skfb-neg-h01-generalized',
      partNumber: 'SKFB201210PL2R2MH01',
      kind: 'UNPROVEN_COMBINATION',
      reason: 'H01 只在 1R0 上证实，不得泛化到 2R2'
    },
    {
      caseId: 'skfb-neg-cross-combo',
      partNumber: 'SKFB322512PB2R2M',
      kind: 'UNPROVEN_COMBINATION',
      reason: '322512 的标准型第 ③ 段为 `-`，PB 组合未证实'
    },
    {
      caseId: 'skfb-neg-unknown-dimension',
      partNumber: 'SKFB999999PB2R2M',
      kind: 'UNKNOWN_CODE',
      reason: 'Dimension 码 999999 无来源'
    },
    {
      caseId: 'skfb-neg-missing-tolerance',
      partNumber: 'SKFB160808PB2R2',
      kind: 'MISSING_SEGMENT',
      reason: '缺第 ⑤ 段公差码'
    },
    {
      caseId: 'skfb-neg-extra-suffix',
      partNumber: 'SKFB160808PB2R2MX',
      kind: 'EXTRA_SEGMENT',
      reason: '公差段之后多出未定义尾段'
    },
    {
      caseId: 'skfb-neg-category-isolation',
      partNumber: 'SWPA5040S100MT',
      kind: 'CATEGORY_ISOLATION',
      reason: '同属电感但为 Sunlord SWPA 系列，不得被 SKFB 规则吞入'
    }
  ],
  readGrammar(partNumber) {
    const m = SKFB_GRAMMAR_REGEX.exec(partNumber)
    if (!m) return null
    const reads = [
      { position: 1, label: 'Product Code', code: 'SKFB' },
      { position: 2, label: 'Dimension', code: m[1] },
      { position: 3, label: 'Process code', code: m[2] },
      { position: 4, label: 'Inductance', code: m[3] },
      { position: 5, label: 'Tolerance', code: m[4] }
    ]
    if (m[5]) reads.push({ position: 6, label: 'Special Code', code: m[5] })
    return reads
  }
}
